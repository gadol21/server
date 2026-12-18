import express from 'express';
import * as webpush from 'web-push';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM =
  process.env.MENU_UPSTREAM ||
  'https://orderapi.r2mordersystem.com/api/orderSystem/1.0/website/generalDeclaration';
const CACHE_MS = 60_000;
const PORT = process.env.PORT || 3000;

const israelParts = () =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );

const ts = () => {
  const p = israelParts();
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
};
const log = (...args) => console.log(`[${ts()}]`, ...args);
const logError = (...args) => console.error(`[${ts()}]`, ...args);

// The API lists every restaurant's menu under data.menus (it used to be a single data.menu).
// Each one becomes a section titled with its Hebrew name; restaurants the API flags as not
// displayed (IS_<KEY>_RESTAURANT_DISPLAY = 0) are skipped.
const FALLBACK_TITLES = { evening: 'תפריט ערב' };

function toSections(data) {
  const titles = Object.fromEntries(
    (data?.translations ?? []).map((t) => [t.key_code, t.translations?.['1']]),
  );
  const entries = data?.menus ? Object.entries(data.menus) : data?.menu ? [['menu', data.menu]] : [];
  return entries
    .filter(([key, menu]) => menu && data?.parameters?.[`IS_${key.toUpperCase()}_RESTAURANT_DISPLAY`] !== '0')
    .map(([key, menu]) => ({
      key,
      title: titles[`dashboard_section_${key}`] ?? FALLBACK_TITLES[key] ?? null,
      menu,
    }));
}

const app = express();
let cache = { at: 0, body: null };

// The upstream API doesn't allow cross-origin browser requests, so we fetch it server-side.
async function getMenu({ fresh = false } = {}) {
  if (fresh || !cache.body || Date.now() - cache.at > CACHE_MS) {
    const r = await fetch(UPSTREAM, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`Upstream responded ${r.status}`);
    const json = await r.json();
    const sections = toSections(json?.data);
    if (!sections.length) {
      throw new Error(`Unexpected upstream payload (data keys: ${Object.keys(json?.data ?? {})})`);
    }
    cache = { at: Date.now(), body: { sections } };
  }
  return cache.body;
}

app.get('/api/menu', async (_req, res) => {
  // Never let the browser or a proxy/CDN (e.g. the Cloudflare tunnel) keep an old menu.
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await getMenu());
  } catch (err) {
    logError(err);
    if (cache.body) return res.json(cache.body); // serve stale on failure
    res.status(502).json({ error: String(err.message || err) });
  }
});

// ---- Web Push: a daily "today's menu" notification ----------------------------------------
// Needs VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (npx web-push generate-vapid-keys). Without them
// the endpoints answer 503 and nothing is scheduled. Subscriptions live in DATA_DIR (a volume).
const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, PUSH_ADMIN_TOKEN } = process.env;
const pushEnabled = Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);
if (pushEnabled) {
  webpush.setVapidDetails(VAPID_SUBJECT || 'mailto:admin@example.com', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}
const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const SUBS_FILE = path.join(DATA_DIR, 'subscriptions.json');
// Hard cap, so a flood of fake subscriptions can't grow the file or the 7:00 send without limit.
const MAX_SUBSCRIPTIONS = Number(process.env.MAX_SUBSCRIPTIONS) || 2000;
const SEND_HOUR = 7; // Israel time
const POLL_MS = Number(process.env.POLL_MS) || 30 * 60 * 1000; // how often to look for menu changes
const PUSH_HOSTS = ['googleapis.com', 'mozilla.com', 'apple.com', 'windows.com'];

const loadState = () => {
  try {
    return JSON.parse(fs.readFileSync(SUBS_FILE, 'utf8'));
  } catch {
    return { subscriptions: [], lastSent: null };
  }
};
let state = loadState();
const saveState = () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(`${SUBS_FILE}.tmp`, JSON.stringify(state));
  fs.renameSync(`${SUBS_FILE}.tmp`, SUBS_FILE);
};

