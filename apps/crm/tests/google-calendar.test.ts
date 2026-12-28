import crypto from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.js";
import { loadEnvConfig, type SmtpConfig } from "../src/server/config.js";
import {
  ApiError,
  type CrmStore,
  type CustomerCreateData,
  type CustomerUpdateData,
  type PerformanceCreateData,
  type PerformanceListFilters,
  type PerformanceUpdateData,
  type RecurringSeriesCreateData,
  type RecurringSeriesUpdateFromDateData,
} from "../src/server/db.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import {
  buildCalendarEventInput,
  buildGoogleCalendarEventBody,
  formatRfc3339InTz,
  GoogleCalendarApiClient,
  GoogleCalendarSyncTokenExpiredError,
  localDateTimeToUtcMs,
  localIsoToUtcMs,
  parseGoogleCalendarSchedule,
  type GoogleCalendarClient,
  type GoogleCalendarEventInput,
  type GoogleCalendarListChangesResult,
  type GoogleCalendarRemoteEvent,
  type GoogleCalendarWatchInput,
  type GoogleCalendarWatchResponse,
} from "../src/server/googleCalendar.js";
import type { IncomeSheetClient } from "../src/server/incomeSheet.js";
import type { FollowupScheduler } from "../src/server/scheduler.js";
import { CrmService, type CrmStorePort } from "../src/server/service.js";
import { isoWeekday, nowIso, shiftIsoDate } from "../src/server/time.js";
import type {
  Customer,
  NotificationItem,
  PaymentSource,
  PaymentStatus,
  Performance,
  ProductConfig,
  RecurringLessonSeries,
  RuntimeConfig,
  StatusConfig,
} from "../src/shared/types.js";

const SIMULATED_SMTP: SmtpConfig = {
  host: "",
  port: 587,
  security: "starttls",
  user: "",
  password: "",
  from_email: "",
  reply_to: "",
};

function makeRuntimeConfig(): RuntimeConfig {
  const products = Object.fromEntries(DEFAULT_PRODUCTS.map((p) => [p.key, { ...p, videos: [...p.videos] }]));
  const statuses = Object.fromEntries(DEFAULT_STATUSES.map((s) => [s.key, { ...s }]));
  return {
    settings: { ...DEFAULT_SETTINGS },
    products,
    productOrder: DEFAULT_PRODUCTS.map((p) => p.key),
    statuses,
    statusOrder: DEFAULT_STATUSES.map((s) => s.key),
  };
}

function makeFakeServiceAccountB64(): { b64: string; email: string } {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const email = "crm-bot@example-proj.iam.gserviceaccount.com";
  const b64 = Buffer.from(
    JSON.stringify({
      client_email: email,
      private_key: pem,
      token_uri: "https://oauth2.googleapis.com/token",
    }),
    "utf8",
  ).toString("base64");
  return { b64, email };
}

class FakeGoogleCalendarClient implements GoogleCalendarClient {
  readonly enabled = true;
  readonly calendarId: string;
  webhookUrl: string | null;
  events = new Map<string, GoogleCalendarEventInput>();
  upsertCalls: Array<{ existingEventId: string | null; input: GoogleCalendarEventInput }> = [];
  deleteCalls: string[] = [];
  listChangesCalls: Array<string | null> = [];
  watchCalls: GoogleCalendarWatchInput[] = [];
  stopCalls: Array<{ channelId: string; resourceId: string }> = [];
  pendingRemoteChanges: GoogleCalendarRemoteEvent[] = [];
  nextSyncTokenValue = "sync_tok_1";
  syncTokenSeq = 1;
  nextId = 1;
  nextResourceSeq = 1;
  failNextUpsertWith: Error | null = null;
  failNextDeleteWith: Error | null = null;
  failNextListChangesWith: Error | null = null;
  failNextWatchWith: Error | null = null;
  onWatchEvents: ((input: GoogleCalendarWatchInput) => Promise<void>) | null = null;

  constructor(calendarId = "owner@gmail.com", webhookUrl: string | null = null) {
    this.calendarId = calendarId;
    this.webhookUrl = webhookUrl;
  }

  async upsertEvent(
    existingEventId: string | null,
    input: GoogleCalendarEventInput,
  ): Promise<string> {
    this.upsertCalls.push({ existingEventId, input });
    if (this.failNextUpsertWith) {
      const err = this.failNextUpsertWith;
      this.failNextUpsertWith = null;
      throw err;
    }
    const id = existingEventId || `gcal_evt_${this.nextId++}`;
    this.events.set(id, input);
    return id;
  }

  async deleteEvent(eventId: string): Promise<void> {
    this.deleteCalls.push(eventId);
    if (this.failNextDeleteWith) {
      const err = this.failNextDeleteWith;
      this.failNextDeleteWith = null;
      throw err;
    }
    this.events.delete(eventId);
  }

  async listChanges(syncToken: string | null): Promise<GoogleCalendarListChangesResult> {
    this.listChangesCalls.push(syncToken);
    if (this.failNextListChangesWith) {
      const err = this.failNextListChangesWith;
      this.failNextListChangesWith = null;
      throw err;
    }
    const items = this.pendingRemoteChanges.splice(0, this.pendingRemoteChanges.length);
    const nextSyncToken = `sync_tok_${this.syncTokenSeq++}`;
    this.nextSyncTokenValue = nextSyncToken;
    return { items, nextSyncToken };
  }

  async watchEvents(input: GoogleCalendarWatchInput): Promise<GoogleCalendarWatchResponse> {
    this.watchCalls.push(input);
    if (this.onWatchEvents) {
      await this.onWatchEvents(input);
    }
    if (this.failNextWatchWith) {
      const err = this.failNextWatchWith;
      this.failNextWatchWith = null;
      throw err;
    }
    return {
      channelId: input.channelId,
      resourceId: `res_${this.nextResourceSeq++}`,
      expirationMs: input.expirationMs,
    };
  }

  async stopChannel(channelId: string, resourceId: string): Promise<void> {
    this.stopCalls.push({ channelId, resourceId });
  }
}

class MiniCalendarStore implements CrmStorePort {
  readonly tz = "Asia/Jerusalem";
  cfg: RuntimeConfig = makeRuntimeConfig();
  customers = new Map<number, Customer>();
  performances: Performance[] = [];
  series: RecurringLessonSeries[] = [];
  notifications: NotificationItem[] = [];
  private nextCustomerId = 1;
  private nextPerfId = 1;
  private nextSeriesId = 1;
  private nextNotifId = 1;

