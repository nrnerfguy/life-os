import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-backup-test-'));
process.env.DATA_DIR = tempDir;

const { db, setSetting, getSetting } = await import('../server/db.js');
const backups = await import('../server/backups.js');
const habitConfig = await import('../server/habitConfig.js');

after(() => {
  try {
    db.close();
  } catch {}
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function cleanTables() {
  db.exec(
    'DELETE FROM track_ticks; DELETE FROM day_plans; DELETE FROM days; DELETE FROM todos; DELETE FROM recipe_book; DELETE FROM weekly_reviews;'
  );
  habitConfig.resetHabitsToDefault();
}

test('export leaves out secrets and keeps new fields', () => {
  cleanTables();
  setSetting('notion_token', 'secret-notion');
  setSetting('google_client_secret', 'secret-google');
  setSetting('auth_secret', 'secret-auth');
  setSetting('device_code_secret', 'secret-device-code');
  setSetting('sync_key', 'secret-sync-key');
  setSetting('sync_url', 'https://life.example.app');
  setSetting('sync_last_at', '2026-12-21T10:00:00.000Z');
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
  assert.ok(!keys.includes('auth_secret'));
  assert.ok(!keys.includes('device_code_secret'));
  assert.ok(!keys.includes('sync_key'));
  assert.ok(!keys.includes('sync_url'));
  assert.ok(!keys.includes('sync_last_at'));
  assert.ok(!keys.includes('photo_reminder_last_sent'));
});

test('preview and restore replace data, keep secrets, and save a safety copy', () => {
  cleanTables();
  setSetting('notion_token', 'old-secret');
  setSetting('auth_secret', 'old-auth-secret');
  setSetting('device_code_secret', 'old-device-code');
  setSetting('sync_key', 'old-sync-key');
  setSetting('sync_url', 'https://old.example.app');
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
    settings: [
      ...backup.settings,
      { key: 'notion_token', value: 'from-backup' },
      { key: 'device_code_secret', value: 'from-backup' },
      { key: 'sync_key', value: 'from-backup' },
      { key: 'sync_url', value: 'https://from-backup.example.app' },
    ],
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
  assert.equal(getSetting('auth_secret'), 'old-auth-secret');
  assert.equal(getSetting('device_code_secret'), 'old-device-code');
  assert.equal(getSetting('sync_key'), 'old-sync-key');
  assert.equal(getSetting('sync_url'), 'https://old.example.app');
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

test('habit edits reject empty names and keep fixed habits', () => {
  cleanTables();
  const list = habitConfig.allHabits();
  assert.equal(list.length, 15);
  assert.equal(list.filter((habit) => habit.locked).length, 5);
  assert.throws(
    () =>
      habitConfig.saveHabitList(
        list.map((habit) => (habit.key === 'wake_up' ? { ...habit, label: '  ' } : habit))
      ),
    /needs a name/
  );
  assert.throws(
    () =>
      habitConfig.saveHabitList(
        list.map((habit) => (habit.key === 'wake_up' ? { ...habit, group: 'noon' } : habit))
      ),
    /group/
  );
  assert.throws(() => habitConfig.saveHabitList(list.slice(1)), /changed/);
  // Fixed habits ignore attempts to rename, move or hide them.
  const saved = habitConfig.saveHabitList(
    list.map((habit) =>
      habit.key === 'plan' ? { ...habit, label: 'Mine', group: 'night', hidden: true } : habit
    )
  );
  const plan = saved.find((habit) => habit.key === 'plan');
  assert.equal(plan.label, 'Plan');
  assert.equal(plan.group, 'morning');
  assert.equal(plan.hidden, false);
  assert.throws(() => habitConfig.addHabit({ label: 'X', group: 'noon' }), /group/);
  const added = habitConfig.addHabit({ label: 'Stretch', group: 'night' });
  const stretch = added.find((habit) => habit.label === 'Stretch');
  assert.ok(/^custom_[a-f0-9]{12}$/.test(stretch.key));
  assert.equal(stretch.group, 'night');
  assert.equal(stretch.hidden, false);
  assert.equal(stretch.locked, false);
});

test('deleting a custom habit removes its ticks and keeps history safe', () => {
  cleanTables();
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run('wake_up', '2026-12-20');
  habitConfig.addHabit({ label: 'Stretch', group: 'night' });
  const custom = habitConfig.allHabits().find((habit) => habit.label === 'Stretch');
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run(custom.key, '2026-12-20');
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run(custom.key, '2026-12-19');
  const beforeDelete = backups.buildExportData();
  const settingsBefore = habitConfig.habitSettingsPayload();
  assert.equal(settingsBefore.find((habit) => habit.key === custom.key).ticks, 2);
  assert.equal(settingsBefore.find((habit) => habit.key === custom.key).deletable, true);
  assert.equal(settingsBefore.find((habit) => habit.key === 'wake_up').ticks, 1);
  assert.equal(settingsBefore.find((habit) => habit.key === 'wake_up').deletable, false);

  const remaining = habitConfig.deleteHabit(custom.key);
  assert.equal(remaining.length, 15);
  assert.equal(remaining.some((habit) => habit.key === custom.key), false);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM track_ticks WHERE habit = ?').get(custom.key).n,
    0
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM track_ticks').get().n, 1);
  const settingsAfter = habitConfig.habitSettingsPayload();
  assert.equal(settingsAfter.length, 15);
  assert.equal(settingsAfter.some((habit) => habit.key === custom.key), false);

  // Built-in habits and unknown keys cannot be deleted.
  assert.throws(
    () => habitConfig.deleteHabit('wake_up'),
    (err) => err.status === 400 && /Only habits you added/.test(err.message)
  );
  assert.throws(
    () => habitConfig.deleteHabit(custom.key),
    (err) => err.status === 404 && /not found/.test(err.message)
  );
  assert.throws(() => habitConfig.deleteHabit('custom_000000000000'), /not found/);
  assert.throws(() => habitConfig.deleteHabit(''), /Only habits you added/);

  // A backup made after the delete has no trace of the habit or its ticks.
  const afterDelete = backups.buildExportData();
  assert.equal(afterDelete.habits.length, 15);
  assert.equal(afterDelete.habit_ticks.length, 1);
  assert.doesNotThrow(() => backups.previewBackup(afterDelete));

  // A backup made before the delete still brings the habit and its ticks back.
  backups.restoreBackup(beforeDelete);
  const restored = habitConfig.allHabits();
  assert.equal(restored.length, 16);
  assert.equal(restored.find((habit) => habit.key === custom.key).label, 'Stretch');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM track_ticks WHERE habit = ?').get(custom.key).n,
    2
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM track_ticks').get().n, 3);

  // Deleting again works, and a new habit still lands at the end.
  habitConfig.deleteHabit(custom.key);
  const added = habitConfig.addHabit({ label: 'Read', group: 'morning' });
  assert.equal(added[added.length - 1].label, 'Read');
});

test('habit setup and weekly reviews are saved, checked, and restored', () => {
  cleanTables();
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run('wake_up', '2026-12-20');
  db.prepare('INSERT INTO weekly_reviews (week_start, note) VALUES (?, ?)').run(
    '2026-12-14',
    'Good week'
  );
  habitConfig.addHabit({ label: 'Stretch', group: 'night' });
  const withNew = habitConfig.allHabits();
  const custom = withNew.find((habit) => habit.label === 'Stretch');
  assert.equal(withNew.length, 16);

  const edited = withNew.map((habit) => {
    if (habit.key === 'wake_up') return { ...habit, label: 'Wake early' };
    if (habit.key === 'make_bed') return { ...habit, hidden: true };
    if (habit.key === 'reflection') return { ...habit, group: 'morning' };
    return habit;
  });
  // Move the new habit before the first night habit in the saved order.
  const at = edited.findIndex((habit) => habit.key === custom.key);
  const [moved] = edited.splice(at, 1);
  edited.splice(edited.findIndex((habit) => habit.key === 'face_night'), 0, moved);
  habitConfig.saveHabitList(edited);
  db.prepare('INSERT INTO track_ticks (habit, date) VALUES (?, ?)').run(
    custom.key,
    '2026-12-20'
  );

  const backup = backups.buildExportData();
  assert.equal(backup.version, 6);
  assert.equal(backup.habits.find((habit) => habit.key === 'wake_up').label, 'Wake early');
  assert.equal(backup.habits.find((habit) => habit.key === 'make_bed').hidden, true);
  assert.equal(backup.habits.find((habit) => habit.key === custom.key).label, 'Stretch');
  assert.equal(backup.weekly_reviews.length, 1);
  assert.equal(backup.weekly_reviews[0].week_start, '2026-12-14');
  assert.equal(backup.weekly_reviews[0].note, 'Good week');

  // Change the live data, then restore the backup.
  habitConfig.resetHabitsToDefault();
  db.exec(
    "DELETE FROM weekly_reviews; DELETE FROM track_ticks; INSERT INTO track_ticks (habit, date) VALUES ('wake_up', '2026-12-19');"
  );
  // Old run status must not survive a restore and block the next backup.
  setSetting('auto_backup_last_date', '2026-12-20');
  setSetting('auto_backup_last_error', 'Old backup error');
  const result = backups.restoreBackup(backup);
  assert.ok(result.safety_file.endsWith('.json'));
  assert.equal(getSetting('auto_backup_last_date'), null);
  assert.equal(getSetting('auto_backup_last_error'), null);
  const restored = habitConfig.allHabits();
  assert.equal(restored.length, edited.length);
  assert.equal(restored.find((habit) => habit.key === 'wake_up').label, 'Wake early');
  assert.equal(restored.find((habit) => habit.key === 'make_bed').hidden, true);
  assert.equal(restored.find((habit) => habit.key === 'reflection').group, 'morning');
  const order = restored.map((habit) => habit.key);
  assert.ok(order.indexOf(custom.key) < order.indexOf('face_night'));
  assert.equal(
    db.prepare('SELECT note FROM weekly_reviews WHERE week_start = ?').get('2026-12-14').note,
    'Good week'
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM track_ticks').get().n, 2);
  assert.equal(habitConfig.visibleHabits().some((habit) => habit.key === 'make_bed'), false);

  // A tampered fixed habit keeps its built-in label, group and job.
  const tampered = {
    ...backup,
    habits: backup.habits.map((habit) =>
      habit.key === 'daily_photo' ? { ...habit, hidden: 1, label: 'Mine' } : habit
    ),
  };
  backups.restoreBackup(tampered);
  const photo = habitConfig.allHabits().find((habit) => habit.key === 'daily_photo');
  assert.equal(photo.hidden, false);
  assert.equal(photo.label, 'Daily Photo');
  assert.equal(photo.locked, true);

  // Bad lists and bad weekly reviews fail before any change.
  const dropFixed = { ...backup, habits: backup.habits.filter((h) => h.key !== 'daily_photo') };
  assert.throws(() => backups.previewBackup(dropFixed), /bad habit list/);
  assert.throws(
    () => backups.previewBackup({ ...backup, habits: [...backup.habits, backup.habits[0]] }),
    /bad habit list/
  );
  assert.throws(
    () =>
      backups.previewBackup({
        ...backup,
        habits: backup.habits.map((h) => (h.key === 'wake_up' ? { ...h, group: 'noon' } : h)),
      }),
    /bad habit list/
  );
  assert.throws(
    () => backups.previewBackup({ ...backup, weekly_reviews: [{ week_start: 'nope', note: 'x' }] }),
    /bad weekly review/
  );
  assert.throws(
    () =>
      backups.previewBackup({
        ...backup,
        weekly_reviews: [{ week_start: '2026-12-14', note: 'x'.repeat(5001) }],
      }),
    /bad weekly review/
  );
  assert.throws(
    () =>
      backups.previewBackup({
        ...backup,
        settings: [{ key: 'auto_backup_folder', value: 'relative/path' }],
      }),
    /bad backup folder/
  );
  assert.throws(
    () =>
      backups.previewBackup({
        ...backup,
        settings: [{ key: 'auto_backup_enabled', value: 'yes' }],
      }),
    /bad backup setting/
  );

  // Old backups (version 5) had no habit list or weekly reviews; they reset both.
  const old = {
    ...backup,
    version: 5,
    habit_ticks: [{ habit: 'wake_up', date: '2026-12-20' }],
  };
  delete old.habits;
  delete old.weekly_reviews;
  backups.restoreBackup(old);
  assert.equal(habitConfig.allHabits().length, 15);
  assert.equal(habitConfig.allHabits().find((habit) => habit.key === 'wake_up').label, 'Wake Up');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM weekly_reviews').get().n, 0);
});

test('auto backup writes the chosen folder each day and keeps 30 files', () => {
  cleanTables();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-auto-backup-'));
  try {
    const noFolder = backups.runAutoBackup({ today: '2026-12-20' });
    assert.equal(noFolder.ok, false);
    assert.match(noFolder.error, /Choose a backup folder/);

    setSetting('auto_backup_enabled', '1');
    setSetting('auto_backup_folder', path.join(outDir, 'missing'));
    const missing = backups.runAutoBackup({ today: '2026-12-20' });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /does not exist/);
    assert.ok(getSetting('auto_backup_last_error'));

    setSetting('auto_backup_folder', outDir);
    const run = backups.runAutoBackup({ today: '2026-12-20' });
    assert.equal(run.ok, true);
    const file = path.join(outDir, 'life-os-backup-2026-12-20.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.version, backups.BACKUP_VERSION);
    assert.ok(Array.isArray(saved.habits));
    assert.equal(getSetting('auto_backup_last_date'), '2026-12-20');
    assert.equal(getSetting('auto_backup_last_error'), null);
    const status = backups.autoBackupStatus();
    assert.equal(status.enabled, true);
    assert.equal(status.folder_exists, true);
    assert.equal(status.last_date, '2026-12-20');

    // Older files are pruned; other files in the folder stay.
    for (let i = 1; i <= 31; i++) {
      const day = `2026-10-${String(i).padStart(2, '0')}`;
      fs.writeFileSync(path.join(outDir, `life-os-backup-${day}.json`), '{}');
    }
    fs.writeFileSync(path.join(outDir, 'keep-me.txt'), 'x');
    backups.runAutoBackup({ today: '2026-12-21' });
    const files = fs
      .readdirSync(outDir)
      .filter((name) => /^life-os-backup-/.test(name))
      .sort();
    assert.equal(files.length, 30);
    assert.ok(!files.includes('life-os-backup-2026-10-01.json'));
    assert.ok(files.includes('life-os-backup-2026-12-21.json'));
    assert.ok(fs.existsSync(path.join(outDir, 'keep-me.txt')));

    // The folder choice is in backups, but the last run and error are local.
    const keys = backups.buildExportData().settings.map((row) => row.key);
    assert.ok(keys.includes('auto_backup_folder'));
    assert.ok(keys.includes('auto_backup_enabled'));
    assert.ok(!keys.includes('auto_backup_last_date'));
    assert.ok(!keys.includes('auto_backup_last_error'));
  } finally {
    db.prepare("DELETE FROM settings WHERE key LIKE 'auto_backup_%'").run();
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('restore keeps auto backup only when its folder exists here', () => {
  cleanTables();
  db.prepare("DELETE FROM settings WHERE key LIKE 'auto_backup_%'").run();
  const base = backups.buildExportData();
  const missingFolder = path.join(os.tmpdir(), 'lifeos-no-such-folder-for-restore');
  backups.restoreBackup({
    ...base,
    settings: [
      ...base.settings,
      { key: 'auto_backup_enabled', value: '1' },
      { key: 'auto_backup_folder', value: missingFolder },
    ],
  });
  assert.equal(getSetting('auto_backup_enabled'), null);
  assert.equal(getSetting('auto_backup_folder'), null);

  // A folder that is there comes back with its setting.
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-restore-backup-'));
  try {
    backups.restoreBackup({
      ...base,
      settings: [
        ...base.settings,
        { key: 'auto_backup_enabled', value: '1' },
        { key: 'auto_backup_folder', value: outDir },
      ],
    });
    assert.equal(getSetting('auto_backup_enabled'), '1');
    assert.equal(getSetting('auto_backup_folder'), outDir);
  } finally {
    db.prepare("DELETE FROM settings WHERE key LIKE 'auto_backup_%'").run();
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('backup keeps to-do sync ids and fills ids for old files', () => {
  cleanTables();
  db.prepare(
    "INSERT INTO todos (uid, text, done, due_date, created_at) VALUES ('given-uid-0001', 'Known task', 0, '', '2026-12-20 10:00:00')"
  ).run();
  const withUid = backups.buildExportData();
  assert.equal(withUid.todos[0].uid, 'given-uid-0001');
  backups.restoreBackup(withUid);
  assert.equal(db.prepare('SELECT uid FROM todos').get().uid, 'given-uid-0001');

  // An old backup has no ids. Restoring it gives a stable id from the task.
  const old = backups.buildExportData();
  delete old.todos[0].uid;
  delete old.todos[0].id;
  backups.restoreBackup(old);
  const first = db.prepare('SELECT uid FROM todos').get().uid;
  assert.match(first, /^[a-f0-9-]{8,80}$/);
  backups.restoreBackup(old);
  assert.equal(db.prepare('SELECT uid FROM todos').get().uid, first);
  assert.equal(backups.buildExportData().todos[0].uid, first);
});
