// Website data on the Mac app (one way: website -> this Mac).
// The website serves its backup data to the Mac app when LIFEOS_SYNC_KEY is set
// and the request carries the same key. The Mac app keeps the website link and
// key in its own data file, never in backup files.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, db, deleteSetting, getSetting, setSetting } from './db.js';
import { BackupError, buildExportData, restoreWebsiteData, validateBackup } from './backups.js';
import { SYNC_SECRET_KEYS, SYNC_TRANSIENT_KEYS } from './syncKeys.js';

export class SyncError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'SyncError';
    this.status = status;
  }
}

// ---------- website side: key-protected export ----------

export function syncKeyOn() {
  return String(process.env.LIFEOS_SYNC_KEY || '').trim().length > 0;
}

export function syncKeyValid(req) {
  const expected = String(process.env.LIFEOS_SYNC_KEY || '').trim();
  if (!expected) return false;
  const given = String(req.headers['x-lifeos-sync-key'] || '').trim();
  // Hash both sides first, so the compare takes the same time for any length.
  const left = crypto.createHash('sha256').update(expected).digest();
  const right = crypto.createHash('sha256').update(given).digest();
  return crypto.timingSafeEqual(left, right);
}

// ---------- Mac side: website link and key ----------

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const IMAGE_FILE_RE = /^[a-f0-9]{16}\.(jpg|jpeg|png|webp|gif|avif)$/;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const SYNC_SETTING_KEYS = [...SYNC_SECRET_KEYS, ...SYNC_TRANSIENT_KEYS];

// Accept "my-site.up.railway.app" or a full link. Use only the site address.
// A plain http link is allowed only for a local test address.
export function normalizeWebsiteUrl(input) {
  let text = String(input ?? '').trim();
  if (!text) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    return '';
  }
  if (url.username || url.password) return '';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
    return '';
  }
  return url.origin;
}

function websiteUrl() {
  return String(getSetting('sync_url') || '').trim();
}

function websiteKey() {
  return String(getSetting('sync_key') || '').trim();
}

export function websiteSyncConfigured() {
  return Boolean(websiteUrl() && websiteKey());
}

export function websiteSyncAuto() {
  return getSetting('sync_auto') !== '0';
}

// A short fingerprint of the Mac's tracker data. It shows whether this Mac has
// changes since the last sync, so an automatic sync never replaces them silently.
function fingerprint(data) {
  const backup = validateBackup(data);
  const shape = {
    habits: backup.habits,
    habit_ticks: backup.habit_ticks,
    day_plans: backup.day_plans,
    days: backup.days,
    todos: backup.todos,
    recipes: backup.recipes,
    weekly_reviews: backup.weekly_reviews,
  };
  return crypto.createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}

function currentFingerprint() {
  return fingerprint(buildExportData());
}

function macHasTrackerData() {
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return (
    count('track_ticks') +
      count('day_plans') +
      count('days') +
      count('todos') +
      count('recipe_book') +
      count('weekly_reviews') >
    0
  );
}

// True when an automatic copy would replace Mac data without the user choosing
// it: the Mac has its own data before the first sync, or it changed since the
// last sync. Get data now (a click) always goes ahead.
function syncNeedsManual() {
  const stored = getSetting('sync_mac_hash') || '';
  if (!stored) return macHasTrackerData();
  return stored !== currentFingerprint();
}

export function websiteSyncStatus() {
  return {
    configured: websiteSyncConfigured(),
    url: websiteUrl(),
    auto: websiteSyncAuto(),
    last_at: getSetting('sync_last_at') || '',
    last_error: getSetting('sync_last_error') || '',
    local_changed: websiteSyncConfigured() && syncNeedsManual(),
  };
}

