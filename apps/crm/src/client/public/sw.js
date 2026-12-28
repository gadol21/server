// Service worker for the CRM PWA.
// - Hashed /assets/* files are served cache-first (immutable content hashes).
// - HTML navigations are network-first with atomic app-shell caching so deploys take effect
//   immediately and Cloudflare Access login redirects work normally, while falling back to the
//   cached shell offline or during brief server restarts (502/503/504, Cloudflare 52x).
// - /api/*, /mcp, /oauth-mcp, /oauth/*, /.well-known/*, /cdn-cgi/*, and ?reauth navigations always bypass the service worker.

const CACHE = "crm-shell-v1";
const PRECACHE_STATIC = [
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
  "/favicon-32.png",
];

const OFFLINE_HTML = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>אין חיבור לאינטרנט — CRM</title>
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; font-family: system-ui, -apple-system, sans-serif; background: #F6F8FB; color: #111827; }
  @media (prefers-color-scheme: dark) { body { background: #0F131A; color: #F1F5F9; } .card { background: #171C26; border-color: #2A3242; } p { color: #A8B3C5; } }
  .card { max-width: 380px; width: 100%; background: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 14px; padding: 28px 24px; text-align: center; box-sizing: border-box; }
  h1 { margin: 0 0 8px; font-size: 19px; }
  p { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #4B5563; }
  button { font: inherit; font-weight: 600; background: #2643A8; color: #FFFFFF; border: 0; border-radius: 10px; padding: 10px 20px; min-height: 44px; cursor: pointer; }
</style>
</head>
<body>
  <main class="card">
    <h1>אין חיבור לאינטרנט</h1>
    <p>לא ניתן לטעון את המערכת כרגע. בדקו את החיבור ונסו שוב.</p>
    <button type="button" onclick="location.reload()">נסה שוב</button>
  </main>
</body>
</html>`;

const assetUrls = (html) => [...new Set(html.match(/\/assets\/[^"'\s)]+/g) ?? [])];
const isHtml = (res) => (res.headers?.get("content-type") ?? "").toLowerCase().includes("text/html");
const isServerUnavailable = (res) =>
  res.status === 502 || res.status === 503 || res.status === 504 || (res.status >= 520 && res.status <= 530);

async function cacheAsset(cache, url) {
  if (await cache.match(url)) return;
  const res = await fetch(url);
  if (!res.ok || res.redirected || isHtml(res)) {
    throw new TypeError(`Cannot cache ${url}`);
  }
  await cache.put(url, res);
}

// Store the HTML shell only after all of its referenced hashed assets are cached,
// so the cached "/" entry never points at missing JS/CSS bundles.
async function cacheShell(cache, res) {
  const copy = res.clone();
  const html = await res.clone().text();
  await Promise.all(assetUrls(html).map((u) => cacheAsset(cache, u)));
  await cache.put("/", copy);
}

async function hasAllAssets(cache, res) {
  const urls = assetUrls(await res.clone().text());
  if (!urls.length) return true;
  const hits = await Promise.all(urls.map((u) => cache.match(u)));
  return hits.every(Boolean);
}

async function cacheStaticItem(cache, url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (res.ok && !res.redirected && !isHtml(res)) {
    await cache.put(url, res);
  }
}

async function notifyClients(message) {
  const clients = await self.clients.matchAll({ type: "window" });
  for (const client of clients) {
    client.postMessage(message);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async (cache) => {
        const shellRes = await fetch("/", { cache: "no-cache" });
        if (shellRes.ok && !shellRes.redirected && isHtml(shellRes)) {
          await cacheShell(cache, shellRes);
        }
        await Promise.allSettled(PRECACHE_STATIC.map((url) => cacheStaticItem(cache, url)));
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/mcp" ||
    url.pathname.startsWith("/mcp/") ||
    url.pathname === "/oauth-mcp" ||
    url.pathname.startsWith("/oauth-mcp/") ||
    url.pathname === "/oauth" ||
    url.pathname.startsWith("/oauth/") ||
    url.pathname === "/webhooks" ||
    url.pathname.startsWith("/webhooks/") ||
    url.pathname.startsWith("/.well-known/") ||
    url.pathname.startsWith("/cdn-cgi/") ||
    url.pathname === "/sw.js" ||
    url.searchParams.has("reauth")
  ) {
    return;
  }

  const isNav = event.request.mode === "navigate";
  const isHashedAsset = url.pathname.startsWith("/assets/");

  if (isHashedAsset) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(event.request);
        if (hit) return hit;
        const res = await fetch(event.request);
        if (res.ok && !res.redirected && !isHtml(res)) {
          event.waitUntil(cache.put(event.request, res.clone()).catch(() => {}));
        }
        return res;
      }),
    );
    return;
  }

  if (isNav) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        try {
          const res = await fetch(event.request);
          if (res.type === "opaqueredirect" || res.status === 401) {
            event.waitUntil(notifyClients({ type: "auth-required" }));
            return res;
          }
          if (isServerUnavailable(res)) {
            throw new TypeError(`Server unavailable (${res.status})`);
          }
          if (res.ok && !res.redirected && isHtml(res)) {
            const prevCached = await cache.match("/");
            const prevAssets = prevCached ? assetUrls(await prevCached.clone().text()).sort().join(",") : "";
            const nextAssets = assetUrls(await res.clone().text()).sort().join(",");
            event.waitUntil(
              cacheShell(cache, res.clone())
                .then(() => {
                  if (prevAssets && nextAssets && prevAssets !== nextAssets) {
                    return notifyClients({ type: "shell-updated" });
                  }
                  return undefined;
                })
                .catch(() => {}),
            );
          }
          return res;
        } catch {
          const cached = await cache.match("/");
          if (cached && (await hasAllAssets(cache, cached))) {
            return cached;
          }
          return new Response(OFFLINE_HTML, {
            status: 503,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
      }),
    );
    return;
  }

  // Manifest and public icons: network-first for manifest, stale-while-revalidate for icons.
  if (url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        try {
          const res = await fetch(event.request);
          if (res.ok && !res.redirected && !isHtml(res)) {
            event.waitUntil(cache.put(event.request, res.clone()).catch(() => {}));
          }
          return res;
        } catch {
          const hit = await cache.match(event.request);
          return hit ?? Response.error();
        }
      }),
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(event.request);
      const network = fetch(event.request)
        .then((res) => {
          if (res.ok && !res.redirected && !isHtml(res)) {
            event.waitUntil(cache.put(event.request, res.clone()).catch(() => {}));
          }
          return res;
        })
        .catch(() => undefined);
      if (hit) {
        event.waitUntil(network);
        return hit;
      }
      return (await network) ?? Response.error();
    }),
  );
});

// ---- Web Push notifications ----
function resolveSafePushUrl(rawUrl) {
  try {
    const parsed = new URL(typeof rawUrl === "string" && rawUrl ? rawUrl : "/", self.location.origin);
    if (parsed.origin !== self.location.origin) return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : "התראה מ-CRM";
  const body = typeof data.body === "string" ? data.body : "";
  const tag = typeof data.tag === "string" && data.tag ? data.tag : "crm-notification";
  const url = resolveSafePushUrl(data.url);

  // iOS Safari requires every push event to display a visible notification.
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      badge: "/favicon-32.png",
      lang: "he",
      dir: "rtl",
      tag,
      renotify: Boolean(data.renotify),
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetPath = resolveSafePushUrl(event.notification.data?.url);
  const targetFullUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (all) => {
      const existing = all.find((c) => {
        try {
          return new URL(c.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      if (existing) {
        try {
          existing.postMessage({ type: "push-navigate", url: targetPath });
        } catch {
          // ignore postMessage errors
        }
        if (typeof existing.focus === "function") {
          return existing.focus();
        }
      }
      if (typeof self.clients.openWindow === "function") {
        return self.clients.openWindow(targetFullUrl);
      }
      return undefined;
    }),
  );
});

