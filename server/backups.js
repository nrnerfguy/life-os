// Backup files and safe restore. A backup leaves out Notion and Google secrets.
import fs from 'node:fs';
import path from 'node:path';
import { db, dataDir } from './db.js';
import { HABIT_MAP, isValidDate } from './habits.js';
import { validTimeZone, zoneDateStr } from './clock.js';

export const BACKUP_VERSION = 5;
const SECRET_PREFIXES = ['notion_', 'google_'];
const TRANSIENT_SETTINGS = new Set(['photo_reminder_last_sent']);
const REMINDER_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export class BackupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'BackupError';
    this.status = status;
  }
}

function fail(message) {
  throw new BackupError(message, 400);
}

function isSafeSetting(key) {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    !SECRET_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
    !TRANSIENT_SETTINGS.has(key)
  );
}

// The Notion token, Google credentials and Google tokens never go into a backup file.
export function exportableSettings() {
  return db
    .prepare('SELECT key, value FROM settings ORDER BY key')
    .all()
    .filter((row) => isSafeSetting(row.key));
}

export function buildExportData() {
  return {
    exported_at: new Date().toISOString(),
    version: BACKUP_VERSION,
    habit_ticks: db.prepare('SELECT habit, date FROM track_ticks ORDER BY date, habit').all(),
    day_plans: db.prepare('SELECT date, slot, title, done FROM day_plans ORDER BY date, slot').all(),
    days: db.prepare('SELECT date, rating, note FROM days ORDER BY date').all(),
    todos: db
      .prepare('SELECT id, text, done, due_date, created_at, done_at FROM todos ORDER BY id')
      .all(),
    recipes: db
      .prepare(
        `SELECT id, name, source_url, site_name, image_file, servings, ingredients_json, steps_json,
                nutrition_json, favorite, created_at
         FROM recipe_book ORDER BY id`
      )
      .all(),
    settings: exportableSettings(),
  };
}

