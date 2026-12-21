// Backup files and safe restore. A backup leaves out Notion and Google secrets.
import fs from 'node:fs';
import path from 'node:path';
import { db, dataDir, getSetting, setSetting, deleteSetting } from './db.js';
import { GROUPS, HABITS, HABIT_MAP, isValidDate } from './habits.js';
import { validTimeZone, zoneDateStr } from './clock.js';
import { SYNC_SECRET_KEYS, SYNC_TRANSIENT_KEYS } from './syncKeys.js';
import {
  CUSTOM_KEY_RE,
  HABIT_LABEL_MAX,
  MAX_HABITS,
  habitConfigForBackup,
  replaceHabits,
  resetHabitsToDefault,
} from './habitConfig.js';

export const BACKUP_VERSION = 6;
const SECRET_PREFIXES = ['notion_', 'google_'];
const SECRET_KEYS = new Set(['auth_secret', 'device_code_secret', ...SYNC_SECRET_KEYS]);
const TRANSIENT_SETTINGS = new Set([
  'photo_reminder_last_sent',
  'auto_backup_last_date',
  'auto_backup_last_error',
  ...SYNC_TRANSIENT_KEYS,
]);
const GROUP_KEYS = new Set(GROUPS.map((group) => group.key));
const AUTO_BACKUP_FILE_RE = /^life-os-backup-\d{4}-\d{2}-\d{2}\.json$/;
const AUTO_BACKUP_KEEP = 30;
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
    !SECRET_KEYS.has(key) &&
    !TRANSIENT_SETTINGS.has(key)
  );
}

// The Notion token, Google credentials, Google tokens, the sign-in secret, the
// Mac phone-code secret and the website sync setup never go into a backup file.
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
    habits: habitConfigForBackup(),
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
    weekly_reviews: db
      .prepare('SELECT week_start, note FROM weekly_reviews ORDER BY week_start')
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

// ---------- automatic backup to a folder the user picks ----------

export function autoBackupFolder() {
  return String(getSetting('auto_backup_folder') || '').trim();
}

export function autoBackupStatus() {
  const enabled = getSetting('auto_backup_enabled') === '1';
  const folder = autoBackupFolder();
  let exists = false;
  if (folder) {
    try {
      exists = fs.statSync(folder).isDirectory();
    } catch {}
  }
  return {
    enabled,
    folder,
    folder_exists: exists,
    last_date: getSetting('auto_backup_last_date') || '',
    last_error: getSetting('auto_backup_last_error') || '',
  };
}

function pruneAutoBackups(folder) {
  const files = fs
    .readdirSync(folder)
    .filter((name) => AUTO_BACKUP_FILE_RE.test(name))
    .sort();
  while (files.length > AUTO_BACKUP_KEEP) {
    const name = files.shift();
    try {
      fs.unlinkSync(path.join(folder, name));
    } catch {}
  }
}

