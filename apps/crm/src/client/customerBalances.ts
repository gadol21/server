import { firstName, normalizePhoneForWa, resolveCustomerContact } from "../shared/contact.js";
import {
  getPaidAmountIls,
  getRemainingBalanceIls,
  isOpenForPayment,
} from "../shared/paymentBalance.js";
import { resolveProductPaymentLink } from "../shared/paymentLinks.js";
import type { AppConfigProductSummary, Customer, Performance } from "../shared/types.js";
import { fmtCurrencyIls, fmtDayMonth, localTodayIso } from "./dateUtils.js";
import {
  computePerformanceDueDate,
  getInstallmentSummary,
  hasLessonEnded,
  isUnpaidOverdueEvent,
  isVocalLessonEvent,
  isVocalStudent,
  performanceTitle,
  sortInstallmentsByDate,
  sumInstallmentAmountsIls,
} from "./performanceLabels.js";

export type BalanceEventBucket = "occurred" | "expected";
export type BalancesAudienceFilter = "all" | "students" | "performances";
export type BalancesDateMode = "due_date" | "event_date";
export const DEFAULT_BALANCES_DATE_MODE: BalancesDateMode = "due_date";

export interface CustomerBalanceEvent {
  performance: Performance;
  bucket: BalanceEventBucket;
  isOverdue: boolean;
  isPriorMonth: boolean;
  dueDate: string;
  unpaidAmount: number;
  overdueAmount: number;
  paidAmount: number;
  remainingAmount: number | null;
  paidInstallmentsCount: number;
  totalInstallmentsCount: number;
}

export interface CustomerMonthlyBalance {
  customerId: number;
  customer: Customer | null;
  customerName: string;
  subtitle: string;
  payerName: string;
  contactName: string;
  contactPhone: string;
  isStudent: boolean;
  hasLessonEvents: boolean;
  hasPerformanceEvents: boolean;
  prepaidCredits: number;
  occurredAmount: number;
  occurredCount: number;
  overdueAmount: number;
  overdueCount: number;
  withinTermsAmount: number;
  priorMonthAmount: number;
  priorMonthCount: number;
  expectedAmount: number;
  expectedCount: number;
  totalAmount: number;
  missingPriceCount: number;
  events: CustomerBalanceEvent[];
  occurredEvents: CustomerBalanceEvent[];
  expectedEvents: CustomerBalanceEvent[];
}

export interface BalancesTotals {
  occurredAmount: number;
  occurredCount: number;
  overdueAmount: number;
  overdueCount: number;
  withinTermsAmount: number;
  priorMonthAmount: number;
  priorMonthCount: number;
  expectedAmount: number;
  expectedCount: number;
  totalAmount: number;
  missingPriceCount: number;
  customerCount: number;
}

export interface MonthlyBalancesSummary {
  monthIso: string;
  dateMode: BalancesDateMode;
  rows: CustomerMonthlyBalance[];
  totals: BalancesTotals;
}

function compareBalanceEvents(a: CustomerBalanceEvent, b: CustomerBalanceEvent): number {
  return (
    a.performance.event_date.localeCompare(b.performance.event_date) ||
    (a.performance.event_time ?? "99:99").localeCompare(b.performance.event_time ?? "99:99") ||
    a.performance.id - b.performance.id
  );
}

function buildSubtitle(customer: Customer | null, samplePerformance: Performance): string {
  const parts = customer
    ? [customer.organization, customer.city, customer.role]
    : [samplePerformance.customer_organization];
  const unique: string[] = [];
  for (const raw of parts) {
    const trimmed = (raw ?? "").trim();
    if (trimmed && !unique.includes(trimmed)) {
      unique.push(trimmed);
    }
  }
  const payer = (customer?.payer_name ?? samplePerformance.customer_payer_name ?? "").trim();
  if (payer) {
    unique.unshift(`משלם: ${payer}`);
  }
  return unique.join(" · ");
}

export function summarizeBalanceRows(rows: readonly CustomerMonthlyBalance[]): BalancesTotals {
  let occurredAmount = 0;
  let occurredCount = 0;
  let overdueAmount = 0;
  let overdueCount = 0;
  let withinTermsAmount = 0;
  let priorMonthAmount = 0;
  let priorMonthCount = 0;
  let expectedAmount = 0;
  let expectedCount = 0;
  let totalAmount = 0;
  let missingPriceCount = 0;

  for (const row of rows) {
    occurredAmount += row.occurredAmount;
    occurredCount += row.occurredCount;
    overdueAmount += row.overdueAmount;
    overdueCount += row.overdueCount;
    withinTermsAmount += row.withinTermsAmount;
    priorMonthAmount += row.priorMonthAmount;
    priorMonthCount += row.priorMonthCount;
    expectedAmount += row.expectedAmount;
    expectedCount += row.expectedCount;
    totalAmount += row.totalAmount;
    missingPriceCount += row.missingPriceCount;
  }

  return {
    occurredAmount,
    occurredCount,
    overdueAmount,
    overdueCount,
    withinTermsAmount,
    priorMonthAmount,
    priorMonthCount,
    expectedAmount,
    expectedCount,
    totalAmount,
    missingPriceCount,
    customerCount: rows.length,
  };
}