  async ping(): Promise<void> {}
  async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
    return fn(undefined as unknown as PoolConnection);
  }
  async loadRuntimeConfig(): Promise<RuntimeConfig> {
    return this.cfg;
  }
  async updateSettings() {
    return this.cfg.settings;
  }
  async upsertStatus(s: StatusConfig) {
    this.cfg.statuses[s.key] = s;
    return s;
  }
  async deleteStatus() {}
  async upsertProduct(p: ProductConfig) {
    this.cfg.products[p.key] = p;
    if (!this.cfg.productOrder.includes(p.key)) this.cfg.productOrder.push(p.key);
    return p;
  }
  async deleteProduct() {}
  async listCustomers(): Promise<Customer[]> {
    return Array.from(this.customers.values());
  }
  async listUnreadNotifications(): Promise<NotificationItem[]> {
    return this.notifications.filter((n) => !n.read);
  }
  async getCustomer(id: number): Promise<Customer> {
    const c = this.customers.get(id);
    if (!c) throw new ApiError("לקוח לא נמצא", 404);
    return { ...c };
  }
  async startTimer(): Promise<void> {}
  async createCustomer(data: CustomerCreateData): Promise<Customer> {
    const c: Customer = {
      id: this.nextCustomerId++,
      full_name: data.full_name,
      role: data.role ?? "",
      id_number: "",
      phone: data.phone ?? "",
      email: data.email ?? "",
      address: "",
      city: data.city ?? "",
      region: "",
      organization: data.organization ?? "",
      status: data.status ?? "new",
      products: data.products ?? [],
      next_contact_date: null,
      notes: data.notes ?? "",
      followup_due_at: null,
      followup_sent_at: null,
      created_at: nowIso(this.tz),
      tags: "",
      source: "manual",
      prepaid_lesson_credits: 0,
    };
    this.customers.set(c.id, c);
    return { ...c };
  }
  async updateCustomer(id: number, data: CustomerUpdateData): Promise<Customer> {
    const prev = await this.getCustomer(id);
    const next: Customer = {
      ...prev,
      full_name: data.full_name ?? prev.full_name,
      organization: data.organization ?? prev.organization,
      phone: data.phone ?? prev.phone,
    };
    this.customers.set(id, next);
    return { ...next };
  }
  async deleteCustomer(id: number): Promise<void> {
    this.customers.delete(id);
    this.performances = this.performances.filter((p) => p.customer_id !== id);
    this.series = this.series.filter((s) => s.customer_id !== id);
  }
  async adjustCustomerPrepaidCredits(): Promise<number> {
    return 0;
  }
  async listActivities() {
    return [];
  }
  async createActivity(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateActivity(): Promise<never> {
    throw new Error("not implemented");
  }
  async deleteActivity() {}

  private hydrate(p: Performance): Performance {
    const c = this.customers.get(p.customer_id);
    return {
      ...p,
      customer_name: c?.full_name ?? p.customer_name,
      customer_organization: c?.organization ?? p.customer_organization,
      customer_phone: c?.phone ?? p.customer_phone,
    };
  }

  async listPerformances(filters: PerformanceListFilters = {}): Promise<Performance[]> {
    return this.performances
      .filter((p) => (filters.customerId ? p.customer_id === filters.customerId : true))
      .filter((p) => (filters.status ? p.status === filters.status : true))
      .filter((p) => (filters.eventKind ? p.event_kind === filters.eventKind : true))
      .sort((a, b) => a.event_date.localeCompare(b.event_date) || a.id - b.id)
      .map((p) => this.hydrate(p));
  }
  async getPerformance(id: number): Promise<Performance> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) throw new ApiError("אירוע לא נמצא", 404);
    return this.hydrate(p);
  }
  async getPerformanceForUpdate(id: number): Promise<Performance> {
    return this.getPerformance(id);
  }
  async createPerformance(data: PerformanceCreateData): Promise<{ performance: Performance; customer: Customer }> {
    const c = await this.getCustomer(data.customer_id);
    const p: Performance = {
      id: this.nextPerfId++,
      customer_id: c.id,
      customer_name: c.full_name,
      customer_organization: c.organization,
      customer_phone: c.phone,
      product_key: data.product_key ?? null,
      event_kind: data.event_kind ?? "performance",
      event_date: data.event_date,
      event_time: data.event_time ?? null,
      duration_minutes: data.duration_minutes ?? (data.event_kind === "lesson" ? 45 : 60),
      location: data.location ?? "",
      price_ils: data.price_ils ?? null,
      status: data.status ?? "scheduled",
      notes: data.notes ?? "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: false,
      payment_status: data.payment_status ?? "unpaid",
      payment_source: data.payment_source ?? "none",
      paid_at: data.paid_at ?? null,
      created_at: nowIso(this.tz),
      updated_at: null,
    };
    this.performances.push(p);
    return { performance: this.hydrate(p), customer: c };
  }
  async updatePerformance(id: number, data: PerformanceUpdateData): Promise<Performance> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) throw new ApiError("אירוע לא נמצא", 404);
    const cancelingBundle =
      p.status !== "canceled" &&
      data.status === "canceled" &&
      p.payment_status === "paid" &&
      p.payment_source === "bundle";
    if (cancelingBundle) {
      const c = this.customers.get(p.customer_id);
      if (c) c.prepaid_lesson_credits = (c.prepaid_lesson_credits ?? 0) + 1;
      p.payment_status = "unpaid";
      p.payment_source = "none";
      p.paid_at = null;
    }
    if (data.event_date !== undefined) p.event_date = data.event_date;
    if (data.event_time !== undefined) p.event_time = data.event_time;
    if (data.duration_minutes !== undefined) p.duration_minutes = data.duration_minutes;
    if (data.location !== undefined) p.location = data.location;
    if (data.price_ils !== undefined) p.price_ils = data.price_ils;
    if (data.status !== undefined) p.status = data.status;
    if (data.notes !== undefined) p.notes = data.notes;
    if (data.product_key !== undefined) p.product_key = data.product_key;
    if (
      p.series_id &&
      (data.event_date !== undefined ||
        data.event_time !== undefined ||
        data.duration_minutes !== undefined ||
        data.location !== undefined)
    ) {
      p.series_exception = true;
    }
    p.updated_at = nowIso(this.tz);
    return this.hydrate(p);
  }
  async deletePerformance(id: number): Promise<Performance> {
    const idx = this.performances.findIndex((x) => x.id === id);
    if (idx === -1) throw new ApiError("אירוע לא נמצא", 404);
    const [removed] = this.performances.splice(idx, 1);
    return this.hydrate(removed!);
  }
  async listRecurringSeries(customerId?: number): Promise<RecurringLessonSeries[]> {
    return this.series.filter((s) => (customerId ? s.customer_id === customerId : true));
  }
  async getRecurringSeries(seriesId: number): Promise<RecurringLessonSeries> {
    const s = this.series.find((x) => x.id === seriesId);
    if (!s) throw new ApiError("סדרה לא נמצאה", 404);
    return { ...s };
  }
  async ensureSeriesHorizon(): Promise<Performance[]> {
    return [];
  }
  async createRecurringSeries(
    data: RecurringSeriesCreateData,
  ): Promise<{ series: RecurringLessonSeries; performances: Performance[]; customer: Customer }> {
    const c = await this.getCustomer(data.customer_id);
    const s: RecurringLessonSeries = {
      id: this.nextSeriesId++,
      customer_id: c.id,
      customer_name: c.full_name,
      product_key: data.product_key ?? "vocal_lesson",
      weekday: data.weekday ?? isoWeekday(data.start_date),
      event_time: data.event_time ?? null,
      duration_minutes: data.duration_minutes ?? 45,
      location: data.location ?? "",
      price_ils: data.price_ils ?? 180,
      start_date: data.start_date,
      end_date: data.end_date ?? null,
      notes: data.notes ?? "",
      payment_reminders_enabled: true,
      active: true,
      created_at: nowIso(this.tz),
      updated_at: null,
    };
    this.series.push(s);
    const created: Performance[] = [];
    for (let i = 0; i < 3; i += 1) {
      const dt = shiftIsoDate(s.start_date, i * 7);
      if (s.end_date && dt > s.end_date) break;
      const p: Performance = {
        id: this.nextPerfId++,
        customer_id: c.id,
        customer_name: c.full_name,
        customer_organization: c.organization,
        customer_phone: c.phone,
        product_key: s.product_key,
        event_kind: "lesson",
        event_date: dt,
        event_time: s.event_time,
        duration_minutes: s.duration_minutes,
        location: s.location,
        price_ils: s.price_ils,
        status: "scheduled",
        notes: s.notes,
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        series_id: s.id,
        series_original_date: dt,
        series_exception: false,
        payment_status: "unpaid",
        payment_source: "none",
        created_at: nowIso(this.tz),
        updated_at: null,
      };
      this.performances.push(p);
      created.push(this.hydrate(p));
    }
    return { series: s, performances: created, customer: c };
  }
  async updateRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
    data: RecurringSeriesUpdateFromDateData,
  ) {
    const s = await this.getRecurringSeries(seriesId);
    const updatedPerformances: Performance[] = [];
    const previousSnapshots = new Map<number, Performance>();
    const removedPerformances: Performance[] = [];
    for (const p of this.performances) {
      if (p.series_id === seriesId && p.event_date >= fromDate && p.status === "scheduled") {
        if (data.end_date && p.event_date > data.end_date) {
          p.status = "canceled";
          p.updated_at = nowIso(this.tz);
          removedPerformances.push(this.hydrate(p));
        } else {
          previousSnapshots.set(p.id, this.hydrate(p));
          if (data.event_time !== undefined) p.event_time = data.event_time;
          if (data.location !== undefined) p.location = data.location;
          p.updated_at = nowIso(this.tz);
          updatedPerformances.push(this.hydrate(p));
        }
      }
    }
    return { series: s, updatedPerformances, previousSnapshots, removedPerformances };
  }
  async cancelRecurringSeriesFromDate(seriesId: number, fromDate: string) {
    const s = await this.getRecurringSeries(seriesId);
    const canceledPerformances: Performance[] = [];
    for (const p of this.performances) {
      if (p.series_id === seriesId && p.event_date >= fromDate && p.status === "scheduled") {
        p.status = "canceled";
        p.updated_at = nowIso(this.tz);
        canceledPerformances.push(this.hydrate(p));
      }
    }
    return { series: s, canceledPerformances, refundedCredits: 0 };
  }
  async markPerformancePayment(
    performanceId: number,
    data: { payment_status: PaymentStatus; payment_source: PaymentSource; paid_at: string | null },
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("אירוע לא נמצא", 404);
    p.payment_status = data.payment_status;
    p.payment_source = data.payment_source;
    p.paid_at = data.paid_at;
    p.updated_at = nowIso(this.tz);
    return this.hydrate(p);
  }
  async markPerformancePaymentLinkSent(id: number): Promise<Performance> {
    return this.getPerformance(id);
  }
  async markPerformanceReminderSent(id: number): Promise<Performance> {
    return this.getPerformance(id);
  }
  async dismissPerformanceReminder(id: number): Promise<Performance> {
    return this.getPerformance(id);
  }
  async updatePerformanceSheetSync(
    performanceId: number,
    sync: {
      sheet_synced_at: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer: string | null;
      sheet_row_date: string | null;
      sheet_row_title: string | null;
    },
  ): Promise<void> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) return;
    p.sheet_synced_at = sync.sheet_synced_at;
    p.sheet_row_tab = sync.sheet_row_tab ?? null;
    p.sheet_row_customer = sync.sheet_row_customer;
    p.sheet_row_date = sync.sheet_row_date;
    p.sheet_row_title = sync.sheet_row_title;
  }
  async listEventsDueForSheetSync(): Promise<Performance[]> {
    return [];
  }
  async updatePerformanceGoogleSync(
    performanceId: number,
    sync: { google_event_id: string | null; google_synced_at: string | null },
  ): Promise<void> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) return;
    p.google_event_id = sync.google_event_id;
    p.google_synced_at = sync.google_synced_at;
  }
  async markCustomerPerformancesCalendarStale(customerId: number): Promise<number> {
    let count = 0;
    for (const p of this.performances) {
      if (p.customer_id === customerId && p.status !== "canceled" && p.google_event_id) {
        p.google_synced_at = null;
        count += 1;
      }
    }
    return count;
  }
  async markProductPerformancesCalendarStale(productKey: string): Promise<number> {
    let count = 0;
    for (const p of this.performances) {
      if (p.product_key === productKey && p.status !== "canceled" && p.google_event_id) {
        p.google_synced_at = null;
        count += 1;
      }
    }
    return count;
  }
  async listEventsDueForGoogleCalendarSync(): Promise<Performance[]> {
    return this.performances
      .filter(
        (p) =>
          (p.status !== "canceled" &&
            (!p.google_event_id ||
              !p.google_synced_at ||
              (p.updated_at !== null && p.updated_at > p.google_synced_at))) ||
          (p.status === "canceled" && Boolean(p.google_event_id)),
      )
      .sort((a, b) => a.event_date.localeCompare(b.event_date) || a.id - b.id)
      .map((p) => this.hydrate(p));
  }
  calendarSyncTokens = new Map<string, string | null>();
  calendarWatchChannels = new Map<
    string,
    { channelId: string; resourceId: string; token: string; webhookUrl: string; expirationMs: number } | null
  >();
  async findPerformanceByGoogleEventId(googleEventId: string): Promise<Performance | null> {
    const found = this.performances.find((p) => p.google_event_id === googleEventId);
    return found ? this.hydrate(found) : null;
  }
  async resetPerformanceBeforePaymentReminder(performanceId: number): Promise<void> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) return;
    p.payment_reminder_before_sent_at = null;
    p.payment_reminder_dismissed_at = null;
  }
  async getGoogleCalendarSyncToken(calendarId: string): Promise<string | null> {
    return this.calendarSyncTokens.get(calendarId) ?? null;
  }
  async saveGoogleCalendarSyncToken(calendarId: string, syncToken: string | null): Promise<void> {
    this.calendarSyncTokens.set(calendarId, syncToken);
  }
  async getGoogleCalendarWatchChannel(calendarId: string) {
    return this.calendarWatchChannels.get(calendarId) ?? null;
  }
  async saveGoogleCalendarWatchChannel(
    calendarId: string,
    channel: { channelId: string; resourceId: string; token: string; webhookUrl: string; expirationMs: number } | null,
  ): Promise<void> {
    this.calendarWatchChannels.set(calendarId, channel);
  }
  async getSumitReceipt() {
    return null;
  }
  async getSumitReceiptForUpdate() {
    return null;
  }
  async listSumitReceipts() {
    return [];
  }
  async listPendingSumitReceipts() {
    return [];
  }
  async getMaxSumitDocId() {
    return 0;
  }
  async listPerformancesBySumitDocId() {
    return [];
  }
  async insertSumitReceipt(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateSumitReceiptResolution(): Promise<never> {
    throw new Error("not implemented");
  }
  async resetSumitReceiptToPending(): Promise<never> {
    throw new Error("not implemented");
  }
  async logMessage() {}
  async getMessageLog() {
    return [];
  }
  async notify(customerId: number | null, kind: NotificationItem["kind"], text: string) {
    this.notifications.push({
      id: this.nextNotifId++,
      customer_id: customerId,
      kind,
      text,
      created_at: nowIso(this.tz),
      read: false,
    });
  }
  async notifyOnceIfUnread(customerId: number | null, kind: NotificationItem["kind"], text: string) {
    if (!this.notifications.some((n) => !n.read && n.text === text)) {
      await this.notify(customerId, kind, text);
    }
  }
  async markNotificationRead() {}
}

