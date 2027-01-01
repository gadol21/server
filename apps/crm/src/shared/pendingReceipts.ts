import { getRemainingBalanceIls, isOpenForPayment } from "./paymentBalance.js";
import {
  computePerformanceDueDate,
  normalizePaymentTerms,
  sortInstallmentsByDate,
} from "./paymentTerms.js";
import {
  MANUAL_RECEIPT_DOC_ID_BASE,
  SUMIT_DOC_TYPE_PAYMENT_REQUEST,
  type Customer,
  type ManualPaymentMethod,
  type PaymentSource,
  type Performance,
  type SumitAiSuggestion,
  type SumitReceiptItem,
  type SumitReceiptRecord,
} from "./types.js";

export const MANUAL_PAYMENT_METHOD_LABELS: Record<ManualPaymentMethod, string> = {
  cash: "מזומן",
  bank_transfer: "העברה בנקאית",
  bit_paybox: "ביט / פייבוקס",
  other: "אחר",
};

export function isPaymentRequestDoc(doc: { doc_type?: number | null }): boolean {
  return doc.doc_type === SUMIT_DOC_TYPE_PAYMENT_REQUEST;
}

export function isManualReceipt(
  receipt: Pick<SumitReceiptRecord, "doc_id" | "source">,
): boolean {
  return receipt.source === "manual" || receipt.doc_id >= MANUAL_RECEIPT_DOC_ID_BASE;
}

/**
 * Formats a concise human-readable receipt identifier (e.g. `#1042` or `קבלה ידנית`),
 * hiding synthetic manual `doc_id`s when the user did not enter a physical receipt number.
 */
export function formatReceiptNumberLabel(
  receipt: Pick<SumitReceiptRecord, "doc_id" | "doc_number" | "source">,
): string {
  if (receipt.doc_number !== null && receipt.doc_number !== undefined) {
    return `#${receipt.doc_number}`;
  }
  if (isManualReceipt(receipt)) {
    return "ידנית";
  }
  return `#${receipt.doc_id}`;
}

export function formatReceiptPaymentMethodLabel(
  method: ManualPaymentMethod | null | undefined,
): string {
  if (!method) return "";
  return MANUAL_PAYMENT_METHOD_LABELS[method] ?? "";
}

/** Maps a receipt record to the corresponding `Performance.payment_source` value. */
export function receiptToPaymentSource(
  receipt: Pick<SumitReceiptRecord, "doc_id" | "source" | "payment_method">,
): PaymentSource {
  if (isManualReceipt(receipt)) {
    return receipt.payment_method === "cash" ? "manual_cash" : "manual";
  }
  return "sumit";
}

const QUOTES_RE = /["'״׳`´“”‘’]/g;

export const BUNDLE_RECEIPT_KEYWORDS = [
  "כרטיסי",
  "חביל",
  "מנוי",
  "שיעורים",
  "חודשי",
  "bundle",
  "package",
] as const;

export function normalizePendingReceiptText(raw: string | null | undefined): string {
  return String(raw ?? "")
    .replace(QUOTES_RE, "")
    .toLowerCase()
    .replace(/[\s/\\\-_.:;,()[\]{}|]+/g, " ")
    .trim();
}

/**
 * Canonicalizes Israeli and international phone numbers to a digit-only key
 * matching `ingest.phoneKey` (e.g. `050-123-4567` and `+972 50 123 4567` -> `972501234567`).
 */
export function normalizePendingReceiptPhone(raw: string | null | undefined): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  const hadPlus = trimmed.startsWith("+");
  let d = trimmed.replace(/\D/g, "");
  if (!d) return "";
  let plus = hadPlus;
  if (d.startsWith("00")) {
    d = d.slice(2);
    plus = true;
  }
  let national: string;
  if (plus || d.startsWith("972")) {
    if (d.startsWith("972")) {
      national = d.slice(3).replace(/^0+/, "");
    } else {
      return d.length >= 8 && d.length <= 15 ? d : "";
    }
  } else if (d.startsWith("0")) {
    national = d.slice(1);
  } else {
    national = d;
  }
  if (/^(?:5\d{8}|7\d{8}|[23489]\d{7})$/.test(national)) {
    return `972${national}`;
  }
  return d;
}

