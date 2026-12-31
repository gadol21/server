import { getInstallmentSummary } from "./paymentTerms.js";
import type { Performance } from "./types.js";

export function roundIls(amount: number): number {
  return Math.round(amount * 100) / 100;
}

/**
 * Returns true if the event is non-canceled and still has an open payment balance
 * (`unpaid` or `partially_paid`).
 */
export function isOpenForPayment(
  p: Pick<Performance, "status" | "payment_status">,
): boolean {
  if (p.status === "canceled") return false;
  const st = p.payment_status ?? "unpaid";
  return st === "unpaid" || st === "partially_paid";
}

/**
 * Returns true if the payment status itself represents an open balance
 * (`unpaid` or `partially_paid`).
 */
export function isOpenPaymentStatus(
  status: Performance["payment_status"] | undefined,
): boolean {
  const st = status ?? "unpaid";
  return st === "unpaid" || st === "partially_paid";
}

/**
 * Returns the cumulative amount already paid towards this event in ILS.
 */
export function getPaidAmountIls(
  p: Pick<
    Performance,
    "payment_status" | "price_ils" | "paid_amount_ils" | "payment_terms" | "payment_installments"
  >,
): number {
  const summary = getInstallmentSummary(p);
  if (summary.hasInstallments) {
    return roundIls(summary.paidAmountIls);
  }
  const st = p.payment_status ?? "unpaid";
  if (st === "unpaid") return 0;
  if (st === "partially_paid") {
    const raw = p.paid_amount_ils ?? 0;
    return Number.isFinite(raw) && raw > 0 ? roundIls(raw) : 0;
  }
  // st === "paid"
  if (p.paid_amount_ils !== undefined && Number.isFinite(p.paid_amount_ils) && p.paid_amount_ils > 0) {
    return roundIls(p.paid_amount_ils);
  }
  if (p.price_ils !== null && p.price_ils !== undefined && Number.isFinite(p.price_ils) && p.price_ils > 0) {
    return roundIls(p.price_ils);
  }
  return 0;
}

/**
 * Returns the remaining unpaid balance for this event in ILS:
 * - `0` when fully `paid`
 * - Sum of unpaid installments when `payment_terms === "installments"`
 * - `null` when `price_ils` is unknown (`null`)
 * - `max(0, price_ils - paid_amount_ils)` when `unpaid` or `partially_paid`
 */
export function getRemainingBalanceIls(
  p: Pick<
    Performance,
    "payment_status" | "price_ils" | "paid_amount_ils" | "payment_terms" | "payment_installments"
  >,
): number | null {
  const st = p.payment_status ?? "unpaid";
  if (st === "paid") return 0;
  const summary = getInstallmentSummary(p);
  if (summary.hasInstallments) {
    return roundIls(summary.unpaidAmountIls);
  }
  if (p.price_ils === null || p.price_ils === undefined || !Number.isFinite(p.price_ils)) {
    return null;
  }
  const paid = st === "partially_paid" ? Math.max(0, p.paid_amount_ils ?? 0) : 0;
  return roundIls(Math.max(0, p.price_ils - paid));
}
