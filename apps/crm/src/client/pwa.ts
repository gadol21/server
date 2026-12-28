import { useCallback, useEffect, useState } from "react";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

export type InstallGuideMode = "ios" | "desktop";
export type StartupShortcutAction = "new-customer" | "new-performance" | null;

export interface NewCustomerDraft {
  full_name?: string;
  phone?: string;
  email?: string;
  city?: string;
  address?: string;
  organization?: string;
  role?: string;
  notes?: string;
  tags?: string;
  products?: string[];
  vocal_student?: boolean;
}

const INSTALL_DISMISSED_KEY = "crm-pwa-install-dismissed";

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(display-mode: standalone)").matches;
  }
  return false;
}

export function isIosDevice(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints ?? 0 : 0,
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1;
}

/** Build a URL that bypasses the service worker so an auth proxy (Cloudflare Access) can sign in again. */
export function reauthUrl(href: string): string {
  const url = new URL(href);
  url.searchParams.set("reauth", "1");
  return url.href;
}

export function reauthenticate(): void {
  if (typeof window === "undefined") return;
  window.location.assign(reauthUrl(window.location.href));
}

function readDraftString(params: URLSearchParams, key: string, maxLen: number): string | undefined {
  const raw = params.get(key);
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

const DRAFT_QUERY_KEYS = [
  "full_name",
  "name",
  "phone",
  "email",
  "city",
  "address",
  "organization",
  "role",
  "notes",
  "tags",
  "products",
  "vocal_student",
] as const;

/** Extract transient PWA launch params (?action=..., ?reauth=1, and new-customer prefill params) and return the cleaned query string. */
export function parseStartupParams(search: string): {
  action: StartupShortcutAction;
  cleanedSearch: string;
  hadTransientParam: boolean;
  customerDraft?: NewCustomerDraft;
} {
  const params = new URLSearchParams(search);
  const rawAction = params.get("action");
  const action: StartupShortcutAction =
    rawAction === "new-customer" || rawAction === "new-performance" ? rawAction : null;
  let hadTransientParam = false;
  if (params.has("action")) {
    params.delete("action");
    hadTransientParam = true;
  }
  if (params.has("reauth")) {
    params.delete("reauth");
    hadTransientParam = true;
  }

  let customerDraft: NewCustomerDraft | undefined;
  if (action === "new-customer") {
    const draft: NewCustomerDraft = {};
    const fullName =
      readDraftString(params, "full_name", 200) ?? readDraftString(params, "name", 200);
    const phone = readDraftString(params, "phone", 60);
    const email = readDraftString(params, "email", 200);
    const city = readDraftString(params, "city", 120);
    const address = readDraftString(params, "address", 200);
    const organization = readDraftString(params, "organization", 200);
    const role = readDraftString(params, "role", 120);
    const notes = readDraftString(params, "notes", 4000);
    const tags = readDraftString(params, "tags", 200);
    const rawProducts = params.get("products");
    const products = rawProducts
      ? Array.from(
          new Set(
            rawProducts
              .split(",")
              .map((k) => k.trim())
              .filter((k) => k.length > 0 && k.length <= 64),
          ),
        )
      : [];
    const rawVocal = params.get("vocal_student")?.trim().toLowerCase();
    const vocalStudent = rawVocal === "1" || rawVocal === "true";

    if (fullName) draft.full_name = fullName;
    if (phone) draft.phone = phone;
    if (email) draft.email = email;
    if (city) draft.city = city;
    if (address) draft.address = address;
    if (organization) draft.organization = organization;
    if (role) draft.role = role;
    if (notes) draft.notes = notes;
    if (tags) draft.tags = tags;
    if (products.length > 0) draft.products = products;
    if (vocalStudent) draft.vocal_student = true;

    for (const key of DRAFT_QUERY_KEYS) {
      if (params.has(key)) {
        params.delete(key);
        hadTransientParam = true;
      }
    }

    if (Object.keys(draft).length > 0) {
      customerDraft = draft;
    }
  }

  const qs = params.toString();
  return {
    action,
    cleanedSearch: qs ? `?${qs}` : "",
    hadTransientParam,
    ...(customerDraft ? { customerDraft } : {}),
  };
}

function readInstallDismissed(): boolean {
  try {
    return window.localStorage.getItem(INSTALL_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeInstallDismissed(dismissed: boolean): void {
  try {
    if (dismissed) {
      window.localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
    } else {
      window.localStorage.removeItem(INSTALL_DISMISSED_KEY);
    }
  } catch {
    // Ignore storage errors in restricted browsing modes
  }
}

export interface ServiceWorkerCallbacks {
  onUpdateAvailable?: () => void;
  onAuthRequired?: () => void;
  onPushNavigate?: (url: string) => void;
}

export function registerServiceWorker(callbacks: ServiceWorkerCallbacks = {}): () => void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return () => {};
  }

  let disposed = false;
  const sw = navigator.serviceWorker;
  let hadController = Boolean(sw.controller);

  const onMessage = (event: MessageEvent) => {
    if (disposed) return;
    const data = event.data as { type?: string; url?: unknown } | null | undefined;
    if (data?.type === "shell-updated") {
      callbacks.onUpdateAvailable?.();
    } else if (data?.type === "auth-required") {
      callbacks.onAuthRequired?.();
    } else if (data?.type === "push-navigate" && typeof data.url === "string" && data.url) {
      callbacks.onPushNavigate?.(data.url);
    }
  };

  const onControllerChange = () => {
    if (disposed) return;
    if (hadController) {
      callbacks.onUpdateAvailable?.();
    } else {
      hadController = true;
    }
  };

  sw.addEventListener("message", onMessage);
  sw.addEventListener("controllerchange", onControllerChange);

  const register = () => {
    if (disposed) return;
    void sw
      .register("/sw.js", { updateViaCache: "none" })
      .then((reg) => {
        if (disposed) return;
        if (reg.waiting && sw.controller) {
          callbacks.onUpdateAvailable?.();
        }
        reg.addEventListener("updatefound", () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (disposed) return;
            if (installing.state === "installed" && sw.controller) {
              callbacks.onUpdateAvailable?.();
            }
          });
        });
      })
      .catch(() => {
        // Registration may fail in non-secure contexts or dev environments without HTTPS
      });
  };

  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }

  return () => {
    disposed = true;
    window.removeEventListener("load", register);
    sw.removeEventListener("message", onMessage);
    sw.removeEventListener("controllerchange", onControllerChange);
  };
}

