// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/client/App.js";
import { createApp } from "../src/server/app.js";
import {
  hashPushEndpoint,
  normalizePushPreferences,
  type CrmStore,
  type StoredPushConfig,
  type StoredPushSubscription,
} from "../src/server/db.js";
import { DEFAULT_PRODUCTS, DEFAULT_PUSH_PREFERENCES, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import {
  isValidPushEndpoint,
  parseDeviceLabel,
  PushManager,
  type PushStorePort,
  type WebPushSendTarget,
  type WebPushTransport,
} from "../src/server/push.js";
import type { FollowupScheduler } from "../src/server/scheduler.js";
import type {
  AppStateResponse,
  CalendarLessonImportRecord,
  Customer,
  Performance,
  PushConfigResponse,
  PushNotificationPayload,
  PushNotificationPreferences,
  RuntimeConfig,
  SumitReceiptRecord,
} from "../src/shared/types.js";

const PUBLIC_DIR = path.resolve(process.cwd(), "src/client/public");
const SAMPLE_ENDPOINT = "https://fcm.googleapis.com/fcm/send/test-device-token-123";
const SAMPLE_SUB_BODY = {
  endpoint: SAMPLE_ENDPOINT,
  keys: {
    p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    auth: "tBHItJI5svbpez7KI4CCXg",
  },
};

function makeRuntimeConfig(): RuntimeConfig {
  return {
    settings: { ...DEFAULT_SETTINGS },
    products: Object.fromEntries(DEFAULT_PRODUCTS.map((p) => [p.key, p])),
    productOrder: DEFAULT_PRODUCTS.map((p) => p.key),
    statuses: Object.fromEntries(DEFAULT_STATUSES.map((s) => [s.key, s])),
    statusOrder: DEFAULT_STATUSES.map((s) => s.key),
  };
}

class InMemoryPushStore implements PushStorePort {
  readonly tz = "Asia/Jerusalem";
  config: StoredPushConfig | null = null;
  subscriptions = new Map<string, StoredPushSubscription>();
  deliveries = new Set<string>();
  customers: Customer[] = [];
  performances: Performance[] = [];
  sumitReceipts: SumitReceiptRecord[] = [];
  calendarLessons: CalendarLessonImportRecord[] = [];
  runtimeConfig: RuntimeConfig = makeRuntimeConfig();

  async getPushConfig(): Promise<StoredPushConfig | null> {
    return this.config
      ? { ...this.config, preferences: { ...this.config.preferences } }
      : null;
  }

  async ensurePushConfig(
    vapidPublicKey: string,
    vapidPrivateKey: string,
    vapidSubject: string,
  ): Promise<StoredPushConfig> {
    if (!this.config) {
      this.config = {
        vapid_public_key: vapidPublicKey,
        vapid_private_key: vapidPrivateKey,
        vapid_subject: vapidSubject,
        preferences: { ...DEFAULT_PUSH_PREFERENCES },
      };
    }
    return this.getPushConfig() as Promise<StoredPushConfig>;
  }

  async updatePushPreferences(
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences> {
    const normalized = normalizePushPreferences(preferences);
    if (this.config) {
      this.config.preferences = normalized;
    }
    return normalized;
  }

  async updatePushSubscriptionPreferences(
    id: string,
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences | null> {
    const sub = this.subscriptions.get(id);
    if (!sub) return null;
    const normalized = normalizePushPreferences(preferences);
    sub.preferences = normalized;
    return { ...normalized };
  }

  async listPushSubscriptions(): Promise<StoredPushSubscription[]> {
    return [...this.subscriptions.values()].map((s) => ({
      ...s,
      preferences: { ...s.preferences },
    }));
  }

  async hasPushSubscription(endpoint: string): Promise<string | null> {
    const id = hashPushEndpoint(endpoint);
    return this.subscriptions.has(id) ? id : null;
  }

  async upsertPushSubscription(input: {
    endpoint: string;
    p256dh: string;
    auth: string;
    user_agent: string;
    device_label: string;
    preferences?: PushNotificationPreferences;
  }): Promise<{ id: string; subscriber_count: number; preferences: PushNotificationPreferences }> {
    const id = hashPushEndpoint(input.endpoint);
    const prev = this.subscriptions.get(id);
    const effectivePrefs = input.preferences
      ? normalizePushPreferences(input.preferences)
      : prev
        ? { ...prev.preferences }
        : { ...DEFAULT_PUSH_PREFERENCES };
    this.subscriptions.set(id, {
      id,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      user_agent: input.user_agent,
      device_label: input.device_label,
      preferences: effectivePrefs,
      created_at: prev?.created_at ?? "2026-12-28T08:00:00",
      last_seen_at: "2026-12-28T08:00:00",
      last_sent_at: prev?.last_sent_at ?? null,
    });
    return { id, subscriber_count: this.subscriptions.size, preferences: { ...effectivePrefs } };
  }

  async deletePushSubscriptionByEndpoint(endpoint: string): Promise<boolean> {
    return this.subscriptions.delete(hashPushEndpoint(endpoint));
  }

  async deletePushSubscriptionById(id: string): Promise<boolean> {
    return this.subscriptions.delete(id);
  }

  async touchPushSubscriptionsSent(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      const sub = this.subscriptions.get(id);
      if (sub) sub.last_sent_at = "2026-12-28T08:30:00";
    }
  }

  async claimPushDelivery(deliveryKey: string, _category: string): Promise<boolean> {
    if (this.deliveries.has(deliveryKey)) return false;
    this.deliveries.add(deliveryKey);
    return true;
  }

  async pruneOldPushDeliveries(_cutoffIso: string): Promise<number> {
    return 0;
  }

  async loadRuntimeConfig(): Promise<RuntimeConfig> {
    return this.runtimeConfig;
  }

  async listCustomers(): Promise<Customer[]> {
    return this.customers;
  }

  async listPerformances(filters?: {
    from?: string;
    to?: string;
    status?: "scheduled" | "completed" | "canceled";
    paymentStatus?: "unpaid" | "paid" | "waived";
  }): Promise<Performance[]> {
    return this.performances.filter((p) => {
      if (filters?.from && p.event_date < filters.from) return false;
      if (filters?.to && p.event_date > filters.to) return false;
      if (filters?.status && p.status !== filters.status) return false;
      if (filters?.paymentStatus && (p.payment_status ?? "unpaid") !== filters.paymentStatus) {
        return false;
      }
      return true;
    });
  }

  async listSumitReceipts(status?: SumitReceiptRecord["status"]): Promise<SumitReceiptRecord[]> {
    return status ? this.sumitReceipts.filter((r) => r.status === status) : this.sumitReceipts;
  }

  async listCalendarLessonImports(
    status?: CalendarLessonImportRecord["status"],
  ): Promise<CalendarLessonImportRecord[]> {
    return status
      ? this.calendarLessons.filter((l) => l.status === status)
      : this.calendarLessons;
  }
}

interface RecordedPush {
  target: WebPushSendTarget;
  payload: PushNotificationPayload;
}

function createFakeTransport(
  failWith?: (target: WebPushSendTarget) => unknown,
): { transport: WebPushTransport; sent: RecordedPush[]; vapidCalls: Array<{ subject: string; publicKey: string }> } {
  const sent: RecordedPush[] = [];
  const vapidCalls: Array<{ subject: string; publicKey: string }> = [];
  let keySeq = 0;
  const transport: WebPushTransport = {
    generateVAPIDKeys: () => {
      keySeq += 1;
      return {
        publicKey: `TEST_PUBLIC_KEY_${keySeq}`,
        privateKey: `TEST_PRIVATE_KEY_${keySeq}`,
      };
    },
    setVapidDetails: (subject, publicKey) => {
      vapidCalls.push({ subject, publicKey });
    },
    sendNotification: async (target, rawPayload) => {
      if (failWith) {
        const err = failWith(target);
        if (err) throw err;
      }
      sent.push({
        target,
        payload: JSON.parse(rawPayload) as PushNotificationPayload,
      });
    },
  };
  return { transport, sent, vapidCalls };
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 1,
    full_name: "דנה לוי",
    role: "",
    id_number: "",
    phone: "+972501234567",
    email: "dana@example.com",
    address: "",
    city: "תל אביב",
    region: "",
    organization: "",
    status: "hot",
    products: ["sing_along"],
    next_contact_date: null,
    notes: "",
    followup_due_at: null,
    followup_sent_at: null,
    created_at: "2026-12-01T10:00:00",
    tags: "",
    source: "",
    ...overrides,
  };
}

function makePerformance(overrides: Partial<Performance> = {}): Performance {
  return {
    id: 10,
    customer_id: 1,
    customer_name: "דנה לוי",
    customer_organization: "",
    customer_phone: "+972501234567",
    product_key: "vocal_lesson",
    event_kind: "lesson",
    event_date: "2026-12-28",
    event_time: "17:00",
    duration_minutes: 45,
    location: "זום",
    price_ils: 180,
    status: "scheduled",
    notes: "",
    google_event_id: null,
    google_synced_at: null,
    reminder_sent_at: null,
    thank_you_sent_at: null,
    skip_automations: false,
    payment_status: "unpaid",
    payment_source: "none",
    payment_reminders_enabled: true,
    payment_reminder_before_enabled: true,
    payment_reminder_after_enabled: true,
    created_at: "2026-12-01T10:00:00",
    updated_at: null,
    ...overrides,
  };
}

describe("Web Push endpoint validation and device labels", () => {
  it("allows known HTTPS Web Push endpoints and rejects SSRF / non-HTTPS targets", () => {
    expect(isValidPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isValidPushEndpoint("https://web.push.apple.com/QABCD1234")).toBe(true);
    expect(isValidPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/xyz")).toBe(true);
    expect(isValidPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=1")).toBe(true);

    expect(isValidPushEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isValidPushEndpoint("https://evil.example.com/push")).toBe(false);
    expect(isValidPushEndpoint("http://budget-tracking:3000/internal")).toBe(false);
    expect(isValidPushEndpoint("http://127.0.0.1:8086/api/state")).toBe(false);
    expect(isValidPushEndpoint("not-a-url")).toBe(false);
  });

  it("derives readable device labels from User-Agent headers", () => {
    expect(
      parseDeviceLabel(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("iPhone · Safari");
    expect(
      parseDeviceLabel(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
      ),
    ).toBe("Android · Chrome");
    expect(
      parseDeviceLabel(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
      ),
    ).toBe("Windows · Edge");
  });
});

describe("PushManager lifecycle, API routes, and triggers", () => {
  it("initializes VAPID keys using the real web-push ESM transport without any env vars", async () => {
    const store = new InMemoryPushStore();
    const pm = new PushManager({
      store,
      env: { vapidPublicKey: "", vapidPrivateKey: "", vapidSubject: "mailto:crm@localhost" },
    });
    await pm.init();
    expect(pm.enabled).toBe(true);
    const cfg = await pm.getConfig();
    expect(cfg.enabled).toBe(true);
    expect(cfg.public_key).toBeTruthy();
    expect(cfg.public_key!.length).toBeGreaterThan(40);
  });

  it("auto-generates persistent VAPID keys and serves /api/push/* routes without exposing private key", async () => {
    const store = new InMemoryPushStore();
    const { transport, sent } = createFakeTransport();
    const pushManager = new PushManager({
      store,
      env: { vapidPublicKey: "", vapidPrivateKey: "", vapidSubject: "mailto:test@example.com" },
      transport,
    });
    await pushManager.init();

    const app = createApp({
      store: store as unknown as CrmStore,
      smtp: { host: "", port: 587, security: "starttls", user: "", password: "", from_email: "", reply_to: "" },
      scheduler: { runNow: async () => {} } as unknown as FollowupScheduler,
      pushManager,
    });

    const cfgRes = await app.request("/api/push/config");
    expect(cfgRes.status).toBe(200);
    const cfgBody = (await cfgRes.json()) as PushConfigResponse & Record<string, unknown>;
    expect(cfgBody.enabled).toBe(true);
    expect(cfgBody.public_key).toBe("TEST_PUBLIC_KEY_1");
    expect(cfgBody.vapid_private_key).toBeUndefined();
    expect(cfgBody.subscriber_count).toBe(0);

    // Subscribe device
    const subRes = await app.request("/api/push/subscribe", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
      },
      body: JSON.stringify(SAMPLE_SUB_BODY),
    });
    expect(subRes.status).toBe(201);
    const subData = (await subRes.json()) as { ok: boolean; id: string; subscriber_count: number };
    expect(subData.ok).toBe(true);
    expect(subData.subscriber_count).toBe(1);

    // Status check
    const statusRes = await app.request("/api/push/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: SAMPLE_ENDPOINT }),
    });
    expect(await statusRes.json()).toEqual({ subscribed: true, id: subData.id });

    // Reject SSRF endpoint
    const badSubRes = await app.request("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...SAMPLE_SUB_BODY, endpoint: "https://evil.example.com/hook" }),
    });
    expect(badSubRes.status).toBe(400);

    // Update per-device preferences via /api/push/subscriptions/:id/preferences
    const devicePrefRes = await app.request(`/api/push/subscriptions/${subData.id}/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...DEFAULT_PUSH_PREFERENCES,
        morning_digest_time: "09:00",
        upcoming_event_lead_minutes: 30,
      }),
    });
    expect(devicePrefRes.status).toBe(200);
    const updatedDevicePrefs = (await devicePrefRes.json()) as PushNotificationPreferences;
    expect(updatedDevicePrefs.morning_digest_time).toBe("09:00");
    expect(updatedDevicePrefs.upcoming_event_lead_minutes).toBe(30);

    // Unknown subscription ID returns 404
    const missingPrefRes = await app.request(`/api/push/subscriptions/${"f".repeat(64)}/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(DEFAULT_PUSH_PREFERENCES),
    });
    expect(missingPrefRes.status).toBe(404);

    // Legacy /api/push/preferences endpoint stays backwards compatible
    const prefRes = await app.request("/api/push/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...DEFAULT_PUSH_PREFERENCES,
        morning_digest_time: "09:30",
        upcoming_event_lead_minutes: 45,
      }),
    });
    expect(prefRes.status).toBe(200);
    const updatedPrefs = (await prefRes.json()) as PushNotificationPreferences;
    expect(updatedPrefs.morning_digest_time).toBe("09:30");
    expect(updatedPrefs.upcoming_event_lead_minutes).toBe(45);

    // Send test push
    const testRes = await app.request("/api/push/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: SAMPLE_ENDPOINT }),
    });
    expect(testRes.status).toBe(200);
    expect(await testRes.json()).toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.category).toBe("test");

    // Unsubscribe by ID
    const unsubRes = await app.request("/api/push/unsubscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: subData.id }),
    });
    expect(unsubRes.status).toBe(200);
    expect(store.subscriptions.size).toBe(0);
  });

  it("removes expired 410 Gone subscriptions automatically during delivery", async () => {
    const store = new InMemoryPushStore();
    const { transport } = createFakeTransport(() => Object.assign(new Error("Gone"), { statusCode: 410 }));
    const pm = new PushManager({
      store,
      env: { vapidPublicKey: "", vapidPrivateKey: "", vapidSubject: "mailto:test@example.com" },
      transport,
    });
    await pm.subscribe(SAMPLE_SUB_BODY, "Chrome");
    expect(store.subscriptions.size).toBe(1);

    const res = await pm.sendTestPush();
    expect(res).toEqual({ sent: 0, failed: 0, removed: 1 });
    expect(store.subscriptions.size).toBe(0);
  });

  it("sends morning digest once when actionable items exist and stays silent when nothing is due", async () => {
    const store = new InMemoryPushStore();
    const { transport, sent } = createFakeTransport();
    const pm = new PushManager({
      store,
      env: { vapidPublicKey: "", vapidPrivateKey: "", vapidSubject: "mailto:test@example.com" },
      transport,
    });
    await pm.subscribe(SAMPLE_SUB_BODY, "Chrome");

    // 2026-12-28 08:35 Israel time (UTC+2 in winter => 06:35Z)
    const morning = new Date("2026-12-28T06:35:00Z");

    // Nothing actionable -> silent
    await pm.runScheduledChecks(morning);
    expect(sent).toHaveLength(0);

    // Add a due call and a lesson today -> fires once
    store.customers = [makeCustomer({ id: 7, full_name: "יוסי כהן", next_contact_date: "2026-12-28" })];
    store.performances = [
      makePerformance({ id: 20, customer_id: 7, customer_name: "יוסי כהן", event_date: "2026-12-28", event_time: "17:00" }),
    ];

    await pm.runScheduledChecks(morning);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.category).toBe("morning_digest");
    expect(sent[0]!.payload.body).toContain("יוסי כהן");
    expect(sent[0]!.payload.url).toBe("/?view=today");

    // Running again the same morning must NOT duplicate
    await pm.runScheduledChecks(new Date("2026-12-28T06:45:00Z"));
    expect(sent).toHaveLength(1);
  });

  it("sends upcoming event reminder within lead window and re-alerts if rescheduled", async () => {
    const store = new InMemoryPushStore();
    const { transport, sent } = createFakeTransport();
    const pm = new PushManager({
      store,
      env: { vapidPublicKey: "", vapidPrivateKey: "", vapidSubject: "mailto:test@example.com" },
      transport,
    });
    const sub = await pm.subscribe(SAMPLE_SUB_BODY, "Chrome");
    await pm.updateSubscriptionPreferences(sub.id, {
      ...DEFAULT_PUSH_PREFERENCES,
      morning_digest_enabled: false,
      payment_reminders_enabled: false,
      upcoming_event_enabled: true,
      upcoming_event_lead_minutes: 60,
    });

    store.performances = [
      makePerformance({
        id: 42,
        customer_id: 9,
        customer_name: "רוני אברהם",
        event_date: "2026-12-28",
        event_time: "17:00",
        location: "הרצליה",
        price_ils: 200,
        payment_status: "unpaid",
      }),
    ];

    // 15:30 Israel (13:30Z) => 90 min before -> too early
    await pm.runScheduledChecks(new Date("2026-12-28T13:30:00Z"));
    expect(sent).toHaveLength(0);

    // 16:05 Israel (14:05Z) => 55 min before -> fires!
    await pm.runScheduledChecks(new Date("2026-12-28T14:05:00Z"));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.category).toBe("upcoming_event");
    expect(sent[0]!.payload.body).toContain("17:00");
    expect(sent[0]!.payload.body).toContain("רוני אברהם");
    expect(sent[0]!.payload.body).toContain("טרם שולם");
    expect(sent[0]!.payload.url).toBe("/?customer=9");

    // 16:20 Israel => already sent for 17:00 slot
    await pm.runScheduledChecks(new Date("2026-12-28T14:20:00Z"));
    expect(sent).toHaveLength(1);

    // Rescheduled to 19:00 -> fires again at 18:10 Israel (16:10Z)
    store.performances[0]!.event_time = "19:00";
    await pm.runScheduledChecks(new Date("2026-12-28T16:10:00Z"));
    expect(sent).toHaveLength(2);
    expect(sent[1]!.payload.body).toContain("19:00");
  });

  it("sends daily payment reminders summary at configured evening time", async () => {
    const store = new InMemoryPushStore();
    const { transport, sent } = createFakeTransport();
    const pm = new PushManager({
      store,
      env: { vapidPublicKey: "", vapidPrivateKey: "", vapidSubject: "mailto:test@example.com" },
      transport,
    });
    const sub = await pm.subscribe(SAMPLE_SUB_BODY, "Chrome");
    await pm.updateSubscriptionPreferences(sub.id, {
      ...DEFAULT_PUSH_PREFERENCES,
      morning_digest_enabled: false,
      upcoming_event_enabled: false,
      payment_reminders_enabled: true,
      payment_reminders_time: "18:00",
    });

    // Unpaid lesson scheduled for tomorrow (2026-12-29) -> triggers "before" payment reminder
    store.performances = [
      makePerformance({
        id: 55,
        customer_id: 3,
        customer_name: "נועה גל",
        event_date: "2026-12-29",
        event_time: "16:00",
        payment_status: "unpaid",
        payment_reminder_before_enabled: true,
      }),
    ];

    // 17:30 Israel (15:30Z) -> too early
    await pm.runScheduledChecks(new Date("2026-12-28T15:30:00Z"));
    expect(sent).toHaveLength(0);

    // 18:05 Israel (16:05Z) -> fires once
    await pm.runScheduledChecks(new Date("2026-12-28T16:05:00Z"));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.category).toBe("payment_reminders");
    expect(sent[0]!.payload.body).toContain("נועה גל");

    // Second tick at 18:10 -> no duplicate
    await pm.runScheduledChecks(new Date("2026-12-28T16:10:00Z"));
    expect(sent).toHaveLength(1);
  });

  it("dispatches high-signal real-time events, suppresses noisy kinds, and respects per-device category toggles", async () => {
    const store = new InMemoryPushStore();
    const { transport, sent } = createFakeTransport();
    const pm = new PushManager({
      store,
      env: { vapidPublicKey: "", vapidPrivateKey: "", vapidSubject: "mailto:test@example.com" },
      transport,
    });
    const sub = await pm.subscribe(SAMPLE_SUB_BODY, "Chrome");

    // Noisy/routine kinds never send push
    expect(await pm.handleRealtimeEvent({ kind: "followup_sent", body: "נשלח מייל מעקב" })).toBe(false);
    expect(await pm.handleRealtimeEvent({ kind: "calendar_sync", body: "סונכרן אירוע" })).toBe(false);
    expect(sent).toHaveLength(0);

    // Sumit review sends push and deduplicates on same dedupeKey
    expect(
      await pm.handleRealtimeEvent({
        kind: "sumit_review",
        body: "קבלה #101 ממתינה לאישור",
        dedupeKey: "sumit_review:101",
      }),
    ).toBe(true);
    expect(
      await pm.handleRealtimeEvent({
        kind: "sumit_review",
        body: "קבלה #101 ממתינה לאישור",
        dedupeKey: "sumit_review:101",
      }),
    ).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.url).toBe("/?sumitReview=1");

    // Disable Sumit toggle on this device -> blocks further Sumit pushes
    await pm.updateSubscriptionPreferences(sub.id, {
      ...DEFAULT_PUSH_PREFERENCES,
      sumit_receipts_enabled: false,
    });
    expect(
      await pm.handleRealtimeEvent({
        kind: "sumit_matched",
        body: "הותאם תשלום #102",
        dedupeKey: "sumit_matched:102",
      }),
    ).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("delivers scheduled and real-time notifications independently per device according to each device's own preferences", async () => {
    const store = new InMemoryPushStore();
    const { transport, sent } = createFakeTransport();
    const pm = new PushManager({
      store,
      env: { vapidPublicKey: "", vapidPrivateKey: "", vapidSubject: "mailto:test@example.com" },
      transport,
    });

    const phoneEndpoint = "https://web.push.apple.com/QPHONE1";
    const desktopEndpoint = "https://fcm.googleapis.com/fcm/send/desktop-1";
    const phone = await pm.subscribe(
      { ...SAMPLE_SUB_BODY, endpoint: phoneEndpoint },
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
    );
    const desktop = await pm.subscribe(
      { ...SAMPLE_SUB_BODY, endpoint: desktopEndpoint },
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0 Safari/537.36",
    );

    // Phone: morning digest at 08:00, upcoming event 60m before, payment reminders OFF, Sumit ON, calendar OFF
    await pm.updateSubscriptionPreferences(phone.id, {
      morning_digest_enabled: true,
      morning_digest_time: "08:00",
      upcoming_event_enabled: true,
      upcoming_event_lead_minutes: 60,
      payment_reminders_enabled: false,
      payment_reminders_time: "18:00",
      sumit_receipts_enabled: true,
      calendar_and_followups_enabled: false,
    });

    // Desktop: morning digest at 09:30, upcoming event 15m before, payment reminders ON at 18:00, Sumit OFF, calendar ON
    await pm.updateSubscriptionPreferences(desktop.id, {
      morning_digest_enabled: true,
      morning_digest_time: "09:30",
      upcoming_event_enabled: true,
      upcoming_event_lead_minutes: 15,
      payment_reminders_enabled: true,
      payment_reminders_time: "18:00",
      sumit_receipts_enabled: false,
      calendar_and_followups_enabled: true,
    });

    // Re-subscribing desktop must keep its custom preferences intact
    const reSubDesktop = await pm.subscribe(
      { ...SAMPLE_SUB_BODY, endpoint: desktopEndpoint },
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0 Safari/537.36",
    );
    expect(reSubDesktop.preferences.sumit_receipts_enabled).toBe(false);
    expect(reSubDesktop.preferences.morning_digest_time).toBe("09:30");

    store.customers = [makeCustomer({ id: 7, full_name: "יוסי כהן", next_contact_date: "2026-12-28" })];
    store.performances = [
      makePerformance({
        id: 70,
        customer_id: 7,
        customer_name: "יוסי כהן",
        event_date: "2026-12-28",
        event_time: "17:00",
      }),
      makePerformance({
        id: 71,
        customer_id: 8,
        customer_name: "נועה גל",
        event_date: "2026-12-29",
        event_time: "16:00",
        payment_status: "unpaid",
        payment_reminder_before_enabled: true,
      }),
    ];

    // 1. Morning digest: 08:05 Israel (06:05Z) -> ONLY phone receives it
    await pm.runScheduledChecks(new Date("2026-12-28T06:05:00Z"));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.target.endpoint).toBe(phoneEndpoint);
    expect(sent[0]!.payload.category).toBe("morning_digest");

    // 09:35 Israel (07:35Z) -> ONLY desktop receives it; phone does NOT get a duplicate
    await pm.runScheduledChecks(new Date("2026-12-28T07:35:00Z"));
    expect(sent).toHaveLength(2);
    expect(sent[1]!.target.endpoint).toBe(desktopEndpoint);
    expect(sent[1]!.payload.category).toBe("morning_digest");

    // 2. Upcoming event reminder for 17:00 lesson:
    // 16:05 Israel (14:05Z, 55m before) -> ONLY phone (lead=60m) receives it
    await pm.runScheduledChecks(new Date("2026-12-28T14:05:00Z"));
    expect(sent).toHaveLength(3);
    expect(sent[2]!.target.endpoint).toBe(phoneEndpoint);
    expect(sent[2]!.payload.category).toBe("upcoming_event");
    expect(sent[2]!.payload.title).toContain("שעה");

    // 16:50 Israel (14:50Z, 10m before) -> ONLY desktop (lead=15m) receives it
    await pm.runScheduledChecks(new Date("2026-12-28T14:50:00Z"));
    expect(sent).toHaveLength(4);
    expect(sent[3]!.target.endpoint).toBe(desktopEndpoint);
    expect(sent[3]!.payload.category).toBe("upcoming_event");
    expect(sent[3]!.payload.title).toContain("15 דקות");

    // 3. Daily payment reminders at 18:05 Israel (16:05Z) -> ONLY desktop receives it
    await pm.runScheduledChecks(new Date("2026-12-28T16:05:00Z"));
    expect(sent).toHaveLength(5);
    expect(sent[4]!.target.endpoint).toBe(desktopEndpoint);
    expect(sent[4]!.payload.category).toBe("payment_reminders");

    // 4. Real-time Sumit receipt -> ONLY phone receives it
    expect(
      await pm.handleRealtimeEvent({
        kind: "sumit_review",
        body: "קבלה #201 ממתינה לאישור",
        dedupeKey: "sumit_review:201",
      }),
    ).toBe(true);
    expect(sent).toHaveLength(6);
    expect(sent[5]!.target.endpoint).toBe(phoneEndpoint);
    expect(sent[5]!.payload.category).toBe("sumit_receipts");

    // 5. Real-time Calendar warning -> ONLY desktop receives it
    expect(
      await pm.handleRealtimeEvent({
        kind: "calendar_warning",
        body: "שינוי לאירוע מוגן נחסם",
        dedupeKey: "cal_warn:201",
      }),
    ).toBe(true);
    expect(sent).toHaveLength(7);
    expect(sent[6]!.target.endpoint).toBe(desktopEndpoint);
    expect(sent[6]!.payload.category).toBe("calendar_and_followups");
  });
});

