import type { Customer, SumitReceiptItem, SumitReceiptRecord } from "./types.js";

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
