import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, dataDir, getSetting, setSetting, deleteSetting } from './db.js';
import {
  HABITS,
  HABIT_MAP,
  GROUPS,
  TOTAL_HABITS,
  isValidDate,
  shiftDate,
} from './habits.js';
import {
  msUntilNextDay,
  timeLabel,
  tzDataIsCurrent,
  validTimeZone,
  zoneDateStr,
  zoneHour,
} from './clock.js';
import { scanPhotos, photoFolder } from './photos.js';
import * as notion from './notion.js';
import * as google from './google.js';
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
app.use(express.json({ limit: '1mb' }));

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

// ---------- backups ----------

// The Notion token, Google credentials and Google tokens never go into a backup file.
function exportableSettings() {
  return db
    .prepare('SELECT key, value FROM settings ORDER BY key')
    .all()
    .filter((row) => !String(row.key).startsWith('notion_') && !String(row.key).startsWith('google_'));
}

function buildExportData() {
  return {
    exported_at: new Date().toISOString(),
    version: 4,
    habit_ticks: db.prepare('SELECT habit, date FROM track_ticks ORDER BY date, habit').all(),
    day_plans: db.prepare('SELECT date, slot, title, done FROM day_plans ORDER BY date, slot').all(),
    days: db.prepare('SELECT date, rating, note FROM days ORDER BY date').all(),
    todos: db.prepare('SELECT id, text, done, created_at, done_at FROM todos ORDER BY id').all(),
    recipes: db
      .prepare(
        `SELECT id, name, source_url, site_name, servings, ingredients_json, steps_json, nutrition_json, created_at
         FROM recipe_book ORDER BY id`
      )
      .all(),
    settings: exportableSettings(),
  };
}

function writeDailyBackup() {
  try {
    const dir = path.join(dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `life-os-${zoneDateStr(new Date(), validTimeZone(''))}.json`);
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(buildExportData(), null, 2));
    }
    const files = fs
      .readdirSync(dir)
      .filter((name) => /^life-os-\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort();
    while (files.length > 30) {
      fs.unlinkSync(path.join(dir, files.shift()));
    }
  } catch (err) {
    console.error('Daily backup failed:', err.message);
  }
}

writeDailyBackup();
setInterval(writeDailyBackup, 60 * 60 * 1000).unref();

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

function doneSetFor(date, ticks, plansBySlot, photoDates) {
  const done = new Set();
  for (const habit of HABITS) {
    if (habit.special === 'plan') {
      // Plan counts as done when at least one of the 3 things is written down.
      if ([1, 2, 3].some((slot) => plansBySlot?.get(slot)?.title)) done.add(habit.key);
    } else if (habit.special === 'task') {
      // "Complete Task #N" mirrors the planned task. It has no tick of its own.
      const item = plansBySlot?.get(habit.slot);
      if (item?.title && item.done) done.add(habit.key);
    } else if (habit.special === 'photo') {
      if ((photoDates?.[date] || 0) > 0) done.add(habit.key);
    } else if (ticks.has(habit.key) && HABIT_MAP[habit.key]) {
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
  const photoScan = options.photoScan || scanPhotos(photoFolder(), timeZone);
  const tickSet = ticks || ticksForRange(date, date).get(date) || new Set();
  const planMap = plansBySlot || plansForRange(date, date).get(date) || new Map();
  const future = date > todayStr;
  // A future-dated photo file must not tick a future day.
  const done = future ? new Set() : doneSetFor(date, tickSet, planMap, photoScan.dates);
  const photoCount = future ? 0 : photoScan.dates[date] || 0;
  return {
    date,
    habits: HABITS.map((habit) => ({
      key: habit.key,
      label: habit.label,
      group: habit.group,
      special: habit.special || null,
      done: done.has(habit.key),
    })),
    doneKeys: [...done],
    doneCount: done.size,
    total: TOTAL_HABITS,
    pct: future ? null : Math.round((done.size / TOTAL_HABITS) * 100),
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
  });
});

// ---------- general to-do list ----------

function todoList() {
  return db
    .prepare('SELECT id, text, done FROM todos ORDER BY id')
    .all()
    .map((row) => ({ id: row.id, text: row.text, done: !!row.done }));
}

function parseTodoId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

app.get('/api/todos', (req, res) => {
  res.json({ todos: todoList() });
});

app.post('/api/todos', (req, res) => {
  const text = String(req.body?.text ?? '').trim();
  if (!text) return res.status(400).json({ error: 'Write a task first.' });
  if (text.length > 300) {
    return res.status(400).json({ error: 'Keep a task to 300 characters or less.' });
  }
  db.prepare('INSERT INTO todos (text, done) VALUES (?, 0)').run(text);
  res.json({ todos: todoList() });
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
  res.json({ todos: todoList() });
});

