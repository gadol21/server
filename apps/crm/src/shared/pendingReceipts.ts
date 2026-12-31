import {
  MANUAL_RECEIPT_DOC_ID_BASE,
  type Customer,
  type ManualPaymentMethod,
  type PaymentSource,
  type Performance,
  type SumitReceiptItem,
  type SumitReceiptRecord,
} from "./types.js";

export const MANUAL_PAYMENT_METHOD_LABELS: Record<ManualPaymentMethod, string> = {
  cash: "מזומן",
  bank_transfer: "העברה בנקאית",
  bit_paybox: "ביט / פייבוקס",
  other: "אחר",
};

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
  return receipt.status === "pending_review" && !receipt.is_credit && receipt.total_agorot > 0;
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
  selectedEvents: ReadonlyArray<Pick<Performance, "price_ils">>,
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
    if (ev.price_ils === null || !Number.isFinite(ev.price_ils) || ev.price_ils <= 0) {
      return null;
    }
    sum += ev.price_ils;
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

