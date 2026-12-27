import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  authRequired,
  clearLoginFailures,
  clearSessionCookie,
  codeMatches,
  codeSecretValid,
  codeStatus,
  codeStepOn,
  ensureLocalCodeSecret,
  loginWaitSeconds,
  passwordMatches,
  recordLoginFailure,
  sessionValid,
  setSessionCookie,
} from './auth.js';
import { db, dataDir, getSetting, setSetting, deleteSetting } from './db.js';
import { GROUPS, isValidDate, shiftDate, weekStartFor } from './habits.js';
import {
  allHabits,
  visibleHabits,
  allHabitMap,
  saveHabitList,
  addHabit,
  deleteHabit,
  habitSettingsPayload,
  HabitError,
} from './habitConfig.js';
import {
  msUntilNextDay,
  timeLabel,
  tzDataIsCurrent,
  validTimeZone,
  zoneDateStr,
  zoneHour,
  zoneMinutes,
} from './clock.js';
import {
  BackupError,
  autoBackupFolder,
  autoBackupStatus,
  buildExportData,
  mergeMacData,
  previewBackup,
  restoreBackup,
  runAutoBackup,
  writeDailyBackup,
} from './backups.js';
import {
  SyncError,
  clearWebsiteSync,
  saveWebsiteSync,
  syncKeyOn,
  syncKeyValid,
  syncWithWebsite,
  websiteSyncAuto,
  websiteSyncConfigured,
  websiteSyncStatus,
} from './sync.js';
import {
  HelperError,
  clearHelperToken,
  helperRepo,
  helperStatus,
  helperWorkflowInstalled,
  listHelperRequests,
  refreshHelperIssueStates,
  retryHelperRequest,
  saveHelperToken,
  sendNote,
  trySendHelperRequest,
} from './helper.js';
import { newTodoUid } from './todoUid.js';
import { scanPhotos, photoFolder } from './photos.js';
import * as notion from './notion.js';
import * as google from './google.js';
import { firstUpcomingEvent } from './nextUp.js';
import { summarizeWeek } from './review.js';
import { fetchRecipePage, downloadRecipeImage, RecipeError } from './recipes.js';

const here =
  typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(here, '..');
const distDir = process.env.DIST_DIR || path.join(rootDir, 'dist');
const PORT = Number(process.env.PORT || 3145);
// Keep the local server on this Mac. Set HOST when a preview needs another address.
const HOST = process.env.HOST || '127.0.0.1';
const IMAGES_DIR = path.join(dataDir, 'recipe-images');
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SYNC_IMAGE_RE = /^[a-f0-9]{16}\.(jpg|jpeg|png|webp|gif|avif)$/;
const SYNC_IMAGE_MAX = 15 * 1024 * 1024;
const NOTION_CACHE_KEYS = ['notion_page_id', 'notion_table_id'];

// When the desktop app starts this server, stop if the app is gone (for example after Force Quit).
const parentPid = Number(process.env.LIFE_OS_PARENT_PID || 0);
if (parentPid > 0) {
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      process.exit(0);
    }
  }, 2000).unref();
}

const app = express();
app.use(express.json({ limit: '10mb' }));

// ---------- password gate for a website copy ----------

// Set LIFEOS_PASSWORD to ask for a password before any data loads. Without it,
// the local app stays open, so the Mac app needs no sign-in.
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
if (authRequired() && String(process.env.LIFEOS_PASSWORD).length < 12) {
  console.warn('LIFEOS_PASSWORD is short. Use at least 12 characters on a website.');
}
if (codeStepOn() && !codeSecretValid()) {
  console.warn(
    'LIFEOS_CODE_SECRET is not valid. Copy the secret again from Life OS on your Mac (Settings → Phone sign-in code).'
  );
}
if (syncKeyOn() && String(process.env.LIFEOS_SYNC_KEY).trim().length < 16) {
  console.warn('LIFEOS_SYNC_KEY is short. Use at least 16 characters.');
}

app.get('/api/auth/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ required: authRequired(), signedIn: sessionValid(req), codeRequired: codeStepOn() });
});

app.post('/api/auth/login', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!authRequired()) return res.json({ ok: true });
  const ip = String(req.ip || 'unknown');
  if (loginWaitSeconds(ip) > 0) {
    return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
  }
  if (codeStepOn() && !codeSecretValid()) {
    return res.status(503).json({
      error:
        'The sign-in code is not set up on the server. Copy LIFEOS_CODE_SECRET again from Life OS on your Mac.',
    });
  }
  const password = req.body?.password;
  if (typeof password !== 'string' || !passwordMatches(password)) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: 'That password is not right.' });
  }
  if (codeStepOn() && !codeMatches(req.body?.code)) {
    recordLoginFailure(ip);
    return res
      .status(401)
      .json({ error: 'That code is not right. Open Life OS on your Mac for the new code.' });
  }
  clearLoginFailures(ip);
  setSessionCookie(req, res);
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// The Mac app shows the 6-digit sign-in code here. This route answers only when
// the website gate is off (the local app on this Mac). The website never serves
// the code, even to a signed-in browser.
app.get('/api/device-code', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (authRequired()) return res.status(404).json({ error: 'Not found.' });
  const secret = ensureLocalCodeSecret();
  const state = codeStatus(secret);
  res.json({ secret, code: state.code, secondsLeft: state.secondsLeft });
});

// ---------- sync between the website and the Mac app ----------

// Both apps use these routes with the sync key: LIFEOS_SYNC_KEY on the website
// and the same key typed in the Mac app. Without the key, these routes are not there.

function recipeImagesNeeded() {
  return db
    .prepare("SELECT DISTINCT image_file FROM recipe_book WHERE image_file <> ''")
    .all()
    .map((row) => row.image_file)
    .filter((file) => SYNC_IMAGE_RE.test(file) && !fs.existsSync(path.join(IMAGES_DIR, file)));
}

// Save the Notion connection that came from the Mac app, so workouts can be
// logged on the website too. The token never goes into a backup file.
function acceptNotionFromMac(rawToken, rawTitle) {
  const token = String(rawToken || '').trim();
  if (!/^[\x21-\x7e]{10,500}$/.test(token)) return false;
  const title = String(rawTitle || '').trim().slice(0, 200) || 'Workout Weight';
  const prevToken = getSetting('notion_token') || '';
  const prevTitle = getSetting('notion_page_title') || 'Workout Weight';
  if (token === prevToken && title === prevTitle) return false;
  setSetting('notion_token', token);
  if (title === 'Workout Weight') deleteSetting('notion_page_title');
  else setSetting('notion_page_title', title);
  for (const key of NOTION_CACHE_KEYS) deleteSetting(key);
  db.prepare('DELETE FROM notion_snapshots WHERE id = 1').run();
  return true;
}

app.get('/api/sync/export', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!syncKeyOn()) return res.status(404).json({ error: 'Not found.' });
  if (!syncKeyValid(req)) return res.status(401).json({ error: 'The sync key is not right.' });
  res.json(buildExportData());
});

// The Mac sends its data here. The website adds what is new and sends back all
// of its data, so the Mac can add what is new there. Nothing is replaced.
app.post('/api/sync/import', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!syncKeyOn()) return res.status(404).json({ error: 'Not found.' });
  if (!syncKeyValid(req)) return res.status(401).json({ error: 'The sync key is not right.' });
  let merged;
  try {
    merged = mergeMacData(req.body?.data);
  } catch (err) {
    if (err instanceof BackupError) return res.status(err.status || 400).json({ error: err.message });
    console.error('Sync merge failed:', err);
    return res.status(500).json({ error: 'Life OS could not add the Mac data. Try again.' });
  }
  const notionLinked = acceptNotionFromMac(req.body?.notion_token, req.body?.notion_page_title);
  const siteNotion = notionConfig();
  res.json({
    ok: true,
    added: merged.added,
    changed: merged.changed,
    data: buildExportData(),
    images_needed: recipeImagesNeeded(),
    notion_linked: notionLinked,
    notion_token: siteNotion.token,
    notion_page_title: siteNotion.pageTitle,
  });
});

app.get('/api/sync/recipe-image/:file', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!syncKeyOn()) return res.status(404).json({ error: 'Not found.' });
  if (!syncKeyValid(req)) return res.status(401).json({ error: 'The sync key is not right.' });
  const file = String(req.params.file || '');
  if (!SYNC_IMAGE_RE.test(file)) {
    return res.status(404).json({ error: 'Image not found.' });
  }
  const full = path.join(IMAGES_DIR, file);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'Image not found.' });
  res.sendFile(full);
});

