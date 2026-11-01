import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM =
  'https://orderapi.r2mordersystem.com/api/orderSystem/1.0/website/generalDeclaration';
const CACHE_MS = 60_000;
const PORT = process.env.PORT || 3000;

// The API lists every restaurant's menu under data.menus (it used to be a single data.menu).
// Each one becomes a section titled with its Hebrew name; restaurants the API flags as not
// displayed (IS_<KEY>_RESTAURANT_DISPLAY = 0) are skipped.
function toSections(data) {
  const titles = Object.fromEntries(
    (data?.translations ?? []).map((t) => [t.key_code, t.translations?.['1']]),
  );
  const entries = data?.menus ? Object.entries(data.menus) : data?.menu ? [['menu', data.menu]] : [];
  return entries
    .filter(([key, menu]) => menu && data?.parameters?.[`IS_${key.toUpperCase()}_RESTAURANT_DISPLAY`] !== '0')
    .map(([key, menu]) => ({ key, title: titles[`dashboard_section_${key}`] ?? null, menu }));
}

const app = express();
let cache = { at: 0, body: null };

// The upstream API doesn't allow cross-origin browser requests, so we fetch it server-side.
app.get('/api/menu', async (_req, res) => {
  // Never let the browser or a proxy/CDN (e.g. the Cloudflare tunnel) keep an old menu.
  res.set('Cache-Control', 'no-store');
  try {
    if (!cache.body || Date.now() - cache.at > CACHE_MS) {
      const r = await fetch(UPSTREAM, { headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error(`Upstream responded ${r.status}`);
      const json = await r.json();
      const sections = toSections(json?.data);
      if (!sections.length) {
        throw new Error(`Unexpected upstream payload (data keys: ${Object.keys(json?.data ?? {})})`);
      }
      cache = { at: Date.now(), body: { sections } };
    }
    res.json(cache.body);
  } catch (err) {
    console.error(err);
    if (cache.body) return res.json(cache.body); // serve stale on failure
    res.status(502).json({ error: String(err.message || err) });
  }
});

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
// Vite puts content-hashed files in /assets, so they never change and can be cached for good.
// index.html keeps the default (revalidate every time) so new deploys show up at once.
app.use(
  '/assets',
  express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }),
);
// The service worker must always be revalidated so updates reach installed apps.
app.get('/sw.js', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').sendFile(path.join(dist, 'sw.js'));
});
app.use(express.static(dist));
app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));

app.listen(PORT, () => console.log(`http://localhost:${PORT}`));