/**
 * Computes per-customer unpaid balances through the end of a selected calendar month (`YYYY-MM`),
 * split into `occurred` ("התקיים") and `expected` ("צפוי").
 * - `due_date` (default): includes only open events (or split installments) whose payment due date
 *   falls on or before the end of `monthIso`, so deferred terms (e.g. `net_15`, `net_30`) appear
 *   in their payment month without mixing in next month's lessons.
 * - `event_date`: includes open events whose event date (or advance due date) falls on or before
 *   the end of `monthIso`.
 */
export function computeMonthlyCustomerBalances(
  customers: readonly Customer[],
  performances: readonly Performance[],
  products: Record<string, AppConfigProductSummary>,
  monthIso: string,
  now: Date = new Date(),
  todayIso: string = localTodayIso(now),
  dateMode: BalancesDateMode = DEFAULT_BALANCES_DATE_MODE,
): MonthlyBalancesSummary {
  const customerById = new Map<number, Customer>();
  for (const c of customers) {
    customerById.set(c.id, c);
  }

  const monthStartIso = `${monthIso}-01`;
  const grouped = new Map<number, CustomerBalanceEvent[]>();

  for (const p of performances) {
    if (!isOpenForPayment(p)) continue;

    const summary = getInstallmentSummary(p, todayIso);
    const dueDate = computePerformanceDueDate(p);
    const eventMonth = p.event_date.slice(0, 7);
    const dueMonth = dueDate.slice(0, 7);

    let effectiveDueDate = dueDate;
    let unpaidAmount: number;
    let overdueAmount: number;
    let remainingAmount: number | null;
    let isOverdue: boolean;

    if (dateMode === "due_date") {
      if (summary.hasInstallments && p.payment_installments) {
        const unpaidDueInScope = sortInstallmentsByDate(p.payment_installments).filter(
          (inst) => inst.payment_status !== "paid" && inst.due_date.slice(0, 7) <= monthIso,
        );
        if (unpaidDueInScope.length === 0) continue;
        effectiveDueDate = unpaidDueInScope[0]!.due_date;
        unpaidAmount = sumInstallmentAmountsIls(unpaidDueInScope);
        remainingAmount = unpaidAmount;
        const overdueInScope = unpaidDueInScope.filter((inst) => {
          const snoozed =
            Boolean(inst.reminder_snoozed_until) && todayIso < inst.reminder_snoozed_until!;
          return !snoozed && todayIso > inst.due_date;
        });
        overdueAmount = sumInstallmentAmountsIls(overdueInScope);
        isOverdue = overdueInScope.length > 0;
      } else {
        if (dueMonth > monthIso) continue;
        isOverdue = isUnpaidOverdueEvent(p, now, todayIso);
        remainingAmount = getRemainingBalanceIls(p);
        unpaidAmount = remainingAmount ?? 0;
        overdueAmount = isOverdue ? unpaidAmount : 0;
      }
    } else {
      // Include everything open up through the end of `monthIso` (including advance due dates in `monthIso`).
      if (eventMonth > monthIso && dueMonth > monthIso) continue;
      isOverdue = isUnpaidOverdueEvent(p, now, todayIso);
      remainingAmount = getRemainingBalanceIls(p);
      unpaidAmount = remainingAmount ?? 0;
      overdueAmount = summary.hasInstallments
        ? summary.overdueAmountIls
        : isOverdue
          ? unpaidAmount
          : 0;
    }

    const isPriorMonth =
      dateMode === "due_date"
        ? effectiveDueDate < monthStartIso
        : p.event_date < monthStartIso || effectiveDueDate < monthStartIso;
    const ended = hasLessonEnded(p, now, todayIso);
    const bucket: BalanceEventBucket = ended || isOverdue ? "occurred" : "expected";
    const paidAmount = getPaidAmountIls(p);

    const entry: CustomerBalanceEvent = {
      performance: p,
      bucket,
      isOverdue,
      isPriorMonth,
      dueDate: effectiveDueDate,
      unpaidAmount,
      overdueAmount,
      paidAmount,
      remainingAmount,
      paidInstallmentsCount: summary.paidCount,
      totalInstallmentsCount: summary.totalCount,
    };
    const existing = grouped.get(p.customer_id);
    if (existing) {
      existing.push(entry);
    } else {
      grouped.set(p.customer_id, [entry]);
    }
  }

  const rows: CustomerMonthlyBalance[] = [];

  for (const [customerId, events] of grouped.entries()) {
    events.sort(compareBalanceEvents);
    const customer = customerById.get(customerId) ?? null;
    const sample = events[0]!.performance;

    let occurredAmount = 0;
    let occurredCount = 0;
    let overdueAmount = 0;
    let overdueCount = 0;
    let priorMonthAmount = 0;
    let priorMonthCount = 0;
    let expectedAmount = 0;
    let expectedCount = 0;
    let missingPriceCount = 0;
    let hasLessonEvents = false;
    let hasPerformanceEvents = false;
    const occurredEvents: CustomerBalanceEvent[] = [];
    const expectedEvents: CustomerBalanceEvent[] = [];

    for (const item of events) {
      const p = item.performance;
      const remaining = item.remainingAmount;
      if (item.totalInstallmentsCount === 0 && (remaining === null || remaining === undefined)) {
        missingPriceCount += 1;
      }
      const numericPrice = item.unpaidAmount;

      if (item.isPriorMonth) {
        priorMonthAmount += numericPrice;
        priorMonthCount += 1;
      }

      if (isVocalLessonEvent(p, products)) {
        hasLessonEvents = true;
      } else {
        hasPerformanceEvents = true;
      }

      if (item.bucket === "occurred") {
        occurredAmount += numericPrice;
        occurredCount += 1;
        occurredEvents.push(item);
        if (item.isOverdue) {
          overdueAmount += item.overdueAmount;
          overdueCount += 1;
        }
      } else {
        expectedAmount += numericPrice;
        expectedCount += 1;
        expectedEvents.push(item);
      }
    }

    const contact = customer
      ? resolveCustomerContact(customer)
      : {
          name: (sample.customer_payer_name ?? "").trim() || sample.customer_name,
          phone: (sample.customer_payer_phone ?? "").trim() || sample.customer_phone,
          email: (sample.customer_payer_email ?? "").trim(),
          hasPayer: Boolean(sample.customer_payer_name?.trim() || sample.customer_payer_phone?.trim()),
        };

    const isStudent = customer
      ? isVocalStudent(customer, products)
      : hasLessonEvents && !hasPerformanceEvents;

    rows.push({
      customerId,
      customer,
      customerName: customer?.full_name ?? sample.customer_name,
      subtitle: buildSubtitle(customer, sample),
      payerName: (customer?.payer_name ?? sample.customer_payer_name ?? "").trim(),
      contactName: contact.name,
      contactPhone: contact.phone,
      isStudent,
      hasLessonEvents,
      hasPerformanceEvents,
      prepaidCredits: customer?.prepaid_lesson_credits ?? 0,
      occurredAmount,
      occurredCount,
      overdueAmount,
      overdueCount,
      withinTermsAmount: Math.max(0, occurredAmount - overdueAmount),
      priorMonthAmount,
      priorMonthCount,
      expectedAmount,
      expectedCount,
      totalAmount: occurredAmount + expectedAmount,
      missingPriceCount,
      events,
      occurredEvents,
      expectedEvents,
    });
  }

  rows.sort(
    (a, b) =>
      b.occurredAmount - a.occurredAmount ||
      b.totalAmount - a.totalAmount ||
      a.customerName.localeCompare(b.customerName, "he"),
  );

  return {
    monthIso,
    dateMode,
    rows,
    totals: summarizeBalanceRows(rows),
  };
}