export function normalizePendingReceiptEmail(raw: string | null | undefined): string {
  return String(raw ?? "")
    .trim()
    .replace(/^mailto:/i, "")
    .toLowerCase();
}

export function looksLikeBundleReceiptContent(input: {
  description?: string | null;
  items: readonly Pick<SumitReceiptItem, "name" | "quantity">[];
}): boolean {
  if (input.items.some((i) => i.quantity > 1.001)) return true;
  const text = [input.description ?? "", ...input.items.map((i) => i.name)]
    .join(" ")
    .toLowerCase();
  return BUNDLE_RECEIPT_KEYWORDS.some((kw) => text.includes(kw));
}

export function isSettleablePendingReceipt(receipt: SumitReceiptRecord): boolean {
  return (
    receipt.status === "pending_review" &&
    !receipt.is_credit &&
    !isPaymentRequestDoc(receipt) &&
    receipt.total_agorot > 0
  );
}

type MatchableCustomer = Pick<
  Customer,
  | "id"
  | "full_name"
  | "phone"
  | "email"
  | "organization"
  | "payer_name"
  | "payer_phone"
  | "payer_email"
>;

/**
 * Determines whether a pending Sumit receipt belongs to the given CRM customer/student.
 * Respects explicit `matched_customer_id` / `ai_suggestion.customer_id` links first to avoid
 * cross-customer false matches, and falls back to exact phone/email/name matching when unlinked.
 */
export function doesPendingReceiptMatchCustomer(
  receipt: SumitReceiptRecord,
  customer: MatchableCustomer,
): boolean {
  if (!isSettleablePendingReceipt(receipt)) return false;
  if (receipt.matched_customer_id !== null) {
    return receipt.matched_customer_id === customer.id;
  }
  if (
    receipt.ai_suggestion?.customer_id !== null &&
    receipt.ai_suggestion?.customer_id !== undefined
  ) {
    return receipt.ai_suggestion.customer_id === customer.id;
  }

  const rPhone = normalizePendingReceiptPhone(receipt.customer_phone);
  if (rPhone) {
    const cPhone = normalizePendingReceiptPhone(customer.phone);
    const pPhone = normalizePendingReceiptPhone(customer.payer_phone);
    if ((cPhone && cPhone === rPhone) || (pPhone && pPhone === rPhone)) {
      return true;
    }
  }

  const rEmail = normalizePendingReceiptEmail(receipt.customer_email);
  if (rEmail) {
    const cEmail = normalizePendingReceiptEmail(customer.email);
    const pEmail = normalizePendingReceiptEmail(customer.payer_email);
    if ((cEmail && cEmail === rEmail) || (pEmail && pEmail === rEmail)) {
      return true;
    }
  }

  const rName = normalizePendingReceiptText(receipt.customer_name);
  if (rName) {
    if (normalizePendingReceiptText(customer.full_name) === rName) return true;
    if (customer.payer_name && normalizePendingReceiptText(customer.payer_name) === rName) {
      return true;
    }
    if (customer.organization && normalizePendingReceiptText(customer.organization) === rName) {
      return true;
    }
  }

  return false;
}

/**
 * Returns settleable pending receipts matching a customer, ordered oldest-first (FIFO)
 * so earlier prepayments are settled before newer ones.
 */
export function findPendingReceiptsForCustomer(
  receipts: readonly SumitReceiptRecord[],
  customer: MatchableCustomer,
): SumitReceiptRecord[] {
  return receipts
    .filter((r) => doesPendingReceiptMatchCustomer(r, customer))
    .sort((a, b) => a.doc_date.localeCompare(b.doc_date) || a.doc_id - b.doc_id);
}

export interface PendingReceiptLessonAssessment {
  amountIls: number;
  isLikelyBundle: boolean;
  priceMismatch: boolean;
}

