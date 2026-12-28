// @vitest-environment jsdom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/client/App.js";
import {
  isIosDevice,
  parseSameOriginUrl,
  parseStartupParams,
  reauthUrl,
  registerLaunchQueueConsumer,
  registerServiceWorker,
  type LaunchParamsLike,
} from "../src/client/pwa.js";
import { THEME_COLOR_DARK, THEME_COLOR_LIGHT, applyThemePreference } from "../src/client/theme.js";
import { createApp } from "../src/server/app.js";
import type { CrmStore } from "../src/server/db.js";
import type { FollowupScheduler } from "../src/server/scheduler.js";
import type { AppStateResponse } from "../src/shared/types.js";

const CLIENT_DIR = path.resolve(process.cwd(), "src/client");
const PUBLIC_DIR = path.join(CLIENT_DIR, "public");

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeState(): AppStateResponse {
  return {
    customers: [],
    notifications: [],
    performances: [],
    config: {
      business_name: "הפקות מוזיקה",
      email_mode: "simulated",
      followup_days: 4,
      statuses: [{ key: "new", label: "חדש", sort_order: 0 }],
      products: { sing_along: { title: "שירה בציבור" } },
    },
  };
}

interface SwTestHarness {
  listeners: Record<string, ((event: unknown) => void)[]>;
  cacheStores: Map<string, Map<string, Response>>;
  postedMessages: unknown[];
  skipWaiting: ReturnType<typeof vi.fn>;
  claim: ReturnType<typeof vi.fn>;
  fetchMock: ReturnType<typeof vi.fn>;
}

