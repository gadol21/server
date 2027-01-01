import { getRemainingBalanceIls, isOpenPaymentStatus } from "../shared/paymentBalance.js";
import { resolveProductPaymentLink } from "../shared/paymentLinks.js";
import {
  computePerformanceDueDate,
  normalizePaymentTerms,
  sortInstallmentsByDate,
} from "../shared/paymentTerms.js";
import type {
  PaymentLinkPreviewResponse,
  PaymentReminderItem,
  PaymentReminderPhase,
  Performance,
  RuntimeConfig,
} from "../shared/types.js";
import {
  DEFAULT_PAYMENT_LINK_TEMPLATE,
  DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE,
  DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE,
} from "./defaults.js";
import { firstName, normalizePhoneForWa } from "./mailer.js";
import { daysBetweenIso, formatHebrewDate } from "./time.js";

export type PaymentDeliveryMode = "manual_whatsapp" | "whatsapp_business_api";

export interface PreparedPaymentMessage {
  text: string;
  paymentLink: string;
  whatsappUrl: string | null;
  deliveryMode: PaymentDeliveryMode;
}

/**
 * Clean abstraction for payment link & reminder delivery.
 * Currently uses manual `wa.me` links; future WhatsApp Business API support plugs in here
 * without changing templates, reminder scheduling, or API contracts.
 */
export interface PaymentMessageSender {
  readonly mode: PaymentDeliveryMode;
  prepare(phone: string, text: string, paymentLink: string): PreparedPaymentMessage;
}

export class ManualWhatsappPaymentSender implements PaymentMessageSender {
  readonly mode: PaymentDeliveryMode = "manual_whatsapp";

  prepare(phone: string, text: string, paymentLink: string): PreparedPaymentMessage {
    const digits = normalizePhoneForWa(phone);
    const whatsappUrl = digits ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : null;
    return {
      text,
      paymentLink,
      whatsappUrl,
      deliveryMode: this.mode,
    };
  }
}

export const defaultPaymentSender: PaymentMessageSender = new ManualWhatsappPaymentSender();

export function resolveEventTitle(
  performance: Pick<Performance, "product_key" | "event_kind">,
  cfg: RuntimeConfig,
): string {
  if (
    performance.product_key &&
    performance.product_key !== "general" &&
    cfg.products[performance.product_key]?.title
  ) {
    return cfg.products[performance.product_key]!.title;
  }
  return "אירוע";
}

export function resolvePaymentLink(
  performance: Pick<Performance, "product_key" | "event_kind"> &
    Partial<Pick<Performance, "duration_minutes">>,
  cfg: RuntimeConfig,
): string {
  const duration = performance.duration_minutes;
  if (performance.product_key && cfg.products[performance.product_key]) {
    const resolved = resolveProductPaymentLink(cfg.products[performance.product_key], duration);
    if (resolved.link) return resolved.link;
  }
  return "";
}

export function renderPaymentTemplate(
  template: string,
  performance: Pick<
    Performance,
    | "customer_name"
    | "customer_payer_name"
    | "product_key"
    | "event_kind"
    | "event_date"
    | "event_time"
    | "price_ils"
  > &
    Partial<
      Pick<
        Performance,
        "duration_minutes" | "payment_status" | "paid_amount_ils" | "payment_terms" | "payment_installments"
      >
    >,
  cfg: RuntimeConfig,
): { text: string; paymentLink: string; eventTitle: string } {
  const eventTitle = resolveEventTitle(performance, cfg);
  const paymentLink = resolvePaymentLink(performance, cfg);
  const formattedDate = formatHebrewDate(performance.event_date);
  const eventTimePart = performance.event_time ? ` בשעה ${performance.event_time}` : "";
  const effectivePrice =
    performance.payment_status === "partially_paid"
      ? getRemainingBalanceIls({
          payment_status: performance.payment_status,
          price_ils: performance.price_ils,
          paid_amount_ils: performance.paid_amount_ils,
          payment_terms: performance.payment_terms,
          payment_installments: performance.payment_installments,
        })
      : performance.price_ils;
  const priceValue =
    effectivePrice !== null && effectivePrice !== undefined
      ? `₪${Math.round(effectivePrice * 100) / 100}`
      : "";
  const pricePart = priceValue
    ? performance.payment_status === "partially_paid"
      ? `יתרה לתשלום: ${priceValue}\n`
      : `עלות: ${priceValue}\n`
    : "";
  const pricePartShort = priceValue ? ` (${priceValue})` : "";
  const paymentLinkPart = paymentLink ? `קישור לתשלום: ${paymentLink}\n` : "";
  const recipientName =
    (performance.customer_payer_name ?? "").trim() || performance.customer_name;

  const values: Record<string, string> = {
    first_name: firstName(recipientName),
    full_name: recipientName,
    event_title: eventTitle,
    event_date: formattedDate,
    event_time: performance.event_time ?? "",
    event_time_part: eventTimePart,
    price_ils: priceValue,
    price_part: pricePart,
    price_part_short: pricePartShort,
    payment_link: paymentLink,
    payment_link_part: paymentLinkPart,
    business_name: cfg.settings.business_name,
    sender_name: cfg.settings.sender_name,
  };

  const rendered = template
    .replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? (values[key] ?? match) : match))
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text: rendered, paymentLink, eventTitle };
}

