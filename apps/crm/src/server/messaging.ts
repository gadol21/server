import { resolveProductPaymentLink } from "../shared/paymentLinks.js";
import type {
  BusinessSettings,
  PaymentLinkPreviewResponse,
  PaymentReminderItem,
  PaymentReminderPhase,
  Performance,
  RuntimeConfig,
  WhatsappDeliveryStatus,
  WhatsappMode,
  WhatsappTemplateSlot,
  WhatsappTemplateVarKey,
} from "../shared/types.js";
import {
  DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
  DEFAULT_WHATSAPP_SEND_END,
  DEFAULT_WHATSAPP_SEND_START,
  normalizeWhatsappTemplateVars,
  RECOMMENDED_META_TEMPLATES,
  renderMetaTemplatePreview,
} from "../shared/whatsappTemplates.js";
import {
  DEFAULT_PAYMENT_LINK_TEMPLATE,
  DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE,
  DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE,
} from "./defaults.js";
import { firstName, normalizePhoneForWa } from "./mailer.js";
import { daysBetweenIso, formatHebrewDate, isoWeekday, localTimeParts } from "./time.js";
import { normalizePhoneToE164, sanitizeMetaParam } from "./ycloud.js";

export type PaymentDeliveryMode = "manual_whatsapp" | "whatsapp_business_api";

export interface PreparedPaymentMessage {
  text: string;
  paymentLink: string;
  whatsappUrl: string | null;
  deliveryMode: PaymentDeliveryMode;
}

/**
 * Clean abstraction for payment link & reminder delivery.
 * Supports manual `wa.me` links and WhatsApp Business API (YCloud) delivery.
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
  return performance.event_kind === "lesson" ? "שיעור פיתוח קול" : "הופעה";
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
  if (performance.event_kind === "lesson") {
    if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
      const durKey = String(Math.round(duration));
      const durationMatchedLesson = cfg.productOrder
        .map((k) => cfg.products[k])
        .find((p) => p && p.kind === "lesson" && p.payment_links_by_duration?.[durKey]?.trim());
      if (durationMatchedLesson) {
        return durationMatchedLesson.payment_links_by_duration![durKey]!.trim();
      }
    }
    const fallbackLesson = cfg.productOrder
      .map((k) => cfg.products[k])
      .find((p) => p && p.kind === "lesson" && p.payment_link?.trim());
    if (fallbackLesson?.payment_link) return fallbackLesson.payment_link.trim();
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
    Partial<Pick<Performance, "duration_minutes">>,
  cfg: RuntimeConfig,
): { text: string; paymentLink: string; eventTitle: string } {
  const eventTitle = resolveEventTitle(performance, cfg);
  const paymentLink = resolvePaymentLink(performance, cfg);
  const formattedDate = formatHebrewDate(performance.event_date);
  const eventTimePart = performance.event_time ? ` בשעה ${performance.event_time}` : "";
  const priceValue =
    performance.price_ils !== null && performance.price_ils !== undefined
      ? `₪${Math.round(performance.price_ils * 100) / 100}`
      : "";
  const pricePart = priceValue ? `עלות: ${priceValue}\n` : "";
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

export function resolveWhatsappTemplateSlotConfig(
  settings: BusinessSettings,
  slot: WhatsappTemplateSlot,
): { name: string; language: string; vars: WhatsappTemplateVarKey[] } {
  switch (slot) {
    case "payment_link":
      return {
        name: (settings.whatsapp_template_payment_link_name ?? "").trim(),
        language: (settings.whatsapp_template_payment_link_lang ?? "he").trim() || "he",
        vars: normalizeWhatsappTemplateVars(settings.whatsapp_template_payment_link_vars),
      };
    case "payment_reminder_before":
      return {
        name: (settings.whatsapp_template_before_name ?? "").trim(),
        language: (settings.whatsapp_template_before_lang ?? "he").trim() || "he",
        vars: normalizeWhatsappTemplateVars(settings.whatsapp_template_before_vars),
      };
    case "payment_reminder_after":
      return {
        name: (settings.whatsapp_template_after_name ?? "").trim(),
        language: (settings.whatsapp_template_after_lang ?? "he").trim() || "he",
        vars: normalizeWhatsappTemplateVars(settings.whatsapp_template_after_vars),
      };
  }
}

export interface EvaluatedWhatsappApiTemplate {
  slot: WhatsappTemplateSlot;
  canSend: boolean;
  missingFields: string[];
  recipientName: string;
  recipientPhone: string;
  recipientE164: string | null;
  templateName: string;
  templateLanguage: string;
  params: string[];
  previewText: string;
  paymentLink: string;
  eventTitle: string;
}

/**
 * Evaluates a performance against the slot's configured Meta Utility template variable mapping
 * (any subset/order of first_name, event_title, date, price, payment_link — 0 to 5 variables).
 * Meta rejects empty parameters, so missing required fields are only flagged when actually used.
 */