export function assessPendingReceiptForLesson(
  receipt: SumitReceiptRecord,
  opts: {
    lessonPriceIls?: number | null;
    customerDefaultPriceIls?: number | null;
  } = {},
): PendingReceiptLessonAssessment {
  const amountIls = Math.abs(receipt.total_agorot) / 100;
  const referencePrice =
    opts.lessonPriceIls !== undefined && opts.lessonPriceIls !== null && opts.lessonPriceIls > 0
      ? opts.lessonPriceIls
      : opts.customerDefaultPriceIls !== undefined &&
          opts.customerDefaultPriceIls !== null &&
          opts.customerDefaultPriceIls > 0
        ? opts.customerDefaultPriceIls
        : null;

  const isLikelyBundle =
    receipt.ai_suggestion?.action === "prepaid_bundle" ||
    looksLikeBundleReceiptContent(receipt) ||
    (referencePrice !== null && amountIls > referencePrice * 1.5);

  const explicitPrice =
    opts.lessonPriceIls !== undefined && opts.lessonPriceIls !== null && opts.lessonPriceIls > 0
      ? opts.lessonPriceIls
      : null;
  const priceMismatch = explicitPrice !== null && Math.abs(amountIls - explicitPrice) > 0.5;

  return { amountIls, isLikelyBundle, priceMismatch };
}

/**
 * Chooses the default pending receipt to pre-select when scheduling a new lesson.
 * Never pre-selects a bundle receipt or overrides active prepaid bundle credits.
 */
export function pickDefaultPendingReceiptDocId(
  matchingReceipts: readonly SumitReceiptRecord[],
  opts: {
    lessonPriceIls?: number | null;
    customerDefaultPriceIls?: number | null;
    prepaidCredits?: number;
  } = {},
): number | null {
  if ((opts.prepaidCredits ?? 0) > 0) return null;
  const nonBundles = matchingReceipts.filter(
    (r) => !assessPendingReceiptForLesson(r, opts).isLikelyBundle,
  );
  if (nonBundles.length === 0) return null;
  const exactPriceMatch = nonBundles.find(
    (r) => !assessPendingReceiptForLesson(r, opts).priceMismatch,
  );
  return (exactPriceMatch ?? nonBundles[0]!).doc_id;
}

export interface ReceiptEventsAmountMismatch {
  receiptAmountIls: number;
  selectedCount: number;
  selectedSumIls: number;
  differenceIls: number;
}

/**
 * Compares a receipt's amount in ILS against the sum of prices of selected events/lessons.
 * Returns mismatch details when every selected event has a positive price and the total
 * differs by more than 0.5 ILS; returns null if any selected event lacks a price or amounts match.
 */
export function assessReceiptEventsAmountMismatch(
  receiptAmountIls: number | null | undefined,
  selectedEvents: ReadonlyArray<
    Pick<Performance, "price_ils" | "payment_status" | "paid_amount_ils">
  >,
): ReceiptEventsAmountMismatch | null {
  if (
    receiptAmountIls === null ||
    receiptAmountIls === undefined ||
    !Number.isFinite(receiptAmountIls) ||
    receiptAmountIls <= 0
  ) {
    return null;
  }
  if (selectedEvents.length === 0) return null;
  let sum = 0;
  for (const ev of selectedEvents) {
    const remaining = getRemainingBalanceIls(ev);
    if (remaining === null || !Number.isFinite(remaining) || remaining <= 0) {
      return null;
    }
    sum += remaining;
  }
  const diff = receiptAmountIls - sum;
  if (Math.abs(diff) <= 0.5) return null;
  return {
    receiptAmountIls,
    selectedCount: selectedEvents.length,
    selectedSumIls: sum,
    differenceIls: diff,
  };
}

/**
 * Orders open unpaid events for receipt correlation strictly by chronological event date
 * (oldest first), naturally placing passed/up-to-date events ahead of future scheduled ones
 * without interleaving future dates by proximity. Optional `pinnedIds` (e.g. events currently
 * linked to a receipt being reassigned) stay at the top in chronological order.
 */
export function sortEventsForReceiptMatching<
  T extends Pick<Performance, "id" | "event_date" | "event_time">,
