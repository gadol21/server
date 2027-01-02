import { getRemainingBalanceIls, isOpenPaymentStatus } from "../shared/paymentBalance.js";
import {
  computePerformanceDueDate,
  getInstallmentSummary,
  normalizePaymentTerms,
  sortInstallmentsByDate,
} from "../shared/paymentTerms.js";
import {
  isPaymentRequestDoc,
  looksLikeBundleReceiptContent,
  suggestDeterministicManualReceiptMatch,
} from "../shared/pendingReceipts.js";
import type {
  Customer,
  PaymentInstallment,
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
  installment_id?: number | null;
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
 * Finds a high-confidence 1:1 deterministic match between a Sumit receipt (or payment request) and
 * an open unpaid CRM event — OR, for receipts, a trivial single installment of a pre-split
 * `installments` event.
 *
 * Rules:
 * - Payment requests (doc_type 13): only events without an existing `payment_request_doc_id` are
 *   eligible, the date window allows requests issued up to 45 days before an event, and strictly
 *   1 matching event is required for deterministic auto-matching.
 * - Receipts for non-pre-split events (`payment_terms !== "installments"`): only `unpaid` full-price
 *   matches can auto-match. Ad-hoc partial payments always return `{ matched: false }` for manual approval.
 * - Receipts for pre-split events (`payment_terms === "installments"`): an unpaid installment matching
 *   the receipt amount within ±14 days of its `due_date` (or the full remaining unpaid installment sum)
 *   auto-matches trivially when unambiguous across the customer's open events/debts.
 */
export function findDeterministicMatch(
  receipt: IncomingSumitReceipt,
  customers: readonly Customer[],
  openUnpaidEvents: readonly Performance[],
): DeterministicMatchResult {
  if (receipt.is_credit || receipt.total_agorot <= 0) {
    return { matched: false, customer_id: null, performance: null, reason: "credit_or_zero" };
  }
  const paymentRequest = isPaymentRequestDoc(receipt);
  if (!paymentRequest && looksLikeBundleReceipt(receipt)) {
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

  // Include all active open events for this customer so overdue-debt & ambiguity checks see them;
  // regular events are only eligible for auto-matching when `payment_status === "unpaid"` (never
  // ad-hoc partial payments), while pre-split `installments` events are eligible for receipts while
  // `unpaid` or `partially_paid`. Payment requests skip events already linked to another request.
  const customerOpen = openUnpaidEvents.filter(
    (p) =>
      p.customer_id === customer.id &&
      p.status !== "canceled" &&
      isOpenPaymentStatus(p.payment_status) &&
      (!paymentRequest || !p.payment_request_doc_id),
  );

  interface ExactCandidate {
    performance: Performance;
    installment: PaymentInstallment | null;
    sortDate: string;
  }

  const exactCandidates: ExactCandidate[] = [];
  for (const p of customerOpen) {
    const terms = normalizePaymentTerms(p.payment_terms);
    if (terms === "installments" && p.payment_installments && p.payment_installments.length > 0) {
      if (paymentRequest) continue;
      const unpaidInsts = sortInstallmentsByDate(p.payment_installments).filter(
        (i) => i.payment_status === "unpaid",
      );
      if (unpaidInsts.length === 0) continue;

      const matchingInsts = unpaidInsts.filter((inst) => {
        if (Math.abs(inst.amount_ils - receiptShekels) > 0.5) return false;
        if (Math.abs(daysBetweenIso(inst.due_date, receipt.date)) <= 14) return true;
        if (unpaidInsts.length === 1) {
          const earliest = inst.due_date < p.event_date ? inst.due_date : p.event_date;
          const latest = inst.due_date > p.event_date ? inst.due_date : p.event_date;
          return (
            daysBetweenIso(earliest, receipt.date) >= -14 &&
            daysBetweenIso(latest, receipt.date) <= 14
          );
        }
        return false;
      });
      if (matchingInsts.length >= 1) {
        const chosenInst = matchingInsts[0]!;
        exactCandidates.push({
          performance: p,
          installment: chosenInst,
          sortDate: chosenInst.due_date,
        });
        continue;
      }

      // Also allow trivial full-remaining-balance settlement of a pre-split event when all
      // remaining unpaid installments sum to the receipt amount within the schedule window.
      const summary = getInstallmentSummary(p);
      if (
        unpaidInsts.length >= 2 &&
        Math.abs(summary.unpaidAmountIls - receiptShekels) <= 0.5
      ) {
        const firstDue = unpaidInsts[0]!.due_date;
        const lastDue = unpaidInsts[unpaidInsts.length - 1]!.due_date;
        const earliest = firstDue < p.event_date ? firstDue : p.event_date;
        const latest = lastDue > p.event_date ? lastDue : p.event_date;
        if (
          daysBetweenIso(earliest, receipt.date) >= -14 &&
          daysBetweenIso(latest, receipt.date) <= 14
        ) {
          exactCandidates.push({
            performance: p,
            installment: null,
            sortDate: firstDue,
          });
        }
      }
      continue;
    }

    // Non-installment events: only untouched `unpaid` events at full price may auto-match.
    if ((p.payment_status ?? "unpaid") !== "unpaid") continue;
    if (p.price_ils === null) continue;
    const priceDiff = Math.abs(p.price_ils - receiptShekels);
    if (priceDiff > 0.5) continue;
    if (paymentRequest) {
      const diffFromEvent = daysBetweenIso(p.event_date, receipt.date);
      const inReqWindow =
        terms === "same_day"
          ? diffFromEvent >= -45 && diffFromEvent <= 30
          : diffFromEvent >= -45 && daysBetweenIso(computePerformanceDueDate(p), receipt.date) <= 14;
      if (inReqWindow) {
        exactCandidates.push({ performance: p, installment: null, sortDate: p.event_date });
      }
      continue;
    }
    if (terms === "same_day") {
      if (Math.abs(daysBetweenIso(p.event_date, receipt.date)) <= 14) {
        exactCandidates.push({ performance: p, installment: null, sortDate: p.event_date });
      }
      continue;
    }
    const dueDate = computePerformanceDueDate(p);
    const earliestAnchor = dueDate < p.event_date ? dueDate : p.event_date;
    const latestAnchor = dueDate > p.event_date ? dueDate : p.event_date;
    if (
      daysBetweenIso(earliestAnchor, receipt.date) >= -14 &&
      daysBetweenIso(latestAnchor, receipt.date) <= 14
    ) {
      exactCandidates.push({ performance: p, installment: null, sortDate: p.event_date });
    }
  }

  exactCandidates.sort((a, b) => {
    const dateCmp = a.sortDate.localeCompare(b.sortDate);
    if (dateCmp !== 0) return dateCmp;
    const evDateCmp = a.performance.event_date.localeCompare(b.performance.event_date);
    if (evDateCmp !== 0) return evDateCmp;
    const timeCmp = (a.performance.event_time ?? "99:99").localeCompare(
      b.performance.event_time ?? "99:99",
    );
    if (timeCmp !== 0) return timeCmp;
    return a.performance.id - b.performance.id;
  });

  if (paymentRequest && exactCandidates.length > 1) {
    return {
      matched: false,
      customer_id: customer.id,
      performance: null,
      reason: "multiple_matching_events",
    };
  }

  if (exactCandidates.length >= 1) {
    const chosen = exactCandidates[0]!;
    const candidate = chosen.performance;

    // If an installment match competes with any other matching event/installment, require manual review.
    const hasInstallmentCandidate = exactCandidates.some((c) => c.installment !== null);
    if (hasInstallmentCandidate && exactCandidates.length > 1) {
      return {
        matched: false,
        customer_id: customer.id,
        performance: null,
        reason: "multiple_matching_events",
      };
    }

    if (!paymentRequest) {
      // If the customer has any unpaid event or OTHER unpaid installment whose due date passed > 14
      // days before the receipt date, defer to approval so an older debt isn't accidentally skipped.
      const hasOverdueUnpaidEvent = customerOpen.some((p) => {
        if (
          normalizePaymentTerms(p.payment_terms) === "installments" &&
          p.payment_installments &&
          p.payment_installments.length > 0
        ) {
          return p.payment_installments.some(
            (i) =>
              i.payment_status === "unpaid" &&
              i.id !== chosen.installment?.id &&
              daysBetweenIso(i.due_date, receipt.date) > 14,
          );
        }
        return daysBetweenIso(computePerformanceDueDate(p), receipt.date) > 14;
      });
      if (hasOverdueUnpaidEvent) {
        return {
          matched: false,
          customer_id: customer.id,
          performance: null,
          reason: "overdue_unpaid_lesson_requires_approval",
        };
      }
    }

    // Safety check: if the customer also has >= 2 other open unpaid events whose remaining balances
    // sum to the exact document amount (e.g. two 200 ILS events + one 400 ILS event), defer to AI approval.
    const others = customerOpen.filter((p) => {
      const rem = getRemainingBalanceIls(p);
      if (p.id === candidate.id || rem === null || rem <= 0) return false;
      const terms = normalizePaymentTerms(p.payment_terms);
      if (paymentRequest) {
        const diffFromEvent = daysBetweenIso(p.event_date, receipt.date);
        const dueDate = computePerformanceDueDate(p);
        return diffFromEvent >= -45 && daysBetweenIso(dueDate, receipt.date) <= 31;
      }
      if (terms === "same_day") {
        return Math.abs(daysBetweenIso(p.event_date, receipt.date)) <= 31;
      }
      const dueDate = computePerformanceDueDate(p);
      const earliestAnchor = dueDate < p.event_date ? dueDate : p.event_date;
      const latestAnchor = dueDate > p.event_date ? dueDate : p.event_date;
      return (
        daysBetweenIso(earliestAnchor, receipt.date) >= -14 &&
        daysBetweenIso(latestAnchor, receipt.date) <= 31
      );
    });
    if (others.length >= 2) {
      const otherSum = others.reduce((acc, e) => acc + (getRemainingBalanceIls(e) ?? 0), 0);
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
      ...(chosen.installment ? { installment_id: chosen.installment.id } : {}),
      reason: chosen.installment
        ? "exact_customer_installment_amount_date"
        : exactCandidates.length === 1
          ? "exact_customer_amount_date"
          : "earliest_unpaid_lesson_in_window",
    };
  }

  // If no single event matched and total looks like a multiple of the customer's single-event price,
  // classify clearly as a multi-event/bundle candidate for AI + approval.
  const singleLessonPrice =
    customer.lesson_default_price_ils ??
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

export interface HighConfidenceAiAutoMatch {
  customer_id: number;
  performances: Performance[];
  installment_id?: number | null;
}

/**
 * Checks whether an AI document correlation suggestion is eligible for automatic matching without
 * user approval:
 * - Positive, non-credit document
 * - `action === "match_events"` and `confidence === "high"`
 * - Non-empty `performance_ids`, all resolving to active open events in `openUnpaidEvents`
 *   (and for payment requests, none already linked to another payment request)
 * - All selected events belong to a single customer (matching `suggestion.customer_id` if set)
 * - Either:
 *   (a) For receipts: single pre-split `installments` event where a single unpaid installment matches
 *       the receipt amount (±0.5 ILS), OR
 *   (b) Untouched `unpaid` events whose prices sum to the document amount (±0.5 ILS).
 *   Ad-hoc partial payments on non-installment events NEVER auto-match.
 */
export function selectHighConfidenceAiAutoMatch(
  receipt: IncomingSumitReceipt,
  suggestion: SumitAiSuggestion | null | undefined,
  openUnpaidEvents: readonly Performance[],
): HighConfidenceAiAutoMatch | null {
  if (!suggestion || receipt.is_credit || receipt.total_agorot <= 0) return null;
  if (suggestion.action !== "match_events" || suggestion.confidence !== "high") return null;

  const paymentRequest = isPaymentRequestDoc(receipt);
  const uniqueIds = Array.from(new Set(suggestion.performance_ids));
  if (uniqueIds.length === 0) return null;

  const openById = new Map<number, Performance>();
  for (const ev of openUnpaidEvents) {
    if (ev.status === "canceled") continue;
    if (paymentRequest && ev.payment_request_doc_id) continue;
    const isInstallments = !paymentRequest && normalizePaymentTerms(ev.payment_terms) === "installments";
    if (isInstallments ? isOpenPaymentStatus(ev.payment_status) : (ev.payment_status ?? "unpaid") === "unpaid") {
      openById.set(ev.id, ev);
    }
  }

  const selected: Performance[] = [];
  for (const id of uniqueIds) {
    const ev = openById.get(id);
    if (!ev) return null;
    if (ev.price_ils === null || !Number.isFinite(ev.price_ils) || ev.price_ils <= 0) {
      return null;
    }
    selected.push(ev);
  }

  const customerIds = new Set(selected.map((ev) => ev.customer_id));
  if (customerIds.size !== 1) return null;
  const customerId = selected[0]!.customer_id;
  if (suggestion.customer_id !== null && suggestion.customer_id !== customerId) {
    return null;
  }

  const receiptShekels = receipt.total_agorot / 100;

  // Check single pre-split installments event matching a single unpaid installment
  if (selected.length === 1) {
    const single = selected[0]!;
    if (
      normalizePaymentTerms(single.payment_terms) === "installments" &&
      single.payment_installments &&
      single.payment_installments.length > 0
    ) {
      const unpaidInsts = sortInstallmentsByDate(single.payment_installments).filter(
        (i) => i.payment_status === "unpaid",
      );
      const explicitInst =
        suggestion.installment_id != null
          ? unpaidInsts.find((i) => i.id === suggestion.installment_id) ?? null
          : null;
      const matchingInst =
        explicitInst && Math.abs(explicitInst.amount_ils - receiptShekels) <= 0.5
          ? explicitInst
          : unpaidInsts.find((i) => Math.abs(i.amount_ils - receiptShekels) <= 0.5) ?? null;
      if (matchingInst) {
        return {
          customer_id: customerId,
          performances: selected,
          installment_id: matchingInst.id,
        };
      }
      const rem = getRemainingBalanceIls(single);
      if (rem !== null && Math.abs(rem - receiptShekels) <= 0.5) {
        return { customer_id: customerId, performances: selected };
      }
      return null;
    }
  }

  const selectedSum = selected.reduce((acc, ev) => acc + (getRemainingBalanceIls(ev) ?? 0), 0);
  if (Math.abs(selectedSum - receiptShekels) > 0.5) return null;

  selected.sort((a, b) => {
    const dateCmp = a.event_date.localeCompare(b.event_date);
    if (dateCmp !== 0) return dateCmp;
    const timeCmp = (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99");
    if (timeCmp !== 0) return timeCmp;
    return a.id - b.id;
  });

  return { customer_id: customerId, performances: selected };
}

/**
 * Produces an interactive deterministic match suggestion for a manual receipt (always reviewed by
 * the user before saving), delegating to the shared client/server matcher in `pendingReceipts.ts`.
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
  return suggestDeterministicManualReceiptMatch(
    {
      doc_date: receipt.date,
      amount_ils: receipt.total_agorot / 100,
      customer_id: opts.explicitCustomerId ?? null,
      customer_name: receipt.customer,
      customer_phone: receipt.customer_phone ?? null,
      customer_email: receipt.customer_email ?? null,
      description: receipt.description ?? "",
      items: receipt.items,
    },
    customers,
    openUnpaidEvents,
  );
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
    const paymentRequest = isPaymentRequestDoc(receipt);
    const openEvents = openUnpaidEvents.filter(
      (e) =>
        e.status !== "canceled" &&
        (e.payment_status ?? "unpaid") === "unpaid" &&
        (!paymentRequest || !e.payment_request_doc_id),
    );
    const openCustomerIds = new Set(openEvents.map((e) => e.customer_id));
    const receiptTokens = nameTokens(`${receipt.customer} ${receipt.description ?? ""}`);

    const customerScores = new Map<number, number>();
    for (const c of customers) {
      customerScores.set(c.id, scoreCustomerRelevance(c, receipt, receiptTokens, openCustomerIds));
    }

    // Prioritize matching customers and relevant dates so eligible events are never crowded out of the prompt.
    const eligibleEvents = [...openEvents].sort((a, b) => {
      const aStrongMatch = (customerScores.get(a.customer_id) ?? 0) >= 40 ? 1 : 0;
      const bStrongMatch = (customerScores.get(b.customer_id) ?? 0) >= 40 ? 1 : 0;
      if (aStrongMatch !== bStrongMatch) return bStrongMatch - aStrongMatch;
      if (paymentRequest) {
        const aDist = Math.abs(daysBetweenIso(a.event_date, receipt.date));
        const bDist = Math.abs(daysBetweenIso(b.event_date, receipt.date));
        if (aDist !== bDist) return aDist - bDist;
      } else {
        const aPast = a.event_date <= receipt.date ? 1 : 0;
        const bPast = b.event_date <= receipt.date ? 1 : 0;
        if (aPast !== bPast) return bPast - aPast;
      }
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
      const unpaidInstallments =
        terms === "installments" && e.payment_installments
          ? e.payment_installments
              .filter((i) => i.payment_status === "unpaid")
              .map((i) => ({
                due_date: i.due_date,
                amount_ils: i.amount_ils,
                ...(i.label ? { label: i.label } : {}),
              }))
          : undefined;
      return {
        id: e.id,
        customer_id: e.customer_id,
        customer_name: e.customer_name,
        payer_name: e.customer_payer_name || undefined,
        organization: e.customer_organization || undefined,
        event_kind: e.event_kind ?? "performance",
        title: resolveEventTitle(e, runtimeCfg),
        date: e.event_date,
        price_ils: e.price_ils,
        payment_terms: terms,
        payment_due_date: computePerformanceDueDate(e),
        ...(unpaidInstallments ? { unpaid_installments: unpaidInstallments } : {}),
        is_recurring: Boolean(e.series_id),
      };
    });

    const systemPrompt = paymentRequest
      ? "You correlate incoming Hebrew/English Sumit PAYMENT REQUESTS (דרישת תשלום, NOT a receipt/payment) to open unpaid events (performances or lessons) in a music teacher & performer CRM. " +
        "Only customer_name, issue date, and total_ils are provided (no line items). " +
        "A payment request is issued to bill a customer before or after a performance/lesson or a batch of monthly lessons (for example, an institution/kindergarten/municipality/parent billed for one performance or several lessons summing to total_ils). " +
        "Real-world patterns include: Hebrew/English spelling variants, organization/municipality/kindergarten name vs contact name or payer_name, parent paying for a child, requests issued days or weeks BEFORE a scheduled performance or AFTER completed lessons, or a single request covering multiple unpaid lessons whose prices sum to total_ils (-> action='match_events' with ALL covered performance_ids). " +
        "ONLY return action='match_events' (if it matches CRM event(s)) or action='ignore' (if it clearly does not belong to any CRM customer/event). NEVER return 'prepaid_bundle' or 'append_sheet'. " +
        "Reserve confidence='high' strictly for unambiguous matches (clear customer/organization identity AND unambiguous covered event(s) whose prices sum to total_ils). Use 'medium' or 'low' whenever there is any uncertainty or multiple plausible dates/customers so the user can choose. " +
        "Only choose IDs that exist in the provided lists. Explain your reasoning concisely in Hebrew."
      : "You correlate incoming Hebrew/English Sumit receipts to pending unpaid events (performances or lessons) in a music teacher & performer CRM. " +
        "Real-world patterns include: a parent paying for a child (different first name, same surname or payer_name), Hebrew/English spelling variants, " +
        "one receipt paying for multiple unpaid lessons that already took place or belong to a billed month (e.g. a kindergarten/institution with weekly lessons paid together at end of month or Net+15/30/45/60, or 360 ILS for two 180 ILS lessons -> ALWAYS use action='match_events' with ALL covered performance_ids, even if the receipt says 'חודשי' or has a flat monthly sum), " +
        "or a prepaid bundle/כרטיסייה paid BEFORE lessons take place (e.g. 510 ILS paid in advance for 3 future lessons -> action='prepaid_bundle' with customer_id, bundle_lesson_count=3, and any already-scheduled upcoming performance_ids to cover first). " +
        "Distinguish carefully: postpaid monthly settlement for past/same-month lessons (especially with end_of_month or net_15/30/45/60 payment_terms) is ALWAYS 'match_events', NEVER 'prepaid_bundle'. " +
        "If the receipt clearly does not belong to any CRM customer/event (e.g. external income), return action='append_sheet' with a concise Hebrew sheet_title. " +
        "Reserve confidence='high' for unambiguous matches (clear customer identity and unambiguous covered event(s)); use 'medium' or 'low' if another customer or a different set of dates could plausibly explain the payment. " +
        "Only choose IDs that exist in the provided lists. Explain your reasoning concisely in Hebrew.";

    const userPayload = paymentRequest
      ? {
          payment_request: {
            doc_id: receipt.doc_id,
            number: receipt.number ?? null,
            issue_date: receipt.date,
            customer_name: receipt.customer,
            total_ils: receipt.total_agorot / 100,
          },
          customers: candidateCustomers,
          open_unpaid_events_without_payment_request: candidateEvents,
        }
      : {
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
          enum: paymentRequest
            ? ["match_events", "ignore"]
            : ["match_events", "prepaid_bundle", "append_sheet", "ignore"],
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
      const action = paymentRequest
        ? parsed.action === "match_events" || parsed.action === "ignore"
          ? parsed.action
          : "match_events"
        : parsed.action === "match_events" ||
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
        !paymentRequest &&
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
          sheet_title:
            !paymentRequest && typeof parsed.sheet_title === "string"
              ? parsed.sheet_title.slice(0, 255)
              : undefined,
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
