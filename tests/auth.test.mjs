import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];

// The RFC 6238 test seed "12345678901234567890" written in base32.
const CODE_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

// A small, separate code maker for the tests, so the server code is checked
// against another implementation of the same 30-second code.
function testKey(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of secret) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function codeAtStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', testKey(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const number =
    ((mac[offset] & 127) << 24) |
    ((mac[offset + 1] & 255) << 16) |
    ((mac[offset + 2] & 255) << 8) |
    (mac[offset + 3] & 255);
  return String(number % 1000000).padStart(6, '0');
}

function currentStep() {
  return Math.floor(Date.now() / 1000 / 30);
}

function anyCurrentCode(secret) {
  const step = currentStep();
  return [step - 1, step, step + 1].map((s) => codeAtStep(secret, s));
}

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
  assert.deepEqual(await res.json(), { required: true, signedIn: false, codeRequired: false });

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

  // Right password: a 1 year cookie. HTTPS adds Secure.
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
    'Max-Age=31536000',
    'Secure',
  ]) {
    assert.ok(setCookie.includes(part), `cookie should include ${part}`);
  }
  const cookie = setCookie.split(';')[0];

  res = await fetch(url('/api/auth/status'), { headers: { Cookie: cookie } });
  assert.deepEqual(await res.json(), { required: true, signedIn: true, codeRequired: false });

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
  const server = await startServer({ LIFEOS_CODE_SECRET: CODE_SECRET });
  const url = (p) => server.base + p;

  let res = await fetch(url('/api/auth/status'));
  assert.deepEqual(await res.json(), { required: false, signedIn: true, codeRequired: false });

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

test('code step needs the password and the 6-digit code from the Mac', async () => {
  const server = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_CODE_SECRET: CODE_SECRET,
    TRUST_PROXY: '1',
  });
  const url = (p) => server.base + p;

  let res = await fetch(url('/api/auth/status'));
  assert.deepEqual(await res.json(), { required: true, signedIn: false, codeRequired: true });

  const login = (body, ip) =>
    fetch(url('/api/auth/login'), {
      method: 'POST',
      headers: jsonHeaders({ 'X-Forwarded-For': ip }),
      body: JSON.stringify(body),
    });

  // The password alone is not enough.
  res = await login({ password: 'forest-green-2026' }, '203.0.113.20');
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.deepEqual(await res.json(), {
    error: 'That code is not right. Open Life OS on your Mac for the new code.',
  });

  // The code alone is not enough either.
  const [code] = anyCurrentCode(CODE_SECRET);
  res = await login({ password: 'wrong-password', code }, '203.0.113.21');
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.deepEqual(await res.json(), { error: 'That password is not right.' });

  // A wrong code is refused and counts as a failed try.
  const wrongCode = anyCurrentCode(CODE_SECRET)[1] === '000000' ? '111111' : '000000';
  res = await login({ password: 'forest-green-2026', code: wrongCode }, '203.0.113.22');
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);

  // Right password and right code: signed in.
  res = await login({ password: 'forest-green-2026', code: anyCurrentCode(CODE_SECRET)[1] }, '203.0.113.23');
  assert.equal(res.status, 200);
  assert.ok((res.headers.get('set-cookie') || '').startsWith('lifeos_session=v1.'));

  // A code typed with a space also works.
  const spaced = anyCurrentCode(CODE_SECRET)[1];
  res = await login(
    { password: 'forest-green-2026', code: `${spaced.slice(0, 3)} ${spaced.slice(3)}` },
    '203.0.113.24'
  );
  assert.equal(res.status, 200);
});

test('an invalid code secret fails closed with a clear message', async () => {
  const server = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_CODE_SECRET: 'not base32!',
  });
  const url = (p) => server.base + p;

  let res = await fetch(url('/api/auth/status'));
  assert.deepEqual(await res.json(), { required: true, signedIn: false, codeRequired: true });

  res = await fetch(url('/api/auth/login'), {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ password: 'forest-green-2026', code: '123456' }),
  });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.match((await res.json()).error, /LIFEOS_CODE_SECRET/);
});

test('the website never serves the Mac sign-in code', async () => {
  const server = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_CODE_SECRET: CODE_SECRET,
    TRUST_PROXY: '1',
  });
  const url = (p) => server.base + p;

  // Signed out: the route is not there.
  let res = await fetch(url('/api/device-code'));
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'Not found.' });

  // Signed in: still not there on the website.
  res = await fetch(url('/api/auth/login'), {
    method: 'POST',
    headers: jsonHeaders({ 'X-Forwarded-For': '203.0.113.30' }),
    body: JSON.stringify({ password: 'forest-green-2026', code: anyCurrentCode(CODE_SECRET)[1] }),
  });
  assert.equal(res.status, 200);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  res = await fetch(url('/api/device-code'), { headers: { Cookie: cookie } });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'Not found.' });
});

test('the Mac app serves its own code when no password is set', async () => {
  const server = await startServer({});
  const url = (p) => server.base + p;

  let res = await fetch(url('/api/device-code'));
  assert.equal(res.status, 200);
  const first = await res.json();
  assert.match(first.secret, /^[A-Z2-7]{32}$/);
  assert.match(first.code, /^\d{6}$/);
  assert.ok(first.secondsLeft >= 1 && first.secondsLeft <= 30);
  assert.ok(anyCurrentCode(first.secret).includes(first.code));

  // The secret stays the same on the next look.
  res = await fetch(url('/api/device-code'));
  const second = await res.json();
  assert.equal(second.secret, first.secret);
  assert.ok(anyCurrentCode(second.secret).includes(second.code));
});
