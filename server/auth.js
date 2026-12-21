// Optional password gate for a website copy of Life OS.
// Set LIFEOS_PASSWORD to turn it on. Without it, the app stays open on this Mac.
import crypto from 'node:crypto';
import { getSetting, setSetting } from './db.js';

export const SESSION_COOKIE = 'lifeos_session';
const SESSION_DAYS = 30;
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

export function readCookie(req, name) {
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