function createSwHarness(fetchImpl: (input: RequestInfo | URL) => Promise<Response>): SwTestHarness {
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  const cacheStores = new Map<string, Map<string, Response>>();
  const postedMessages: unknown[] = [];
  const skipWaiting = vi.fn().mockResolvedValue(undefined);
  const claim = vi.fn().mockResolvedValue(undefined);
  const fetchMock = vi.fn(fetchImpl);

  const normalizeKey = (req: RequestInfo | URL): string => {
    const raw = typeof req === "string" ? req : req instanceof URL ? req.href : req.url;
    const u = new URL(raw, "https://crm.example.com");
    return `${u.pathname}${u.search}`;
  };

  const makeCache = (name: string) => {
    let store = cacheStores.get(name);
    if (!store) {
      store = new Map<string, Response>();
      cacheStores.set(name, store);
    }
    return {
      match: async (req: RequestInfo | URL) => {
        const hit = store!.get(normalizeKey(req));
        return hit ? hit.clone() : undefined;
      },
      put: async (req: RequestInfo | URL, res: Response) => {
        store!.set(normalizeKey(req), res.clone());
      },
    };
  };

  const cachesMock = {
    open: async (name: string) => makeCache(name),
    keys: async () => [...cacheStores.keys()],
    delete: async (name: string) => cacheStores.delete(name),
    match: async (req: RequestInfo | URL) => {
      for (const store of cacheStores.values()) {
        const hit = store.get(normalizeKey(req));
        if (hit) return hit.clone();
      }
      return undefined;
    },
  };

  const selfObj: Record<string, unknown> = {
    location: new URL("https://crm.example.com/sw.js"),
    caches: cachesMock,
    fetch: fetchMock,
    skipWaiting,
    clients: {
      claim,
      matchAll: async () => [
        {
          postMessage: (msg: unknown) => {
            postedMessages.push(msg);
          },
        },
      ],
    },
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

  return { listeners, cacheStores, postedMessages, skipWaiting, claim, fetchMock };
}

describe("PWA manifest, icons, and HTML metadata", () => {
  it("has a valid manifest.webmanifest with matching PNG icons on disk", () => {
    const manifestPath = path.join(PUBLIC_DIR, "manifest.webmanifest");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      id: string;
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      handle_links?: string;
      launch_handler?: { client_mode: string | string[] };
      lang: string;
      dir: string;
      theme_color: string;
      background_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
      shortcuts: Array<{ name: string; url: string }>;
    };

    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.handle_links).toBe("preferred");
    expect(manifest.launch_handler).toEqual({ client_mode: ["focus-existing", "auto"] });
    expect(manifest.lang).toBe("he");
    expect(manifest.dir).toBe("rtl");
    expect(manifest.theme_color).toBe("#2643A8");
    expect(manifest.background_color).toBe("#F6F8FB");
    expect(manifest.shortcuts.length).toBeGreaterThanOrEqual(2);

    const purposes = new Set(manifest.icons.map((i) => `${i.sizes}:${i.purpose}`));
    expect(purposes.has("192x192:any")).toBe(true);
    expect(purposes.has("512x512:any")).toBe(true);
    expect(purposes.has("192x192:maskable")).toBe(true);
    expect(purposes.has("512x512:maskable")).toBe(true);

    for (const icon of manifest.icons) {
      const iconPath = path.join(PUBLIC_DIR, icon.src.replace(/^\//, ""));
      expect(fs.existsSync(iconPath), `Missing icon ${icon.src}`).toBe(true);
      const [w, h] = icon.sizes.split("x").map(Number);
      expect(readPngDimensions(iconPath)).toEqual({ width: w, height: h });
    }
  });

  it("includes required PWA tags and Cloudflare Access credentials on manifest link in index.html", () => {
    const html = fs.readFileSync(path.join(CLIENT_DIR, "index.html"), "utf8");
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">');
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes">');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes">');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
    expect(html).toContain('data-theme-scheme="light"');
    expect(html).toContain('data-theme-scheme="dark"');
  });
});

describe("Server PWA static headers", () => {
  it("serves /manifest.webmanifest and /sw.js with explicit PWA MIME types and no-cache headers", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crm-pwa-static-"));
    try {
      fs.copyFileSync(
        path.join(PUBLIC_DIR, "manifest.webmanifest"),
        path.join(tmpDir, "manifest.webmanifest"),
      );
      fs.copyFileSync(path.join(PUBLIC_DIR, "sw.js"), path.join(tmpDir, "sw.js"));
      fs.writeFileSync(path.join(tmpDir, "index.html"), "<!doctype html><title>CRM</title>");

      const app = createApp({
        store: { ping: async () => {} } as unknown as CrmStore,
        smtp: {
          host: "",
          port: 587,
          security: "starttls",
          user: "",
          password: "",
          from_email: "",
          reply_to: "",
        },
        scheduler: {} as unknown as FollowupScheduler,
        staticDir: tmpDir,
      });

      const manifestRes = await app.request("/manifest.webmanifest");
      expect(manifestRes.status).toBe(200);
      expect(manifestRes.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
      expect(manifestRes.headers.get("cache-control")).toBe("no-cache");

      const swRes = await app.request("/sw.js");
      expect(swRes.status).toBe(200);
      expect(swRes.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
      expect(swRes.headers.get("cache-control")).toBe("no-cache, no-store, must-revalidate");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Service worker behavior (sw.js)", () => {
  it("precaches shell + hashed assets on install, bypasses /api, /mcp, /cdn-cgi, ?reauth, and falls back offline", async () => {
    const shellHtml =
      '<!doctype html><html><head><script src="/assets/app-123.js"></script><link rel="stylesheet" href="/assets/app-123.css"></head></html>';
    let networkOffline = false;

    const harness = createSwHarness(async (input) => {
      if (networkOffline) throw new TypeError("Network offline");
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const u = new URL(raw, "https://crm.example.com");
      if (u.pathname === "/") {
        return new Response(shellHtml, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      if (u.pathname.startsWith("/assets/")) {
        return new Response("/* asset */", { status: 200, headers: { "Content-Type": "application/javascript" } });
      }
      return new Response("ok", { status: 200, headers: { "Content-Type": "image/png" } });
    });

    // Run install
    const waitPromises: Promise<unknown>[] = [];
    harness.listeners.install?.[0]?.({ waitUntil: (p: Promise<unknown>) => waitPromises.push(p) });
    await Promise.all(waitPromises);
    expect(harness.skipWaiting).toHaveBeenCalled();

    const cache = harness.cacheStores.get("crm-shell-v1");
    expect(cache?.has("/")).toBe(true);
    expect(cache?.has("/assets/app-123.js")).toBe(true);
    expect(cache?.has("/assets/app-123.css")).toBe(true);
    expect(cache?.has("/manifest.webmanifest")).toBe(true);

    // Run activate and ensure old cache is removed
    harness.cacheStores.set("crm-shell-v0", new Map());
    const activateWait: Promise<unknown>[] = [];
    harness.listeners.activate?.[0]?.({ waitUntil: (p: Promise<unknown>) => activateWait.push(p) });
    await Promise.all(activateWait);
    expect(harness.cacheStores.has("crm-shell-v0")).toBe(false);
    expect(harness.claim).toHaveBeenCalled();

    // Bypass check for API, MCP, Cloudflare Access, sw.js, ?reauth=1
    for (const bypassUrl of [
      "https://crm.example.com/api/state",
      "https://crm.example.com/mcp",
      "https://crm.example.com/cdn-cgi/access/authorized",
      "https://crm.example.com/sw.js",
      "https://crm.example.com/?reauth=1",
      "https://other.example.com/file.js",
    ]) {
      const respondWith = vi.fn();
      harness.listeners.fetch?.[0]?.({
        request: { url: bypassUrl, method: "GET", mode: "navigate" },
        respondWith,
        waitUntil: () => {},
      });
      expect(respondWith, `Expected sw.js to bypass ${bypassUrl}`).not.toHaveBeenCalled();
    }

    // Offline navigation falls back to cached shell
    networkOffline = true;
    let navPromise: Promise<Response> | undefined;
    harness.listeners.fetch?.[0]?.({
      request: { url: "https://crm.example.com/?section=performances", method: "GET", mode: "navigate" },
      respondWith: (p: Promise<Response>) => {
        navPromise = p;
      },
      waitUntil: () => {},
    });
    const offlineNavRes = await navPromise!;
    expect(offlineNavRes.status).toBe(200);
    expect(await offlineNavRes.text()).toContain("/assets/app-123.js");
  });

  it("notifies clients on 401 navigation without caching auth responses", async () => {
    const harness = createSwHarness(async () => new Response("Unauthorized", { status: 401 }));
    const waitList: Promise<unknown>[] = [];
    let navPromise: Promise<Response> | undefined;
    harness.listeners.fetch?.[0]?.({
      request: { url: "https://crm.example.com/", method: "GET", mode: "navigate" },
      respondWith: (p: Promise<Response>) => {
        navPromise = p;
      },
      waitUntil: (p: Promise<unknown>) => waitList.push(p),
    });

    const res = await navPromise!;
    await Promise.all(waitList);
    expect(res.status).toBe(401);
    expect(harness.postedMessages).toContainEqual({ type: "auth-required" });
  });
});

describe("PWA client helpers and theme-color sync", () => {
  afterEach(() => {
    cleanup();
    document.head.innerHTML = "";
    window.localStorage.clear();
  });

  it("parses startup shortcut & reauth params and builds reauth URLs cleanly", () => {
    expect(parseStartupParams("?action=new-customer&view=today&reauth=1")).toEqual({
      action: "new-customer",
      cleanedSearch: "?view=today",
      hadTransientParam: true,
    });
    expect(parseStartupParams("?section=performances")).toEqual({
      action: null,
      cleanedSearch: "?section=performances",
      hadTransientParam: false,
    });
    expect(reauthUrl("https://crm.example.com/?view=today#top")).toBe(
      "https://crm.example.com/?view=today&reauth=1#top",
    );
    expect(isIosDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5)).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0)).toBe(false);
  });

  it("extracts and strips transient new-customer prefill params from startup search", () => {
    const parsed = parseStartupParams(
      "?action=new-customer&vocal_student=1&full_name=%D7%A0%D7%95%D7%A2%D7%94+%D7%9B%D7%94%D7%9F&phone=%2B972521234567&email=noa%40example.com&city=%D7%AA%D7%9C+%D7%90%D7%91%D7%99%D7%91&notes=%D7%9C%D7%99%D7%93+%D7%9E-Instagram&view=today",
    );
    expect(parsed).toEqual({
      action: "new-customer",
      cleanedSearch: "?view=today",
      hadTransientParam: true,
      customerDraft: {
        full_name: "נועה כהן",
        phone: "+972521234567",
        email: "noa@example.com",
        city: "תל אביב",
        notes: "ליד מ-Instagram",
        vocal_student: true,
      },
    });
  });

  it("syncs light/dark/system theme-color meta tags when theme preference changes", () => {
    document.head.innerHTML = `
      <meta name="color-scheme" content="light dark">
      <meta name="theme-color" data-theme-scheme="light" media="(prefers-color-scheme: light)" content="${THEME_COLOR_LIGHT}">
      <meta name="theme-color" data-theme-scheme="dark" media="(prefers-color-scheme: dark)" content="${THEME_COLOR_DARK}">
    `;
    const getColors = () =>
      Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')).map(
        (m) => m.content,
      );

    applyThemePreference("dark");
    expect(getColors()).toEqual([THEME_COLOR_DARK, THEME_COLOR_DARK]);

    applyThemePreference("light");
    expect(getColors()).toEqual([THEME_COLOR_LIGHT, THEME_COLOR_LIGHT]);

    applyThemePreference("system");
    expect(getColors()).toEqual([THEME_COLOR_LIGHT, THEME_COLOR_DARK]);
  });

  it("registers /sw.js with updateViaCache: none and forwards shell-updated/auth-required messages", async () => {
    const messageListeners: Array<(e: MessageEvent) => void> = [];
    const register = vi.fn().mockResolvedValue({
      waiting: null,
      installing: null,
      addEventListener: vi.fn(),
    });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: null,
        register,
        addEventListener: vi.fn((type: string, fn: (e: MessageEvent) => void) => {
          if (type === "message") messageListeners.push(fn);
        }),
        removeEventListener: vi.fn(),
      },
    });

    const onUpdate = vi.fn();
    const onAuth = vi.fn();
    const dispose = registerServiceWorker({ onUpdateAvailable: onUpdate, onAuthRequired: onAuth });

    await waitFor(() => {
      expect(register).toHaveBeenCalledWith("/sw.js", { updateViaCache: "none" });
    });

    messageListeners.forEach((fn) => fn({ data: { type: "shell-updated" } } as MessageEvent));
    messageListeners.forEach((fn) => fn({ data: { type: "auth-required" } } as MessageEvent));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onAuth).toHaveBeenCalledTimes(1);

    dispose();
    Reflect.deleteProperty(navigator, "serviceWorker");
  });
});

