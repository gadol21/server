import crypto from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { PoolConnection } from "mysql2/promise";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.js";
import type { SmtpConfig } from "../src/server/config.js";
import {
  ApiError,
  type CrmStore,
  type MessageLogMetadata,
  type WhatsappReminderAttempt,
  type WhatsappReminderAttemptStatus,
} from "../src/server/db.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import { normalizePhoneForWa } from "../src/server/mailer.js";
import {
  computeAutoSendablePaymentReminders,
  computePendingPaymentReminders,
  evaluateWhatsappSendWindow,
} from "../src/server/messaging.js";
import type { FollowupScheduler } from "../src/server/scheduler.js";
import { CrmService, type CrmStorePort } from "../src/server/service.js";
import { nowIso } from "../src/server/time.js";
import {
  HttpYCloudClient,
  SimulatedYCloudClient,
  verifyYCloudWebhookSignature,
  YCloudApiError,
  type YCloudClient,
  type YCloudSendTemplateInput,
  type YCloudSendTemplateResult,
} from "../src/server/ycloud.js";
import type {
  BusinessSettings,
  Customer,
  CustomerActivity,
  MessageChannel,
  MessageLogEntry,
  MessageMode,
  NotificationItem,
  NotificationKind,
  PaymentReminderPhase,
  Performance,
  ProductConfig,
  RuntimeConfig,
  StatusConfig,
  WhatsappDeliveryStatus,
  YCloudTemplateRecord,
} from "../src/shared/types.js";
import {
  compileWhatsappTemplateBody,
  extractMetaPlaceholderIndices,
  metaBodyToEditorBody,
  RECOMMENDED_META_TEMPLATES,
  renderMetaTemplatePreview,
  validateMetaTemplateBody,
} from "../src/shared/whatsappTemplates.js";

const SIMULATED_SMTP: SmtpConfig = {
  host: "",
  port: 587,
  security: "starttls",
  user: "",
  password: "",
  from_email: "",
  reply_to: "",
};

const WEBHOOK_SECRET = "whsec_test_secret_12345";

function signYCloudBody(rawBody: string, secret = WEBHOOK_SECRET, timestampSec?: number): string {
  const t = timestampSec ?? Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return `t=${t},s=${sig}`;
}

function makeRuntimeConfig(settingsOverrides: Partial<BusinessSettings> = {}): RuntimeConfig {
  const products = Object.fromEntries(
    DEFAULT_PRODUCTS.map((p) => [
      p.key,
      {
        ...p,
        payment_link: p.key === "vocal_lesson" ? "https://pay.example.com/vocal" : p.payment_link,
      },
    ]),
  );
  const statuses = Object.fromEntries(DEFAULT_STATUSES.map((s) => [s.key, { ...s }]));
  return {
    settings: {
      ...DEFAULT_SETTINGS,
      whatsapp_template_payment_link_name: "crm_payment_link",
      whatsapp_template_before_name: "crm_payment_reminder_before",
      whatsapp_template_after_name: "crm_payment_reminder_after",
      ...settingsOverrides,
    },
    products,
    productOrder: DEFAULT_PRODUCTS.map((p) => p.key),
    statuses,
    statusOrder: DEFAULT_STATUSES.map((s) => s.key),
  };
}

function makePerformance(overrides: Partial<Performance> = {}): Performance {
  return {
    id: 1,
    customer_id: 1,
    customer_name: "דנה כהן",
    customer_phone: "052-1234567",
    customer_organization: "",
    customer_payer_name: "",
    customer_payer_phone: "",
    product_key: "vocal_lesson",
    event_kind: "lesson",
    event_date: "2026-05-12",
    event_time: "17:00",
    duration_minutes: 45,
    location: "",
    price_ils: 180,
    status: "scheduled",
    notes: "",
    series_id: null,
    payment_status: "unpaid",
    payment_source: "none",
    paid_at: null,
    payment_reminders_enabled: true,
    payment_reminder_before_enabled: true,
    payment_reminder_after_enabled: true,
    payment_link_sent_at: null,
    payment_reminder_before_sent_at: null,
    payment_reminder_after_sent_at: null,
    payment_reminder_dismissed_at: null,
    skip_automations: false,
    sumit_doc_id: null,
    sumit_doc_number: null,
    sheet_synced_at: null,
    sheet_row_tab: null,
    sheet_row_customer: null,
    sheet_row_date: null,
    google_event_id: null,
    google_synced_at: null,
    reminder_sent_at: null,
    thank_you_sent_at: null,
    created_at: "2026-05-01T10:00:00+03:00",
    updated_at: "2026-05-01T10:00:00+03:00",
    ...overrides,
  };
}

class WhatsappMockStore implements CrmStorePort {
  readonly tz = "Asia/Jerusalem";
  settings: BusinessSettings = {
    ...DEFAULT_SETTINGS,
    whatsapp_auto_reminders_enabled: true,
    whatsapp_auto_reminders_enabled_at: "2026-05-01T08:00:00+03:00",
    whatsapp_template_payment_link_name: "crm_payment_link",
    whatsapp_template_before_name: "crm_payment_reminder_before",
    whatsapp_template_after_name: "crm_payment_reminder_after",
  };
  statuses = new Map<string, StatusConfig>(DEFAULT_STATUSES.map((s) => [s.key, { ...s }]));
  products = new Map<string, ProductConfig>(
    DEFAULT_PRODUCTS.map((p) => [
      p.key,
      {
        ...p,
        videos: [...p.videos],
        payment_link: p.key === "vocal_lesson" ? "https://pay.example.com/vocal" : p.payment_link,
      },
    ]),
  );
  customers = new Map<number, Customer>();
  performances: Performance[] = [];
  activities: CustomerActivity[] = [];
  messages: MessageLogEntry[] = [];
  notifications: NotificationItem[] = [];
  webhookEvents = new Set<string>();
  attempts = new Map<string, WhatsappReminderAttempt>();

  private nextMsgId = 1;
  private nextNotifId = 1;

  seedCustomer(c: Partial<Customer> & { id: number; full_name: string }): Customer {
    const full: Customer = {
      role: "",
      id_number: "",
      phone: "",
      email: "",
      address: "",
      city: "",
      region: "",
      organization: "",
      status: "active",
      products: ["vocal_lesson"],
      next_contact_date: null,
      notes: "",
      followup_due_at: null,
      followup_sent_at: null,
      created_at: "2026-05-01T10:00:00+03:00",
      tags: "",
      source: "",
      payer_name: "",
      payer_phone: "",
      ...c,
    };
    this.customers.set(full.id, full);
    return full;
  }