// A recipe photo from the Mac, so website recipes show the same photo.
app.post(
  '/api/sync/recipe-image/:file',
  express.raw({ type: () => true, limit: '16mb' }),
  (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!syncKeyOn()) return res.status(404).json({ error: 'Not found.' });
    if (!syncKeyValid(req)) return res.status(401).json({ error: 'The sync key is not right.' });
    const file = String(req.params.file || '');
    if (!SYNC_IMAGE_RE.test(file)) return res.status(400).json({ error: 'Bad image name.' });
    const type = String(req.headers['content-type'] || '').toLowerCase();
    if (!type.startsWith('image/')) {
      return res.status(400).json({ error: 'Send a recipe photo.' });
    }
    const bytes = Buffer.isBuffer(req.body) ? req.body : null;
    if (!bytes || bytes.length === 0) return res.status(400).json({ error: 'The photo is empty.' });
    if (bytes.length > SYNC_IMAGE_MAX) {
      return res.status(413).json({ error: 'That recipe photo is too large.' });
    }
    try {
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
      const dest = path.join(IMAGES_DIR, file);
      const temp = `${dest}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(temp, bytes);
      fs.renameSync(temp, dest);
      res.json({ ok: true, file });
    } catch (err) {
      console.error('Recipe photo save failed:', err);
      res.status(500).json({ error: 'Life OS could not save the recipe photo.' });
    }
  }
);

// The next routes belong to the Mac app only. The website never serves them.
function macOnly(req, res) {
  if (authRequired()) {
    res.status(404).json({ error: 'Not found.' });
    return false;
  }
  return true;
}

app.get('/api/sync/website', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!macOnly(req, res)) return;
  res.json(websiteSyncStatus());
});

app.put('/api/sync/website', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!macOnly(req, res)) return;
  try {
    res.json(saveWebsiteSync({ url: req.body?.url, key: req.body?.key, auto: req.body?.auto }));
  } catch (err) {
    if (err instanceof SyncError) return res.status(err.status || 400).json({ error: err.message });
    console.error('Website sync save failed:', err);
    res.status(500).json({ error: 'Could not save the website sync setup. Try again.' });
  }
});

app.delete('/api/sync/website', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!macOnly(req, res)) return;
  res.json(clearWebsiteSync());
});

app.post('/api/sync/website/run', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!macOnly(req, res)) return;
  try {
    const result = await syncWithWebsite({ safetyCopy: true });
    if (result && result.changed > 0) autoBackupTick(true);
    res.json(result);
  } catch (err) {
    if (err instanceof SyncError) return res.status(err.status || 400).json({ error: err.message });
    console.error('Website sync failed:', err);
    res.status(500).json({ error: 'Life OS could not sync with your website. Try again in a moment.' });
  }
});

// Called when the Mac app opens and comes to the front. Quiet: errors stay in
// the sync card, not here.
app.post('/api/sync/website/auto', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!macOnly(req, res)) return;
  if (!websiteSyncConfigured() || !websiteSyncAuto()) {
    return res.json({ ok: true, skipped: 'off' });
  }
  try {
    const result = await syncWithWebsite();
    if (result && result.changed > 0) autoBackupTick(true);
    res.json(result);
  } catch (err) {
    if (!(err instanceof SyncError)) console.error('Website sync failed:', err);
    const error = err instanceof SyncError ? err.message : 'Life OS could not sync with your website.';
    res.json({ ok: false, skipped: 'error', error });
  }
});

// Every other API call needs the browser session when the password is on.
app.use('/api', (req, res, next) => {
  if (!req.path.startsWith('/recipe-images/')) res.setHeader('Cache-Control', 'no-store');
  if (sessionValid(req)) return next();
  res.setHeader('Cache-Control', 'no-store');
  res.status(401).json({ error: 'Sign in first.' });
});

const badDate = (res) => res.status(400).json({ error: 'Bad date.' });

// One clock for the whole request. The desktop window can have old time zone
// data, so the server picks the user's calendar day and clock labels.
function requestClock(req) {
  const timeZone = validTimeZone(req?.query?.tz || req?.body?.tz);
  const now = new Date();
  return { timeZone, now, today: zoneDateStr(now, timeZone) };
}

// Send the window the user's calendar day and ready clock labels made with the
// server's time zone data.
function withClock(data, req) {
  const clock = requestClock(req);
  return {
    ...data,
    today: clock.today,
    fetchedAtLabel: data.fetchedAt ? timeLabel(data.fetchedAt, clock.timeZone) : '',
  };
}

// ---------- shared settings helpers ----------

const DEFAULT_PHOTO_REMINDER_TIME = '20:00';
const REMINDER_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function storedPhotoFolder() {
  return String(getSetting('photo_folder') || '').trim();
}

// The Mac folder for Daily Photo. An environment override wins for previews.
function currentPhotoFolder() {
  return process.env.LIFE_PHOTO_DIR || storedPhotoFolder() || photoFolder();
}

function reminderTimeSetting() {
  const value = String(getSetting('photo_reminder_time') || '');
  return REMINDER_TIME_RE.test(value) ? value : DEFAULT_PHOTO_REMINDER_TIME;
}

// ---------- backups ----------

writeDailyBackup();
setInterval(writeDailyBackup, 60 * 60 * 1000).unref();

// Copy today's backup into the folder chosen in Settings. On a failed try, wait
// 30 minutes before trying again so a missing folder does not spin the disk.
let autoBackupLastTry = 0;
function autoBackupTick(forceTry = false) {
  if (getSetting('auto_backup_enabled') !== '1') return;
  if (!autoBackupFolder()) return;
  const today = zoneDateStr(new Date(), validTimeZone(''));
  if (getSetting('auto_backup_last_date') === today) return;
  if (!forceTry && Date.now() - autoBackupLastTry < 30 * 60 * 1000) return;
  autoBackupLastTry = Date.now();
  runAutoBackup({ today });
}
setTimeout(() => autoBackupTick(), 1500).unref();
setInterval(() => autoBackupTick(), 60 * 1000).unref();

// ---------- habit tracker helpers ----------

function ticksForRange(fromDate, toDate) {
  const map = new Map();
  const rows = db
    .prepare('SELECT habit, date FROM track_ticks WHERE date BETWEEN ? AND ?')
    .all(fromDate, toDate);
  for (const row of rows) {
    if (!map.has(row.date)) map.set(row.date, new Set());
    map.get(row.date).add(row.habit);
  }
  return map;
}

function plansForRange(fromDate, toDate) {
  const map = new Map();
  const rows = db
    .prepare('SELECT date, slot, title, done FROM day_plans WHERE date BETWEEN ? AND ? ORDER BY slot')
    .all(fromDate, toDate);
  for (const row of rows) {
    if (!map.has(row.date)) map.set(row.date, new Map());
    map.get(row.date).set(row.slot, { slot: row.slot, title: row.title, done: !!row.done });
  }
  return map;
}

function planSlots(plansBySlot) {
  const list = [];
  for (let slot = 1; slot <= 3; slot++) {
    const item = plansBySlot?.get(slot);
    list.push(item ? { slot, title: item.title, done: item.done } : { slot, title: '', done: false });
  }
  return list;
}

function doneSetFor(date, ticks, plansBySlot, photoDates, habits = visibleHabits()) {
  const done = new Set();
  for (const habit of habits) {
    if (habit.special === 'plan') {
      // Plan counts as done when at least one of the 3 things is written down.
      if ([1, 2, 3].some((slot) => plansBySlot?.get(slot)?.title)) done.add(habit.key);
    } else if (habit.special === 'task') {
      // "Complete Task #N" mirrors the planned task. It has no tick of its own.
      const item = plansBySlot?.get(habit.slot);
      if (item?.title && item.done) done.add(habit.key);
    } else if (habit.special === 'photo') {
      if ((photoDates?.[date] || 0) > 0) done.add(habit.key);
    } else if (ticks.has(habit.key)) {
      done.add(habit.key);
    }
  }
  return done;
}

function metaFor(date) {
  const row = db.prepare('SELECT rating, note FROM days WHERE date = ?').get(date);
  return { rating: row?.rating ?? null, note: row?.note || '' };
}

function daySummary(date, options = {}) {
  const { ticks, plansBySlot, timeZone = '' } = options;
  const todayStr = options.today || zoneDateStr(new Date(), validTimeZone(timeZone));
  const photoScan = options.photoScan || scanPhotos(currentPhotoFolder(), timeZone);
  const tickSet = ticks || ticksForRange(date, date).get(date) || new Set();
  const planMap = plansBySlot || plansForRange(date, date).get(date) || new Map();
  const future = date > todayStr;
  const habitList = options.habits || visibleHabits();
  // A future-dated photo file must not tick a future day.
  const done = future ? new Set() : doneSetFor(date, tickSet, planMap, photoScan.dates, habitList);
  const photoCount = future ? 0 : photoScan.dates[date] || 0;
  return {
    date,
    habits: habitList.map((habit) => ({
      key: habit.key,
      label: habit.label,
      group: habit.group,
      special: habit.special || null,
      done: done.has(habit.key),
    })),
    doneKeys: [...done],
    doneCount: done.size,
    total: habitList.length,
    pct: future ? null : Math.round((done.size / habitList.length) * 100),
    plan: planSlots(planMap),
    photo: { done: photoCount > 0, count: photoCount, folder: photoScan.folder, exists: photoScan.exists },
    meta: metaFor(date),
  };
}

// ---------- clock ----------

// The user's calendar day and the milliseconds until it changes. Pages use
// this to refresh their today marker and date limits after midnight.
app.get('/api/clock', (req, res) => {
  const clock = requestClock(req);
  res.json({
    today: clock.today,
    nextDayIn: msUntilNextDay(clock.now, clock.timeZone),
  });
});

// ---------- dashboard ----------

app.get('/api/day', (req, res) => {
  const requested = String(req.query.date || '');
  if (requested && !isValidDate(requested)) return badDate(res);
  const clock = requestClock(req);
  const date = requested || clock.today;
  res.json({
    ...daySummary(date, { today: clock.today, timeZone: clock.timeZone }),
    today: clock.today,
    hour: zoneHour(clock.now, clock.timeZone),
    carry: date === clock.today ? carryPreview(clock.today) : null,
  });
});

// ---------- general to-do list ----------

function todoList() {
  return db
    .prepare('SELECT id, text, done, due_date FROM todos ORDER BY id')
    .all()
    .map((row) => ({
      id: row.id,
      text: row.text,
      done: !!row.done,
      due_date: row.due_date || '',
    }));
}

function todoBodies(req) {
  return { todos: todoList(), today: requestClock(req).today };
}

function checkedTodoText(req) {
  const text = String(req.body?.text ?? '').trim();
  if (!text) return { error: 'Write a task first.' };
  if (text.length > 300) {
    return { error: 'Keep a task to 300 characters or less.' };
  }
  return { text };
}

function checkedTodoDueDate(req) {
  const raw = String(req.body?.due_date ?? '').trim();
  if (!raw) return { due_date: '' };
  if (!isValidDate(raw)) return { error: 'Pick a real date for the due date.' };
  return { due_date: raw };
}

function parseTodoId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

app.get('/api/todos', (req, res) => {
  res.json(todoBodies(req));
});

app.post('/api/todos', (req, res) => {
  const checked = checkedTodoText(req);
  if (checked.error) return res.status(400).json({ error: checked.error });
  const due = checkedTodoDueDate(req);
  if (due.error) return res.status(400).json({ error: due.error });
  db.prepare('INSERT INTO todos (uid, text, done, due_date) VALUES (?, ?, 0, ?)').run(
    newTodoUid(),
    checked.text,
    due.due_date
  );
  res.json(todoBodies(req));
});

app.put('/api/todos/:id', (req, res) => {
  const id = parseTodoId(req.params.id);
  const row = id ? db.prepare('SELECT id FROM todos WHERE id = ?').get(id) : null;
  if (!row) return res.status(404).json({ error: 'Task not found.' });
  const checked = checkedTodoText(req);
  if (checked.error) return res.status(400).json({ error: checked.error });
  const due = checkedTodoDueDate(req);
  if (due.error) return res.status(400).json({ error: due.error });
  db.prepare('UPDATE todos SET text = ?, due_date = ? WHERE id = ?').run(
    checked.text,
    due.due_date,
    id
  );
  res.json(todoBodies(req));
});

app.post('/api/todos/:id/toggle', (req, res) => {
  const id = parseTodoId(req.params.id);
  const row = id ? db.prepare('SELECT id, done FROM todos WHERE id = ?').get(id) : null;
  if (!row) return res.status(404).json({ error: 'Task not found.' });
  const next = row.done ? 0 : 1;
  db.prepare('UPDATE todos SET done = ?, done_at = ? WHERE id = ?').run(
    next,
    next ? new Date().toISOString() : null,
    id
  );
  res.json(todoBodies(req));
});

app.delete('/api/todos/:id', (req, res) => {
  const id = parseTodoId(req.params.id);
  const row = id ? db.prepare('SELECT id FROM todos WHERE id = ?').get(id) : null;
  if (!row) return res.status(404).json({ error: 'Task not found.' });
  db.prepare('DELETE FROM todos WHERE id = ?').run(id);
  res.json(todoBodies(req));
});

// ---------- habit list settings ----------

app.get('/api/habits', (req, res) => {
  res.json({ groups: GROUPS, habits: habitSettingsPayload() });
});

app.post('/api/habits', (req, res) => {
  try {
    addHabit({ label: req.body?.label, group: req.body?.group });
    res.json({ groups: GROUPS, habits: habitSettingsPayload() });
  } catch (err) {
    if (err instanceof HabitError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Habit add failed:', err);
    res.status(500).json({ error: 'Could not add the habit. Try again.' });
  }
});

app.put('/api/habits', (req, res) => {
  try {
    saveHabitList(req.body?.habits);
    res.json({ groups: GROUPS, habits: habitSettingsPayload() });
  } catch (err) {
    if (err instanceof HabitError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Habit save failed:', err);
    res.status(500).json({ error: 'Could not save the habits. Try again.' });
  }
});

app.delete('/api/habits/:key', (req, res) => {
  try {
    deleteHabit(req.params.key);
    res.json({ groups: GROUPS, habits: habitSettingsPayload() });
  } catch (err) {
    if (err instanceof HabitError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Habit delete failed:', err);
    res.status(500).json({ error: 'Could not delete the habit. Try again.' });
  }
});

// ---------- tracker grid ----------

app.get('/api/tracker', (req, res) => {
  const clock = requestClock(req);
  const current = clock.today;
  let month = String(req.query.month || current.slice(0, 7));
  if (!MONTH_RE.test(month)) month = current.slice(0, 7);
  const [year, monthNum] = month.split('-').map(Number);
  const dayCount = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  const first = `${month}-01`;
  const last = `${month}-${String(dayCount).padStart(2, '0')}`;

  const photoScan = scanPhotos(currentPhotoFolder(), clock.timeZone);
  const habits = visibleHabits();
  const total = habits.length;
  const tickMap = ticksForRange(first, last);
  const planMap = plansForRange(first, last);
  const metaMap = {};
  for (const row of db
    .prepare('SELECT date, rating, note FROM days WHERE date BETWEEN ? AND ?')
    .all(first, last)) {
    metaMap[row.date] = { rating: row.rating ?? null, note: row.note || '' };
  }

  const dayList = [];
  const done = {};
  const pct = {};
  const plans = {};
  for (let d = 1; d <= dayCount; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    dayList.push(date);
    const ticks = tickMap.get(date) || new Set();
    const slots = planMap.get(date) || new Map();
    const doneSet =
      date > current ? new Set() : doneSetFor(date, ticks, slots, photoScan.dates, habits);
    done[date] = [...doneSet];
    pct[date] = date > current ? null : Math.round((doneSet.size / total) * 100);
    if (slots.size > 0) plans[date] = planSlots(slots);
  }

  res.json({
    month,
    today: current,
    days: dayList,
    groups: GROUPS,
    habits: habits.map(({ key, label, group, special }) => ({
      key,
      label,
      group,
      special: special || null,
    })),
    total,
    done,
    pct,
    plans,
    meta: metaMap,
    photo: { folder: photoScan.folder, exists: photoScan.exists },
  });
});

app.post('/api/tracker/toggle', (req, res) => {
  const date = String(req.body?.date || '');
  const key = String(req.body?.habit || '');
  if (!isValidDate(date)) return badDate(res);
  const def = allHabitMap()[key];
  if (!def) return res.status(400).json({ error: 'Unknown habit.' });
  if (def.hidden) {
    return res
      .status(400)
      .json({ error: 'This habit is hidden. Show it in Settings to tick it.' });
  }
  if (date > requestClock(req).today) {
    return res.status(400).json({ error: 'You cannot tick a future day.' });
  }
  if (def.special === 'plan') {
    return res.status(400).json({ error: 'Use the plan editor to set this day.' });
  }
  if (def.special === 'photo') {
    return res.status(400).json({ error: 'Daily Photo fills in by itself from your photo folder.' });
  }
  if (def.special === 'task') {
    // A planned task and its "Complete Task #N" tick are the same thing.
    const item = db
      .prepare('SELECT * FROM day_plans WHERE date = ? AND slot = ?')
      .get(date, def.slot);
    if (!item) {
      return res.status(400).json({
        error: `There is no planned task in slot ${def.slot}. Add it in Plan first.`,
      });
    }
    const next = item.done ? 0 : 1;
    db.prepare('UPDATE day_plans SET done = ? WHERE date = ? AND slot = ?').run(
      next,
      date,
      def.slot
    );
    return res.json({ ok: true, done: !!next });
  }
  const existing = db.prepare('SELECT 1 FROM track_ticks WHERE habit = ? AND date = ?').get(key, date);
  if (existing) {
    db.prepare('DELETE FROM track_ticks WHERE habit = ? AND date = ?').run(key, date);
    return res.json({ ok: true, done: false });
  }
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run(key, date);
  res.json({ ok: true, done: true });
});

function savePlanItems(date, items) {
  const existing = new Map(
    db
      .prepare('SELECT * FROM day_plans WHERE date = ?')
      .all(date)
      .map((row) => [row.slot, row])
  );
  for (let slot = 1; slot <= 3; slot++) {
    const title = items[slot - 1];
    const prev = existing.get(slot);
    if (!title) {
      if (prev) db.prepare('DELETE FROM day_plans WHERE date = ? AND slot = ?').run(date, slot);
    } else if (prev) {
      // Keep the tick when the words stay the same; a new task starts unchecked.
      const done = prev.title === title ? prev.done : 0;
      db.prepare('UPDATE day_plans SET title = ?, done = ? WHERE date = ? AND slot = ?').run(
        title,
        done,
        date,
        slot
      );
    } else {
      db.prepare('INSERT INTO day_plans (date, slot, title, done) VALUES (?, ?, ?, 0)').run(
        date,
        slot,
        title
      );
    }
  }
}

// Unfinished tasks from the latest earlier day that has any. They fill empty
// slots on today's plan and keep the earlier day as it was.
function carryPreview(today) {
  const sourceRow = db
    .prepare(
      "SELECT date FROM day_plans WHERE date < ? AND title <> '' AND done = 0 ORDER BY date DESC LIMIT 1"
    )
    .get(today);
  if (!sourceRow) return { fromDate: '', items: [], eligible: 0, openSlots: 0 };
  const sourceItems = db
    .prepare("SELECT title FROM day_plans WHERE date = ? AND title <> '' AND done = 0 ORDER BY slot")
    .all(sourceRow.date)
    .map((row) => row.title.trim())
    .filter(Boolean);
  const todayPlan = plansForRange(today, today).get(today) || new Map();
  const titlesToday = new Set([...todayPlan.values()].map((item) => item.title.trim()));
  const openSlots = [1, 2, 3].filter((slot) => !todayPlan.get(slot)?.title).length;
  const pending = sourceItems.filter((title) => !titlesToday.has(title));
  return {
    fromDate: pending.length > 0 ? sourceRow.date : '',
    items: pending.slice(0, openSlots),
    eligible: pending.length,
    openSlots,
  };
}

app.put('/api/plans', (req, res) => {
  const date = String(req.body?.date || '');
  if (!isValidDate(date)) return badDate(res);
  const clock = requestClock(req);
  if (date > clock.today) return res.status(400).json({ error: 'You cannot plan a future day.' });
  const raw = Array.isArray(req.body?.items) ? req.body.items : [];
  const items = [0, 1, 2].map((index) => String(raw[index] ?? '').trim().slice(0, 300));
  savePlanItems(date, items);
  res.json(daySummary(date, { today: clock.today, timeZone: clock.timeZone }));
});

app.post('/api/plans/carry', (req, res) => {
  const clock = requestClock(req);
  const today = clock.today;
  const carry = carryPreview(today);
  if (carry.eligible === 0) {
    return res.status(400).json({ error: 'There are no unfinished tasks to move.' });
  }
  if (carry.openSlots === 0) {
    return res.status(400).json({ error: "Today's plan is full. Clear one task first." });
  }
  const todayPlan = plansForRange(today, today).get(today) || new Map();
  const items = [1, 2, 3].map((slot) => todayPlan.get(slot)?.title || '');
  for (const title of carry.items) {
    const index = items.findIndex((item) => !item);
    if (index < 0) break;
    items[index] = title;
  }
  savePlanItems(today, items);
  res.json({
    ...daySummary(today, { today, timeZone: clock.timeZone }),
    today,
    carry: carryPreview(today),
    carried: { fromDate: carry.fromDate, titles: carry.items },
  });
});

app.put('/api/day-meta', (req, res) => {
  const date = String(req.body?.date || '');
  if (!isValidDate(date)) return badDate(res);
  if (date > requestClock(req).today) {
    return res.status(400).json({ error: 'You cannot rate a future day.' });
  }
  let rating = req.body?.rating;
  if (rating === null || rating === undefined || rating === '') {
    rating = null;
  } else if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 10) {
    return res.status(400).json({ error: 'Rating must be a whole number from 1 to 10.' });
  }
  const note = String(req.body?.note ?? '').trim().slice(0, 5000);
  db.prepare(
    `INSERT INTO days (date, rating, note, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(date) DO UPDATE SET
       rating = excluded.rating,
       note = excluded.note,
       updated_at = CURRENT_TIMESTAMP`
  ).run(date, rating, note);
  res.json({ date, rating, note });
});

// ---------- habit progress ----------

// Earliest date (up to today) with any tracker activity, so new users do not see weeks of zeros.
function firstActivityDate(current, photoDates) {
  const dates = [];
  const add = (value) => {
    if (value && isValidDate(value) && value <= current) dates.push(value);
  };
  add(
    db
      .prepare(
        "SELECT MIN(date) AS d FROM track_ticks WHERE habit NOT IN ('complete_1', 'complete_2', 'complete_3')"
      )
      .get()?.d
  );
  add(db.prepare("SELECT MIN(date) AS d FROM day_plans WHERE title <> ''").get()?.d);
  add(
    db
      .prepare("SELECT MIN(date) AS d FROM days WHERE rating IS NOT NULL OR note <> ''")
      .get()?.d
  );
  for (const [date, count] of Object.entries(photoDates || {})) {
    if (count > 0) add(date);
  }
  dates.sort();
  return dates[0] || '';
}

app.get('/api/habit-progress', (req, res) => {
  const requested = Number(req.query.days) || 30;
  const range = [7, 30, 90].includes(requested) ? requested : 30;
  const clock = requestClock(req);
  const current = clock.today;
  const rangeStart = shiftDate(current, -(range - 1));
  const photoScan = scanPhotos(currentPhotoFolder(), clock.timeZone);
  const first = firstActivityDate(current, photoScan.dates);
  const start = first && first > rangeStart ? first : rangeStart;
  const windowDays = Math.round((Date.parse(current) - Date.parse(start)) / 86400000) + 1;
  const tickMap = ticksForRange(start, current);
  const planMap = plansForRange(start, current);
  const ratings = new Map(
    db
      .prepare('SELECT date, rating FROM days WHERE date BETWEEN ? AND ?')
      .all(start, current)
      .map((row) => [row.date, row.rating ?? null])
  );

  const days = [];
  const habits = visibleHabits();
  const total = habits.length;
  const habitDone = new Map(habits.map((habit) => [habit.key, 0]));
  let totalPct = 0;
  let perfectDays = 0;
  let trackedDays = 0;
  for (let i = 0; i < windowDays; i++) {
    const date = shiftDate(start, i);
    const doneSet = doneSetFor(
      date,
      tickMap.get(date) || new Set(),
      planMap.get(date) || new Map(),
      photoScan.dates,
      habits
    );
    const pct = Math.round((doneSet.size / total) * 100);
    totalPct += pct;
    if (doneSet.size > 0) trackedDays += 1;
    if (doneSet.size === total) perfectDays += 1;
    for (const key of doneSet) {
      if (habitDone.has(key)) habitDone.set(key, habitDone.get(key) + 1);
    }
    days.push({
      date,
      done: doneSet.size,
      total,
      pct,
      rating: ratings.get(date) ?? null,
    });
  }

  // Current streak: count back from today (or yesterday if today has no tick yet).
  const longStart = shiftDate(current, -399);
  const longTicks = ticksForRange(longStart, current);
  const longPlans = plansForRange(longStart, current);
  const hasAnyDone = (date) =>
    doneSetFor(
      date,
      longTicks.get(date) || new Set(),
      longPlans.get(date) || new Map(),
      photoScan.dates,
      habits
    ).size > 0;
  let streak = 0;
  let cursor = current;
  if (!hasAnyDone(current)) cursor = shiftDate(current, -1);
  while (streak < 400 && hasAnyDone(cursor)) {
    streak += 1;
    cursor = shiftDate(cursor, -1);
  }

  res.json({
    range,
    days,
    average: Math.round(totalPct / windowDays),
    streak,
    perfectDays,
    trackedDays,
    habits: habits.map((habit) => {
      const done = habitDone.get(habit.key) || 0;
      return {
        key: habit.key,
        label: habit.label,
        group: habit.group,
        special: habit.special || null,
        done,
        possible: windowDays,
        pct: Math.round((done / windowDays) * 100),
      };
    }),
  });
});

// ---------- weekly review ----------

function weeklyReviewPayload(clock) {
  const weekStart = weekStartFor(clock.today);
  const daysElapsed =
    Math.round((Date.parse(clock.today) - Date.parse(weekStart)) / 86400000) + 1;
  const habits = visibleHabits();
  const total = habits.length;
  // Hidden habits stop counting, including the Workout habit.
  const workoutTracked = habits.some((habit) => habit.key === 'workout');
  const tickMap = ticksForRange(weekStart, clock.today);
  const planMap = plansForRange(weekStart, clock.today);
  const photoScan = scanPhotos(currentPhotoFolder(), clock.timeZone);
  const dayRows = [];
  for (let i = 0; i < daysElapsed; i++) {
    const date = shiftDate(weekStart, i);
    const ticks = tickMap.get(date) || new Set();
    const doneSet = doneSetFor(
      date,
      ticks,
      planMap.get(date) || new Map(),
      photoScan.dates,
      habits
    );
    dayRows.push({
      date,
      done: doneSet.size,
      workout: workoutTracked && ticks.has('workout'),
    });
  }
  const summary = summarizeWeek({ weekStart, today: clock.today, total, days: dayRows });
  const row = db.prepare('SELECT note FROM weekly_reviews WHERE week_start = ?').get(weekStart);
  return {
    week_start: weekStart,
    week_end: summary.weekEnd,
    today: clock.today,
    days: summary.daysElapsed,
    average: summary.average,
    perfect_days: summary.perfectDays,
    workouts: summary.workouts,
    note: row?.note || '',
  };
}

app.get('/api/weekly-review', (req, res) => {
  res.json(weeklyReviewPayload(requestClock(req)));
});

app.put('/api/weekly-review', (req, res) => {
  const clock = requestClock(req);
  const raw = req.body?.note;
  if (raw !== undefined && typeof raw !== 'string') {
    return res.status(400).json({ error: 'Write the weekly note as text.' });
  }
  const note = String(raw ?? '').trim();
  if (note.length > 5000) {
    return res.status(400).json({ error: 'Keep the weekly note to 5000 characters or less.' });
  }
  const weekStart = weekStartFor(clock.today);
  db.prepare(
    `INSERT INTO weekly_reviews (week_start, note, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(week_start) DO UPDATE SET note = excluded.note, updated_at = CURRENT_TIMESTAMP`
  ).run(weekStart, note);
  res.json(weeklyReviewPayload(clock));
});

// ---------- next up ----------

app.get('/api/next-up', async (req, res) => {
  const clock = requestClock(req);
  let event = null;
  try {
    const preview = await google.eventsPreview({
      days: google.googleSelectedDays(),
      timeZone: clock.timeZone,
    });
    event = firstUpcomingEvent(preview, clock.now.getTime());
  } catch (err) {
    // The to-dos still belong in Next up when the calendar cannot be read.
    console.error('Next event read failed:', err);
  }
  const todos = db
    .prepare(
      "SELECT id, text, due_date FROM todos WHERE done = 0 AND due_date <> '' AND due_date <= ? ORDER BY due_date, id"
    )
    .all(clock.today)
    .map((row) => ({
      id: row.id,
      text: row.text,
      due_date: row.due_date,
      overdue: row.due_date < clock.today,
    }));
  res.json({ today: clock.today, event, todos });
});

// ---------- Notion workouts ----------

function notionConfig() {
  const token = (getSetting('notion_token') || process.env.NOTION_TOKEN || '').trim();
  const pageTitle = (getSetting('notion_page_title') || 'Workout Weight').trim() || 'Workout Weight';
  return { token, pageTitle };
}

async function resolveTable(token, pageTitle, refresh = false) {
  let pageId = refresh ? '' : getSetting('notion_page_id') || '';
  let tableId = refresh ? '' : getSetting('notion_table_id') || '';
  if (!pageId) {
    const page = await notion.findPage(token, pageTitle);
    pageId = page.id;
    setSetting('notion_page_id', pageId);
    deleteSetting('notion_table_id');
    tableId = '';
  }
  if (!tableId) {
    tableId = await notion.findTableId(token, pageId, pageTitle);
    setSetting('notion_table_id', tableId);
  }
  return { pageId, tableId };
}

async function fetchLiveTable(token, pageTitle) {
  let ids = await resolveTable(token, pageTitle, false);
  try {
    const blocks = await notion.blockChildren(token, ids.tableId, pageTitle);
    return { ...ids, parsed: notion.parseTableBlocks(blocks) };
  } catch (err) {
    // Cached ids can go stale if the page or table was rebuilt. Find them again once.
    if (err instanceof notion.NotionError && (err.status === 404 || err.code === 'object_not_found')) {
      ids = await resolveTable(token, pageTitle, true);
      const blocks = await notion.blockChildren(token, ids.tableId, pageTitle);
      return { ...ids, parsed: notion.parseTableBlocks(blocks) };
    }
    throw err;
  }
}

function saveNotionSnapshot(data) {
  db.prepare(
    `INSERT INTO notion_snapshots (id, json, fetched_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`
  ).run(JSON.stringify(data), data.fetchedAt);
}

function loadNotionSnapshot() {
  const row = db.prepare('SELECT json, fetched_at FROM notion_snapshots WHERE id = 1').get();
  if (!row) return null;
  try {
    const data = JSON.parse(row.json);
    if (!data || !Array.isArray(data.exercises) || !Array.isArray(data.days)) return null;
    return { ...data, fetchedAt: data.fetchedAt || row.fetched_at };
  } catch {
    return null;
  }
}

app.get('/api/notion/workouts', async (req, res) => {
  const { token, pageTitle } = notionConfig();
  if (!token) return res.json({ configured: false });
  try {
    const live = await fetchLiveTable(token, pageTitle);
    const data = notion.tableToClientData(live.parsed, pageTitle);
    data.fetchedAt = new Date().toISOString();
    saveNotionSnapshot(data);
    res.json(withClock({ configured: true, ok: true, stale: false, ...data }, req));
  } catch (err) {
    const message = err instanceof notion.NotionError ? err.message : 'Could not read Notion right now.';
    const snapshot = loadNotionSnapshot();
    if (snapshot) {
      return res.json(
        withClock({ configured: true, ok: false, stale: true, error: message, ...snapshot }, req)
      );
    }
    res.json(withClock({ configured: true, ok: false, stale: false, error: message }, req));
  }
});

app.get('/api/notion/status', async (req, res) => {
  const { token, pageTitle } = notionConfig();
  if (!token) return res.json({ configured: false, ok: false, error: 'Notion is not connected yet.' });
  try {
    await notion.checkToken(token);
    const live = await fetchLiveTable(token, pageTitle);
    const data = notion.tableToClientData(live.parsed, pageTitle);
    if (data.exercises.length === 0) {
      return res.json({
        configured: true,
        ok: false,
        error: `The “${pageTitle}” page has a table, but no exercise columns.`,
      });
    }
    res.json({
      configured: true,
      ok: true,
      pageTitle: data.pageTitle,
      exercises: data.exercises.length,
      days: data.days.length,
    });
  } catch (err) {
    if (err instanceof notion.NotionError) {
      return res.json({ configured: true, ok: false, error: err.message });
    }
    res.json({ configured: true, ok: false, error: 'Could not check Notion right now.' });
  }
});

function parseLiftEntries(rawEntries) {
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    return { error: 'Add at least one exercise.' };
  }
  if (rawEntries.length > 40) {
    return { error: 'Add 40 exercises or fewer at once.' };
  }
  const entries = [];
  const seen = new Set();
  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i] || {};
    const exercise = String(raw.exercise || '').trim();
    if (!exercise) return { error: `Pick an exercise for row ${i + 1}.` };
    if (seen.has(exercise)) {
      return { error: `“${exercise}” is listed twice. Keep one row for each exercise.` };
    }
    seen.add(exercise);
    const weight = Number(raw.weight);
    if (!Number.isFinite(weight) || weight <= 0 || weight > 2000) {
      return { error: `Add a weight in pounds for “${exercise}”, for example 45.` };
    }
    const reps = Number(raw.reps);
    if (!Number.isInteger(reps) || reps < 1 || reps > 500) {
      return { error: `Add reps as a whole number for “${exercise}”, for example 8.` };
    }
    entries.push({ exercise, weight, reps });
  }
  return { entries };
}

// Saves one or more exercise cells for the same day. All cells go into the
// Notion row with one PATCH, so a whole workout saves at once.
async function saveNotionCells(req, res, rawEntries) {
  const date = String(req.body?.date || '');
  const place = String(req.body?.place || '').trim().slice(0, 100);
  if (!isValidDate(date)) return badDate(res);
  if (date > requestClock(req).today) {
    return res.status(400).json({ error: 'You cannot log a workout for a future day.' });
  }
  const checked = parseLiftEntries(rawEntries);
  if (checked.error) return res.status(400).json({ error: checked.error });
  const { token, pageTitle } = notionConfig();
  if (!token) {
    return res.status(400).json({ error: 'Notion is not connected. Add your Notion token in Settings.' });
  }

  try {
    let live = await fetchLiveTable(token, pageTitle);
    let { parsed } = live;
    const columns = [];
    for (const entry of checked.entries) {
      const columnIndex = notion.findColumnIndex(parsed, entry.exercise);
      if (columnIndex < 0) {
        return res.status(400).json({ error: `“${entry.exercise}” is not a column in the Notion table.` });
      }
      columns.push({
        ...entry,
        columnIndex,
        text: notion.formatCellText(entry.weight, entry.reps),
      });
    }

    let row = parsed.rows.find((item) => item.date === date);
    if (!row) {
      if (!place) {
        return res.status(400).json({
          error: 'Add a place for this day (for example Goodlife or Crunch) so Life OS can add the day to Notion.',
        });
      }
      const width = parsed.headers.length;
      if (width < 3) {
        return res.status(502).json({ error: 'The Notion table has no exercise columns.' });
      }
      const texts = new Array(width).fill('');
      texts[0] = notion.formatDayText(date);
      texts[1] = place;
      const dayRows = parsed.rows.filter((item) => item.date);
      const afterBlockId = dayRows.length > 0 ? dayRows[dayRows.length - 1].blockId : null;
      await notion.appendTableRow(token, live.tableId, afterBlockId, texts, pageTitle);

      // Notion assigns the new row id, so read the table again before editing its cells.
      live = await fetchLiveTable(token, pageTitle);
      parsed = live.parsed;
      row = parsed.rows.find((item) => item.date === date);
      if (!row) {
        throw new notion.NotionError('Life OS added the day, but could not find the new row. Try Sync in a moment.');
      }
    }

    const changedByColumn = new Map(columns.map((item) => [item.columnIndex, item]));
    const width = parsed.headers.length;
    const cells = [];
    for (let i = 0; i < width; i++) {
      const changed = changedByColumn.get(i);
      if (changed) {
        cells.push([{ type: 'text', text: { content: changed.text } }]);
      } else {
        cells.push(notion.richTextForRow(row.rawCells?.[i]));
      }
    }
    await notion.updateTableRow(token, row.blockId, cells, pageTitle);

    const fresh = await fetchLiveTable(token, pageTitle);
    const data = notion.tableToClientData(fresh.parsed, pageTitle);
    data.fetchedAt = new Date().toISOString();
    saveNotionSnapshot(data);
    const updatedEntries = columns.map((item) => ({ exercise: item.exercise, text: item.text }));
    res.json(
      withClock(
        {
          configured: true,
          ok: true,
          stale: false,
          ...data,
          updated: {
            date,
            entries: updatedEntries,
            exercise: updatedEntries[0].exercise,
            text: updatedEntries[0].text,
          },
        },
        req
      )
    );
  } catch (err) {
    if (err instanceof notion.NotionError) {
      return res.status(502).json({ error: err.message });
    }
    console.error('Notion save failed:', err);
    res.status(500).json({ error: 'Something went wrong while saving to Notion.' });
  }
}

// One exercise (the old shape) or several exercises at once for the same day.
app.put('/api/notion/cell', (req, res) => {
  saveNotionCells(req, res, [
    { exercise: req.body?.exercise, weight: req.body?.weight, reps: req.body?.reps },
  ]);
});

app.put('/api/notion/cells', (req, res) => {
  saveNotionCells(req, res, req.body?.entries);
});

// Remove one exercise value from a day row. Other cells stay as they are.
app.post('/api/notion/cells/clear', async (req, res) => {
  const date = String(req.body?.date || '');
  const exercise = String(req.body?.exercise || '').trim();
  if (!isValidDate(date)) return badDate(res);
  if (!exercise) return res.status(400).json({ error: 'Pick an exercise to clear.' });
  if (date > requestClock(req).today) {
    return res.status(400).json({ error: 'You cannot change a workout for a future day.' });
  }
  const { token, pageTitle } = notionConfig();
  if (!token) {
    return res.status(400).json({ error: 'Notion is not connected. Add your Notion token in Settings.' });
  }
  try {
    const live = await fetchLiveTable(token, pageTitle);
    const { parsed } = live;
    const columnIndex = notion.findColumnIndex(parsed, exercise);
    if (columnIndex < 0) {
      return res.status(400).json({ error: `“${exercise}” is not a column in the Notion table.` });
    }
    const row = parsed.rows.find((item) => item.date === date);
    if (!row) return res.status(404).json({ error: 'Life OS could not find that day in Notion.' });
    const cells = [];
    for (let i = 0; i < parsed.headers.length; i++) {
      cells.push(i === columnIndex ? [] : notion.richTextForRow(row.rawCells?.[i]));
    }
    await notion.updateTableRow(token, row.blockId, cells, pageTitle);
    const fresh = await fetchLiveTable(token, pageTitle);
    const data = notion.tableToClientData(fresh.parsed, pageTitle);
    data.fetchedAt = new Date().toISOString();
    saveNotionSnapshot(data);
    res.json(
      withClock({ configured: true, ok: true, stale: false, ...data, cleared: { date, exercise } }, req)
    );
  } catch (err) {
    if (err instanceof notion.NotionError) return res.status(502).json({ error: err.message });
    console.error('Notion clear failed:', err);
    res.status(500).json({ error: 'Something went wrong while clearing that entry in Notion.' });
  }
});

// ---------- recipes ----------

// Show a recipe photo only when the file is here, so a missing photo never
// shows as a broken image.
function recipeImageFileExists(file) {
  return Boolean(file) && SYNC_IMAGE_RE.test(file) && fs.existsSync(path.join(IMAGES_DIR, file));
}

function recipeToClient(row) {
  let ingredients = [];
  let steps = [];
  let nutrition = {};
  try {
    ingredients = JSON.parse(row.ingredients_json || '[]');
  } catch {}
  try {
    steps = JSON.parse(row.steps_json || '[]');
  } catch {}
  try {
    nutrition = JSON.parse(row.nutrition_json || '{}');
  } catch {}
  return {
    id: row.id,
    name: row.name,
    site_name: row.site_name || '',
    source_url: row.source_url,
    image_url: recipeImageFileExists(row.image_file)
      ? `/api/recipe-images/${row.image_file}`
      : '',
    servings: row.servings || '',
    created_at: row.created_at,
    ingredients: Array.isArray(ingredients) ? ingredients : [],
    steps: Array.isArray(steps) ? steps : [],
    nutrition: nutrition && typeof nutrition === 'object' && !Array.isArray(nutrition) ? nutrition : {},
    favorite: !!row.favorite,
  };
}

app.get('/api/recipes', (req, res) => {
  res.json(db.prepare('SELECT * FROM recipe_book ORDER BY id DESC').all().map(recipeToClient));
});

app.post('/api/recipes/import', async (req, res) => {
  const rawUrl = String(req.body?.url || '').trim();
  if (!rawUrl) return res.status(400).json({ error: 'Paste a recipe link first.' });

  const quick = db.prepare('SELECT * FROM recipe_book WHERE source_url = ?').get(rawUrl);
  if (quick) return res.json({ recipe: recipeToClient(quick), existed: true });

  try {
    const recipe = await fetchRecipePage(rawUrl);
    const existing = db.prepare('SELECT * FROM recipe_book WHERE source_url = ?').get(recipe.sourceUrl);
    if (existing) return res.json({ recipe: recipeToClient(existing), existed: true });

    let imageFile = '';
    const image = await downloadRecipeImage(recipe.imageUrl);
    if (image) {
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
      imageFile = `${crypto.randomBytes(8).toString('hex')}.${image.ext}`;
      fs.writeFileSync(path.join(IMAGES_DIR, imageFile), image.buffer);
    }

    const info = db
      .prepare(
        `INSERT INTO recipe_book
           (name, source_url, site_name, image_file, servings, ingredients_json, steps_json, nutrition_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        recipe.name,
        recipe.sourceUrl,
        recipe.siteName,
        imageFile,
        recipe.servings,
        JSON.stringify(recipe.ingredients),
        JSON.stringify(recipe.steps),
        JSON.stringify(recipe.nutrition)
      );
    const row = db.prepare('SELECT * FROM recipe_book WHERE id = ?').get(info.lastInsertRowid);
    res.json({ recipe: recipeToClient(row), existed: false });
  } catch (err) {
    if (err instanceof RecipeError) {
      return res.status(err.status || 422).json({ error: err.message });
    }
    console.error('Recipe import failed:', err);
    res.status(500).json({ error: 'Something went wrong while reading that link. Nothing was saved.' });
  }
});

app.get('/api/recipe-images/:file', (req, res) => {
  const file = String(req.params.file || '');
  if (!/^[a-f0-9]{16}\.(jpg|jpeg|png|webp|gif|avif)$/.test(file)) {
    return res.status(404).json({ error: 'Image not found.' });
  }
  const full = path.join(IMAGES_DIR, file);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'Image not found.' });
  res.sendFile(full);
});

