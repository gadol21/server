// Service worker: shows push notifications, opens the lead page on tap,
// and caches the app shell so the PWA opens instantly (and offline).

const CACHE = 'meta-leads-v8';
const SHELL = ['/', '/manifest.webmanifest', '/icons/logo-192.png'];

function urlBase64ToUint8Array(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Network first for everything; the cache is only a fallback for the shell.
// API responses (lead data) are never cached.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/webhook') return;
    event.respondWith(
    fetch(event.request)
      .then((res) => {
        // Hashed build assets and the shell; lead data (/api/) never gets here.
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((r) => r ?? caches.match('/'))),
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'ליד חדש', body: event.data?.text() };
  }
  const title = data.title || 'ליד חדש';
  const tasks = [
    self.registration.showNotification(title, {
      body: data.body || '',
      tag: data.tag,
      renotify: Boolean(data.tag),
      icon: '/icons/logo-192.png',
      badge: '/icons/badge-96.png',
      data: { url: data.url || '/' },
    }),
  ];
  if (data.leadId) {
    // Let open windows refresh their list when a real lead arrives.
    tasks.push(
      self.clients
        .matchAll({ type: 'window' })
        .then((cs) => cs.forEach((c) => c.postMessage({ type: 'new-lead', leadId: data.leadId }))),
    );
  }
  event.waitUntil(Promise.all(tasks));
});

// Re-register automatically when the browser/FCM rotates or drops the push subscription.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        let sub = event.newSubscription;
        if (!sub) {
          let key = event.oldSubscription?.options?.applicationServerKey ?? null;
          if (!key) {
            const cfgRes = await fetch('/api/config', { credentials: 'same-origin' });
            if (cfgRes.ok && !cfgRes.redirected) {
              const cfg = await cfgRes.json();
              if (cfg.vapidPublicKey) key = urlBase64ToUint8Array(cfg.vapidPublicKey);
            }
          }
          if (!key) return;
          sub = await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: key,
          });
        }
        await fetch('/api/subscriptions', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(sub.toJSON()),
        });
        const oldEndpoint = event.oldSubscription?.endpoint;
        if (oldEndpoint && oldEndpoint !== sub.endpoint) {
          await fetch('/api/subscriptions', {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ endpoint: oldEndpoint }),
          }).catch(() => {});
        }
      } catch {
        // Offline or expired Cloudflare Access session; the next app open/resume will re-sync.
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
      const client = clients.find((c) => new URL(c.url).origin === self.location.origin);
      if (client) {
        await client.focus();
        if ('navigate' in client) return client.navigate(url);
        return client.postMessage({ type: 'open', url: new URL(url).pathname });
      }
      return self.clients.openWindow(url);
    }),
  );
});
