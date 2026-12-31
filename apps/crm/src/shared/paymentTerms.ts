import {
  PAYMENT_TERMS,
  RELATIVE_PAYMENT_TERMS,
  type PaymentInstallment,
  type PaymentSource,
  type PaymentStatus,
  type PaymentTerms,
  type Performance,
  type RelativePaymentTerms,
} from "./types.js";

export const DEFAULT_PAYMENT_TERMS: RelativePaymentTerms = "same_day";

export const PAYMENT_TERMS_LABELS: Record<PaymentTerms, string> = {
  same_day: "באותו היום",
  end_of_month: "בסוף החודש",
  net_30: "שוטף + 30",
  net_45: "שוטף + 45",
  net_60: "שוטף + 60",
  specific_date: "תשלום בתאריך",
  installments: "תשלום בתאריכים (מפוצל)",
};

const PAYMENT_TERMS_SET = new Set<string>(PAYMENT_TERMS);
const RELATIVE_PAYMENT_TERMS_SET = new Set<string>(RELATIVE_PAYMENT_TERMS);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizePaymentTerms(raw: unknown): PaymentTerms {
  if (typeof raw === "string" && PAYMENT_TERMS_SET.has(raw)) {
    return raw as PaymentTerms;
  }
  return DEFAULT_PAYMENT_TERMS;
}

export function normalizeRelativePaymentTerms(raw: unknown): RelativePaymentTerms {
  if (typeof raw === "string" && RELATIVE_PAYMENT_TERMS_SET.has(raw)) {
    return raw as RelativePaymentTerms;
  }
  return DEFAULT_PAYMENT_TERMS;
}

export function isDeferredPaymentTerms(terms: PaymentTerms | null | undefined): boolean {
  return normalizePaymentTerms(terms) !== "same_day";
}

export function toAgorot(amountIls: number): number {
  return Math.round(amountIls * 100);
}

export function fromAgorot(agorot: number): number {
  return Math.round(agorot) / 100;
}

export function sumInstallmentAmountsIls(
  installments: readonly Pick<PaymentInstallment, "amount_ils">[],
): number {
  const totalAgorot = installments.reduce((acc, item) => acc + toAgorot(item.amount_ils), 0);
  return fromAgorot(totalAgorot);
}

export function doInstallmentsMatchPrice(
  priceIls: number | null | undefined,
  installments: readonly Pick<PaymentInstallment, "amount_ils">[],
): boolean {
  if (priceIls === null || priceIls === undefined || !Number.isFinite(priceIls) || priceIls <= 0) {
    return false;
  }
  if (installments.length === 0) return false;
  const totalAgorot = installments.reduce((acc, item) => acc + toAgorot(item.amount_ils), 0);
  return totalAgorot === toAgorot(priceIls);
}