app.get('/api/recipes/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM recipe_book WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Recipe not found.' });
  res.json(recipeToClient(row));
});

app.put('/api/recipes/:id/favorite', (req, res) => {
  const row = db.prepare('SELECT * FROM recipe_book WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Recipe not found.' });
  const favorite = req.body?.favorite ? 1 : 0;
  db.prepare('UPDATE recipe_book SET favorite = ? WHERE id = ?').run(favorite, row.id);
  res.json(recipeToClient({ ...row, favorite }));
});

app.delete('/api/recipes/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM recipe_book WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Recipe not found.' });
  if (row.image_file) {
    try {
      fs.unlinkSync(path.join(IMAGES_DIR, path.basename(row.image_file)));
    } catch {}
  }
  db.prepare('DELETE FROM recipe_book WHERE id = ?').run(row.id);
  res.json({ ok: true });
});

// ---------- Google Calendar ----------

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])
  );
}

function googleCallbackPage(title, message, ok) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Life OS</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; box-sizing: border-box; background: #f5f5f2; color: #1c1f1c; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 470px; background: #ffffff; border: 1px solid #e2e4df; border-radius: 18px; padding: 32px 34px; box-sizing: border-box; }
  .mark { width: 42px; height: 42px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 16px; font-size: 21px; font-weight: 700; background: ${ok ? '#e8f2ec' : '#fbeeec'}; color: ${ok ? '#175237' : '#8f2a22'}; }
  h1 { margin: 0 0 8px; font-size: 25px; font-weight: 650; letter-spacing: -0.01em; color: #111311; }
  p { margin: 0; font-size: 16px; line-height: 1.55; color: #4d534d; }
</style>
</head>
<body>
  <main>
    <div class="mark" aria-hidden="true">${ok ? '✓' : '!'}</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

function googleRedirectUri() {
  if (process.env.GOOGLE_REDIRECT_URI) return process.env.GOOGLE_REDIRECT_URI;
  return `http://127.0.0.1:${PORT}/api/google/callback`;
}

app.get('/api/google/status', (req, res) => {
  res.json(google.googleStatus());
});

app.get('/api/google/calendars', async (req, res) => {
  try {
    const result = await google.listCalendars();
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof google.GoogleError) {
      return res.json({
        ok: false,
        calendars: [],
        selected: google.selectedCalendarIds(),
        days: google.googleSelectedDays(),
        error: err.message,
      });
    }
    console.error('Google calendar list failed:', err);
    res.json({
      ok: false,
      calendars: [],
      selected: google.selectedCalendarIds(),
      days: google.googleSelectedDays(),
      error: 'Could not read your Google calendars right now. Try again.',
    });
  }
});

app.put('/api/google/calendars', (req, res) => {
  const days = req.body?.days === undefined ? google.googleSelectedDays() : Number(req.body.days);
  if (![7, 14].includes(days)) return res.status(400).json({ error: 'Pick 7 or 14 days.' });
  let ids;
  if (req.body?.calendar_ids === undefined) {
    ids = google.selectedCalendarIds();
  } else {
    if (!Array.isArray(req.body.calendar_ids)) {
      return res.status(400).json({ error: 'Pick at least one calendar.' });
    }
    ids = [
      ...new Set(req.body.calendar_ids.map((id) => String(id || '').trim()).filter(Boolean)),
    ];
    if (ids.length === 0) return res.status(400).json({ error: 'Pick at least one calendar.' });
    if (ids.length > 50 || ids.some((id) => id.length > 500)) {
      return res.status(400).json({ error: 'Pick 50 calendars or fewer.' });
    }
  }
  setSetting('google_days', String(days));
  setSetting('google_calendar_ids', JSON.stringify(ids));
  res.json({ ok: true, calendar_ids: ids, days });
});

app.put('/api/google/credentials', (req, res) => {
  try {
    const status = google.saveCredentials({
      clientId: req.body?.client_id,
      clientSecret: req.body?.client_secret,
    });
    res.json(status);
  } catch (err) {
    if (err instanceof google.GoogleError) return res.status(400).json({ error: err.message });
    console.error('Google credentials save failed:', err);
    res.status(500).json({ error: 'Could not save the Google settings. Try again.' });
  }
});

app.post('/api/google/connect', (req, res) => {
  try {
    res.json({ url: google.startAuth(googleRedirectUri()) });
  } catch (err) {
    if (err instanceof google.GoogleError) return res.status(400).json({ error: err.message });
    console.error('Google sign-in start failed:', err);
    res.status(500).json({ error: 'Could not start the Google sign-in. Try again.' });
  }
});

app.get('/api/google/callback', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const sendPage = (status, title, message, ok) => {
    res.status(status).type('html').send(googleCallbackPage(title, message, ok));
  };
  const error = String(req.query.error || '');
  const state = String(req.query.state || '');
  const code = String(req.query.code || '');
  if (error) {
    google.takePending(state);
    if (error === 'access_denied') {
      return sendPage(
        200,
        'Sign-in was cancelled',
        'Nothing changed. Go back to Life OS and click Connect Google Calendar when you are ready.',
        false
      );
    }
    return sendPage(200, 'Google did not finish the connection', 'Go back to Life OS and try again.', false);
  }
  if (!code || !state) {
    return sendPage(400, 'This link is not complete', 'Go back to Life OS and click Connect Google Calendar again.', false);
  }
  try {
    await google.exchangeCode(code, state);
    return sendPage(
      200,
      'Google Calendar is connected',
      'Return to Life OS. Your Dashboard now shows your next calendar events.',
      true
    );
  } catch (err) {
    if (err instanceof google.GoogleError) {
      return sendPage(400, 'Google Calendar did not connect', err.message, false);
    }
    console.error('Google callback failed:', err);
    return sendPage(
      500,
      'Google Calendar did not connect',
      'Something went wrong while finishing the connection. Go back to Life OS and try again.',
      false
    );
  }
});

