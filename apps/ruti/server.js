import express from 'express';
import * as webpush from 'web-push';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const R2M_API_BASE = (
  process.env.R2M_API_BASE || 'https://orderapi.r2mordersystem.com/api/orderSystem/1.0/website'
).replace(/\/+$/, '');
const UPSTREAM = process.env.MENU_UPSTREAM || `${R2M_API_BASE}/generalDeclaration`;
const R2M_MENUS_URL = `${R2M_API_BASE}/menus`;
const R2M_LOGIN_URL = `${R2M_API_BASE}/login`;
const MYTOWER_RESTAURANT_URL =
  process.env.MYTOWER_RESTAURANT_URL || 'https://my-wiz.my-tower.co.il/restaurant?pmode=inner';
const CACHE_MS = Number(process.env.CACHE_MS) || 60_000;
const DECLARATION_CACHE_MS = Number(process.env.DECLARATION_CACHE_MS) || 60 * 60 * 1000;
const SESSION_KEEPALIVE_MS =
  process.env.SESSION_KEEPALIVE_MS !== undefined ? Number(process.env.SESSION_KEEPALIVE_MS) : 10 * 60 * 1000;
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const AUTH_FILE = path.join(DATA_DIR, 'r2m-auth.json');
const MENU_CACHE_FILE = path.join(DATA_DIR, 'last-menu.json');

const R2M_ORIGIN = 'https://order.r2mordersystem.com';
const R2M_HEADERS = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
  Origin: R2M_ORIGIN,
  Referer: `${R2M_ORIGIN}/`,
};
const MYTOWER_HEADERS = {
  Accept: '*/*',
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  'mt-mobile': 'uDqMjCoqMkUi8IqsAeqPHD3mtUXqSjOG',
  'X-Requested-With': 'XMLHttpRequest',
};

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
const FALLBACK_TITLES = { bistro: 'ביסטרו', grill: 'גריל', evening: 'תפריט ערב' };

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

// ---- R2M & MyTower auth state (reused across requests and persisted across restarts) --------
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function parseCookieString(raw) {
  if (!raw) return {};
  const cleaned = String(raw).trim().replace(/^cookie:\s*/i, '').trim();
  if (!cleaned) return {};
  if (!cleaned.includes('=')) return { PHPSESSID: cleaned };
  const jar = {};
  for (const part of cleaned.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) jar[name] = value;
  }
  return jar;
}

