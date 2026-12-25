import type {
  AppConfigProductSummary,
  Customer,
  PaymentSource,
  PaymentStatus,
  Performance,
  PerformanceStatus,
} from "../shared/types.js";

export const PERFORMANCE_STATUS_META: Record<
  PerformanceStatus,
  { label: string; toneClass: string }
> = {
  scheduled: { label: "מתוכנן", toneClass: "perf-tone-scheduled" },
  completed: { label: "התקיים", toneClass: "perf-tone-completed" },
  canceled: { label: "בוטל", toneClass: "perf-tone-canceled" },
};

export const PAYMENT_STATUS_META: Record<
  PaymentStatus,
  { label: string; toneClass: string }
> = {
  unpaid: { label: "טרם שולם", toneClass: "pay-tone-unpaid" },
  paid: { label: "שולם", toneClass: "pay-tone-paid" },
  waived: { label: "פטור", toneClass: "pay-tone-waived" },
};

export const PAYMENT_SOURCE_LABELS: Record<PaymentSource, string> = {
  none: "",
  sumit: "Sumit",
  manual: "ידני",
  manual_cash: "מזומן",
  bundle: "כרטיסייה",
};

export function performanceTitle(
  p: Pick<Performance, "product_key" | "customer_name" | "event_kind">,
  products: Record<string, { title: string }>,
): string {
  if (p.product_key && p.product_key !== "general" && products[p.product_key]?.title) {
    return products[p.product_key]!.title;
  }
  return p.event_kind === "lesson" ? "שיעור פיתוח קול" : "הופעה";
}

export function isLessonProductKey(
  key: string | null | undefined,
  products: Record<string, AppConfigProductSummary>,
): boolean {
  if (!key) return false;
  return products[key]?.kind === "lesson" || key === "vocal_lesson";
}

export function isVocalStudent(
  customer: Pick<Customer, "products" | "lesson_default_price_ils" | "prepaid_lesson_credits">,
  products: Record<string, AppConfigProductSummary>,
): boolean {
  if (customer.products.some((k) => isLessonProductKey(k, products))) return true;
  if ((customer.prepaid_lesson_credits ?? 0) > 0) return true;
  return false;
}

/**
 * Returns true if an active vocal student currently has no upcoming scheduled lesson on or after today.
 * Past non-canceled lessons count as done even before manually clicked "התקיים".
 */
export function isStudentMissingNextLesson(
  customer: Customer,
  performances: readonly Performance[],
  products: Record<string, AppConfigProductSummary>,
  todayIso: string,
): boolean {
  if (customer.status === "irrelevant") return false;
  if (!isVocalStudent(customer, products)) return false;
  const hasUpcoming = performances.some(
    (p) =>
      p.customer_id === customer.id &&
      p.event_kind === "lesson" &&
      p.status === "scheduled" &&
      p.event_date >= todayIso,
  );
  return !hasUpcoming;
}