app.post('/api/google/disconnect', (req, res) => {
  google.clearTokens();
  deleteSetting('google_calendar_ids');
  res.json(google.googleStatus());
});

app.get('/api/google/events', async (req, res) => {
  try {
    res.json(
      await google.eventsPreview({
        days: google.googleSelectedDays(),
        today: req.query.today,
        timeZone: req.query.tz,
      })
    );
  } catch (err) {
    console.error('Google Calendar read failed:', err);
    const status = google.googleStatus();
    res.json({
      configured: status.configured,
      connected: status.connected,
      ok: false,
      days: [],
      error: 'Could not read Google Calendar right now. Try again in a moment.',
    });
  }
});

// ---------- Daily Photo reminder ----------

function photoReminderStatus(clock) {
  const enabled = getSetting('photo_reminder_enabled') !== '0';
  const time = reminderTimeSetting();
  const [hour, minute] = time.split(':').map(Number);
  const nowMinutes = zoneMinutes(clock.now, clock.timeZone);
  const alreadySent = getSetting('photo_reminder_last_sent') === clock.today;
  const due = enabled && !alreadySent && nowMinutes >= hour * 60 + minute;
  let photoDone = false;
  if (due) {
    // Only read the photo folder when a reminder could be sent.
    const scan = scanPhotos(currentPhotoFolder(), clock.timeZone);
    photoDone = (scan.dates[clock.today] || 0) > 0;
  }
  return {
    enabled,
    time,
    today: clock.today,
    photoDone,
    shouldNotify: due && !photoDone,
  };
}

