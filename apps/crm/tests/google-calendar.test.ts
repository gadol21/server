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
  localDateTimeToUtcMs,
  type GoogleCalendarClient,
  type GoogleCalendarEventInput,
} from "../src/server/googleCalendar.js";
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
  events = new Map<string, GoogleCalendarEventInput>();
  upsertCalls: Array<{ existingEventId: string | null; input: GoogleCalendarEventInput }> = [];
  deleteCalls: string[] = [];
  nextId = 1;
  failNextUpsertWith: Error | null = null;
  failNextDeleteWith: Error | null = null;

  constructor(calendarId = "owner@gmail.com") {
    this.calendarId = calendarId;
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
    if (data.event_date !== undefined) p.event_date = data.event_date;
    if (data.event_time !== undefined) p.event_time = data.event_time;
    if (data.duration_minutes !== undefined) p.duration_minutes = data.duration_minutes;
    if (data.location !== undefined) p.location = data.location;
    if (data.price_ils !== undefined) p.price_ils = data.price_ils;
    if (data.status !== undefined) p.status = data.status;
    if (data.notes !== undefined) p.notes = data.notes;
    if (data.product_key !== undefined) p.product_key = data.product_key;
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
  async updatePerformanceSheetSync(): Promise<void> {}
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
  async insertSumitReceipt(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateSumitReceiptResolution(): Promise<never> {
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

  it("backfills pre-existing unsynced events and exposes POST /api/calendar/sync + state config", async () => {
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
      event_date: "2026-10-05",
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

    // POST /api/calendar/sync backfills both past & future events
    const syncResp = await app.request("/api/calendar/sync", { method: "POST" });
    expect(syncResp.status).toBe(200);
    const syncJson = (await syncResp.json()) as {
      created: number;
      updated: number;
      deleted: number;
      failed: number;
      total_active: number;
      synced_total: number;
    };
    expect(syncJson).toEqual({
      created: 2,
      updated: 0,
      deleted: 0,
      failed: 0,
      total_active: 2,
      synced_total: 2,
    });
    expect((await store.getPerformance(past.performance.id)).google_event_id).toBeTruthy();
    expect((await store.getPerformance(future.performance.id)).google_event_id).toBeTruthy();

    // Second sync without force is a fast no-op
    const syncResp2 = await app.request("/api/calendar/sync", { method: "POST" });
    const syncJson2 = (await syncResp2.json()) as { created: number; updated: number };
    expect(syncJson2.created).toBe(0);
    expect(syncJson2.updated).toBe(0);

    // Force sync re-upserts both active events
    const syncResp3 = await app.request("/api/calendar/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: true }),
    });
    const syncJson3 = (await syncResp3.json()) as { updated: number; synced_total: number };
    expect(syncJson3.updated).toBe(2);
    expect(syncJson3.synced_total).toBe(2);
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