function backupsDir() {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeDailyBackup() {
  try {
    const dir = backupsDir();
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
    return file;
  } catch (err) {
    console.error('Daily backup failed:', err.message);
    return '';
  }
}

function writeSafetyCopy() {
  const dir = backupsDir();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `life-os-before-restore-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(buildExportData(), null, 2));
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^life-os-before-restore-.*\.json$/.test(name))
    .sort();
  while (files.length > 5) {
    fs.unlinkSync(path.join(dir, files.shift()));
  }
  return file;
}

function requireArray(data, key) {
  if (!Array.isArray(data[key])) {
    fail('This file is not a Life OS backup. It is missing one of the data lists.');
  }
  return data[key];
}

function parseJson(raw, label, kind) {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      fail(`This backup has a bad ${label}.`);
    }
  }
  if (kind === 'array' && !Array.isArray(value)) fail(`This backup has a bad ${label}.`);
  if (kind === 'object' && (!value || typeof value !== 'object' || Array.isArray(value))) {
    fail(`This backup has a bad ${label}.`);
  }
  return value;
}

// Check a backup file before anything changes. Throws BackupError on bad data.
export function validateBackup(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    fail('This file is not a Life OS backup.');
  }
  const version = data.version;
  if (!Number.isInteger(version) || version < 1) {
    fail('This file is not a Life OS backup.');
  }
  if (version > BACKUP_VERSION) {
    fail('This backup is from a newer version of Life OS. Update Life OS first.');
  }

  const habit_ticks = [];
  const tickSeen = new Set();
  for (const row of requireArray(data, 'habit_ticks')) {
    const habit = String(row?.habit ?? '').trim();
    const date = String(row?.date ?? '').trim();
    if (!HABIT_MAP[habit] || !isValidDate(date)) fail('This backup has a bad habit tick.');
    const key = `${habit}|${date}`;
    if (!tickSeen.has(key)) {
      tickSeen.add(key);
      habit_ticks.push({ habit, date });
    }
  }

  const day_plans = [];
  const planSeen = new Set();
  for (const row of requireArray(data, 'day_plans')) {
    const date = String(row?.date ?? '').trim();
    const slot = Number(row?.slot);
    const title = String(row?.title ?? '').trim();
    if (!isValidDate(date) || !Number.isInteger(slot) || slot < 1 || slot > 3) {
      fail('This backup has a bad plan entry.');
    }
    if (!title || title.length > 300) fail('This backup has a bad plan entry.');
    const key = `${date}|${slot}`;
    if (!planSeen.has(key)) {
      planSeen.add(key);
      day_plans.push({ date, slot, title, done: row?.done ? 1 : 0 });
    }
  }

  const days = [];
  const daySeen = new Set();
  for (const row of requireArray(data, 'days')) {
    const date = String(row?.date ?? '').trim();
    if (!isValidDate(date) || daySeen.has(date)) {
      fail('This backup has a bad day rating or note.');
    }
    let rating = row?.rating ?? null;
    if (rating === '' || rating === undefined) rating = null;
    if (rating !== null) {
      const value = Number(rating);
      if (typeof rating === 'boolean' || !Number.isInteger(value) || value < 1 || value > 10) {
        fail('This backup has a bad day rating.');
      }
      rating = value;
    }
    const note = String(row?.note ?? '');
    if (note.length > 5000) fail('This backup has a day note that is too long.');
    daySeen.add(date);
    days.push({ date, rating, note });
  }

  const todos = [];
  const todoSeen = new Set();
  for (const row of requireArray(data, 'todos')) {
    const text = String(row?.text ?? '').trim();
    if (!text || text.length > 300) fail('This backup has a bad to-do.');
    const due_date = String(row?.due_date ?? '').trim();
    if (due_date && !isValidDate(due_date)) fail('This backup has a bad to-do due date.');
    const rawId = Number(row?.id);
    const id = Number.isInteger(rawId) && rawId > 0 ? rawId : null;
    if (id !== null) {
      if (todoSeen.has(id)) fail('This backup has a duplicate to-do.');
      todoSeen.add(id);
    }
    todos.push({
      id,
      text,
      done: row?.done ? 1 : 0,
      due_date,
      created_at: typeof row?.created_at === 'string' ? row.created_at.slice(0, 40) : '',
      done_at: row?.done_at ? String(row.done_at).slice(0, 40) : null,
    });
  }

  const recipes = [];
  const recipeUrls = new Set();
  const recipeIds = new Set();
  for (const row of requireArray(data, 'recipes')) {
    const name = String(row?.name ?? '').trim();
    const source_url = String(row?.source_url ?? '').trim();
    if (!name || name.length > 500) fail('This backup has a bad recipe name.');
    try {
      const url = new URL(source_url);
      if (!['http:', 'https:'].includes(url.protocol) || source_url.length > 2048) {
        fail('This backup has a bad recipe link.');
      }
    } catch (err) {
      if (err instanceof BackupError) throw err;
      fail('This backup has a bad recipe link.');
    }
    if (recipeUrls.has(source_url)) fail('This backup has two recipes with the same link.');
    recipeUrls.add(source_url);
    const rawId = Number(row?.id);
    let id = Number.isInteger(rawId) && rawId > 0 ? rawId : null;
    if (id !== null) {
      if (recipeIds.has(id)) id = null;
      else recipeIds.add(id);
    }
    const ingredients = parseJson(row?.ingredients_json, 'ingredient list', 'array');
    const steps = parseJson(row?.steps_json, 'step list', 'array');
    const nutrition = parseJson(row?.nutrition_json, 'nutrition list', 'object');
    const imageFile = String(row?.image_file ?? '').trim();
    if (imageFile && !/^[a-f0-9]{16}\.(jpg|jpeg|png|webp|gif|avif)$/.test(imageFile)) {
      fail('This backup has a bad recipe photo.');
    }
    recipes.push({
      id,
      name,
      source_url,
      site_name: String(row?.site_name ?? '').trim().slice(0, 200),
      image_file: imageFile,
      servings: String(row?.servings ?? '').trim().slice(0, 100),
      ingredients_json: JSON.stringify(ingredients),
      steps_json: JSON.stringify(steps),
      nutrition_json: JSON.stringify(nutrition),
      favorite: row?.favorite ? 1 : 0,
      created_at: typeof row?.created_at === 'string' ? row.created_at.slice(0, 40) : '',
    });
  }

  const settings = [];
  const rawSettings = data.settings === undefined ? [] : requireArray(data, 'settings');
  for (const row of rawSettings) {
    if (!row || typeof row.key !== 'string' || typeof row.value !== 'string') {
      fail('This backup has a bad setting.');
    }
    if (!isSafeSetting(row.key)) continue;
    if (row.key === 'photo_folder') {
      const value = row.value.trim();
      if (value && (!path.isAbsolute(value) || value.length > 1000 || value.includes('\0'))) {
        fail('This backup has a bad photo folder.');
      }
      settings.push({ key: row.key, value });
    } else if (row.key === 'photo_reminder_time') {
      if (!REMINDER_TIME_RE.test(row.value)) fail('This backup has a bad photo reminder time.');
      settings.push({ key: row.key, value: row.value });
    } else if (row.key === 'photo_reminder_enabled') {
      if (!['0', '1'].includes(row.value)) fail('This backup has a bad photo reminder setting.');
      settings.push({ key: row.key, value: row.value });
    }
  }

  return {
    version,
    exported_at: typeof data.exported_at === 'string' ? data.exported_at.slice(0, 40) : '',
    habit_ticks,
    day_plans,
    days,
    todos,
    recipes,
    settings,
  };
}

function countsFor(backup) {
  return {
    habitTicks: backup.habit_ticks.length,
    planItems: backup.day_plans.length,
    days: backup.days.length,
    todos: backup.todos.length,
    recipes: backup.recipes.length,
  };
}

export function currentCounts() {
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return {
    habitTicks: count('track_ticks'),
    planItems: count('day_plans'),
    days: count('days'),
    todos: count('todos'),
    recipes: count('recipe_book'),
  };
}

export function previewBackup(data) {
  const backup = validateBackup(data);
  return {
    version: backup.version,
    exported_at: backup.exported_at,
    counts: countsFor(backup),
    current: currentCounts(),
  };
}

// Replace local trackers, plans, to-dos and recipes with the backup. Keeps
// Notion and Google secrets. Writes a safety copy first.
export function restoreBackup(data) {
  const backup = validateBackup(data);
  let safetyFile;
  try {
    safetyFile = writeSafetyCopy();
  } catch (err) {
    console.error('Safety backup failed:', err.message);
    throw new BackupError(
      'Life OS could not save a safety copy. Nothing changed. Check your disk space and try again.',
      500
    );
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('DELETE FROM track_ticks; DELETE FROM day_plans; DELETE FROM days; DELETE FROM todos; DELETE FROM recipe_book;');

    const insertTick = db.prepare('INSERT OR IGNORE INTO track_ticks (habit, date) VALUES (?, ?)');
    for (const row of backup.habit_ticks) insertTick.run(row.habit, row.date);

    const insertPlan = db.prepare(
      'INSERT INTO day_plans (date, slot, title, done) VALUES (?, ?, ?, ?)'
    );
    for (const row of backup.day_plans) insertPlan.run(row.date, row.slot, row.title, row.done);

    const insertDay = db.prepare('INSERT INTO days (date, rating, note) VALUES (?, ?, ?)');
    for (const row of backup.days) insertDay.run(row.date, row.rating, row.note);

    const insertTodo = db.prepare(
      `INSERT INTO todos (id, text, done, due_date, created_at, done_at)
       VALUES (?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)`
    );
    for (const row of backup.todos) {
      insertTodo.run(row.id, row.text, row.done, row.due_date, row.created_at || null, row.done_at);
    }

    const insertRecipe = db.prepare(
      `INSERT INTO recipe_book
         (id, name, source_url, site_name, image_file, servings, ingredients_json, steps_json,
          nutrition_json, favorite, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`
    );
    for (const row of backup.recipes) {
      insertRecipe.run(
        row.id,
        row.name,
        row.source_url,
        row.site_name,
        row.image_file,
        row.servings,
        row.ingredients_json,
        row.steps_json,
        row.nutrition_json,
        row.favorite,
        row.created_at || null
      );
    }

    const safeKeys = db
      .prepare('SELECT key FROM settings')
      .all()
      .map((row) => row.key)
      .filter(isSafeSetting);
    const deleteSetting = db.prepare('DELETE FROM settings WHERE key = ?');
    for (const key of safeKeys) deleteSetting.run(key);
    const setSetting = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    for (const row of backup.settings) setSetting.run(row.key, row.value);

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }

  return {
    version: backup.version,
    exported_at: backup.exported_at,
    counts: countsFor(backup),
    current: currentCounts(),
    safety_file: path.basename(safetyFile),
  };
}