export function evaluateWhatsappApiTemplate(
  performance: Pick<
    Performance,
    | "customer_name"
    | "customer_phone"
    | "customer_payer_name"
    | "customer_payer_phone"
    | "product_key"
    | "event_kind"
    | "event_date"
    | "event_time"
    | "price_ils"
  > &
    Partial<Pick<Performance, "duration_minutes">>,
  slot: WhatsappTemplateSlot,
  cfg: RuntimeConfig,
  customBodyText?: string,
): EvaluatedWhatsappApiTemplate {
  const recipientName =
    (performance.customer_payer_name ?? "").trim() || performance.customer_name;
  const recipientPhone =
    (performance.customer_payer_phone ?? "").trim() || performance.customer_phone;
  const recipientE164 = normalizePhoneToE164(recipientPhone);
  const eventTitle = resolveEventTitle(performance, cfg);
  const paymentLink = resolvePaymentLink(performance, cfg);
  const formattedDate = formatHebrewDate(performance.event_date);
  const dateTimeStr = performance.event_time
    ? `${formattedDate} בשעה ${performance.event_time}`
    : formattedDate;
  const priceStr =
    performance.price_ils !== null && performance.price_ils !== undefined
      ? `₪${Math.round(performance.price_ils * 100) / 100}`
      : "";

  const {
    name: templateName,
    language: templateLanguage,
    vars,
  } = resolveWhatsappTemplateSlotConfig(cfg.settings, slot);

  const missingFields: string[] = [];
  if (!recipientE164) missingFields.push("מספר טלפון תקין");
  if (!templateName) missingFields.push("תבנית WhatsApp מאושרת בהגדרות");
  if (vars.includes("price") && !priceStr) missingFields.push("מחיר לשיעור/הופעה");
  if (vars.includes("payment_link") && !paymentLink) missingFields.push("קישור תשלום");

  const valuesByVar: Record<WhatsappTemplateVarKey, string> = {
    first_name: sanitizeMetaParam(firstName(recipientName)),
    event_title: sanitizeMetaParam(eventTitle),
    date: sanitizeMetaParam(dateTimeStr),
    price: sanitizeMetaParam(priceStr || "—"),
    payment_link: sanitizeMetaParam(paymentLink || "—"),
  };

  const params = vars.map((k) => valuesByVar[k]);

  const previewText = customBodyText?.trim()
    ? renderMetaTemplatePreview(customBodyText.trim(), params)
    : renderMetaTemplatePreview(RECOMMENDED_META_TEMPLATES[slot].recommendedBody, [
        valuesByVar.first_name,
        valuesByVar.event_title,
        valuesByVar.date,
        valuesByVar.price,
        valuesByVar.payment_link,
      ]);

  return {
    slot,
    canSend: missingFields.length === 0,
    missingFields,
    recipientName,
    recipientPhone,
    recipientE164,
    templateName,
    templateLanguage,
    params,
    previewText,
    paymentLink,
    eventTitle,
  };
}

export function parseHhMmMinutes(raw: string | undefined, fallback: string): number {
  const value = (raw ?? "").trim() || fallback;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) {
    const fb = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(fallback);
    if (!fb) return 10 * 60;
    return Number.parseInt(fb[1]!, 10) * 60 + Number.parseInt(fb[2]!, 10);
  }
  return Number.parseInt(m[1]!, 10) * 60 + Number.parseInt(m[2]!, 10);
}

