import crypto from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.js";
import { loadEnvConfig, type SmtpConfig } from "../src/server/config.js";
import {
  evaluateCalendarLessonExtraction,
  GeminiCalendarLessonExtractor,
  parseWeeklyRecurrenceRule,
  type CalendarLessonExtractionOutcome,
  type CalendarLessonExtractor,
} from "../src/server/calendarLessonAgent.js";
import {
  ApiError,
  type CalendarLessonImportUpsertData,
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
import {
  findDynamicRowIndex,
  type IncomeSheetClient,
  type SheetMarkPaidInput,
  type SheetPaidRowInput,
  type SheetPaidRowUpdateInput,
  type SheetRowLocator,
  type SheetUnpaidRowInput,
} from "../src/server/incomeSheet.js";
import type { FollowupScheduler } from "../src/server/scheduler.js";
import {
  CrmService,
  type ActionRequiredNotificationEvent,
  type CrmStorePort,
} from "../src/server/service.js";
import { formatSheetDate, isoWeekday, nowIso, shiftIsoDate, todayIso } from "../src/server/time.js";
import type {
  CalendarLessonImportRecord,
  CalendarLessonImportStatus,
  Customer,
  NotificationItem,
  PaymentSource,
  PaymentStatus,
  Performance,
  ProductConfig,
  RecurringLessonSeries,
  RuntimeConfig,
  StatusConfig,
  SumitReceiptRecord,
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
      ...(data.lesson_default_duration !== undefined
        ? { lesson_default_duration: data.lesson_default_duration }
        : {}),
      ...(data.lesson_default_price_ils !== undefined
        ? { lesson_default_price_ils: data.lesson_default_price_ils }
        : {}),
      ...(data.lesson_default_location !== undefined
        ? { lesson_default_location: data.lesson_default_location }
        : {}),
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
  async autoCompletePastPerformances(): Promise<number> {
    return 0;
  }
  async createPerformance(data: PerformanceCreateData): Promise<{ performance: Performance; customer: Customer; settledReceipt: null }> {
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
    return { performance: this.hydrate(p), customer: c, settledReceipt: null };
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
    if (data.payment_status !== undefined) p.payment_status = data.payment_status;
    if (data.payment_source !== undefined) p.payment_source = data.payment_source;
    if (data.paid_at !== undefined) p.paid_at = data.paid_at;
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
    if (
      removed &&
      removed.status !== "canceled" &&
      removed.payment_status === "paid" &&
      removed.payment_source === "bundle"
    ) {
      const c = this.customers.get(removed.customer_id);
      if (c) c.prepaid_lesson_credits = (c.prepaid_lesson_credits ?? 0) + 1;
    }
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
  ): Promise<{ series: RecurringLessonSeries; performances: Performance[]; customer: Customer; settledReceipt: null }> {
    const c = await this.getCustomer(data.customer_id);
    const s: RecurringLessonSeries = {
      id: this.nextSeriesId++,
      customer_id: c.id,
      customer_name: c.full_name,
      product_key: data.product_key ?? "vocal_lesson",
      weekday: data.weekday ?? isoWeekday(data.start_date),
      interval_weeks: data.interval_weeks ?? 1,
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
    const stepDays = (s.interval_weeks ?? 1) * 7;
    for (let i = 0; i < 3; i += 1) {
      const dt = shiftIsoDate(s.start_date, i * stepDays);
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
    return { series: s, performances: created, customer: c, settledReceipt: null };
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
    if (removedPerformances.length > 0) {
      const removedIds = new Set(removedPerformances.map((p) => p.id));
      this.performances = this.performances.filter((p) => !removedIds.has(p.id));
    }
    return { series: s, updatedPerformances, previousSnapshots, removedPerformances };
  }
  async cancelRecurringSeriesFromDate(seriesId: number, fromDate: string) {
    const s = await this.getRecurringSeries(seriesId);
    const canceledPerformances: Performance[] = [];
    for (const p of this.performances) {
      if (p.series_id === seriesId && p.event_date >= fromDate && p.status === "scheduled") {
        canceledPerformances.push(this.hydrate(p));
      }
    }
    if (canceledPerformances.length > 0) {
      const deletedIds = new Set(canceledPerformances.map((p) => p.id));
      this.performances = this.performances.filter((p) => !deletedIds.has(p.id));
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
  async markInstallmentPayment(
    performanceId: number,
    _installmentId: number,
    data: { payment_status: PaymentStatus; payment_source: PaymentSource; paid_at: string | null },
  ): Promise<Performance> {
    return this.markPerformancePayment(performanceId, data);
  }
  async clearInstallmentsForSumitDoc(
    performanceId: number,
    _docId: number,
  ): Promise<{ clearedCount: number; performance: Performance }> {
    return { clearedCount: 0, performance: await this.getPerformance(performanceId) };
  }
  async markPerformancePaymentRequest(
    performanceId: number,
    data: {
      payment_request_doc_id: number | null;
      payment_request_doc_number: number | null;
      payment_request_issued_at: string | null;
    },
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("אירוע לא נמצא", 404);
    p.payment_request_doc_id = data.payment_request_doc_id;
    p.payment_request_doc_number = data.payment_request_doc_number;
    p.payment_request_issued_at = data.payment_request_issued_at;
    p.updated_at = nowIso(this.tz);
    return this.hydrate(p);
  }
  async recordPerformanceReceiptPayment() {}
  async deletePerformanceReceiptPayment() {}
  async deleteAllPerformanceReceiptPayments() {}
  async listPerformanceReceiptPayments() {
    return [];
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
  async snoozePerformanceReminder(id: number, _untilIso: string | null): Promise<Performance> {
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
  async updateInstallmentSheetSync(
    installmentId: number,
    sync: {
      sheet_synced_at: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer: string | null;
      sheet_row_date: string | null;
      sheet_row_title: string | null;
    },
  ): Promise<void> {
    for (const p of this.performances) {
      const inst = p.payment_installments?.find((i) => i.id === installmentId);
      if (inst) {
        inst.sheet_synced_at = sync.sheet_synced_at;
        inst.sheet_row_tab = sync.sheet_row_tab ?? null;
        inst.sheet_row_customer = sync.sheet_row_customer;
        inst.sheet_row_date = sync.sheet_row_date;
        inst.sheet_row_title = sync.sheet_row_title;
      }
    }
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
  calendarLessonImports: CalendarLessonImportRecord[] = [];
  private nextCalendarImportId = 1;

  async getCalendarLessonImport(id: number): Promise<CalendarLessonImportRecord | null> {
    const found = this.calendarLessonImports.find((r) => r.id === id);
    return found ? { ...found, missing_fields: [...found.missing_fields] } : null;
  }
  async getCalendarLessonImportByGoogleEventId(
    calendarId: string,
    googleEventId: string,
  ): Promise<CalendarLessonImportRecord | null> {
    const found = this.calendarLessonImports.find(
      (r) => r.calendar_id === calendarId.trim() && r.google_event_id === googleEventId.trim(),
    );
    return found ? { ...found, missing_fields: [...found.missing_fields] } : null;
  }
  async listCalendarLessonImports(
    status?: CalendarLessonImportStatus,
  ): Promise<CalendarLessonImportRecord[]> {
    return this.calendarLessonImports
      .filter((r) => (status ? r.status === status : true))
      .sort((a, b) => b.id - a.id)
      .map((r) => ({ ...r, missing_fields: [...r.missing_fields] }));
  }
  async listPendingCalendarLessonImports(): Promise<CalendarLessonImportRecord[]> {
    return this.listCalendarLessonImports("pending_review");
  }
  async upsertCalendarLessonImport(
    data: CalendarLessonImportUpsertData,
  ): Promise<CalendarLessonImportRecord> {
    const now = nowIso(this.tz);
    const existing = this.calendarLessonImports.find(
      (r) =>
        r.calendar_id === data.calendar_id.trim() &&
        r.google_event_id === data.google_event_id.trim(),
    );
    if (existing) {
      Object.assign(existing, {
        ...data,
        missing_fields: [...data.missing_fields],
        notification_id: data.notification_id ?? existing.notification_id,
        updated_at: now,
      });
      return { ...existing, missing_fields: [...existing.missing_fields] };
    }
    const created: CalendarLessonImportRecord = {
      id: this.nextCalendarImportId++,
      ...data,
      missing_fields: [...data.missing_fields],
      created_at: now,
      updated_at: now,
    };
    this.calendarLessonImports.push(created);
    return { ...created, missing_fields: [...created.missing_fields] };
  }
  async updateCalendarLessonImportResolution(
    id: number,
    data: {
      status: CalendarLessonImportStatus;
      extracted?: CalendarLessonImportRecord["extracted"];
      missing_fields?: CalendarLessonImportRecord["missing_fields"];
      error_message?: string;
      created_performance_id?: number | null;
      matched_customer_id?: number | null;
      notification_id?: number | null;
      resolved_at?: string | null;
    },
  ): Promise<CalendarLessonImportRecord> {
    const found = this.calendarLessonImports.find((r) => r.id === id);
    if (!found) throw new ApiError("אירוע היומן הממתין לא נמצא", 404);
    const now = nowIso(this.tz);
    found.status = data.status;
    found.updated_at = now;
    found.resolved_at =
      data.resolved_at !== undefined
        ? data.resolved_at
        : data.status === "pending_review"
          ? null
          : now;
    if (data.extracted !== undefined) found.extracted = data.extracted;
    if (data.missing_fields !== undefined) found.missing_fields = [...data.missing_fields];
    if (data.error_message !== undefined) found.error_message = data.error_message;
    if (data.created_performance_id !== undefined) {
      found.created_performance_id = data.created_performance_id;
    }
    if (data.matched_customer_id !== undefined) found.matched_customer_id = data.matched_customer_id;
    if (data.notification_id !== undefined) found.notification_id = data.notification_id;
    return { ...found, missing_fields: [...found.missing_fields] };
  }
  sumitReceipts: SumitReceiptRecord[] = [];
  async getSumitReceipt(docId: number) {
    const found = this.sumitReceipts.find((r) => r.doc_id === docId);
    return found ? { ...found, matched_performance_ids: [...found.matched_performance_ids] } : null;
  }
  async getSumitReceiptForUpdate(docId: number) {
    return this.getSumitReceipt(docId);
  }
  async listSumitReceipts() {
    return this.sumitReceipts.map((r) => ({ ...r, matched_performance_ids: [...r.matched_performance_ids] }));
  }
  async listPendingSumitReceipts() {
    return this.sumitReceipts
      .filter((r) => r.status === "pending_review")
      .map((r) => ({ ...r, matched_performance_ids: [...r.matched_performance_ids] }));
  }
  async getMaxSumitDocId() {
    return 0;
  }
  async listPerformancesBySumitDocId() {
    return [];
  }
  async listPerformancesByPaymentRequestDocId() {
    return [];
  }
  async insertSumitReceipt(): Promise<never> {
    throw new Error("not implemented");
  }
  async insertManualReceipt(): Promise<never> {
    throw new Error("not implemented");
  }
  async deleteManualReceipt() {
    return false;
  }
  async updateSumitReceiptResolution(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateSumitReceiptSheetSync(
    docId: number,
    data: {
      sheet_synced_at?: string | null;
      resolution_note?: string;
      sheet_row_tab?: string | null;
      sheet_row_customer?: string | null;
      sheet_row_date?: string | null;
      sheet_row_title?: string | null;
    },
  ) {
    const found = this.sumitReceipts.find((r) => r.doc_id === docId);
    if (!found) return null;
    if (data.sheet_synced_at !== undefined) found.sheet_synced_at = data.sheet_synced_at;
    if (data.resolution_note !== undefined) found.resolution_note = data.resolution_note;
    if (data.sheet_row_tab !== undefined) found.sheet_row_tab = data.sheet_row_tab;
    if (data.sheet_row_customer !== undefined) found.sheet_row_customer = data.sheet_row_customer;
    if (data.sheet_row_date !== undefined) found.sheet_row_date = data.sheet_row_date;
    if (data.sheet_row_title !== undefined) found.sheet_row_title = data.sheet_row_title;
    return { ...found, matched_performance_ids: [...found.matched_performance_ids] };
  }
  async resetSumitReceiptToPending(): Promise<never> {
    throw new Error("not implemented");
  }
  async logMessage() {}
  async getMessageLog() {
    return [];
  }
  async notify(customerId: number | null, kind: NotificationItem["kind"], text: string) {
    await this.notifyWithId(customerId, kind, text);
  }
  async notifyWithId(
    customerId: number | null,
    kind: NotificationItem["kind"],
    text: string,
  ): Promise<number> {
    const id = this.nextNotifId++;
    this.notifications.push({
      id,
      customer_id: customerId,
      kind,
      text,
      created_at: nowIso(this.tz),
      read: false,
    });
    return id;
  }
  async notifyOnceIfUnread(customerId: number | null, kind: NotificationItem["kind"], text: string) {
    if (!this.notifications.some((n) => !n.read && n.text === text)) {
      await this.notify(customerId, kind, text);
    }
  }
  async markNotificationRead(id?: number) {
    for (const n of this.notifications) {
      if (id === undefined || n.id === id) n.read = true;
    }
  }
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

    // Cancel series from 2nd occurrence -> deletes 2nd & 3rd from CRM & Google Calendar, keeps 1st
    const secondDate = seriesRes.performances[1]!.event_date;
    const cancelRes = await service.cancelRecurringSeriesFromDate(seriesRes.series.id, secondDate);
    expect(cancelRes.canceledCount).toBe(2);
    expect(store.performances.some((p) => p.id === seriesRes.performances[0]!.id)).toBe(true);
    expect(store.performances.some((p) => p.id === seriesRes.performances[1]!.id)).toBe(false);
    expect(store.performances.some((p) => p.id === seriesRes.performances[2]!.id)).toBe(false);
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
      pulled_created: 0,
      pulled_pending_review: 0,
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
      updatePaidRow: vi.fn(async () => true),
      setPaymentRequestIssued: vi.fn(async () => true),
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

    // Routine user-initiated Google Calendar edit syncs silently (no notification noise)
    expect(store.notifications).toHaveLength(0);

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

  it("updates Income Sheet event dates for paid events, formatted sheet dates, rolling-window lessons, and in-app moves", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("crm-cal@group.calendar.google.com");

    // Stateful in-memory sheet using real findDynamicRowIndex (including Google Sheets date formatting variants)
    const tabs = new Map<string, string[][]>();
    const ensureTab = (tab: string): string[][] => {
      let rows = tabs.get(tab);
      if (!rows) {
        rows = [["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "דרישה", "קבלה", "שם המופע", "תאריך המופע"]];
        tabs.set(tab, rows);
      }
      return rows;
    };
    const sheet: IncomeSheetClient = {
      enabled: true,
      async appendUnpaidRow(row: SheetUnpaidRowInput) {
        ensureTab(row.tab).push([
          "טרם",
          row.customer,
          row.preservedColC ?? "",
          row.grossAmount === null ? "" : String(row.grossAmount),
          row.netAmount === null ? "" : String(row.netAmount),
          row.preservedColF ?? "",
          row.preservedColG ?? "",
          row.title,
          row.eventDate,
        ]);
      },
      async appendPaidRow(row: SheetPaidRowInput) {
        ensureTab(row.tab).push([
          row.receivedText,
          row.customer,
          row.preservedColC ?? "",
          row.grossAmount === null ? "" : String(row.grossAmount),
          row.netAmount === null ? "" : String(row.netAmount),
          row.preservedColF ?? "",
          row.receiptIssued,
          row.title,
          row.eventDate,
        ]);
      },
      async updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput) {
        const srcRows = tabs.get(locator.tab);
        if (!srcRows) return false;
        const idx = findDynamicRowIndex(srcRows, locator, new Set(), { unpaidOnly: true });
        if (idx < 1) return false;
        const existing = srcRows[idx]!;
        if (locator.tab === next.tab) {
          srcRows[idx] = [
            existing[0] || "טרם",
            next.customer,
            existing[2] ?? "",
            next.grossAmount === null ? "" : String(next.grossAmount),
            next.netAmount === null ? "" : String(next.netAmount),
            existing[5] ?? "",
            existing[6] ?? "",
            next.title,
            next.eventDate,
          ];
          return true;
        }
        await this.appendUnpaidRow(next);
        srcRows.splice(idx, 1);
        return true;
      },
      async updatePaidRow(locator: SheetRowLocator, next: SheetPaidRowUpdateInput) {
        const rows = tabs.get(locator.tab);
        if (!rows) return false;
        const idx = findDynamicRowIndex(rows, locator, new Set(), { paidOnly: true });
        if (idx < 1) return false;
        const target = rows[idx]!;
        target[8] = next.eventDate;
        if (next.title !== undefined) target[7] = next.title;
        if (next.customer !== undefined) target[1] = next.customer;
        return true;
      },
      async setPaymentRequestIssued() {
        return true;
      },
      async markRowPaid(locator: SheetRowLocator, paid: SheetMarkPaidInput) {
        const rows = ensureTab(locator.tab);
        const idx = findDynamicRowIndex(rows, locator, new Set(), { unpaidOnly: true });
        if (idx < 1) return false;
        const existing = rows[idx]!;
        const nextRow = [
          paid.receivedText,
          paid.customer ?? existing[1] ?? locator.customer,
          existing[2] ?? "",
          paid.grossAmount !== undefined && paid.grossAmount !== null ? String(paid.grossAmount) : (existing[3] ?? ""),
          paid.netAmount !== undefined && paid.netAmount !== null ? String(paid.netAmount) : (existing[4] ?? ""),
          existing[5] ?? "",
          paid.receiptIssued || (existing[6] ?? ""),
          existing[7] ?? paid.title ?? locator.title ?? "",
          paid.eventDate || existing[8] || locator.date,
        ];
        if (locator.tab === paid.targetTab) {
          rows[idx] = nextRow;
        } else {
          ensureTab(paid.targetTab).push(nextRow);
          rows.splice(idx, 1);
        }
        return true;
      },
      async revertRowToUnpaid() {
        return true;
      },
      async deleteMatchingRows() {
        return 0;
      },
      async deletePaidRow() {
        return true;
      },
    };

    const scheduler = { runNow: async () => {} } as unknown as FollowupScheduler;
    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler,
      googleCalendar: calendar,
      incomeSheet: sheet,
    });

    const student = await service.createCustomer({ full_name: "אורי כהן", phone: "052-5556677" });

    // 1. Paid individual event (settled in 2098 for a Dec 2098 show) moved via Google Calendar into Jan 2099:
    //    stays in payment year tab "2098", preserves Col A/D/E/G, updates Col I & linked 1:1 receipt locator!
    const paidPerf = (
      await service.createPerformance({
        customer_id: student.id,
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2098-12-28",
        event_time: "20:00",
        location: "תל אביב",
        price_ils: 1800,
        payment_status: "paid",
        payment_source: "sumit",
        paid_at: "2098-12-20",
      })
    ).performance;
    const rawPaid = store.performances.find((p) => p.id === paidPerf.id)!;
    rawPaid.sumit_doc_id = 7701;
    store.sumitReceipts.push({
      doc_id: 7701,
      doc_number: 101,
      doc_date: "2098-12-20",
      customer_name: "אורי כהן",
      customer_phone: null,
      customer_email: null,
      description: "שירה בציבור",
      total_agorot: 180000,
      doc_type: 405,
      is_credit: false,
      source: "sumit",
      payment_method: null,
      items: [],
      status: "approved",
      matched_customer_id: student.id,
      matched_performance_ids: [paidPerf.id],
      ai_suggestion: null,
      resolution_note: "",
      resolution_action: "match_events",
      bundle_lesson_count: null,
      sheet_synced_at: rawPaid.sheet_synced_at ?? null,
      sheet_row_tab: "2098",
      sheet_row_customer: "אורי כהן",
      sheet_row_date: "28.12.98",
      sheet_row_title: rawPaid.sheet_row_title ?? "",
      created_at: "2098-12-20T10:00:00",
      resolved_at: "2098-12-20T10:00:00",
    });
    // Simulate Google Sheets reformatting the date cell to DD.MM.YYYY!
    tabs.get("2098")![1]![8] = "28.12.2098";

    // 2. Unpaid performance whose Sheet Col I was reformatted by Google Sheets to DD/MM/YYYY!
    const unpaidPerf = (
      await service.createPerformance({
        customer_id: student.id,
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2099-04-06",
        event_time: "17:00",
        price_ils: 200,
      })
    ).performance;
    tabs.get("2099")![1]![8] = "06/04/2099";

    // 3. Repeating lesson far in the future (>7 days -> not yet in Sheet), moved via Google Calendar into tomorrow!
    const today = todayIso("Asia/Jerusalem");
    const farStart = shiftIsoDate(today, 20);
    const tomorrow = shiftIsoDate(today, 1);
    const tomorrowTab = tomorrow.slice(0, 4);
    const seriesRes = await service.createRecurringSeries({
      customer_id: student.id,
      start_date: farStart,
      event_time: "15:00",
      duration_minutes: 45,
      price_ils: 180,
    });
    const farLesson = seriesRes.performances[0]!;
    expect(farLesson.sheet_synced_at ?? null).toBeNull();

    // 4. Consolidated multi-lesson paid event (must NOT mutate its consolidated receipt row!)
    const consolidatedLesson = (
      await service.createPerformance({
        customer_id: student.id,
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2099-05-01",
        event_time: "14:00",
        price_ils: 200,
        payment_status: "paid",
        payment_source: "sumit",
        paid_at: "2099-05-01",
      })
    ).performance;
    const rawConsolidated = store.performances.find((p) => p.id === consolidatedLesson.id)!;
    rawConsolidated.sheet_consolidated_by_doc_id = 8801;

    // Move all 4 in Google Calendar!
    calendar.pendingRemoteChanges.push(
      {
        id: paidPerf.google_event_id!,
        status: "confirmed",
        updated: "2098-12-25T10:00:00Z",
        location: "חיפה",
        start: { dateTime: "2099-01-05T20:00:00+02:00" },
        end: { dateTime: "2099-01-05T21:00:00+02:00" },
        crmPerformanceId: paidPerf.id,
      },
      {
        id: unpaidPerf.google_event_id!,
        status: "confirmed",
        updated: "2099-04-01T10:00:00Z",
        location: "",
        start: { dateTime: "2099-04-09T17:00:00+03:00" },
        end: { dateTime: "2099-04-09T17:45:00+03:00" },
        crmPerformanceId: unpaidPerf.id,
      },
      {
        id: farLesson.google_event_id!,
        status: "confirmed",
        updated: "2099-04-01T10:00:00Z",
        location: "",
        start: { dateTime: `${tomorrow}T15:00:00+02:00` },
        end: { dateTime: `${tomorrow}T15:45:00+02:00` },
        crmPerformanceId: farLesson.id,
      },
      {
        id: consolidatedLesson.google_event_id!,
        status: "confirmed",
        updated: "2099-04-01T10:00:00Z",
        location: "",
        start: { dateTime: "2099-05-03T14:00:00+03:00" },
        end: { dateTime: "2099-05-03T14:45:00+03:00" },
        crmPerformanceId: consolidatedLesson.id,
      },
    );

    const pullRes = await service.syncGoogleCalendarNow();
    expect(pullRes.pulled_updated).toBe(4);

    // 1. Paid row stayed in "2098", kept payment date & amount & receipt, updated Col H & Col I!
    const paidRow = tabs.get("2098")![1]!;
    expect(paidRow[0]).toBe("20.12.98");
    expect(paidRow[3]).toBe("1800");
    expect(paidRow[6]).toBe("כן");
    expect(paidRow[7]).toContain("חיפה");
    expect(paidRow[8]).toBe("5.1.99");
    const updatedPaid = await store.getPerformance(paidPerf.id);
    expect(updatedPaid.sheet_row_tab).toBe("2098");
    expect(updatedPaid.sheet_row_date).toBe("5.1.99");
    expect((await store.getSumitReceipt(7701))?.sheet_row_date).toBe("5.1.99");

    // 2. Unpaid row (previously formatted as "06/04/2099") matched & updated to "9.4.99"!
    const unpaidRow = tabs.get("2099")![1]!;
    expect(unpaidRow[0]).toBe("טרם");
    expect(unpaidRow[8]).toBe("9.4.99");
    expect((await store.getPerformance(unpaidPerf.id)).sheet_row_date).toBe("9.4.99");

    // 3. Far recurring lesson moved into tomorrow immediately synced to Sheet with tomorrow's date!
    const tomorrowRows = tabs.get(tomorrowTab) ?? [];
    expect(tomorrowRows.some((r) => r[0] === "טרם" && r[8] === formatSheetDate(tomorrow))).toBe(true);
    expect((await store.getPerformance(farLesson.id)).sheet_row_date).toBe(formatSheetDate(tomorrow));

    // 4. Consolidated row was NOT touched!
    expect(tabs.get("2099")![2]![8]).toBe("1.5.99");

    // 5. Moving the paid event again IN-APP also updates Col I in Google Sheets!
    await service.updatePerformance(paidPerf.id, { event_date: "2099-01-12" });
    expect(tabs.get("2098")![1]![8]).toBe("12.1.99");
    expect((await store.getPerformance(paidPerf.id)).sheet_row_date).toBe("12.1.99");
    expect((await store.getSumitReceipt(7701))?.sheet_row_date).toBe("12.1.99");

    // 6. Simultaneously moving date + marking paid in-app writes the NEW event date into Col I!
    await service.updatePerformance(unpaidPerf.id, {
      event_date: "2099-04-15",
      payment_status: "paid",
      payment_source: "manual_cash",
      paid_at: "2099-04-15",
    });
    expect(tabs.get("2099")![1]![0]).toBe("שולם במזומן 15.4.99");
    expect(tabs.get("2099")![1]![8]).toBe("15.4.99");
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
      updatePaidRow: vi.fn(async () => true),
      setPaymentRequestIssued: vi.fn(async () => true),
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

    // Bundle-paid lesson soft-canceled (kept in history) + 1 credit refunded back to student
    const freshBundleLesson = await store.getPerformance(bundleLesson.id);
    expect(freshBundleLesson.status).toBe("canceled");
    expect(freshBundleLesson.google_event_id).toBeNull();
    expect(freshBundleLesson.payment_status).toBe("unpaid");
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

    // Guardrail warnings posted ONLY for blocked deletions (not for clean unpaid/bundle cancellations)
    expect(store.notifications.filter((n) => n.kind === "calendar_warning")).toHaveLength(2);
    expect(store.notifications.filter((n) => n.kind === "calendar_sync")).toHaveLength(0);
    expect(store.notifications).toHaveLength(2);
  });

  it("reschedules an individually paid lesson from Google Calendar silently without in-app or push notifications", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("owner@gmail.com");
    const pushEvents: ActionRequiredNotificationEvent[] = [];
    const scheduler = { runNow: async () => {} } as unknown as FollowupScheduler;
    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler,
      googleCalendar: calendar,
      notificationSink: (ev) => {
        pushEvents.push(ev);
      },
    });

    const student = await service.createCustomer({ full_name: "מיכאל בן ארוש" });
    const paidLesson = (
      await service.createPerformance({
        customer_id: student.id,
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2099-12-31",
        event_time: "20:45",
        duration_minutes: 45,
        payment_status: "paid",
        payment_source: "sumit",
      })
    ).performance;

    // Simulate the user adjusting the lesson time twice in Google Calendar
    calendar.pendingRemoteChanges.push({
      id: paidLesson.google_event_id!,
      status: "confirmed",
      updated: "2099-12-30T10:00:00Z",
      location: "",
      start: { dateTime: "2099-12-31T19:30:00+02:00" },
      end: { dateTime: "2099-12-31T20:15:00+02:00" },
      crmPerformanceId: paidLesson.id,
    });
    const first = await service.syncGoogleCalendarNow();
    expect(first.pulled_updated).toBe(1);

    calendar.pendingRemoteChanges.push({
      id: paidLesson.google_event_id!,
      status: "confirmed",
      updated: "2099-12-30T10:05:00Z",
      location: "",
      start: { dateTime: "2099-12-31T19:45:00+02:00" },
      end: { dateTime: "2099-12-31T20:30:00+02:00" },
      crmPerformanceId: paidLesson.id,
    });
    const second = await service.syncGoogleCalendarNow();
    expect(second.pulled_updated).toBe(1);

    const fresh = await store.getPerformance(paidLesson.id);
    expect(fresh.event_time).toBe("19:45");
    expect(fresh.payment_status).toBe("paid");
    expect(store.notifications).toHaveLength(0);
    expect(pushEvents).toHaveLength(0);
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

class FakeCalendarLessonExtractor implements CalendarLessonExtractor {
  readonly enabled = true;
  calls: GoogleCalendarRemoteEvent[] = [];
  private readonly handler: (
    event: GoogleCalendarRemoteEvent,
    customers: readonly Customer[],
  ) => Promise<CalendarLessonExtractionOutcome> | CalendarLessonExtractionOutcome;

  constructor(
    handler: (
      event: GoogleCalendarRemoteEvent,
      customers: readonly Customer[],
    ) => Promise<CalendarLessonExtractionOutcome> | CalendarLessonExtractionOutcome,
  ) {
    this.handler = handler;
  }

  async extract(
    event: GoogleCalendarRemoteEvent,
    _schedule: ReturnType<typeof parseGoogleCalendarSchedule>,
    customers: readonly Customer[],
  ): Promise<CalendarLessonExtractionOutcome> {
    this.calls.push(event);
    return this.handler(event, customers);
  }
}

describe("Gemini calendar lesson extraction & inbound Google Calendar lessons", () => {
  it("calls Gemini Interactions API (v1/interactions, store=false) with structured schema and handles errors", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};
    const cfg = makeRuntimeConfig();
    const student: Customer = {
      id: 7,
      full_name: "נועה לוי",
      role: "",
      id_number: "",
      phone: "050-1112233",
      email: "noa@example.com",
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
      created_at: "2026-01-01T10:00:00",
      tags: "",
      source: "manual",
      lesson_default_duration: 45,
      lesson_default_price_ils: 180,
      lesson_default_location: "סטודיו",
    };

    const extractor = new GeminiCalendarLessonExtractor(
      { apiKey: "test-key", model: "gemini-3.5-flash-lite" },
      async (url, init) => {
        capturedUrl = String(url);
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            status: "completed",
            steps: [
              {
                type: "model_output",
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      classification: "lesson",
                      confidence: "high",
                      customer_id: 7,
                      student_name: "נועה לוי",
                      student_phone: null,
                      student_email: null,
                      product_key: "vocal_lesson",
                      event_time: null,
                      duration_minutes: null,
                      price_ils: 200,
                      location: "זום",
                      notes: "הכנה לאודישן",
                      missing_fields: [],
                      reason: "זוהה שיעור פיתוח קול עבור נועה לוי",
                    }),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    );

    const remote: GoogleCalendarRemoteEvent = {
      id: "gcal_new_1",
      status: "confirmed",
      updated: "2026-12-28T08:00:00Z",
      summary: "שיעור פיתוח קול נועה לוי",
      description: '200 ש"ח, זום, הכנה לאודישן',
      location: "",
      start: { dateTime: "2099-05-10T17:00:00+03:00" },
      end: { dateTime: "2099-05-10T17:45:00+03:00" },
      crmPerformanceId: null,
    };
    const schedule = parseGoogleCalendarSchedule(remote, "Asia/Jerusalem", 45);
    const out = await extractor.extract(remote, schedule, [student], cfg);

    expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1/interactions");
    expect(capturedBody.store).toBe(false);
    expect(capturedBody.model).toBe("gemini-3.5-flash-lite");
    expect(out.error).toBeNull();
    expect(out.extraction?.classification).toBe("lesson");
    expect(out.extraction?.customer_id).toBe(7);
    expect(out.extraction?.price_ils).toBe(200);
    expect(out.extraction?.location).toBe("זום");

    const evaluated = evaluateCalendarLessonExtraction({
      event: remote,
      schedule,
      outcome: out,
      customers: [student],
      existingPerformances: [],
      cfg,
    });
    expect(evaluated.decision).toBe("ready");
    if (evaluated.decision === "ready") {
      expect(evaluated.createData.customer_id).toBe(7);
      expect(evaluated.createData.event_date).toBe("2099-05-10");
      expect(evaluated.createData.event_time).toBe("17:00");
      expect(evaluated.createData.duration_minutes).toBe(45);
      expect(evaluated.createData.price_ils).toBe(200);
      expect(evaluated.createData.location).toBe("זום");
    }

    // Verify 429 error produces clean ai_error outcome
    const failingExtractor = new GeminiCalendarLessonExtractor(
      { apiKey: "test-key", model: "gemini-3.5-flash-lite" },
      async () => new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 }),
    );
    const failOut = await failingExtractor.extract(remote, schedule, [student], cfg);
    expect(failOut.extraction).toBeNull();
    expect(failOut.aiMissingFields).toContain("ai_error");
    expect(failOut.error).toContain("429");
  });

  it("passes all active catalog_products (excluding general) to Gemini and auto-creates non-lesson CRM events while rejecting personal events", async () => {
    const cfg = makeRuntimeConfig();
    let capturedPromptInput = "";

    const customer: Customer = {
      id: 14,
      full_name: "דנה לוי",
      role: "רכזת תרבות",
      id_number: "",
      phone: "054-3334455",
      email: "dana@matnas.org.il",
      address: "",
      city: "חיפה",
      region: "",
      organization: "מתנ״ס הכרמל",
      status: "active",
      products: ["sing_along"],
      next_contact_date: null,
      notes: "",
      followup_due_at: null,
      followup_sent_at: null,
      created_at: "2026-12-01T10:00:00",
      tags: "",
      source: "manual",
    };

    const extractor = new GeminiCalendarLessonExtractor(
      { apiKey: "test-key", model: "gemini-3.5-flash-lite" },
      async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { input?: string };
        capturedPromptInput = String(body.input ?? "");
        const isPersonal = capturedPromptInput.includes("תור לרופא שיניים");
        return new Response(
          JSON.stringify({
            status: "completed",
            steps: [
              {
                type: "model_output",
                content: [
                  {
                    type: "text",
                    text: JSON.stringify(
                      isPersonal
                        ? {
                            classification: "not_lesson",
                            confidence: "high",
                            customer_id: null,
                            student_name: null,
                            student_phone: null,
                            student_email: null,
                            product_key: null,
                            event_time: null,
                            duration_minutes: null,
                            price_ils: null,
                            location: null,
                            notes: null,
                            missing_fields: [],
                            reason: "אירוע אישי שאינו שירות עסקי",
                          }
                        : {
                            classification: "lesson",
                            confidence: "high",
                            customer_id: 14,
                            student_name: "דנה לוי",
                            student_phone: null,
                            student_email: null,
                            product_key: "sing_along",
                            event_time: null,
                            duration_minutes: null,
                            price_ils: 3500,
                            location: "אולם מתנ״ס הכרמל",
                            notes: "להביא מיקרופון אלחוטי",
                            missing_fields: [],
                            reason: "זוהתה הופעת שירה בציבור עבור מתנ״ס הכרמל",
                          },
                    ),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    );

    // 1. Non-lesson catalog product (sing_along) is included in catalog_products and resolves as ready
    const perfEvent: GoogleCalendarRemoteEvent = {
      id: "gcal_sing_along_1",
      status: "confirmed",
      updated: "2026-12-28T08:00:00Z",
      summary: "שירה בציבור מתנ״ס הכרמל",
      description: '3500 ש"ח, להביא מיקרופון אלחוטי',
      location: "אולם מתנ״ס הכרמל",
      start: { dateTime: "2099-06-15T20:00:00+03:00" },
      end: { dateTime: "2099-06-15T21:30:00+03:00" },
      crmPerformanceId: null,
    };
    const perfSchedule = parseGoogleCalendarSchedule(perfEvent, "Asia/Jerusalem", 60);
    const perfOut = await extractor.extract(perfEvent, perfSchedule, [customer], cfg);

    const parsedPrompt = JSON.parse(capturedPromptInput) as {
      catalog_products?: Array<{ key: string; title: string }>;
    };
    const catalogKeys = (parsedPrompt.catalog_products ?? []).map((p) => p.key);
    expect(catalogKeys).toContain("sing_along");
    expect(catalogKeys).toContain("vocal_lesson");
    expect(catalogKeys).not.toContain("general");

    const evaluatedPerf = evaluateCalendarLessonExtraction({
      event: perfEvent,
      schedule: perfSchedule,
      outcome: perfOut,
      customers: [customer],
      existingPerformances: [],
      cfg,
    });
    expect(evaluatedPerf.decision).toBe("ready");
    if (evaluatedPerf.decision === "ready") {
      expect(evaluatedPerf.createData.customer_id).toBe(14);
      expect(evaluatedPerf.createData.product_key).toBe("sing_along");
      expect(evaluatedPerf.createData.event_kind).toBe("performance");
      expect(evaluatedPerf.createData.duration_minutes).toBe(90);
      expect(evaluatedPerf.createData.price_ils).toBe(3500);
    }

    // 2. Accidental personal event is still ignored as not_lesson
    const personalEvent: GoogleCalendarRemoteEvent = {
      id: "gcal_personal_1",
      status: "confirmed",
      updated: "2026-12-28T08:05:00Z",
      summary: "תור לרופא שיניים",
      description: "",
      location: "מרפאה",
      start: { dateTime: "2099-06-16T10:00:00+03:00" },
      end: { dateTime: "2099-06-16T11:00:00+03:00" },
      crmPerformanceId: null,
    };
    const personalSchedule = parseGoogleCalendarSchedule(personalEvent, "Asia/Jerusalem", 60);
    const personalOut = await extractor.extract(personalEvent, personalSchedule, [customer], cfg);
    const evaluatedPersonal = evaluateCalendarLessonExtraction({
      event: personalEvent,
      schedule: personalSchedule,
      outcome: personalOut,
      customers: [customer],
      existingPerformances: [],
      cfg,
    });
    expect(evaluatedPersonal.decision).toBe("not_lesson");
  });

  it("skips historical unlinked events on baseline pull, auto-creates complete new lessons on incremental pull, and ignores personal events", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("teacher@gmail.com");
    const student = await store.createCustomer({
      full_name: "נועה לוי",
      products: ["vocal_lesson"],
      status: "active",
    });

    const extractor = new FakeCalendarLessonExtractor((event) => {
      if ((event.summary ?? "").includes("רופא שיניים")) {
        return {
          extraction: {
            classification: "not_lesson",
            confidence: "high",
            customer_id: null,
            student_name: null,
            student_phone: null,
            student_email: null,
            product_key: null,
            event_date: null,
            event_time: null,
            duration_minutes: null,
            price_ils: null,
            location: "",
            notes: "",
            reason: "תור רפואי אישי",
          },
          aiMissingFields: [],
          error: null,
        };
      }
      return {
        extraction: {
          classification: "lesson",
          confidence: "high",
          customer_id: student.id,
          student_name: student.full_name,
          student_phone: null,
          student_email: null,
          product_key: "vocal_lesson",
          event_date: "2099-05-12",
          event_time: null,
          duration_minutes: null,
          price_ils: null,
          location: "סטודיו",
          notes: "שיעור מהיומן",
          reason: "שיעור פיתוח קול עבור נועה לוי",
        },
        aiMissingFields: [],
        error: null,
      };
    });

    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: async () => {} },
      googleCalendar: calendar,
      calendarLessonExtractor: extractor,
    });

    // 1. Baseline pull (syncToken === null): unlinked events must NOT invoke Gemini
    calendar.pendingRemoteChanges.push({
      id: "old_personal_evt",
      status: "confirmed",
      updated: "2026-12-01T10:00:00Z",
      summary: "שיעור ישן לפני ההפעלה",
      description: "",
      location: "",
      start: { dateTime: "2099-05-01T10:00:00+03:00" },
      end: { dateTime: "2099-05-01T10:45:00+03:00" },
      crmPerformanceId: null,
    });
    const baseline = await service.syncGoogleCalendarNow();
    expect(baseline.pulled_created).toBe(0);
    expect(baseline.pulled_pending_review).toBe(0);
    expect(extractor.calls).toHaveLength(0);

    // 2. Incremental pull (syncToken now exists): personal event ignored, lesson auto-created & linked in-place!
    calendar.pendingRemoteChanges.push(
      {
        id: "personal_dentist",
        status: "confirmed",
        updated: "2026-12-28T09:00:00Z",
        summary: "רופא שיניים",
        description: "",
        location: "מרפאה",
        start: { dateTime: "2099-05-11T10:00:00+03:00" },
        end: { dateTime: "2099-05-11T11:00:00+03:00" },
        crmPerformanceId: null,
      },
      {
        id: "new_lesson_noa",
        status: "confirmed",
        updated: "2026-12-28T09:05:00Z",
        summary: "שיעור פיתוח קול נועה לוי",
        description: "עבודה על שיר חדש",
        location: "",
        start: { dateTime: "2099-05-12T18:00:00+03:00" },
        end: { dateTime: "2099-05-12T18:45:00+03:00" },
        crmPerformanceId: null,
      },
    );

    const incRes = await service.syncGoogleCalendarNow();
    expect(incRes.pulled_created).toBe(1);
    expect(incRes.pulled_pending_review).toBe(0);
    expect(extractor.calls).toHaveLength(2);

    expect(store.performances).toHaveLength(1);
    const createdLesson = store.performances[0]!;
    expect(createdLesson.customer_id).toBe(student.id);
    expect(createdLesson.event_kind).toBe("lesson");
    expect(createdLesson.event_date).toBe("2099-05-12");
    expect(createdLesson.event_time).toBe("18:00");
    expect(createdLesson.duration_minutes).toBe(45);
    expect(createdLesson.price_ils).toBe(180); // Default vocal_lesson product price
    expect(createdLesson.google_event_id).toBe("new_lesson_noa");
    // Updated in-place (never duplicated!)
    expect(calendar.upsertCalls).toHaveLength(1);
    expect(calendar.upsertCalls[0]!.existingEventId).toBe("new_lesson_noa");
    expect(calendar.upsertCalls[0]!.input.performanceId).toBe(createdLesson.id);
    // Clean auto-import syncs silently (no notification or review warning)
    expect(store.notifications).toHaveLength(0);
    expect(store.notifications.some((n) => n.kind === "calendar_lesson_review")).toBe(false);

    // 3. Personal event edit without summary change does NOT re-call Gemini
    calendar.pendingRemoteChanges.push({
      id: "personal_dentist",
      status: "confirmed",
      updated: "2026-12-28T09:10:00Z",
      summary: "רופא שיניים",
      description: "",
      location: "מרפאה",
      start: { dateTime: "2099-05-11T11:00:00+03:00" },
      end: { dateTime: "2099-05-11T12:00:00+03:00" },
      crmPerformanceId: null,
    });
    await service.syncGoogleCalendarNow();
    expect(extractor.calls).toHaveLength(2);
  });

  it("creates warning + future-push hook event when data is missing or AI fails, and lets user fix via HTTP API or retry/dismiss", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("teacher@gmail.com");
    await store.saveGoogleCalendarSyncToken("teacher@gmail.com", "sync_tok_existing");

    const student = await store.createCustomer({
      full_name: "תמר אברהם",
      products: ["vocal_lesson"],
      status: "active",
    });

    const emittedPushEvents: ActionRequiredNotificationEvent[] = [];
    let aiMode: "missing_student_and_time" | "ai_failure" | "complete_for_tamar" =
      "missing_student_and_time";

    const extractor = new FakeCalendarLessonExtractor(() => {
      if (aiMode === "ai_failure") {
        return {
          extraction: null,
          aiMissingFields: ["ai_error"],
          error: "חריגה זמנית ממכסת Gemini AI (HTTP 429)",
        };
      }
      if (aiMode === "complete_for_tamar") {
        return {
          extraction: {
            classification: "lesson",
            confidence: "high",
            customer_id: student.id,
            student_name: student.full_name,
            student_phone: null,
            student_email: null,
            product_key: "vocal_lesson",
            event_date: "2099-05-20",
            event_time: null,
            duration_minutes: null,
            price_ils: 190,
            location: "זום",
            notes: "שוחזר בניסיון חוזר",
            reason: "הותאם לתמר אברהם",
          },
          aiMissingFields: [],
          error: null,
        };
      }
      return {
        extraction: {
          classification: "lesson",
          confidence: "medium",
          customer_id: null,
          student_name: "שירה החדשה",
          student_phone: "052-1234567",
          student_email: null,
          product_key: "vocal_lesson",
          event_date: "2099-05-18",
          event_time: null,
          duration_minutes: 45,
          price_ils: null,
          location: "",
          notes: "",
          reason: "התלמידה שירה החדשה אינה קיימת ב-CRM וחסרה שעת שיעור",
        },
        aiMissingFields: ["customer"],
        error: null,
      };
    });

    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: async () => {} },
      googleCalendar: calendar,
      calendarLessonExtractor: extractor,
      notificationSink: (ev) => {
        emittedPushEvents.push(ev);
      },
    });
    const app = createApp({
      store: store as unknown as CrmStore,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: async () => {} } as unknown as FollowupScheduler,
      service,
    });

    // Pull 1: All-day lesson for unknown student -> pending_review + warning + notificationSink hook
    calendar.pendingRemoteChanges.push({
      id: "gcal_incomplete_1",
      status: "confirmed",
      updated: "2026-12-28T10:00:00Z",
      summary: "שיעור פיתוח קול שירה החדשה",
      description: "טלפון 052-1234567",
      location: "",
      start: { date: "2099-05-18" },
      end: { date: "2099-05-19" },
      crmPerformanceId: null,
    });
    const pull1 = await service.syncGoogleCalendarNow();
    expect(pull1.pulled_created).toBe(0);
    expect(pull1.pulled_pending_review).toBe(1);
    expect(store.performances).toHaveLength(0);

    expect(emittedPushEvents).toHaveLength(1);
    expect(emittedPushEvents[0]!.kind).toBe("calendar_lesson_review");
    expect(emittedPushEvents[0]!.missingFields).toContain("customer");
    expect(emittedPushEvents[0]!.missingFields).toContain("event_time");
    expect(emittedPushEvents[0]!.actionUrl).toContain("calendarReview=");

    // GET /api/state exposes pending_calendar_lessons
    const stateResp = await app.request("/api/state");
    expect(stateResp.status).toBe(200);
    const stateBody = (await stateResp.json()) as {
      pending_calendar_lessons: CalendarLessonImportRecord[];
      notifications: NotificationItem[];
    };
    expect(stateBody.pending_calendar_lessons).toHaveLength(1);
    const pendingItem = stateBody.pending_calendar_lessons[0]!;
    expect(pendingItem.missing_fields).toEqual(expect.arrayContaining(["customer", "event_time"]));
    expect(stateBody.notifications.some((n) => n.kind === "calendar_lesson_review")).toBe(true);

    // Fix & approve via POST /api/calendar/lesson-imports/:id/approve
    const approveResp = await app.request(`/api/calendar/lesson-imports/${pendingItem.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        product_key: "vocal_lesson",
        event_date: "2099-05-18",
        event_time: "16:30",
        duration_minutes: 60,
        price_ils: 220,
        location: "סטודיו",
        notes: "תוקן ידנית",
      }),
    });
    expect(approveResp.status).toBe(200);
    const approvedBody = (await approveResp.json()) as {
      import_record: CalendarLessonImportRecord;
      performance: Performance;
    };
    expect(approvedBody.import_record.status).toBe("approved_created");
    expect(approvedBody.performance.customer_id).toBe(student.id);
    expect(approvedBody.performance.event_time).toBe("16:30");
    expect(approvedBody.performance.duration_minutes).toBe(60);
    expect(approvedBody.performance.price_ils).toBe(220);
    expect(approvedBody.performance.google_event_id).toBe("gcal_incomplete_1");
    // Warning notification automatically marked read upon resolution!
    expect(store.notifications.filter((n) => !n.read && n.kind === "calendar_lesson_review")).toHaveLength(0);

    // Pull 2: Gemini fails with 429 -> pending_review with ai_error, then retry succeeds & auto-creates!
    aiMode = "ai_failure";
    calendar.pendingRemoteChanges.push({
      id: "gcal_retry_2",
      status: "confirmed",
      updated: "2026-12-28T10:15:00Z",
      summary: "שיעור פיתוח קול תמר אברהם",
      description: "",
      location: "זום",
      start: { dateTime: "2099-05-20T17:00:00+03:00" },
      end: { dateTime: "2099-05-20T17:45:00+03:00" },
      crmPerformanceId: null,
    });
    const pull2 = await service.syncGoogleCalendarNow();
    expect(pull2.pulled_pending_review).toBe(1);
    const failedImport = (await store.listPendingCalendarLessonImports())[0]!;
    expect(failedImport.missing_fields).toContain("ai_error");
    expect(failedImport.error_message).toContain("429");

    // Retry once Gemini recovers -> auto-creates!
    aiMode = "complete_for_tamar";
    const retryResp = await app.request(`/api/calendar/lesson-imports/${failedImport.id}/retry`, {
      method: "POST",
    });
    expect(retryResp.status).toBe(200);
    const retryBody = (await retryResp.json()) as {
      outcome: string;
      import_record: CalendarLessonImportRecord;
      performance?: Performance;
    };
    expect(retryBody.outcome).toBe("auto_created");
    expect(retryBody.import_record.status).toBe("auto_created");
    expect(retryBody.performance?.customer_id).toBe(student.id);
    expect(retryBody.performance?.google_event_id).toBe("gcal_retry_2");

    // Pull 3: Pending item dismissed via HTTP API + another pending item auto-dismissed when deleted in Calendar
    aiMode = "missing_student_and_time";
    calendar.pendingRemoteChanges.push(
      {
        id: "gcal_dismiss_3",
        status: "confirmed",
        updated: "2026-12-28T10:20:00Z",
        summary: "אולי שיעור",
        description: "",
        location: "",
        start: { date: "2099-05-22" },
        end: { date: "2099-05-23" },
        crmPerformanceId: null,
      },
      {
        id: "gcal_deleted_4",
        status: "confirmed",
        updated: "2026-12-28T10:21:00Z",
        summary: "שיעור שבוטל ביומן",
        description: "",
        location: "",
        start: { date: "2099-05-23" },
        end: { date: "2099-05-24" },
        crmPerformanceId: null,
      },
    );
    await service.syncGoogleCalendarNow();
    const pendingTwo = await store.listPendingCalendarLessonImports();
    expect(pendingTwo).toHaveLength(2);

    const dismissTarget = pendingTwo.find((p) => p.google_event_id === "gcal_dismiss_3")!;
    const dismissResp = await app.request(`/api/calendar/lesson-imports/${dismissTarget.id}/dismiss`, {
      method: "POST",
    });
    expect(dismissResp.status).toBe(200);
    expect(((await dismissResp.json()) as CalendarLessonImportRecord).status).toBe("dismissed");

    // Deleting gcal_deleted_4 in Google Calendar auto-dismisses it and marks its warning read
    calendar.pendingRemoteChanges.push({
      id: "gcal_deleted_4",
      status: "cancelled",
      updated: "2026-12-28T10:25:00Z",
      location: "",
      start: null,
      end: null,
      crmPerformanceId: null,
    });
    await service.syncGoogleCalendarNow();
    expect(await store.listPendingCalendarLessonImports()).toHaveLength(0);
    expect(store.notifications.filter((n) => !n.read && n.kind === "calendar_lesson_review")).toHaveLength(0);
  });

  it("parses weekly and biweekly RRULEs (including UNTIL and COUNT) and rejects non-trivial recurrence rules", () => {
    expect(parseWeeklyRecurrenceRule(null, "2099-05-12")).toEqual({ kind: "none" });
    expect(parseWeeklyRecurrenceRule([], "2099-05-12")).toEqual({ kind: "none" });

    // 2099-05-12 is Tuesday (weekday === 2)
    expect(parseWeeklyRecurrenceRule(["RRULE:FREQ=WEEKLY"], "2099-05-12")).toEqual({
      kind: "weekly",
      weekday: 2,
      interval_weeks: 1,
      end_date: null,
    });
    expect(
      parseWeeklyRecurrenceRule(
        ["RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU;UNTIL=20990630"],
        "2099-05-12",
      ),
    ).toEqual({
      kind: "weekly",
      weekday: 2,
      interval_weeks: 1,
      end_date: "2099-06-30",
    });
    // Biweekly (INTERVAL=2) with open end, UNTIL, and COUNT
    expect(parseWeeklyRecurrenceRule(["RRULE:FREQ=WEEKLY;INTERVAL=2"], "2099-05-12")).toEqual({
      kind: "weekly",
      weekday: 2,
      interval_weeks: 2,
      end_date: null,
    });
    expect(
      parseWeeklyRecurrenceRule(["RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4"], "2099-05-12"),
    ).toEqual({
      kind: "weekly",
      weekday: 2,
      interval_weeks: 2,
      end_date: "2099-06-23",
    });
    // UTC timestamp 21:00Z in summer (+03:00 Asia/Jerusalem) rolls over to 00:00 next local day
    expect(
      parseWeeklyRecurrenceRule(
        ["RRULE:FREQ=WEEKLY;UNTIL=20990630T210000Z"],
        "2099-05-12",
        "Asia/Jerusalem",
      ),
    ).toEqual({
      kind: "weekly",
      weekday: 2,
      interval_weeks: 1,
      end_date: "2099-07-01",
    });
    expect(parseWeeklyRecurrenceRule(["RRULE:FREQ=WEEKLY;COUNT=4"], "2099-05-12")).toEqual({
      kind: "weekly",
      weekday: 2,
      interval_weeks: 1,
      end_date: "2099-06-02",
    });

    // Non-trivial rules must be marked unsupported -> routed to pending_review
    expect(parseWeeklyRecurrenceRule(["RRULE:FREQ=WEEKLY;INTERVAL=3"], "2099-05-12").kind).toBe(
      "unsupported",
    );
    expect(parseWeeklyRecurrenceRule(["RRULE:FREQ=MONTHLY"], "2099-05-12").kind).toBe(
      "unsupported",
    );
    expect(parseWeeklyRecurrenceRule(["RRULE:FREQ=WEEKLY;BYDAY=TU,TH"], "2099-05-12").kind).toBe(
      "unsupported",
    );
    expect(parseWeeklyRecurrenceRule(["RRULE:FREQ=WEEKLY;BYDAY=WE"], "2099-05-12").kind).toBe(
      "unsupported",
    );
    expect(
      parseWeeklyRecurrenceRule(
        ["RRULE:FREQ=WEEKLY", "EXDATE;TZID=Asia/Jerusalem:20990519T170000"],
        "2099-05-12",
      ).kind,
    ).toBe("unsupported");
  });

  it("auto-materializes trivial weekly recurring lessons without approval, replaces the original Google Calendar master, and ignores echoes & child exceptions", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("teacher@gmail.com");
    await store.saveGoogleCalendarSyncToken("teacher@gmail.com", "sync_tok_existing");

    const student = await store.createCustomer({
      full_name: "נועה לוי",
      products: ["vocal_lesson"],
      status: "active",
      lesson_default_price_ils: 200,
    });

    const extractor = new FakeCalendarLessonExtractor(() => ({
      extraction: {
        classification: "lesson",
        confidence: "high",
        customer_id: student.id,
        student_name: student.full_name,
        student_phone: null,
        student_email: null,
        product_key: "vocal_lesson",
        event_date: "2099-05-12",
        event_time: null,
        duration_minutes: null,
        price_ils: null,
        location: "סטודיו",
        notes: "שיעור קבוע",
        reason: "שיעור פיתוח קול שבועי עבור נועה לוי",
      },
      aiMissingFields: [],
      error: null,
    }));

    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: async () => {} },
      googleCalendar: calendar,
      calendarLessonExtractor: extractor,
    });

    // 1. Trivial weekly event added in Google Calendar -> auto-materialized without approval!
    calendar.pendingRemoteChanges.push({
      id: "gcal_weekly_master_1",
      status: "confirmed",
      updated: "2026-12-28T09:00:00Z",
      summary: "שיעור פיתוח קול נועה לוי",
      description: "",
      location: "סטודיו",
      recurrence: ["RRULE:FREQ=WEEKLY;UNTIL=20990602"],
      start: { dateTime: "2099-05-12T17:00:00+03:00" },
      end: { dateTime: "2099-05-12T17:45:00+03:00" },
      crmPerformanceId: null,
    });

    const res = await service.syncGoogleCalendarNow();
    expect(res.pulled_created).toBe(1);
    expect(res.pulled_pending_review).toBe(0);
    expect(extractor.calls).toHaveLength(1);

    // Series created + 3 weekly occurrences materialized and pushed individually to Google Calendar
    expect(store.series).toHaveLength(1);
    expect(store.series[0]!.customer_id).toBe(student.id);
    expect(store.series[0]!.start_date).toBe("2099-05-12");
    expect(store.series[0]!.end_date).toBe("2099-06-02");
    expect(store.series[0]!.event_time).toBe("17:00");
    expect(store.series[0]!.price_ils).toBe(200);
    expect(store.performances).toHaveLength(3);
    expect(store.performances.map((p) => p.event_date)).toEqual([
      "2099-05-12",
      "2099-05-19",
      "2099-05-26",
    ]);
    for (const perf of store.performances) {
      expect(perf.google_event_id).toBeTruthy();
      expect(perf.google_event_id).not.toBe("gcal_weekly_master_1");
    }

    // Original repeating master event was deleted in Google Calendar to avoid duplicates!
    expect(calendar.deleteCalls).toContain("gcal_weekly_master_1");
    expect(store.notifications).toHaveLength(0);
    expect(store.notifications.some((n) => n.kind === "calendar_lesson_review")).toBe(false);

    // 2. Next pull echoes master cancellation + a child exception (recurringEventId) -> both ignored!
    calendar.pendingRemoteChanges.push(
      {
        id: "gcal_weekly_master_1",
        status: "cancelled",
        updated: "2026-12-28T09:05:00Z",
        location: "",
        start: null,
        end: null,
        crmPerformanceId: null,
      },
      {
        id: "gcal_weekly_master_1_20990519T140000Z",
        status: "confirmed",
        updated: "2026-12-28T09:05:01Z",
        summary: "שיעור פיתוח קול נועה לוי",
        description: "",
        location: "סטודיו",
        recurringEventId: "gcal_weekly_master_1",
        start: { dateTime: "2099-05-19T18:00:00+03:00" },
        end: { dateTime: "2099-05-19T18:45:00+03:00" },
        crmPerformanceId: null,
      },
    );
    const echoRes = await service.syncGoogleCalendarNow();
    expect(echoRes.pulled_created).toBe(0);
    expect(echoRes.pulled_pending_review).toBe(0);
    expect(extractor.calls).toHaveLength(1);
    expect(store.series).toHaveLength(1);
    expect(store.performances).toHaveLength(3);

    // 3. Duplicate weekly series on same student/weekday/time -> routed to pending_review (duplicate_lesson)
    calendar.pendingRemoteChanges.push({
      id: "gcal_weekly_dup_2",
      status: "confirmed",
      updated: "2026-12-28T09:10:00Z",
      summary: "שיעור פיתוח קול נועה לוי",
      description: "",
      location: "סטודיו",
      recurrence: ["RRULE:FREQ=WEEKLY"],
      start: { dateTime: "2099-06-02T17:00:00+03:00" },
      end: { dateTime: "2099-06-02T17:45:00+03:00" },
      crmPerformanceId: null,
    });
    const dupRes = await service.syncGoogleCalendarNow();
    expect(dupRes.pulled_created).toBe(0);
    expect(dupRes.pulled_pending_review).toBe(1);
    const pendingDup = (await store.listPendingCalendarLessonImports())[0]!;
    expect(pendingDup.missing_fields).toContain("duplicate_lesson");
  });

  it("auto-creates biweekly series, routes INTERVAL=3 and incomplete biweekly series to pending_review, and allows approving as biweekly series", async () => {
    const store = new MiniCalendarStore();
    const calendar = new FakeGoogleCalendarClient("teacher@gmail.com");
    await store.saveGoogleCalendarSyncToken("teacher@gmail.com", "sync_tok_existing");

    const student = await store.createCustomer({
      full_name: "תמר אברהם",
      products: ["vocal_lesson"],
      status: "active",
      lesson_default_price_ils: 180,
    });

    const extractor = new FakeCalendarLessonExtractor((event) => {
      if (event.id === "gcal_biweekly_auto" || event.id === "gcal_triweekly_1") {
        return {
          extraction: {
            classification: "lesson",
            confidence: "high",
            customer_id: student.id,
            student_name: student.full_name,
            student_phone: null,
            student_email: null,
            product_key: "vocal_lesson",
            event_date: "2099-05-12",
            event_time: null,
            duration_minutes: null,
            price_ils: 180,
            location: "זום",
            notes: "",
            reason: "שיעור דו-שבועי",
          },
          aiMissingFields: [],
          error: null,
        };
      }
      return {
        extraction: {
          classification: "lesson",
          confidence: "medium",
          customer_id: null,
          student_name: "תלמידה חדשה",
          student_phone: null,
          student_email: null,
          product_key: "vocal_lesson",
          event_date: "2099-05-12",
          event_time: null,
          duration_minutes: null,
          price_ils: 190,
          location: "סטודיו",
          notes: "שיעור שבועי",
          reason: "לא נמצאה תלמידה תואמת במערכת",
        },
        aiMissingFields: ["customer"],
        error: null,
      };
    });

    const service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: async () => {} },
      googleCalendar: calendar,
      calendarLessonExtractor: extractor,
    });
    const app = createApp({
      store: store as unknown as CrmStore,
      smtp: SIMULATED_SMTP,
      scheduler: { runNow: async () => {} } as unknown as FollowupScheduler,
      service,
    });

    calendar.pendingRemoteChanges.push(
      {
        id: "gcal_biweekly_auto",
        status: "confirmed",
        updated: "2026-12-28T09:59:00Z",
        summary: "שיעור פיתוח קול תמר (דו שבועי)",
        description: "",
        location: "זום",
        recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=2"],
        start: { dateTime: "2099-05-12T15:00:00+03:00" },
        end: { dateTime: "2099-05-12T15:45:00+03:00" },
        crmPerformanceId: null,
      },
      {
        id: "gcal_triweekly_1",
        status: "confirmed",
        updated: "2026-12-28T10:00:00Z",
        summary: "שיעור פיתוח קול תמר (כל 3 שבועות)",
        description: "",
        location: "זום",
        recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=3"],
        start: { dateTime: "2099-05-12T16:00:00+03:00" },
        end: { dateTime: "2099-05-12T16:45:00+03:00" },
        crmPerformanceId: null,
      },
      {
        id: "gcal_biweekly_missing_student",
        status: "confirmed",
        updated: "2026-12-28T10:01:00Z",
        summary: "שיעור פיתוח קול תלמידה חדשה",
        description: "",
        location: "סטודיו",
        recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3"],
        start: { dateTime: "2099-05-12T18:00:00+03:00" },
        end: { dateTime: "2099-05-12T18:45:00+03:00" },
        crmPerformanceId: null,
      },
    );

    const pullRes = await service.syncGoogleCalendarNow();
    expect(pullRes.pulled_created).toBe(1);
    expect(pullRes.pulled_pending_review).toBe(2);

    // Biweekly event with matched student auto-materialized with interval_weeks = 2 (14 days apart)
    expect(store.series).toHaveLength(1);
    expect(store.series[0]!.interval_weeks).toBe(2);
    expect(store.performances.map((p) => p.event_date)).toEqual([
      "2099-05-12",
      "2099-05-26",
      "2099-06-09",
    ]);
    expect(calendar.deleteCalls).toContain("gcal_biweekly_auto");

    const pending = await store.listPendingCalendarLessonImports();
    const triweekly = pending.find((p) => p.google_event_id === "gcal_triweekly_1")!;
    expect(triweekly.missing_fields).toContain("recurring_event");
    expect(triweekly.extracted?.is_recurring_weekly).toBe(false);
    expect(triweekly.error_message).toContain("3");

    const biweeklyMissing = pending.find(
      (p) => p.google_event_id === "gcal_biweekly_missing_student",
    )!;
    expect(biweeklyMissing.missing_fields).toEqual(["customer"]);
    expect(biweeklyMissing.extracted?.is_recurring_weekly).toBe(true);
    expect(biweeklyMissing.extracted?.recurrence_interval_weeks).toBe(2);
    expect(biweeklyMissing.extracted?.series_end_date).toBe("2099-06-09");

    // Approve the incomplete biweekly event as a biweekly recurring series via HTTP API
    const approveResp = await app.request(`/api/calendar/lesson-imports/${biweeklyMissing.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        product_key: "vocal_lesson",
        event_date: "2099-05-12",
        event_time: "18:00",
        duration_minutes: 45,
        price_ils: 190,
        location: "סטודיו",
        notes: "סדרה דו-שבועית שאושרה",
        create_recurring_weekly: true,
        recurrence_interval_weeks: 2,
        series_end_date: "2099-06-09",
      }),
    });
    expect(approveResp.status).toBe(200);
    const body = (await approveResp.json()) as {
      import_record: CalendarLessonImportRecord;
      performance: Performance;
      series?: RecurringLessonSeries;
      performances_created?: number;
    };
    expect(body.import_record.status).toBe("approved_created");
    expect(body.series?.start_date).toBe("2099-05-12");
    expect(body.series?.end_date).toBe("2099-06-09");
    expect(body.series?.interval_weeks).toBe(2);
    expect(body.performances_created).toBe(3);
    expect(store.series).toHaveLength(2);
    expect(store.performances.filter((p) => p.series_id === body.series?.id).map((p) => p.event_date)).toEqual([
      "2099-05-12",
      "2099-05-26",
      "2099-06-09",
    ]);
    expect(calendar.deleteCalls).toContain("gcal_biweekly_missing_student");
  });
});