function formatUtcIsoDate(dt: Date): string {
  const yy = String(dt.getUTCFullYear()).padStart(4, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function sortInstallmentsByDate<T extends Pick<PaymentInstallment, "due_date"> & { id?: number }>(
  installments: readonly T[],
): T[] {
  return [...installments].sort(
    (a, b) => a.due_date.localeCompare(b.due_date) || (a.id ?? 0) - (b.id ?? 0),
  );
}

/**
 * Computes the calendar due date (YYYY-MM-DD) for an event under Israeli payment terms:
 * - `same_day`: the event date itself
 * - `end_of_month`: the last calendar day of the event's month (שוטף)
 * - `net_30` / `net_45` / `net_60`: end of the event's month + 30 / 45 / 60 calendar days (שוטף + X)
 * - `specific_date`: the explicitly configured `explicitDueDate` (falls back to `eventDateIso`)
 * - `installments`: the earliest due date among unpaid installments (or latest installment date if settled)
 */
export function computePaymentDueDate(
  eventDateIso: string,
  terms: PaymentTerms | null | undefined = DEFAULT_PAYMENT_TERMS,
  explicitDueDate?: string | null,
  installments?: readonly Pick<PaymentInstallment, "due_date" | "payment_status">[] | null,
): string {
  const normalized = normalizePaymentTerms(terms);
  if (normalized === "same_day") return eventDateIso;

  if (normalized === "specific_date") {
    const trimmed = typeof explicitDueDate === "string" ? explicitDueDate.trim() : "";
    return ISO_DATE_RE.test(trimmed) ? trimmed : eventDateIso;
  }

  if (normalized === "installments") {
    if (installments && installments.length > 0) {
      const sorted = sortInstallmentsByDate(installments);
      const nextUnpaid = sorted.find((i) => i.payment_status === "unpaid");
      if (nextUnpaid && ISO_DATE_RE.test(nextUnpaid.due_date)) {
        return nextUnpaid.due_date;
      }
      const last = sorted[sorted.length - 1];
      if (last && ISO_DATE_RE.test(last.due_date)) {
        return last.due_date;
      }
    }
    return eventDateIso;
  }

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

export function computePerformanceDueDate(
  p: Pick<Performance, "event_date" | "payment_terms" | "payment_due_date" | "payment_installments">,
): string {
  return computePaymentDueDate(
    p.event_date,
    p.payment_terms,
    p.payment_due_date,
    p.payment_installments,
  );
}

export interface InstallmentSummary {
  hasInstallments: boolean;
  totalCount: number;
  paidCount: number;
  waivedCount: number;
  unpaidCount: number;
  totalAmountIls: number;
  paidAmountIls: number;
  waivedAmountIls: number;
  unpaidAmountIls: number;
  overdueAmountIls: number;
  overdueCount: number;
  isPartiallyPaid: boolean;
  nextUnpaidInstallment: PaymentInstallment | null;
  overdueInstallments: PaymentInstallment[];
}

export function getInstallmentSummary(
  p: Pick<Performance, "payment_terms" | "payment_installments">,
  todayIso?: string,
): InstallmentSummary {
  const raw =
    normalizePaymentTerms(p.payment_terms) === "installments" &&
    Array.isArray(p.payment_installments)
      ? sortInstallmentsByDate(p.payment_installments)
      : [];

  if (raw.length === 0) {
    return {
      hasInstallments: false,
      totalCount: 0,
      paidCount: 0,
      waivedCount: 0,
      unpaidCount: 0,
      totalAmountIls: 0,
      paidAmountIls: 0,
      waivedAmountIls: 0,
      unpaidAmountIls: 0,
      overdueAmountIls: 0,
      overdueCount: 0,
      isPartiallyPaid: false,
      nextUnpaidInstallment: null,
      overdueInstallments: [],
    };
  }

  let paidCount = 0;
  let waivedCount = 0;
  let unpaidCount = 0;
  let totalAgorot = 0;
  let paidAgorot = 0;
  let waivedAgorot = 0;
  let unpaidAgorot = 0;
  let overdueAgorot = 0;
  let nextUnpaidInstallment: PaymentInstallment | null = null;
  const overdueInstallments: PaymentInstallment[] = [];

  for (const inst of raw) {
    const ag = toAgorot(inst.amount_ils);
    totalAgorot += ag;
    if (inst.payment_status === "paid") {
      paidCount += 1;
      paidAgorot += ag;
    } else if (inst.payment_status === "waived") {
      waivedCount += 1;
      waivedAgorot += ag;
    } else {
      unpaidCount += 1;
      unpaidAgorot += ag;
      if (!nextUnpaidInstallment) {
        nextUnpaidInstallment = inst;
      }
      const isSnoozed =
        Boolean(todayIso) &&
        Boolean(inst.reminder_snoozed_until) &&
        todayIso! < inst.reminder_snoozed_until!;
      if (todayIso && !isSnoozed && todayIso > inst.due_date) {
        overdueAgorot += ag;
        overdueInstallments.push(inst);
      }
    }
  }

  return {
    hasInstallments: true,
    totalCount: raw.length,
    paidCount,
    waivedCount,
    unpaidCount,
    totalAmountIls: fromAgorot(totalAgorot),
    paidAmountIls: fromAgorot(paidAgorot),
    waivedAmountIls: fromAgorot(waivedAgorot),
    unpaidAmountIls: fromAgorot(unpaidAgorot),
    overdueAmountIls: fromAgorot(overdueAgorot),
    overdueCount: overdueInstallments.length,
    isPartiallyPaid: unpaidCount > 0 && (paidCount > 0 || waivedCount > 0),
    nextUnpaidInstallment,
    overdueInstallments,
  };
}

export function deriveAggregatePaymentFromInstallments(
  installments: readonly Pick<
    PaymentInstallment,
    "payment_status" | "payment_source" | "paid_at" | "sumit_doc_id" | "sumit_doc_number"
  >[],
): {
  payment_status: PaymentStatus;
  payment_source: PaymentSource;
  paid_at: string | null;
  sumit_doc_id: number | null;
  sumit_doc_number: number | null;
} {
  if (installments.length === 0) {
    return {
      payment_status: "unpaid",
      payment_source: "none",
      paid_at: null,
      sumit_doc_id: null,
      sumit_doc_number: null,
    };
  }
  const hasUnpaid = installments.some((i) => i.payment_status === "unpaid");
  if (hasUnpaid) {
    return {
      payment_status: "unpaid",
      payment_source: "none",
      paid_at: null,
      sumit_doc_id: null,
      sumit_doc_number: null,
    };
  }
  const paidItems = installments.filter((i) => i.payment_status === "paid");
  if (paidItems.length === 0) {
    return {
      payment_status: "waived",
      payment_source: "none",
      paid_at: null,
      sumit_doc_id: null,
      sumit_doc_number: null,
    };
  }
  const paidDates = paidItems
    .map((i) => i.paid_at)
    .filter((d): d is string => Boolean(d))
    .sort();
  const latestPaidAt = paidDates.length > 0 ? paidDates[paidDates.length - 1]! : null;
  const sources = new Set<PaymentSource>(
    paidItems
      .map((i) => i.payment_source)
      .filter((s): s is PaymentSource => Boolean(s) && s !== "none"),
  );
  const paymentSource: PaymentSource =
    sources.size === 1
      ? Array.from(sources)[0]!
      : sources.has("sumit")
        ? "sumit"
        : "manual";
  const latestWithDoc = [...paidItems]
    .reverse()
    .find((i) => i.sumit_doc_id !== null && i.sumit_doc_id !== undefined);

  return {
    payment_status: "paid",
    payment_source: paymentSource,
    paid_at: latestPaidAt,
    sumit_doc_id: latestWithDoc?.sumit_doc_id ?? null,
    sumit_doc_number: latestWithDoc?.sumit_doc_number ?? null,
  };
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