export interface WhatsappSendWindowEvaluation {
  allowed: boolean;
  reason: "ok" | "outside_hours" | "shabbat";
  isoDate: string;
  weekday: number;
}

/**
 * Checks whether `now` (in `timeZone`, default `Asia/Jerusalem`) falls inside the configured
 * acceptable WhatsApp send hours and respects the Shabbat rule (Friday after cutoff + all Saturday).
 */
export function evaluateWhatsappSendWindow(
  settings: BusinessSettings,
  now = new Date(),
  timeZone = process.env.TZ || "Asia/Jerusalem",
): WhatsappSendWindowEvaluation {
  const parts = localTimeParts(now, timeZone);
  const startMin = parseHhMmMinutes(settings.whatsapp_send_start_time, DEFAULT_WHATSAPP_SEND_START);
  const endMin = parseHhMmMinutes(settings.whatsapp_send_end_time, DEFAULT_WHATSAPP_SEND_END);
  const skipShabbat = settings.whatsapp_skip_shabbat !== false;
  const fridayCutoffMin = parseHhMmMinutes(
    settings.whatsapp_friday_cutoff_time,
    DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
  );

  if (skipShabbat) {
    if (parts.weekday === 6) {
      return { allowed: false, reason: "shabbat", isoDate: parts.isoDate, weekday: parts.weekday };
    }
    if (parts.weekday === 5 && parts.minutesOfDay >= fridayCutoffMin) {
      return { allowed: false, reason: "shabbat", isoDate: parts.isoDate, weekday: parts.weekday };
    }
  }

  const inWindow =
    startMin <= endMin
      ? parts.minutesOfDay >= startMin && parts.minutesOfDay < endMin
      : parts.minutesOfDay >= startMin || parts.minutesOfDay < endMin;
  if (!inWindow) {
    return { allowed: false, reason: "outside_hours", isoDate: parts.isoDate, weekday: parts.weekday };
  }

  return { allowed: true, reason: "ok", isoDate: parts.isoDate, weekday: parts.weekday };
}

export interface AutoSendCandidate {
  performance: Performance;
  phase: PaymentReminderPhase;
  slot: WhatsappTemplateSlot;
  evaluation: EvaluatedWhatsappApiTemplate;
}

/**
 * Selects unpaid performances eligible for **automatic** YCloud payment reminders right now:
 * - Only fresh reminders:
 *   - `before`: tomorrow (`daysDiff === 1`), OR on Friday morning when Shabbat skip is enabled, Sunday (`daysDiff === 2`).
 *   - `after`: 1 to 3 calendar days after `event_date` (`daysDiff` in `-1..-3`, covering Shabbat deferral).
 * - Never backfills lessons whose `event_date` predates `whatsapp_auto_reminders_enabled_at`.
 */
