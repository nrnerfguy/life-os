import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-code-test-'));
process.env.DATA_DIR = tempDir;
process.env.LIFEOS_PASSWORD = '';
process.env.LIFEOS_CODE_SECRET = '';

const auth = await import('../server/auth.js');
const { db, setSetting } = await import('../server/db.js');

after(() => {
  delete process.env.LIFEOS_CODE_SECRET;
  try {
    db.close();
  } catch {}
  fs.rmSync(tempDir, { recursive: true, force: true });
});

// The RFC 6238 test seed "12345678901234567890" written in base32.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

// The RFC 6238 examples use 8 digits. A 6-digit code is the same number modulo
// one million, so the last 6 digits must match.
test('codes match the RFC 6238 examples', () => {
  const vectors = [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ];
  for (const [seconds, expected] of vectors) {
    assert.equal(auth.codeAt(RFC_SECRET, seconds * 1000), expected, `time ${seconds}`);
  }
});

test('base32 secrets round trip and bad secrets give no code', () => {
  const bytes = Buffer.from('Life OS phone code test!');
  const secret = auth.encodeBase32(bytes);
  assert.match(secret, /^[A-Z2-7]+$/);
  assert.deepEqual(auth.decodeBase32(secret), bytes);
  assert.equal(auth.decodeBase32('not base32!'), null);
  assert.equal(auth.decodeBase32(''), null);
  assert.equal(auth.codeAt('not base32!'), '');
  const status = auth.codeStatus('not base32!');
  assert.deepEqual(status, { code: '', secondsLeft: 0 });
});

test('codeStatus shows a 6-digit code with the seconds left', () => {
  const at = 1_800_000_000_000; // a whole minute, so the step just started
  const status = auth.codeStatus(RFC_SECRET, at);
  assert.match(status.code, /^\d{6}$/);
  assert.equal(status.code, auth.codeAt(RFC_SECRET, at));
  assert.equal(status.secondsLeft, 30);
  assert.equal(auth.codeStatus(RFC_SECRET, at + 7_500).secondsLeft, 23);
});

test('code check takes spaces and the step before and after', () => {
  const now = 1_800_000_000_000;
  process.env.LIFEOS_CODE_SECRET = RFC_SECRET;

  const current = auth.codeAt(RFC_SECRET, now);
  assert.equal(auth.codeMatches(current, now), true);
  assert.equal(auth.codeMatches(`${current.slice(0, 3)} ${current.slice(3)}`, now), true);
  assert.equal(auth.codeMatches(`${current.slice(0, 3)}-${current.slice(3)}`, now), true);
  assert.equal(auth.codeMatches(auth.codeAt(RFC_SECRET, now - 30_000), now), true);
  assert.equal(auth.codeMatches(auth.codeAt(RFC_SECRET, now + 30_000), now), true);
  assert.equal(auth.codeMatches(auth.codeAt(RFC_SECRET, now - 60_000), now), false);
  assert.equal(auth.codeMatches(auth.codeAt(RFC_SECRET, now + 60_000), now), false);
  assert.equal(auth.codeMatches('abcdef', now), false);
  assert.equal(auth.codeMatches('', now), false);

  // A wrong secret never matches.
  process.env.LIFEOS_CODE_SECRET = auth.encodeBase32(Buffer.from('another secret value'));
  assert.equal(auth.codeMatches(current, now), false);
  process.env.LIFEOS_CODE_SECRET = '';
});

test('the code step turns on only with a password and a secret', () => {
  process.env.LIFEOS_PASSWORD = '';
  process.env.LIFEOS_CODE_SECRET = RFC_SECRET;
  assert.equal(auth.codeStepOn(), false);

  process.env.LIFEOS_PASSWORD = 'forest-green-2026';
  assert.equal(auth.codeStepOn(), true);
  assert.equal(auth.codeSecretValid(), true);

  process.env.LIFEOS_CODE_SECRET = 'not base32!';
  assert.equal(auth.codeStepOn(), true);
  assert.equal(auth.codeSecretValid(), false);

  process.env.LIFEOS_CODE_SECRET = '';
  assert.equal(auth.codeStepOn(), false);
  process.env.LIFEOS_PASSWORD = '';
});

test('the Mac code secret is made once and stays the same', () => {
  const first = auth.ensureLocalCodeSecret();
  assert.match(first, /^[A-Z2-7]{32}$/);
  assert.equal(auth.localCodeSecret(), first);
  assert.equal(auth.ensureLocalCodeSecret(), first);
  assert.equal(auth.codeAt(first, 1_800_000_000_000).length, 6);

  // A broken stored secret is replaced with a new good one.
  setSetting('device_code_secret', 'broken!');
  const second = auth.ensureLocalCodeSecret();
  assert.match(second, /^[A-Z2-7]{32}$/);
  assert.notEqual(second, first);
});
