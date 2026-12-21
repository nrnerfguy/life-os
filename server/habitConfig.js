// The daily habit list lives in the data file. Settings can rename, reorder,
// hide and add habits. Ticks keep their habit key, so renaming loses nothing.
import crypto from 'node:crypto';
import { db } from './db.js';
import { GROUPS, HABITS, HABIT_MAP } from './habits.js';

export const MAX_HABITS = 60;
export const HABIT_LABEL_MAX = 60;
export const CUSTOM_KEY_RE = /^custom_[a-f0-9]{12}$/;
const GROUP_KEYS = new Set(GROUPS.map((group) => group.key));

export class HabitError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'HabitError';
    this.status = status;
  }
}

function fail(message) {
  throw new HabitError(message, 400);
}

function rowToHabit(row) {
  return {
    key: row.key,
    label: row.label,
    group: row.group_key,
    hidden: Boolean(row.hidden),
    special: row.special || null,
    slot: row.slot ?? null,
    locked: Boolean(row.special),
  };
}

// Every habit, hidden ones too, in the saved order.
export function allHabits() {
  return db
    .prepare(
      'SELECT key, label, group_key, position, hidden, special, slot FROM daily_habits ORDER BY position, key'
    )
    .all()
    .map(rowToHabit);
}

// The habits the grid shows and counts.
export function visibleHabits() {
  return allHabits().filter((habit) => !habit.hidden);
}

export function allHabitMap() {
  return Object.fromEntries(allHabits().map((habit) => [habit.key, habit]));
}

// Habit list for Settings, with live tick counts and whether each one can be
// deleted. Only habits the user added can be deleted.
export function habitSettingsPayload() {
  const counts = Object.fromEntries(
    db
      .prepare('SELECT habit, COUNT(*) AS n FROM track_ticks GROUP BY habit')
      .all()
      .map((row) => [row.habit, row.n])
  );
  return allHabits().map((habit) => ({
    ...habit,
    ticks: counts[habit.key] || 0,
    deletable: CUSTOM_KEY_RE.test(habit.key),
  }));
}

// Put the original list back. Used on first run and when an old backup (made
// before the list could change) is restored.
export function resetHabitsToDefault() {
  db.exec('DELETE FROM daily_habits');
  const insert = db.prepare(
    `INSERT INTO daily_habits (key, label, group_key, position, hidden, special, slot)
     VALUES (?, ?, ?, ?, 0, ?, ?)`
  );
  HABITS.forEach((habit, index) => {
    insert.run(habit.key, habit.label, habit.group, index, habit.special || '', habit.slot ?? null);
  });
}

// The compact list for backup files.
export function habitConfigForBackup() {
  return allHabits().map(({ key, label, group, hidden }) => ({ key, label, group, hidden }));
}

// Replace the whole list with rows checked from a backup. Fixed habits keep
// their built-in label, group and special job.
export function replaceHabits(rows) {
  const insert = db.prepare(
    `INSERT INTO daily_habits (key, label, group_key, position, hidden, special, slot)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  db.exec('DELETE FROM daily_habits');
  rows.forEach((row, index) => {
    const def = HABIT_MAP[row.key];
    if (def?.special) {
      insert.run(row.key, def.label, def.group, index, 0, def.special, def.slot ?? null);
    } else {
      insert.run(row.key, row.label, row.group, index, row.hidden ? 1 : 0, '', null);
    }
  });
}

// Save names, groups, hidden marks and order from the Settings editor.
// Fixed habits (Plan, Complete Task #1–#3, Daily Photo) cannot change.
export function saveHabitList(raw) {
  if (!Array.isArray(raw)) fail('Send the full habit list.');
  if (raw.length > MAX_HABITS) fail(`You can have up to ${MAX_HABITS} habits.`);
  const current = allHabits();
  const currentMap = new Map(current.map((habit) => [habit.key, habit]));
  if (raw.length !== current.length) {
    fail('The habit list changed. Reload Settings and try again.');
  }
  const seen = new Set();
  const updates = [];
  for (const item of raw) {
    const key = String(item?.key ?? '');
    const existing = currentMap.get(key);
    if (!existing || seen.has(key)) {
      fail('The habit list changed. Reload Settings and try again.');
    }
    seen.add(key);
    if (existing.special) {
      updates.push({
        key,
        label: existing.label,
        group: existing.group,
        hidden: existing.hidden,
      });
      continue;
    }
    const label = String(item?.label ?? '').trim();
    if (!label) fail('Each habit needs a name.');
    if (label.length > HABIT_LABEL_MAX) {
      fail(`Keep habit names to ${HABIT_LABEL_MAX} characters or less.`);
    }
    const group = String(item?.group ?? '');
    if (!GROUP_KEYS.has(group)) fail('Pick a group for each habit.');
    updates.push({ key, label, group, hidden: Boolean(item?.hidden) });
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const update = db.prepare(
      'UPDATE daily_habits SET label = ?, group_key = ?, position = ?, hidden = ? WHERE key = ?'
    );
    updates.forEach((row, index) => {
      update.run(row.label, row.group, index, row.hidden ? 1 : 0, row.key);
    });
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
  return allHabits();
}

// Delete a habit the user added, along with every tick it collected. Built-in
// habits stay; hide them instead so old history is never lost by a mistake.
export function deleteHabit(key) {
  const habitKey = String(key ?? '').trim();
  if (!CUSTOM_KEY_RE.test(habitKey)) {
    throw new HabitError('Only habits you added can be deleted. Hide this one instead.', 400);
  }
  const row = db.prepare('SELECT key FROM daily_habits WHERE key = ?').get(habitKey);
  if (!row) {
    throw new HabitError('That habit was not found. It may already be deleted.', 404);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM track_ticks WHERE habit = ?').run(habitKey);
    db.prepare('DELETE FROM daily_habits WHERE key = ?').run(habitKey);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
  return allHabits();
}

// Add a new daily habit. It goes at the end of its group and can be ticked
// from today on.
export function addHabit({ label, group } = {}) {
  const name = String(label ?? '').trim();
  if (!name) fail('Write a name for the new habit.');
  if (name.length > HABIT_LABEL_MAX) {
    fail(`Keep habit names to ${HABIT_LABEL_MAX} characters or less.`);
  }
  const groupKey = String(group ?? '');
  if (!GROUP_KEYS.has(groupKey)) fail('Pick a group for the new habit.');
  const rows = allHabits();
  if (rows.length >= MAX_HABITS) fail(`You can have up to ${MAX_HABITS} habits.`);
  const position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM daily_habits').get().next;
  let key = '';
  do {
    key = `custom_${crypto.randomBytes(6).toString('hex')}`;
  } while (db.prepare('SELECT 1 FROM daily_habits WHERE key = ?').get(key));
  db.prepare(
    `INSERT INTO daily_habits (key, label, group_key, position, hidden, special, slot)
     VALUES (?, ?, ?, ?, 0, '', NULL)`
  ).run(key, name, groupKey, position);
  return allHabits();
}
