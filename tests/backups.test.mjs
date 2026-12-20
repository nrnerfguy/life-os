import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-backup-test-'));
process.env.DATA_DIR = tempDir;

const { db, setSetting, getSetting } = await import('../server/db.js');
const backups = await import('../server/backups.js');

after(() => {
  try {
    db.close();
  } catch {}
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function cleanTables() {
  db.exec(
    'DELETE FROM track_ticks; DELETE FROM day_plans; DELETE FROM days; DELETE FROM todos; DELETE FROM recipe_book;'
  );
}

test('export leaves out secrets and keeps new fields', () => {
  cleanTables();
  setSetting('notion_token', 'secret-notion');
  setSetting('google_client_secret', 'secret-google');
  setSetting('photo_folder', '/tmp/photos-test');
  setSetting('photo_reminder_enabled', '1');
  setSetting('photo_reminder_time', '21:15');
  setSetting('photo_reminder_last_sent', '2026-12-20');
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run('wake_up', '2026-12-20');
  db.prepare('INSERT INTO todos (text, done, due_date) VALUES (?, 0, ?)').run(
    'Pay bill',
    '2026-12-22'
  );
  db.prepare(
    `INSERT INTO recipe_book (name, source_url, image_file, ingredients_json, steps_json, nutrition_json, favorite)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'Soup',
    'https://example.com/soup',
    '0123456789abcdef.jpg',
    JSON.stringify(['Water']),
    JSON.stringify(['Boil']),
    JSON.stringify({ calories: '50' }),
    1
  );

  const data = backups.buildExportData();
  assert.equal(data.version, backups.BACKUP_VERSION);
  assert.equal(data.todos[0].due_date, '2026-12-22');
  assert.equal(data.recipes[0].favorite, 1);
  assert.equal(data.recipes[0].image_file, '0123456789abcdef.jpg');
  const keys = data.settings.map((row) => row.key);
  assert.ok(keys.includes('photo_folder'));
  assert.ok(keys.includes('photo_reminder_enabled'));
  assert.ok(keys.includes('photo_reminder_time'));
  assert.ok(!keys.includes('notion_token'));
  assert.ok(!keys.includes('google_client_secret'));
  assert.ok(!keys.includes('photo_reminder_last_sent'));
});

test('preview and restore replace data, keep secrets, and save a safety copy', () => {
  cleanTables();
  setSetting('notion_token', 'old-secret');
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run('wake_up', '2026-12-18');
  db.prepare('INSERT INTO day_plans (date, slot, title, done) VALUES (?, ?, ?, ?)').run(
    '2026-12-18',
    1,
    'Old task',
    0
  );
  db.prepare('INSERT INTO todos (text, done, due_date) VALUES (?, 1, ?)').run(
    'Old todo',
    '2026-12-19'
  );
  db.prepare(
    `INSERT INTO recipe_book (name, source_url, image_file, ingredients_json, steps_json, nutrition_json, favorite)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'Old recipe',
    'https://example.com/old',
    'aaaaaaaaaaaaaaaa.png',
    '[]',
    '[]',
    '{}',
    1
  );
  const backup = backups.buildExportData();
  backup.todos[0].text = 'Backup todo';
  backup.todos[0].due_date = '2026-12-24';

  // Change the live data after the backup was made.
  db.prepare("INSERT INTO track_ticks (habit, date) VALUES ('workout', '2026-12-20')").run();
  db.prepare("INSERT INTO todos (text, done) VALUES ('New todo', 0)").run();

  const preview = backups.previewBackup(backup);
  assert.deepEqual(preview.counts, backupCounts(backup));
  assert.equal(preview.current.habitTicks, 2);
  assert.equal(preview.current.todos, 2);

  const backupWithSecret = {
    ...backup,
    settings: [...backup.settings, { key: 'notion_token', value: 'from-backup' }],
  };
  const result = backups.restoreBackup(backupWithSecret);
  assert.deepEqual(result.counts, backupCounts(backup));
  assert.ok(result.safety_file.startsWith('life-os-before-restore-'));
  const safetyPath = path.join(tempDir, 'backups', result.safety_file);
  assert.ok(fs.existsSync(safetyPath));
  const safety = JSON.parse(fs.readFileSync(safetyPath, 'utf8'));
  assert.equal(safety.todos.length, 2);
  assert.equal(safety.recipes[0].image_file, 'aaaaaaaaaaaaaaaa.png');
  assert.equal(getSetting('notion_token'), 'old-secret');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM todos').get().n, 1);
  assert.equal(db.prepare('SELECT text FROM todos').get().text, 'Backup todo');
  assert.equal(db.prepare('SELECT due_date FROM todos').get().due_date, '2026-12-24');
  assert.equal(db.prepare('SELECT image_file FROM recipe_book').get().image_file, 'aaaaaaaaaaaaaaaa.png');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM track_ticks').get().n, 1);
});

function backupCounts(backup) {
  return {
    habitTicks: backup.habit_ticks.length,
    planItems: backup.day_plans.length,
    days: backup.days.length,
    todos: backup.todos.length,
    recipes: backup.recipes.length,
  };
}

test('validation rejects bad files before any change', () => {
  cleanTables();
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run('wake_up', '2026-12-20');
  const good = backups.buildExportData();

  assert.throws(() => backups.previewBackup(null), /not a Life OS backup/);
  assert.throws(
    () => backups.previewBackup({ ...good, version: backups.BACKUP_VERSION + 1 }),
    /newer version/
  );
  assert.throws(
    () =>
      backups.previewBackup({
        ...good,
        habit_ticks: [{ habit: 'not_a_habit', date: '2026-12-20' }],
      }),
    /bad habit tick/
  );
  assert.throws(
    () =>
      backups.previewBackup({
        ...good,
        todos: [{ id: 1, text: 'Task', done: 0, due_date: '2026-02-30' }],
      }),
    /bad to-do due date/
  );
  assert.throws(
    () =>
      backups.previewBackup({
        ...good,
        recipes: [
          {
            name: 'One',
            source_url: 'https://example.com/a',
            ingredients_json: '[]',
            steps_json: '[]',
            nutrition_json: '{}',
          },
          {
            name: 'Two',
            source_url: 'https://example.com/a',
            ingredients_json: '[]',
            steps_json: '[]',
            nutrition_json: '{}',
          },
        ],
      }),
    /same link/
  );
  assert.throws(
    () =>
      backups.previewBackup({
        ...good,
        recipes: [
          {
            name: 'Bad photo',
            source_url: 'https://example.com/bad-photo',
            image_file: '../secret.jpg',
            ingredients_json: '[]',
            steps_json: '[]',
            nutrition_json: '{}',
          },
        ],
      }),
    /bad recipe photo/
  );
  assert.throws(() => backups.restoreBackup({ ...good, day_plans: 'nope' }), /data lists/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM track_ticks').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM day_plans').get().n, 0);
});