  async ping(): Promise<void> {}
  async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
    return fn(undefined as unknown as PoolConnection);
  }
  async loadRuntimeConfig(): Promise<RuntimeConfig> {
    const sArr = Array.from(this.statuses.values());
    const pArr = Array.from(this.products.values());
    return {
      settings: { ...this.settings },
      statuses: Object.fromEntries(sArr.map((s) => [s.key, { ...s }])),
      statusOrder: sArr.map((s) => s.key),
      products: Object.fromEntries(pArr.map((p) => [p.key, { ...p }])),
      productOrder: pArr.map((p) => p.key),
    };
  }
  async updateSettings(next: BusinessSettings): Promise<BusinessSettings> {
    this.settings = { ...this.settings, ...next };
    return { ...this.settings };
  }
  async upsertStatus(s: StatusConfig): Promise<StatusConfig> {
    this.statuses.set(s.key, s);
    return s;
  }
  async deleteStatus(): Promise<void> {}
  async upsertProduct(p: ProductConfig): Promise<ProductConfig> {
    this.products.set(p.key, p);
    return p;
  }
  async deleteProduct(): Promise<void> {}
  async listCustomers(): Promise<Customer[]> {
    return Array.from(this.customers.values());
  }
  async listUnreadNotifications(): Promise<NotificationItem[]> {
    return this.notifications.filter((n) => !n.read);
  }
  async getCustomer(id: number): Promise<Customer> {
    const c = this.customers.get(id);
    if (!c) throw new ApiError("הלקוח לא נמצא", 404);
    return c;
  }
  async startTimer(): Promise<void> {}
  async createCustomer(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateCustomer(): Promise<never> {
    throw new Error("not implemented");
  }
  async deleteCustomer(): Promise<void> {}
  async adjustCustomerPrepaidCredits(): Promise<number> {
    return 0;
  }
  async listActivities(customerId: number): Promise<CustomerActivity[]> {
    return this.activities.filter((a) => a.customer_id === customerId);
  }
  async createActivity(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateActivity(): Promise<never> {
    throw new Error("not implemented");
  }
  async deleteActivity(): Promise<void> {}
  async listPerformances(): Promise<Performance[]> {
    return this.performances.map((p) => ({ ...p }));
  }
  async getPerformance(id: number): Promise<Performance> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    return { ...p };
  }
  async getPerformanceForUpdate(id: number): Promise<Performance> {
    return this.getPerformance(id);
  }
  async createPerformance(): Promise<never> {
    throw new Error("not implemented");
  }
  async updatePerformance(): Promise<never> {
    throw new Error("not implemented");
  }
  async deletePerformance(): Promise<never> {
    throw new Error("not implemented");
  }
  async listRecurringSeries() {
    return [];
  }
  async getRecurringSeries(): Promise<never> {
    throw new Error("not implemented");
  }
  async ensureSeriesHorizon(): Promise<Performance[]> {
    return [];
  }
  async createRecurringSeries(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateRecurringSeriesFromDate(): Promise<never> {
    throw new Error("not implemented");
  }
  async cancelRecurringSeriesFromDate(): Promise<never> {
    throw new Error("not implemented");
  }
  async markPerformancePayment(): Promise<never> {
    throw new Error("not implemented");
  }
  async markPerformancePaymentLinkSent(id: number): Promise<Performance> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    p.payment_link_sent_at = nowIso(this.tz);
    return { ...p };
  }
  async markPerformanceReminderSent(id: number, phase: "before" | "after"): Promise<Performance> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    const ts = nowIso(this.tz);
    if (phase === "before") p.payment_reminder_before_sent_at = ts;
    else p.payment_reminder_after_sent_at = ts;
    return { ...p };
  }
  async clearPerformanceReminderSent(id: number, phase: "before" | "after"): Promise<void> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) return;
    if (phase === "before") p.payment_reminder_before_sent_at = null;
    else p.payment_reminder_after_sent_at = null;
  }
  async dismissPerformanceReminder(id: number): Promise<Performance> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    p.payment_reminder_dismissed_at = nowIso(this.tz);
    return { ...p };
  }
  async updatePerformanceSheetSync(): Promise<void> {}
  async listEventsDueForSheetSync(): Promise<Performance[]> {
    return [];
  }
  async updatePerformanceGoogleSync(): Promise<void> {}
  async markCustomerPerformancesCalendarStale(): Promise<number> {
    return 0;
  }
  async markProductPerformancesCalendarStale(): Promise<number> {
    return 0;
  }
  async listEventsDueForGoogleCalendarSync(): Promise<Performance[]> {
    return [];
  }
  async findPerformanceByGoogleEventId(): Promise<Performance | null> {
    return null;
  }
  async resetPerformanceBeforePaymentReminder(): Promise<void> {}
  async getGoogleCalendarSyncToken(): Promise<string> {
    return "";
  }
  async saveGoogleCalendarSyncToken(): Promise<void> {}
  async getSumitReceipt() {
    return null;
  }
  async getSumitReceiptForUpdate(): Promise<never> {
    throw new Error("not implemented");
  }
  async listSumitReceipts() {
    return [];
  }
  async listPendingSumitReceipts() {
    return [];
  }
  async getMaxSumitDocId(): Promise<number> {
    return 0;
  }
  async insertSumitReceipt(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateSumitReceiptResolution(): Promise<never> {
    throw new Error("not implemented");
  }
  async logMessage(
    customerId: number,
    channel: MessageChannel,
    subject: string,
    body: string,
    mode: MessageMode,
    error = "",
    _conn?: PoolConnection,
    meta?: MessageLogMetadata,
  ): Promise<void> {
    this.messages.unshift({
      id: this.nextMsgId++,
      customer_id: customerId,
      channel,
      subject,
      body,
      mode,
      error,
      sent_at: nowIso(this.tz),
      direction: meta?.direction ?? "outbound",
      delivery_status: meta?.delivery_status ?? null,
      external_id: meta?.external_id ?? null,
      provider_message_id: meta?.provider_message_id ?? null,
      wamid: meta?.wamid ?? null,
      performance_id: meta?.performance_id ?? null,
      reminder_phase: meta?.reminder_phase ?? null,
    });
  }
  async getMessageLog(customerId: number): Promise<MessageLogEntry[]> {
    return this.messages.filter((m) => m.customer_id === customerId);
  }
  async hasMessageLogByWamid(wamid: string): Promise<boolean> {
    return this.messages.some((m) => m.wamid === wamid);
  }
  async updateWhatsappMessageStatus(update: {
    providerMessageId?: string | null;
    wamid?: string | null;
    externalId?: string | null;
    status: WhatsappDeliveryStatus;
    error?: string;
  }): Promise<MessageLogEntry | null> {
    const found = this.messages.find(
      (m) =>
        m.channel === "whatsapp" &&
        ((update.providerMessageId && m.provider_message_id === update.providerMessageId) ||
          (update.wamid && m.wamid === update.wamid) ||
          (update.externalId && m.external_id === update.externalId)),
    );
    if (!found) return null;
    found.delivery_status = update.status;
    if (update.status === "failed") {
      found.mode = "failed";
      if (update.error) found.error = update.error;
    }
    if (update.wamid && !found.wamid) found.wamid = update.wamid;
    return { ...found };
  }
  async recordWebhookEventOnce(eventId: string): Promise<boolean> {
    if (this.webhookEvents.has(eventId)) return false;
    this.webhookEvents.add(eventId);
    return true;
  }
  async findCustomersByPhoneDigits(phoneDigits: string): Promise<Customer[]> {
    const target = normalizePhoneForWa(phoneDigits);
    if (!target) return [];
    return Array.from(this.customers.values()).filter(
      (c) =>
        normalizePhoneForWa(c.phone ?? "") === target ||
        normalizePhoneForWa(c.payer_phone ?? "") === target,
    );
  }
  async listWhatsappReminderAttempts(): Promise<WhatsappReminderAttempt[]> {
    return Array.from(this.attempts.values());
  }
  async getWhatsappReminderAttempt(
    performanceId: number,
    phase: PaymentReminderPhase,
  ): Promise<WhatsappReminderAttempt | null> {
    return this.attempts.get(`${performanceId}:${phase}`) ?? null;
  }
  async upsertWhatsappReminderAttempt(data: {
    performance_id: number;
    phase: PaymentReminderPhase;
    attempt_count: number;
    status: WhatsappReminderAttemptStatus;
    last_error: string;
    next_retry_at: string | null;
  }): Promise<WhatsappReminderAttempt> {
    const rec: WhatsappReminderAttempt = {
      ...data,
      updated_at: nowIso(this.tz),
    };
    this.attempts.set(`${data.performance_id}:${data.phase}`, rec);
    return rec;
  }
  async notify(customerId: number | null, kind: NotificationKind, text: string): Promise<void> {
    this.notifications.push({
      id: this.nextNotifId++,
      customer_id: customerId,
      kind,
      text,
      created_at: nowIso(this.tz),
      read: false,
    });
  }
  async notifyOnceIfUnread(
    customerId: number | null,
    kind: NotificationKind,
    text: string,
  ): Promise<void> {
    if (this.notifications.some((n) => !n.read && n.kind === kind && n.text === text)) return;
    await this.notify(customerId, kind, text);
  }
  async markNotificationRead(id?: number): Promise<void> {
    for (const n of this.notifications) {
      if (id === undefined || n.id === id) n.read = true;
    }
  }
}

