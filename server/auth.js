// Optional password gate for a website copy of Life OS.
// Set LIFEOS_PASSWORD to turn it on. Without it, the app stays open on this Mac.
import crypto from 'node:crypto';
import { getSetting, setSetting } from './db.js';

export const SESSION_COOKIE = 'lifeos_session';
const SESSION_DAYS = 365;
const SESSION_MAX_AGE = SESSION_DAYS * 24 * 60 * 60;
const MAX_FAILURES = 8;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;

export function authRequired() {
  return Boolean(process.env.LIFEOS_PASSWORD);
}

function passwordHash(value) {
  return crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest();
}

// Compare hashes, so the time taken does not show how much of the password is right.
export function passwordMatches(input) {
  const expected = passwordHash(process.env.LIFEOS_PASSWORD || '');
  const actual = passwordHash(input);
  return crypto.timingSafeEqual(expected, actual);
}

// A random secret lives in the data file. Mix in the password, so a new password
// signs out old browser sessions. During a restore, the backup never changes it.
function sessionKey() {
  let secret = getSetting('auth_secret') || '';
  if (!/^[a-f0-9]{64}$/.test(secret)) {
    secret = crypto.randomBytes(32).toString('hex');
    setSetting('auth_secret', secret);
  }
  return crypto
    .createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(`lifeos-session:${process.env.LIFEOS_PASSWORD || ''}`)
    .digest();
}

function signToken(now = Date.now()) {
  const expires = Math.floor(now / 1000) + SESSION_MAX_AGE;
  const mac = crypto.createHmac('sha256', sessionKey()).update(`v1.${expires}`).digest('base64url');
  return `v1.${expires}.${mac}`;
}

function tokenIsValid(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const expires = Number(parts[1]);
  if (!Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto.createHmac('sha256', sessionKey()).update(`v1.${expires}`).digest();
  let given;
  try {
    given = Buffer.from(parts[2], 'base64url');
  } catch {
    return false;
  }
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function readCookie(req, name) {
  for (const part of String(req.headers?.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return '';
    }
  }
  return '';
}

export function sessionValid(req) {
  if (!authRequired()) return true;
  return tokenIsValid(readCookie(req, SESSION_COOKIE));
}

function cookieText(req, value, maxAge) {
  const parts = [
    `${SESSION_COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (req.secure) parts.push('Secure');
  return parts.join('; ');
}

export function setSessionCookie(req, res) {
  res.setHeader('Set-Cookie', cookieText(req, signToken(), SESSION_MAX_AGE));
}

export function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', cookieText(req, '', 0));
}

// Slow down password guessing from one address: 8 wrong tries, then a 15 minute wait.
const failures = new Map();

function activeFailure(ip) {
  const item = failures.get(ip);
  if (!item) return null;
  const now = Date.now();
  if (now - item.firstAt > FAILURE_WINDOW_MS && item.blockedUntil <= now) {
    failures.delete(ip);
    return null;
  }
  return item;
}

export function loginWaitSeconds(ip) {
  const item = activeFailure(ip);
  if (!item || !item.blockedUntil) return 0;
  const left = item.blockedUntil - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

export function recordLoginFailure(ip) {
  const now = Date.now();
  let item = activeFailure(ip);
  if (!item || now - item.firstAt > FAILURE_WINDOW_MS) {
    item = { fails: 0, firstAt: now, blockedUntil: 0 };
  }
  item.fails += 1;
  if (item.fails >= MAX_FAILURES) item.blockedUntil = now + BLOCK_MS;
  failures.set(ip, item);
  if (failures.size > 2000) {
    for (const [key, value] of failures) {
      if (now - value.firstAt > FAILURE_WINDOW_MS && value.blockedUntil <= now) failures.delete(key);
    }
  }
}

export function clearLoginFailures(ip) {
  failures.delete(ip);
}

// ---------- 6-digit code step ----------
// When LIFEOS_CODE_SECRET is set on the website, sign-in also needs the 6-digit
// code that Life OS shows on the Mac. Both sides make the same 30-second code
// (RFC 6238) from the shared secret. The website never shows the code.

const CODE_STEP_SECONDS = 30;
const CODE_WINDOW_STEPS = 1;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function encodeBase32(buffer) {
  let bits = 0;
  let value = 0;
  let text = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      text += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) text += BASE32[(value << (5 - bits)) & 31];
  return text;
}

export function decodeBase32(text) {
  const clean = String(text ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/=+$/, '');
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    value = (value << 5) | BASE32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return bytes.length ? Buffer.from(bytes) : null;
}

function codeAtStep(key, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const number =
    ((mac[offset] & 127) << 24) |
    ((mac[offset + 1] & 255) << 16) |
    ((mac[offset + 2] & 255) << 8) |
    (mac[offset + 3] & 255);
  return String(number % 1000000).padStart(6, '0');
}

function stepFor(nowMs) {
  return Math.floor(nowMs / 1000 / CODE_STEP_SECONDS);
}

// The code for one moment. The Mac app shows this, and tests use fixed moments.
export function codeAt(secret, nowMs = Date.now()) {
  const key = decodeBase32(secret);
  if (!key) return '';
  return codeAtStep(key, stepFor(nowMs));
}

export function codeStatus(secret, nowMs = Date.now()) {
  const key = decodeBase32(secret);
  if (!key) return { code: '', secondsLeft: 0 };
  const seconds = Math.floor(nowMs / 1000);
  return {
    code: codeAtStep(key, Math.floor(seconds / CODE_STEP_SECONDS)),
    secondsLeft: CODE_STEP_SECONDS - (seconds % CODE_STEP_SECONDS),
  };
}

// The website asks for the code only when it also has a password. The Mac app
// has no password, so the code step stays off there.
export function codeStepOn() {
  return authRequired() && String(process.env.LIFEOS_CODE_SECRET || '').trim().length > 0;
}

export function codeSecretValid() {
  return Boolean(decodeBase32(process.env.LIFEOS_CODE_SECRET || ''));
}

function sameText(a, b) {
  const left = Buffer.from(String(a), 'utf8');
  const right = Buffer.from(String(b), 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// Accept spaces or dashes in the typed code. The step before and after also pass,
// so a small clock difference between the Mac and the server does not lock you out.
export function codeMatches(input, nowMs = Date.now()) {
  const key = decodeBase32(process.env.LIFEOS_CODE_SECRET || '');
  const given = String(input ?? '').replace(/[\s-]/g, '');
  if (!key || !/^\d{6}$/.test(given)) return false;
  const step = stepFor(nowMs);
  let ok = false;
  for (let shift = -CODE_WINDOW_STEPS; shift <= CODE_WINDOW_STEPS; shift += 1) {
    if (sameText(codeAtStep(key, step + shift), given)) ok = true;
  }
  return ok;
}

// ---------- code secret for the Mac app ----------
// The Mac app keeps this secret in its local data file and shows the 6-digit
// code. Copy the same secret to the website as LIFEOS_CODE_SECRET. The secret
// stays out of backup files.

export function localCodeSecret() {
  return String(getSetting('device_code_secret') || '');
}

export function ensureLocalCodeSecret() {
  const current = localCodeSecret();
  if (decodeBase32(current)) return current;
  const secret = encodeBase32(crypto.randomBytes(20));
  setSetting('device_code_secret', secret);
  return secret;
}
