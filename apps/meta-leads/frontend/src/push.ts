import * as api from "./api";
import { urlBase64ToUint8Array } from "./format";
import { t } from "./strings";
import type { AppConfig } from "./types";

export type PushState = "disabled" | "unsupported" | "add-to-home-screen" | "denied" | "unsubscribed" | "subscribed";
export type SubscribeResult = "subscribed" | "denied" | "unavailable";
export type TestNotificationResult = "sent" | "renewed" | "denied" | "not_subscribed";

export interface PushSubscriptionLike {
  endpoint: string;
  options?: { applicationServerKey?: ArrayBuffer | null };
  toJSON(): PushSubscriptionJSON;
  unsubscribe(): Promise<boolean>;
}

export interface PushEnv {
  supported(): boolean;
  isIos(): boolean;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  getSubscription(): Promise<PushSubscriptionLike | null>;
  subscribe(vapidPublicKey: string): Promise<PushSubscriptionLike>;
  checkSubscription(endpoint: string): Promise<boolean>;
  saveSubscription(sub: PushSubscriptionJSON): Promise<unknown>;
  deleteSubscription(endpoint: string): Promise<unknown>;
  testSubscription(endpoint: string): Promise<unknown>;
}

const browserSupported = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

const defaultEnv: PushEnv = {
  supported: browserSupported,
  isIos: () => typeof navigator !== "undefined" && /iPhone|iPad/.test(navigator.userAgent),
  permission: () => Notification.permission,
  requestPermission: () => Notification.requestPermission(),
  async getSubscription() {
    if (!browserSupported()) return null;
    const reg = await navigator.serviceWorker.ready;
    return reg.pushManager.getSubscription();
  },
  async subscribe(vapidPublicKey: string) {
    const reg = await navigator.serviceWorker.ready;
    return reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
    });
  },
  checkSubscription: (endpoint) => api.checkSubscription(endpoint),
  saveSubscription: (sub) => api.saveSubscription(sub),
  deleteSubscription: (endpoint) => api.deleteSubscription(endpoint),
  testSubscription: (endpoint) => api.testSubscription(endpoint),
};

export function applicationServerKeyMatches(
  subKey: ArrayBuffer | null | undefined,
  vapidPublicKey: string | null | undefined,
): boolean {
  if (!subKey || !vapidPublicKey) return true;
  try {
    const expected = urlBase64ToUint8Array(vapidPublicKey);
    const actual = new Uint8Array(subKey);
    if (actual.length !== expected.length) return false;
    return actual.every((b, i) => b === expected[i]);
  } catch {
    return false;
  }
}

async function renewSubscription(
  stale: PushSubscriptionLike,
  vapidPublicKey: string,
  env: PushEnv,
): Promise<PushSubscriptionLike> {
  await stale.unsubscribe().catch(() => false);
  const fresh = await env.subscribe(vapidPublicKey);
  await env.saveSubscription(fresh.toJSON());
  return fresh;
}

/**
 * Checks this device's push state against the server and automatically renews a
 * local subscription if the server pruned it (e.g. 410 Gone) or VAPID keys changed.
 */
export async function syncPushState(config: AppConfig, env: PushEnv = defaultEnv): Promise<PushState> {
  if (!config.pushEnabled) return "disabled";
  if (!env.supported()) return env.isIos() ? "add-to-home-screen" : "unsupported";
  if (env.permission() === "denied") return "denied";

  const sub = await env.getSubscription();
  if (!sub) return "unsubscribed";

  const keyMatches = applicationServerKeyMatches(sub.options?.applicationServerKey, config.vapidPublicKey);
  if (keyMatches) {
    let registered: boolean;
    try {
      registered = await env.checkSubscription(sub.endpoint);
    } catch {
      // Transient network or session error: keep the local subscription intact.
      return "subscribed";
    }
    if (registered) return "subscribed";
  }

  if (env.permission() === "granted" && config.vapidPublicKey) {
    try {
      await renewSubscription(sub, config.vapidPublicKey, env);
      return "subscribed";
    } catch {
      return "unsubscribed";
    }
  }
  return "unsubscribed";
}

/** Updates the header notification button (and optional menu test button) to match this device's state. */
export async function updateNotifyButton(
  btn: HTMLButtonElement,
  config: AppConfig,
  testBtn?: HTMLButtonElement | null,
  env: PushEnv = defaultEnv,
): Promise<PushState> {
  const state = await syncPushState(config, env);
  btn.dataset.state = state;
  btn.classList.toggle("chip-warn", state === "denied");

  if (state === "disabled" || state === "subscribed") {
    btn.hidden = true;
    btn.disabled = false;
  } else if (state === "add-to-home-screen") {
    btn.hidden = false;
    btn.disabled = true;
    btn.textContent = t.notifications.addToHomeScreen;
  } else if (state === "unsupported") {
    btn.hidden = false;
    btn.disabled = true;
    btn.textContent = t.notifications.unsupported;
  } else if (state === "denied") {
    btn.hidden = false;
    btn.disabled = false;
    btn.textContent = t.notifications.blocked;
  } else {
    btn.hidden = false;
    btn.disabled = false;
    btn.textContent = t.notifications.enable;
  }

  if (testBtn) {
    testBtn.hidden =
      !config.pushEnabled || state === "disabled" || state === "unsupported" || state === "add-to-home-screen";
  }
  return state;
}

export async function subscribe(config: AppConfig, env: PushEnv = defaultEnv): Promise<SubscribeResult> {
  if (!config.vapidPublicKey) return "unavailable";
  if (env.permission() === "denied") return "denied";
  if ((await env.requestPermission()) !== "granted") return "denied";
  const existing = await env.getSubscription();
  if (existing) await existing.unsubscribe().catch(() => false);
  const sub = await env.subscribe(config.vapidPublicKey);
  await env.saveSubscription(sub.toJSON());
  return "subscribed";
}

/** Returns false when this device wasn't subscribed. */
export async function unsubscribe(env: PushEnv = defaultEnv): Promise<boolean> {
  const sub = await env.getSubscription();
  if (!sub) return false;
  await env.deleteSubscription(sub.endpoint);
  await sub.unsubscribe();
  return true;
}

/** Sends a test push to this device only, automatically renewing if the server reports it expired. */
export async function sendTestNotification(
  config: AppConfig,
  env: PushEnv = defaultEnv,
): Promise<TestNotificationResult> {
  if (!env.supported()) return "not_subscribed";
  if (env.permission() === "denied") return "denied";
  const sub = await env.getSubscription();
  if (!sub) return "not_subscribed";

  try {
    await env.testSubscription(sub.endpoint);
    return "sent";
  } catch (err) {
    const expired =
      err instanceof api.ApiError &&
      (err.status === 404 || err.status === 410 || err.code === "not_registered" || err.code === "expired");
    if (expired && config.vapidPublicKey && env.permission() === "granted") {
      const fresh = await renewSubscription(sub, config.vapidPublicKey, env);
      await env.testSubscription(fresh.endpoint);
      return "renewed";
    }
    throw err;
  }
}
