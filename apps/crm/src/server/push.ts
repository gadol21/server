import crypto from "node:crypto";
import * as webpush from "web-push";
import type {
  CalendarLessonImportRecord,
  Customer,
  NotificationKind,
  Performance,
  PushConfigResponse,
  PushNotificationCategory,
  PushNotificationPayload,
  PushNotificationPreferences,
  PushSubscriptionSummary,
  PushTestResponse,
  RuntimeConfig,
  SumitReceiptRecord,
} from "../shared/types.js";
import type { PushEnvConfig } from "./config.js";
import { ApiError, hashPushEndpoint, type StoredPushConfig, type StoredPushSubscription } from "./db.js";
import { DEFAULT_PUSH_PREFERENCES } from "./defaults.js";
import { computePendingPaymentReminders, resolveEventTitle } from "./messaging.js";
import { daysBetweenIso, localDateTimeParts, shiftIsoDate } from "./time.js";

/**
 * Allowlist of legitimate Web Push service hosts to prevent SSRF via arbitrary subscription endpoints.
 */
const ALLOWED_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "web.push.apple.com",
  "push.apple.com",
  "notify.windows.com",
  "wns.windows.com",
  "push.samsungosp.com",
  "push.opera.com",
] as const;

const CATCHUP_WINDOW_MINUTES = 240; // 4 hours catch-up window after scheduled time

export interface PushStorePort {
  readonly tz: string;
  getPushConfig(): Promise<StoredPushConfig | null>;
  ensurePushConfig(
    vapidPublicKey: string,
    vapidPrivateKey: string,
    vapidSubject: string,
  ): Promise<StoredPushConfig>;
  updatePushPreferences(
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences>;
  updatePushSubscriptionPreferences(
    id: string,
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences | null>;
  listPushSubscriptions(): Promise<StoredPushSubscription[]>;
  hasPushSubscription(endpoint: string): Promise<string | null>;
  upsertPushSubscription(input: {
    endpoint: string;
    p256dh: string;
    auth: string;
    user_agent: string;
    device_label: string;
    preferences?: PushNotificationPreferences;
  }): Promise<{ id: string; subscriber_count: number; preferences: PushNotificationPreferences }>;
  deletePushSubscriptionByEndpoint(endpoint: string): Promise<boolean>;
  deletePushSubscriptionById(id: string): Promise<boolean>;
  touchPushSubscriptionsSent(ids: readonly string[]): Promise<void>;
  claimPushDelivery(deliveryKey: string, category: string): Promise<boolean>;
  pruneOldPushDeliveries(cutoffIso: string): Promise<number>;
  loadRuntimeConfig(): Promise<RuntimeConfig>;
  listCustomers(): Promise<Customer[]>;
  listPerformances(filters?: {
    from?: string;
    to?: string;
    status?: "scheduled" | "completed" | "canceled";
    paymentStatus?: "unpaid" | "paid";
  }): Promise<Performance[]>;
  listSumitReceipts(status?: SumitReceiptRecord["status"]): Promise<SumitReceiptRecord[]>;
  listCalendarLessonImports(
    status?: CalendarLessonImportRecord["status"],
  ): Promise<CalendarLessonImportRecord[]>;
}

export interface WebPushSendTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface WebPushTransport {
  generateVAPIDKeys(): { publicKey: string; privateKey: string };
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(
    subscription: WebPushSendTarget,
    payload: string,
    options?: { TTL?: number; urgency?: "very-low" | "low" | "normal" | "high" },
  ): Promise<unknown>;
}

const defaultTransport: WebPushTransport = {
  generateVAPIDKeys: () => webpush.generateVAPIDKeys(),
  setVapidDetails: (subject, publicKey, privateKey) =>
    webpush.setVapidDetails(subject, publicKey, privateKey),
  sendNotification: (subscription, payload, options) =>
    webpush.sendNotification(subscription, payload, options),
};

export interface PushRealtimeEvent {
  kind: NotificationKind;
  title?: string;
  body: string;
  actionUrl?: string;
  tag?: string;
  dedupeKey?: string;
}

export function isValidPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

export function parseDeviceLabel(userAgent: string): string {
  const ua = userAgent.trim();
  if (!ua) return "דפדפן";

  let os = "מכשיר";
  if (/iPhone/i.test(ua)) os = "iPhone";
  else if (/iPad/i.test(ua)) os = "iPad";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "Mac";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Linux/i.test(ua)) os = "Linux";

  let browser = "";
  if (/EdgA?|EdgiOS/i.test(ua)) browser = "Edge";
  else if (/CriOS|Chrome/i.test(ua) && !/OPR|Opera/i.test(ua)) browser = "Chrome";
  else if (/FxiOS|Firefox/i.test(ua)) browser = "Firefox";
  else if (/Safari/i.test(ua) && !/Chrome|Chromium/i.test(ua)) browser = "Safari";

  return browser ? `${os} · ${browser}` : os;
}

export function parseTimeToMinutes(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) return null;
  return Number.parseInt(m[1]!, 10) * 60 + Number.parseInt(m[2]!, 10);
}

