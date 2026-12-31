import { computePaymentDueDate, normalizePaymentTerms } from "../shared/paymentTerms.js";
import {
  looksLikeBundleReceiptContent,
  sortEventsForReceiptMatching,
} from "../shared/pendingReceipts.js";
import type {
  Customer,
  Performance,
  RuntimeConfig,
  SumitAiSuggestion,
  SumitReceiptItem,
} from "../shared/types.js";
import type { GeminiConfig } from "./config.js";
import { callGeminiStructuredJson } from "./gemini.js";
import * as ingest from "./ingest.js";
import { resolveEventTitle } from "./messaging.js";
import { daysBetweenIso } from "./time.js";

export interface IncomingSumitReceipt {
  doc_id: number;
  number?: number | null;
  date: string; // YYYY-MM-DD
  customer: string;
  total_agorot: number;
  doc_type: number;
  is_credit: boolean;
  customer_phone?: string | null;
  customer_email?: string | null;
  description?: string | null;
  items: SumitReceiptItem[];
}

export interface DeterministicMatchResult {
  matched: boolean;
  customer_id: number | null;
  performance: Performance | null;
  reason: string;
}

export function looksLikeBundleReceipt(receipt: IncomingSumitReceipt): boolean {
  return looksLikeBundleReceiptContent(receipt);
}

function normName(s: string | null | undefined): string {
  return ingest.normText(s || "");
}