app.get('/api/photo-reminder', (req, res) => {
  const status = photoReminderStatus(requestClock(req));
  res.json({
    enabled: status.enabled,
    time: status.time,
    today: status.today,
    shouldNotify: status.shouldNotify,
  });
});

app.post('/api/photo-reminder/claim', (req, res) => {
  const clock = requestClock(req);
  const status = photoReminderStatus(clock);
  if (!status.shouldNotify) return res.json({ notify: false });
  setSetting('photo_reminder_last_sent', clock.today);
  res.json({ notify: true, date: clock.today, time: status.time });
});

// ---------- Helper (phone web app) ----------

// Notes from the Helper sheet. Life OS saves each note and posts it as a GitHub
// issue when a token is set. A GitHub Actions workflow then makes the change
// by itself, pushes it to main, and closes the issue.
app.get('/api/helper', async (req, res) => {
  try {
    const status = helperStatus();
    const [workflowInstalled] = await Promise.all([
      helperWorkflowInstalled(),
      status.configured ? refreshHelperIssueStates() : Promise.resolve(),
    ]);
    res.json({ ...status, workflow_installed: workflowInstalled, requests: listHelperRequests() });
  } catch (err) {
    console.error('Helper load failed:', err);
    res.status(500).json({ error: 'Life OS could not load the Helper. Try again.' });
  }
});

