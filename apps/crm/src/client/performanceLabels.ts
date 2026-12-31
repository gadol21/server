import {
  computeAutoEventStatus,
  hasEventEnded,
  resolveEffectiveEventStatus,
} from "../shared/eventStatus.js";
import {
  computePaymentDueDate,
  isDeferredPaymentTerms,
  normalizePaymentTerms,
  PAYMENT_TERMS_LABELS,
} from "../shared/paymentTerms.js";
import { productTracksMissingNextEvent } from "../shared/productCapabilities.js";
import type {
  AppConfigProductSummary,
  Customer,
  EventKind,
  PaymentSource,
  PaymentStatus,
  Performance,
  PerformanceStatus,
} from "../shared/types.js";
import { localTodayIso } from "./dateUtils.js";

export {
  computePaymentDueDate,
  isDeferredPaymentTerms,
  normalizePaymentTerms,
  PAYMENT_TERMS_LABELS,
};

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
 * Past non-canceled lessons count as done automatically.
 */
export function isStudentMissingNextLesson(
  customer: Customer,
  performances: readonly Performance[],
  products: Record<string, AppConfigProductSummary>,
  todayIso: string,
  now?: Date,
): boolean {
  if (customer.status === "irrelevant") return false;
  const tracksByProduct = customer.products.some((k) =>
    productTracksMissingNextEvent(products[k], k),
  );
  const hasCredits = (customer.prepaid_lesson_credits ?? 0) > 0;
  if (!tracksByProduct && !hasCredits) return false;
  const hasUpcoming = performances.some((p) => {
    if (p.customer_id !== customer.id) return false;
    if (
      !isVocalLessonEvent(p, products) &&
      !(p.product_key ? productTracksMissingNextEvent(products[p.product_key], p.product_key) : false)
    ) {
      return false;
    }
    const status = now ? getEffectivePerformanceStatus(p, now, todayIso) : p.status;
    return status === "scheduled" && p.event_date >= todayIso;
  });
  return !hasUpcoming;
}

/**
 * Returns true once a non-canceled lesson or performance has already ended:
 * - Any prior calendar date (`event_date < todayIso`)
 * - Today (`event_date === todayIso`) when explicitly marked `completed`, or when `event_time`
 *   is set and `event_time + duration_minutes <= current local clock time`
 * Today's scheduled events without an `event_time` qualify starting the next calendar day.
 */
export function hasLessonEnded(
  p: Pick<Performance, "event_date" | "event_time" | "duration_minutes" | "status" | "event_kind">,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): boolean {
  return hasEventEnded(p, todayIso, now.getHours() * 60 + now.getMinutes());
}

/**
 * Returns the live effective lifecycle status for display and filtering.
 * Any `scheduled` event whose scheduled end time has already passed resolves to `completed`.
 */
export function getEffectivePerformanceStatus(
  p: Pick<Performance, "event_date" | "event_time" | "duration_minutes" | "status" | "event_kind">,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): PerformanceStatus {
  return resolveEffectiveEventStatus(p, todayIso, now.getHours() * 60 + now.getMinutes());
}

/**
 * Computes the automatic active lifecycle status (`scheduled` or `completed`) for a given schedule.
 */
export function computeAutoPerformanceStatus(
  event: {
    event_date: string;
    event_time: string | null | undefined;
    duration_minutes: number | null | undefined;
    event_kind?: EventKind;
  },
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): "scheduled" | "completed" {
  return computeAutoEventStatus(event, todayIso, now.getHours() * 60 + now.getMinutes());
}

/**
 * Returns true for any non-canceled unpaid lesson or performance whose payment due date has passed
 * and whose payment reminder is not currently snoozed into the future:
 * - `same_day` (default): once the event has ended (`hasLessonEnded`)
 * - `end_of_month` / `net_30` / `net_45` / `net_60`: strictly after the calculated due date (`todayIso > dueDate`)
 */
export function isUnpaidOverdueEvent(
  p: Pick<
    Performance,
    | "event_kind"
    | "event_date"
    | "event_time"
    | "duration_minutes"
    | "status"
    | "payment_status"
    | "payment_terms"
    | "payment_reminder_snoozed_until"
  >,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): boolean {
  if (p.status === "canceled") return false;
  if ((p.payment_status ?? "unpaid") !== "unpaid") return false;
  if (p.payment_reminder_snoozed_until && todayIso < p.payment_reminder_snoozed_until) {
    return false;
  }
  const terms = normalizePaymentTerms(p.payment_terms);
  if (terms === "same_day") {
    return hasLessonEnded(p, now, todayIso);
  }
  const dueDate = computePaymentDueDate(p.event_date, terms);
  return todayIso > dueDate;
}

/**
 * Groups all overdue unpaid lessons and performances by `customer_id`, sorted oldest due date first.
 */
export function groupUnpaidOverdueEvents(
  performances: readonly Performance[],
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): Map<number, Performance[]> {
  const map = new Map<number, Performance[]>();
  for (const p of performances) {
    if (!isUnpaidOverdueEvent(p, now, todayIso)) continue;
    const list = map.get(p.customer_id);
    if (list) {
      list.push(p);
    } else {
      map.set(p.customer_id, [p]);
    }
  }
  for (const list of map.values()) {
    list.sort((a, b) => {
      const aDue = computePaymentDueDate(a.event_date, a.payment_terms);
      const bDue = computePaymentDueDate(b.event_date, b.payment_terms);
      return (
        aDue.localeCompare(bDue) ||
        a.event_date.localeCompare(b.event_date) ||
        (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99") ||
        a.id - b.id
      );
    });
  }
  return map;
}

/**
 * Backwards-compatible helper checking overdue unpaid vocal lessons specifically.
 */
export function isUnpaidEndedVocalLesson(
  p: Pick<
    Performance,
    | "event_kind"
    | "product_key"
    | "event_date"
    | "event_time"
    | "duration_minutes"
    | "status"
    | "payment_status"
    | "payment_terms"
    | "payment_reminder_snoozed_until"
  >,
  products: Record<string, AppConfigProductSummary>,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): boolean {
  if (!isVocalLessonEvent(p, products)) return false;
  return isUnpaidOverdueEvent(p, now, todayIso);
}

/**
 * Backwards-compatible helper grouping overdue unpaid vocal lessons by `customer_id`.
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