class FakeYCloudClient implements YCloudClient {
  readonly mode = "real" as const;
  readonly fromNumber = "+972501112233";
  readonly webhookSecret = WEBHOOK_SECRET;
  sent: YCloudSendTemplateInput[] = [];
  nextError: Error | null = null;
  templates: YCloudTemplateRecord[] = [
    {
      waba_id: "waba_123",
      name: "crm_payment_link",
      language: "he",
      category: "UTILITY",
      status: "APPROVED",
      body_text: RECOMMENDED_META_TEMPLATES.payment_link.recommendedBody,
      placeholder_count: 5,
    },
  ];
  private seq = 1;

  async sendTemplateMessage(input: YCloudSendTemplateInput): Promise<YCloudSendTemplateResult> {
    this.sent.push(input);
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      throw err;
    }
    const id = this.seq++;
    return {
      mode: "sent",
      providerMessageId: `yc_msg_${id}`,
      wamid: `wamid.test_${id}`,
      status: "accepted",
    };
  }

  async listTemplates(): Promise<{ wabaId: string; templates: YCloudTemplateRecord[] }> {
    return { wabaId: "waba_123", templates: [...this.templates] };
  }

  async createTemplate(input: {
    name: string;
    language: string;
    bodyText: string;
  }): Promise<YCloudTemplateRecord> {
    const rec: YCloudTemplateRecord = {
      waba_id: "waba_123",
      name: input.name,
      language: input.language,
      category: "UTILITY",
      status: "PENDING",
      body_text: input.bodyText,
      placeholder_count: extractMetaPlaceholderIndices(input.bodyText).length,
    };
    this.templates.push(rec);
    return rec;
  }

  async editTemplate(input: {
    name: string;
    language: string;
    bodyText: string;
  }): Promise<YCloudTemplateRecord> {
    const rec: YCloudTemplateRecord = {
      waba_id: "waba_123",
      name: input.name,
      language: input.language,
      category: "UTILITY",
      status: "PENDING",
      body_text: input.bodyText,
      placeholder_count: extractMetaPlaceholderIndices(input.bodyText).length,
    };
    this.templates = this.templates.filter(
      (t) => !(t.name === input.name && t.language === input.language),
    );
    this.templates.push(rec);
    return rec;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("YCloud webhook signature verification", () => {
  it("accepts valid HMAC-SHA256 signatures and rejects wrong secret, tampered body, or stale timestamps", () => {
    const raw = JSON.stringify({ id: "evt_1", type: "whatsapp.message.updated" });
    const nowSec = Math.floor(Date.now() / 1000);
    const validHeader = signYCloudBody(raw, WEBHOOK_SECRET, nowSec);

    expect(verifyYCloudWebhookSignature(raw, validHeader, WEBHOOK_SECRET, nowSec * 1000)).toBe(true);
    expect(verifyYCloudWebhookSignature(raw, validHeader, "wrong_secret", nowSec * 1000)).toBe(false);
    expect(
      verifyYCloudWebhookSignature(`${raw} `, validHeader, WEBHOOK_SECRET, nowSec * 1000),
    ).toBe(false);
    const staleHeader = signYCloudBody(raw, WEBHOOK_SECRET, nowSec - 600);
    expect(verifyYCloudWebhookSignature(raw, staleHeader, WEBHOOK_SECRET, nowSec * 1000)).toBe(false);
    expect(verifyYCloudWebhookSignature(raw, "malformed", WEBHOOK_SECRET, nowSec * 1000)).toBe(false);
    expect(verifyYCloudWebhookSignature(raw, undefined, WEBHOOK_SECRET, nowSec * 1000)).toBe(false);
  });
});

describe("Meta template structural validation & rendering", () => {
  it("validates the 3 recommended Hebrew templates and enforces Meta structural rules", () => {
    for (const tpl of Object.values(RECOMMENDED_META_TEMPLATES)) {
      const check = validateMetaTemplateBody(tpl.recommendedBody);
      expect(check).toEqual({ ok: true, placeholderCount: 5 });
    }

    expect(validateMetaTemplateBody("{{1}} שלום {{2}} {{3}} {{4}} {{5}}!").ok).toBe(false);
    expect(validateMetaTemplateBody("שלום {{1}} על {{2}} בתאריך {{3}} סכום {{4}} קישור {{5}}").ok).toBe(
      false,
    );
    expect(validateMetaTemplateBody("שלום {{1}} {{2}} בתאריך {{3}} סכום {{4}} קישור {{5}}!").ok).toBe(
      false,
    );
    // Subset (0..4) templates are allowed as long as placeholders are sequential with no gaps
    expect(validateMetaTemplateBody("שלום {{1}} על {{2}} בתאריך {{3}} סכום {{4}}!")).toEqual({
      ok: true,
      placeholderCount: 4,
    });
    expect(validateMetaTemplateBody("תזכורת קצרה להסדיר תשלום עבור השיעור, תודה!")).toEqual({
      ok: true,
      placeholderCount: 0,
    });
    // Gaps (skipping {{2}}) and >5 variables are still rejected
    expect(validateMetaTemplateBody("שלום {{1}} והקישור {{3}}!").ok).toBe(false);
    expect(
      validateMetaTemplateBody("א {{1}} ב {{2}} ג {{3}} ד {{4}} ה {{5}} ו {{6}}!").ok,
    ).toBe(false);

    // Named-token compilation produces consecutive {{1}}..{{N}} and ordered variables
    const compiledSubset = compileWhatsappTemplateBody(
      "היי {first_name}, קישור להסדרת תשלום: {payment_link}. תודה!",
    );
    expect(compiledSubset).toEqual({
      ok: true,
      metaBody: "היי {{1}}, קישור להסדרת תשלום: {{2}}. תודה!",
      variables: ["first_name", "payment_link"],
      samples: ["דנה", "https://app.sumit.co.il/pay/example"],
      placeholderCount: 2,
    });
    expect(
      metaBodyToEditorBody("היי {{1}}, קישור להסדרת תשלום: {{2}}. תודה!", [
        "first_name",
        "payment_link",
      ]),
    ).toBe("היי {first_name}, קישור להסדרת תשלום: {payment_link}. תודה!");

    const rendered = renderMetaTemplatePreview("היי {{1}}, {{2}} ב-{{3}} ({{4}}): {{5}}.", [
      "דנה",
      "שיעור",
      "12/05",
      "₪180",
      "https://pay.me",
    ]);
    expect(rendered).toBe("היי דנה, שיעור ב-12/05 (₪180): https://pay.me.");
  });
});

describe("WhatsApp send window & Shabbat scheduling", () => {
  it("evaluates allowed hours and Shabbat pause in Asia/Jerusalem timezone", () => {
    const settings: BusinessSettings = {
      ...DEFAULT_SETTINGS,
      whatsapp_send_start_time: "10:00",
      whatsapp_send_end_time: "20:00",
      whatsapp_skip_shabbat: true,
      whatsapp_friday_cutoff_time: "14:00",
    };

    // Wednesday 2026-05-13 12:30+03:00
    expect(
      evaluateWhatsappSendWindow(settings, new Date("2026-05-13T12:30:00+03:00"), "Asia/Jerusalem"),
    ).toMatchObject({ allowed: true, reason: "ok" });

    // Wednesday 09:59+03:00 -> outside hours
    expect(
      evaluateWhatsappSendWindow(settings, new Date("2026-05-13T09:59:00+03:00"), "Asia/Jerusalem"),
    ).toMatchObject({ allowed: false, reason: "outside_hours" });

    // Wednesday 20:00+03:00 -> outside hours
    expect(
      evaluateWhatsappSendWindow(settings, new Date("2026-05-13T20:00:00+03:00"), "Asia/Jerusalem"),
    ).toMatchObject({ allowed: false, reason: "outside_hours" });

    // Friday 2026-05-15 13:59+03:00 -> allowed
    expect(
      evaluateWhatsappSendWindow(settings, new Date("2026-05-15T13:59:00+03:00"), "Asia/Jerusalem"),
    ).toMatchObject({ allowed: true, reason: "ok", weekday: 5 });

    // Friday 2026-05-15 14:00+03:00 -> Shabbat pause
    expect(
      evaluateWhatsappSendWindow(settings, new Date("2026-05-15T14:00:00+03:00"), "Asia/Jerusalem"),
    ).toMatchObject({ allowed: false, reason: "shabbat", weekday: 5 });

    // Saturday 2026-05-16 12:00+03:00 -> Shabbat pause
    expect(
      evaluateWhatsappSendWindow(settings, new Date("2026-05-16T12:00:00+03:00"), "Asia/Jerusalem"),
    ).toMatchObject({ allowed: false, reason: "shabbat", weekday: 6 });

    // Shabbat skip disabled -> Saturday allowed during window
    expect(
      evaluateWhatsappSendWindow(
        { ...settings, whatsapp_skip_shabbat: false },
        new Date("2026-05-16T12:00:00+03:00"),
        "Asia/Jerusalem",
      ),
    ).toMatchObject({ allowed: true, reason: "ok" });
  });

  it("selects only fresh auto-sendable reminders, sends Sunday's on Friday morning, and never backfills pre-go-live lessons", () => {
    const cfg = makeRuntimeConfig({
      whatsapp_auto_reminders_enabled: true,
      whatsapp_auto_reminders_enabled_at: "2026-05-10T09:00:00+03:00",
      whatsapp_skip_shabbat: true,
    });

    // Friday 2026-05-15 11:00+03:00
    const fridayMorning = new Date("2026-05-15T11:00:00+03:00");
    const perfs = [
      makePerformance({ id: 1, event_date: "2026-05-17" }), // Sunday -> before on Friday morning!
      makePerformance({ id: 2, event_date: "2026-05-14" }), // Yesterday -> after
      makePerformance({ id: 3, event_date: "2026-05-09" }), // Before enabled_at -> MUST NOT backfill
      makePerformance({ id: 4, event_date: "2026-05-10" }), // 5 days ago -> too old for auto-send
      makePerformance({ id: 5, event_date: "2026-05-17", payment_status: "paid" }), // Paid -> skip
      makePerformance({ id: 6, event_date: "2026-05-17", skip_automations: true }), // Skip flag
    ];

    const candidates = computeAutoSendablePaymentReminders(perfs, cfg, fridayMorning, "Asia/Jerusalem");
    expect(candidates.map((c) => [c.performance.id, c.phase])).toEqual([
      [2, "after"],
      [1, "before"],
    ]);
  });
});

describe("HttpYCloudClient", () => {
  it("sends template messages via sendDirectly and classifies 503 as retryable vs 400 as permanent", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "yc_1", wamid: "wamid.abc", status: "accepted" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Temporary outage" } }), { status: 503 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Template not found" } }), { status: 400 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = new HttpYCloudClient({
      apiKey: "yk_live_test",
      whatsappFrom: "+972501112233",
      webhookSecret: WEBHOOK_SECRET,
      wabaId: "waba_1",
      baseUrl: "https://api.ycloud.com/v2",
    });

    const ok = await client.sendTemplateMessage({
      to: "+972521234567",
      templateName: "crm_payment_link",
      language: "he",
      bodyParams: ["דנה", "שיעור", "12/05", "₪180", "https://pay.me"],
      externalId: "crm:1",
    });
    expect(ok).toEqual({
      mode: "sent",
      providerMessageId: "yc_1",
      wamid: "wamid.abc",
      status: "accepted",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.ycloud.com/v2/whatsapp/messages/sendDirectly",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "X-API-Key": "yk_live_test" }),
      }),
    );

    await expect(
      client.sendTemplateMessage({
        to: "+972521234567",
        templateName: "crm_payment_link",
        language: "he",
        bodyParams: ["דנה", "שיעור", "12/05", "₪180", "https://pay.me"],
        externalId: "crm:2",
      }),
    ).rejects.toMatchObject({ retryable: true, statusCode: 503 });

    await expect(
      client.sendTemplateMessage({
        to: "+972521234567",
        templateName: "missing_tpl",
        language: "he",
        bodyParams: ["דנה", "שיעור", "12/05", "₪180", "https://pay.me"],
        externalId: "crm:3",
      }),
    ).rejects.toMatchObject({ retryable: false, statusCode: 400 });
  });

  it("discovers wabaId via phoneNumbers and creates/edits templates with UTILITY category", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [{ phoneNumber: "+972501112233", wabaId: "waba_auto_99" }],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                wabaId: "waba_auto_99",
                name: "crm_payment_link",
                language: "he",
                category: "UTILITY",
                status: "APPROVED",
                components: [
                  { type: "BODY", text: RECOMMENDED_META_TEMPLATES.payment_link.recommendedBody },
                ],
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            wabaId: "waba_auto_99",
            name: "crm_custom_tpl",
            language: "he",
            category: "UTILITY",
            status: "PENDING",
            components: [
              { type: "BODY", text: RECOMMENDED_META_TEMPLATES.payment_link.recommendedBody },
            ],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = new HttpYCloudClient({
      apiKey: "yk_live_test",
      whatsappFrom: "+972501112233",
      webhookSecret: WEBHOOK_SECRET,
      wabaId: "",
      baseUrl: "https://api.ycloud.com/v2",
    });

    const list = await client.listTemplates();
    expect(list.wabaId).toBe("waba_auto_99");
    expect(list.templates).toHaveLength(1);
    expect(list.templates[0]?.placeholder_count).toBe(5);

    const created = await client.createTemplate({
      name: "crm_custom_tpl",
      language: "he",
      bodyText: RECOMMENDED_META_TEMPLATES.payment_link.recommendedBody,
    });
    expect(created.name).toBe("crm_custom_tpl");
    expect(created.category).toBe("UTILITY");
    expect(created.status).toBe("PENDING");
  });
});