const validSubscription = (s) => {
  try {
    const u = new URL(s.endpoint);
    return (
      u.protocol === 'https:' &&
      s.endpoint.length < 1000 &&
      PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)) &&
      typeof s.keys?.p256dh === 'string' &&
      typeof s.keys?.auth === 'string'
    );
  } catch {
    return false;
  }
};

// Starter dishes (menu.starter_dishes) are intentionally excluded from push notifications.
const dishNames = (menu) => {
  const lists = menu.categories ? menu.categories.flatMap((c) => c.dishes ?? []) : (menu.dishes ?? []);
  return lists.filter((d) => d.dish?.is_active !== false).map((d) => d.dish?.translations?.['1']?.name).filter(Boolean);
};

// Names of today's dishes (sections whose menu is dated today), unique and sorted, so two
// snapshots compare equal when nothing visible changed.
const todaysNames = (sections, today) =>
  [...new Set(sections.filter((s) => s.menu?.menu_date === today).flatMap((s) => dishNames(s.menu)))].sort();

const TAG = 'daily-menu'; // one notification slot: a newer one replaces the older one

async function menuNotification() {
  const { sections } = await getMenu();
  const names = [...new Set(sections.flatMap((s) => dishNames(s.menu)))];
  const shown = names.slice(0, 4).join(' · ');
  const more = names.length > 4 ? ` ועוד ${names.length - 4}` : '';
  return { title: 'התפריט להיום מוכן', body: names.length ? `${shown}${more}` : 'הצצה לתפריט היומי', url: '/', tag: TAG };
}

const list = (xs) => xs.slice(0, 3).join(', ') + (xs.length > 3 ? ` ועוד ${xs.length - 3}` : '');
function changeNotification(added, removed) {
  const parts = [];
  if (added.length) parts.push(`נוספו: ${list(added)}`);
  if (removed.length) parts.push(`הוסרו: ${list(removed)}`);
  // renotify: same tag as the morning one, so it replaces it, but still alerts the user again.
  return { title: 'התפריט להיום השתנה', body: parts.join(' · '), url: '/', tag: TAG, renotify: true };
}

async function sendToAll(payload) {
  const body = JSON.stringify(payload);
  const dead = new Set();
  let sent = 0;
  let failed = 0;
  await Promise.all(
    state.subscriptions.map((sub) =>
      webpush.sendNotification(sub, body, { TTL: 2 * 60 * 60, urgency: 'high' }).then(
        () => {
          sent++;
        },
        (err) => {
          if (err.statusCode === 404 || err.statusCode === 410) dead.add(sub.endpoint);
          else {
            failed++;
            logError('push failed', new URL(sub.endpoint).hostname, err.statusCode ?? err.message);
          }
        },
      ),
    ),
  );
  if (dead.size) {
    state.subscriptions = state.subscriptions.filter((s) => !dead.has(s.endpoint));
    saveState();
  }
  return { sent, failed, removed: dead.size };
}

// Israel's local date and hour. Checking every 30s (instead of one long timer) copes with DST
// and restarts: if the server was down at 7:00 it still sends later that morning, once.
const israelNow = () => {
  const p = israelParts();
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
};

async function maybeSendDaily() {
  const { date, hour } = israelNow();
  if (hour < SEND_HOUR || hour >= SEND_HOUR + 3 || state.lastSent === date) return;
  state.lastSent = date; // claim the day first so a slow send can't run twice
  saveState();
  try {
    // Remember what the morning notification announced (possibly nothing, if today's menu isn't up yet).
    state.menu = { date, names: todaysNames((await getMenu()).sections, date) };
    saveState();
    log('daily push', await sendToAll(await menuNotification()));
  } catch (err) {
    logError('daily push failed', err);
  }
}

