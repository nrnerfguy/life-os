import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db, getSetting, setSetting } from './db.js';
import { fetchIcalEvents } from './ical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const PORT = Number(process.env.PORT || 3145);

const app = express();
app.use(express.json({ limit: '1mb' }));

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function shiftDate(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function badDate(res) {
  return res.status(400).json({ error: 'Bad date.' });
}

// ---------- overview ----------

app.get('/api/overview', (req, res) => {
  const date = String(req.query.date || '');
  if (!DATE_RE.test(date)) return badDate(res);

  const tasks = db
    .prepare(
      `SELECT id, title, date, done FROM tasks
       WHERE date = ?
       ORDER BY done ASC, id ASC`
    )
    .all(date);
  const overdue = db
    .prepare(
      `SELECT id, title, date, done FROM tasks
       WHERE done = 0 AND date IS NOT NULL AND date < ?
       ORDER BY date ASC, id ASC`
    )
    .all(date);
  const anytime = db
    .prepare(`SELECT id, title, date, done FROM tasks WHERE date IS NULL ORDER BY done ASC, id ASC`)
    .all();

  const habits = db
    .prepare('SELECT id, name FROM habits ORDER BY id ASC')
    .all()
    .map((h) => {
      const isDone = (d) =>
        !!db.prepare('SELECT 1 FROM habit_logs WHERE habit_id = ? AND date = ?').get(h.id, d);
      let cursor = isDone(date) ? date : shiftDate(date, -1);
      let streak = 0;
      while (isDone(cursor)) {
        streak += 1;
        cursor = shiftDate(cursor, -1);
      }
      return { ...h, done: isDone(date), streak };
    });

  const workouts = db.prepare('SELECT * FROM workouts WHERE date = ? ORDER BY id DESC').all(date);
  const meals = db.prepare('SELECT * FROM meals WHERE date = ? ORDER BY id ASC').all(date);
  const recipes = db.prepare('SELECT id, name FROM recipes ORDER BY name ASC').all();
  const checkin =
    db.prepare('SELECT * FROM checkins WHERE date = ?').get(date) || {
      date,
      body_weight: null,
      mood: null,
      energy: null,
      note: '',
    };

  res.json({ date, tasks, overdue, anytime, habits, workouts, meals, recipes, checkin });
});

// ---------- tasks ----------

app.post('/api/tasks', (req, res) => {
  const title = String(req.body?.title || '').trim();
  const date = req.body?.date ? String(req.body.date) : null;
  if (!title) return res.status(400).json({ error: 'Task needs a title.' });
  if (date && !DATE_RE.test(date)) return badDate(res);
  const info = db.prepare('INSERT INTO tasks (title, date) VALUES (?, ?)').run(title, date);
  res.json(db.prepare('SELECT * FROM tasks WHERE id = ?').get(info.lastInsertRowid));
});

app.patch('/api/tasks/:id', (req, res) => {
  const id = Number(req.params.id);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  const title = req.body?.title !== undefined ? String(req.body.title).trim() : task.title;
  const done = req.body?.done !== undefined ? (req.body.done ? 1 : 0) : task.done;
  const date = req.body?.date !== undefined ? req.body.date || null : task.date;
  if (!title) return res.status(400).json({ error: 'Task needs a title.' });
  if (date && !DATE_RE.test(date)) return badDate(res);
  db.prepare('UPDATE tasks SET title = ?, done = ?, date = ? WHERE id = ?').run(title, done, date, id);
  res.json(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
});

app.delete('/api/tasks/:id', (req, res) => {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- habits ----------

app.post('/api/habits', (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Habit needs a name.' });
  const info = db.prepare('INSERT INTO habits (name) VALUES (?)').run(name);
  res.json(db.prepare('SELECT * FROM habits WHERE id = ?').get(info.lastInsertRowid));
});

app.delete('/api/habits/:id', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM habit_logs WHERE habit_id = ?').run(id);
  db.prepare('DELETE FROM habits WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.post('/api/habits/:id/toggle', (req, res) => {
  const id = Number(req.params.id);
  const date = String(req.body?.date || '');
  if (!DATE_RE.test(date)) return badDate(res);
  const habit = db.prepare('SELECT id FROM habits WHERE id = ?').get(id);
  if (!habit) return res.status(404).json({ error: 'Habit not found.' });
  const existing = db.prepare('SELECT 1 FROM habit_logs WHERE habit_id = ? AND date = ?').get(id, date);
  if (existing) {
    db.prepare('DELETE FROM habit_logs WHERE habit_id = ? AND date = ?').run(id, date);
    return res.json({ done: false });
  }
  db.prepare('INSERT INTO habit_logs (habit_id, date) VALUES (?, ?)').run(id, date);
  res.json({ done: true });
});

// ---------- workouts ----------

app.get('/api/workouts', (req, res) => {
  res.json(db.prepare('SELECT * FROM workouts ORDER BY date DESC, id DESC LIMIT 500').all());
});

app.post('/api/workouts', (req, res) => {
  const date = String(req.body?.date || '');
  const exercise = String(req.body?.exercise || '').trim();
  const sets = Math.max(0, Number(req.body?.sets) || 0);
  const reps = Math.max(0, Number(req.body?.reps) || 0);
  const weight = Math.max(0, Number(req.body?.weight) || 0);
  const notes = String(req.body?.notes || '').trim();
  if (!DATE_RE.test(date)) return badDate(res);
  if (!exercise) return res.status(400).json({ error: 'Add an exercise name.' });
  const info = db
    .prepare('INSERT INTO workouts (date, exercise, sets, reps, weight, notes) VALUES (?, ?, ?, ?, ?, ?)')
    .run(date, exercise, sets, reps, weight, notes);
  res.json(db.prepare('SELECT * FROM workouts WHERE id = ?').get(info.lastInsertRowid));
});

app.delete('/api/workouts/:id', (req, res) => {
  db.prepare('DELETE FROM workouts WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- recipes & meals ----------

app.get('/api/recipes', (req, res) => {
  res.json(db.prepare('SELECT * FROM recipes ORDER BY name ASC').all());
});

app.post('/api/recipes', (req, res) => {
  const name = String(req.body?.name || '').trim();
  const ingredients = String(req.body?.ingredients || '').trim();
  const instructions = String(req.body?.instructions || '').trim();
  if (!name) return res.status(400).json({ error: 'Recipe needs a name.' });
  const info = db
    .prepare('INSERT INTO recipes (name, ingredients, instructions) VALUES (?, ?, ?)')
    .run(name, ingredients, instructions);
  res.json(db.prepare('SELECT * FROM recipes WHERE id = ?').get(info.lastInsertRowid));
});

app.delete('/api/recipes/:id', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM meals WHERE recipe_id = ?').run(id);
  db.prepare('DELETE FROM recipes WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.post('/api/meals', (req, res) => {
  const date = String(req.body?.date || '');
  const mealType = String(req.body?.meal_type || 'Meal').trim() || 'Meal';
  const title = String(req.body?.title || '').trim();
  const recipeId = req.body?.recipe_id ? Number(req.body.recipe_id) : null;
  if (!DATE_RE.test(date)) return badDate(res);
  if (!title) return res.status(400).json({ error: 'Meal needs a name.' });
  const info = db
    .prepare('INSERT INTO meals (date, meal_type, title, recipe_id) VALUES (?, ?, ?, ?)')
    .run(date, mealType, title, recipeId);
  res.json(db.prepare('SELECT * FROM meals WHERE id = ?').get(info.lastInsertRowid));
});

app.delete('/api/meals/:id', (req, res) => {
  db.prepare('DELETE FROM meals WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- daily check-in ----------

app.put('/api/checkins', (req, res) => {
  const date = String(req.body?.date || '');
  if (!DATE_RE.test(date)) return badDate(res);

  const numOrNull = (v) => {
    if (v === null || v === '' || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const rating = (v) => {
    const n = numOrNull(v);
    if (n === null) return null;
    return Math.min(5, Math.max(1, Math.round(n)));
  };
  const weight = numOrNull(req.body?.body_weight);
  if (weight !== null && (weight < 20 || weight > 500)) {
    return res.status(400).json({ error: 'Body weight must be between 20 and 500 kg.' });
  }
  const mood = rating(req.body?.mood);
  const energy = rating(req.body?.energy);
  const note = String(req.body?.note || '').trim();

  db.prepare(
    `INSERT INTO checkins (date, body_weight, mood, energy, note, updated_at)
     VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(date) DO UPDATE SET
       body_weight = excluded.body_weight,
       mood = excluded.mood,
       energy = excluded.energy,
       note = excluded.note,
       updated_at = CURRENT_TIMESTAMP`
  ).run(date, weight, mood, energy, note);

  res.json(db.prepare('SELECT * FROM checkins WHERE date = ?').get(date));
});

// ---------- progress ----------

app.get('/api/progress', (req, res) => {
  const requested = Number(req.query.days) || 30;
  const range = [7, 30, 90].includes(requested) ? requested : 30;
  const days = [];
  const today = new Date();
  for (let i = range - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    days.push({
      date: `${y}-${m}-${day}`,
      tasks: 0,
      habits: 0,
      volume: 0,
      workouts: 0,
      mood: null,
      energy: null,
    });
  }
  const byDate = new Map(days.map((d) => [d.date, d]));
  const from = days[0].date;

  for (const row of db
    .prepare('SELECT date, COUNT(*) AS c FROM tasks WHERE done = 1 AND date >= ? GROUP BY date')
    .all(from)) {
    const d = byDate.get(row.date);
    if (d) d.tasks = row.c;
  }
  for (const row of db
    .prepare('SELECT date, COUNT(*) AS c FROM habit_logs WHERE date >= ? GROUP BY date')
    .all(from)) {
    const d = byDate.get(row.date);
    if (d) d.habits = row.c;
  }
  for (const row of db
    .prepare('SELECT date, sets, reps, weight FROM workouts WHERE date >= ?')
    .all(from)) {
    const d = byDate.get(row.date);
    if (d) {
      d.volume += row.sets * row.reps * (row.weight || 1);
      d.workouts += 1;
    }
  }

  const weights = db
    .prepare(
      'SELECT date, body_weight AS weight FROM checkins WHERE body_weight IS NOT NULL AND date >= ? ORDER BY date ASC'
    )
    .all(from);

  const checkins = db
    .prepare('SELECT date, mood, energy FROM checkins WHERE date >= ? AND (mood IS NOT NULL OR energy IS NOT NULL)')
    .all(from);
  for (const c of checkins) {
    const d = byDate.get(c.date);
    if (d) {
      d.mood = c.mood;
      d.energy = c.energy;
    }
  }

  const exercises = db
    .prepare(
      `SELECT exercise, MAX(weight) AS best, COUNT(*) AS sessions, MAX(date) AS last_date
       FROM workouts GROUP BY exercise ORDER BY sessions DESC, exercise ASC LIMIT 30`
    )
    .all()
    .map((e) => {
      const last = db
        .prepare('SELECT sets, reps, weight, date FROM workouts WHERE exercise = ? ORDER BY date DESC, id DESC LIMIT 1')
        .get(e.exercise);
      const first = db
        .prepare('SELECT weight, date FROM workouts WHERE exercise = ? AND weight > 0 ORDER BY date ASC, id ASC LIMIT 1')
        .get(e.exercise);
      return { ...e, last, first_weight: first ? first.weight : null };
    });

  const habitCount = db.prepare('SELECT COUNT(*) AS c FROM habits').get().c;
  res.json({ days, exercises, weights, habitCount, range });
});

app.get('/api/exercises', (req, res) => {
  res.json(
    db
      .prepare(
        'SELECT exercise FROM workouts GROUP BY exercise ORDER BY COUNT(*) DESC, exercise ASC LIMIT 50'
      )
      .all()
      .map((r) => r.exercise)
  );
});

app.get('/api/export', (req, res) => {
  const data = {
    exported_at: new Date().toISOString(),
    version: 1,
    tasks: db.prepare('SELECT * FROM tasks ORDER BY id').all(),
    habits: db.prepare('SELECT * FROM habits ORDER BY id').all(),
    habit_logs: db.prepare('SELECT * FROM habit_logs ORDER BY date').all(),
    workouts: db.prepare('SELECT * FROM workouts ORDER BY id').all(),
    recipes: db.prepare('SELECT * FROM recipes ORDER BY id').all(),
    meals: db.prepare('SELECT * FROM meals ORDER BY id').all(),
    checkins: db.prepare('SELECT * FROM checkins ORDER BY date').all(),
    settings: db.prepare('SELECT * FROM settings').all(),
  };
  const filename = `life-os-backup-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.json(data);
});

// ---------- settings & calendar ----------

app.get('/api/settings', (req, res) => {
  res.json({ calendar_url: getSetting('calendar_url') || '' });
});

app.put('/api/settings', (req, res) => {
  if (req.body?.calendar_url !== undefined) {
    setSetting('calendar_url', String(req.body.calendar_url || '').trim());
  }
  res.json({ ok: true });
});

app.get('/api/calendar', async (req, res) => {
  const url = getSetting('calendar_url') || '';
  if (!url) return res.json({ configured: false, events: [], error: null });
  const result = await fetchIcalEvents(url);
  res.json({ configured: true, events: result.events, error: result.error });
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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Life OS is running on http://localhost:${PORT}`);
});