describe("CrmService + Hono API + Webhook + MCP end-to-end YCloud flows", () => {
  function setup() {
    const store = new WhatsappMockStore();
    store.seedCustomer({
      id: 1,
      full_name: "דנה כהן",
      phone: "052-1234567",
      payer_name: "אמא של דנה",
      payer_phone: "054-9998877",
    });
    const ycloud = new FakeYCloudClient();
    const scheduler = { runNow: async () => {} } as unknown as FollowupScheduler;
    const service = new CrmService({ store, smtp: SIMULATED_SMTP, scheduler, ycloud });
    const app = createApp({
      store: store as unknown as CrmStore,
      smtp: SIMULATED_SMTP,
      scheduler,
      service,
    });
    return { store, ycloud, service, app };
  }

  it("sends payment links and reminders via HTTP routes and marks performances sent", async () => {
    const { store, ycloud, app } = setup();
    store.performances.push(makePerformance({ id: 10, event_date: "2026-05-14" }));

    const linkRes = await app.request("/api/performances/10/payment-link/send", { method: "POST" });
    expect(linkRes.status).toBe(200);
    const linkJson = (await linkRes.json()) as {
      performance: Performance;
      send_result: { mode: string; provider_message_id: string };
    };
    expect(linkJson.send_result.mode).toBe("sent");
    expect(linkJson.performance.payment_link_sent_at).toBeTruthy();
    expect(ycloud.sent[0]?.to).toBe("+972521234567");
    expect(store.messages[0]?.reminder_phase).toBe("payment_link");

    const remRes = await app.request("/api/payment-reminders/10/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phase: "before" }),
    });
    expect(remRes.status).toBe(200);
    expect(store.performances[0]?.payment_reminder_before_sent_at).toBeTruthy();
  });

  it("handles auto-reminder sweep: transient 5xx retries once after 15m, permanent 4xx fails immediately, missing fields skip + notify", async () => {
    const { store, ycloud, service } = setup();
    const now = new Date("2026-05-13T12:00:00+03:00"); // Wednesday noon

    // Performance 1: transient 503 failure -> retry in 15m
    store.performances.push(makePerformance({ id: 1, event_date: "2026-05-14" }));
    // Performance 2: missing price -> skip + warning
    store.performances.push(makePerformance({ id: 2, event_date: "2026-05-14", price_ils: null }));

    ycloud.nextError = new YCloudApiError("Upstream 503", { statusCode: 503, retryable: true });
    const sweep1 = await service.processDueWhatsappPaymentReminders(now);
    expect(sweep1.retry_scheduled).toBe(1);
    expect(sweep1.skipped_missing).toBe(1);
    expect(sweep1.failed).toBe(0);
    expect(store.notifications.some((n) => n.kind === "whatsapp_warning")).toBe(true);

    // 5 minutes later: retry not due yet -> does not call YCloud again
    const sweep2 = await service.processDueWhatsappPaymentReminders(
      new Date(now.getTime() + 5 * 60_000),
    );
    expect(sweep2.sent).toBe(0);
    expect(sweep2.failed).toBe(0);
    expect(ycloud.sent).toHaveLength(1);

    // 16 minutes later: retry runs and fails again -> terminal failed + error notification
    ycloud.nextError = new YCloudApiError("Still 503", { statusCode: 503, retryable: true });
    const sweep3 = await service.processDueWhatsappPaymentReminders(
      new Date(now.getTime() + 16 * 60_000),
    );
    expect(sweep3.failed).toBe(1);
    expect(store.notifications.some((n) => n.kind === "error")).toBe(true);

    // 40 minutes later: terminal failed is NOT retried again
    const sweep4 = await service.processDueWhatsappPaymentReminders(
      new Date(now.getTime() + 40 * 60_000),
    );
    expect(sweep4.sent).toBe(0);
    expect(sweep4.failed).toBe(0);
    expect(ycloud.sent).toHaveLength(2);

    // Permanent 400 error fails immediately without scheduling retry
    store.performances.push(makePerformance({ id: 3, event_date: "2026-05-14" }));
    ycloud.nextError = new YCloudApiError("Invalid template", { statusCode: 400, retryable: false });
    const sweep5 = await service.processDueWhatsappPaymentReminders(
      new Date(now.getTime() + 45 * 60_000),
    );
    expect(sweep5.failed).toBe(1);
    expect(sweep5.retry_scheduled).toBe(0);
  });

  it("verifies webhook signatures, handles async delivery failure resurfacing, enforces privacy on inbound/echoes, and alerts on template review", async () => {
    const { store, app } = setup();
    const tomorrow = nowIso(store.tz).slice(0, 10);
    // Create a performance whose date is 1 day ahead of today so it appears in payment reminders when resurfaced
    const tomorrowDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    store.performances.push(makePerformance({ id: 20, event_date: tomorrowDate }));

    // Send reminder first
    const sendRes = await app.request("/api/payment-reminders/20/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phase: "before" }),
    });
    expect(sendRes.status).toBe(200);
    expect(store.performances[0]?.payment_reminder_before_sent_at).toBeTruthy();

    // 1. Invalid signature -> 401
    const badRes = await app.request("/api/webhooks/ycloud", {
      method: "POST",
      headers: { "ycloud-signature": "t=1,s=deadbeef" },
      body: JSON.stringify({ id: "evt_bad", type: "whatsapp.message.updated" }),
    });
    expect(badRes.status).toBe(401);

    // 2. Async delivery failure -> clears sent_at, marks attempt failed, alerts, and resurfaces reminder
    const failPayload = JSON.stringify({
      id: "evt_fail_1",
      type: "whatsapp.message.updated",
      whatsappMessage: {
        id: "yc_msg_1",
        wamid: "wamid.test_1",
        status: "failed",
        errorMessage: "Recipient number not on WhatsApp",
      },
    });
    const failRes = await app.request("/api/webhooks/ycloud", {
      method: "POST",
      headers: { "ycloud-signature": signYCloudBody(failPayload) },
      body: failPayload,
    });
    expect(failRes.status).toBe(200);
    expect(store.performances[0]?.payment_reminder_before_sent_at).toBeNull();
    expect(store.messages[0]?.delivery_status).toBe("failed");
    expect(store.notifications.some((n) => n.kind === "error")).toBe(true);

    const remindersRes = await app.request("/api/payment-reminders");
    const reminders = (await remindersRes.json()) as Array<{
      performance_id: number;
      last_delivery_status?: string;
    }>;
    const resurfaced = reminders.find((r) => r.performance_id === 20);
    expect(resurfaced?.last_delivery_status).toBe("failed");

    // Duplicate webhook event is ignored idempotently
    const dupRes = await app.request("/api/webhooks/ycloud", {
      method: "POST",
      headers: { "ycloud-signature": signYCloudBody(failPayload) },
      body: failPayload,
    });
    expect(await dupRes.json()).toMatchObject({ ok: true, duplicate: true });

    // 3. Inbound message from UNKNOWN phone -> discarded with zero storage and zero notifications
    const beforeMsgCount = store.messages.length;
    const beforeNotifCount = store.notifications.length;
    const unknownInbound = JSON.stringify({
      id: "evt_in_unknown",
      type: "whatsapp.inbound_message.received",
      whatsappInboundMessage: {
        id: "in_1",
        wamid: "wamid.unknown_1",
        from: "+972559990000",
        to: "+972501112233",
        type: "text",
        text: { body: "Private personal chat" },
      },
    });
    const unkRes = await app.request("/api/webhooks/ycloud", {
      method: "POST",
      headers: { "ycloud-signature": signYCloudBody(unknownInbound) },
      body: unknownInbound,
    });
    expect(await unkRes.json()).toMatchObject({ ok: true, handled: "inbound_discarded" });
    expect(store.messages).toHaveLength(beforeMsgCount);
    expect(store.notifications).toHaveLength(beforeNotifCount);

    // 4. Inbound message from known payer_phone -> logged silently (no notification!)
    const knownInbound = JSON.stringify({
      id: "evt_in_known",
      type: "whatsapp.inbound_message.received",
      whatsappInboundMessage: {
        id: "in_2",
        wamid: "wamid.known_1",
        from: "+972549998877",
        to: "+972501112233",
        type: "text",
        text: { body: "שילמתי עכשיו תודה!" },
        customerProfile: { name: "אמא של דנה" },
      },
    });
    const knownRes = await app.request("/api/webhooks/ycloud", {
      method: "POST",
      headers: { "ycloud-signature": signYCloudBody(knownInbound) },
      body: knownInbound,
    });
    expect(await knownRes.json()).toMatchObject({ ok: true, handled: "inbound_logged", customer_ids: [1] });
    expect(store.messages[0]?.direction).toBe("inbound");
    expect(store.messages[0]?.body).toBe("שילמתי עכשיו תודה!");
    expect(store.notifications).toHaveLength(beforeNotifCount); // Silent!

    // 5. SMB phone echo for CRM-sent wamid is deduped; phone-sent echo to known customer is logged silently; unknown discarded
    const crmEcho = JSON.stringify({
      id: "evt_echo_dup",
      type: "whatsapp.smb.message.echoes",
      whatsappMessage: {
        id: "echo_1",
        wamid: "wamid.test_1",
        from: "+972501112233",
        to: "+972521234567",
        type: "text",
        text: { body: "Already logged by CRM" },
      },
    });
    expect(
      await (
        await app.request("/api/webhooks/ycloud", {
          method: "POST",
          headers: { "ycloud-signature": signYCloudBody(crmEcho) },
          body: crmEcho,
        })
      ).json(),
    ).toMatchObject({ ok: true, handled: "echo_deduped" });

    const phoneEcho = JSON.stringify({
      id: "evt_echo_phone",
      type: "whatsapp.smb.message.echoes",
      whatsappMessage: {
        id: "echo_2",
        wamid: "wamid.phone_2",
        from: "+972501112233",
        to: "+972521234567",
        type: "text",
        text: { body: "מעולה נתראה בשיעור!" },
      },
    });
    expect(
      await (
        await app.request("/api/webhooks/ycloud", {
          method: "POST",
          headers: { "ycloud-signature": signYCloudBody(phoneEcho) },
          body: phoneEcho,
        })
      ).json(),
    ).toMatchObject({ ok: true, handled: "echo_logged", customer_ids: [1] });
    expect(store.messages[0]?.direction).toBe("outbound_app");

    // 6. Template reviewed & recategorized notifications
    const tplCat = JSON.stringify({
      id: "evt_tpl_cat",
      type: "whatsapp.template.category_updated",
      whatsappTemplate: {
        name: "crm_payment_reminder_before",
        language: "he",
        newCategory: "MARKETING",
        previousCategory: "UTILITY",
      },
    });
    const catRes = await app.request("/api/webhooks/ycloud", {
      method: "POST",
      headers: { "ycloud-signature": signYCloudBody(tplCat) },
      body: tplCat,
    });
    expect(catRes.status).toBe(200);
    expect(store.notifications.some((n) => n.kind === "whatsapp_warning" && n.text.includes("MARKETING"))).toBe(
      true,
    );
    expect(tomorrow).toBeTruthy();
  });

  it("supports template management & test endpoints and MCP send_payment_link / send_payment_reminder tools", async () => {
    const { store, app } = setup();
    store.performances.push(makePerformance({ id: 30, event_date: "2026-05-14" }));

    // Template create + assign to slot
    const createRes = await app.request("/api/settings/whatsapp/templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "create",
        slot: "payment_link",
        name: "crm_new_pay_link",
        language: "he",
        body_text: RECOMMENDED_META_TEMPLATES.payment_link.recommendedBody,
        assign_to_slot: true,
      }),
    });
    expect(createRes.status).toBe(200);
    expect(store.settings.whatsapp_template_payment_link_name).toBe("crm_new_pay_link");

    // Test send endpoint
    const testRes = await app.request("/api/settings/whatsapp/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "052-1234567", slot: "payment_link" }),
    });
    expect(testRes.status).toBe(200);
    expect(await testRes.json()).toMatchObject({
      mode: "sent",
      template_name: "crm_new_pay_link",
    });

    // MCP tools
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      fetch: (url, init) => Promise.resolve(app.fetch(new Request(url, init))),
    });
    const client = new Client({ name: "ycloud-test", version: "1.0.0" });
    await client.connect(transport);
    try {
      const linkCall = await client.callTool({
        name: "send_payment_link",
        arguments: { performance_id: 30 },
      });
      expect(linkCall.isError).toBeFalsy();
      expect(store.performances[0]?.payment_link_sent_at).toBeTruthy();

      const remCall = await client.callTool({
        name: "send_payment_reminder",
        arguments: { performance_id: 30, phase: "after" },
      });
      expect(remCall.isError).toBeFalsy();
      expect(store.performances[0]?.payment_reminder_after_sent_at).toBeTruthy();
    } finally {
      await client.close();
    }
  });

  it("supports creating and sending templates that use only a subset of variables (or zero variables)", async () => {
    const { store, app, ycloud } = setup();
    // Performance without price_ils — should succeed when template does not use {price}
    store.performances.push(
      makePerformance({ id: 31, event_date: "2026-05-14", price_ils: null }),
    );

    // Create a 2-variable template using named placeholders ({first_name} and {payment_link} only)
    const createRes = await app.request("/api/settings/whatsapp/templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "create",
        slot: "payment_reminder_before",
        name: "crm_short_reminder",
        language: "he",
        body_text: "היי {first_name}, מזכירה להסדיר תשלום כאן: {payment_link}. תודה!",
        assign_to_slot: true,
      }),
    });
    expect(createRes.status).toBe(200);
    const createdJson = (await createRes.json()) as {
      template: { body_text: string; placeholder_count: number };
      variables: string[];
    };
    expect(createdJson.template.body_text).toBe(
      "היי {{1}}, מזכירה להסדיר תשלום כאן: {{2}}. תודה!",
    );
    expect(createdJson.template.placeholder_count).toBe(2);
    expect(createdJson.variables).toEqual(["first_name", "payment_link"]);
    expect(store.settings.whatsapp_template_before_vars).toEqual(["first_name", "payment_link"]);

    // Sending reminder for performance with price_ils=null succeeds with exactly 2 params
    const sendRes = await app.request("/api/payment-reminders/31/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phase: "before" }),
    });
    expect(sendRes.status).toBe(200);
    expect(ycloud.sent).toHaveLength(1);
    expect(ycloud.sent[0]?.bodyParams).toEqual(["דנה", "https://pay.example.com/vocal"]);

    // 0-variable template creates without example.body_text and sends without body components
    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      if (init?.body) capturedBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          wabaId: "waba_1",
          name: "crm_no_vars",
          language: "he",
          category: "UTILITY",
          status: "PENDING",
          components: [{ type: "BODY", text: "תזכורת קצרה להסדרת תשלום, תודה!" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    const httpClient = new HttpYCloudClient(
      {
        apiKey: "k",
        whatsappFrom: "+972501112233",
        webhookSecret: "s",
        wabaId: "waba_1",
        baseUrl: "https://api.ycloud.com/v2",
      },
      mockFetch,
    );
    await httpClient.createTemplate({
      name: "crm_no_vars",
      language: "he",
      bodyText: "תזכורת קצרה להסדרת תשלום, תודה!",
    });
    const createdBody = capturedBodies[0] as { components: Array<Record<string, unknown>> };
    expect(createdBody.components[0]?.example).toBeUndefined();
  });

  it("works in simulated mode when YCloud credentials are unset", async () => {
    const sim = new SimulatedYCloudClient();
    const list = await sim.listTemplates();
    expect(list.templates).toHaveLength(3);
    const send = await sim.sendTemplateMessage({
      to: "+972521234567",
      templateName: "crm_payment_link",
      language: "he",
      bodyParams: ["דנה", "שיעור", "12/05", "₪180", "https://pay.me"],
      externalId: "sim:1",
    });
    expect(send.mode).toBe("simulated");
    expect(send.status).toBe("sent");
  });

  it("handles YCloud/Meta edge cases: PATCH omits category, AbortError is non-retryable, smb.message.created logs silently, Friday surfaces Sunday reminders, custom template body updates preview, and async payment_link failure alerts", async () => {
    // 1. PATCH /whatsapp/templates omits category & AbortError is non-retryable
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            wabaId: "waba_1",
            name: "crm_payment_link",
            language: "he",
            category: "UTILITY",
            status: "PENDING",
            components: [
              { type: "BODY", text: RECOMMENDED_META_TEMPLATES.payment_link.recommendedBody },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));
    vi.stubGlobal("fetch", fetchMock);

    const httpClient = new HttpYCloudClient({
      apiKey: "yk_live_test",
      whatsappFrom: "+972501112233",
      webhookSecret: WEBHOOK_SECRET,
      wabaId: "waba_1",
      baseUrl: "https://api.ycloud.com/v2",
    });

    await httpClient.editTemplate({
      name: "crm_payment_link",
      language: "he",
      bodyText: RECOMMENDED_META_TEMPLATES.payment_link.recommendedBody,
    });
    const patchBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    expect(patchBody.category).toBeUndefined();
    expect(patchBody.components).toBeDefined();

    await expect(
      httpClient.sendTemplateMessage({
        to: "+972521234567",
        templateName: "crm_payment_link",
        language: "he",
        bodyParams: ["דנה", "שיעור", "12/05", "₪180", "https://pay.me"],
        externalId: "crm:abort",
      }),
    ).rejects.toMatchObject({ retryable: false });

    // 2. Friday with Shabbat skip surfaces Sunday's reminder in computePendingPaymentReminders
    const cfg = makeRuntimeConfig({ whatsapp_skip_shabbat: true });
    const sundayPerf = makePerformance({ id: 50, event_date: "2026-05-17" }); // Sunday
    const fridayReminders = computePendingPaymentReminders([sundayPerf], cfg, "2026-05-15"); // Friday
    expect(fridayReminders.map((r) => [r.performance_id, r.phase])).toEqual([[50, "before"]]);

    // 3. Custom edited template body is cached and reflected in previewPaymentLink,
    //    whatsapp.smb.message.created is logged silently, and async payment_link failure alerts.
    const { store, app } = setup();
    store.performances.push(makePerformance({ id: 60, event_date: "2026-05-14" }));

    const customBody =
      "שלום {{1}} היקרה! שיעור {{2}} נקבע ל-{{3}} במחיר {{4}}. לתשלום מהיר: {{5}} תודה!";
    const editRes = await app.request("/api/settings/whatsapp/templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "edit",
        slot: "payment_link",
        name: "crm_payment_link",
        language: "he",
        body_text: customBody,
        assign_to_slot: true,
      }),
    });
    expect(editRes.status).toBe(200);

    const previewRes = await app.request("/api/performances/60/payment-link");
    const previewJson = (await previewRes.json()) as { api_preview_text?: string };
    expect(previewJson.api_preview_text).toContain("שלום דנה היקרה!");

    // Send payment link then deliver async webhook failure -> creates error notification
    await app.request("/api/performances/60/payment-link/send", { method: "POST" });
    const failLinkPayload = JSON.stringify({
      id: "evt_link_fail_60",
      type: "whatsapp.message.updated",
      whatsappMessage: {
        id: "yc_msg_1",
        wamid: "wamid.test_1",
        status: "failed",
        errorMessage: "Undeliverable",
      },
    });
    await app.request("/api/webhooks/ycloud", {
      method: "POST",
      headers: { "ycloud-signature": signYCloudBody(failLinkPayload) },
      body: failLinkPayload,
    });
    expect(
      store.notifications.some((n) => n.kind === "error" && n.text.includes("קישור התשלום")),
    ).toBe(true);

    // whatsapp.smb.message.created event logs phone-app message silently
    const smbCreatedPayload = JSON.stringify({
      id: "evt_smb_created_1",
      type: "whatsapp.smb.message.created",
      whatsappMessage: {
        id: "smb_1",
        wamid: "wamid.smb_created_1",
        from: "+972501112233",
        to: "+972521234567",
        type: "text",
        text: { body: "נשלח ישירות מאפליקציית העסק בטלפון" },
      },
    });
    const smbRes = await app.request("/api/webhooks/ycloud", {
      method: "POST",
      headers: { "ycloud-signature": signYCloudBody(smbCreatedPayload) },
      body: smbCreatedPayload,
    });
    expect(await smbRes.json()).toMatchObject({ ok: true, handled: "echo_logged" });
    expect(store.messages[0]?.direction).toBe("outbound_app");
  });
});
