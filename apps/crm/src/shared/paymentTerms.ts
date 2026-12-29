import { PAYMENT_TERMS, type PaymentTerms } from "./types.js";

export const DEFAULT_PAYMENT_TERMS: PaymentTerms = "same_day";

export const PAYMENT_TERMS_LABELS: Record<PaymentTerms, string> = {
  same_day: "באותו היום",
  end_of_month: "בסוף החודש",
  net_30: "שוטף + 30",
  net_45: "שוטף + 45",
  net_60: "שוטף + 60",
};

const PAYMENT_TERMS_SET = new Set<string>(PAYMENT_TERMS);

export function normalizePaymentTerms(raw: unknown): PaymentTerms {
  if (typeof raw === "string" && PAYMENT_TERMS_SET.has(raw)) {
    return raw as PaymentTerms;
  }
  return DEFAULT_PAYMENT_TERMS;
}

export function isDeferredPaymentTerms(terms: PaymentTerms | null | undefined): boolean {
  return normalizePaymentTerms(terms) !== "same_day";
}

function formatUtcIsoDate(dt: Date): string {
  const yy = String(dt.getUTCFullYear()).padStart(4, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * Computes the calendar due date (YYYY-MM-DD) for an event under Israeli payment terms:
 * - `same_day`: the event date itself
 * - `end_of_month`: the last calendar day of the event's month (שוטף)
 * - `net_30` / `net_45` / `net_60`: end of the event's month + 30 / 45 / 60 calendar days (שוטף + X)
 */
export function computePaymentDueDate(
  eventDateIso: string,
  terms: PaymentTerms | null | undefined = DEFAULT_PAYMENT_TERMS,
): string {
  const normalized = normalizePaymentTerms(terms);
  if (normalized === "same_day") return eventDateIso;

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(eventDateIso.trim());
  if (!match) return eventDateIso;

  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10); // 1..12
  // Day 0 of the next month (month index `month` in 0-based UTC) is the exact last day of `month`.
  const extraDays =
    normalized === "end_of_month"
      ? 0
      : normalized === "net_30"
        ? 30
        : normalized === "net_45"
          ? 45
          : 60;
  const due = new Date(Date.UTC(year, month, extraDays));
  return formatUtcIsoDate(due);
}

export const PAYMENT_REMINDER_SNOOZE_PRESETS = [
  "tomorrow",
  "next_week",
  "next_month",
] as const;

export type PaymentReminderSnoozePreset = (typeof PAYMENT_REMINDER_SNOOZE_PRESETS)[number];

export const PAYMENT_REMINDER_SNOOZE_LABELS: Record<PaymentReminderSnoozePreset, string> = {
  tomorrow: "למחר",
  next_week: "לשבוע הבא",
  next_month: "לחודש הבא",
};

/**
 * Computes the wake-up calendar date (YYYY-MM-DD) for a payment reminder snooze preset:
 * - `tomorrow`: today + 1 day
 * - `next_week`: today + 7 days
 * - `next_month`: same day next calendar month, clamped to the last day of that month
 */
export function computeReminderSnoozeDate(
  todayIso: string,
  preset: PaymentReminderSnoozePreset,
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayIso.trim());
  if (!match) return todayIso;

  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10); // 1..12
  const day = Number.parseInt(match[3]!, 10);

  if (preset === "tomorrow") {
    return formatUtcIsoDate(new Date(Date.UTC(year, month - 1, day + 1)));
  }
  if (preset === "next_week") {
    return formatUtcIsoDate(new Date(Date.UTC(year, month - 1, day + 7)));
  }
  // `month` (1..12) is the 0-based index of the following calendar month.
  const targetLastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return formatUtcIsoDate(new Date(Date.UTC(year, month, Math.min(day, targetLastDay))));
}