// GitHub does not let a token add files under .github/workflows without the
// Workflows permission. So the owner adds the workflow once with one tap:
// this link opens GitHub's new-file page with the workflow filled in, ready
// for "Commit changes". The source copy is scripts/helper-workflow.yml.
app.get('/api/helper/workflow', (req, res) => {
  let yaml = '';
  try {
    yaml = fs.readFileSync(path.join(rootDir, 'scripts', 'helper-workflow.yml'), 'utf8');
  } catch {
    yaml = '';
  }
  if (!yaml.trim()) {
    return res.status(404).json({ error: 'The Helper workflow file is missing.' });
  }
  const repo = helperRepo();
  const url = `https://github.com/${repo}/new/main?filename=${encodeURIComponent(
    '.github/workflows/helper.yml'
  )}&value=${encodeURIComponent(yaml)}`;
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, url);
});

app.post('/api/helper/requests', async (req, res) => {
  try {
    const request = await sendNote(req.body?.text);
    res.status(201).json({ request });
  } catch (err) {
    if (err instanceof HelperError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Helper note failed:', err);
    res.status(500).json({ error: 'Life OS could not save the note. Try again.' });
  }
});

app.post('/api/helper/requests/:id/send', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(404).json({ error: 'That note is not there any more.' });
  }
  try {
    const request = await trySendHelperRequest(id);
    res.json({ request });
  } catch (err) {
    if (err instanceof HelperError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Helper resend failed:', err);
    res.status(500).json({ error: 'Life OS could not send the note. Try again.' });
  }
});

