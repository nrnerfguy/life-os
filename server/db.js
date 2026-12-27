import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HABITS } from './habits.js';
import { TODO_UID_RE, pickTodoUid } from './todoUid.js';

const here =
  typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));

export const dataDir = process.env.DATA_DIR || path.join(here, 'data');
fs.mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(dataDir, 'life.db'));
db.exec('PRAGMA journal_mode = WAL;');

// Tables for the three trackers. Older tables from earlier Life OS versions are
// left alone if they already exist in the data file, so no old records are lost.
db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS track_ticks (
  habit TEXT NOT NULL,
  date TEXT NOT NULL,
  PRIMARY KEY (habit, date)
);
CREATE TABLE IF NOT EXISTS day_plans (
  date TEXT NOT NULL,
  slot INTEGER NOT NULL,
  title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date, slot)
);
CREATE TABLE IF NOT EXISTS days (
  date TEXT PRIMARY KEY,
  rating INTEGER,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS recipe_book (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  source_url TEXT NOT NULL UNIQUE,
  site_name TEXT NOT NULL DEFAULT '',
  image_file TEXT NOT NULL DEFAULT '',
  servings TEXT NOT NULL DEFAULT '',
  ingredients_json TEXT NOT NULL DEFAULT '[]',
  steps_json TEXT NOT NULL DEFAULT '[]',
  nutrition_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS notion_snapshots (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  done_at TEXT
);
CREATE TABLE IF NOT EXISTS daily_habits (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  group_key TEXT NOT NULL,
  position INTEGER NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  special TEXT NOT NULL DEFAULT '',
  slot INTEGER
);
CREATE TABLE IF NOT EXISTS weekly_reviews (
  week_start TEXT PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS helper_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  issue_number INTEGER,
  issue_url TEXT NOT NULL DEFAULT '',
  issue_state TEXT NOT NULL DEFAULT '',
  state_at TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT ''
);
`);

// The first run gets the original daily routine. After that, Settings owns the
// list, so renamed, hidden and new habits live in the data file.
if (db.prepare('SELECT COUNT(*) AS n FROM daily_habits').get().n === 0) {
  const seed = db.prepare(
    `INSERT INTO daily_habits (key, label, group_key, position, hidden, special, slot)
     VALUES (?, ?, ?, ?, 0, ?, ?)`
  );
  HABITS.forEach((habit, index) => {
    seed.run(habit.key, habit.label, habit.group, index, habit.special || '', habit.slot ?? null);
  });
}

// Add newer columns to data files made by older versions.
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('todos', 'due_date', "TEXT NOT NULL DEFAULT ''");
ensureColumn('recipe_book', 'favorite', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('todos', 'uid', "TEXT NOT NULL DEFAULT ''");
ensureColumn('helper_requests', 'state_at', "TEXT NOT NULL DEFAULT ''");

// Give every to-do a stable id, so the Mac and the website can merge their
// to-do lists without matching by row number. Old rows get an id from their
// words, due date and creation time.
export function ensureTodoUids() {
  const rows = db.prepare('SELECT id, uid, text, created_at, due_date FROM todos ORDER BY id').all();
  const used = new Set();
  for (const row of rows) {
    if (TODO_UID_RE.test(String(row.uid || ''))) used.add(row.uid);
  }
  const update = db.prepare('UPDATE todos SET uid = ? WHERE id = ?');
  for (const row of rows) {
    if (TODO_UID_RE.test(String(row.uid || ''))) continue;
    update.run(pickTodoUid({ ...row, uid: '' }, used), row.id);
  }
}

ensureTodoUids();
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_todos_uid ON todos(uid) WHERE uid <> ''");

export const getSetting = (key) => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
};

export const setSetting = (key, value) => {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
};

export const deleteSetting = (key) => {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
};