>(
  events: readonly T[],
  opts: {
    pinnedIds?: ReadonlySet<number>;
  } = {},
): T[] {
  const pinned = opts.pinnedIds;
  return [...events].sort((a, b) => {
    if (pinned && pinned.size > 0) {
      const aPinned = pinned.has(a.id) ? 1 : 0;
      const bPinned = pinned.has(b.id) ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
    }
    const dateCmp = a.event_date.localeCompare(b.event_date);
    if (dateCmp !== 0) return dateCmp;
    const timeCmp = (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99");
    if (timeCmp !== 0) return timeCmp;
    return a.id - b.id;
  });
}

/**
 * Slices a sorted receipt event list for initial display without ever cutting off passed/up-to-date
 * events (`event_date <= referenceDateIso`).
 */
export function sliceReceiptEventsForDisplay<
  T extends Pick<Performance, "event_date">,
>(
  sortedEvents: readonly T[],
  opts: {
    referenceDateIso: string;
    showAll: boolean;
    minVisible?: number;
    minFutureBuffer?: number;
  },
): { visible: T[]; hiddenCount: number; pastCount: number } {
  let pastCount = 0;
  let lastPastIndex = -1;
  for (let i = 0; i < sortedEvents.length; i += 1) {
    if (sortedEvents[i]!.event_date <= opts.referenceDateIso) {
      pastCount += 1;
      lastPastIndex = i;
    }
  }
  if (opts.showAll) {
    return { visible: [...sortedEvents], hiddenCount: 0, pastCount };
  }
  const minVisible = opts.minVisible ?? 30;
  const minFutureBuffer = opts.minFutureBuffer ?? 5;
  const limit = Math.max(minVisible, lastPastIndex + 1 + minFutureBuffer);
  if (sortedEvents.length <= limit) {
    return { visible: [...sortedEvents], hiddenCount: 0, pastCount };
  }
  return {
    visible: sortedEvents.slice(0, limit),
    hiddenCount: sortedEvents.length - limit,
    pastCount,
  };
}

function daysBetweenIsoDates(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(`${fromIso.trim()}T00:00:00Z`);
  const toMs = Date.parse(`${toIso.trim()}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return Number.POSITIVE_INFINITY;
  return Math.round((toMs - fromMs) / 86_400_000);
}

function sumPositiveEventPrices(
  events: readonly Pick<Performance, "price_ils" | "payment_status" | "paid_amount_ils">[],
): number | null {
  if (events.length === 0) return null;
  let total = 0;
  for (const ev of events) {
    const remaining = getRemainingBalanceIls(ev);
    if (remaining === null || !Number.isFinite(remaining) || remaining <= 0) {
      return null;
    }
    total += remaining;
  }
  return total;
}

function previousMonthIsoPrefix(isoDate: string): string | null {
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

function formatIlsSummary(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return `₪${Number.isInteger(rounded) ? rounded.toLocaleString("he-IL") : rounded.toFixed(2)}`;
}

export interface DeterministicManualReceiptInput {
  doc_date: string;
  amount_ils: number;
  customer_id?: number | null;
  customer_name?: string;
  customer_phone?: string | null;
  customer_email?: string | null;
  description?: string;
  items?: readonly Pick<SumitReceiptItem, "name" | "quantity">[];
}

/**
 * Pure deterministic receipt-to-lessons matcher shared between client (`ManualReceiptForm`) and
 * server (`sumitCorrelator` / `CrmService.suggestManualReceiptMatch`).
 *
 * Returns a `high`-confidence suggestion when code can match unambiguously (exact 1:1 lesson/event,
 * all passed unpaid lessons summing to the receipt, or full/same/previous calendar month summing
 * to the receipt), a `medium`-confidence suggestion for ambiguous/FIFO cases, or `null` when
 * AI / manual selection is needed.
 */
export function suggestDeterministicManualReceiptMatch(
  input: DeterministicManualReceiptInput,
  customers: readonly MatchableCustomer[],
  openUnpaidEvents: readonly Performance[],
): SumitAiSuggestion | null {
  const docDate = input.doc_date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(docDate)) return null;
  if (!Number.isFinite(input.amount_ils) || input.amount_ils <= 0) return null;

  const description = (input.description ?? "").trim();
  const items = input.items ?? (description ? [{ name: description, quantity: 1 }] : []);
  if (looksLikeBundleReceiptContent({ description, items })) return null;

  let targetCustomer: MatchableCustomer | null = null;
  if (input.customer_id !== undefined && input.customer_id !== null) {
    targetCustomer = customers.find((c) => c.id === input.customer_id) ?? null;
  } else {
    const rPhone = normalizePendingReceiptPhone(input.customer_phone);
    const rEmail = normalizePendingReceiptEmail(input.customer_email);
    const rName = normalizePendingReceiptText(input.customer_name);
    if (rPhone || rEmail || rName) {
      const matched = customers.filter((c) => {
        if (
          rPhone &&
          (normalizePendingReceiptPhone(c.phone) === rPhone ||
            normalizePendingReceiptPhone(c.payer_phone) === rPhone)
        ) {
          return true;
        }
        if (
          rEmail &&
          (normalizePendingReceiptEmail(c.email) === rEmail ||
            normalizePendingReceiptEmail(c.payer_email) === rEmail)
        ) {
          return true;
        }
        if (rName) {
          if (normalizePendingReceiptText(c.full_name) === rName) return true;
          if (c.payer_name && normalizePendingReceiptText(c.payer_name) === rName) return true;
          if (c.organization && normalizePendingReceiptText(c.organization) === rName) return true;
        }
        return false;
      });
      if (matched.length === 1) {
        targetCustomer = matched[0]!;
      }
    }
  }
  if (!targetCustomer) return null;

  const amountIls = input.amount_ils;
  const matchesAmount = (sum: number | null): boolean =>
    sum !== null && Math.abs(sum - amountIls) <= 0.5;

  const customerAllOpen = sortEventsForReceiptMatching(
    openUnpaidEvents.filter((e) => e.customer_id === targetCustomer.id && isOpenForPayment(e)),
  );
  if (customerAllOpen.length === 0) return null;

  // 1. Exact 1:1 deterministic match within the event / payment-terms / installment window
  type ExactMatchCandidate = {
    event: Performance;
    installmentId: number | null;
    installmentDueDate: string | null;
    installmentLabel: string;
    matchedAmountIls: number;
  };
  const exactCandidates: ExactMatchCandidate[] = [];
  for (const p of customerAllOpen) {
    const terms = normalizePaymentTerms(p.payment_terms);
    if (terms === "installments" && p.payment_installments && p.payment_installments.length > 0) {
      const unpaidInsts = sortInstallmentsByDate(p.payment_installments).filter(
        (i) => i.payment_status === "unpaid",
      );
      const matchingInst = unpaidInsts.find((inst) => {
        if (Math.abs(inst.amount_ils - amountIls) > 0.5) return false;
        if (Math.abs(daysBetweenIsoDates(inst.due_date, docDate)) <= 14) return true;
        if (unpaidInsts.length === 1) {
          const earliest = inst.due_date < p.event_date ? inst.due_date : p.event_date;
          const latest = inst.due_date > p.event_date ? inst.due_date : p.event_date;
          return (
            daysBetweenIsoDates(earliest, docDate) >= -14 &&
            daysBetweenIsoDates(latest, docDate) <= 14
          );
        }
        return false;
      });
      if (matchingInst) {
        exactCandidates.push({
          event: p,
          installmentId: matchingInst.id,
          installmentDueDate: matchingInst.due_date,
          installmentLabel: matchingInst.label,
          matchedAmountIls: matchingInst.amount_ils,
        });
        continue;
      }
      const remaining = getRemainingBalanceIls(p);
      if (remaining !== null && Math.abs(remaining - amountIls) <= 0.5 && unpaidInsts.length > 0) {
        const firstDue = unpaidInsts[0]!.due_date;
        const lastDue = unpaidInsts[unpaidInsts.length - 1]!.due_date;
        const earliest = firstDue < p.event_date ? firstDue : p.event_date;
        const latest = lastDue > p.event_date ? lastDue : p.event_date;
        if (
          daysBetweenIsoDates(earliest, docDate) >= -14 &&
          daysBetweenIsoDates(latest, docDate) <= 14
        ) {
          exactCandidates.push({
            event: p,
            installmentId: null,
            installmentDueDate: null,
            installmentLabel: "",
            matchedAmountIls: remaining,
          });
        }
      }
      continue;
    }

    const remaining = getRemainingBalanceIls(p);
    if (remaining === null || Math.abs(remaining - amountIls) > 0.5) continue;
    if (terms === "same_day") {
      if (Math.abs(daysBetweenIsoDates(p.event_date, docDate)) <= 14) {
        exactCandidates.push({
          event: p,
          installmentId: null,
          installmentDueDate: null,
          installmentLabel: "",
          matchedAmountIls: remaining,
        });
      }
      continue;
    }
    const dueDate = computePerformanceDueDate(p);
    const earliestAnchor = dueDate < p.event_date ? dueDate : p.event_date;
    const latestAnchor = dueDate > p.event_date ? dueDate : p.event_date;
    if (
      daysBetweenIsoDates(earliestAnchor, docDate) >= -14 &&
      daysBetweenIsoDates(latestAnchor, docDate) <= 14
    ) {
      exactCandidates.push({
        event: p,
        installmentId: null,
        installmentDueDate: null,
        installmentLabel: "",
        matchedAmountIls: remaining,
      });
    }
  }

  if (exactCandidates.length === 1) {
    const chosen = exactCandidates[0]!;
    const candidate = chosen.event;
    const hasOverdueUnpaidEvent = customerAllOpen.some((p) => {
      if (normalizePaymentTerms(p.payment_terms) === "installments" && p.payment_installments) {
        return p.payment_installments.some(
          (i) =>
            i.payment_status === "unpaid" &&
            i.id !== chosen.installmentId &&
            daysBetweenIsoDates(i.due_date, docDate) > 14,
        );
      }
      return (
        p.id !== candidate.id &&
        daysBetweenIsoDates(computePerformanceDueDate(p), docDate) > 14
      );
    });
    const otherRecent = customerAllOpen.filter((p) => {
      const rem = getRemainingBalanceIls(p);
      if (p.id === candidate.id || rem === null || rem <= 0) return false;
      const terms = normalizePaymentTerms(p.payment_terms);
      if (terms === "same_day") {
        return Math.abs(daysBetweenIsoDates(p.event_date, docDate)) <= 31;
      }
      const dueDate = computePerformanceDueDate(p);
      const earliestAnchor = dueDate < p.event_date ? dueDate : p.event_date;
      const latestAnchor = dueDate > p.event_date ? dueDate : p.event_date;
      return (
        daysBetweenIsoDates(earliestAnchor, docDate) >= -14 &&
        daysBetweenIsoDates(latestAnchor, docDate) <= 31
      );
    });
    const otherMultiSumMatches =
      otherRecent.length >= 2 &&
      Math.abs(
        otherRecent.reduce((acc, e) => acc + (getRemainingBalanceIls(e) ?? 0), 0) - amountIls,
      ) <= 0.5;

    if (!hasOverdueUnpaidEvent && !otherMultiSumMatches) {
      const instDetail = chosen.installmentLabel
        ? ` (${chosen.installmentLabel})`
        : chosen.installmentDueDate
          ? ` (מועד ${chosen.installmentDueDate})`
          : "";
      return {
        action: "match_events",
        customer_id: candidate.customer_id,
        performance_ids: [candidate.id],
        ...(chosen.installmentId ? { installment_id: chosen.installmentId } : {}),
        bundle_lesson_count: null,
        confidence: "high",
        reason: chosen.installmentId
          ? `התאמה מדויקת לתשלום מפוצל${instDetail} של האירוע מתאריך ${candidate.event_date} (${formatIlsSummary(chosen.matchedAmountIls)})`
          : candidate.payment_status === "partially_paid"
            ? `התאמה מדויקת ליתרה הפתוחה של האירוע מתאריך ${candidate.event_date} (${formatIlsSummary(chosen.matchedAmountIls)})`
            : `התאמה מדויקת לאירוע מתאריך ${candidate.event_date} (${formatIlsSummary(chosen.matchedAmountIls)})`,
      };
    }
  }

  const customerPastEvents = customerAllOpen.filter((e) => e.event_date <= docDate);

  // 2a. All passed/up-to-date unpaid events sum exactly to the receipt amount
  if (matchesAmount(sumPositiveEventPrices(customerPastEvents))) {
    const count = customerPastEvents.length;
    return {
      action: "match_events",
      customer_id: targetCustomer.id,
      performance_ids: customerPastEvents.map((e) => e.id),
      bundle_lesson_count: null,
      confidence: "high",
      reason:
        count === 1
          ? `נמצא מפגש פתוח אחד עד תאריך הקבלה (${customerPastEvents[0]!.event_date}) התואם בדיוק לסכום (${formatIlsSummary(amountIls)})`
          : `נמצאו ${count} מפגשים פתוחים עד תאריך הקבלה שסכומם תואם בדיוק לסכום הקבלה (${formatIlsSummary(amountIls)})`,
    };
  }

  const hasDescriptionHint = description.length > 0;

  // 2b. Full calendar month of the receipt (including any remaining lessons later in that same month)
  const docMonth = docDate.slice(0, 7);
  const fullMonthEvents = customerAllOpen.filter((e) => e.event_date.startsWith(docMonth));
  if (fullMonthEvents.length > 0 && matchesAmount(sumPositiveEventPrices(fullMonthEvents))) {
    return {
      action: "match_events",
      customer_id: targetCustomer.id,
      performance_ids: fullMonthEvents.map((e) => e.id),
      bundle_lesson_count: null,
      confidence: hasDescriptionHint ? "medium" : "high",
      reason: `נמצאו ${fullMonthEvents.length} מפגשים פתוחים בחודש ${docMonth} שסכומם תואם לסכום הקבלה (${formatIlsSummary(amountIls)})`,
    };
  }

  const sameMonthPastEvents = customerPastEvents.filter((e) => e.event_date.startsWith(docMonth));
  if (
    sameMonthPastEvents.length > 0 &&
    sameMonthPastEvents.length !== fullMonthEvents.length &&
    matchesAmount(sumPositiveEventPrices(sameMonthPastEvents))
  ) {
    return {
      action: "match_events",
      customer_id: targetCustomer.id,
      performance_ids: sameMonthPastEvents.map((e) => e.id),
      bundle_lesson_count: null,
      confidence: hasDescriptionHint ? "medium" : "high",
      reason: `נמצאו ${sameMonthPastEvents.length} מפגשים פתוחים מחודש ${docMonth} עד תאריך הקבלה שסכומם תואם לסכום הקבלה (${formatIlsSummary(amountIls)})`,
    };
  }

  const dayOfMonth = Number.parseInt(docDate.slice(8, 10), 10);
  if (Number.isFinite(dayOfMonth) && dayOfMonth <= 15) {
    const prevMonth = previousMonthIsoPrefix(docDate);
    if (prevMonth) {
      const prevMonthEvents = customerPastEvents.filter((e) => e.event_date.startsWith(prevMonth));
      if (prevMonthEvents.length > 0 && matchesAmount(sumPositiveEventPrices(prevMonthEvents))) {
        return {
          action: "match_events",
          customer_id: targetCustomer.id,
          performance_ids: prevMonthEvents.map((e) => e.id),
          bundle_lesson_count: null,
          confidence: hasDescriptionHint ? "medium" : "high",
          reason: `נמצאו ${prevMonthEvents.length} מפגשים פתוחים מחודש ${prevMonth} שסכומם תואם לסכום הקבלה (${formatIlsSummary(amountIls)})`,
        };
      }
    }
  }

  // 2c. Oldest chronological FIFO prefix summing to the receipt amount (medium confidence)
  const fifoPrefix: Performance[] = [];
  let runningSum = 0;
  for (const ev of customerPastEvents) {
    const remaining = getRemainingBalanceIls(ev);
    if (remaining === null || !Number.isFinite(remaining) || remaining <= 0) break;
    runningSum += remaining;
    fifoPrefix.push(ev);
    if (Math.abs(runningSum - amountIls) <= 0.5) {
      return {
        action: "match_events",
        customer_id: targetCustomer.id,
        performance_ids: fifoPrefix.map((e) => e.id),
        bundle_lesson_count: null,
        confidence: "medium",
        reason: `נבחרו ${fifoPrefix.length} המפגשים הפתוחים המוקדמים ביותר שסכומם תואם לסכום הקבלה (${formatIlsSummary(amountIls)})`,
      };
    }
    if (runningSum > amountIls + 0.5) break;
  }

  return null;
}