export interface LaunchParamsLike {
  readonly targetURL?: string | null;
}

export interface LaunchQueueLike {
  setConsumer(consumer: (launchParams: LaunchParamsLike) => void): void;
}

interface OriginLike {
  isSameOrigin(other: OriginLike): boolean;
}

interface OriginConstructorLike {
  from(value: unknown): OriginLike;
}

/**
 * Parses `rawUrl` against `currentOrigin` and returns the URL only when it is same-origin
 * (rejecting invalid URLs, opaque origins, and cross-origin targets).
 */
export function parseSameOriginUrl(
  rawUrl: string,
  currentOrigin = typeof window !== "undefined" ? window.location.origin : "",
): URL | null {
  if (!rawUrl || !currentOrigin) return null;
  try {
    const parsed = new URL(rawUrl, currentOrigin);
    const originCtor = (globalThis as { Origin?: OriginConstructorLike }).Origin;
    if (originCtor && typeof originCtor.from === "function") {
      return originCtor.from(parsed).isSameOrigin(originCtor.from(currentOrigin)) ? parsed : null;
    }
    const base = new URL(currentOrigin);
    return parsed.origin !== "null" && parsed.origin === base.origin ? parsed : null;
  } catch {
    return null;
  }
}

const INITIAL_LAUNCH_DEDUPE_WINDOW_MS = 1_500;

/**
 * Subscribes to the Web App Launch Handler API (`window.launchQueue`) so captured links and
 * shortcuts focus and reuse an already-open PWA window instead of opening duplicate windows.
 * Skips a single initial launch matching `initialHref` during startup so cold starts are not
 * processed twice.
 */