export function buildPaymentLinkPreview(
  performance: Performance,
  cfg: RuntimeConfig,
  sender: PaymentMessageSender = defaultPaymentSender,
): PaymentLinkPreviewResponse {
  const template =
    cfg.settings.payment_link_whatsapp_template?.trim() || DEFAULT_PAYMENT_LINK_TEMPLATE;
  const recipientName =
    (performance.customer_payer_name ?? "").trim() || performance.customer_name;
  const recipientPhone =
    (performance.customer_payer_phone ?? "").trim() || performance.customer_phone;
  const { text, paymentLink } = renderPaymentTemplate(template, performance, cfg);
  const prepared = sender.prepare(recipientPhone, text, paymentLink);
  return {
    performance_id: performance.id,
    customer_id: performance.customer_id,
    customer_name: recipientName,
    phone: recipientPhone,
    payment_link: prepared.paymentLink,
    text: prepared.text,
    url: prepared.whatsappUrl,
    delivery_mode: prepared.deliveryMode,
  };
}

/**
 * Computes actionable day-before and day-after payment reminders for unpaid or partially paid,
 * non-canceled events. Past non-canceled lessons qualify for day-after reminders even before
 * manually clicked "התקיים".
 */
export function computePendingPaymentReminders(
  performances: readonly Performance[],
  cfg: RuntimeConfig,
  todayIsoDate: string,
  sender: PaymentMessageSender = defaultPaymentSender,
): PaymentReminderItem[] {
  const items: PaymentReminderItem[] = [];

  for (const p of performances) {
    if (p.status === "canceled") continue;
    if (!isOpenPaymentStatus(p.payment_status)) continue;
    if (p.skip_automations) continue;
    if (p.payment_reminder_dismissed_at) continue;
    if (p.payment_reminder_snoozed_until && todayIsoDate < p.payment_reminder_snoozed_until) {
      continue;
    }

    const beforeEnabled =
      p.payment_reminder_before_enabled !== undefined
        ? p.payment_reminder_before_enabled
        : Boolean(p.payment_reminders_enabled);
    const afterEnabled =
      p.payment_reminder_after_enabled !== undefined
        ? p.payment_reminder_after_enabled
        : Boolean(p.payment_reminders_enabled);
    if (!beforeEnabled && !afterEnabled) continue;

    const terms = normalizePaymentTerms(p.payment_terms);
    if (terms === "installments" && p.payment_installments && p.payment_installments.length > 0) {
      if (!afterEnabled) continue;
      const sorted = sortInstallmentsByDate(p.payment_installments);
      const totalCount = sorted.length;
      const template =
        cfg.settings.payment_reminder_after_template?.trim() ||
        DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE;
      const recipientName = (p.customer_payer_name ?? "").trim() || p.customer_name;
      const recipientPhone = (p.customer_payer_phone ?? "").trim() || p.customer_phone;

      sorted.forEach((inst, idx) => {
        if (inst.payment_status !== "unpaid") return;
        if (inst.reminder_dismissed_at) return;
        if (inst.reminder_after_sent_at) return;
        if (inst.reminder_snoozed_until && todayIsoDate < inst.reminder_snoozed_until) {
          return;
        }
        const dueDaysDiff = daysBetweenIso(todayIsoDate, inst.due_date);
        const withinAfterWindow =
          dueDaysDiff >= -60 ||
          (Boolean(inst.reminder_snoozed_until) &&
            daysBetweenIso(todayIsoDate, inst.reminder_snoozed_until!) >= -60);
        if (dueDaysDiff > -1 || !withinAfterWindow) return;

        const { text, paymentLink, eventTitle } = renderPaymentTemplate(
          template,
          {
            ...p,
            price_ils: inst.amount_ils,
            payment_status: "unpaid",
            paid_amount_ils: 0,
            payment_installments: undefined,
          },
          cfg,
        );
        const prepared = sender.prepare(recipientPhone, text, paymentLink);

        items.push({
          performance_id: p.id,
          installment_id: inst.id,
          installment_index: idx + 1,
          installment_count: totalCount,
          installment_label: inst.label || undefined,
          customer_id: p.customer_id,
          customer_name: recipientName,
          customer_phone: recipientPhone,
          event_kind: p.event_kind ?? "performance",
          event_title: eventTitle,
          event_date: p.event_date,
          event_time: p.event_time,
          price_ils: inst.amount_ils,
          payment_terms: terms,
          payment_due_date: inst.due_date,
          phase: "after",
          payment_link: prepared.paymentLink,
          message_text: prepared.text,
          whatsapp_url: prepared.whatsappUrl,
          delivery_mode: prepared.deliveryMode,
        });
      });
      continue;
    }

    const dueDate = computePerformanceDueDate(p);

    // eventDaysDiff = event_date - today (+1 means tomorrow)
    // dueDaysDiff = dueDate - today (<= -1 means payment due date has passed)
    const eventDaysDiff = daysBetweenIso(todayIsoDate, p.event_date);
    const dueDaysDiff = daysBetweenIso(todayIsoDate, dueDate);
    const snoozedForToday =
      Boolean(p.payment_reminder_snoozed_until) &&
      p.payment_reminder_snoozed_until === todayIsoDate;
    const withinAfterWindow =
      dueDaysDiff >= -60 ||
      (Boolean(p.payment_reminder_snoozed_until) &&
        daysBetweenIso(todayIsoDate, p.payment_reminder_snoozed_until!) >= -60);
    let phase: PaymentReminderPhase | null = null;

    if (
      terms === "same_day" &&
      (eventDaysDiff === 1 || (eventDaysDiff === 0 && snoozedForToday)) &&
      beforeEnabled &&
      !p.payment_reminder_before_sent_at
    ) {
      phase = "before";
    } else if (
      dueDaysDiff <= -1 &&
      withinAfterWindow &&
      afterEnabled &&
      !p.payment_reminder_after_sent_at
    ) {
      phase = "after";
    }

    if (!phase) continue;

    const template =
      phase === "before"
        ? cfg.settings.payment_reminder_before_template?.trim() || DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE
        : cfg.settings.payment_reminder_after_template?.trim() || DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE;

    const recipientName = (p.customer_payer_name ?? "").trim() || p.customer_name;
    const recipientPhone = (p.customer_payer_phone ?? "").trim() || p.customer_phone;
    const { text, paymentLink, eventTitle } = renderPaymentTemplate(template, p, cfg);
    const prepared = sender.prepare(recipientPhone, text, paymentLink);

    items.push({
      performance_id: p.id,
      customer_id: p.customer_id,
      customer_name: recipientName,
      customer_phone: recipientPhone,
      event_kind: p.event_kind ?? "performance",
      event_title: eventTitle,
      event_date: p.event_date,
      event_time: p.event_time,
      price_ils: getRemainingBalanceIls(p),
      payment_terms: terms,
      payment_due_date: dueDate,
      phase,
      payment_link: prepared.paymentLink,
      message_text: prepared.text,
      whatsapp_url: prepared.whatsappUrl,
      delivery_mode: prepared.deliveryMode,
    });
  }

  // Day-after overdue reminders first (oldest due date first), then day-before reminders
  items.sort((a, b) => {
    if (a.phase !== b.phase) return a.phase === "after" ? -1 : 1;
    const aDue = a.payment_due_date ?? a.event_date;
    const bDue = b.payment_due_date ?? b.event_date;
    if (aDue !== bDue) return aDue.localeCompare(bDue);
    if (a.event_date !== b.event_date) return a.event_date.localeCompare(b.event_date);
    if (a.performance_id !== b.performance_id) return a.performance_id - b.performance_id;
    return (a.installment_id ?? 0) - (b.installment_id ?? 0);
  });

  return items;
}
