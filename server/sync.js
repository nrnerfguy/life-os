// Sync between the website and the Mac app. New data from one side is added to
// the other side; nothing is replaced. The website serves its data when
// LIFEOS_SYNC_KEY is set and the request carries the same key. The Mac app keeps
// the website link and key in its own data file, never in backup files.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, db, deleteSetting, getSetting, setSetting } from './db.js';
import { BackupError, buildExportData, emptyAdded, mergeWebsiteData } from './backups.js';
import { SYNC_SECRET_KEYS, SYNC_TRANSIENT_KEYS } from './syncKeys.js';

export class SyncError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'SyncError';
    this.status = status;
  }
}

// ---------- website side: key-protected data sharing ----------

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
const IMAGE_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const NOTION_TOKEN_RE = /^[\x21-\x7e]{10,500}$/;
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

export function websiteSyncStatus() {
  return {
    configured: websiteSyncConfigured(),
    url: websiteUrl(),
    auto: websiteSyncAuto(),
    last_at: getSetting('sync_last_at') || '',
    last_error: getSetting('sync_last_error') || '',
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
  } else if (cleanKey && cleanKey !== prevKey) {
    deleteSetting('sync_last_error');
  }
  setSetting('sync_url', cleanUrl);
  setSetting('sync_key', nextKey);
  setSetting('sync_auto', auto === undefined ? '1' : auto ? '1' : '0');
  deleteSetting('sync_mac_hash');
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

// The Notion connection on this Mac, sent to the website so workouts can be
// logged there too. The website keeps it out of backup files.
function macNotionConnection() {
  const token = String(getSetting('notion_token') || process.env.NOTION_TOKEN || '').trim();
  const pageTitle =
    String(getSetting('notion_page_title') || 'Workout Weight').trim() || 'Workout Weight';
  return { token: NOTION_TOKEN_RE.test(token) ? token : '', pageTitle };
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

// Send recipe photos that the website does not have yet.
async function sendRecipeImages(base, key, files) {
  const dir = path.join(dataDir, 'recipe-images');
  let sent = 0;
  for (const file of files || []) {
    if (!IMAGE_FILE_RE.test(file)) continue;
    let bytes;
    try {
      bytes = fs.readFileSync(path.join(dir, file));
    } catch {
      continue;
    }
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) continue;
    const ext = file.split('.').pop().toLowerCase();
    try {
      const res = await fetch(`${base}/api/sync/recipe-image/${file}`, {
        method: 'POST',
        headers: {
          'x-lifeos-sync-key': key,
          'Content-Type': IMAGE_TYPES[ext] || 'application/octet-stream',
        },
        body: bytes,
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) sent += 1;
    } catch {
      // Try again on the next sync.
    }
  }
  return sent;
}

// Sync both ways: send this Mac's data to the website, add the website's new
// data to this Mac, and copy recipe photos in both directions. Nothing on the
// Mac or the website is replaced. With safetyCopy, save a copy of the Mac data
// first (used when the user clicks Sync now).
export async function syncWithWebsite({ safetyCopy = false } = {}) {
  const base = websiteUrl();
  const key = websiteKey();
  if (!base || !key) throw new SyncError('Add your website link and sync key first.');

  const notion = macNotionConnection();
  let res;
  try {
    res = await fetch(`${base}/api/sync/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-lifeos-sync-key': key,
      },
      body: JSON.stringify({
        data: buildExportData(),
        notion_token: notion.token,
        notion_page_title: notion.pageTitle,
      }),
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
      'This website cannot sync with your Mac yet. Add LIFEOS_SYNC_KEY in Railway and deploy the newest code.'
    );
  }
  if (!res.ok) {
    let message = '';
    try {
      message = String((await res.json())?.error || '');
    } catch {}
    failSync(message || 'The website could not sync. Try again in a moment.');
  }

  let reply;
  try {
    reply = await res.json();
  } catch {
    failSync('The website sent data that Life OS could not read. Check the website link.');
  }
  if (!reply || reply.ok !== true || !reply.data) {
    failSync('The website sent data that Life OS could not read. Check the website link.');
  }

  const missingImages = Array.isArray(reply.images_needed) ? reply.images_needed : [];
  let merged;
  try {
    merged = mergeWebsiteData(reply.data, { safetyCopy, missingImages });
  } catch (err) {
    if (err instanceof BackupError) failSync(err.message, err.status || 400);
    throw err;
  }

  // Photos from the website. A photo that did not arrive must not leave a
  // broken image on the Mac. Clear the name; the next sync tries again.
  const imagesCopied = await copyRecipeImages(base, key, merged.images);
  let imagesSkipped = 0;
  const imagesDir = path.join(dataDir, 'recipe-images');
  const clearImage = db.prepare('UPDATE recipe_book SET image_file = ? WHERE image_file = ?');
  for (const file of merged.images || []) {
    if (!IMAGE_FILE_RE.test(file)) continue;
    if (fs.existsSync(path.join(imagesDir, file))) continue;
    clearImage.run('', file);
    imagesSkipped += 1;
  }

  // Photos from this Mac that the website does not have yet.
  const imagesUploaded = await sendRecipeImages(base, key, reply.images_needed || []);

  // If this Mac has no Notion connection, take the one from the website. Then
  // workouts logged on the phone show up on this Mac too.
  let notionAdded = false;
  const haveNotion = String(getSetting('notion_token') || process.env.NOTION_TOKEN || '').trim();
  const siteToken = String(reply.notion_token || '').trim();
  if (!haveNotion && NOTION_TOKEN_RE.test(siteToken)) {
    setSetting('notion_token', siteToken);
    const siteTitle = String(reply.notion_page_title || '').trim() || 'Workout Weight';
    if (siteTitle === 'Workout Weight') deleteSetting('notion_page_title');
    else setSetting('notion_page_title', siteTitle);
    deleteSetting('notion_page_id');
    deleteSetting('notion_table_id');
    db.prepare('DELETE FROM notion_snapshots WHERE id = 1').run();
    notionAdded = true;
  }

  setSetting('sync_last_at', new Date().toISOString());
  deleteSetting('sync_last_error');
  const sent = reply.added && typeof reply.added === 'object' ? reply.added : emptyAdded();
  return {
    ok: true,
    synced: true,
    applied: merged.changed > 0 || notionAdded,
    changed: merged.changed,
    added: merged.added,
    sent: { ...emptyAdded(), ...sent },
    notion_added: notionAdded,
    safety_file: merged.safety_file,
    images_copied: imagesCopied,
    images_uploaded: imagesUploaded,
    images_skipped: imagesSkipped,
  };
}