export function computeAutoSendablePaymentReminders(
  performances: readonly Performance[],
  cfg: RuntimeConfig,
  now = new Date(),
  timeZone = process.env.TZ || "Asia/Jerusalem",
): AutoSendCandidate[] {
  if (!cfg.settings.whatsapp_auto_reminders_enabled) return [];
  const win = evaluateWhatsappSendWindow(cfg.settings, now, timeZone);
  if (!win.allowed) return [];

  const enabledAtRaw = (cfg.settings.whatsapp_auto_reminders_enabled_at ?? "").trim();
  const enabledAtDate = enabledAtRaw.length >= 10 ? enabledAtRaw.slice(0, 10) : null;
  const skipShabbat = cfg.settings.whatsapp_skip_shabbat !== false;

  const candidates: AutoSendCandidate[] = [];

  for (const p of performances) {
    if (p.status === "canceled") continue;
    if ((p.payment_status ?? "unpaid") !== "unpaid") continue;
    if (p.skip_automations) continue;
    if (p.payment_reminder_dismissed_at) continue;

    // Never auto-blast historical unpaid lessons from before auto-send was turned on.
    if (enabledAtDate && p.event_date < enabledAtDate) continue;

    const beforeEnabled =
      p.payment_reminder_before_enabled !== undefined
        ? p.payment_reminder_before_enabled
        : Boolean(p.payment_reminders_enabled);
    const afterEnabled =
      p.payment_reminder_after_enabled !== undefined
        ? p.payment_reminder_after_enabled
        : Boolean(p.payment_reminders_enabled);
    if (!beforeEnabled && !afterEnabled) continue;

    const daysDiff = daysBetweenIso(win.isoDate, p.event_date);
    let phase: PaymentReminderPhase | null = null;

    const isBeforeEligible =
      daysDiff === 1 || (skipShabbat && win.weekday === 5 && daysDiff === 2);
    if (isBeforeEligible && beforeEnabled && !p.payment_reminder_before_sent_at) {
      phase = "before";
    } else if (daysDiff <= -1 && daysDiff >= -3 && afterEnabled && !p.payment_reminder_after_sent_at) {
      phase = "after";
    }

    if (!phase) continue;

    const slot: WhatsappTemplateSlot =
      phase === "before" ? "payment_reminder_before" : "payment_reminder_after";
    const evaluation = evaluateWhatsappApiTemplate(p, slot, cfg);
    candidates.push({ performance: p, phase, slot, evaluation });
  }

  candidates.sort((a, b) => {
    if (a.phase !== b.phase) return a.phase === "after" ? -1 : 1;
    if (a.performance.event_date !== b.performance.event_date) {
      return a.performance.event_date.localeCompare(b.performance.event_date);
    }
    return a.performance.id - b.performance.id;
  });

  return candidates;
}

export function buildPaymentLinkPreview(
  performance: Performance,
  cfg: RuntimeConfig,
  sender: PaymentMessageSender = defaultPaymentSender,
  whatsappMode: WhatsappMode = "simulated",
  templateBodiesByKey?: ReadonlyMap<string, string>,
): PaymentLinkPreviewResponse {
  const template =
    cfg.settings.payment_link_whatsapp_template?.trim() || DEFAULT_PAYMENT_LINK_TEMPLATE;
  const recipientName =
    (performance.customer_payer_name ?? "").trim() || performance.customer_name;
  const recipientPhone =
    (performance.customer_payer_phone ?? "").trim() || performance.customer_phone;
  const { text, paymentLink } = renderPaymentTemplate(template, performance, cfg);
  const prepared = sender.prepare(recipientPhone, text, paymentLink);
  const slotCfg = resolveWhatsappTemplateSlotConfig(cfg.settings, "payment_link");
  const customBody = templateBodiesByKey?.get(`${slotCfg.name}:${slotCfg.language}`);
  const apiEval = evaluateWhatsappApiTemplate(performance, "payment_link", cfg, customBody);
  return {
    performance_id: performance.id,
    customer_id: performance.customer_id,
    customer_name: recipientName,
    phone: recipientPhone,
    payment_link: prepared.paymentLink,
    text: prepared.text,
    url: prepared.whatsappUrl,
    delivery_mode:
      whatsappMode === "real" && apiEval.canSend ? "whatsapp_business_api" : prepared.deliveryMode,
    whatsapp_mode: whatsappMode,
    can_send_via_api: apiEval.canSend,
    api_missing_fields: apiEval.missingFields,
    api_template_name: apiEval.templateName,
    api_template_language: apiEval.templateLanguage,
    api_template_params: apiEval.params,
    api_preview_text: apiEval.previewText,
  };
}

export interface ReminderDeliverySnapshot {
  status: WhatsappDeliveryStatus;
  error: string;
}

/**
 * Computes actionable day-before and day-after payment reminders for unpaid, non-canceled events.
 * Past non-canceled lessons qualify for day-after reminders even before manually clicked "התקיים".
 * On Fridays (when Shabbat skip is enabled), also surfaces Sunday's day-before reminders (`daysDiff === 2`)
 * so failed or manual Friday-morning reminders appear immediately in the reminders strip.
 */