function formatLeadTimeHebrew(minutes: number): string {
  if (minutes <= 1) return "דקה";
  if (minutes === 60) return "שעה";
  if (minutes === 120) return "שעתיים";
  if (minutes === 90) return "שעה וחצי";
  if (minutes < 60) return `${minutes} דקות`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  if (rem === 0) return `${hours} שעות`;
  return `${hours} שעות ו-${rem} דקות`;
}

function summarizeListHebrew(items: readonly string[], maxShown = 3): string {
  const shown = items.slice(0, maxShown).join(", ");
  return items.length > maxShown ? `${shown} ועוד ${items.length - maxShown}` : shown;
}

function realtimeCategoryForKind(kind: NotificationKind): PushNotificationCategory | null {
  switch (kind) {
    case "sumit_review":
    case "sumit_refund":
    case "sumit_matched":
      return "sumit_receipts";
    case "calendar_lesson_review":
    case "calendar_warning":
    case "followup_manual":
    case "error":
      return "calendar_and_followups";
    case "followup_sent":
    case "calendar_sync":
    default:
      // Routine successful background syncs & sent follow-up emails stay in-app only to avoid noise.
      return null;
  }
}

function defaultTitleForKind(kind: NotificationKind): string {
  switch (kind) {
    case "sumit_review":
      return "קבלה מ-Sumit ממתינה לאישור";
    case "sumit_refund":
      return "זיכוי מ-Sumit לטיפול ידני";
    case "sumit_matched":
      return "התקבל תשלום מ-Sumit";
    case "calendar_lesson_review":
      return "אירוע חדש מיומן Google להשלמה";
    case "calendar_warning":
      return "אזהרת סנכרון יומן Google";
    case "followup_manual":
      return "תזכורת מעקב ידני";
    case "error":
      return "שגיאה במערכת CRM";
    default:
      return "התראה מ-CRM";
  }
}

function defaultUrlForKind(kind: NotificationKind): string {
  switch (kind) {
    case "sumit_review":
    case "sumit_refund":
      return "/?sumitReview=1";
    case "calendar_lesson_review":
      return "/?section=performances&calendarReview=1";
    case "calendar_warning":
      return "/?section=performances";
    default:
      return "/?view=today";
  }
}

function toSubscriptionSummary(sub: StoredPushSubscription): PushSubscriptionSummary {
  return {
    id: sub.id,
    device_label: sub.device_label || "מכשיר",
    created_at: sub.created_at,
    last_seen_at: sub.last_seen_at,
    last_sent_at: sub.last_sent_at,
    preferences: sub.preferences,
  };
}

function makeSubscriptionDeliveryKey(baseKey: string, subscriptionId: string): string {
  const suffix = `:s:${subscriptionId.slice(0, 16)}`;
  const maxBaseLen = 160 - suffix.length;
  if (baseKey.length <= maxBaseLen) {
    return `${baseKey}${suffix}`;
  }
  const digest = crypto.createHash("sha256").update(baseKey).digest("hex").slice(0, 16);
  return `${baseKey.slice(0, maxBaseLen - 17)}:${digest}${suffix}`;
}

export interface PushManagerOptions {
  store: PushStorePort;
  env: PushEnvConfig;
  transport?: WebPushTransport;
  now?: () => Date;
}