describe("Google Calendar event formatting & timezone math", () => {
  it("formats Israel winter (+02:00), summer (+03:00), and midnight rollover accurately as RFC3339", () => {
    const winterStart = localDateTimeToUtcMs("2026-01-15", "20:00", "Asia/Jerusalem");
    expect(formatRfc3339InTz(winterStart, "Asia/Jerusalem")).toBe("2026-01-15T20:00:00+02:00");

    const summerStart = localDateTimeToUtcMs("2026-07-15", "23:30", "Asia/Jerusalem");
    expect(formatRfc3339InTz(summerStart, "Asia/Jerusalem")).toBe("2026-07-15T23:30:00+03:00");
    expect(formatRfc3339InTz(summerStart + 90 * 60_000, "Asia/Jerusalem")).toBe(
      "2026-07-16T01:00:00+03:00",
    );
  });

  it("builds distinct Google Calendar payloads for timed performances, vocal lessons, and all-day events", () => {
    const cfg = makeRuntimeConfig();
    const perf: Performance = {
      id: 42,
      customer_id: 7,
      customer_name: "דנה לוי",
      customer_organization: "מתנ\"ס רעננה",
      customer_phone: "050-1112233",
      product_key: "sing_along",
      event_kind: "performance",
      event_date: "2026-07-10",
      event_time: "19:30",
      duration_minutes: 90,
      location: "רעננה",
      price_ils: 2400,
      status: "scheduled",
      notes: "להביא מיקרופון נוסף",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: false,
      payment_status: "unpaid",
      created_at: "2026-07-01T10:00:00",
      updated_at: null,
    };

    const perfInput = buildCalendarEventInput(perf, cfg, "Asia/Jerusalem");
    const perfBody = buildGoogleCalendarEventBody(perfInput);
    expect(perfBody.summary).toBe("מופע שירה בציבור – דנה לוי (מתנ\"ס רעננה)");
    expect(perfBody.location).toBe("רעננה");
    expect(perfBody.colorId).toBe("5");
    expect(perfBody.start).toEqual({
      dateTime: "2026-07-10T19:30:00+03:00",
      timeZone: "Asia/Jerusalem",
    });
    expect(perfBody.end).toEqual({
      dateTime: "2026-07-10T21:00:00+03:00",
      timeZone: "Asia/Jerusalem",
    });
    expect(String(perfBody.description)).toContain("050-1112233");
    expect(String(perfBody.description)).toContain("להביא מיקרופון נוסף");
    expect(perfBody.extendedProperties).toEqual({
      private: { crm_performance_id: "42", crm_event_kind: "performance" },
    });

    const allDayLesson: Performance = {
      ...perf,
      id: 43,
      customer_organization: "",
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: "2026-07-11",
      event_time: null,
      duration_minutes: 45,
      price_ils: 180,
      payment_status: "paid",
      notes: "",
    };
    const lessonBody = buildGoogleCalendarEventBody(
      buildCalendarEventInput(allDayLesson, cfg, "Asia/Jerusalem"),
    );
    expect(lessonBody.summary).toBe("שיעור פיתוח קול – דנה לוי");
    expect(lessonBody.colorId).toBe("5");
    expect(lessonBody.start).toEqual({ date: "2026-07-11" });
    expect(lessonBody.end).toEqual({ date: "2026-07-12" });
    expect(String(lessonBody.description)).toContain("שולם");
  });

  it("loads GOOGLE_CALENDAR_ID only when paired with GOOGLE_SERVICE_ACCOUNT_JSON_B64", () => {
    const withoutCal = loadEnvConfig({
      MYSQL_URL: "mysql://u:p@127.0.0.1:3306/crm",
      GOOGLE_SERVICE_ACCOUNT_JSON_B64: "abc",
    });
    expect(withoutCal.googleCalendar).toBeNull();

    const withBoth = loadEnvConfig({
      MYSQL_URL: "mysql://u:p@127.0.0.1:3306/crm",
      GOOGLE_SERVICE_ACCOUNT_JSON_B64: "abc",
      GOOGLE_CALENDAR_ID: "my.personal@gmail.com",
      TZ: "Asia/Jerusalem",
    });
    expect(withBoth.googleCalendar).toEqual({
      serviceAccountRaw: "abc",
      calendarId: "my.personal@gmail.com",
      timeZone: "Asia/Jerusalem",
      webhookUrl: null,
    });
  });
});

