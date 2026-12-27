// Backup files and safe restore. A backup leaves out Notion, Google and Helper secrets.
import fs from 'node:fs';
import path from 'node:path';
import { db, dataDir, ensureTodoUids, getSetting, setSetting, deleteSetting } from './db.js';
import { GROUPS, HABITS, HABIT_MAP, isValidDate } from './habits.js';
import { validTimeZone, zoneDateStr } from './clock.js';
import { SYNC_SECRET_KEYS, SYNC_TRANSIENT_KEYS } from './syncKeys.js';
import { TODO_UID_RE, pickTodoUid } from './todoUid.js';
import {
  CUSTOM_KEY_RE,
  HABIT_LABEL_MAX,
  MAX_HABITS,
  allHabits,
  habitConfigForBackup,
  replaceHabits,
  resetHabitsToDefault,
} from './habitConfig.js';

export const BACKUP_VERSION = 6;
const SECRET_PREFIXES = ['notion_', 'google_', 'helper_'];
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

// The Notion token, Google credentials, Google tokens, the Helper GitHub token,
// the sign-in secret, the Mac phone-code secret and the website sync setup never
// go into a backup file.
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
      .prepare('SELECT id, uid, text, done, due_date, created_at, done_at FROM todos ORDER BY id')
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
  const todoUidSeen = new Set();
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
    const rawUid = typeof row?.uid === 'string' ? row.uid.trim() : '';
    const uid = TODO_UID_RE.test(rawUid) ? rawUid : '';
    if (uid) {
      if (todoUidSeen.has(uid)) fail('This backup has a duplicate to-do.');
      todoUidSeen.add(uid);
    }
    todos.push({
      id,
      uid,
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

// Replace local trackers, plans, to-dos and recipes with the backup. Secret
// settings (Notion, Google, sign-in, sync) and other settings stay as they are.
function applyBackup(backup) {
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
      `INSERT INTO todos (id, uid, text, done, due_date, created_at, done_at)
       VALUES (?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)`
    );
    const usedUids = new Set();
    for (const row of backup.todos) {
      insertTodo.run(
        row.id,
        pickTodoUid(row, usedUids),
        row.text,
        row.done,
        row.due_date,
        row.created_at || null,
        row.done_at
      );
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

    // Put back the safe settings from the backup. Secrets (Notion, Google,
    // sign-in, sync) never come from a backup file, so they stay as they are.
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

// ---------- merging two data files (Mac app and website) ----------

export function emptyAdded() {
  return { habits: 0, habitTicks: 0, planItems: 0, days: 0, todos: 0, recipes: 0, weeklyReviews: 0 };
}

function jsonIsEmpty(raw, fallback) {
  try {
    const value = JSON.parse(raw || fallback);
    if (Array.isArray(value)) return value.length === 0;
    return !value || typeof value !== 'object' || Object.keys(value).length === 0;
  } catch {
    return true;
  }
}

// Add the incoming tracker data to this data file. Nothing local is replaced or
// erased: new habits, ticks, plans, days, to-dos, recipes and weekly reviews
// join the local ones, and empty details fill in. Local settings never change.
function mergeIntoDb(backup, { localImageExists = null, missingImages = new Set() } = {}) {
  ensureTodoUids();
  const added = emptyAdded();
  let changed = 0;
  try {
    db.exec('BEGIN IMMEDIATE');

    // Habit list: add habits this data file does not have. Local names and
    // order stay as they are.
    if (backup.habits) {
      const current = allHabits();
      const have = new Set(current.map((habit) => habit.key));
      let nextPos = db
        .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM daily_habits')
        .get().next;
      const insertHabit = db.prepare(
        `INSERT INTO daily_habits (key, label, group_key, position, hidden, special, slot)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const row of backup.habits) {
        if (have.has(row.key) || have.size >= MAX_HABITS) continue;
        const def = HABIT_MAP[row.key];
        if (def?.special) {
          insertHabit.run(row.key, def.label, def.group, nextPos, 0, def.special, def.slot ?? null);
        } else {
          insertHabit.run(row.key, row.label, row.group, nextPos, row.hidden ? 1 : 0, '', null);
        }
        have.add(row.key);
        nextPos += 1;
        added.habits += 1;
        changed += 1;
      }
    }
    const habitKeys = new Set(allHabits().map((habit) => habit.key));

    // Habit ticks: keep the ticks from both sides.
    const insertTick = db.prepare('INSERT OR IGNORE INTO track_ticks (habit, date) VALUES (?, ?)');
    for (const row of backup.habit_ticks) {
      if (!habitKeys.has(row.habit)) continue;
      const info = insertTick.run(row.habit, row.date);
      if (Number(info.changes) > 0) {
        added.habitTicks += 1;
        changed += 1;
      }
    }

    // Day plans: keep local plans. A new task fills its slot when that slot is
    // free, or another free slot on the same day. A task on both sides copies a
    // tick from either side.
    const plansByDate = new Map();
    for (const row of db.prepare('SELECT date, slot, title, done FROM day_plans').all()) {
      if (!plansByDate.has(row.date)) plansByDate.set(row.date, new Map());
      plansByDate.get(row.date).set(row.slot, { title: row.title, done: row.done });
    }
    const insertPlan = db.prepare(
      'INSERT INTO day_plans (date, slot, title, done) VALUES (?, ?, ?, ?)'
    );
    const markPlanDone = db.prepare('UPDATE day_plans SET done = 1 WHERE date = ? AND slot = ?');
    for (const row of backup.day_plans) {
      if (!plansByDate.has(row.date)) plansByDate.set(row.date, new Map());
      const slots = plansByDate.get(row.date);
      const wanted = row.title.trim();
      const same = [...slots.entries()].find(([, item]) => item.title.trim() === wanted);
      if (same) {
        if (row.done && !same[1].done) {
          markPlanDone.run(row.date, same[0]);
          same[1].done = 1;
          changed += 1;
        }
        continue;
      }
      let slot = 0;
      if (!slots.has(row.slot)) slot = row.slot;
      else {
        for (let s = 1; s <= 3; s++) {
          if (!slots.has(s)) {
            slot = s;
            break;
          }
        }
      }
      if (!slot) continue;
      insertPlan.run(row.date, slot, wanted, row.done ? 1 : 0);
      slots.set(slot, { title: wanted, done: row.done });
      added.planItems += 1;
      changed += 1;
    }

    // Days: keep local words. Fill a missing rating or note from the other side.
    const daysByDate = new Map(
      db
        .prepare('SELECT date, rating, note FROM days')
        .all()
        .map((row) => [row.date, row])
    );
    const insertDay = db.prepare('INSERT INTO days (date, rating, note) VALUES (?, ?, ?)');
    const updateDay = db.prepare('UPDATE days SET rating = ?, note = ? WHERE date = ?');
    for (const row of backup.days) {
      const local = daysByDate.get(row.date);
      if (!local) {
        insertDay.run(row.date, row.rating, row.note);
        daysByDate.set(row.date, { date: row.date, rating: row.rating, note: row.note });
        added.days += 1;
        changed += 1;
      } else {
        const rating = local.rating ?? row.rating;
        const note = local.note || row.note;
        if (rating !== local.rating || note !== local.note) {
          updateDay.run(rating, note, row.date);
          daysByDate.set(row.date, { date: row.date, rating, note });
          added.days += 1;
          changed += 1;
        }
      }
    }

    // To-dos: match by stable id. Add new ones; mark a task done when either
    // side did. Local words and due dates stay.
    const todosByUid = new Map();
    const usedUids = new Set();
    for (const row of db
      .prepare('SELECT id, uid, text, done, due_date, done_at FROM todos ORDER BY id')
      .all()) {
      if (!TODO_UID_RE.test(String(row.uid || ''))) continue;
      todosByUid.set(row.uid, { ...row });
      usedUids.add(row.uid);
    }
    const insertTodo = db.prepare(
      `INSERT INTO todos (uid, text, done, due_date, created_at, done_at)
       VALUES (?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)`
    );
    const markTodoDone = db.prepare('UPDATE todos SET done = 1, done_at = ? WHERE id = ?');
    for (const row of backup.todos) {
      const uid = pickTodoUid(row, usedUids);
      const local = todosByUid.get(uid);
      if (!local) {
        insertTodo.run(uid, row.text, row.done, row.due_date, row.created_at || null, row.done_at);
        todosByUid.set(uid, { uid, done: row.done, done_at: row.done_at });
        added.todos += 1;
        changed += 1;
      } else if (!local.done && row.done) {
        const doneAt = row.done_at || new Date().toISOString();
        markTodoDone.run(doneAt, local.id);
        local.done = 1;
        local.done_at = doneAt;
        changed += 1;
      }
    }

    // Recipes: match by link. Add new ones; fill empty details and a missing
    // photo. Local words and a local photo stay. A photo name that is on
    // neither side is not kept, so it cannot make the same change on every sync.
    const recipesByUrl = new Map(
      db
        .prepare('SELECT * FROM recipe_book')
        .all()
        .map((row) => [row.source_url, row])
    );
    const insertRecipe = db.prepare(
      `INSERT INTO recipe_book
         (name, source_url, site_name, image_file, servings, ingredients_json, steps_json,
          nutrition_json, favorite, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`
    );
    const updateRecipe = db.prepare(
      `UPDATE recipe_book SET site_name = ?, image_file = ?, servings = ?, ingredients_json = ?,
         steps_json = ?, nutrition_json = ?, favorite = ? WHERE id = ?`
    );
    const canTakeImage = (file) =>
      Boolean(file) &&
      (!missingImages.has(file) || (localImageExists ? localImageExists(file) : false));
    for (const row of backup.recipes) {
      const incomingImage = row.image_file || '';
      const local = recipesByUrl.get(row.source_url);
      if (!local) {
        const imageFile = canTakeImage(incomingImage) ? incomingImage : '';
        insertRecipe.run(
          row.name,
          row.source_url,
          row.site_name,
          imageFile,
          row.servings,
          row.ingredients_json,
          row.steps_json,
          row.nutrition_json,
          row.favorite,
          row.created_at || null
        );
        recipesByUrl.set(row.source_url, { ...row, image_file: imageFile });
        added.recipes += 1;
        changed += 1;
      } else {
        let imageFile = local.image_file || '';
        if (imageFile && localImageExists && !localImageExists(imageFile)) {
          // The local photo file is gone. Use the other side's photo when it has one.
          if (incomingImage && incomingImage !== imageFile && canTakeImage(incomingImage)) {
            imageFile = incomingImage;
          }
        } else if (!imageFile && incomingImage && canTakeImage(incomingImage)) {
          imageFile = incomingImage;
        }
        const next = {
          site_name: local.site_name || row.site_name,
          image_file: imageFile,
          servings: local.servings || row.servings,
          ingredients_json:
            jsonIsEmpty(local.ingredients_json, '[]') && !jsonIsEmpty(row.ingredients_json, '[]')
              ? row.ingredients_json
              : local.ingredients_json,
          steps_json:
            jsonIsEmpty(local.steps_json, '[]') && !jsonIsEmpty(row.steps_json, '[]')
              ? row.steps_json
              : local.steps_json,
          nutrition_json:
            jsonIsEmpty(local.nutrition_json, '{}') && !jsonIsEmpty(row.nutrition_json, '{}')
              ? row.nutrition_json
              : local.nutrition_json,
          favorite: local.favorite || row.favorite ? 1 : 0,
        };
        if (
          next.site_name !== local.site_name ||
          next.image_file !== local.image_file ||
          next.servings !== local.servings ||
          next.ingredients_json !== local.ingredients_json ||
          next.steps_json !== local.steps_json ||
          next.nutrition_json !== local.nutrition_json ||
          next.favorite !== local.favorite
        ) {
          updateRecipe.run(
            next.site_name,
            next.image_file,
            next.servings,
            next.ingredients_json,
            next.steps_json,
            next.nutrition_json,
            next.favorite,
            local.id
          );
          Object.assign(local, next);
          changed += 1;
        }
      }
    }

    // Weekly reviews: keep local notes. Add a week this data file does not have.
    const weeks = new Map(
      db
        .prepare('SELECT week_start, note FROM weekly_reviews')
        .all()
        .map((row) => [row.week_start, row.note])
    );
    const insertWeek = db.prepare('INSERT INTO weekly_reviews (week_start, note) VALUES (?, ?)');
    const updateWeek = db.prepare('UPDATE weekly_reviews SET note = ? WHERE week_start = ?');
    for (const row of backup.weekly_reviews) {
      if (!weeks.has(row.week_start)) {
        insertWeek.run(row.week_start, row.note);
        weeks.set(row.week_start, row.note);
        added.weeklyReviews += 1;
        changed += 1;
      } else if (!weeks.get(row.week_start) && row.note) {
        updateWeek.run(row.note, row.week_start);
        weeks.set(row.week_start, row.note);
        changed += 1;
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
  return { added, changed };
}

// Add the website data to this Mac. Nothing on the Mac is replaced or erased.
// missingImages lists photo names the website does not have a file for. With
// safetyCopy, save a copy of the Mac data first (used for Sync now).
export function mergeWebsiteData(data, { safetyCopy = false, missingImages = [] } = {}) {
  const backup = validateBackup(data);
  const safetyFile = safetyCopy ? writeSafetyOrFail() : '';
  const imagesDir = path.join(dataDir, 'recipe-images');
  const { added, changed } = mergeIntoDb(backup, {
    localImageExists: (file) => fs.existsSync(path.join(imagesDir, file)),
    missingImages: new Set(Array.isArray(missingImages) ? missingImages : []),
  });
  const images = db
    .prepare("SELECT image_file FROM recipe_book WHERE image_file <> ''")
    .all()
    .map((row) => row.image_file);
  return { added, changed, safety_file: safetyFile ? path.basename(safetyFile) : '', images };
}

// Add the Mac data to the website. The website keeps its own settings.
export function mergeMacData(data) {
  const backup = validateBackup(data);
  const imagesDir = path.join(dataDir, 'recipe-images');
  const { added, changed } = mergeIntoDb(backup, {
    localImageExists: (file) => fs.existsSync(path.join(imagesDir, file)),
  });
  return { added, changed };
}