export function saveWebsiteSync({ url, key, auto }) {
  const cleanUrl = normalizeWebsiteUrl(url);
  if (!cleanUrl) {
    throw new SyncError('Enter your website link, such as https://your-site.up.railway.app.');
  }
  const prevUrl = websiteUrl();
  const prevKey = websiteKey();
  const cleanKey = String(key ?? '').trim();
  if (cleanKey.length > 300) throw new SyncError('That sync key is too long.');
  if (cleanKey && !/^[\x21-\x7e]+$/.test(cleanKey)) {
    throw new SyncError('The sync key can only have letters, numbers and symbols, with no spaces.');
  }
  const nextKey = cleanKey || prevKey;
  if (!nextKey) throw new SyncError('Paste the sync key from Railway first.');

  if (cleanUrl !== prevUrl) {
    // A different website starts fresh.
    deleteSetting('sync_last_at');
    deleteSetting('sync_last_error');
    deleteSetting('sync_mac_hash');
  } else if (cleanKey && cleanKey !== prevKey) {
    deleteSetting('sync_last_error');
  }
  setSetting('sync_url', cleanUrl);
  setSetting('sync_key', nextKey);
  setSetting('sync_auto', auto === undefined ? '1' : auto ? '1' : '0');
  return websiteSyncStatus();
}

export function clearWebsiteSync() {
  for (const key of SYNC_SETTING_KEYS) deleteSetting(key);
  return websiteSyncStatus();
}

function failSync(message, status = 502) {
  setSetting('sync_last_error', message);
  throw new SyncError(message, status);
}

async function copyRecipeImages(base, key, files) {
  const dir = path.join(dataDir, 'recipe-images');
  let copied = 0;
  for (const file of files || []) {
    if (!IMAGE_FILE_RE.test(file)) continue;
    const dest = path.join(dir, file);
    if (fs.existsSync(dest)) continue;
    try {
      const res = await fetch(`${base}/api/sync/recipe-image/${file}`, {
        headers: { 'x-lifeos-sync-key': key },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) continue;
      const type = String(res.headers.get('content-type') || '');
      if (!type.startsWith('image/')) continue;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) continue;
      fs.mkdirSync(dir, { recursive: true });
      const temp = `${dest}.tmp-${process.pid}`;
      fs.writeFileSync(temp, bytes);
      fs.renameSync(temp, dest);
      copied += 1;
    } catch {
      // The photo is optional. Keep the recipe even when its photo cannot be copied.
    }
  }
  return copied;
}

// Copy the website data onto this Mac. With auto, do nothing when this Mac has
// changes since the last sync; the user can then choose Get data now.
export async function pullWebsiteData({ auto = false } = {}) {
  const base = websiteUrl();
  const key = websiteKey();
  if (!base || !key) throw new SyncError('Add your website link and sync key first.');
  if (auto && syncNeedsManual()) {
    return { ok: true, skipped: 'local-changed' };
  }

  let res;
  try {
    res = await fetch(`${base}/api/sync/export`, {
      headers: { 'x-lifeos-sync-key': key },
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    failSync('Life OS could not reach your website. Check the link and your internet connection.');
  }
  if (res.status === 401) {
    failSync('The sync key is not right. Check LIFEOS_SYNC_KEY in Railway.');
  }
  if (res.status === 404) {
    failSync(
      'This website cannot send its data yet. Add LIFEOS_SYNC_KEY in Railway and deploy the newest code.'
    );
  }
  if (!res.ok) failSync('The website could not send its data. Try again in a moment.');

  let data;
  try {
    data = await res.json();
  } catch {
    failSync('The website sent data that Life OS could not read. Check the website link.');
  }

  let result;
  try {
    result = restoreWebsiteData(data);
  } catch (err) {
    if (err instanceof BackupError) failSync(err.message, err.status || 400);
    throw err;
  }

  const imagesCopied = await copyRecipeImages(base, key, result.images);
  // A photo that did not arrive must not leave a broken image on the Mac. Clear
  // the name; the next sync tries again from the website copy.
  let imagesSkipped = 0;
  const imagesDir = path.join(dataDir, 'recipe-images');
  const clearImage = db.prepare('UPDATE recipe_book SET image_file = ? WHERE image_file = ?');
  for (const file of result.images || []) {
    if (!IMAGE_FILE_RE.test(file)) continue;
    if (fs.existsSync(path.join(imagesDir, file))) continue;
    clearImage.run('', file);
    imagesSkipped += 1;
  }
  setSetting('sync_last_at', new Date().toISOString());
  deleteSetting('sync_last_error');
  setSetting('sync_mac_hash', currentFingerprint());
  return {
    ok: true,
    applied: true,
    counts: result.counts,
    safety_file: result.safety_file,
    images_copied: imagesCopied,
    images_skipped: imagesSkipped,
  };
}
