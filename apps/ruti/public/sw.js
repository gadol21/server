// Network-first for pages and the menu API (so the menu is always fresh), falling back to the
// cache when offline. Hashed /assets files are cache-first since they never change.
const CACHE = 'ruti-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;

  const cacheFirst = url.pathname.startsWith('/assets/');
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      if (cacheFirst) {
        const hit = await cache.match(request);
        if (hit) return hit;
      }
      try {
        const res = await fetch(request);
        if (res.ok) cache.put(request.mode === 'navigate' ? '/' : request, res.clone());
        return res;
      } catch (err) {
        const hit = await cache.match(request.mode === 'navigate' ? '/' : request);
        if (hit) return hit;
        throw err;
      }
    })(),
  );
});