export function computePendingPaymentReminders(
  performances: readonly Performance[],
  cfg: RuntimeConfig,
  todayIsoDate: string,
  sender: PaymentMessageSender = defaultPaymentSender,
  options?: {
    whatsappMode?: WhatsappMode;
    latestDeliveryByKey?: ReadonlyMap<string, ReminderDeliverySnapshot>;
    templateBodiesByKey?: ReadonlyMap<string, string>;
  },
): PaymentReminderItem[] {
  const items: PaymentReminderItem[] = [];
  const whatsappMode = options?.whatsappMode ?? "simulated";
  const latestDeliveryByKey = options?.latestDeliveryByKey;
  const templateBodiesByKey = options?.templateBodiesByKey;
  const skipShabbat = cfg.settings.whatsapp_skip_shabbat !== false;
  const isFriday = isoWeekday(todayIsoDate) === 5;

  for (const p of performances) {
    if (p.status === "canceled") continue;
    if ((p.payment_status ?? "unpaid") !== "unpaid") continue;
    if (p.skip_automations) continue;
    if (p.payment_reminder_dismissed_at) continue;

    const beforeEnabled =
      p.payment_reminder_before_enabled !== undefined
        ? p.payment_reminder_before_enabled
        : Boolean(p.payment_reminders_enabled);
    const afterEnabled =
      p.payment_reminder_after_enabled !== undefined
        ? p.payment_reminder_after_enabled
        : Boolean(p.payment_reminders_enabled);
    if (!beforeEnabled && !afterEnabled) continue;

    // daysDiff = event_date - today: +1 means tomorrow (or +2 on Friday for Sunday when Shabbat skip is on)
    const daysDiff = daysBetweenIso(todayIsoDate, p.event_date);
    let phase: PaymentReminderPhase | null = null;

    const isBeforeEligible = daysDiff === 1 || (skipShabbat && isFriday && daysDiff === 2);
    if (isBeforeEligible && beforeEnabled && !p.payment_reminder_before_sent_at) {
      phase = "before";
    } else if (daysDiff <= -1 && daysDiff >= -60 && afterEnabled && !p.payment_reminder_after_sent_at) {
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

    const slot: WhatsappTemplateSlot =
      phase === "before" ? "payment_reminder_before" : "payment_reminder_after";
    const slotCfg = resolveWhatsappTemplateSlotConfig(cfg.settings, slot);
    const customBody = templateBodiesByKey?.get(`${slotCfg.name}:${slotCfg.language}`);
    const apiEval = evaluateWhatsappApiTemplate(p, slot, cfg, customBody);
    const delivery = latestDeliveryByKey?.get(`${p.id}:${phase}`);

    items.push({
      performance_id: p.id,
      customer_id: p.customer_id,
      customer_name: recipientName,
      customer_phone: recipientPhone,
      event_kind: p.event_kind ?? "performance",
      event_title: eventTitle,
      event_date: p.event_date,
      event_time: p.event_time,
      price_ils: p.price_ils,
      phase,
      payment_link: prepared.paymentLink,
      message_text: prepared.text,
      whatsapp_url: prepared.whatsappUrl,
      delivery_mode:
        whatsappMode === "real" && apiEval.canSend
          ? "whatsapp_business_api"
          : prepared.deliveryMode,
      whatsapp_mode: whatsappMode,
      can_send_via_api: apiEval.canSend,
      api_missing_fields: apiEval.missingFields,
      api_template_name: apiEval.templateName,
      api_template_language: apiEval.templateLanguage,
      api_template_params: apiEval.params,
      api_preview_text: apiEval.previewText,
      last_delivery_status: delivery?.status ?? null,
      last_delivery_error: delivery?.error || null,
    });
  }

  // Day-after overdue reminders first (oldest first), then day-before reminders
  items.sort((a, b) => {
    if (a.phase !== b.phase) return a.phase === "after" ? -1 : 1;
    if (a.event_date !== b.event_date) return a.event_date.localeCompare(b.event_date);
    return a.performance_id - b.performance_id;
  });

  return items;
}