function nameTokens(s: string | null | undefined): string[] {
  return normName(s)
    .split(/[\s\-–—,/]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Finds a high-confidence 1:1 deterministic match between a Sumit receipt and an open unpaid
 * CRM event. When a student has multiple unpaid lessons at the same price within ±14 days of the
 * receipt (e.g. weekly recurring lessons), selects the chronologically earliest unpaid lesson in
 * that window—unless the student also has any unpaid lesson more than 14 days in the past, in
 * which case approval is required. Multiple same-price performances, bundles, multi-lesson
 * payments, or customer/name ambiguity also return `{ matched: false }` for Gemini AI + approval.
 */
export function findDeterministicMatch(
  receipt: IncomingSumitReceipt,
  customers: readonly Customer[],
  openUnpaidEvents: readonly Performance[],
): DeterministicMatchResult {
  if (receipt.is_credit || receipt.total_agorot <= 0) {
    return { matched: false, customer_id: null, performance: null, reason: "credit_or_zero" };
  }
  if (looksLikeBundleReceipt(receipt)) {
    return { matched: false, customer_id: null, performance: null, reason: "bundle_needs_ai_approval" };
  }

  const rPhone = ingest.phoneKey(receipt.customer_phone ?? "");
  const rEmail = ingest.emailKey(receipt.customer_email ?? "");
  const rName = normName(receipt.customer);

  const matchedCustomers = customers.filter((c) => {
    if (
      rPhone &&
      (ingest.phoneKey(c.phone) === rPhone || ingest.phoneKey(c.payer_phone ?? "") === rPhone)
    ) {
      return true;
    }
    if (
      rEmail &&
      (ingest.emailKey(c.email) === rEmail || ingest.emailKey(c.payer_email ?? "") === rEmail)
    ) {
      return true;
    }
    if (rName) {
      if (normName(c.full_name) === rName) return true;
      if (c.payer_name && normName(c.payer_name) === rName) return true;
      if (c.organization && normName(c.organization) === rName) return true;
    }
    return false;
  });

  if (matchedCustomers.length !== 1) {
    return {
      matched: false,
      customer_id: null,
      performance: null,
      reason: matchedCustomers.length === 0 ? "no_exact_customer" : "multiple_customers",
    };
  }

  const customer = matchedCustomers[0]!;
  const receiptShekels = receipt.total_agorot / 100;

  const customerOpen = openUnpaidEvents.filter(
    (p) => p.customer_id === customer.id && p.status !== "canceled" && (p.payment_status ?? "unpaid") === "unpaid",
  );

  const exactCandidates = customerOpen
    .filter((p) => {
      if (p.price_ils === null) return false;
      const priceDiff = Math.abs(p.price_ils - receiptShekels);
      if (priceDiff > 0.5) return false;
      const terms = normalizePaymentTerms(p.payment_terms);
      if (terms === "same_day") {
        return Math.abs(daysBetweenIso(p.event_date, receipt.date)) <= 14;
      }
      const dueDate = computePaymentDueDate(p.event_date, terms);
      return (
        daysBetweenIso(p.event_date, receipt.date) >= -14 &&
        daysBetweenIso(dueDate, receipt.date) <= 14
      );
    })
    .sort((a, b) => {
      const dateCmp = a.event_date.localeCompare(b.event_date);
      if (dateCmp !== 0) return dateCmp;
      const timeCmp = (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99");
      if (timeCmp !== 0) return timeCmp;
      return a.id - b.id;
    });

  const canAutoPick =
    exactCandidates.length === 1 ||
    (exactCandidates.length > 1 && exactCandidates.every((e) => e.event_kind === "lesson"));

  if (canAutoPick) {
    const candidate = exactCandidates[0]!;
    // If the student has any unpaid lesson whose payment due date passed > 14 days before the
    // receipt date, defer to approval so an older debt isn't accidentally skipped.
    const hasOverdueUnpaidLesson =
      candidate.event_kind === "lesson" &&
      customerOpen.some(
        (p) =>
          p.event_kind === "lesson" &&
          daysBetweenIso(computePaymentDueDate(p.event_date, p.payment_terms), receipt.date) > 14,
      );
    if (hasOverdueUnpaidLesson) {
      return {
        matched: false,
        customer_id: customer.id,
        performance: null,
        reason: "overdue_unpaid_lesson_requires_approval",
      };
    }
    // Safety check: if the customer also has >= 2 other open unpaid events whose prices sum to
    // the exact receipt amount (e.g. two 200 ILS lessons + one 400 ILS event), defer to AI approval.
    const others = customerOpen.filter((p) => {
      if (p.id === candidate.id || p.price_ils === null || p.price_ils <= 0) return false;
      const terms = normalizePaymentTerms(p.payment_terms);
      if (terms === "same_day") {
        return Math.abs(daysBetweenIso(p.event_date, receipt.date)) <= 31;
      }
      const dueDate = computePaymentDueDate(p.event_date, terms);
      return (
        daysBetweenIso(p.event_date, receipt.date) >= -14 &&
        daysBetweenIso(dueDate, receipt.date) <= 31
      );
    });
    if (others.length >= 2) {
      const otherSum = others.reduce((acc, e) => acc + (e.price_ils ?? 0), 0);
      if (Math.abs(otherSum - receiptShekels) <= 0.5) {
        return {
          matched: false,
          customer_id: customer.id,
          performance: null,
          reason: "possible_multi_lesson_or_bundle",
        };
      }
    }
    return {
      matched: true,
      customer_id: customer.id,
      performance: candidate,
      reason:
        exactCandidates.length === 1 ? "exact_customer_amount_date" : "earliest_unpaid_lesson_in_window",
    };
  }

  // If no single event matched and total looks like a multiple of the student's single lesson price,
  // classify clearly as a multi-lesson/bundle candidate for AI + approval.
  const singleLessonPrice =
    customer.lesson_default_price_ils ??
    customerOpen.find((e) => e.event_kind === "lesson" && e.price_ils && e.price_ils > 0)?.price_ils ??
    customerOpen.find((e) => e.price_ils && e.price_ils > 0)?.price_ils ??
    null;
  if (
    exactCandidates.length === 0 &&
    singleLessonPrice &&
    singleLessonPrice > 0 &&
    receiptShekels > singleLessonPrice * 1.5
  ) {
    return {
      matched: false,
      customer_id: customer.id,
      performance: null,
      reason: "possible_multi_lesson_or_bundle",
    };
  }

  return {
    matched: false,
    customer_id: customer.id,
    performance: null,
    reason: exactCandidates.length > 1 ? "multiple_matching_events" : "no_exact_event_window",
  };
}

function sumPositivePrices(events: readonly Performance[]): number | null {
  if (events.length === 0) return null;
  let total = 0;
  for (const ev of events) {
    if (ev.price_ils === null || !Number.isFinite(ev.price_ils) || ev.price_ils <= 0) {
      return null;
    }
    total += ev.price_ils;
  }
  return total;
}

function previousMonthPrefix(isoDate: string): string | null {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(isoDate.trim());
  if (!m) return null;
  let year = Number.parseInt(m[1]!, 10);
  let month = Number.parseInt(m[2]!, 10) - 1;
  if (month <= 0) {
    month = 12;
    year -= 1;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

function formatIlsInline(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return `₪${Number.isInteger(rounded) ? rounded.toLocaleString("he-IL") : rounded.toFixed(2)}`;
}

/**
 * Produces an interactive deterministic match suggestion for a manual receipt (always reviewed by
 * the user before saving). Handles 1:1 exact matches via `findDeterministicMatch` as well as
 * multi-lesson postpaid settlements (all passed unpaid lessons, same/previous month unpaid lessons,
 * or oldest chronological FIFO prefix summing to the receipt amount).
 */
export function findDeterministicReceiptSuggestion(
  receipt: IncomingSumitReceipt,
  customers: readonly Customer[],
  openUnpaidEvents: readonly Performance[],
  opts: {
    explicitCustomerId?: number | null;
  } = {},
): SumitAiSuggestion | null {
  if (receipt.is_credit || receipt.total_agorot <= 0) return null;
  if (looksLikeBundleReceipt(receipt)) return null;

  const explicitCustomer =
    opts.explicitCustomerId !== undefined && opts.explicitCustomerId !== null
      ? customers.find((c) => c.id === opts.explicitCustomerId) ?? null
      : null;

  const scopedCustomers = explicitCustomer ? [explicitCustomer] : customers;
  const scopedEvents = openUnpaidEvents.filter(
    (e) =>
      e.status !== "canceled" &&
      (e.payment_status ?? "unpaid") === "unpaid" &&
      (!explicitCustomer || e.customer_id === explicitCustomer.id),
  );

  // 1. Exact 1:1 deterministic match
  const det = findDeterministicMatch(receipt, scopedCustomers, scopedEvents);
  if (det.matched && det.performance) {
    const ev = det.performance;
    const kindLabel = ev.event_kind === "lesson" ? "שיעור" : "אירוע";
    return {
      action: "match_events",
      customer_id: ev.customer_id,
      performance_ids: [ev.id],
      bundle_lesson_count: null,
      confidence: "high",
      reason: `התאמה מדויקת ל${kindLabel} מתאריך ${ev.event_date} (${formatIlsInline(ev.price_ils ?? receipt.total_agorot / 100)})`,
    };
  }

  // 2. Multi-event / postpaid settlement match for a single resolved customer
  const targetCustomer =
    explicitCustomer ??
    (det.customer_id !== null ? customers.find((c) => c.id === det.customer_id) ?? null : null);
  if (!targetCustomer) return null;

  const receiptShekels = receipt.total_agorot / 100;
  const matchesAmount = (sum: number | null): boolean =>
    sum !== null && Math.abs(sum - receiptShekels) <= 0.5;

  const customerAllOpen = sortEventsForReceiptMatching(
    scopedEvents.filter((e) => e.customer_id === targetCustomer.id),
  );
  if (customerAllOpen.length === 0) return null;

  const customerPastEvents = customerAllOpen.filter((e) => e.event_date <= receipt.date);

  // 2a. All passed/up-to-date unpaid events sum exactly to the receipt amount
  const allPastSum = sumPositivePrices(customerPastEvents);
  if (matchesAmount(allPastSum)) {
    const count = customerPastEvents.length;
    return {
      action: "match_events",
      customer_id: targetCustomer.id,
      performance_ids: customerPastEvents.map((e) => e.id),
      bundle_lesson_count: null,
      confidence: "high",
      reason:
        count === 1
          ? `נמצא מפגש פתוח אחד עד תאריך הקבלה (${customerPastEvents[0]!.event_date}) התואם בדיוק לסכום (${formatIlsInline(receiptShekels)})`
          : `נמצאו ${count} מפגשים פתוחים עד תאריך הקבלה שסכומם תואם בדיוק לסכום הקבלה (${formatIlsInline(receiptShekels)})`,
    };
  }

  const hasDescriptionHint = Boolean(receipt.description && receipt.description.trim().length > 0);

  // 2b. Full calendar month of the receipt (including any remaining lessons later in that same month)
  // — handles monthly payments received a few days before month-end.
  const docMonth = receipt.date.slice(0, 7);
  const fullMonthEvents = customerAllOpen.filter((e) => e.event_date.startsWith(docMonth));
  if (fullMonthEvents.length > 0 && matchesAmount(sumPositivePrices(fullMonthEvents))) {
    return {
      action: "match_events",
      customer_id: targetCustomer.id,
      performance_ids: fullMonthEvents.map((e) => e.id),
      bundle_lesson_count: null,
      confidence: hasDescriptionHint ? "medium" : "high",
      reason: `נמצאו ${fullMonthEvents.length} מפגשים פתוחים בחודש ${docMonth} שסכומם תואם לסכום הקבלה (${formatIlsInline(receiptShekels)})`,
    };
  }

  const sameMonthPastEvents = customerPastEvents.filter((e) => e.event_date.startsWith(docMonth));
  if (
    sameMonthPastEvents.length > 0 &&
    sameMonthPastEvents.length !== fullMonthEvents.length &&
    matchesAmount(sumPositivePrices(sameMonthPastEvents))
  ) {
    return {
      action: "match_events",
      customer_id: targetCustomer.id,
      performance_ids: sameMonthPastEvents.map((e) => e.id),
      bundle_lesson_count: null,
      confidence: hasDescriptionHint ? "medium" : "high",
      reason: `נמצאו ${sameMonthPastEvents.length} מפגשים פתוחים מחודש ${docMonth} עד תאריך הקבלה שסכומם תואם לסכום הקבלה (${formatIlsInline(receiptShekels)})`,
    };
  }

  const dayOfMonth = Number.parseInt(receipt.date.slice(8, 10), 10);
  if (Number.isFinite(dayOfMonth) && dayOfMonth <= 15) {
    const prevMonth = previousMonthPrefix(receipt.date);
    if (prevMonth) {
      const prevMonthEvents = customerPastEvents.filter((e) => e.event_date.startsWith(prevMonth));
      if (prevMonthEvents.length > 0 && matchesAmount(sumPositivePrices(prevMonthEvents))) {
        return {
          action: "match_events",
          customer_id: targetCustomer.id,
          performance_ids: prevMonthEvents.map((e) => e.id),
          bundle_lesson_count: null,
          confidence: hasDescriptionHint ? "medium" : "high",
          reason: `נמצאו ${prevMonthEvents.length} מפגשים פתוחים מחודש ${prevMonth} שסכומם תואם לסכום הקבלה (${formatIlsInline(receiptShekels)})`,
        };
      }
    }
  }

  // 2c. Oldest chronological FIFO prefix summing to the receipt amount (medium confidence so AI can inspect description if configured)
  const fifoPrefix: Performance[] = [];
  let runningSum = 0;
  for (const ev of customerPastEvents) {
    if (ev.price_ils === null || !Number.isFinite(ev.price_ils) || ev.price_ils <= 0) break;
    runningSum += ev.price_ils;
    fifoPrefix.push(ev);
    if (Math.abs(runningSum - receiptShekels) <= 0.5) {
      return {
        action: "match_events",
        customer_id: targetCustomer.id,
        performance_ids: fifoPrefix.map((e) => e.id),
        bundle_lesson_count: null,
        confidence: "medium",
        reason: `נבחרו ${fifoPrefix.length} המפגשים הפתוחים המוקדמים ביותר שסכומם תואם לסכום הקבלה (${formatIlsInline(receiptShekels)})`,
      };
    }
    if (runningSum > receiptShekels + 0.5) break;
  }

  return null;
}

export interface ReceiptAiCorrelationOutcome {
  suggestion: SumitAiSuggestion | null;
  error: string | null;
}

export interface ReceiptAiCorrelator {
  suggest(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    cfg: RuntimeConfig,
  ): Promise<SumitAiSuggestion | null>;
  suggestWithDiagnostics?(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    cfg: RuntimeConfig,
  ): Promise<ReceiptAiCorrelationOutcome>;
}

export async function runReceiptAiCorrelator(
  correlator: ReceiptAiCorrelator,
  receipt: IncomingSumitReceipt,
  customers: readonly Customer[],
  openUnpaidEvents: readonly Performance[],
  cfg: RuntimeConfig,
): Promise<ReceiptAiCorrelationOutcome> {
  if (correlator.suggestWithDiagnostics) {
    return correlator.suggestWithDiagnostics(receipt, customers, openUnpaidEvents, cfg);
  }
  try {
    const suggestion = await correlator.suggest(receipt, customers, openUnpaidEvents, cfg);
    return { suggestion, error: null };
  } catch (err) {
    return {
      suggestion: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export class NoopReceiptAiCorrelator implements ReceiptAiCorrelator {
  async suggest(): Promise<SumitAiSuggestion | null> {
    return null;
  }
  async suggestWithDiagnostics(): Promise<ReceiptAiCorrelationOutcome> {
    return { suggestion: null, error: null };
  }
}

function scoreCustomerRelevance(
  c: Customer,
  receipt: IncomingSumitReceipt,
  receiptTokens: readonly string[],
  openCustomerIds: ReadonlySet<number>,
): number {
  let score = 0;
  const rPhone = ingest.phoneKey(receipt.customer_phone ?? "");
  const rEmail = ingest.emailKey(receipt.customer_email ?? "");
  if (
    rPhone &&
    (ingest.phoneKey(c.phone) === rPhone || ingest.phoneKey(c.payer_phone ?? "") === rPhone)
  ) {
    score += 100;
  }
  if (
    rEmail &&
    (ingest.emailKey(c.email) === rEmail || ingest.emailKey(c.payer_email ?? "") === rEmail)
  ) {
    score += 100;
  }

  const haystack = normName(`${c.full_name} ${c.payer_name ?? ""} ${c.organization}`);
  if (receiptTokens.length > 0) {
    for (const tok of receiptTokens) {
      if (haystack.includes(tok)) score += 20;
    }
  }
  if (openCustomerIds.has(c.id)) score += 15;
  if (c.status !== "irrelevant") score += 5;
  return score;
}

export class GeminiReceiptAiCorrelator implements ReceiptAiCorrelator {
  private readonly cfg: GeminiConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: GeminiConfig, fetchImpl: typeof fetch = fetch) {
    this.cfg = cfg;
    this.fetchImpl = fetchImpl;
  }

  async suggest(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    runtimeCfg: RuntimeConfig,
  ): Promise<SumitAiSuggestion | null> {
    const outcome = await this.suggestWithDiagnostics(receipt, customers, openUnpaidEvents, runtimeCfg);
    return outcome.suggestion;
  }

  async suggestWithDiagnostics(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    runtimeCfg: RuntimeConfig,
  ): Promise<ReceiptAiCorrelationOutcome> {
    const openEvents = openUnpaidEvents.filter(
      (e) => e.status !== "canceled" && (e.payment_status ?? "unpaid") === "unpaid",
    );
    const openCustomerIds = new Set(openEvents.map((e) => e.customer_id));
    const receiptTokens = nameTokens(`${receipt.customer} ${receipt.description ?? ""}`);

    const customerScores = new Map<number, number>();
    for (const c of customers) {
      customerScores.set(c.id, scoreCustomerRelevance(c, receipt, receiptTokens, openCustomerIds));
    }

    // Prioritize matching customers and passed/up-to-receipt-date events chronologically ahead of
    // future scheduled occurrences so older unpaid lessons are never crowded out of the prompt.
    const eligibleEvents = [...openEvents].sort((a, b) => {
      const aStrongMatch = (customerScores.get(a.customer_id) ?? 0) >= 40 ? 1 : 0;
      const bStrongMatch = (customerScores.get(b.customer_id) ?? 0) >= 40 ? 1 : 0;
      if (aStrongMatch !== bStrongMatch) return bStrongMatch - aStrongMatch;
      const aPast = a.event_date <= receipt.date ? 1 : 0;
      const bPast = b.event_date <= receipt.date ? 1 : 0;
      if (aPast !== bPast) return bPast - aPast;
      const dateCmp = a.event_date.localeCompare(b.event_date);
      if (dateCmp !== 0) return dateCmp;
      return (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99") || a.id - b.id;
    });

    const candidateCustomers = [...customers]
      .sort((a, b) => (customerScores.get(b.id) ?? 0) - (customerScores.get(a.id) ?? 0))
      .slice(0, 80)
      .map((c) => ({
        id: c.id,
        name: c.full_name,
        payer_name: c.payer_name || undefined,
        payer_phone: c.payer_phone || undefined,
        payer_email: c.payer_email || undefined,
        organization: c.organization || undefined,
        phone: c.phone || undefined,
        default_lesson_price: c.lesson_default_price_ils ?? undefined,
      }));

    const candidateEvents = eligibleEvents.slice(0, 120).map((e) => {
      const terms = normalizePaymentTerms(e.payment_terms);
      return {
        id: e.id,
        customer_id: e.customer_id,
        customer_name: e.customer_name,
        payer_name: e.customer_payer_name || undefined,
        event_kind: e.event_kind ?? "performance",
        title: resolveEventTitle(e, runtimeCfg),
        date: e.event_date,
        price_ils: e.price_ils,
        payment_terms: terms,
        payment_due_date: computePaymentDueDate(e.event_date, terms),
        is_recurring: Boolean(e.series_id),
      };
    });

    const systemPrompt =
      "You correlate incoming Hebrew/English Sumit receipts to pending unpaid events (performances or lessons) in a music teacher & performer CRM. " +
      "Real-world patterns include: a parent paying for a child (different first name, same surname or payer_name), Hebrew/English spelling variants, " +
      "one receipt paying for multiple unpaid lessons that already took place or belong to a billed month (e.g. a kindergarten/institution with weekly lessons paid together at end of month or Net+30/45/60, or 360 ILS for two 180 ILS lessons -> ALWAYS use action='match_events' with ALL covered performance_ids, even if the receipt says 'חודשי' or has a flat monthly sum), " +
      "or a prepaid bundle/כרטיסייה paid BEFORE lessons take place (e.g. 510 ILS paid in advance for 3 future lessons -> action='prepaid_bundle' with customer_id, bundle_lesson_count=3, and any already-scheduled upcoming performance_ids to cover first). " +
      "Distinguish carefully: postpaid monthly settlement for past/same-month lessons (especially with end_of_month or net_30/45/60 payment_terms) is ALWAYS 'match_events', NEVER 'prepaid_bundle'. " +
      "If the receipt clearly does not belong to any CRM customer/event (e.g. external income), return action='append_sheet' with a concise Hebrew sheet_title. " +
      "Only choose IDs that exist in the provided lists. Explain your reasoning concisely in Hebrew.";

    const userPayload = {
      receipt: {
        doc_id: receipt.doc_id,
        number: receipt.number ?? null,
        date: receipt.date,
        customer_name: receipt.customer,
        customer_phone: receipt.customer_phone ?? null,
        customer_email: receipt.customer_email ?? null,
        description: receipt.description ?? "",
        total_ils: receipt.total_agorot / 100,
        items: receipt.items,
      },
      customers: candidateCustomers,
      open_unpaid_events: candidateEvents,
    };

    const responseSchema = {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["match_events", "prepaid_bundle", "append_sheet", "ignore"],
        },
        customer_id: { type: ["integer", "null"] },
        performance_ids: {
          type: "array",
          items: { type: "integer" },
        },
        bundle_lesson_count: { type: ["integer", "null"] },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        reason: { type: "string" },
        sheet_title: { type: ["string", "null"] },
      },
      required: ["action", "performance_ids", "confidence", "reason"],
    };

    const { text, error } = await callGeminiStructuredJson({
      cfg: this.cfg,
      systemInstruction: systemPrompt,
      input: JSON.stringify(userPayload),
      responseSchema,
      thinkingLevel: "medium",
      timeoutMs: 45_000,
      logPrefix: "[sumit-ai]",
      fetchImpl: this.fetchImpl,
    });
    if (error || !text) {
      return { suggestion: null, error: error ?? "Gemini החזיר תגובה ריקה" };
    }

    try {
      const parsed = JSON.parse(text) as Partial<SumitAiSuggestion>;

      const validCustomerIds = new Set(customers.map((c) => c.id));
      const validEventIds = new Set(eligibleEvents.map((e) => e.id));
      const action =
        parsed.action === "match_events" ||
        parsed.action === "prepaid_bundle" ||
        parsed.action === "append_sheet" ||
        parsed.action === "ignore"
          ? parsed.action
          : "append_sheet";
      const customerId =
        typeof parsed.customer_id === "number" && validCustomerIds.has(parsed.customer_id)
          ? parsed.customer_id
          : null;
      const performanceIds = Array.isArray(parsed.performance_ids)
        ? Array.from(
            new Set(
              parsed.performance_ids
                .map(Number)
                .filter((id) => Number.isInteger(id) && validEventIds.has(id)),
            ),
          )
        : [];
      const bundleCount =
        typeof parsed.bundle_lesson_count === "number" &&
        Number.isInteger(parsed.bundle_lesson_count) &&
        parsed.bundle_lesson_count >= 1 &&
        parsed.bundle_lesson_count <= 100
          ? parsed.bundle_lesson_count
          : null;
      const confidence =
        parsed.confidence === "high" || parsed.confidence === "medium" ? parsed.confidence : "low";

      return {
        suggestion: {
          action,
          customer_id: customerId,
          performance_ids: performanceIds,
          bundle_lesson_count: bundleCount,
          confidence,
          reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 500) : "",
          sheet_title: typeof parsed.sheet_title === "string" ? parsed.sheet_title.slice(0, 255) : undefined,
        },
        error: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[sumit-ai] Gemini correlation failed:", msg);
      return {
        suggestion: null,
        error: `חיבור ל-Gemini AI נכשל: ${msg}`,
      };
    }
  }
}

export function createReceiptAiCorrelator(cfg: GeminiConfig | null): ReceiptAiCorrelator {
  if (!cfg) return new NoopReceiptAiCorrelator();
  return new GeminiReceiptAiCorrelator(cfg);
}
