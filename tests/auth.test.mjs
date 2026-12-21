import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];

after(() => {
  for (const server of servers) {
    try {
      server.child.kill();
    } catch {}
    try {
      fs.rmSync(server.dir, { recursive: true, force: true });
    } catch {}
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startServer(extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-auth-test-'));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dir,
      PORT: String(port),
      HOST: '127.0.0.1',
      DIST_DIR: path.join(os.tmpdir(), 'lifeos-no-dist-for-tests'),
      LIFEOS_PASSWORD: '',
      TRUST_PROXY: '',
      ...extraEnv,
    },
    stdio: 'ignore',
  });
  const server = { child, dir, base: `http://127.0.0.1:${port}` };
  servers.push(server);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('The test server stopped early.');
    try {
      const res = await fetch(server.base + '/api/auth/status');
      if (res.ok) return server;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('The test server did not start.');
}

function jsonHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', ...extra };
}

test('password gate locks the API and accepts the right password', async () => {
  const server = await startServer({ LIFEOS_PASSWORD: 'forest-green-2026', TRUST_PROXY: '1' });
  const url = (p) => server.base + p;

  let res = await fetch(url('/api/auth/status'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { required: true, signedIn: false });

  res = await fetch(url('/api/settings'));
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'Sign in first.' });

  // Writes need the cookie too.
  res = await fetch(url('/api/todos'), {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ text: 'Sneak in' }),
  });
  assert.equal(res.status, 401);

  // Wrong password: 401 and no cookie.
  res = await fetch(url('/api/auth/login'), {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ password: 'wrong-password' }),
  });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.deepEqual(await res.json(), { error: 'That password is not right.' });

  // Right password: a 30 day cookie. HTTPS adds Secure.
  res = await fetch(url('/api/auth/login'), {
    method: 'POST',
    headers: jsonHeaders({
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-For': '203.0.113.7',
    }),
    body: JSON.stringify({ password: 'forest-green-2026' }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie') || '';
  for (const part of [
    'lifeos_session=v1.',
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=2592000',
    'Secure',
  ]) {
    assert.ok(setCookie.includes(part), `cookie should include ${part}`);
  }
  const cookie = setCookie.split(';')[0];

  res = await fetch(url('/api/auth/status'), { headers: { Cookie: cookie } });
  assert.deepEqual(await res.json(), { required: true, signedIn: true });

  res = await fetch(url('/api/settings'), { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).auto_backup_enabled, false);

  res = await fetch(url('/api/todos'), {
    method: 'POST',
    headers: jsonHeaders({ Cookie: cookie }),
    body: JSON.stringify({ text: 'Signed in task' }),
  });
  assert.equal(res.status, 200);

  // A token with a changed expiry is refused.
  const longer = cookie.replace(/^lifeos_session=v1\.(\d+)/, (m, expires) => {
    return `lifeos_session=v1.${Number(expires) + 1000}`;
  });
  res = await fetch(url('/api/settings'), { headers: { Cookie: longer } });
  assert.equal(res.status, 401);
  res = await fetch(url('/api/settings'), {
    headers: { Cookie: 'lifeos_session=v1.1.not-a-token' },
  });
  assert.equal(res.status, 401);

  // Sign out clears the cookie.
  res = await fetch(url('/api/auth/logout'), { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  const cleared = res.headers.get('set-cookie') || '';
  assert.ok(cleared.includes('lifeos_session=;'));
  assert.ok(cleared.includes('Max-Age=0'));
});

test('no password keeps the local app open', async () => {
  const server = await startServer({});
  const url = (p) => server.base + p;

  let res = await fetch(url('/api/auth/status'));
  assert.deepEqual(await res.json(), { required: false, signedIn: true });

  res = await fetch(url('/api/settings'));
  assert.equal(res.status, 200);

  res = await fetch(url('/api/todos'), {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ text: 'Local task' }),
  });
  assert.equal(res.status, 200);
});

test('many wrong passwords block a client for a while', async () => {
  const server = await startServer({ LIFEOS_PASSWORD: 'forest-green-2026', TRUST_PROXY: '1' });
  const login = (password, ip) =>
    fetch(server.base + '/api/auth/login', {
      method: 'POST',
      headers: jsonHeaders({ 'X-Forwarded-For': ip }),
      body: JSON.stringify({ password }),
    });

  for (let i = 0; i < 8; i++) {
    const res = await login('wrong-password', '198.51.100.9');
    assert.equal(res.status, 401);
  }
  let res = await login('forest-green-2026', '198.51.100.9');
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: 'Too many tries. Wait 15 minutes and try again.' });

  // Another address is not blocked.
  res = await login('forest-green-2026', '198.51.100.10');
  assert.equal(res.status, 200);
});