export function filterCustomerBalanceRows(
  rows: readonly CustomerMonthlyBalance[],
  query: string,
  audience: BalancesAudienceFilter,
  products: Record<string, AppConfigProductSummary>,
): CustomerMonthlyBalance[] {
  const q = query.trim().toLowerCase();
  const qDigits = q.replace(/\D/g, "");

  return rows.filter((row) => {
    if (audience === "students" && !row.isStudent && !row.hasLessonEvents) {
      return false;
    }
    if (audience === "performances" && !row.hasPerformanceEvents && row.isStudent) {
      return false;
    }

    if (!q) return true;

    const eventTitles = row.events.map((e) => performanceTitle(e.performance, products)).join(" ");
    const hay = [
      row.customerName,
      row.payerName,
      row.subtitle,
      row.customer?.email ?? "",
      row.customer?.payer_email ?? "",
      row.customer?.notes ?? "",
      eventTitles,
    ]
      .join(" ")
      .toLowerCase();

    if (hay.includes(q)) return true;

    if (qDigits) {
      const phones = [row.contactPhone, row.customer?.phone ?? "", row.customer?.payer_phone ?? ""];
      if (phones.some((ph) => ph.replace(/\D/g, "").includes(qDigits))) {
        return true;
      }
    }

    return false;
  });
}

/**
 * Resolves a shared Sumit payment link across selected balance events.
 * Returns the link only when a single unambiguous link applies to the selection.
 */