export function registerLaunchQueueConsumer(
  onLaunchUrl: (url: string) => void,
  initialHref?: string,
): () => void {
  if (typeof window === "undefined") return () => {};
  const win = window as Window & { launchQueue?: LaunchQueueLike };
  const queue = win.launchQueue;
  if (!queue || typeof queue.setConsumer !== "function") {
    return () => {};
  }

  let disposed = false;
  const registeredAt = Date.now();
  let pendingInitialHref = initialHref ?? null;

  queue.setConsumer((launchParams) => {
    if (disposed) return;
    const targetUrl =
      typeof launchParams?.targetURL === "string" ? launchParams.targetURL.trim() : "";
    if (!targetUrl) return;
    if (pendingInitialHref !== null) {
      const initial = pendingInitialHref;
      pendingInitialHref = null;
      if (targetUrl === initial && Date.now() - registeredAt < INITIAL_LAUNCH_DEDUPE_WINDOW_MS) {
        return;
      }
    }
    onLaunchUrl(targetUrl);
  });

  return () => {
    disposed = true;
  };
}

export interface PwaInstallState {
  isInstalled: boolean;
  canPromptInstall: boolean;
  bannerVisible: boolean;
  installGuideMode: InstallGuideMode;
  promptInstall: () => Promise<"accepted" | "dismissed" | "unavailable">;
  dismissBanner: () => void;
}

export function usePwaInstall(onInstalled?: () => void): PwaInstallState {
  const [isInstalled, setIsInstalled] = useState<boolean>(() => isStandaloneMode());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState<boolean>(() =>
    typeof window !== "undefined" ? readInstallDismissed() : false,
  );
  const [installGuideMode] = useState<InstallGuideMode>(() =>
    isIosDevice() ? "ios" : "desktop",
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsInstalled(true);
      writeInstallDismissed(false);
      onInstalled?.();
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    let mq: MediaQueryList | null = null;
    const handleDisplayModeChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setIsInstalled(true);
        setDeferredPrompt(null);
      }
    };
    if (typeof window.matchMedia === "function") {
      mq = window.matchMedia("(display-mode: standalone)");
      if (typeof mq.addEventListener === "function") {
        mq.addEventListener("change", handleDisplayModeChange);
      }
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
      if (mq && typeof mq.removeEventListener === "function") {
        mq.removeEventListener("change", handleDisplayModeChange);
      }
    };
  }, [onInstalled]);

  const promptInstall = useCallback(async (): Promise<
    "accepted" | "dismissed" | "unavailable"
  > => {
    if (!deferredPrompt) return "unavailable";
    try {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      if (outcome === "accepted") {
        setIsInstalled(true);
        return "accepted";
      }
      return "dismissed";
    } catch {
      setDeferredPrompt(null);
      return "unavailable";
    }
  }, [deferredPrompt]);

  const dismissBanner = useCallback(() => {
    setBannerDismissed(true);
    writeInstallDismissed(true);
  }, []);

  const canPromptInstall = deferredPrompt !== null && !isInstalled;

  return {
    isInstalled,
    canPromptInstall,
    bannerVisible: canPromptInstall && !bannerDismissed,
    installGuideMode,
    promptInstall,
    dismissBanner,
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine !== false : true,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  return isOnline;
}

// ---- Web Push client helpers ----

export interface BrowserPushSubscriptionPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

export function isPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function getNotificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

async function getReadySwRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (!existing) {
    await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  }
  return navigator.serviceWorker.ready;
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    if (!reg || !reg.pushManager) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

function arrayBuffersEqual(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  const view = new Uint8Array(a);
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== b[i]) return false;
  }
  return true;
}

export async function subscribeBrowserPush(
  vapidPublicKey: string,
): Promise<BrowserPushSubscriptionPayload> {
  if (!isPushSupported()) {
    throw new Error("הדפדפן הנוכחי אינו תומך בהתראות Push");
  }

  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") {
    throw new Error("הרשאת ההתראות נחסמה. ניתן לאפשר התראות בהגדרות הדפדפן.");
  }

  const reg = await getReadySwRegistration();
  const appServerKey = urlBase64ToUint8Array(vapidPublicKey);

  let sub = await reg.pushManager.getSubscription();
  if (sub && !arrayBuffersEqual(sub.options.applicationServerKey, appServerKey)) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: appServerKey,
    });
  }

  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error("לא ניתן להשלים את רישום המכשיר להתראות");
  }
  return {
    endpoint: json.endpoint,
    keys: {
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
    },
  };
}

export async function unsubscribeBrowserPush(): Promise<string | null> {
  const sub = await getExistingPushSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  return endpoint;
}