describe("GoogleCalendarApiClient HTTP protocol", () => {
  it("mints JWT token, deduplicates by crm_performance_id, self-heals 404/410 updates, and deletes idempotently", async () => {
    const { b64 } = makeFakeServiceAccountB64();
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    let mode: "create" | "dedup" | "heal404" | "delete410" | "err403" = "create";

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "tok_123", expires_in: 3600 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "err403") {
        return new Response(JSON.stringify({ error: { message: "Forbidden" } }), { status: 403 });
      }
      if (method === "GET" && url.includes("privateExtendedProperty=")) {
        const items = mode === "dedup" ? [{ id: "existing_evt_99", status: "confirmed" }] : [];
        return new Response(JSON.stringify({ items }), { status: 200 });
      }
      if (method === "PUT") {
        if (mode === "heal404") {
          return new Response(JSON.stringify({ error: { message: "Not Found" } }), { status: 404 });
        }
        return new Response(JSON.stringify({ id: url.split("/").pop() }), { status: 200 });
      }
      if (method === "POST") {
        return new Response(JSON.stringify({ id: "created_evt_1" }), { status: 200 });
      }
      if (method === "DELETE") {
        return new Response("", { status: mode === "delete410" ? 410 : 204 });
      }
      return new Response("unexpected", { status: 500 });
    });

    const client = new GoogleCalendarApiClient(
      {
        serviceAccountRaw: b64,
        calendarId: "owner@gmail.com",
        timeZone: "Asia/Jerusalem",
      },
      mockFetch,
    );

    const sampleInput: GoogleCalendarEventInput = {
      performanceId: 10,
      eventKind: "lesson",
      summary: "שיעור פיתוח קול – יעל",
      location: "סטודיו",
      description: "פרטים",
      eventDate: "2026-08-01",
      eventTime: "16:00",
      durationMinutes: 45,
      timeZone: "Asia/Jerusalem",
      colorId: "7",
    };

    // 1. Fresh create (queries dedup -> POST)
    const id1 = await client.upsertEvent(null, sampleInput);
    expect(id1).toBe("created_evt_1");

    // 2. Deduplication when DB lost event ID (queries dedup -> PUT existing)
    mode = "dedup";
    const id2 = await client.upsertEvent(null, sampleInput);
    expect(id2).toBe("existing_evt_99");

    // 3. Self-heal when existing event was manually deleted in Google Calendar (PUT 404 -> POST)
    mode = "heal404";
    const id3 = await client.upsertEvent("stale_evt", sampleInput);
    expect(id3).toBe("created_evt_1");

    // 4. Idempotent delete on 410 Gone
    mode = "delete410";
    await expect(client.deleteEvent("stale_evt")).resolves.toBeUndefined();

    // 5. Actionable Hebrew error on 403
    mode = "err403";
    await expect(client.upsertEvent("evt_x", sampleInput)).rejects.toThrow(/HTTP 403/);

    // Token endpoint was called only once thanks to caching!
    expect(calls.filter((c) => c.url === "https://oauth2.googleapis.com/token")).toHaveLength(1);
  });
});

describe("CrmService & REST API Google Calendar sync lifecycle", () => {
  const createHarness = (withCalendar = true) => {
    const store = new MiniCalendarStore();
    const calendar = withCalendar ? new FakeGoogleCalendarClient("owner@gmail.com") : undefined;
    const scheduler = { runNow: async () => {} } as unknown as FollowupScheduler;
    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler,
      googleCalendar: calendar,
    });
    const app = createApp({
      store: store as unknown as CrmStore,
      smtp: SIMULATED_SMTP,
      scheduler,
      service,
    });
    return { store, calendar, service, app };
  };

  it("syncs creates, edits, cancellations, uncancellations, deletes, recurring series, and customer deletion", async () => {
    const { store, calendar, service } = createHarness(true);
    const student = await service.createCustomer({
      full_name: "יעל כהן",
      phone: "052-9998877",
      products: ["vocal_lesson"],
    });

    // Create single performance -> synced immediately
    const created = await service.createPerformance({
      customer_id: student.id,
      product_key: "sing_along",
      event_kind: "performance",
      event_date: "2026-09-10",
      event_time: "20:00",
      duration_minutes: 60,
      location: "תל אביב",
      price_ils: 2000,
    });
    expect(created.performance.google_event_id).toBe("gcal_evt_1");
    expect(created.performance.google_synced_at).toBeTruthy();
    expect(calendar!.events.get("gcal_evt_1")?.location).toBe("תל אביב");

    // Edit performance -> updates same Google event
    const updated = await service.updatePerformance(created.performance.id, {
      location: "חיפה",
      event_time: "21:00",
    });
    expect(updated.google_event_id).toBe("gcal_evt_1");
    expect(calendar!.events.get("gcal_evt_1")?.location).toBe("חיפה");
    expect(calendar!.events.get("gcal_evt_1")?.eventTime).toBe("21:00");

    // Cancel performance -> deletes from Google Calendar and clears google_event_id
    const canceled = await service.updatePerformance(created.performance.id, {
      status: "canceled",
    });
    expect(canceled.google_event_id).toBeNull();
    expect(canceled.google_synced_at).toBeNull();
    expect(calendar!.events.has("gcal_evt_1")).toBe(false);

    // Uncancel performance -> recreates in Google Calendar
    const restored = await service.updatePerformance(created.performance.id, {
      status: "scheduled",
    });
    expect(restored.google_event_id).toBe("gcal_evt_2");
    expect(calendar!.events.has("gcal_evt_2")).toBe(true);

    // Create recurring vocal lesson series -> syncs all materialized lessons
    const seriesRes = await service.createRecurringSeries({
      customer_id: student.id,
      start_date: "2026-09-14",
      event_time: "17:00",
      duration_minutes: 45,
      location: "סטודיו",
      price_ils: 180,
    });
    expect(seriesRes.performances).toHaveLength(3);
    for (const p of seriesRes.performances) {
      expect(p.google_event_id).toBeTruthy();
      expect(calendar!.events.has(p.google_event_id!)).toBe(true);
    }

    // Cancel series from 2nd occurrence -> removes 2nd & 3rd from Google Calendar, keeps 1st
    const secondDate = seriesRes.performances[1]!.event_date;
    const cancelRes = await service.cancelRecurringSeriesFromDate(seriesRes.series.id, secondDate);
    expect(cancelRes.canceledCount).toBe(2);
    expect(calendar!.events.has(seriesRes.performances[0]!.google_event_id!)).toBe(true);
    expect(calendar!.events.has(seriesRes.performances[1]!.google_event_id!)).toBe(false);
    expect(calendar!.events.has(seriesRes.performances[2]!.google_event_id!)).toBe(false);

    // Deleting customer removes remaining Google Calendar events for that customer
    const remainingIds = store.performances
      .filter((p) => p.customer_id === student.id && p.google_event_id)
      .map((p) => p.google_event_id!);
    expect(remainingIds.length).toBeGreaterThanOrEqual(2);
    await service.deleteCustomer(student.id);
    for (const eid of remainingIds) {
      expect(calendar!.events.has(eid)).toBe(false);
    }
  });

  it("backfills pre-existing unsynced events and scopes force sync to upcoming by default unless include_past=true", async () => {
    const { store, calendar, app } = createHarness(true);
    const c = await store.createCustomer({ full_name: "נועם בר", phone: "054-1234567" });
    // Pre-existing historical & future events inserted directly before Calendar was enabled
    const past = await store.createPerformance({
      customer_id: c.id,
      product_key: "sing_along",
      event_kind: "performance",
      event_date: "2025-11-20",
      event_time: "19:00",
    });
    const future = await store.createPerformance({
      customer_id: c.id,
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: "2099-10-05",
      event_time: "16:30",
    });

    // GET /api/state exposes google_calendar_configured & target
    const stateResp = await app.request("/api/state");
    expect(stateResp.status).toBe(200);
    const stateJson = (await stateResp.json()) as {
      config: { google_calendar_configured: boolean; google_calendar_target: string };
    };
    expect(stateJson.config.google_calendar_configured).toBe(true);
    expect(stateJson.config.google_calendar_target).toBe("owner@gmail.com");

    // POST /api/calendar/sync backfills both past & future unsynced events
    const syncResp = await app.request("/api/calendar/sync", { method: "POST" });
    expect(syncResp.status).toBe(200);
    const syncJson = await syncResp.json();
    expect(syncJson).toEqual({
      created: 2,
      updated: 0,
      deleted: 0,
      failed: 0,
      total_active: 2,
      synced_total: 2,
      pulled_updated: 0,
      pulled_canceled: 0,
      pulled_blocked: 0,
    });
    expect((await store.getPerformance(past.performance.id)).google_event_id).toBeTruthy();
    expect((await store.getPerformance(future.performance.id)).google_event_id).toBeTruthy();

    // Second sync without force is a fast no-op
    const syncResp2 = await app.request("/api/calendar/sync", { method: "POST" });
    const syncJson2 = (await syncResp2.json()) as { created: number; updated: number };
    expect(syncJson2.created).toBe(0);
    expect(syncJson2.updated).toBe(0);

    // Force sync defaults to upcoming events only (skips historical 2025 event)
    const syncResp3 = await app.request("/api/calendar/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: true }),
    });
    const syncJson3 = (await syncResp3.json()) as { updated: number; synced_total: number };
    expect(syncJson3.updated).toBe(1);
    expect(syncJson3.synced_total).toBe(2);

    // Force sync with include_past=true re-upserts both past and upcoming active events
    const syncResp4 = await app.request("/api/calendar/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: true, include_past: true }),
    });
    const syncJson4 = (await syncResp4.json()) as { updated: number; synced_total: number };
    expect(syncJson4.updated).toBe(2);
    expect(syncJson4.synced_total).toBe(2);
    expect(calendar!.events.size).toBe(2);
  });

  it("returns 400 from POST /api/calendar/sync when Google Calendar is not configured", async () => {
    const { app } = createHarness(false);
    const resp = await app.request("/api/calendar/sync", { method: "POST" });
    expect(resp.status).toBe(400);
    const json = (await resp.json()) as { error: string };
    expect(json.error).toContain("GOOGLE_CALENDAR_ID");
  });

  it("preserves google_event_id and clears google_synced_at on edit failure so background sweep retries", async () => {
    const { store, calendar, service } = createHarness(true);
    const c = await service.createCustomer({ full_name: "אורי שמש" });
    const created = await service.createPerformance({
      customer_id: c.id,
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: "2026-10-12",
      event_time: "18:00",
    });
    const originalEventId = created.performance.google_event_id!;
    expect(originalEventId).toBeTruthy();

    // Inject transient error on edit
    calendar!.failNextUpsertWith = new Error("HTTP 503 temporary outage");
    const edited = await service.updatePerformance(created.performance.id, {
      location: "זום",
    });
    expect(edited.calendar_warning).toContain("HTTP 503");
    expect(edited.google_event_id).toBe(originalEventId);
    expect(edited.google_synced_at).toBeNull();

    // Background sweep retries and succeeds
    const retried = await service.syncDueEventsToGoogleCalendar(false);
    expect(retried).toBe(1);
    const fresh = await store.getPerformance(created.performance.id);
    expect(fresh.google_event_id).toBe(originalEventId);
    expect(fresh.google_synced_at).toBeTruthy();
    expect(calendar!.events.get(originalEventId)?.location).toBe("זום");
  });
});

