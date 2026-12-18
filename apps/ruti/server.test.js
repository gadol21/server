import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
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

test('server starts with VAPID keys and serves SPA and push endpoints', async (t) => {
  const port = await getFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruti-test-'));
  const vapid = generateVAPIDKeys();
  const adminToken = 'smoke-test-token';

  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      PUSH_ADMIN_TOKEN: adminToken,
      // Avoid background upstream fetch during the smoke test.
      POLL_MS: String(60 * 60 * 1000),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(() => {
    if (!child.killed) child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  await new Promise((resolve, reject) => {
    let stdout = '';
    const timer = setTimeout(() => {
      reject(new Error(`Server did not start in time.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 5000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.includes(`http://localhost:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });

    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (code=${code}, signal=${signal}).\nstderr: ${stderr}`));
    });
  });

  const base = `http://127.0.0.1:${port}`;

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