describe("PWA React UI integration", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(makeState())),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("shows install banner on beforeinstallprompt, runs native prompt, and hides install controls on appinstalled", async () => {
    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("הפקות מוזיקה")).toBeTruthy();
    });

    // No install banner before browser fires beforeinstallprompt
    expect(document.getElementById("pwaInstallBanner")).toBeNull();

    const promptSpy = vi.fn().mockResolvedValue(undefined);
    const bipEvent = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      platforms: ["web"],
      prompt: promptSpy,
      userChoice: Promise.resolve({ outcome: "accepted" as const, platform: "web" }),
    });

    act(() => {
      window.dispatchEvent(bipEvent);
    });

    expect(bipEvent.defaultPrevented).toBe(true);
    const installBtn = await screen.findByRole("button", { name: "התקן" });
    await user.click(installBtn);

    expect(promptSpy).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });

    await waitFor(() => {
      expect(document.getElementById("pwaInstallBanner")).toBeNull();
    });

    // Manage menu should no longer show "התקן כאפליקציה" once installed
    await user.click(document.getElementById("manageMenuBtn")!);
    expect(document.getElementById("installPwaMenuBtn")).toBeNull();
  });

  it("opens InstallPwaDialog from the manage menu when native prompt is not active", async () => {
    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("הפקות מוזיקה")).toBeTruthy();
    });

    await user.click(document.getElementById("manageMenuBtn")!);
    const menuInstall = document.getElementById("installPwaMenuBtn");
    expect(menuInstall).not.toBeNull();
    await user.click(menuInstall!);

    expect(await screen.findByText("התקנה כאפליקציה")).toBeTruthy();
    expect(screen.getByText("איך להתקין מהדפדפן")).toBeTruthy();
  });

  it("supports /?action=new-customer manifest shortcut and cleans transient query params", async () => {
    window.history.replaceState(null, "", "/?action=new-customer&reauth=1");
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("יצירת לקוח/ה")).toBeTruthy();
    });
    expect(window.location.search).not.toContain("action=");
    expect(window.location.search).not.toContain("reauth=");
  });

  it("prefills new customer dialog as a vocal lesson student from Meta Leads URL and saves only after submit", async () => {
    const user = userEvent.setup();
    const stateWithVocal: AppStateResponse = {
      ...makeState(),
      config: {
        ...makeState().config,
        products: {
          sing_along: { title: "שירה בציבור", kind: "performance" },
          vocal_lesson: { title: "שיעור פיתוח קול", kind: "lesson" },
        },
      },
    };
    const postedPayloads: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/customers") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        postedPayloads.push(body);
        return jsonResponse({ id: 99, ...body }, 201);
      }
      return jsonResponse(stateWithVocal);
    });
    vi.stubGlobal("fetch", fetchMock);

    window.history.replaceState(
      null,
      "",
      "/?action=new-customer&vocal_student=1&full_name=%D7%A0%D7%95%D7%A2%D7%94+%D7%9B%D7%94%D7%9F&phone=%2B972521234567&email=noa%40example.com&notes=%D7%9C%D7%99%D7%93+%D7%9E-Instagram",
    );
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("יצירת לקוח/ה")).toBeTruthy();
      expect(screen.getByText("שיעור פיתוח קול")).toBeTruthy();
    });

    // Sensitive prefill params are cleaned from browser URL immediately
    expect(window.location.search).not.toContain("action=");
    expect(window.location.search).not.toContain("vocal_student=");
    expect(window.location.search).not.toContain("full_name=");
    expect(window.location.search).not.toContain("phone=");
    expect(window.location.search).not.toContain("email=");
    expect(window.location.search).not.toContain("notes=");

    // Nothing has been saved yet
    expect(postedPayloads).toHaveLength(0);

    const nameInput = document.querySelector<HTMLInputElement>('input[name="full_name"]')!;
    const phoneInput = document.querySelector<HTMLInputElement>('input[name="phone"]')!;
    const notesArea = document.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')!;
    const vocalCheckbox = document.querySelector<HTMLInputElement>(
      'input[name="products"][value="vocal_lesson"]',
    )!;

    expect(nameInput.value).toBe("נועה כהן");
    expect(phoneInput.value).toBe("+972521234567");
    expect(notesArea.value).toBe("ליד מ-Instagram");
    expect(vocalCheckbox.checked).toBe(true);

    // User can edit/append notes before saving
    await user.type(notesArea, " — מעוניינת בשיעור ניסיון");
    expect(postedPayloads).toHaveLength(0);

    // Save commits the customer with vocal_lesson and edited notes
    await user.click(screen.getByRole("button", { name: "שמור" }));
    await waitFor(() => {
      expect(postedPayloads).toHaveLength(1);
    });
    expect(postedPayloads[0]).toMatchObject({
      full_name: "נועה כהן",
      phone: "+972521234567",
      email: "noa@example.com",
      products: ["vocal_lesson"],
      notes: "ליד מ-Instagram — מעוניינת בשיעור ניסיון",
    });
  });

  it("detects existing Israeli phone duplicate when prefilled with +972 format", async () => {
    const stateWithExisting: AppStateResponse = {
      ...makeState(),
      customers: [
        {
          id: 7,
          full_name: "נועה קיימת",
          role: "",
          id_number: "",
          phone: "052-1234567",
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
          created_at: "2026-12-01T10:00:00Z",
          tags: "",
          source: "manual",
        },
      ],
      config: {
        ...makeState().config,
        products: {
          vocal_lesson: { title: "שיעור פיתוח קול", kind: "lesson" },
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(stateWithExisting)),
    );

    window.history.replaceState(
      null,
      "",
      "/?action=new-customer&vocal_student=1&full_name=%D7%A0%D7%95%D7%A2%D7%94&phone=%2B972521234567",
    );
    render(<App />);

    expect(await screen.findByText("נועה קיימת")).toBeTruthy();
    expect(screen.getByText(/נמצא לקוח קיים עם פרט זה/)).toBeTruthy();
  });

  it("handles captured Meta Leads links in an already-open CRM PWA via window.launchQueue without losing state on bare icon launches", async () => {
    let launchConsumer: ((params: LaunchParamsLike) => void) | null = null;
    const setConsumer = vi.fn((fn: (params: LaunchParamsLike) => void) => {
      launchConsumer = fn;
    });
    Object.defineProperty(window, "launchQueue", {
      configurable: true,
      value: { setConsumer },
    });

    try {
      const stateWithVocal: AppStateResponse = {
        ...makeState(),
        config: {
          ...makeState().config,
          products: {
            sing_along: { title: "שירה בציבור", kind: "performance" },
            vocal_lesson: { title: "שיעור פיתוח קול", kind: "lesson" },
          },
        },
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse(stateWithVocal)),
      );

      // Start already open on the Performances section
      window.history.replaceState(null, "", "/?section=performances");
      render(<App />);

      await waitFor(() => {
        expect(setConsumer).toHaveBeenCalledTimes(1);
      });
      expect(screen.queryByText("יצירת לקוח/ה")).toBeNull();

      // Same-origin helper checks
      expect(parseSameOriginUrl("/?action=new-customer", "https://crm.example.com")?.pathname).toBe("/");
      expect(parseSameOriginUrl("https://evil.example.com/?action=new-customer", "https://crm.example.com")).toBeNull();
      expect(parseSameOriginUrl("javascript:alert(1)", "https://crm.example.com")).toBeNull();

      // 1. Cold-start launch matching initialHref is ignored (not double-handled)
      act(() => {
        launchConsumer?.({ targetURL: window.location.href });
      });
      expect(screen.queryByText("יצירת לקוח/ה")).toBeNull();

      // 2. Bare start_url icon click leaves existing view untouched
      act(() => {
        launchConsumer?.({ targetURL: `${window.location.origin}/` });
      });
      expect(screen.queryByText("יצירת לקוח/ה")).toBeNull();
      expect(window.location.search).toContain("section=performances");

      // 3. Cross-origin launch URL is ignored
      act(() => {
        launchConsumer?.({
          targetURL: "https://other.example.com/?action=new-customer&full_name=Evil",
        });
      });
      expect(screen.queryByText("יצירת לקוח/ה")).toBeNull();

      // 4. Captured Meta Leads link opens prefilled vocal student dialog in the existing window
      act(() => {
        launchConsumer?.({
          targetURL: `${window.location.origin}/?action=new-customer&vocal_student=1&full_name=%D7%AA%D7%9E%D7%A8+%D7%9C%D7%95%D7%99&phone=0541112233&notes=%D7%9C%D7%99%D7%93+%D7%9E-Facebook`,
        });
      });

      await waitFor(() => {
        expect(screen.getByText("יצירת לקוח/ה")).toBeTruthy();
      });
      expect(document.querySelector<HTMLInputElement>('input[name="full_name"]')?.value).toBe("תמר לוי");
      expect(document.querySelector<HTMLInputElement>('input[name="phone"]')?.value).toBe("0541112233");
      expect(document.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')?.value).toBe(
        "ליד מ-Facebook",
      );
      expect(
        document.querySelector<HTMLInputElement>('input[name="products"][value="vocal_lesson"]')
          ?.checked,
      ).toBe(true);
    } finally {
      Reflect.deleteProperty(window, "launchQueue");
    }
  });

  it("registerLaunchQueueConsumer dedupes only the first initial launch and stops after dispose", () => {
    const consumers: Array<(params: LaunchParamsLike) => void> = [];
    Object.defineProperty(window, "launchQueue", {
      configurable: true,
      value: {
        setConsumer: (fn: (params: LaunchParamsLike) => void) => {
          consumers.push(fn);
        },
      },
    });
    try {
      const received: string[] = [];
      const initial = "https://crm.example.com/?action=new-customer&full_name=Noa";
      const dispose = registerLaunchQueueConsumer((u) => received.push(u), initial);
      expect(consumers).toHaveLength(1);
      const fire = consumers[0]!;

      // Initial cold-start replay is skipped once
      fire({ targetURL: initial });
      expect(received).toEqual([]);

      // Clicking the same link again later IS delivered
      fire({ targetURL: initial });
      expect(received).toEqual([initial]);

      // After dispose, further launches are ignored
      dispose();
      fire({ targetURL: "https://crm.example.com/?view=today" });
      expect(received).toEqual([initial]);
    } finally {
      Reflect.deleteProperty(window, "launchQueue");
    }
  });

  it("shows offline strip when connectivity drops and hides it when online returns", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("הפקות מוזיקה")).toBeTruthy();
    });

    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(
      await screen.findByText(/אין חיבור לאינטרנט כרגע/),
    ).toBeTruthy();

    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => {
      expect(screen.queryByText(/אין חיבור לאינטרנט כרגע/)).toBeNull();
    });
  });

  it("shows re-authenticate strip when API returns a 401 auth proxy failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>Login</html>", { status: 401, headers: { "Content-Type": "text/html" } })),
    );
    render(<App />);

    expect(await screen.findByRole("button", { name: "התחבר מחדש" })).toBeTruthy();
  });
});