describe("Two-way Google Calendar pull sync", () => {
  it("parses Google Calendar schedules into CRM timezone, clamps durations, and handles all-day events", () => {
    // UTC 17:00 in summer == Israel 20:00 (+03:00), 90 min duration
    const timed = parseGoogleCalendarSchedule(
      {
        start: { dateTime: "2027-07-15T17:00:00Z" },
        end: { dateTime: "2027-07-15T18:30:00Z" },
      },
      "Asia/Jerusalem",
      60,
    );
    expect(timed).toEqual({
      event_date: "2027-07-15",
      event_time: "20:00",
      duration_minutes: 90,
    });

    // Excessively long drag (> 12h) is clamped to 720 min
    const clamped = parseGoogleCalendarSchedule(
      {
        start: { dateTime: "2027-01-10T10:00:00+02:00" },
        end: { dateTime: "2027-01-12T10:00:00+02:00" },
      },
      "Asia/Jerusalem",
      60,
    );
    expect(clamped?.duration_minutes).toBe(720);

    // All-day event preserves fallback duration and sets event_time=null
    const allDay = parseGoogleCalendarSchedule(
      {
        start: { date: "2027-03-20" },
        end: { date: "2027-03-21" },
      },
      "Asia/Jerusalem",
      45,
    );
    expect(allDay).toEqual({
      event_date: "2027-03-20",
      event_time: null,
      duration_minutes: 45,
    });

    // localIsoToUtcMs matches Israel winter (+02:00) & summer (+03:00)
    expect(localIsoToUtcMs("2027-01-15T20:00:00", "Asia/Jerusalem")).toBe(
      Date.parse("2027-01-15T18:00:00Z"),
    );
    expect(localIsoToUtcMs("2027-07-15T20:00:00", "Asia/Jerusalem")).toBe(
      Date.parse("2027-07-15T17:00:00Z"),
    );
  });

  it("paginates GoogleCalendarApiClient.listChanges and throws GoogleCalendarSyncTokenExpiredError on 410", async () => {
    const { b64 } = makeFakeServiceAccountB64();
    let pageCalls = 0;
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "tok_list", expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.includes("syncToken=expired_tok")) {
        return new Response(JSON.stringify({ error: { message: "Sync token is no longer valid" } }), {
          status: 410,
        });
      }
      pageCalls += 1;
      if (pageCalls === 1) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "evt_a",
                status: "confirmed",
                updated: "2027-05-01T10:00:00Z",
                location: "סטודיו חדש",
                start: { dateTime: "2027-05-10T15:00:00Z" },
                end: { dateTime: "2027-05-10T16:00:00Z" },
                extendedProperties: { private: { crm_performance_id: "55" } },
              },
            ],
            nextPageToken: "page_2",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          items: [{ id: "evt_b", status: "cancelled", updated: "2027-05-01T11:00:00Z" }],
          nextSyncToken: "final_sync_tok",
        }),
        { status: 200 },
      );
    });

    const client = new GoogleCalendarApiClient(
      { serviceAccountRaw: b64, calendarId: "owner@gmail.com", timeZone: "Asia/Jerusalem" },
      mockFetch,
    );

    const listed = await client.listChanges(null);
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]?.crmPerformanceId).toBe(55);
    expect(listed.items[0]?.location).toBe("סטודיו חדש");
    expect(listed.items[1]?.status).toBe("cancelled");
    expect(listed.nextSyncToken).toBe("final_sync_tok");

    await expect(client.listChanges("expired_tok")).rejects.toBeInstanceOf(
      GoogleCalendarSyncTokenExpiredError,
    );
  });

  it("pulls reschedules (marking series_exception, resetting reminders, updating Income Sheet, alerting, and avoiding echo loops)", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("crm-cal@group.calendar.google.com");
    const sheetUpdatedRows: Array<{ customer: string; date: string }> = [];
    const mockSheet: IncomeSheetClient = {
      enabled: true,
      appendUnpaidRow: vi.fn(async () => {}),
      appendPaidRow: vi.fn(async () => {}),
      updateUnpaidRow: vi.fn(async (_loc, next) => {
        sheetUpdatedRows.push({ customer: next.customer, date: next.eventDate });
        return true;
      }),
      markRowPaid: vi.fn(async () => true),
      revertRowToUnpaid: vi.fn(async () => true),
      deleteMatchingRows: vi.fn(async () => 1),
      deletePaidRow: vi.fn(async () => true),
    };
    const scheduler = { runNow: async () => {} } as unknown as FollowupScheduler;
    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler,
      googleCalendar: calendar,
      incomeSheet: mockSheet,
    });

    const student = await service.createCustomer({ full_name: "נועה לוי", phone: "052-1112233" });
    const seriesRes = await service.createRecurringSeries({
      customer_id: student.id,
      start_date: "2099-03-01",
      event_time: "16:00",
      duration_minutes: 45,
      location: "סטודיו א",
      price_ils: 200,
    });
    const lesson = seriesRes.performances[0]!;
    // Simulate that reminder was already sent and row was synced to Income Sheet
    const rawLesson = store.performances.find((p) => p.id === lesson.id)!;
    rawLesson.payment_reminder_before_sent_at = "2099-02-28T09:00:00";
    rawLesson.sheet_synced_at = "2099-02-27T09:00:00";
    rawLesson.sheet_row_tab = "2099";
    rawLesson.sheet_row_customer = "נועה לוי";
    rawLesson.sheet_row_date = "1.3.99";
    rawLesson.sheet_row_title = "שיעור פיתוח קול נועה לוי";

    const upsertsBeforePull = calendar.upsertCalls.length;

    // Queue a Google Calendar reschedule + unrelated manual event
    calendar.pendingRemoteChanges.push(
      {
        id: "manual_personal_event_999",
        status: "confirmed",
        updated: "2099-02-28T12:00:00Z",
        location: "רופא שיניים",
        start: { dateTime: "2099-03-02T10:00:00+02:00" },
        end: { dateTime: "2099-03-02T11:00:00+02:00" },
        crmPerformanceId: null,
      },
      {
        id: lesson.google_event_id!,
        status: "confirmed",
        updated: "2099-02-28T13:00:00Z",
        location: "זום",
        start: { dateTime: "2099-03-04T18:30:00+02:00" },
        end: { dateTime: "2099-03-04T19:30:00+02:00" },
        crmPerformanceId: lesson.id,
      },
    );

    const res = await service.syncGoogleCalendarNow();
    expect(res.pulled_updated).toBe(1);
    expect(res.pulled_canceled).toBe(0);
    expect(res.pulled_blocked).toBe(0);
    expect(res.created).toBe(0);
    expect(res.updated).toBe(0);

    // Verify CRM updated schedule, duration, location, series_exception, and reset day-before reminder
    const updatedLesson = await store.getPerformance(lesson.id);
    expect(updatedLesson.event_date).toBe("2099-03-04");
    expect(updatedLesson.event_time).toBe("18:30");
    expect(updatedLesson.duration_minutes).toBe(60);
    expect(updatedLesson.location).toBe("זום");
    expect(updatedLesson.series_exception).toBe(true);
    expect(updatedLesson.payment_reminder_before_sent_at).toBeNull();

    // Unpaid Income Sheet row date updated
    expect(sheetUpdatedRows).toEqual([{ customer: "נועה לוי", date: "4.3.99" }]);

    // Alert posted in CRM Alerts bar
    expect(store.notifications.some((n) => n.kind === "calendar_sync" && n.text.includes("נועה לוי"))).toBe(true);

    // No echo push happened!
    expect(calendar.upsertCalls.length).toBe(upsertsBeforePull);

    // Sync token persisted
    expect(await store.getGoogleCalendarSyncToken("crm-cal@group.calendar.google.com")).toBe("sync_tok_1");

    // Re-receiving the exact same remote event as an echo is a pure no-op (no extra notification/push)
    const notifCountBeforeEcho = store.notifications.length;
    calendar.pendingRemoteChanges.push({
      id: lesson.google_event_id!,
      status: "confirmed",
      updated: "2099-02-28T13:01:00Z",
      location: "זום",
      start: { dateTime: "2099-03-04T18:30:00+02:00" },
      end: { dateTime: "2099-03-04T19:30:00+02:00" },
      crmPerformanceId: lesson.id,
    });
    const echoRes = await service.syncGoogleCalendarNow();
    expect(echoRes.pulled_updated).toBe(0);
    expect(echoRes.updated).toBe(0);
    expect(store.notifications.length).toBe(notifCountBeforeEcho);
  });

  it("handles Calendar deletions: cancels unpaid & refunds bundle lessons, but blocks & recreates paid/completed events", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("owner@gmail.com");
    const deletedSheetLocators: unknown[] = [];
    const mockSheet: IncomeSheetClient = {
      enabled: true,
      appendUnpaidRow: vi.fn(async () => {}),
      appendPaidRow: vi.fn(async () => {}),
      updateUnpaidRow: vi.fn(async () => true),
      markRowPaid: vi.fn(async () => true),
      revertRowToUnpaid: vi.fn(async () => true),
      deleteMatchingRows: vi.fn(async (locs) => {
        deletedSheetLocators.push(...locs);
        return locs.length;
      }),
      deletePaidRow: vi.fn(async () => true),
    };
    const scheduler = { runNow: async () => {} } as unknown as FollowupScheduler;
    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler,
      googleCalendar: calendar,
      incomeSheet: mockSheet,
    });

    const c = await service.createCustomer({ full_name: "תמר גל" });
    // 1. Unpaid scheduled performance
    const unpaid = (
      await service.createPerformance({
        customer_id: c.id,
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2099-04-10",
        event_time: "20:00",
      })
    ).performance;
    // 2. Bundle-paid scheduled vocal lesson
    const bundleLesson = (
      await service.createPerformance({
        customer_id: c.id,
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2099-04-12",
        event_time: "17:00",
        payment_status: "paid",
        payment_source: "bundle",
      })
    ).performance;
    // 3. Individually paid performance (Sumit/manual) -> protected!
    const paidPerf = (
      await service.createPerformance({
        customer_id: c.id,
        product_key: "band",
        event_kind: "performance",
        event_date: "2099-04-15",
        event_time: "21:00",
        payment_status: "paid",
        payment_source: "sumit",
      })
    ).performance;
    // 4. Completed performance -> protected!
    const completedPerf = (
      await service.createPerformance({
        customer_id: c.id,
        product_key: "duo",
        event_kind: "performance",
        event_date: "2026-01-10",
        event_time: "19:00",
        status: "completed",
      })
    ).performance;

    const oldPaidEventId = paidPerf.google_event_id!;
    const oldCompletedEventId = completedPerf.google_event_id!;

    // Simulate all 4 deleted in Google Calendar
    calendar.pendingRemoteChanges.push(
      {
        id: unpaid.google_event_id!,
        status: "cancelled",
        updated: "2099-04-01T10:00:00Z",
        location: "",
        start: null,
        end: null,
        crmPerformanceId: null,
      },
      {
        id: bundleLesson.google_event_id!,
        status: "cancelled",
        updated: "2099-04-01T10:01:00Z",
        location: "",
        start: null,
        end: null,
        crmPerformanceId: null,
      },
      {
        id: oldPaidEventId,
        status: "cancelled",
        updated: "2099-04-01T10:02:00Z",
        location: "",
        start: null,
        end: null,
        crmPerformanceId: null,
      },
      {
        id: oldCompletedEventId,
        status: "cancelled",
        updated: "2099-04-01T10:03:00Z",
        location: "",
        start: null,
        end: null,
        crmPerformanceId: null,
      },
    );

    const res = await service.syncGoogleCalendarNow();
    expect(res.pulled_canceled).toBe(2);
    expect(res.pulled_blocked).toBe(2);

    // Unpaid performance canceled + Income Sheet row removed
    const freshUnpaid = await store.getPerformance(unpaid.id);
    expect(freshUnpaid.status).toBe("canceled");
    expect(freshUnpaid.google_event_id).toBeNull();
    expect(deletedSheetLocators.length).toBe(1);

    // Bundle-paid lesson canceled + 1 credit refunded back to student
    const freshBundle = await store.getPerformance(bundleLesson.id);
    expect(freshBundle.status).toBe("canceled");
    expect(freshBundle.google_event_id).toBeNull();
    expect((await store.getCustomer(c.id)).prepaid_lesson_credits).toBe(1);

    // Individually paid & completed events kept intact and IMMEDIATELY recreated in Google Calendar
    const freshPaid = await store.getPerformance(paidPerf.id);
    expect(freshPaid.status).toBe("scheduled");
    expect(freshPaid.google_event_id).toBeTruthy();
    expect(freshPaid.google_event_id).not.toBe(oldPaidEventId);
    expect(calendar.events.has(freshPaid.google_event_id!)).toBe(true);

    const freshCompleted = await store.getPerformance(completedPerf.id);
    expect(freshCompleted.status).toBe("completed");
    expect(freshCompleted.google_event_id).toBeTruthy();
    expect(freshCompleted.google_event_id).not.toBe(oldCompletedEventId);
    expect(calendar.events.has(freshCompleted.google_event_id!)).toBe(true);

    // Guardrail warnings posted
    expect(store.notifications.filter((n) => n.kind === "calendar_warning")).toHaveLength(2);
  });

  it("resolves simultaneous edits via last-write-wins, recovers from 410 syncToken expiry, and pulls before force push", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("owner@gmail.com");
    const scheduler = { runNow: async () => {} } as unknown as FollowupScheduler;
    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler,
      googleCalendar: calendar,
    });

    const c = await service.createCustomer({ full_name: "דניאל אור" });
    const p1 = (
      await service.createPerformance({
        customer_id: c.id,
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2099-06-10",
        event_time: "20:00",
        location: "הרצליה",
      })
    ).performance;

    // Make p1 dirty in CRM with updated_at = 2027-06-01T12:00:00 (09:00Z in summer +03:00)
    const raw1 = store.performances.find((p) => p.id === p1.id)!;
    raw1.location = "תל אביב (CRM)";
    raw1.google_synced_at = "2027-06-01T11:00:00";
    raw1.updated_at = "2027-06-01T12:00:00";

    // Remote edit is OLDER (08:30Z < 09:00Z) -> CRM should win and push CRM's location
    calendar.pendingRemoteChanges.push({
      id: p1.google_event_id!,
      status: "confirmed",
      updated: "2027-06-01T08:30:00Z",
      location: "חיפה (Calendar ישן)",
      start: { dateTime: "2099-06-10T20:00:00+03:00" },
      end: { dateTime: "2099-06-10T21:00:00+03:00" },
      crmPerformanceId: p1.id,
    });

    const crmWinsRes = await service.syncGoogleCalendarNow();
    expect(crmWinsRes.pulled_updated).toBe(0);
    expect(crmWinsRes.updated).toBe(1);
    expect((await store.getPerformance(p1.id)).location).toBe("תל אביב (CRM)");
    expect(calendar.events.get(p1.google_event_id!)?.location).toBe("תל אביב (CRM)");

    // Now test 410 Gone recovery + Calendar newer wins + force=true pulls BEFORE pushing
    raw1.google_synced_at = "2027-06-01T12:00:00";
    raw1.updated_at = "2027-06-01T12:05:00"; // 09:05Z
    calendar.failNextListChangesWith = new GoogleCalendarSyncTokenExpiredError();
    calendar.pendingRemoteChanges.push({
      id: p1.google_event_id!,
      status: "confirmed",
      updated: "2027-06-01T10:00:00Z", // 10:00Z > 09:05Z -> Google Calendar wins!
      location: "ירושלים (Calendar חדש)",
      start: { dateTime: "2099-06-15T19:00:00+03:00" },
      end: { dateTime: "2099-06-15T20:30:00+03:00" },
      crmPerformanceId: p1.id,
    });

    const forceRes = await service.syncGoogleCalendarNow({ force: true });
    expect(forceRes.pulled_updated).toBe(1);
    // Recovered from 410 by clearing token and retrying with null!
    expect(calendar.listChangesCalls.slice(-2)).toEqual(["sync_tok_1", null]);
    // Force re-push used the ALREADY-PULLED Calendar date/location (never overwrote it!)
    const afterForce = await store.getPerformance(p1.id);
    expect(afterForce.event_date).toBe("2099-06-15");
    expect(afterForce.event_time).toBe("19:00");
    expect(afterForce.duration_minutes).toBe(90);
    expect(afterForce.location).toBe("ירושלים (Calendar חדש)");
    expect(calendar.events.get(p1.google_event_id!)?.eventDate).toBe("2099-06-15");
    expect(calendar.events.get(p1.google_event_id!)?.location).toBe("ירושלים (Calendar חדש)");
  });
});

