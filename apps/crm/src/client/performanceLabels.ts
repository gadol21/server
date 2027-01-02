import { getRemainingBalanceIls, isOpenPaymentStatus } from "../shared/paymentBalance.js";
import {
  computeAutoEventStatus,
  hasEventEnded,
  resolveEffectiveEventStatus,
} from "../shared/eventStatus.js";
import {
  computePaymentDueDate,
  computePerformanceDueDate,
  doInstallmentsMatchPrice,
  getInstallmentSummary,
  isDeferredPaymentTerms,
  normalizePaymentTerms,
  normalizeRelativePaymentTerms,
  PAYMENT_TERMS_LABELS,
  sortInstallmentsByDate,
  sumInstallmentAmountsIls,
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
import { fmtDayMonth, localTodayIso } from "./dateUtils.js";

export {
  computePaymentDueDate,
  computePerformanceDueDate,
  doInstallmentsMatchPrice,
  getInstallmentSummary,
  isDeferredPaymentTerms,
  normalizePaymentTerms,
  normalizeRelativePaymentTerms,
  PAYMENT_TERMS_LABELS,
  sortInstallmentsByDate,
  sumInstallmentAmountsIls,
};

export function formatPaymentTermsBadge(
  p: Pick<Performance, "payment_terms" | "payment_due_date" | "payment_installments">,
): string {
  const terms = normalizePaymentTerms(p.payment_terms);
  if (terms === "specific_date") {
    return p.payment_due_date
      ? `תשלום ב-${fmtDayMonth(p.payment_due_date)}`
      : PAYMENT_TERMS_LABELS.specific_date;
  }
  if (terms === "installments") {
    const summary = getInstallmentSummary(p);
    if (summary.hasInstallments) {
      if (summary.isPartiallyPaid) {
        return `שולם ${summary.paidCount}/${summary.totalCount}`;
      }
      return `${summary.totalCount} תשלומים`;
    }
    return PAYMENT_TERMS_LABELS.installments;
  }
  return PAYMENT_TERMS_LABELS[terms];
}

export function getEventUnpaidAmountIls(
  p: Pick<
    Performance,
    "payment_status" | "payment_terms" | "payment_installments" | "price_ils" | "paid_amount_ils"
  >,
): number {
  return getRemainingBalanceIls(p) ?? 0;
}

export const PERFORMANCE_STATUS_META: Record<
  PerformanceStatus,
  { label: string; toneClass: string }
> = {
  scheduled: { label: "מתוכנן", toneClass: "perf-tone-scheduled" },
  completed: { label: "התקיים", toneClass: "perf-tone-completed" },
  canceled: { label: "בוטל", toneClass: "perf-tone-canceled" },
};

export type CalendarEventTone =
  | "completed-unpaid"
  | "scheduled-unpaid"
  | "scheduled-paid"
  | "completed-paid"
  | "canceled";

export const CALENDAR_EVENT_TONE_META: Record<
  CalendarEventTone,
  { label: string; toneClass: string }
> = {
  "completed-unpaid": { label: "היה ולא שולם", toneClass: "perf-cal-tone-completed-unpaid" },
  "scheduled-unpaid": { label: "לא היה ולא שולם", toneClass: "perf-cal-tone-scheduled-unpaid" },
  "scheduled-paid": { label: "לא היה ושולם", toneClass: "perf-cal-tone-scheduled-paid" },
  "completed-paid": { label: "היה ושולם", toneClass: "perf-cal-tone-completed-paid" },
  canceled: { label: "בוטל", toneClass: "perf-cal-tone-canceled" },
};

/**
 * Resolves the calendar color tone for an event from its effective lifecycle status and payment status:
 * - completed & not paid  -> red ("completed-unpaid")
 * - scheduled & not paid  -> yellow ("scheduled-unpaid")
 * - scheduled & paid      -> blue ("scheduled-paid")
 * - completed & paid      -> green ("completed-paid")
 * - canceled              -> muted strikethrough ("canceled")
 */
export function getCalendarEventTone(
  p: Pick<
    Performance,
    "event_date" | "event_time" | "duration_minutes" | "status" | "event_kind" | "payment_status"
  >,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): CalendarEventTone {
  const effectiveStatus = getEffectivePerformanceStatus(p, now, todayIso);
  if (effectiveStatus === "canceled") return "canceled";
  const isPaid = p.payment_status === "paid";
  if (effectiveStatus === "completed") {
    return isPaid ? "completed-paid" : "completed-unpaid";
  }
  return isPaid ? "scheduled-paid" : "scheduled-unpaid";
}

export function getCalendarEventToneClass(
  p: Pick<
    Performance,
    "event_date" | "event_time" | "duration_minutes" | "status" | "event_kind" | "payment_status"
  >,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): string {
  return CALENDAR_EVENT_TONE_META[getCalendarEventTone(p, now, todayIso)].toneClass;
}

export const PAYMENT_STATUS_META: Record<
  PaymentStatus,
  { label: string; toneClass: string }
> = {
  unpaid: { label: "טרם שולם", toneClass: "pay-tone-unpaid" },
  partially_paid: { label: "שולם חלקית", toneClass: "pay-tone-partial" },
  paid: { label: "שולם", toneClass: "pay-tone-paid" },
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
  return "אירוע";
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
 * Returns true if an active customer with a tracked-recurrence product or prepaid credits
 * currently has no upcoming scheduled event on or after today.
 * Past non-canceled events count as done automatically.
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
 * - `end_of_month` / `net_15` / `net_30` / `net_45` / `net_60` / `specific_date`: strictly after the due date (`todayIso > dueDate`)
 * - `installments`: when at least one unpaid, non-snoozed installment has `todayIso > due_date`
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
    | "payment_due_date"
    | "payment_installments"
    | "payment_reminder_snoozed_until"
  >,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
): boolean {
  if (p.status === "canceled") return false;
  if (!isOpenPaymentStatus(p.payment_status)) return false;
  if (p.payment_reminder_snoozed_until && todayIso < p.payment_reminder_snoozed_until) {
    return false;
  }
  const terms = normalizePaymentTerms(p.payment_terms);
  if (terms === "same_day") {
    return hasLessonEnded(p, now, todayIso);
  }
  if (terms === "installments" && p.payment_installments && p.payment_installments.length > 0) {
    return getInstallmentSummary(p, todayIso).overdueCount > 0;
  }
  const dueDate = computePerformanceDueDate(p);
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
      const aDue = computePerformanceDueDate(a);
      const bDue = computePerformanceDueDate(b);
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
    | "payment_due_date"
    | "payment_installments"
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