app.delete('/api/todos/:id', (req, res) => {
  const id = parseTodoId(req.params.id);
  const row = id ? db.prepare('SELECT id FROM todos WHERE id = ?').get(id) : null;
  if (!row) return res.status(404).json({ error: 'Task not found.' });
  db.prepare('DELETE FROM todos WHERE id = ?').run(id);
  res.json({ todos: todoList() });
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

  const photoScan = scanPhotos(photoFolder(), clock.timeZone);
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
      date > current ? new Set() : doneSetFor(date, ticks, slots, photoScan.dates);
    done[date] = [...doneSet];
    pct[date] = date > current ? null : Math.round((doneSet.size / TOTAL_HABITS) * 100);
    if (slots.size > 0) plans[date] = planSlots(slots);
  }

  res.json({
    month,
    today: current,
    days: dayList,
    groups: GROUPS,
    habits: HABITS.map(({ key, label, group, special }) => ({
      key,
      label,
      group,
      special: special || null,
    })),
    total: TOTAL_HABITS,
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
  const def = HABIT_MAP[key];
  if (!def) return res.status(400).json({ error: 'Unknown habit.' });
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

app.put('/api/plans', (req, res) => {
  const date = String(req.body?.date || '');
  if (!isValidDate(date)) return badDate(res);
  const clock = requestClock(req);
  if (date > clock.today) return res.status(400).json({ error: 'You cannot plan a future day.' });
  const raw = Array.isArray(req.body?.items) ? req.body.items : [];
  const items = [0, 1, 2].map((index) => String(raw[index] ?? '').trim().slice(0, 300));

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
  res.json(daySummary(date, { today: clock.today, timeZone: clock.timeZone }));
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
  const photoScan = scanPhotos(photoFolder(), clock.timeZone);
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
  const habitDone = new Map(HABITS.map((habit) => [habit.key, 0]));
  let totalPct = 0;
  let perfectDays = 0;
  let trackedDays = 0;
  for (let i = 0; i < windowDays; i++) {
    const date = shiftDate(start, i);
    const doneSet = doneSetFor(
      date,
      tickMap.get(date) || new Set(),
      planMap.get(date) || new Map(),
      photoScan.dates
    );
    const pct = Math.round((doneSet.size / TOTAL_HABITS) * 100);
    totalPct += pct;
    if (doneSet.size > 0) trackedDays += 1;
    if (doneSet.size === TOTAL_HABITS) perfectDays += 1;
    for (const key of doneSet) {
      if (habitDone.has(key)) habitDone.set(key, habitDone.get(key) + 1);
    }
    days.push({
      date,
      done: doneSet.size,
      total: TOTAL_HABITS,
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
      photoScan.dates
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
    habits: HABITS.map((habit) => {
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

// ---------- Notion workouts ----------

const NOTION_CACHE_KEYS = ['notion_page_id', 'notion_table_id'];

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

// ---------- recipes ----------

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
    image_url: row.image_file ? `/api/recipe-images/${row.image_file}` : '',
    servings: row.servings || '',
    created_at: row.created_at,
    ingredients: Array.isArray(ingredients) ? ingredients : [],
    steps: Array.isArray(steps) ? steps : [],
    nutrition: nutrition && typeof nutrition === 'object' && !Array.isArray(nutrition) ? nutrition : {},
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
      'Return to Life OS. Your Dashboard now shows the next 7 days of events.',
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
  res.json(google.googleStatus());
});

app.get('/api/google/events', async (req, res) => {
  try {
    res.json(
      await google.eventsPreview({
        days: 7,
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

// ---------- settings ----------

function settingsPayload() {
  const { token, pageTitle } = notionConfig();
  const folder = photoFolder();
  let folderExists = false;
  try {
    folderExists = fs.statSync(folder).isDirectory();
  } catch {}
  return {
    notion_configured: !!token,
    notion_page_title: pageTitle,
    photo_folder: folder,
    photo_folder_exists: folderExists,
    time_zone_data: String(process.versions.tz || ''),
    time_zone_data_ok: tzDataIsCurrent(),
  };
}

app.get('/api/settings', (req, res) => {
  res.json(settingsPayload());
});

app.put('/api/settings', (req, res) => {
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
  if (changed) {
    // A different token or page needs a fresh lookup and must not show old cached rows.
    for (const key of NOTION_CACHE_KEYS) deleteSetting(key);
    db.prepare('DELETE FROM notion_snapshots WHERE id = 1').run();
  }
  res.json(settingsPayload());
});

app.get('/api/export', (req, res) => {
  const filename = `life-os-backup-${requestClock(req).today}.json`;
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.json(buildExportData());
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