describe("Google Calendar push notifications & hourly fallback polling", () => {
  it("derives googleCalendar.webhookUrl from HTTPS PUBLIC_URL (or legacy OAUTH_PUBLIC_URL), disabling push for loopback HTTP", () => {
    const { b64 } = makeFakeServiceAccountB64();
    const base = {
      MYSQL_URL: "mysql://root:crm@127.0.0.1:3306/crm",
      GOOGLE_SERVICE_ACCOUNT_JSON_B64: b64,
      GOOGLE_CALENDAR_ID: "owner@gmail.com",
    };

    const withPublic = loadEnvConfig({ ...base, PUBLIC_URL: "https://crm.example.com/" });
    expect(withPublic.googleCalendar?.webhookUrl).toBe(
      "https://crm.example.com/webhooks/google-calendar",
    );

    // Loopback http is valid for local OAuth dev, but Google Calendar webhooks require public HTTPS.
    const withLocalHttp = loadEnvConfig({ ...base, PUBLIC_URL: "http://localhost:3000" });
    expect(withLocalHttp.publicUrl).toBe("http://localhost:3000");
    expect(withLocalHttp.googleCalendar?.webhookUrl).toBeNull();

    // Legacy OAUTH_PUBLIC_URL fallback (when full OAuth config is set) also enables calendar push.
    const withLegacyOAuth = loadEnvConfig({
      ...base,
      OAUTH_PUBLIC_URL: "https://legacy.example.com",
      OAUTH_ALLOWED_EMAILS: "owner@gmail.com",
      GOOGLE_CLIENT_ID: "cid",
      GOOGLE_CLIENT_SECRET: "csec",
      OAUTH_TOKEN_SECRET: "x".repeat(32),
    });
    expect(withLegacyOAuth.googleCalendar?.webhookUrl).toBe(
      "https://legacy.example.com/webhooks/google-calendar",
    );
  });

  it("GoogleCalendarApiClient.watchEvents and stopChannel send the expected REST calls and handle domain verification / 404", async () => {
    const { b64 } = makeFakeServiceAccountB64();
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    let nextWatchStatus = 200;
    let nextWatchBody: unknown = {
      kind: "api#channel",
      id: "chan-abc",
      resourceId: "res-xyz",
      expiration: "1900000000000",
    };
    let nextStopStatus = 204;

    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "tok-1", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ url, method, body: parsedBody });
      if (url.endsWith("/events/watch")) {
        return new Response(JSON.stringify(nextWatchBody), {
          status: nextWatchStatus,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/channels/stop")) {
        return new Response(null, { status: nextStopStatus });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const client = new GoogleCalendarApiClient(
      {
        serviceAccountRaw: b64,
        calendarId: "owner@gmail.com",
        timeZone: "Asia/Jerusalem",
        webhookUrl: "https://crm.example.com/webhooks/google-calendar",
      },
      fakeFetch,
    );

    const watchRes = await client.watchEvents({
      channelId: "chan-abc",
      address: "https://crm.example.com/webhooks/google-calendar",
      token: "secret-tok",
      expirationMs: 1_900_000_000_000,
    });
    expect(watchRes).toEqual({
      channelId: "chan-abc",
      resourceId: "res-xyz",
      expirationMs: 1_900_000_000_000,
    });
    expect(calls[0]).toEqual({
      url: "https://www.googleapis.com/calendar/v3/calendars/owner%40gmail.com/events/watch",
      method: "POST",
      body: {
        id: "chan-abc",
        type: "web_hook",
        address: "https://crm.example.com/webhooks/google-calendar",
        token: "secret-tok",
        expiration: "1900000000000",
      },
    });

    // stopChannel is idempotent on 204 and 404
    await client.stopChannel("chan-abc", "res-xyz");
    expect(calls[1]).toEqual({
      url: "https://www.googleapis.com/calendar/v3/channels/stop",
      method: "POST",
      body: { id: "chan-abc", resourceId: "res-xyz" },
    });
    nextStopStatus = 404;
    await expect(client.stopChannel("chan-abc", "res-xyz")).resolves.toBeUndefined();

    // Domain verification error surfaces actionable message
    nextWatchStatus = 401;
    nextWatchBody = {
      error: {
        code: 401,
        message: "Unauthorized WebHook callback channel: https://crm.example.com/webhooks/google-calendar",
      },
    };
    await expect(
      client.watchEvents({
        channelId: "chan-fail",
        address: "https://crm.example.com/webhooks/google-calendar",
        token: "secret-tok",
        expirationMs: 1_900_000_000_000,
      }),
    ).rejects.toThrow(/Google Search Console/);
  });

  it("reuses persisted watch channel across restarts, renews before expiry (stopping old channel), and falls back to polling on failure", async () => {
    const store = new MiniCalendarStore();
    const webhookUrl = "https://crm.example.com/webhooks/google-calendar";
    const calendar = new FakeGoogleCalendarClient("owner@gmail.com", webhookUrl);
    let now = 1_800_000_000_000;

    const makeSvc = () =>
      new CrmService({
        store,
        smtp: SIMULATED_SMTP,
        scheduler: { runNow: vi.fn(async () => {}) } as unknown as FollowupScheduler,
        googleCalendar: calendar,
        nowMs: () => now,
        calendarSafetyPullIntervalMs: 60 * 60_000,
        calendarWebhookDebounceMs: 0,
      });

    // First boot registers a new watch channel
    const svc1 = makeSvc();
    expect(await svc1.ensureGoogleCalendarWatchChannel()).toBe(true);
    expect(calendar.watchCalls).toHaveLength(1);
    const saved1 = await store.getGoogleCalendarWatchChannel("owner@gmail.com");
    expect(saved1).not.toBeNull();
    expect(saved1?.webhookUrl).toBe(webhookUrl);
    expect(saved1?.resourceId).toBe("res_1");

    // Simulated container restart/upgrade: new CrmService reuses persisted channel with 0 watch calls
    now += 2 * 24 * 60 * 60_000; // +2 days (still > 24h left)
    const svc2 = makeSvc();
    expect(await svc2.ensureGoogleCalendarWatchChannel()).toBe(true);
    expect(calendar.watchCalls).toHaveLength(1);
    expect(calendar.stopCalls).toHaveLength(0);

    // Advance into the <24h renewal window: creates new channel first, then stops old channel
    now += 4.5 * 24 * 60 * 60_000; // +6.5 days total (~12h left)
    expect(await svc2.ensureGoogleCalendarWatchChannel()).toBe(true);
    expect(calendar.watchCalls).toHaveLength(2);
    expect(calendar.stopCalls).toEqual([{ channelId: saved1!.channelId, resourceId: "res_1" }]);
    const saved2 = await store.getGoogleCalendarWatchChannel("owner@gmail.com");
    expect(saved2?.resourceId).toBe("res_2");
    expect(saved2?.channelId).not.toBe(saved1!.channelId);

    // Webhook URL change forces replacement and stops old channel
    calendar.webhookUrl = "https://crm2.example.com/webhooks/google-calendar";
    expect(await svc2.ensureGoogleCalendarWatchChannel()).toBe(true);
    expect(calendar.watchCalls).toHaveLength(3);
    expect(calendar.stopCalls).toHaveLength(2);
    expect(calendar.stopCalls[1]).toEqual({ channelId: saved2!.channelId, resourceId: "res_2" });

    // Failure to register when no valid channel exists falls back to active polling
    await store.saveGoogleCalendarWatchChannel("owner@gmail.com", null);
    calendar.failNextWatchWith = new Error("domain not verified");
    const svc3 = makeSvc();
    expect(await svc3.ensureGoogleCalendarWatchChannel()).toBe(false);
    await svc3.syncDueEventsToGoogleCalendar(true);
    await svc3.syncDueEventsToGoogleCalendar(true);
    // Without an active watch channel, background sweeps keep polling on every tick
    expect(calendar.listChangesCalls).toHaveLength(2);
  });

  it("reduces background polling to once per hour when push watch is active while still pushing dirty CRM events immediately", async () => {
    const store = new MiniCalendarStore();
    const webhookUrl = "https://crm.example.com/webhooks/google-calendar";
    const calendar = new FakeGoogleCalendarClient("owner@gmail.com", webhookUrl);
    let now = 1_800_000_000_000;

    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: vi.fn(async () => {}) } as unknown as FollowupScheduler,
      googleCalendar: calendar,
      nowMs: () => now,
      calendarSafetyPullIntervalMs: 60 * 60_000,
      calendarWebhookDebounceMs: 0,
    });

    // Boot sweep #1: registers watch + performs initial pull
    await service.syncDueEventsToGoogleCalendar(true);
    expect(calendar.watchCalls).toHaveLength(1);
    expect(calendar.listChangesCalls).toHaveLength(1);

    // Sweeps within the hour: 0 listChanges calls
    now += 60_000;
    await service.syncDueEventsToGoogleCalendar(true);
    now += 30 * 60_000;
    await service.syncDueEventsToGoogleCalendar(true);
    expect(calendar.listChangesCalls).toHaveLength(1);

    // Dirty CRM event created while push is active is still pushed on the next 60s sweep without polling
    const customer = await store.createCustomer({ full_name: "דנה" });
    const { performance: rawPerf } = await store.createPerformance({
      customer_id: customer.id,
      product_key: "solo",
      event_kind: "performance",
      event_date: "2099-08-10",
      event_time: "18:00",
      duration_minutes: 60,
    });
    expect(rawPerf.google_event_id).toBeNull();
    now += 60_000;
    await service.syncDueEventsToGoogleCalendar(true);
    expect(calendar.listChangesCalls).toHaveLength(1);
    expect(calendar.upsertCalls).toHaveLength(1);
    expect((await store.getPerformance(rawPerf.id)).google_event_id).toBe("gcal_evt_1");

    // Once 1 hour has elapsed since the last pull, safety-net poll runs
    now += 30 * 60_000; // total > 60m since last pull
    await service.syncDueEventsToGoogleCalendar(true);
    expect(calendar.listChangesCalls).toHaveLength(2);
    service.close();
  });

  it("validates webhook headers, accepts early sync handshake during watch registration, and triggers incremental pull on exists", async () => {
    const store = new MiniCalendarStore();
    const webhookUrl = "https://crm.example.com/webhooks/google-calendar";
    const calendar = new FakeGoogleCalendarClient("owner@gmail.com", webhookUrl);
    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: vi.fn(async () => {}) } as unknown as FollowupScheduler,
      googleCalendar: calendar,
      calendarWebhookDebounceMs: 0,
    });
    const app = createApp({
      store: store as unknown as CrmStore,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: vi.fn(async () => {}) } as unknown as FollowupScheduler,
      service,
    });

    // Simulate Google delivering the initial `sync` webhook BEFORE `watchEvents` returns
    let earlySyncStatus = 0;
    calendar.onWatchEvents = async (input) => {
      const res = await app.request("https://crm.example.com/webhooks/google-calendar", {
        method: "POST",
        headers: {
          "X-Goog-Channel-ID": input.channelId,
          "X-Goog-Channel-Token": input.token,
          "X-Goog-Resource-ID": "res_1",
          "X-Goog-Resource-State": "sync",
          "X-Goog-Message-Number": "1",
        },
      });
      earlySyncStatus = res.status;
    };

    expect(await service.ensureGoogleCalendarWatchChannel()).toBe(true);
    expect(earlySyncStatus).toBe(204);
    expect(calendar.listChangesCalls).toHaveLength(0);
    calendar.onWatchEvents = null;

    const channel = (await store.getGoogleCalendarWatchChannel("owner@gmail.com"))!;

    // Reject missing/invalid token or mismatched channel/resource ID
    const badToken = await app.request("https://crm.example.com/webhooks/google-calendar", {
      method: "POST",
      headers: {
        "X-Goog-Channel-ID": channel.channelId,
        "X-Goog-Channel-Token": "wrong-token",
        "X-Goog-Resource-ID": channel.resourceId,
        "X-Goog-Resource-State": "exists",
      },
    });
    expect(badToken.status).toBe(401);

    const badResource = await app.request("https://crm.example.com/webhooks/google-calendar", {
      method: "POST",
      headers: {
        "X-Goog-Channel-ID": channel.channelId,
        "X-Goog-Channel-Token": channel.token,
        "X-Goog-Resource-ID": "wrong-resource",
        "X-Goog-Resource-State": "exists",
      },
    });
    expect(badResource.status).toBe(401);
    expect(calendar.listChangesCalls).toHaveLength(0);

    // Create a synced performance, enqueue a remote reschedule, and send a valid `exists` webhook
    const customer = await store.createCustomer({ full_name: "אורי" });
    const { performance: created } = await service.createPerformance({
      customer_id: customer.id,
      product_key: "solo",
      event_kind: "performance",
      event_date: "2099-09-01",
      event_time: "17:00",
      duration_minutes: 60,
      location: "תל אביב",
    });
    calendar.pendingRemoteChanges.push({
      id: created.google_event_id!,
      status: "confirmed",
      updated: "2099-08-01T12:00:00Z",
      location: "חיפה",
      start: { dateTime: "2099-09-02T19:30:00+03:00" },
      end: { dateTime: "2099-09-02T20:30:00+03:00" },
      crmPerformanceId: created.id,
    });

    const okRes = await app.request("https://crm.example.com/webhooks/google-calendar", {
      method: "POST",
      headers: {
        "X-Goog-Channel-ID": channel.channelId,
        "X-Goog-Channel-Token": channel.token,
        "X-Goog-Resource-ID": channel.resourceId,
        "X-Goog-Resource-State": "exists",
        "X-Goog-Message-Number": "2",
      },
    });
    expect(okRes.status).toBe(204);
    expect(okRes.headers.get("cache-control")).toBe("no-store");

    // Wait briefly for the async webhook-triggered pull to complete
    await vi.waitFor(async () => {
      const updated = await store.getPerformance(created.id);
      expect(updated.event_date).toBe("2099-09-02");
      expect(updated.event_time).toBe("19:30");
      expect(updated.location).toBe("חיפה");
    });

    // Returns 404 when webhook is not configured
    calendar.webhookUrl = null;
    const disabledRes = await app.request("https://crm.example.com/webhooks/google-calendar", {
      method: "POST",
      headers: {
        "X-Goog-Channel-ID": channel.channelId,
        "X-Goog-Channel-Token": channel.token,
        "X-Goog-Resource-ID": channel.resourceId,
        "X-Goog-Resource-State": "exists",
      },
    });
    expect(disabledRes.status).toBe(404);
    service.close();
  });

  it("coalesces bursts of rapid exists webhooks into a single debounced listChanges pull", async () => {
    const store = new MiniCalendarStore();
    const webhookUrl = "https://crm.example.com/webhooks/google-calendar";
    const calendar = new FakeGoogleCalendarClient("owner@gmail.com", webhookUrl);
    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: vi.fn(async () => {}) } as unknown as FollowupScheduler,
      googleCalendar: calendar,
      calendarWebhookDebounceMs: 40,
    });
    expect(await service.ensureGoogleCalendarWatchChannel()).toBe(true);
    const channel = (await store.getGoogleCalendarWatchChannel("owner@gmail.com"))!;

    // Fire 5 rapid notifications (simulating a batch push from CRM or rapid edits)
    for (let i = 0; i < 5; i += 1) {
      const outcome = await service.handleGoogleCalendarWebhook({
        channelId: channel.channelId,
        channelToken: channel.token,
        resourceId: channel.resourceId,
        resourceState: "exists",
        messageNumber: String(i + 2),
      });
      expect(outcome).toEqual({ status: 204, action: "scheduled" });
    }
    expect(calendar.listChangesCalls).toHaveLength(0);

    await vi.waitFor(() => {
      expect(calendar.listChangesCalls).toHaveLength(1);
    });
    service.close();
  });
});