// Every POLL_MS: fetch the menu fresh and tell subscribers if today's dishes differ from what we
// last announced. Sold-out status and descriptions are ignored; only added/removed dishes count.
async function pollMenu() {
  const { date: today, hour } = israelNow();
  let names;
  try {
    names = todaysNames((await getMenu({ fresh: true })).sections, today);
  } catch (err) {
    return logError('menu poll failed', err.message);
  }
  if (!names.length) return; // no menu for today (yet)
  const rec = state.menu?.date === today ? state.menu : null;
  if (!rec) {
    // No baseline for today (first run, or an upgrade/restart): learn it silently rather than
    // announcing the whole menu as new.
    state.menu = { date: today, names };
    return saveState();
  }
  const prev = rec.names;
  const added = names.filter((n) => !prev.includes(n));
  const removed = prev.filter((n) => !names.includes(n));
  if (!added.length && !removed.length) return;
  state.menu = { date: today, names };
  saveState();
  // Before the morning push, stay quiet: that push will carry the current menu anyway.
  if (!(state.lastSent === today && hour >= SEND_HOUR)) return;
  try {
    // The morning push went out with no menu for today (published late): say it's ready, not changed.
    const late = prev.length === 0;
    const payload = late ? await menuNotification() : changeNotification(added, removed);
    log(late ? 'late menu push' : 'change push', JSON.stringify(payload.body), await sendToAll(payload));
  } catch (err) {
    logError('change push failed', err);
  }
}

// One at a time, so a poll can't interleave with the morning send.
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn).catch((err) => logError('push task failed', err)));

app.use('/api/push', express.json({ limit: '4kb' }));
app.use('/api/push', (_req, res, next) => (pushEnabled ? next() : res.status(503).json({ error: 'push disabled' })));
app.get('/api/push/key', (_req, res) => res.json({ key: VAPID_PUBLIC_KEY }));
app.post('/api/push/subscribe', (req, res) => {
  const sub = req.body;
  if (!validSubscription(sub)) return res.status(400).json({ error: 'invalid subscription' });
  const entry = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
  const known = state.subscriptions.some((s) => s.endpoint === entry.endpoint);
  // Re-subscribing an existing device always works (it only refreshes its keys); new ones need room.
  if (!known && state.subscriptions.length >= MAX_SUBSCRIPTIONS) {
    return res.status(503).json({ error: 'limit' });
  }
  state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== entry.endpoint);
  state.subscriptions.push(entry);
  saveState();
  res.status(201).json({ ok: true });
});
// The server's list is the source of truth for "am I subscribed?"; the browser's own state can be stale.
app.post('/api/push/status', (req, res) =>
  res.json({ subscribed: state.subscriptions.some((s) => s.endpoint === req.body?.endpoint) }),
);
app.post('/api/push/unsubscribe', (req, res) => {
  state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== req.body?.endpoint);
  saveState();
  res.json({ ok: true });
});
// Admin endpoints need `Authorization: Bearer $PUSH_ADMIN_TOKEN`; without the variable they're off.
const isAdmin = (req) => {
  if (!PUSH_ADMIN_TOKEN) return false;
  const a = Buffer.from(req.get('Authorization') ?? '');
  const b = Buffer.from(`Bearer ${PUSH_ADMIN_TOKEN}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
// How many devices are subscribed: curl -H "Authorization: Bearer $PUSH_ADMIN_TOKEN" /api/push/stats
app.get('/api/push/stats', (req, res) => {
  if (!isAdmin(req)) return res.sendStatus(403);
  res.set('Cache-Control', 'no-store');
  res.json({ subscribers: state.subscriptions.length, max: MAX_SUBSCRIPTIONS });
});
// Manual trigger for testing: curl -X POST -H "Authorization: Bearer $PUSH_ADMIN_TOKEN" /api/push/test
app.post('/api/push/test', async (req, res) => {
  if (!isAdmin(req)) return res.sendStatus(403);
  try {
    res.json(await sendToAll(await menuNotification()));
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});
if (pushEnabled) {
  setInterval(() => serial(maybeSendDaily), 30_000).unref();
  setInterval(() => serial(pollMenu), POLL_MS).unref();
  setTimeout(() => serial(pollMenu), 10_000).unref(); // seed the baseline right after (re)start
}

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
app.get('/{*splat}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));

app.listen(PORT, () => log(`http://localhost:${PORT}`));