app.post('/api/helper/requests/:id/retry', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(404).json({ error: 'That note is not there any more.' });
  }
  try {
    const request = await retryHelperRequest(id);
    res.json({ request });
  } catch (err) {
    if (err instanceof HelperError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Helper retry failed:', err);
    res.status(500).json({ error: 'Life OS could not try the note again. Try again.' });
  }
});

app.put('/api/helper/token', async (req, res) => {
  try {
    res.json(await saveHelperToken(req.body?.token));
  } catch (err) {
    if (err instanceof HelperError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Helper token check failed:', err);
    res.status(500).json({ error: 'Life OS could not check the token. Try again.' });
  }
});

app.delete('/api/helper/token', (req, res) => {
  res.json(clearHelperToken());
});

// ---------- settings ----------

function settingsPayload() {
  const { token, pageTitle } = notionConfig();
  const folder = currentPhotoFolder();
  let folderExists = false;
  try {
    folderExists = fs.statSync(folder).isDirectory();
  } catch {}
  const auto = autoBackupStatus();
  return {
    notion_configured: !!token,
    notion_page_title: pageTitle,
    photo_folder: folder,
    photo_folder_exists: folderExists,
    photo_folder_custom: Boolean(storedPhotoFolder()),
    photo_reminder_enabled: getSetting('photo_reminder_enabled') !== '0',
    photo_reminder_time: reminderTimeSetting(),
    auto_backup_enabled: auto.enabled,
    auto_backup_folder: auto.folder,
    auto_backup_folder_exists: auto.folder_exists,
    auto_backup_last_date: auto.last_date,
    auto_backup_last_error: auto.last_error,
    time_zone_data: String(process.versions.tz || ''),
    time_zone_data_ok: tzDataIsCurrent(),
  };
}

app.get('/api/settings', (req, res) => {
  res.json(settingsPayload());
});

app.put('/api/settings', (req, res) => {
  const folderInput =
    req.body?.photo_folder === undefined ? undefined : String(req.body.photo_folder || '').trim();
  if (
    folderInput !== undefined &&
    folderInput &&
    (!path.isAbsolute(folderInput) || folderInput.length > 1000 || folderInput.includes('\0'))
  ) {
    return res.status(400).json({ error: 'Choose a full folder path on this Mac.' });
  }
  const timeInput =
    req.body?.photo_reminder_time === undefined
      ? undefined
      : String(req.body.photo_reminder_time || '').trim();
  if (timeInput !== undefined && !REMINDER_TIME_RE.test(timeInput)) {
    return res.status(400).json({ error: 'Pick a time for the photo reminder.' });
  }

  const autoFolderInput =
    req.body?.auto_backup_folder === undefined
      ? undefined
      : String(req.body.auto_backup_folder || '').trim();
  if (
    autoFolderInput !== undefined &&
    autoFolderInput &&
    (!path.isAbsolute(autoFolderInput) ||
      autoFolderInput.length > 1000 ||
      autoFolderInput.includes('\0'))
  ) {
    return res.status(400).json({ error: 'Choose a full backup folder path on this Mac.' });
  }
  if (autoFolderInput) {
    let isFolder = false;
    try {
      isFolder = fs.statSync(autoFolderInput).isDirectory();
    } catch {}
    if (!isFolder) {
      return res
        .status(400)
        .json({ error: 'That backup folder does not exist. Pick a folder that is there.' });
    }
  }
  const autoEnabledNext =
    req.body?.auto_backup_enabled === undefined
      ? getSetting('auto_backup_enabled') === '1'
      : Boolean(req.body.auto_backup_enabled);
  const autoFolderNext = autoFolderInput !== undefined ? autoFolderInput : autoBackupFolder();
  if (autoEnabledNext && !autoFolderNext) {
    return res.status(400).json({ error: 'Choose a backup folder first.' });
  }

  let changed = false;
  if (req.body?.notion_token !== undefined) {
    const token = String(req.body.notion_token || '').trim();
    const prev = getSetting('notion_token') || '';
    if (!token) {
      if (prev) {
        deleteSetting('notion_token');
        changed = true;
      }
    } else if (token !== prev) {
      setSetting('notion_token', token);
      changed = true;
    }
  }
  if (req.body?.notion_page_title !== undefined) {
    const title = String(req.body.notion_page_title || '').trim() || 'Workout Weight';
    const prev = getSetting('notion_page_title') || 'Workout Weight';
    if (title !== prev) {
      setSetting('notion_page_title', title);
      changed = true;
    }
  }
  if (folderInput !== undefined) {
    const prev = storedPhotoFolder();
    if (folderInput !== prev) {
      if (folderInput) setSetting('photo_folder', folderInput);
      else deleteSetting('photo_folder');
    }
  }
  if (req.body?.photo_reminder_enabled !== undefined) {
    const next = req.body.photo_reminder_enabled ? '1' : '0';
    if (next !== (getSetting('photo_reminder_enabled') || '1')) {
      setSetting('photo_reminder_enabled', next);
    }
  }
  if (timeInput !== undefined) {
    if (timeInput !== reminderTimeSetting()) {
      setSetting('photo_reminder_time', timeInput);
      deleteSetting('photo_reminder_last_sent');
    }
  }
  if (req.body?.auto_backup_enabled !== undefined) {
    const next = autoEnabledNext ? '1' : '0';
    if (next !== (getSetting('auto_backup_enabled') || '0')) {
      setSetting('auto_backup_enabled', next);
    }
  }
  if (autoFolderInput !== undefined && autoFolderInput !== autoBackupFolder()) {
    if (autoFolderInput) setSetting('auto_backup_folder', autoFolderInput);
    else deleteSetting('auto_backup_folder');
    // A new folder starts fresh: today's backup goes there, and old errors no longer apply.
    deleteSetting('auto_backup_last_date');
    deleteSetting('auto_backup_last_error');
  }
  if (autoEnabledNext && autoFolderNext) autoBackupTick(true);
  if (changed) {
    // A different token or page needs a fresh lookup and must not show old cached rows.
    for (const key of NOTION_CACHE_KEYS) deleteSetting(key);
    db.prepare('DELETE FROM notion_snapshots WHERE id = 1').run();
  }
  res.json(settingsPayload());
});

app.post('/api/auto-backup/run', (req, res) => {
  const result = runAutoBackup();
  if (!result.ok) return res.status(400).json({ error: result.error });
  res.json({ ok: true, file: path.basename(result.file), date: result.date });
});

app.get('/api/export', (req, res) => {
  const filename = `life-os-backup-${requestClock(req).today}.json`;
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.json(buildExportData());
});

app.post('/api/restore/preview', (req, res) => {
  try {
    res.json(previewBackup(req.body?.backup));
  } catch (err) {
    if (err instanceof BackupError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Backup check failed:', err);
    res.status(500).json({ error: 'Life OS could not check that backup file. Try again.' });
  }
});

app.post('/api/restore', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = restoreBackup(req.body?.backup);
    // A restored backup may turn automatic backup on with its own folder.
    autoBackupTick(true);
    res.json(result);
  } catch (err) {
    if (err instanceof BackupError) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    console.error('Restore failed:', err);
    res.status(500).json({ error: 'Restore failed. Nothing changed. Try again.' });
  }
});

// ---------- static frontend ----------

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

if (!tzDataIsCurrent()) {
  console.warn(
    `Node.js time zone data is old (${process.versions.tz || 'unknown'}). Use a newer Node.js for current time rules.`
  );
}

app.listen(PORT, HOST, () => {
  console.log(`Life OS is running on http://localhost:${PORT}`);
});
