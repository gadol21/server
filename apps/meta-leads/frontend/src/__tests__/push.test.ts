import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { urlBase64ToUint8Array } from "../format";
import {
  applicationServerKeyMatches,
  sendTestNotification,
  subscribe,
  syncPushState,
  type PushEnv,
  type PushSubscriptionLike,
} from "../push";
import type { AppConfig } from "../types";

const VAPID_A = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const VAPID_B = "BI_qM3wI2yK7sL9xN4pQ8rT1uV6wX0yZ2aB5cD8eF1gH4iJ7kL0mN3oP6qR9sT2uV5wX8yZ1aB4cD7eF0gH3iJ6";

const BASE_CONFIG: AppConfig = {
  vapidPublicKey: VAPID_A,
  pushEnabled: true,
  metaConfigured: true,
  pages: [],
};

function fakeSub(endpoint: string, vapidKey?: string | null): PushSubscriptionLike & { unsubscribed: boolean } {
  const keyBuf = vapidKey ? (urlBase64ToUint8Array(vapidKey).buffer as ArrayBuffer) : null;
  const sub = {
    endpoint,
    unsubscribed: false,
    options: { applicationServerKey: keyBuf },
    toJSON: (): PushSubscriptionJSON => ({
      endpoint,
      keys: { p256dh: "p256", auth: "auth" },
    }),
    unsubscribe: vi.fn(async () => {
      sub.unsubscribed = true;
      return true;
    }),
  };
  return sub;
}

function makeEnv(overrides: Partial<PushEnv> = {}): PushEnv {
  return {
    supported: () => true,
    isIos: () => false,
    permission: () => "granted",
    requestPermission: vi.fn(async () => "granted" as NotificationPermission),
    getSubscription: vi.fn(async () => null),
    subscribe: vi.fn(async () => fakeSub("https://fcm.googleapis.com/fcm/send/fresh", VAPID_A)),
    checkSubscription: vi.fn(async () => true),
    saveSubscription: vi.fn(async () => ({ ok: true })),
    deleteSubscription: vi.fn(async () => ({ ok: true })),
    testSubscription: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };
}

describe("applicationServerKeyMatches", () => {
  it("matches identical keys and detects mismatched keys", () => {
    const bufA = urlBase64ToUint8Array(VAPID_A).buffer as ArrayBuffer;
    const bufB = urlBase64ToUint8Array(VAPID_B).buffer as ArrayBuffer;
    expect(applicationServerKeyMatches(bufA, VAPID_A)).toBe(true);
    expect(applicationServerKeyMatches(bufA, VAPID_B)).toBe(false);
    expect(applicationServerKeyMatches(bufB, VAPID_B)).toBe(true);
    expect(applicationServerKeyMatches(null, VAPID_A)).toBe(true);
    expect(applicationServerKeyMatches(bufA, null)).toBe(true);
  });
});

describe("syncPushState", () => {
  it("reports disabled, unsupported, iOS add-to-home-screen, denied, and unsubscribed", async () => {
    expect(await syncPushState({ ...BASE_CONFIG, pushEnabled: false }, makeEnv())).toBe("disabled");
    expect(await syncPushState(BASE_CONFIG, makeEnv({ supported: () => false, isIos: () => false }))).toBe(
      "unsupported",
    );
    expect(await syncPushState(BASE_CONFIG, makeEnv({ supported: () => false, isIos: () => true }))).toBe(
      "add-to-home-screen",
    );
    expect(await syncPushState(BASE_CONFIG, makeEnv({ permission: () => "denied" }))).toBe("denied");
    expect(await syncPushState(BASE_CONFIG, makeEnv({ permission: () => "default" }))).toBe("unsubscribed");
  });

  it("does not re-subscribe when local subscription is still registered on the server", async () => {
    const sub = fakeSub("https://fcm.googleapis.com/fcm/send/live", VAPID_A);
    const env = makeEnv({ getSubscription: vi.fn(async () => sub) });

    expect(await syncPushState(BASE_CONFIG, env)).toBe("subscribed");
    expect(env.checkSubscription).toHaveBeenCalledWith(sub.endpoint);
    expect(env.subscribe).not.toHaveBeenCalled();
    expect(env.saveSubscription).not.toHaveBeenCalled();
  });

  it("automatically renews a stale local subscription pruned from the server", async () => {
    const stale = fakeSub("https://fcm.googleapis.com/fcm/send/stale", VAPID_A);
    const fresh = fakeSub("https://fcm.googleapis.com/fcm/send/fresh", VAPID_A);
    const env = makeEnv({
      getSubscription: vi.fn(async () => stale),
      checkSubscription: vi.fn(async () => false),
      subscribe: vi.fn(async () => fresh),
    });

    expect(await syncPushState(BASE_CONFIG, env)).toBe("subscribed");
    expect(stale.unsubscribe).toHaveBeenCalledOnce();
    expect(env.subscribe).toHaveBeenCalledWith(VAPID_A);
    expect(env.saveSubscription).toHaveBeenCalledWith(fresh.toJSON());
  });

  it("renews automatically when the stored VAPID key does not match server config", async () => {
    const oldKeySub = fakeSub("https://fcm.googleapis.com/fcm/send/old-key", VAPID_B);
    const fresh = fakeSub("https://fcm.googleapis.com/fcm/send/fresh", VAPID_A);
    const env = makeEnv({
      getSubscription: vi.fn(async () => oldKeySub),
      subscribe: vi.fn(async () => fresh),
    });

    expect(await syncPushState(BASE_CONFIG, env)).toBe("subscribed");
    expect(env.checkSubscription).not.toHaveBeenCalled();
    expect(oldKeySub.unsubscribe).toHaveBeenCalledOnce();
    expect(env.saveSubscription).toHaveBeenCalledWith(fresh.toJSON());
  });

  it("preserves subscribed state when server check fails due to transient network error", async () => {
    const sub = fakeSub("https://fcm.googleapis.com/fcm/send/live", VAPID_A);
    const env = makeEnv({
      getSubscription: vi.fn(async () => sub),
      checkSubscription: vi.fn(async () => {
        throw new Error("offline");
      }),
    });

    expect(await syncPushState(BASE_CONFIG, env)).toBe("subscribed");
    expect(sub.unsubscribe).not.toHaveBeenCalled();
  });

  it("falls back to unsubscribed if silent renewal fails", async () => {
    const stale = fakeSub("https://fcm.googleapis.com/fcm/send/stale", VAPID_A);
    const env = makeEnv({
      getSubscription: vi.fn(async () => stale),
      checkSubscription: vi.fn(async () => false),
      subscribe: vi.fn(async () => {
        throw new Error("push service unavailable");
      }),
    });

    expect(await syncPushState(BASE_CONFIG, env)).toBe("unsubscribed");
  });
});

