import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateVAPIDKeys } from 'web-push';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(t, extraEnv = {}) {
  const port = await getFreePort();
  const dataDir = extraEnv.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'ruti-test-'));
  const ownsDataDir = !extraEnv.DATA_DIR;

  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      POLL_MS: String(60 * 60 * 1000),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stop = () => {
    if (!child.killed) child.kill('SIGTERM');
  };

  t.after(() => {
    stop();
    if (ownsDataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Server did not start in time.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 5000);

    const onStdout = (chunk) => {
      stdout += chunk.toString();
      if (stdout.includes(`http://localhost:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onStdout);

    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (code=${code}, signal=${signal}).\nstderr: ${stderr}`));
    });
  });

  return { base: `http://127.0.0.1:${port}`, dataDir, stop, getStdout: () => stdout };
}

function sampleMenus(dishName = 'פילה סלמון', menuDate = '2026-12-27') {
  return {
    bistro: {
      id: 1,
      menu_date: menuDate,
      is_active: true,
      dishes: [
        {
          menu_dish_id: 101,
          dish: { id: 1, is_active: true, translations: { 1: { name: dishName } } },
        },
      ],
      starter_dishes: [],
    },
    grill: null,
  };
}

async function startMockUpstreams(t, state) {
  const counts = { declaration: 0, mytower: 0, login: 0, menus: 0 };
  const lastSeen = { mytowerCookie: null, mytowerUa: null, menusSession: null, menusCookie: null };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');

    if (u.pathname === '/api/generalDeclaration') {
      counts.declaration++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 1,
          data: {
            success: true,
            translations: [{ key_code: 'dashboard_section_bistro', translations: { 1: 'ביסטרו' } }],
            parameters: { IS_BISTRO_RESTAURANT_DISPLAY: '1', ...(state.parameters ?? {}) },
          },
        }),
      );
      return;
    }

    if (u.pathname === '/restaurant') {
      counts.mytower++;
      lastSeen.mytowerCookie = req.headers.cookie || '';
      lastSeen.mytowerUa = req.headers['user-agent'] || '';
      if (!lastSeen.mytowerCookie.includes(`PHPSESSID=${state.expectedMyTowerCookie}`)) {
        res.writeHead(302, { Location: 'https://il-central-1.amazoncognito.com/oauth2/authorize?state=abc' });
        res.end();
        return;
      }
      const headers = { 'Content-Type': 'text/html; charset=utf-8' };
      if (state.rotateMyTowerCookieTo) {
        headers['Set-Cookie'] = `PHPSESSID=${state.rotateMyTowerCookieTo}; path=/; secure; HttpOnly`;
        state.expectedMyTowerCookie = state.rotateMyTowerCookieTo;
        state.rotateMyTowerCookieTo = null;
      }
      res.writeHead(200, headers);
      res.end(
        `<iframe id='restaurantFrame' src="https://order.r2mordersystem.com?access_code=${state.currentAccessCode}&lang_id=1&restaurant_access=all"></iframe>`,
      );
      return;
    }

    if (u.pathname === '/api/login' && req.method === 'POST') {
      counts.login++;
      const code = u.searchParams.get('access_code');
      if (state.closed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 0,
            data: [],
            err: { id: '805', content: 'מחוץ לשעות הפעילות' },
          }),
        );
        return;
      }
      if (code !== state.validAccessCode) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 0,
            data: [],
            err: { id: '801', content: 'תוקף ההתחברות פג' },
          }),
        );
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': [
          `PHPSESSID=${state.currentSessionId}; path=/; HttpOnly`,
          'nlbi_3304347=sticky123; path=/; HttpOnly',
        ],
      });
      res.end(
        JSON.stringify({
          status: 1,
          data: { success: true, session_id: state.currentSessionId },
        }),
      );
      return;
    }

    if (u.pathname === '/api/menus') {
      counts.menus++;
      lastSeen.menusSession = req.headers['x-session-id'] || '';
      lastSeen.menusCookie = req.headers.cookie || '';
      if (!lastSeen.menusSession || lastSeen.menusSession !== state.validSessionId) {
        if (state.expiredMenusAs803 && lastSeen.menusSession) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 0,
              data: [],
              err: { id: '803', content: 'עובד לא מחובר למערכת' },
            }),
          );
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 0,
            data: [],
            err: { id: 'session_required', content: 'Session ID header (X-Session-ID) is required' },
          }),
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 1,
          data: { success: true, menus: sampleMenus(state.dishName, state.menuDate) },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => server.close());

  return {
    r2mBase: `http://127.0.0.1:${port}/api`,
    mytowerUrl: `http://127.0.0.1:${port}/restaurant?pmode=inner`,
    counts,
    lastSeen,
  };
}