export class PushManager {
  private readonly store: PushStorePort;
  private readonly env: PushEnvConfig;
  private readonly transport: WebPushTransport;
  private readonly now: () => Date;
  private vapidPublicKey: string | null = null;
  private vapidPrivateKey: string | null = null;
  private vapidSubject: string | null = null;
  private initPromise: Promise<void> | null = null;
  private scheduledQueue: Promise<void> = Promise.resolve();
  private lastPruneDate = "";

  constructor({ store, env, transport, now }: PushManagerOptions) {
    this.store = store;
    this.env = env;
    this.transport = transport ?? defaultTransport;
    this.now = now ?? (() => new Date());
  }

  get enabled(): boolean {
    return Boolean(this.vapidPublicKey && this.vapidPrivateKey);
  }

  async init(): Promise<void> {
    if (this.vapidPublicKey && this.vapidPrivateKey) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.initializeVapid().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async initializeVapid(): Promise<void> {
    const hasEnvPair = Boolean(this.env.vapidPublicKey && this.env.vapidPrivateKey);
    const subject = this.env.vapidSubject || "mailto:crm@localhost";

    if (hasEnvPair) {
      await this.store.ensurePushConfig(
        this.env.vapidPublicKey,
        this.env.vapidPrivateKey,
        subject,
      );
      this.vapidPublicKey = this.env.vapidPublicKey;
      this.vapidPrivateKey = this.env.vapidPrivateKey;
      this.vapidSubject = subject;
    } else {
      let stored = await this.store.getPushConfig();
      if (!stored || !stored.vapid_public_key || !stored.vapid_private_key) {
        const generated = this.transport.generateVAPIDKeys();
        stored = await this.store.ensurePushConfig(
          generated.publicKey,
          generated.privateKey,
          subject,
        );
        console.log("[push] initialized persistent VAPID keypair in database");
      }
      this.vapidPublicKey = stored.vapid_public_key;
      this.vapidPrivateKey = stored.vapid_private_key;
      this.vapidSubject = stored.vapid_subject || subject;
    }

    this.transport.setVapidDetails(
      this.vapidSubject!,
      this.vapidPublicKey!,
      this.vapidPrivateKey!,
    );
  }

  async getConfig(): Promise<PushConfigResponse> {
    await this.init();
    const [stored, subs] = await Promise.all([
      this.store.getPushConfig(),
      this.store.listPushSubscriptions(),
    ]);
    return {
      enabled: this.enabled,
      public_key: this.vapidPublicKey,
      preferences: stored?.preferences ?? { ...DEFAULT_PUSH_PREFERENCES },
      subscriptions: subs.map(toSubscriptionSummary),
      subscriber_count: subs.length,
    };
  }

  async getPreferences(): Promise<PushNotificationPreferences> {
    await this.init();
    const stored = await this.store.getPushConfig();
    return stored?.preferences ?? { ...DEFAULT_PUSH_PREFERENCES };
  }

  async updatePreferences(
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences> {
    await this.init();
    const saved = await this.store.updatePushPreferences(preferences);
    console.log(
      `[push] default preferences updated: morning=${saved.morning_digest_enabled ? saved.morning_digest_time : "off"} event=${saved.upcoming_event_enabled ? `${saved.upcoming_event_lead_minutes}m` : "off"} payments=${saved.payment_reminders_enabled ? saved.payment_reminders_time : "off"} sumit=${saved.sumit_receipts_enabled} cal=${saved.calendar_and_followups_enabled}`,
    );
    return saved;
  }

  async updateSubscriptionPreferences(
    id: string,
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences> {
    await this.init();
    const saved = await this.store.updatePushSubscriptionPreferences(id, preferences);
    if (!saved) {
      throw new ApiError("המכשיר לא נמצא ברשימת ההתראות", 404);
    }
    console.log(
      `[push] device preferences updated id=${id.slice(0, 8)}: morning=${saved.morning_digest_enabled ? saved.morning_digest_time : "off"} event=${saved.upcoming_event_enabled ? `${saved.upcoming_event_lead_minutes}m` : "off"} payments=${saved.payment_reminders_enabled ? saved.payment_reminders_time : "off"} sumit=${saved.sumit_receipts_enabled} cal=${saved.calendar_and_followups_enabled}`,
    );
    return saved;
  }

  async updateSubscriptionPreferencesByEndpoint(
    endpoint: string,
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences> {
    return this.updateSubscriptionPreferences(hashPushEndpoint(endpoint), preferences);
  }

  async subscribe(
    subscription: {
      endpoint: string;
      keys: { p256dh: string; auth: string };
      preferences?: PushNotificationPreferences;
    },
    userAgent: string,
  ): Promise<{ id: string; subscriber_count: number; preferences: PushNotificationPreferences }> {
    await this.init();
    if (!isValidPushEndpoint(subscription.endpoint)) {
      throw new ApiError("כתובת שירות ההתראות אינה נתמכת או אינה מאובטחת", 400);
    }
    const deviceLabel = parseDeviceLabel(userAgent);
    const result = await this.store.upsertPushSubscription({
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      user_agent: userAgent,
      device_label: deviceLabel,
      preferences: subscription.preferences,
    });
    console.log(
      `[push] subscribed device="${deviceLabel}" total=${result.subscriber_count}`,
    );
    return result;
  }

  async getSubscriptionStatus(endpoint: string): Promise<{ subscribed: boolean; id: string | null }> {
    await this.init();
    const id = await this.store.hasPushSubscription(endpoint);
    return { subscribed: Boolean(id), id };
  }

  async unsubscribe(params: { endpoint?: string; id?: string }): Promise<{ removed: boolean }> {
    await this.init();
    const removed = params.id
      ? await this.store.deletePushSubscriptionById(params.id)
      : params.endpoint
        ? await this.store.deletePushSubscriptionByEndpoint(params.endpoint)
        : false;
    if (removed) {
      console.log("[push] unsubscribed device");
    }
    return { removed };
  }

  async sendToSubscriptions(
    subscriptions: readonly StoredPushSubscription[],
    payload: PushNotificationPayload,
    options?: { ttlSeconds?: number; urgency?: "very-low" | "low" | "normal" | "high" },
  ): Promise<PushTestResponse> {
    await this.init();
    if (subscriptions.length === 0) {
      return { sent: 0, failed: 0, removed: 0 };
    }

    const body = JSON.stringify(payload);
    const deliveredIds: string[] = [];
    const deadIds: string[] = [];
    let failed = 0;

    await Promise.all(
      subscriptions.map(async (sub) => {
        try {
          await this.transport.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            body,
            {
              TTL: options?.ttlSeconds ?? 4 * 60 * 60,
              urgency: options?.urgency ?? "high",
            },
          );
          deliveredIds.push(sub.id);
        } catch (err) {
          const statusCode =
            err && typeof err === "object" && "statusCode" in err
              ? Number((err as { statusCode?: unknown }).statusCode)
              : undefined;
          if (statusCode === 404 || statusCode === 410) {
            deadIds.push(sub.id);
          } else {
            failed += 1;
            let host = "unknown";
            try {
              host = new URL(sub.endpoint).hostname;
            } catch {
              // ignore
            }
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(
              `[push] delivery failed host=${host} status=${statusCode ?? "n/a"}: ${msg}`,
            );
          }
        }
      }),
    );

    if (deliveredIds.length > 0) {
      await this.store.touchPushSubscriptionsSent(deliveredIds).catch((err) => {
        console.warn("[push] failed to update last_sent_at:", err instanceof Error ? err.message : err);
      });
    }
    for (const id of deadIds) {
      await this.store.deletePushSubscriptionById(id).catch(() => {});
    }

    console.log(
      `[push] sent category=${payload.category} tag=${payload.tag} sent=${deliveredIds.length} failed=${failed} removed=${deadIds.length}`,
    );

    return {
      sent: deliveredIds.length,
      failed,
      removed: deadIds.length,
    };
  }

  async sendToAll(
    payload: PushNotificationPayload,
    options?: { ttlSeconds?: number; urgency?: "very-low" | "low" | "normal" | "high" },
  ): Promise<PushTestResponse> {
    const subs = await this.store.listPushSubscriptions();
    return this.sendToSubscriptions(subs, payload, options);
  }

  async sendTestPush(endpoint?: string): Promise<PushTestResponse> {
    await this.init();
    const allSubs = await this.store.listPushSubscriptions();
    const targets = endpoint
      ? allSubs.filter((s) => s.id === hashPushEndpoint(endpoint))
      : allSubs;
    if (targets.length === 0) {
      throw new ApiError("אין מכשירים רשומים להתראות. הפעילי התראות במכשיר זה קודם.", 400);
    }
    return this.sendToSubscriptions(
      targets,
      {
        title: "התראות CRM פעילות ✓",
        body: "הכול מוגדר! תקבלי כאן תדריך בוקר, תזכורות לפני אירועים, קבלות ומעקבים.",
        url: "/?section=settings&stab=notifications",
        tag: "crm-push-test",
        renotify: true,
        category: "test",
      },
      { ttlSeconds: 300, urgency: "high" },
    );
  }

  private async filterClaimedSubscriptions(
    subs: readonly StoredPushSubscription[],
    baseDeliveryKey: string,
    category: PushNotificationCategory,
  ): Promise<StoredPushSubscription[]> {
    const claimed: StoredPushSubscription[] = [];
    for (const sub of subs) {
      const deliveryKey = makeSubscriptionDeliveryKey(baseDeliveryKey, sub.id);
      const ok = await this.store.claimPushDelivery(deliveryKey, category);
      if (ok) {
        claimed.push(sub);
      }
    }
    return claimed;
  }

  async handleRealtimeEvent(event: PushRealtimeEvent): Promise<boolean> {
    try {
      await this.init();
      const category = realtimeCategoryForKind(event.kind);
      if (!category) return false;

      const subs = await this.store.listPushSubscriptions();
      const eligibleSubs = subs.filter((sub) =>
        category === "sumit_receipts"
          ? sub.preferences.sumit_receipts_enabled
          : sub.preferences.calendar_and_followups_enabled,
      );
      if (eligibleSubs.length === 0) return false;

      const { date } = localDateTimeParts(this.now(), this.store.tz);
      const dedupeKey =
        event.dedupeKey ||
        `rt:${event.kind}:${date}:${crypto.createHash("sha256").update(event.body).digest("hex").slice(0, 16)}`;

      const targetSubs = await this.filterClaimedSubscriptions(eligibleSubs, dedupeKey, category);
      if (targetSubs.length === 0) return false;

      const payload: PushNotificationPayload = {
        title: event.title?.trim() || defaultTitleForKind(event.kind),
        body: event.body.trim().slice(0, 220),
        url: event.actionUrl || defaultUrlForKind(event.kind),
        tag: event.tag || `crm-${event.kind}`,
        renotify: true,
        category,
      };

      const res = await this.sendToSubscriptions(targetSubs, payload);
      return res.sent > 0;
    } catch (err) {
      console.warn(
        `[push] realtime dispatch failed kind=${event.kind}:`,
        err instanceof Error ? err.message : err,
      );
      return false;
    }
  }

  /** Serialized entry point called from the 60s scheduler sweep. */
  runScheduledChecks(now = this.now()): Promise<void> {
    this.scheduledQueue = this.scheduledQueue
      .then(() => this.executeScheduledChecks(now))
      .catch((err) => {
        console.warn(
          "[push] scheduled check failed:",
          err instanceof Error ? err.message : err,
        );
      });
    return this.scheduledQueue;
  }

  private async executeScheduledChecks(now: Date): Promise<void> {
    await this.init();
    const subs = await this.store.listPushSubscriptions();
    if (subs.length === 0) return;

    const { date: today, minutesOfDay } = localDateTimeParts(now, this.store.tz);

    const morningDigestDueSubs = subs.filter((sub) => {
      if (!sub.preferences.morning_digest_enabled) return false;
      const targetMin = parseTimeToMinutes(sub.preferences.morning_digest_time);
      return (
        targetMin !== null &&
        minutesOfDay >= targetMin &&
        minutesOfDay < targetMin + CATCHUP_WINDOW_MINUTES
      );
    });

    const upcomingEventSubs = subs.filter((sub) => sub.preferences.upcoming_event_enabled);

    const paymentRemindersDueSubs = subs.filter((sub) => {
      if (!sub.preferences.payment_reminders_enabled) return false;
      const targetMin = parseTimeToMinutes(sub.preferences.payment_reminders_time);
      return (
        targetMin !== null &&
        minutesOfDay >= targetMin &&
        minutesOfDay < targetMin + CATCHUP_WINDOW_MINUTES
      );
    });

    if (
      morningDigestDueSubs.length > 0 ||
      upcomingEventSubs.length > 0 ||
      paymentRemindersDueSubs.length > 0
    ) {
      const cfg = await this.store.loadRuntimeConfig();

      // 1. Morning Digest (once per day per device, silent if nothing actionable today)
      if (morningDigestDueSubs.length > 0) {
        await this.maybeSendMorningDigest(today, cfg, morningDigestDueSubs);
      }

      // 2. Upcoming Event Reminders (N minutes before scheduled performance or lesson, per device)
      if (upcomingEventSubs.length > 0) {
        await this.maybeSendUpcomingEventReminders(today, minutesOfDay, cfg, upcomingEventSubs);
      }

      // 3. Daily Payment Reminders Summary (once per day per device at configured time)
      if (paymentRemindersDueSubs.length > 0) {
        await this.maybeSendPaymentRemindersSummary(today, cfg, paymentRemindersDueSubs);
      }
    }

    // Daily housekeeping: prune delivery keys older than 90 days.
    if (this.lastPruneDate !== today) {
      this.lastPruneDate = today;
      const cutoff = `${shiftIsoDate(today, -90)}T00:00:00`;
      await this.store.pruneOldPushDeliveries(cutoff).catch(() => {});
    }
  }

  private async maybeSendMorningDigest(
    today: string,
    cfg: RuntimeConfig,
    subs: readonly StoredPushSubscription[],
  ): Promise<void> {
    const [customers, performances, sumitPending, sumitRefunds, calPending] = await Promise.all([
      this.store.listCustomers(),
      this.store.listPerformances(),
      this.store.listSumitReceipts("pending_review"),
      this.store.listSumitReceipts("refund_notice"),
      this.store.listCalendarLessonImports("pending_review"),
    ]);

    const todayEvents = performances
      .filter((p) => p.status === "scheduled" && p.event_date === today)
      .sort((a, b) => (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99"));

    const dueCalls = customers.filter(
      (c) => c.status !== "irrelevant" && Boolean(c.next_contact_date) && c.next_contact_date! <= today,
    );

    const paymentReminders = computePendingPaymentReminders(performances, cfg, today);
    const pendingSumitCount = sumitPending.length + sumitRefunds.length;
    const pendingCalCount = calPending.length;

    const parts: string[] = [];
    if (todayEvents.length > 0) {
      const first = todayEvents[0]!;
      const firstTime = first.event_time ? ` (ראשון ב-${first.event_time})` : "";
      parts.push(
        todayEvents.length === 1
          ? `אירוע אחד היום: ${resolveEventTitle(first, cfg)} · ${first.customer_name}${first.event_time ? ` (${first.event_time})` : ""}`
          : `${todayEvents.length} אירועים היום${firstTime}`,
      );
    }
    if (dueCalls.length > 0) {
      parts.push(dueCalls.length === 1 ? `שיחת מעקב אחת להיום (${dueCalls[0]!.full_name})` : `${dueCalls.length} שיחות מעקב להיום`);
    }
    if (paymentReminders.length > 0) {
      parts.push(
        paymentReminders.length === 1
          ? "תזכורת תשלום אחת ממתינה"
          : `${paymentReminders.length} תזכורות תשלום ממתינות`,
      );
    }
    if (pendingSumitCount > 0) {
      parts.push(
        pendingSumitCount === 1
          ? "קבלה אחת מ-Sumit לאישור"
          : `${pendingSumitCount} קבלות Sumit לאישור`,
      );
    }
    if (pendingCalCount > 0) {
      parts.push(
        pendingCalCount === 1
          ? "אירוע אחד מיומן Google להשלמה"
          : `${pendingCalCount} אירועים מיומן Google להשלמה`,
      );
    }

    if (parts.length === 0) return;

    const targetSubs = await this.filterClaimedSubscriptions(
      subs,
      `morning_digest:${today}`,
      "morning_digest",
    );
    if (targetSubs.length === 0) return;

    const url =
      dueCalls.length === 0 && paymentReminders.length === 0 && todayEvents.length > 0
        ? "/?section=performances"
        : "/?view=today";

    await this.sendToSubscriptions(targetSubs, {
      title: "בוקר טוב · סדר היום ב-CRM",
      body: parts.join(" · "),
      url,
      tag: "crm-morning-digest",
      renotify: true,
      category: "morning_digest",
    });
  }

  private async maybeSendUpcomingEventReminders(
    today: string,
    minutesOfDay: number,
    cfg: RuntimeConfig,
    subs: readonly StoredPushSubscription[],
  ): Promise<void> {
    const tomorrow = shiftIsoDate(today, 1);
    const events = await this.store.listPerformances({
      from: today,
      to: tomorrow,
      status: "scheduled",
    });
    if (events.length === 0) return;

    const subsByLead = new Map<number, StoredPushSubscription[]>();
    for (const sub of subs) {
      const lead = sub.preferences.upcoming_event_lead_minutes;
      const group = subsByLead.get(lead);
      if (group) {
        group.push(sub);
      } else {
        subsByLead.set(lead, [sub]);
      }
    }

    for (const [leadMinutes, groupSubs] of subsByLead.entries()) {
      for (const perf of events) {
        if (!perf.event_time) continue;
        const eventMin = parseTimeToMinutes(perf.event_time);
        if (eventMin === null) continue;

        const dayOffset = daysBetweenIso(today, perf.event_date);
        const minutesUntil = dayOffset * 1440 + eventMin - minutesOfDay;
        if (minutesUntil <= 0 || minutesUntil > leadMinutes) continue;

        const baseKey = `event_reminder:${perf.id}:${perf.event_date}T${perf.event_time}:${leadMinutes}`;
        const targetSubs = await this.filterClaimedSubscriptions(
          groupSubs,
          baseKey,
          "upcoming_event",
        );
        if (targetSubs.length === 0) continue;

        const eventTitle = resolveEventTitle(perf, cfg);
        const roundedMinutes = Math.max(1, Math.round(minutesUntil));
        const leadLabel =
          Math.abs(roundedMinutes - leadMinutes) <= 5
            ? formatLeadTimeHebrew(leadMinutes)
            : formatLeadTimeHebrew(roundedMinutes);

        const details: string[] = [perf.event_time, perf.customer_name];
        if (perf.location.trim()) {
          details.push(perf.location.trim());
        }
        if (perf.payment_status === "partially_paid") {
          details.push("שולם חלקית");
        } else if ((perf.payment_status ?? "unpaid") === "unpaid" && (perf.price_ils ?? 0) > 0) {
          details.push("טרם שולם");
        }

        await this.sendToSubscriptions(
          targetSubs,
          {
            title: `בעוד ${leadLabel}: ${eventTitle}`,
            body: details.join(" · "),
            url: `/?customer=${perf.customer_id}`,
            tag: `crm-event-${perf.id}`,
            renotify: true,
            category: "upcoming_event",
          },
          { ttlSeconds: Math.max(300, minutesUntil * 60), urgency: "high" },
        );
      }
    }
  }

  private async maybeSendPaymentRemindersSummary(
    today: string,
    cfg: RuntimeConfig,
    subs: readonly StoredPushSubscription[],
  ): Promise<void> {
    const unpaid = await this.store.listPerformances({ paymentStatus: "unpaid" });
    const reminders = computePendingPaymentReminders(unpaid, cfg, today);
    if (reminders.length === 0) return;

    const targetSubs = await this.filterClaimedSubscriptions(
      subs,
      `payment_reminders:${today}`,
      "payment_reminders",
    );
    if (targetSubs.length === 0) return;

    const names = reminders.map((item) => {
      const phaseNote = item.phase === "before" ? "מחר" : "עבר";
      return `${item.customer_name} (${phaseNote})`;
    });

    const title =
      reminders.length === 1
        ? `תזכורת תשלום ממתינה: ${reminders[0]!.customer_name}`
        : `${reminders.length} תזכורות תשלום ממתינות`;

    await this.sendToSubscriptions(targetSubs, {
      title,
      body: `לשליחה בוואטסאפ: ${summarizeListHebrew(names, 3)}`,
      url: "/?view=today",
      tag: "crm-payment-reminders",
      renotify: true,
      category: "payment_reminders",
    });
  }
}