describe("subscribe", () => {
  it("unsubscribes any stale local subscription before creating a new one", async () => {
    const stale = fakeSub("https://fcm.googleapis.com/fcm/send/stale", VAPID_A);
    const fresh = fakeSub("https://fcm.googleapis.com/fcm/send/fresh", VAPID_A);
    const env = makeEnv({
      getSubscription: vi.fn(async () => stale),
      subscribe: vi.fn(async () => fresh),
    });

    expect(await subscribe(BASE_CONFIG, env)).toBe("subscribed");
    expect(stale.unsubscribe).toHaveBeenCalledOnce();
    expect(env.saveSubscription).toHaveBeenCalledWith(fresh.toJSON());
  });

  it("returns denied when permission is already denied", async () => {
    const env = makeEnv({ permission: () => "denied" });
    expect(await subscribe(BASE_CONFIG, env)).toBe("denied");
    expect(env.requestPermission).not.toHaveBeenCalled();
  });
});

describe("sendTestNotification", () => {
  it("sends to the current subscription on the happy path", async () => {
    const sub = fakeSub("https://fcm.googleapis.com/fcm/send/live", VAPID_A);
    const env = makeEnv({ getSubscription: vi.fn(async () => sub) });

    expect(await sendTestNotification(BASE_CONFIG, env)).toBe("sent");
    expect(env.testSubscription).toHaveBeenCalledWith(sub.endpoint);
  });

  it("renews and retries automatically when the server reports the subscription expired", async () => {
    const stale = fakeSub("https://fcm.googleapis.com/fcm/send/stale", VAPID_A);
    const fresh = fakeSub("https://fcm.googleapis.com/fcm/send/fresh", VAPID_A);
    const testSubscription = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("expired", 410, "expired"))
      .mockResolvedValueOnce({ ok: true });
    const env = makeEnv({
      getSubscription: vi.fn(async () => stale),
      subscribe: vi.fn(async () => fresh),
      testSubscription,
    });

    expect(await sendTestNotification(BASE_CONFIG, env)).toBe("renewed");
    expect(stale.unsubscribe).toHaveBeenCalledOnce();
    expect(env.saveSubscription).toHaveBeenCalledWith(fresh.toJSON());
    expect(testSubscription).toHaveBeenNthCalledWith(1, stale.endpoint);
    expect(testSubscription).toHaveBeenNthCalledWith(2, fresh.endpoint);
  });

  it("surfaces upstream push errors without dropping the subscription", async () => {
    const sub = fakeSub("https://fcm.googleapis.com/fcm/send/live", VAPID_A);
    const env = makeEnv({
      getSubscription: vi.fn(async () => sub),
      testSubscription: vi.fn(async () => {
        throw new ApiError("push service returned 502", 502, "upstream_error");
      }),
    });

    await expect(sendTestNotification(BASE_CONFIG, env)).rejects.toThrow("push service returned 502");
    expect(sub.unsubscribe).not.toHaveBeenCalled();
  });

  it("reports denied and not_subscribed states directly", async () => {
    expect(await sendTestNotification(BASE_CONFIG, makeEnv({ permission: () => "denied" }))).toBe("denied");
    expect(await sendTestNotification(BASE_CONFIG, makeEnv({ getSubscription: vi.fn(async () => null) }))).toBe(
      "not_subscribed",
    );
  });
});