describe("Service worker push and notificationclick handling", () => {
  it("displays RTL Hebrew notifications and routes notification clicks to an open tab or new window", async () => {
    const listeners: Record<string, ((event: unknown) => void)[]> = {};
    const shownNotifications: Array<{ title: string; options: Record<string, unknown> }> = [];
    const postedMessages: unknown[] = [];
    const focusMock = vi.fn().mockResolvedValue(undefined);
    const openWindowMock = vi.fn().mockResolvedValue(undefined);
    let openClients: Array<{ url: string; postMessage: (m: unknown) => void; focus: () => Promise<void> }> = [];

    const selfObj: Record<string, unknown> = {
      location: new URL("https://crm.example.com/sw.js"),
      registration: {
        showNotification: async (title: string, options: Record<string, unknown>) => {
          shownNotifications.push({ title, options });
        },
      },
      clients: {
        claim: vi.fn().mockResolvedValue(undefined),
        matchAll: async () => openClients,
        openWindow: openWindowMock,
      },
      caches: {
        open: async () => ({ match: async () => undefined, put: async () => {} }),
        keys: async () => [],
        delete: async () => true,
      },
      fetch: vi.fn(),
      skipWaiting: vi.fn().mockResolvedValue(undefined),
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners[type] ??= [];
        listeners[type]!.push(fn);
      },
      URL,
      Response,
      Request,
      Headers,
      Promise,
      Set,
      TypeError,
    };
    selfObj.self = selfObj;

    const swCode = fs.readFileSync(path.join(PUBLIC_DIR, "sw.js"), "utf8");
    vm.runInNewContext(swCode, selfObj, { filename: "sw.js" });

    // 1. Trigger push event (including cross-origin URL sanitization check)
    let waitPromise: Promise<unknown> = Promise.resolve();
    listeners.push![0]!({
      data: {
        json: () => ({
          title: "קבלה לאישור מ-Sumit",
          body: "₪180 · דנה לוי",
          url: "/?sumitReview=1",
          tag: "crm-sumit-1",
          renotify: true,
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;

    expect(shownNotifications).toHaveLength(1);
    expect(shownNotifications[0]!.title).toBe("קבלה לאישור מ-Sumit");
    expect(shownNotifications[0]!.options.dir).toBe("rtl");
    expect(shownNotifications[0]!.options.lang).toBe("he");
    expect(shownNotifications[0]!.options.data).toEqual({ url: "/?sumitReview=1" });

    // Cross-origin URL falls back to "/"
    listeners.push![0]!({
      data: { json: () => ({ title: "בדיקה", url: "https://evil.example.com/phish" }) },
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;
    expect(shownNotifications[1]!.options.data).toEqual({ url: "/" });

    // 2. Click when an existing CRM tab is open -> posts push-navigate and focuses it
    openClients = [
      {
        url: "https://crm.example.com/",
        postMessage: (m) => postedMessages.push(m),
        focus: focusMock,
      },
    ];
    const closeMock = vi.fn();
    listeners.notificationclick![0]!({
      notification: { close: closeMock, data: { url: "/?sumitReview=1" } },
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(postedMessages).toEqual([{ type: "push-navigate", url: "/?sumitReview=1" }]);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(openWindowMock).not.toHaveBeenCalled();

    // 3. Click when no tab is open -> calls openWindow
    openClients = [];
    listeners.notificationclick![0]!({
      notification: { close: vi.fn(), data: { url: "/?customer=7" } },
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;
    expect(openWindowMock).toHaveBeenCalledWith("https://crm.example.com/?customer=7");
  });
});

describe("React SettingsNotificationsSection UI", () => {
  const originalFetch = globalThis.fetch;
  const originalNotification = globalThis.Notification;
  const originalPushManager = (window as unknown as { PushManager?: unknown }).PushManager;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    if (originalNotification) {
      Object.defineProperty(window, "Notification", {
        value: originalNotification,
        configurable: true,
        writable: true,
      });
    } else {
      delete (window as unknown as { Notification?: unknown }).Notification;
    }
    if (originalPushManager !== undefined) {
      Object.defineProperty(window, "PushManager", {
        value: originalPushManager,
        configurable: true,
        writable: true,
      });
    } else {
      delete (window as unknown as { PushManager?: unknown }).PushManager;
    }
    vi.restoreAllMocks();
  });

  it("opens Notifications settings from the Manage menu, subscribes device, sends test push, and saves trigger preferences", async () => {
    const user = userEvent.setup();
    let prefs: PushNotificationPreferences = { ...DEFAULT_PUSH_PREFERENCES };
    let subscriptions: PushConfigResponse["subscriptions"] = [];
    let currentSub: {
      endpoint: string;
      options: { applicationServerKey: ArrayBuffer | null };
      toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
      unsubscribe: () => Promise<boolean>;
    } | null = null;

    const fakeReg = {
      pushManager: {
        getSubscription: vi.fn(async () => currentSub),
        subscribe: vi.fn(async (opts: { applicationServerKey: Uint8Array }) => {
          currentSub = {
            endpoint: SAMPLE_ENDPOINT,
            options: { applicationServerKey: opts.applicationServerKey.buffer as ArrayBuffer },
            toJSON: () => SAMPLE_SUB_BODY,
            unsubscribe: async () => {
              currentSub = null;
              return true;
            },
          };
          return currentSub;
        }),
      },
      addEventListener: vi.fn(),
    };

    Object.defineProperty(navigator, "serviceWorker", {
      value: {
        controller: null,
        register: vi.fn().mockResolvedValue(fakeReg),
        getRegistration: vi.fn().mockResolvedValue(fakeReg),
        ready: Promise.resolve(fakeReg),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
    Object.defineProperty(window, "PushManager", { value: function PushManager() {}, configurable: true });
    Object.defineProperty(window, "Notification", {
      value: {
        permission: "default" as NotificationPermission,
        requestPermission: vi.fn(async () => "granted" as NotificationPermission),
      },
      configurable: true,
    });

    const statePayload: AppStateResponse = {
      customers: [],
      notifications: [],
      performances: [],
      config: {
        business_name: "הפקות מוזיקה",
        email_mode: "simulated",
        followup_days: 4,
        statuses: [{ key: "new", label: "חדש", sort_order: 0 }],
        products: { sing_along: { title: "שירה בציבור" } },
        push_enabled: true,
      },
    };

    const macId = "a".repeat(64);
    let macPrefs: PushNotificationPreferences = { ...DEFAULT_PUSH_PREFERENCES };
    let testPushCalled = false;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        });

      if (url.endsWith("/api/state")) return json(statePayload);
      if (url.endsWith("/api/settings")) {
        return json({
          settings: DEFAULT_SETTINGS,
          products: DEFAULT_PRODUCTS,
          statuses: DEFAULT_STATUSES,
          email_mode: "simulated",
          smtp_from: "",
        });
      }
      if (url.endsWith("/api/push/config")) {
        return json({
          enabled: true,
          public_key: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
          preferences: prefs,
          subscriptions,
          subscriber_count: subscriptions.length,
        } satisfies PushConfigResponse);
      }
      if (url.endsWith("/api/push/subscribe") && method === "POST") {
        subscriptions = [
          {
            id: macId,
            device_label: "Mac · Chrome",
            created_at: "2026-12-28T08:00:00",
            last_seen_at: "2026-12-28T08:00:00",
            last_sent_at: null,
            preferences: { ...macPrefs },
          },
        ];
        return json({ ok: true, id: macId, subscriber_count: 1, preferences: { ...macPrefs } }, 201);
      }
      if (url.endsWith("/api/push/test") && method === "POST") {
        testPushCalled = true;
        return json({ sent: 1, failed: 0, removed: 0 });
      }
      if (url.endsWith(`/api/push/subscriptions/${macId}/preferences`) && method === "PUT") {
        macPrefs = JSON.parse(String(init?.body)) as PushNotificationPreferences;
        subscriptions = subscriptions.map((s) =>
          s.id === macId ? { ...s, preferences: { ...macPrefs } } : s,
        );
        return json(macPrefs);
      }
      return json({});
    }) as typeof fetch;

    render(<App />);

    // Open Manage menu -> click "התראות לנייד ולמחשב"
    await user.click(await screen.findByRole("button", { name: /ניהול והגדרות|תפריט/ }));
    await user.click(screen.getByRole("menuitem", { name: /התראות לנייד ולמחשב/ }));

    // Enable notifications on this device
    const enableBtn = await screen.findByRole("button", { name: /הפעל התראות במכשיר זה/ });
    await user.click(enableBtn);

    await waitFor(() => {
      expect(screen.getByText("פעיל במכשיר זה")).toBeTruthy();
    });
    expect(screen.getAllByText("Mac · Chrome").length).toBeGreaterThan(0);

    // Send test push
    await user.click(screen.getByRole("button", { name: /שלח התראת בדיקה/ }));
    await waitFor(() => {
      expect(testPushCalled).toBe(true);
    });

    // Toggle Sumit receipts switch off and save preferences for this device
    const sumitSwitch = screen.getByLabelText("קבלות ותשלומים מ-Sumit") as HTMLInputElement;
    expect(sumitSwitch.checked).toBe(true);
    await user.click(sumitSwitch);
    expect(sumitSwitch.checked).toBe(false);

    await user.click(screen.getByRole("button", { name: /שמור העדפות התראות/ }));
    await waitFor(() => {
      expect(macPrefs.sumit_receipts_enabled).toBe(false);
    });
  });

  it("edits notification preferences independently across multiple connected devices", async () => {
    const user = userEvent.setup();
    const macId = "a".repeat(64);
    const iphoneId = "b".repeat(64);
    const prefsByDevice: Record<string, PushNotificationPreferences> = {
      [macId]: {
        ...DEFAULT_PUSH_PREFERENCES,
        sumit_receipts_enabled: true,
        morning_digest_enabled: true,
      },
      [iphoneId]: {
        ...DEFAULT_PUSH_PREFERENCES,
        sumit_receipts_enabled: false,
        morning_digest_enabled: false,
      },
    };

    const currentSub = {
      endpoint: SAMPLE_ENDPOINT,
      options: { applicationServerKey: null },
      toJSON: () => SAMPLE_SUB_BODY,
      unsubscribe: async () => true,
    };
    const fakeReg = {
      pushManager: {
        getSubscription: vi.fn(async () => currentSub),
        subscribe: vi.fn(async () => currentSub),
      },
      addEventListener: vi.fn(),
    };
    Object.defineProperty(navigator, "serviceWorker", {
      value: {
        controller: null,
        register: vi.fn().mockResolvedValue(fakeReg),
        getRegistration: vi.fn().mockResolvedValue(fakeReg),
        ready: Promise.resolve(fakeReg),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
    Object.defineProperty(window, "PushManager", { value: function PushManager() {}, configurable: true });
    Object.defineProperty(window, "Notification", {
      value: {
        permission: "granted" as NotificationPermission,
        requestPermission: vi.fn(async () => "granted" as NotificationPermission),
      },
      configurable: true,
    });

    const statePayload: AppStateResponse = {
      customers: [],
      notifications: [],
      performances: [],
      config: {
        business_name: "הפקות מוזיקה",
        email_mode: "simulated",
        followup_days: 4,
        statuses: [{ key: "new", label: "חדש", sort_order: 0 }],
        products: { sing_along: { title: "שירה בציבור" } },
        push_enabled: true,
      },
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        });

      if (url.endsWith("/api/state")) return json(statePayload);
      if (url.endsWith("/api/settings")) {
        return json({
          settings: DEFAULT_SETTINGS,
          products: DEFAULT_PRODUCTS,
          statuses: DEFAULT_STATUSES,
          email_mode: "simulated",
          smtp_from: "",
        });
      }
      if (url.endsWith("/api/push/config")) {
        return json({
          enabled: true,
          public_key: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
          preferences: DEFAULT_PUSH_PREFERENCES,
          subscriptions: [
            {
              id: macId,
              device_label: "Mac · Chrome",
              created_at: "2026-12-28T08:00:00",
              last_seen_at: "2026-12-28T08:00:00",
              last_sent_at: null,
              preferences: { ...prefsByDevice[macId]! },
            },
            {
              id: iphoneId,
              device_label: "iPhone · Safari",
              created_at: "2026-12-28T07:00:00",
              last_seen_at: "2026-12-28T07:00:00",
              last_sent_at: null,
              preferences: { ...prefsByDevice[iphoneId]! },
            },
          ],
          subscriber_count: 2,
        } satisfies PushConfigResponse);
      }
      if (url.endsWith("/api/push/status") && method === "POST") {
        return json({ subscribed: true, id: macId });
      }
      const prefMatch = /\/api\/push\/subscriptions\/([a-f0-9]{64})\/preferences$/.exec(url);
      if (prefMatch && method === "PUT") {
        const id = prefMatch[1]!;
        prefsByDevice[id] = JSON.parse(String(init?.body)) as PushNotificationPreferences;
        return json(prefsByDevice[id]);
      }
      return json({});
    }) as typeof fetch;

    window.history.replaceState(null, "", "/?section=settings&stab=notifications");
    render(<App />);

    // Defaults to editing the current device (Mac · Chrome)
    const sumitSwitch = (await screen.findByLabelText("קבלות ותשלומים מ-Sumit")) as HTMLInputElement;
    const morningSwitch = screen.getByLabelText("תדריך בוקר יומי") as HTMLInputElement;
    expect(sumitSwitch.checked).toBe(true);
    expect(morningSwitch.checked).toBe(true);

    // Disable morning digest on Mac only and save
    await user.click(morningSwitch);
    await user.click(screen.getByRole("button", { name: /שמור העדפות התראות/ }));
    await waitFor(() => {
      expect(prefsByDevice[macId]!.morning_digest_enabled).toBe(false);
    });
    expect(prefsByDevice[iphoneId]!.sumit_receipts_enabled).toBe(false);

    // Switch to iPhone · Safari and enable Sumit receipts only on iPhone
    await user.click(screen.getByRole("button", { name: /הגדרות התראות עבור iPhone · Safari/ }));
    expect((screen.getByLabelText("קבלות ותשלומים מ-Sumit") as HTMLInputElement).checked).toBe(false);
    await user.click(screen.getByLabelText("קבלות ותשלומים מ-Sumit"));
    await user.click(screen.getByRole("button", { name: /שמור העדפות התראות/ }));

    await waitFor(() => {
      expect(prefsByDevice[iphoneId]!.sumit_receipts_enabled).toBe(true);
    });
    // Mac's independent preferences remain untouched
    expect(prefsByDevice[macId]!.morning_digest_enabled).toBe(false);
    expect(prefsByDevice[macId]!.sumit_receipts_enabled).toBe(true);
  });
});
