import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM =
  'https://orderapi.r2mordersystem.com/api/orderSystem/1.0/website/generalDeclaration';
const CACHE_MS = 60_000;
const PORT = process.env.PORT || 3000;

const app = express();
let cache = { at: 0, body: null };
let inflight = null;

// The upstream API doesn't allow cross-origin browser requests, so we fetch it server-side.
// It takes 0.4-1s, so it is refreshed in the background and visitors never wait for it.
function refresh() {
  inflight ??= (async () => {
    const r = await fetch(UPSTREAM, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`Upstream responded ${r.status}`);
    const json = await r.json();
    if (!json?.data?.menu) throw new Error('Unexpected upstream payload');
    cache = { at: Date.now(), body: json.data.menu };
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

const refreshInBackground = () => refresh().catch((err) => console.error(err));
refreshInBackground();
setInterval(refreshInBackground, CACHE_MS);

app.get('/api/menu', async (_req, res) => {
  if (!cache.body) {
    // Only right after startup, or while the upstream has been failing since then.
    try {
      await refresh();
    } catch (err) {
      console.error(err);
      return res.status(502).json({ error: String(err.message || err) });
    }
  } else if (Date.now() - cache.at > CACHE_MS) {
    refreshInBackground(); // serve the stale copy now, fetch a fresh one for the next visitor
  }
  res.json(cache.body);
});

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
// Vite puts content-hashed files in /assets, so they never change and can be cached for good.
// index.html keeps the default (revalidate every time) so new deploys show up at once.
app.use(
  '/assets',
  express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }),
);
app.use(express.static(dist));
app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));

app.listen(PORT, () => console.log(`http://localhost:${PORT}`));