export function resolveBalancePaymentLink(
  events: readonly CustomerBalanceEvent[],
  products: Record<string, AppConfigProductSummary>,
): string {
  const links = new Set<string>();

  for (const { performance } of events) {
    if (performance.product_key && products[performance.product_key]) {
      const resolved = resolveProductPaymentLink(
        products[performance.product_key],
        performance.duration_minutes,
      ).link;
      if (resolved) {
        links.add(resolved);
      }
    }
  }

  return links.size === 1 ? Array.from(links)[0]! : "";
}

export function buildBalanceWhatsappUrl(phone: string, text: string): string | null {
  const digits = normalizePhoneForWa(phone);
  if (!digits) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function buildBalanceRequestMessage(options: {
  recipientName: string;
  selectedEvents: readonly CustomerBalanceEvent[];
  products: Record<string, AppConfigProductSummary>;
  businessName?: string;
}): { text: string; totalAmount: number; paymentLink: string; hasMissingPrices: boolean } {
  const { recipientName, selectedEvents, products, businessName } = options;
  const greetingName = firstName(recipientName);
  const occurred = selectedEvents.filter((e) => e.bucket === "occurred");
  const expected = selectedEvents.filter((e) => e.bucket === "expected");

  const itemNounPlural = "האירועים";
  const itemNounSingular = "האירוע";

  const hasPriorMonths = selectedEvents.some((e) => e.isPriorMonth);
  let intro: string;
  if (occurred.length > 0 && expected.length === 0) {
    intro =
      occurred.length === 1
        ? `מזכירה לגבי הסדרת התשלום עבור ${itemNounSingular} שהתקיים:`
        : `מזכירה לגבי הסדרת התשלום עבור ${occurred.length} ${itemNounPlural} שהתקיימו:`;
  } else if (occurred.length > 0 && expected.length > 0) {
    intro = hasPriorMonths
      ? `שולחת פירוט לתשלום מרוכז (${itemNounPlural} שהתקיימו והצפויים עד סוף החודש):`
      : `שולחת פירוט לתשלום מרוכז (${itemNounPlural} שהתקיימו והצפויים החודש):`;
  } else {
    intro =
      expected.length === 1
        ? `שולחת פירוט להסדרת תשלום מראש עבור ${itemNounSingular} הקרוב:`
        : `שולחת פירוט להסדרת תשלום מראש עבור ${expected.length} ${itemNounPlural} המתוכננים החודש:`;
  }

  let totalAmount = 0;
  let hasMissingPrices = false;
  const bulletLines = selectedEvents.map(({ performance, unpaidAmount, paidAmount, totalInstallmentsCount }) => {
    const title = performanceTitle(performance, products);
    const dateStr = fmtDayMonth(performance.event_date);
    if (totalInstallmentsCount > 0) {
      totalAmount += unpaidAmount;
      const suffix = paidAmount > 0 ? ` (יתרה לאחר תשלום ${fmtCurrencyIls(paidAmount)})` : "";
      return `• ${title} (${dateStr}) — ${fmtCurrencyIls(unpaidAmount)}${suffix}`;
    }
    const remaining = getRemainingBalanceIls(performance);
    const paid = getPaidAmountIls(performance);
    if (remaining !== null && remaining !== undefined) {
      totalAmount += remaining;
      if (performance.payment_status === "partially_paid" && paid > 0 && performance.price_ils !== null) {
        return `• ${title} (${dateStr}) — יתרה ${fmtCurrencyIls(remaining)} (שולם ${fmtCurrencyIls(paid)} מתוך ${fmtCurrencyIls(performance.price_ils)})`;
      }
      return `• ${title} (${dateStr}) — ${fmtCurrencyIls(remaining)}`;
    }
    hasMissingPrices = true;
    if (performance.payment_status === "partially_paid" && paid > 0) {
      return `• ${title} (${dateStr}) — שולם חלקית (${fmtCurrencyIls(paid)})`;
    }
    return `• ${title} (${dateStr})`;
  });

  const paymentLink = resolveBalancePaymentLink(selectedEvents, products);
  const lines: string[] = [`היי ${greetingName},`, "", intro, ...bulletLines];

  if (totalAmount > 0) {
    lines.push("", `סה״כ לתשלום: ${fmtCurrencyIls(totalAmount)}`);
  }
  if (paymentLink) {
    lines.push(`קישור לתשלום: ${paymentLink}`);
  }
  const cleanBiz = (businessName ?? "").trim();
  if (cleanBiz && cleanBiz !== "CRM לקוחות") {
    lines.push("", `תודה רבה,`, cleanBiz);
  } else {
    lines.push("", "תודה רבה!");
  }

  return {
    text: lines.join("\n"),
    totalAmount,
    paymentLink,
    hasMissingPrices,
  };
}