function serializeCookies(jar) {
  return Object.entries(jar ?? {})
    .filter(([k, v]) => k && v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function mergeSetCookies(jar, res) {
  const setCookies = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  let changed = false;
  for (const header of setCookies) {
    const parts = header.split(';');
    const pair = parts[0] ?? '';
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    const attrs = parts.slice(1).map((p) => p.trim().toLowerCase());
    const expired = value === '' || value === 'deleted' || attrs.includes('max-age=0');
    if (expired) {
      if (name in jar) {
        delete jar[name];
        changed = true;
      }
    } else if (jar[name] !== value) {
      jar[name] = value;
      changed = true;
    }
  }
  return changed;
}

function extractAccessCode(html) {
  const iframeMatch = html.match(/https?:\/\/order\.r2mordersystem\.com[^\s"'<>]*/i);
  if (iframeMatch) {
    try {
      const url = new URL(iframeMatch[0].replace(/&amp;/gi, '&'));
      const code = url.searchParams.get('access_code');
      if (code) return code.trim();
    } catch {
      // Fall through to regex fallback
    }
  }
  const paramMatch = html.match(/[?&]access_code=([A-Za-z0-9_-]+)/);
  return paramMatch ? paramMatch[1] : null;
}

function loadAuthState() {
  let persisted = {};
  try {
    persisted = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
  } catch {
    persisted = {};
  }
  const next = {
    mytowerCookieSourceHash:
      typeof persisted.mytowerCookieSourceHash === 'string' ? persisted.mytowerCookieSourceHash : null,
    mytowerCookies:
      persisted.mytowerCookies && typeof persisted.mytowerCookies === 'object' ? { ...persisted.mytowerCookies } : {},
    accessCode: typeof persisted.accessCode === 'string' && persisted.accessCode ? persisted.accessCode : null,
    sessionId: typeof persisted.sessionId === 'string' && persisted.sessionId ? persisted.sessionId : null,
    r2mCookies: persisted.r2mCookies && typeof persisted.r2mCookies === 'object' ? { ...persisted.r2mCookies } : {},
  };
  let dirty = false;
  const envCookie = process.env.MYTOWER_COOKIE?.trim() ?? '';
  if (envCookie) {
    const envHash = sha256(envCookie);
    if (envHash !== next.mytowerCookieSourceHash) {
      next.mytowerCookies = parseCookieString(envCookie);
      next.mytowerCookieSourceHash = envHash;
      dirty = true;
    }
  }
  if (!next.accessCode && process.env.R2M_ACCESS_CODE?.trim()) {
    next.accessCode = process.env.R2M_ACCESS_CODE.trim();
    dirty = true;
  }
  if (!next.sessionId && process.env.R2M_SESSION_ID?.trim()) {
    next.sessionId = process.env.R2M_SESSION_ID.trim();
    next.r2mCookies.PHPSESSID = next.sessionId;
    dirty = true;
  }
  return { state: next, dirty };
}

const initialAuth = loadAuthState();
const authState = initialAuth.state;
function saveAuthState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(`${AUTH_FILE}.tmp`, JSON.stringify(authState), { mode: 0o600 });
    fs.renameSync(`${AUTH_FILE}.tmp`, AUTH_FILE);
  } catch (err) {
    logError('failed to persist auth state', err.message);
  }
}
if (initialAuth.dirty) saveAuthState();

async function refreshAccessCodeFromMyTower() {
  const cookieHeader = serializeCookies(authState.mytowerCookies);
  if (!cookieHeader) {
    throw new Error('MYTOWER_COOKIE is not configured');
  }
  const r = await fetch(MYTOWER_RESTAURANT_URL, {
    headers: { ...MYTOWER_HEADERS, Cookie: cookieHeader },
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  if (mergeSetCookies(authState.mytowerCookies, r)) saveAuthState();
  if (r.status >= 300 && r.status < 400) {
    const loc = (r.headers.get('location') || 'unknown').split('?')[0];
    throw new Error(`MyTower session expired (HTTP ${r.status} redirect to ${loc})`);
  }
  if (!r.ok) {
    throw new Error(`MyTower restaurant endpoint responded ${r.status}`);
  }
  const html = await r.text();
  const code = extractAccessCode(html);
  if (!code) {
    throw new Error('Could not find access_code in MyTower restaurant page');
  }
  authState.accessCode = code;
  saveAuthState();
  log('r2m auth: refreshed access_code from MyTower');
  return code;
}

async function loginToR2m(accessCode) {
  const url = `${R2M_LOGIN_URL}?access_code=${encodeURIComponent(accessCode)}`;
  const headers = { ...R2M_HEADERS };
  const cookieHeader = serializeCookies(authState.r2mCookies);
  if (cookieHeader) headers.Cookie = cookieHeader;
  const r = await fetch(url, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  const cookiesChanged = mergeSetCookies(authState.r2mCookies, r);
  let json = null;
  try {
    json = await r.json();
  } catch {
    json = null;
  }
  if (r.ok && json?.status === 1 && json?.data?.success && json?.data?.session_id) {
    authState.sessionId = String(json.data.session_id);
    authState.r2mCookies.PHPSESSID = authState.sessionId;
    saveAuthState();
    log('r2m auth: obtained new session_id');
    return { ok: true, sessionId: authState.sessionId };
  }
  if (cookiesChanged) saveAuthState();
  const errId = String(json?.err?.id ?? '');
  const errContent = String(json?.err?.content ?? json?.message ?? '');
  if (errId === '805') {
    return {
      ok: false,
      closed: true,
      error: new Error(`R2M login unavailable (805): ${errContent || 'outside operating hours'}`),
    };
  }
  return {
    ok: false,
    closed: false,
    error: new Error(
      `R2M login failed (${r.status}${errId ? `, err ${errId}` : ''}): ${errContent || 'unexpected response'}`,
    ),
  };
}

async function requestR2mMenus(sessionId) {
  const jar = { ...authState.r2mCookies, PHPSESSID: sessionId };
  const r = await fetch(R2M_MENUS_URL, {
    headers: {
      ...R2M_HEADERS,
      'X-Session-ID': sessionId,
      Cookie: serializeCookies(jar),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (mergeSetCookies(authState.r2mCookies, r)) saveAuthState();
  let json = null;
  try {
    json = await r.json();
  } catch {
    json = null;
  }
  if (r.ok && json?.status === 1 && json?.data?.success && json?.data?.menus) {
    return { ok: true, menus: json.data.menus };
  }
  const errId = String(json?.err?.id ?? '');
  const errContent = String(json?.err?.content ?? json?.message ?? '');
  if (errId === '805') {
    return {
      ok: false,
      authExpired: false,
      error: new Error(`R2M menus unavailable (805): ${errContent || 'outside operating hours'}`),
    };
  }
  const authExpired =
    r.status === 401 ||
    r.status === 403 ||
    errId === 'session_required' ||
    errId === '801' ||
    /session/i.test(`${errId} ${errContent}`);
  return {
    ok: false,
    authExpired,
    error: new Error(
      `R2M menus failed (${r.status}${errId ? `, err ${errId}` : ''}): ${errContent || 'unexpected response'}`,
    ),
  };
}

// Reuses session_id first, falls back to cached access_code, and only hits MyTower when both fail.
async function fetchR2mMenusWithAuth() {
  if (authState.sessionId) {
    const res = await requestR2mMenus(authState.sessionId);
    if (res.ok) return res.menus;
    if (!res.authExpired) throw res.error;
    log('r2m auth: session expired, re-authenticating');
    authState.sessionId = null;
    delete authState.r2mCookies.PHPSESSID;
    saveAuthState();
  }

  if (authState.accessCode) {
    const loginRes = await loginToR2m(authState.accessCode);
    if (loginRes.ok) {
      const menuRes = await requestR2mMenus(loginRes.sessionId);
      if (menuRes.ok) return menuRes.menus;
      throw menuRes.error;
    }
    if (loginRes.closed) throw loginRes.error;
    log('r2m auth: cached access_code expired, refreshing from MyTower');
    authState.accessCode = null;
    saveAuthState();
  }

  const freshCode = await refreshAccessCodeFromMyTower();
  const loginRes = await loginToR2m(freshCode);
  if (!loginRes.ok) throw loginRes.error;
  const menuRes = await requestR2mMenus(loginRes.sessionId);
  if (!menuRes.ok) throw menuRes.error;
  return menuRes.menus;
}

const app = express();
function loadCachedMenu() {
  try {
    const saved = JSON.parse(fs.readFileSync(MENU_CACHE_FILE, 'utf8'));
    if (Array.isArray(saved?.sections) && saved.sections.length) {
      return { at: 0, body: { sections: saved.sections } };
    }
  } catch {
    // No persisted menu yet
  }
  return { at: 0, body: null };
}
let cache = loadCachedMenu();
let declarationCache = { at: 0, data: null };
let inflightMenu = null;
let lastDailyAttemptAt = 0;
let lastDailyAttemptHour = -1;

function saveMenuCache(body) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(`${MENU_CACHE_FILE}.tmp`, JSON.stringify(body));
    fs.renameSync(`${MENU_CACHE_FILE}.tmp`, MENU_CACHE_FILE);
  } catch (err) {
    logError('failed to persist menu cache', err.message);
  }
}

function updateMenuCache(sections) {
  cache = { at: Date.now(), body: { sections } };
  saveMenuCache(cache.body);
  // If today's menu just appeared, let the next daily-push tick send immediately without waiting for retry backoff.
  if (pushEnabled && state.lastSent !== israelNow().date && todaysNames(sections, israelNow().date).length > 0) {
    lastDailyAttemptAt = 0;
  }
  return cache.body;
}

async function getDeclaration({ fresh = false } = {}) {
  if (!fresh && declarationCache.data && Date.now() - declarationCache.at <= DECLARATION_CACHE_MS) {
    return declarationCache.data;
  }
  try {
    const r = await fetch(UPSTREAM, {
      headers: R2M_HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`Upstream generalDeclaration responded ${r.status}`);
    const json = await r.json();
    if (json?.data) {
      declarationCache = { at: Date.now(), data: json.data };
      return declarationCache.data;
    }
    throw new Error('Unexpected generalDeclaration payload');
  } catch (err) {
    logError('generalDeclaration fetch failed:', err.message);
    return declarationCache.data ?? {};
  }
}

// The upstream API doesn't allow cross-origin browser requests, so we fetch it server-side.
async function getMenu({ fresh = false } = {}) {
  if (!fresh && cache.body && Date.now() - cache.at <= CACHE_MS) {
    return cache.body;
  }
  if (inflightMenu) return inflightMenu;

  inflightMenu = (async () => {
    const declaration = await getDeclaration({ fresh: false });
    let combined;
    if (declaration?.menus || declaration?.menu) {
      combined = declaration;
    } else {
      const menus = await fetchR2mMenusWithAuth();
      combined = { ...declaration, menus };
    }
    const sections = toSections(combined);
    if (!sections.length) {
      throw new Error(`Unexpected upstream payload (data keys: ${Object.keys(combined ?? {})})`);
    }
    return updateMenuCache(sections);
  })();

  try {
    return await inflightMenu;
  } finally {
    inflightMenu = null;
  }
}

// Periodically pings R2M with the active session_id so the PHP session stays alive across
// closing hours (allowing /menus reads before 09:00 when /login rejects with 805).
let keepaliveRunning = false;
async function keepaliveSession() {
  if (keepaliveRunning || inflightMenu) return;
  const hasCreds = Boolean(
    authState.sessionId || authState.accessCode || Object.keys(authState.mytowerCookies).length,
  );
  if (!hasCreds) return;
  keepaliveRunning = true;
  try {
    if (authState.sessionId) {
      const res = await requestR2mMenus(authState.sessionId);
      if (res.ok) {
        const declaration = await getDeclaration({ fresh: false });
        const sections = toSections({ ...declaration, menus: res.menus });
        if (sections.length) updateMenuCache(sections);
        return;
      }
      if (!res.authExpired) {
        logError('r2m keepalive failed:', res.error.message);
        return;
      }
      log('r2m keepalive: session expired, re-authenticating');
      authState.sessionId = null;
      delete authState.r2mCookies.PHPSESSID;
      saveAuthState();
    }
    await getMenu({ fresh: true });
  } catch (err) {
    logError('r2m keepalive failed:', err.message);
  } finally {
    keepaliveRunning = false;
  }
}

if (SESSION_KEEPALIVE_MS > 0) {
  setInterval(() => keepaliveSession(), SESSION_KEEPALIVE_MS).unref();
}

app.get('/api/menu', async (_req, res) => {
  // Never let the browser or a proxy/CDN (e.g. the Cloudflare tunnel) keep an old menu.
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await getMenu());
  } catch (err) {
    logError('menu fetch failed:', err.message || err);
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
const SUBS_FILE = path.join(DATA_DIR, 'subscriptions.json');
// Hard cap, so a flood of fake subscriptions can't grow the file or the 7:00 send without limit.
const MAX_SUBSCRIPTIONS = Number(process.env.MAX_SUBSCRIPTIONS) || 2000;
const SEND_HOUR = process.env.SEND_HOUR !== undefined ? Number(process.env.SEND_HOUR) : 7; // Israel time
const DAILY_CHECK_MS = Number(process.env.DAILY_CHECK_MS) || 30_000;
const DAILY_RETRY_MS = Number(process.env.DAILY_RETRY_MS) || 5 * 60 * 1000;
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

async function menuNotification(sectionsOverride, todayOverride) {
  const { sections } = sectionsOverride ? { sections: sectionsOverride } : await getMenu();
  const relevant = todayOverride ? sections.filter((s) => s.menu?.menu_date === todayOverride) : sections;
  const source = relevant.length ? relevant : sections;
  const names = [...new Set(source.flatMap((s) => dishNames(s.menu)))];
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

async function checkMenuAndNotify({ fresh = true, source = 'poll' } = {}) {
  const { date: today, hour } = israelNow();
  let sections;
  try {
    ({ sections } = await getMenu({ fresh }));
  } catch (err) {
    return logError(`${source} failed:`, err.message);
  }
  const names = todaysNames(sections, today);
  if (!names.length) return; // no menu for today (yet)

  // First time today's menu is available at or after SEND_HOUR (even well after 7:00, e.g. at 9:00):
  // claim the day only now that today's menu is actually fetched, and send the daily notification.
  if (hour >= SEND_HOUR && state.lastSent !== today) {
    state.lastSent = today;
    state.menu = { date: today, names };
    saveState();
    try {
      const payload = await menuNotification(sections, today);
      log('daily push', JSON.stringify(payload.body), await sendToAll(payload));
    } catch (err) {
      logError('daily push failed', err);
    }
    return;
  }

  const rec = state.menu?.date === today ? state.menu : null;
  if (!rec) {
    // Baseline learned before SEND_HOUR (or after an upgrade where lastSent === today already).
    state.menu = { date: today, names };
    return saveState();
  }
  const prev = rec.names;
  const added = names.filter((n) => !prev.includes(n));
  const removed = prev.filter((n) => !names.includes(n));
  if (!added.length && !removed.length) return;
  state.menu = { date: today, names };
  saveState();
  // Before SEND_HOUR, stay quiet: the daily push at SEND_HOUR will carry the current menu.
  if (!(state.lastSent === today && hour >= SEND_HOUR)) return;
  try {
    const late = prev.length === 0;
    const payload = late ? await menuNotification(sections, today) : changeNotification(added, removed);
    log(late ? 'late menu push' : 'change push', JSON.stringify(payload.body), await sendToAll(payload));
  } catch (err) {
    logError('change push failed', err);
  }
}

async function maybeSendDaily() {
  const { date, hour } = israelNow();
  if (hour < SEND_HOUR || state.lastSent === date) return;
  const now = Date.now();
  const hourChanged = hour !== lastDailyAttemptHour;
  if (!hourChanged && now - lastDailyAttemptAt < DAILY_RETRY_MS) return;
  lastDailyAttemptAt = now;
  lastDailyAttemptHour = hour;
  await checkMenuAndNotify({ fresh: false, source: 'daily push' });
}

// Every POLL_MS: fetch the menu fresh and notify subscribers on today's new menu or dish changes.
async function pollMenu() {
  await checkMenuAndNotify({ fresh: true, source: 'menu poll' });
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
  setInterval(() => serial(maybeSendDaily), DAILY_CHECK_MS).unref();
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