// Write today's backup file into the chosen folder. There is one file per day;
// running again on the same day replaces that file with the newest data.
export function runAutoBackup({ today = '' } = {}) {
  const day = isValidDate(today) ? today : zoneDateStr(new Date(), validTimeZone(''));
  const folder = autoBackupFolder();
  if (!folder) {
    return { ok: false, error: 'Choose a backup folder first.' };
  }
  if (!path.isAbsolute(folder) || folder.length > 1000 || folder.includes('\0')) {
    const error = 'Choose a full backup folder path on this Mac.';
    setSetting('auto_backup_last_error', error);
    return { ok: false, error };
  }
  let isFolder = false;
  try {
    isFolder = fs.statSync(folder).isDirectory();
  } catch {}
  if (!isFolder) {
    const error = 'That backup folder does not exist. Pick a folder that is there.';
    setSetting('auto_backup_last_error', error);
    return { ok: false, error };
  }
  const file = path.join(folder, `life-os-backup-${day}.json`);
  const temp = path.join(folder, `.life-os-backup-${day}.tmp-${process.pid}`);
  try {
    fs.writeFileSync(temp, JSON.stringify(buildExportData(), null, 2));
    fs.renameSync(temp, file);
    pruneAutoBackups(folder);
    setSetting('auto_backup_last_date', day);
    deleteSetting('auto_backup_last_error');
    return { ok: true, file, date: day };
  } catch (err) {
    try {
      fs.unlinkSync(temp);
    } catch {}
    const error =
      err?.code === 'EACCES' || err?.code === 'EPERM' || err?.code === 'EROFS'
        ? 'Life OS cannot write to that folder. Pick another folder.'
        : 'Life OS could not save the backup there. Check the folder and try again.';
    setSetting('auto_backup_last_error', error);
    return { ok: false, error };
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

  // Newer files carry the habit list. Old files used the built-in list.
  let habits = null;
  if (data.habits !== undefined) {
    if (!Array.isArray(data.habits) || data.habits.length === 0 || data.habits.length > MAX_HABITS) {
      fail('This backup has a bad habit list.');
    }
    const seenKeys = new Set();
    habits = [];
    for (const item of data.habits) {
      const key = String(item?.key ?? '').trim();
      const def = HABIT_MAP[key];
      if (!def && !CUSTOM_KEY_RE.test(key)) fail('This backup has a bad habit list.');
      if (seenKeys.has(key)) fail('This backup has a bad habit list.');
      seenKeys.add(key);
      const label = String(item?.label ?? '').trim();
      const group = String(item?.group ?? '');
      if (!label || label.length > HABIT_LABEL_MAX || !GROUP_KEYS.has(group)) {
        fail('This backup has a bad habit list.');
      }
      habits.push({ key, label, group, hidden: item?.hidden ? 1 : 0 });
    }
    // The fixed habits keep the grid's Plan, Task and Photo cells working.
    if (!HABITS.every((habit) => seenKeys.has(habit.key))) {
      fail('This backup has a bad habit list.');
    }
  } else if (version >= 6) {
    fail('This backup has a bad habit list.');
  }
  const habitKeys = habits
    ? new Set(habits.map((habit) => habit.key))
    : new Set(Object.keys(HABIT_MAP));

  const habit_ticks = [];
  const tickSeen = new Set();
  for (const row of requireArray(data, 'habit_ticks')) {
    const habit = String(row?.habit ?? '').trim();
    const date = String(row?.date ?? '').trim();
    if (!habitKeys.has(habit) || !isValidDate(date)) fail('This backup has a bad habit tick.');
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

  const weekly_reviews = [];
  const weekSeen = new Set();
  const rawWeeks =
    data.weekly_reviews === undefined && version < 6
      ? []
      : requireArray(data, 'weekly_reviews');
  for (const row of rawWeeks) {
    const week_start = String(row?.week_start ?? '').trim();
    const note = String(row?.note ?? '');
    if (!isValidDate(week_start) || weekSeen.has(week_start) || note.length > 5000) {
      fail('This backup has a bad weekly review.');
    }
    weekSeen.add(week_start);
    weekly_reviews.push({ week_start, note });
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
    } else if (row.key === 'auto_backup_folder') {
      const value = row.value.trim();
      if (value && (!path.isAbsolute(value) || value.length > 1000 || value.includes('\0'))) {
        fail('This backup has a bad backup folder.');
      }
      settings.push({ key: row.key, value });
    } else if (row.key === 'auto_backup_enabled') {
      if (!['0', '1'].includes(row.value)) fail('This backup has a bad backup setting.');
      settings.push({ key: row.key, value: row.value });
    }
  }

  return {
    version,
    exported_at: typeof data.exported_at === 'string' ? data.exported_at.slice(0, 40) : '',
    habits,
    habit_ticks,
    day_plans,
    days,
    todos,
    recipes,
    weekly_reviews,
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

function writeSafetyOrFail() {
  try {
    return writeSafetyCopy();
  } catch (err) {
    console.error('Safety backup failed:', err.message);
    throw new BackupError(
      'Life OS could not save a safety copy. Nothing changed. Check your disk space and try again.',
      500
    );
  }
}

// Replace local trackers, plans, to-dos and recipes with the backup. With
// keepSettings, this Mac keeps its own settings (photo folder, backup folder and
// so on), which is what the website copy needs.
function applyBackup(backup, { keepSettings = false } = {}) {
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec(
      'DELETE FROM track_ticks; DELETE FROM day_plans; DELETE FROM days; DELETE FROM todos; DELETE FROM recipe_book; DELETE FROM weekly_reviews;'
    );
    if (backup.habits) replaceHabits(backup.habits);
    else resetHabitsToDefault();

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

    const insertWeek = db.prepare(
      'INSERT INTO weekly_reviews (week_start, note) VALUES (?, ?)'
    );
    for (const row of backup.weekly_reviews) insertWeek.run(row.week_start, row.note);

    if (!keepSettings) {
      const safeKeys = db
        .prepare('SELECT key FROM settings')
        .all()
        .map((row) => row.key)
        .filter(isSafeSetting);
      const deleteRow = db.prepare('DELETE FROM settings WHERE key = ?');
      for (const key of safeKeys) deleteRow.run(key);
      const writeRow = db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      );
      // The automatic backup folder may be a Mac path. If that folder is not on this
      // machine (for example, after a restore on the website), keep automatic backup
      // off instead of showing an error about a folder that is not there.
      const backupFolder = backup.settings.find((row) => row.key === 'auto_backup_folder');
      let folderHere = false;
      if (backupFolder && backupFolder.value) {
        try {
          folderHere = fs.statSync(backupFolder.value).isDirectory();
        } catch {}
      }
      for (const row of backup.settings) {
        if (!folderHere && (row.key === 'auto_backup_folder' || row.key === 'auto_backup_enabled')) {
          continue;
        }
        writeRow.run(row.key, row.value);
      }

      // The old run state belongs to the data that was just replaced. The next
      // timer check starts fresh with the restored folder choice.
      deleteSetting('auto_backup_last_date');
      deleteSetting('auto_backup_last_error');
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

// Replace local trackers, plans, to-dos and recipes with the backup. Keeps
// Notion and Google secrets. Writes a safety copy first.
export function restoreBackup(data) {
  const backup = validateBackup(data);
  const safetyFile = writeSafetyOrFail();
  applyBackup(backup);
  return {
    version: backup.version,
    exported_at: backup.exported_at,
    counts: countsFor(backup),
    current: currentCounts(),
    safety_file: path.basename(safetyFile),
  };
}

// Put the website data on this Mac. Replaces the tracker data and keeps this
// Mac's own settings (photo folder, backup folder, Notion, Google, sync setup).
// Writes a safety copy first.
export function restoreWebsiteData(data) {
  const backup = validateBackup(data);
  const safetyFile = writeSafetyOrFail();
  applyBackup(backup, { keepSettings: true });
  return {
    version: backup.version,
    exported_at: backup.exported_at,
    counts: countsFor(backup),
    safety_file: path.basename(safetyFile),
    images: backup.recipes.map((row) => row.image_file).filter(Boolean),
  };
}
