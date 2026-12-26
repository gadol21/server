import type {
  AppConfigProductSummary,
  Customer,
  PaymentSource,
  PaymentStatus,
  Performance,
  PerformanceStatus,
} from "../shared/types.js";
import { localTodayIso } from "./dateUtils.js";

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

export function isVocalLessonEvent(
  p: Pick<Performance, "event_kind" | "product_key">,
  products: Record<string, AppConfigProductSummary>,
): boolean {
  if (p.event_kind === "lesson") return true;
  if (p.event_kind === "performance") return false;
  return isLessonProductKey(p.product_key, products);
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
      isVocalLessonEvent(p, products) &&
      p.status === "scheduled" &&
      p.event_date >= todayIso,
  );
  return !hasUpcoming;
}

/**
 * Returns true once a non-canceled lesson has already ended:
 * - Any prior calendar date (`event_date < todayIso`)
 * - Today (`event_date === todayIso`) when explicitly marked `completed`, or when `event_time`
 *   is set and `event_time + duration_minutes <= current local clock time`
 * Today's scheduled lessons without an `event_time` qualify starting the next calendar day.
 */
export function hasLessonEnded(
  p: Pick<Performance, "event_date" | "event_time" | "duration_minutes" | "status">,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): boolean {
  if (p.status === "canceled") return false;
  if (p.event_date < todayIso) return true;
  if (p.event_date > todayIso) return false;
  if (p.status === "completed") return true;

  const timeStr = p.event_time?.trim() ?? "";
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr);
  if (!match) return false;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return false;

  const duration =
    typeof p.duration_minutes === "number" &&
    Number.isFinite(p.duration_minutes) &&
    p.duration_minutes > 0
      ? p.duration_minutes
      : 45;
  const endMinutes = hours * 60 + minutes + duration;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return nowMinutes >= endMinutes;
}

/**
 * Returns true for a non-canceled vocal coaching lesson whose payment is still unsettled (`unpaid`)
 * and whose scheduled time has already ended (or was marked completed today / occurred on a prior day).
 */
export function isUnpaidEndedVocalLesson(
  p: Pick<
    Performance,
    "event_kind" | "product_key" | "event_date" | "event_time" | "duration_minutes" | "status" | "payment_status"
  >,
  products: Record<string, AppConfigProductSummary>,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): boolean {
  if (!isVocalLessonEvent(p, products)) return false;
  if (p.status === "canceled") return false;
  if ((p.payment_status ?? "unpaid") !== "unpaid") return false;
  return hasLessonEnded(p, now, todayIso);
}

/**
 * Groups all unpaid ended vocal lessons by `customer_id`, sorted oldest-first per student.
 */
export function groupUnpaidEndedVocalLessons(
  performances: readonly Performance[],
  products: Record<string, AppConfigProductSummary>,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): Map<number, Performance[]> {
  const map = new Map<number, Performance[]>();
  for (const p of performances) {
    if (!isUnpaidEndedVocalLesson(p, products, now, todayIso)) continue;
    const list = map.get(p.customer_id);
    if (list) {
      list.push(p);
    } else {
      map.set(p.customer_id, [p]);
    }
  }
  for (const list of map.values()) {
    list.sort(
      (a, b) =>
        a.event_date.localeCompare(b.event_date) ||
        (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99") ||
        a.id - b.id,
    );
  }
  return map;
}