test('server starts with VAPID keys and serves SPA and push endpoints', async (t) => {
  const vapid = generateVAPIDKeys();
  const adminToken = 'smoke-test-token';
  const { base } = await startServer(t, {
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    PUSH_ADMIN_TOKEN: adminToken,
  });

  // Root and SPA catch-all route (exercises Express 5 /{*splat} wildcard)
  for (const route of ['/', '/some/nested/path']) {
    const res = await fetch(`${base}${route}`);
    assert.equal(res.status, 200, `GET ${route} should return 200`);
    const html = await res.text();
    assert.match(html, /<!doctype html>/i);
  }

  // Service worker route
  const sw = await fetch(`${base}/sw.js`);
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get('cache-control'), 'no-cache');

  // Push key endpoint (verifies web-push VAPID setup succeeded)
  const keyRes = await fetch(`${base}/api/push/key`);
  assert.equal(keyRes.status, 200);
  assert.deepEqual(await keyRes.json(), { key: vapid.publicKey });

  // Push status JSON endpoint
  const statusRes = await fetch(`${base}/api/push/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/example' }),
  });
  assert.equal(statusRes.status, 200);
  assert.deepEqual(await statusRes.json(), { subscribed: false });

  // Admin auth check
  const unauth = await fetch(`${base}/api/push/stats`);
  assert.equal(unauth.status, 403);

  const auth = await fetch(`${base}/api/push/stats`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(auth.status, 200);
  assert.deepEqual(await auth.json(), { subscribers: 0, max: 2000 });
});

test('reuses session_id, access_code, and rotated MyTower cookie across expiry and restarts', async (t) => {
  const mockState = {
    expectedMyTowerCookie: 'mt_cookie_1',
    rotateMyTowerCookieTo: 'mt_cookie_2',
    currentAccessCode: 'code_1',
    validAccessCode: 'code_1',
    currentSessionId: 'sess_1',
    validSessionId: 'sess_1',
    closed: false,
    dishName: 'פילה סלמון',
  };
  const mock = await startMockUpstreams(t, mockState);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruti-auth-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const envBase = {
    DATA_DIR: dataDir,
    R2M_API_BASE: mock.r2mBase,
    MYTOWER_RESTAURANT_URL: mock.mytowerUrl,
    MYTOWER_COOKIE: 'mt_cookie_1',
    CACHE_MS: '50',
    CLOSED_BACKOFF_MS: '0',
  };

  const srv1 = await startServer(t, envBase);

  // 1. Concurrent initial requests deduplicate into a single MyTower -> login -> menus flow.
  const [r1, r2] = await Promise.all([fetch(`${srv1.base}/api/menu`), fetch(`${srv1.base}/api/menu`)]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const body1 = await r1.json();
  assert.equal(body1.sections.length, 1);
  assert.equal(body1.sections[0].title, 'ביסטרו');
  assert.equal(body1.sections[0].menu.dishes[0].dish.translations['1'].name, 'פילה סלמון');
  assert.equal(mock.counts.mytower, 1);
  assert.equal(mock.counts.login, 1);
  assert.equal(mock.counts.menus, 1);
  assert.match(mock.lastSeen.mytowerUa, /Android/);
  assert.equal(mock.lastSeen.menusSession, 'sess_1');
  assert.match(mock.lastSeen.menusCookie, /PHPSESSID=sess_1/);
  assert.match(mock.lastSeen.menusCookie, /nlbi_3304347=sticky123/);

  // 2. After menu cache expires, session_id is reused with zero re-auth calls.
  await new Promise((r) => setTimeout(r, 70));
  mockState.dishName = 'שניצל עוף';
  const r3 = await fetch(`${srv1.base}/api/menu`);
  assert.equal(r3.status, 200);
  assert.equal((await r3.json()).sections[0].menu.dishes[0].dish.translations['1'].name, 'שניצל עוף');
  assert.equal(mock.counts.mytower, 1);
  assert.equal(mock.counts.login, 1);
  assert.equal(mock.counts.menus, 2);

  // 3. When session_id expires with HTTP 200 err 803 ("employee not logged in"), server re-logs in using cached access_code without hitting MyTower.
  await new Promise((r) => setTimeout(r, 70));
  mockState.expiredMenusAs803 = true;
  mockState.currentSessionId = 'sess_2';
  mockState.validSessionId = 'sess_2';
  const r4 = await fetch(`${srv1.base}/api/menu`);
  assert.equal(r4.status, 200);
  assert.equal(mock.counts.mytower, 1);
  assert.equal(mock.counts.login, 2);
  assert.equal(mock.lastSeen.menusSession, 'sess_2');
  mockState.expiredMenusAs803 = false;

  // 4. When both session_id and access_code expire, server refreshes access_code via the rotated MyTower cookie.
  await new Promise((r) => setTimeout(r, 70));
  mockState.currentAccessCode = 'code_2';
  mockState.validAccessCode = 'code_2';
  mockState.currentSessionId = 'sess_3';
  mockState.validSessionId = 'sess_3';
  const r5 = await fetch(`${srv1.base}/api/menu`);
  assert.equal(r5.status, 200);
  assert.equal(mock.counts.mytower, 2);
  assert.match(mock.lastSeen.mytowerCookie, /PHPSESSID=mt_cookie_2/);
  assert.equal(mock.lastSeen.menusSession, 'sess_3');

  // 5. Outside operating hours (err 805) does not wipe access_code or hit MyTower, and serves stale cache.
  await new Promise((r) => setTimeout(r, 70));
  mockState.validSessionId = 'sess_other';
  mockState.closed = true;
  const r6 = await fetch(`${srv1.base}/api/menu`);
  assert.equal(r6.status, 200); // stale cache served
  assert.equal(mock.counts.mytower, 2); // did NOT hit MyTower while closed

  // Once open again, the preserved access_code still works without calling MyTower.
  await new Promise((r) => setTimeout(r, 70));
  mockState.closed = false;
  mockState.currentSessionId = 'sess_4';
  mockState.validSessionId = 'sess_4';
  const r7 = await fetch(`${srv1.base}/api/menu`);
  assert.equal(r7.status, 200);
  assert.equal(mock.counts.mytower, 2);
  assert.equal(mock.lastSeen.menusSession, 'sess_4');

  // 6. Restarting the server against the same DATA_DIR reuses persisted session_id immediately.
  srv1.stop();
  await new Promise((r) => setTimeout(r, 100));
  const countsBeforeRestart = { ...mock.counts };
  const srv2 = await startServer(t, envBase);
  const r8 = await fetch(`${srv2.base}/api/menu`);
  assert.equal(r8.status, 200);
  assert.equal(mock.counts.mytower, countsBeforeRestart.mytower);
  assert.equal(mock.counts.login, countsBeforeRestart.login);
  assert.equal(mock.counts.menus, countsBeforeRestart.menus + 1);

  // 7. Updating MYTOWER_COOKIE env var overrides persisted cookie on restart.
  srv2.stop();
  await new Promise((r) => setTimeout(r, 100));
  mockState.expectedMyTowerCookie = 'mt_cookie_3';
  mockState.currentAccessCode = 'code_3';
  mockState.validAccessCode = 'code_3';
  mockState.currentSessionId = 'sess_5';
  mockState.validSessionId = 'sess_5';
  const srv3 = await startServer(t, { ...envBase, MYTOWER_COOKIE: 'Cookie: PHPSESSID=mt_cookie_3; _admin_lang=he' });
  const r9 = await fetch(`${srv3.base}/api/menu`);
  assert.equal(r9.status, 200);
  assert.match(mock.lastSeen.mytowerCookie, /PHPSESSID=mt_cookie_3/);
  assert.equal(mock.lastSeen.menusSession, 'sess_5');
});

test('respects operating hours: skips closed login/MyTower, serves persisted menu, suppresses post-close pushes', async (t) => {
  const israelHour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hourCycle: 'h23' }).format(
      new Date(),
    ),
  );
  const todayIsrael = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  // Build a 1-hour closed window guaranteed NOT to contain the current Israel hour.
  const closedStart = (israelHour + 2) % 23;
  const closedWindow = {
    RESTAURANT_OPEN_HOURS: `${String(closedStart).padStart(2, '0')}:00`,
    RESTAURANT_CLOSE_HOURS: `${String(closedStart + 1).padStart(2, '0')}:00`,
    EVENING_MENU_AVAILABLE: '0',
  };

  const mockState = {
    expectedMyTowerCookie: 'mt_cookie_1',
    currentAccessCode: 'code_1',
    validAccessCode: 'code_1',
    currentSessionId: 'sess_open',
    validSessionId: 'sess_open',
    closed: false,
    dishName: 'מנת צהריים',
    menuDate: todayIsrael,
    parameters: {}, // open initially
  };
  const mock = await startMockUpstreams(t, mockState);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruti-hours-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const vapid = generateVAPIDKeys();

  // 1. Seed a persisted menu while open.
  const srv1 = await startServer(t, {
    DATA_DIR: dataDir,
    R2M_API_BASE: mock.r2mBase,
    MYTOWER_RESTAURANT_URL: mock.mytowerUrl,
    MYTOWER_COOKIE: 'mt_cookie_1',
    CACHE_MS: '50',
  });
  const r1 = await fetch(`${srv1.base}/api/menu`);
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).sections[0].menu.dishes[0].dish.translations['1'].name, 'מנת צהריים');
  srv1.stop();
  await new Promise((r) => setTimeout(r, 100));

  // 2. Restart outside operating hours with expired session_id and a removed/changed dish on upstream.
  // Pre-seed subscriptions.json as if morning push already went out with 'מנת צהריים' + 'מנת ערב'.
  fs.writeFileSync(
    path.join(dataDir, 'subscriptions.json'),
    JSON.stringify({ subscriptions: [], lastSent: todayIsrael, menu: { date: todayIsrael, names: ['מנת צהריים', 'מנת ערב'] } }),
  );
  mockState.validSessionId = 'expired_session';
  mockState.parameters = closedWindow;
  const countsBeforeClosed = { ...mock.counts };

  const srv2 = await startServer(t, {
    DATA_DIR: dataDir,
    R2M_API_BASE: mock.r2mBase,
    MYTOWER_RESTAURANT_URL: mock.mytowerUrl,
    MYTOWER_COOKIE: 'mt_cookie_1',
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    SEND_HOUR: '0',
    DAILY_CHECK_MS: '40',
    DAILY_RETRY_MS: '50',
    POLL_MS: '60',
    CACHE_MS: '20',
  });

  // Let pollMenu + maybeSendDaily tick several times outside operating hours.
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(mock.counts.mytower, countsBeforeClosed.mytower, 'must not call MyTower outside operating hours');
  assert.equal(mock.counts.login, countsBeforeClosed.login, 'must not call R2M /login outside operating hours');
  assert.equal(srv2.getStdout().includes('change push'), false, 'must not send post-close change push');

  // Visitor /api/menu still succeeds (200) using persisted last-menu.json, without calling MyTower or /login.
  const r2 = await fetch(`${srv2.base}/api/menu`);
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).sections[0].menu.dishes[0].dish.translations['1'].name, 'מנת צהריים');
  assert.equal(mock.counts.mytower, countsBeforeClosed.mytower);
  assert.equal(mock.counts.login, countsBeforeClosed.login);
});

test('daily push waits through 805 and stale menu dates, then notifies once today menu arrives', async (t) => {
  const todayIsrael = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  const mockState = {
    expectedMyTowerCookie: 'mt_cookie_1',
    currentAccessCode: 'code_1',
    validAccessCode: 'code_1',
    currentSessionId: 'sess_push',
    validSessionId: 'sess_push',
    closed: true,
    dishName: 'מנה מאתמול',
    menuDate: '2020-01-01',
  };
  const mock = await startMockUpstreams(t, mockState);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruti-push-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const vapid = generateVAPIDKeys();
  const subsFile = path.join(dataDir, 'subscriptions.json');

  const srv = await startServer(t, {
    DATA_DIR: dataDir,
    R2M_API_BASE: mock.r2mBase,
    MYTOWER_RESTAURANT_URL: mock.mytowerUrl,
    MYTOWER_COOKIE: 'mt_cookie_1',
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    SEND_HOUR: '0',
    DAILY_CHECK_MS: '40',
    DAILY_RETRY_MS: '60',
    CLOSED_BACKOFF_MS: '0',
    CACHE_MS: '20',
    POLL_MS: String(60 * 60 * 1000),
  });

  // 1. While R2M returns 805 (closed), daily push must NOT claim lastSent for today.
  await new Promise((r) => setTimeout(r, 150));
  const stateWhileClosed = fs.existsSync(subsFile) ? JSON.parse(fs.readFileSync(subsFile, 'utf8')) : {};
  assert.notEqual(stateWhileClosed.lastSent, todayIsrael);

  // 2. Once open, while menu_date is still old (yesterday), daily push still waits.
  mockState.closed = false;
  await new Promise((r) => setTimeout(r, 150));
  const stateWhileOldDate = fs.existsSync(subsFile) ? JSON.parse(fs.readFileSync(subsFile, 'utf8')) : {};
  assert.notEqual(stateWhileOldDate.lastSent, todayIsrael);

  // 3. As soon as today's menu_date is published, daily push fires once and records lastSent + menu names.
  mockState.menuDate = todayIsrael;
  mockState.dishName = 'פילה סלמון טרי';
  await new Promise((r) => setTimeout(r, 250));
  const stateAfterPublish = JSON.parse(fs.readFileSync(subsFile, 'utf8'));
  assert.equal(stateAfterPublish.lastSent, todayIsrael);
  assert.deepEqual(stateAfterPublish.menu, { date: todayIsrael, names: ['פילה סלמון טרי'] });
  const pushLogCount = (srv.getStdout().match(/daily push /g) ?? []).length;
  assert.equal(pushLogCount, 1, `expected daily push to fire exactly once, got ${pushLogCount}`);
});
