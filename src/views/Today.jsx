import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  api,
  localDate,
  addDays,
  formatLongDate,
  formatShortDate,
  eventLocalDate,
  eventTime,
} from '../api.js';
import Loading from '../Loading.jsx';
import ErrorCard from '../ErrorCard.jsx';

const MOODS = ['Low', 'Meh', 'Okay', 'Good', 'Great'];

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

function DayRing({ pct, done, total }) {
  const R = 50;
  const C = 2 * Math.PI * R;
  return (
    <div className="day-ring">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r={R} className="ring-track" />
        <circle
          cx="60"
          cy="60"
          r={R}
          className="ring-fill"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - pct / 100)}
          transform="rotate(-90 60 60)"
        />
      </svg>
      <div className="ring-label">
        <strong>{pct}%</strong>
        <span>{total ? `${done} of ${total} done` : 'No plan yet'}</span>
      </div>
    </div>
  );
}

const emptyCheckin = { body_weight: '', mood: null, energy: null, note: '' };

export default function Today({ initialDate, onDateChange }) {
  const today = localDate();
  const [date, setDate] = useState(initialDate || today);
  const [prMsg, setPrMsg] = useState('');
  const prTimer = useRef(null);

  function goDate(next) {
    setDate(next);
    if (onDateChange) onDateChange(next);
  }

  useEffect(() => {
    if (initialDate) setDate(initialDate);
  }, [initialDate]);
  const [data, setData] = useState(null);
  const [cal, setCal] = useState({ configured: false, events: [], error: null });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const [taskTitle, setTaskTitle] = useState('');
  const [habitName, setHabitName] = useState('');
  const [showHabitAdd, setShowHabitAdd] = useState(false);
  const [exerciseNames, setExerciseNames] = useState([]);

  const [exercise, setExercise] = useState('');
  const [sets, setSets] = useState('3');
  const [reps, setReps] = useState('10');
  const [weight, setWeight] = useState('');

  const [mealType, setMealType] = useState('Breakfast');
  const [mealTitle, setMealTitle] = useState('');
  const [recipeId, setRecipeId] = useState('');

  const [checkin, setCheckin] = useState(emptyCheckin);
  const [savedFlash, setSavedFlash] = useState(false);
  const flashTimer = useRef(null);
  const loadId = useRef(0);
  // Always load the day that is on screen now, even from an older click handler.
  const dateRef = useRef(date);
  dateRef.current = date;

  const load = useCallback(async () => {
    const target = dateRef.current;
    const id = ++loadId.current;
    try {
      const [overview, calendar] = await Promise.all([
        api.get(`/overview?date=${target}`),
        api.get('/calendar'),
      ]);
      if (id !== loadId.current) return; // A newer load started while this one ran.
      setData(overview);
      setCal(calendar);
      setCheckin({
        body_weight: overview.checkin.body_weight ?? '',
        mood: overview.checkin.mood,
        energy: overview.checkin.energy,
        note: overview.checkin.note || '',
      });
      setError('');
    } catch (err) {
      if (id === loadId.current) setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [date, load]);

  useEffect(() => {
    api
      .get('/exercises')
      .then(setExerciseNames)
      .catch(() => {});
    return () => {
      clearTimeout(flashTimer.current);
      clearTimeout(prTimer.current);
    };
  }, []);

  async function run(fn) {
    setError('');
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function addTask(e) {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    await run(async () => {
      await api.post('/tasks', { title: taskTitle, date });
      setTaskTitle('');
    });
  }

  async function addHabit(e) {
    e.preventDefault();
    if (!habitName.trim()) return;
    await run(async () => {
      await api.post('/habits', { name: habitName });
      setHabitName('');
      setShowHabitAdd(false);
    });
  }

  async function addWorkout(e) {
    e.preventDefault();
    if (!exercise.trim()) return;
    await run(async () => {
      const res = await api.post('/workouts', {
        date,
        exercise,
        sets: Number(sets) || 0,
        reps: Number(reps) || 0,
        weight: Number(weight) || 0,
      });
      if (res.pr?.isRecord) {
        setPrMsg(
          res.pr.previousBest
            ? `New personal record: ${res.exercise} at ${res.weight} kg. Your old best was ${res.pr.previousBest} kg.`
            : `First record logged: ${res.exercise} at ${res.weight} kg.`
        );
        clearTimeout(prTimer.current);
        prTimer.current = setTimeout(() => setPrMsg(''), 6000);
      }
      setExercise('');
      setWeight('');
      api.get('/exercises').then(setExerciseNames).catch(() => {});
    });
  }

  function pickRecipe(id) {
    setRecipeId(id);
    if (id) {
      const recipe = data?.recipes?.find((r) => String(r.id) === String(id));
      if (recipe) setMealTitle(recipe.name);
    }
  }

  async function addMeal(e) {
    e.preventDefault();
    if (!mealTitle.trim()) return;
    await run(async () => {
      await api.post('/meals', {
        date,
        meal_type: mealType,
        title: mealTitle,
        recipe_id: recipeId || null,
      });
      setMealTitle('');
      setRecipeId('');
    });
  }

  async function saveCheckin(e) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const saved = await api.put('/checkins', { date, ...checkin });
      setCheckin({
        body_weight: saved.body_weight ?? '',
        mood: saved.mood,
        energy: saved.energy,
        note: saved.note || '',
      });
      setSavedFlash(true);
      clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setSavedFlash(false), 2000);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (!data || data.date !== date) {
    if (error) {
      return (
        <ErrorCard title="Could not load this day" message={error}>
          <button
            className="btn primary"
            onClick={() => {
              setError('');
              load();
            }}
          >
            Try again
          </button>
          {date !== today && (
            <button className="btn ghost" onClick={() => goDate(today)}>
              Back to today
            </button>
          )}
        </ErrorCard>
      );
    }
    return (
      <div className="view">
        <Loading hero />
      </div>
    );
  }

  const doneTasks = data.tasks.filter((t) => t.done).length;
  const doneHabits = data.habits.filter((h) => h.done).length;
  const total = data.tasks.length + data.habits.length;
  const done = doneTasks + doneHabits;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const events = cal.events
    .filter((ev) => eventLocalDate(ev) === date)
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));

  return (
    <div className="view">
      <section className="hero">
        <div className="hero-top">
          <div>
            <p className="hero-greet">{date === today ? greeting() : 'Looking at another day'}</p>
            <h1 className="hero-date">{formatLongDate(date)}</h1>
          </div>
          <DayRing pct={pct} done={done} total={total} />
        </div>

        <div className="hero-bottom">
          <div className="hero-stats">
            <span className="hero-stat">
              <b>
                {doneTasks}/{data.tasks.length}
              </b>
              tasks
            </span>
            <span className="hero-stat">
              <b>
                {doneHabits}/{data.habits.length}
              </b>
              habits
            </span>
            <span className="hero-stat">
              <b>{data.workouts.length}</b>
              exercises
            </span>
            <span className="hero-stat">
              <b>{data.meals.length}</b>
              meals
            </span>
          </div>
          <div className="hero-controls">
            <button
              className="hero-btn"
              onClick={() => goDate(addDays(date, -1))}
              aria-label="Previous day"
            >
              ←
            </button>
            <input
              className="hero-date-input"
              type="date"
              value={date}
              onChange={(e) => e.target.value && goDate(e.target.value)}
              aria-label="Jump to date"
            />
            <button
              className="hero-btn"
              onClick={() => goDate(addDays(date, 1))}
              aria-label="Next day"
            >
              →
            </button>
            <button
              className="hero-btn"
              onClick={() => goDate(today)}
              disabled={date === today}
            >
              Back to today
            </button>
          </div>
        </div>
      </section>

      {error && <div className="alert">{error}</div>}
      {prMsg && <div className="alert success">{prMsg}</div>}

      <div className="grid-2">
        <section className="card">
          <div className="card-head">
            <h2>To-do list</h2>
          </div>
          <form className="add-row" onSubmit={addTask}>
            <input
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              placeholder="Add a task for this day"
              aria-label="New task"
            />
            <button className="btn primary" type="submit" disabled={!taskTitle.trim()}>
              Add
            </button>
          </form>

          <ul className="list">
            {data.tasks.map((t) => (
              <li key={t.id} className={`list-item ${t.done ? 'done' : ''}`}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!t.done}
                    onChange={() => run(() => api.patch(`/tasks/${t.id}`, { done: !t.done }))}
                  />
                  <span>{t.title}</span>
                </label>
                <button
                  className="icon-btn"
                  onClick={() => run(() => api.del(`/tasks/${t.id}`))}
                  aria-label={`Delete task: ${t.title}`}
                >
                  ×
                </button>
              </li>
            ))}
            {data.tasks.length === 0 && (
              <li className="empty">Nothing planned yet. Add the first thing you want to get done.</li>
            )}
          </ul>

          {data.overdue.length > 0 && (
            <>
              <h3 className="sub">Left from earlier days</h3>
              <ul className="list">
                {data.overdue.map((t) => (
                  <li key={t.id} className="list-item">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={false}
                        onChange={() => run(() => api.patch(`/tasks/${t.id}`, { done: true }))}
                      />
                      <span className="task-text">
                        <span>{t.title}</span>
                        <span className="task-sub">From {formatShortDate(t.date)}</span>
                      </span>
                    </label>
                    <div className="row tight">
                      <button
                        className="btn soft small"
                        onClick={() => run(() => api.patch(`/tasks/${t.id}`, { date }))}
                      >
                        {date === today ? 'Move to today' : 'Move to this day'}
                      </button>
                      <button
                        className="icon-btn"
                        onClick={() => run(() => api.del(`/tasks/${t.id}`))}
                        aria-label={`Delete task: ${t.title}`}
                      >
                        ×
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}

          {data.anytime.length > 0 && (
            <>
              <h3 className="sub">Anytime</h3>
              <ul className="list">
                {data.anytime.map((t) => (
                  <li key={t.id} className={`list-item ${t.done ? 'done' : ''}`}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={!!t.done}
                        onChange={() => run(() => api.patch(`/tasks/${t.id}`, { done: !t.done }))}
                      />
                      <span>{t.title}</span>
                    </label>
                    <button
                      className="icon-btn"
                      onClick={() => run(() => api.del(`/tasks/${t.id}`))}
                      aria-label={`Delete task: ${t.title}`}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Daily check-in</h2>
            <span className="hint">Saved with this day</span>
          </div>
          <form className="stack-form" onSubmit={saveCheckin}>
            <div className="checkin-grid">
              <label className="field weight-field">
                <span>Body weight in kg</span>
                <input
                  type="number"
                  min="20"
                  max="500"
                  step="0.1"
                  value={checkin.body_weight}
                  onChange={(e) => setCheckin({ ...checkin, body_weight: e.target.value })}
                  placeholder="e.g. 72.5"
                />
              </label>
              <div className="field">
                <span>Mood</span>
                <div className="rating">
                  {MOODS.map((label, i) => {
                    const val = i + 1;
                    return (
                      <button
                        type="button"
                        key={label}
                        className={`rating-btn ${checkin.mood === val ? 'on' : ''}`}
                        onClick={() =>
                          setCheckin({ ...checkin, mood: checkin.mood === val ? null : val })
                        }
                        aria-pressed={checkin.mood === val}
                        title={label}
                      >
                        {val}
                      </button>
                    );
                  })}
                  {checkin.mood && (
                    <span className="rating-label">{MOODS[checkin.mood - 1]}</span>
                  )}
                </div>
              </div>
              <div className="field">
                <span>Energy</span>
                <div className="rating">
                  {[1, 2, 3, 4, 5].map((val) => (
                    <button
                      type="button"
                      key={val}
                      className={`rating-btn ${checkin.energy === val ? 'on' : ''}`}
                      onClick={() =>
                        setCheckin({ ...checkin, energy: checkin.energy === val ? null : val })
                      }
                      aria-pressed={checkin.energy === val}
                      title={`${val} of 5`}
                    >
                      {val}
                    </button>
                  ))}
                  {checkin.energy && (
                    <span className="rating-label">{checkin.energy}/5</span>
                  )}
                </div>
              </div>
            </div>
            <label className="field">
              <span>How did the day go?</span>
              <textarea
                rows={3}
                value={checkin.note}
                onChange={(e) => setCheckin({ ...checkin, note: e.target.value })}
                placeholder="Wins, lessons, what to do better tomorrow..."
              />
            </label>
            <div className="row">
              <button className="btn primary" type="submit" disabled={saving}>
                {saving ? 'Saving...' : 'Save check-in'}
              </button>
              {savedFlash && <span className="ok">Saved</span>}
            </div>
          </form>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Habits</h2>
            <button className="btn soft small" onClick={() => setShowHabitAdd((v) => !v)}>
              {showHabitAdd ? 'Cancel' : 'New habit'}
            </button>
          </div>

          {showHabitAdd && (
            <form className="add-row" onSubmit={addHabit}>
              <input
                value={habitName}
                onChange={(e) => setHabitName(e.target.value)}
                placeholder="e.g. Drink 2L water"
                autoFocus
                aria-label="New habit"
              />
              <button className="btn primary" type="submit" disabled={!habitName.trim()}>
                Add
              </button>
            </form>
          )}

          <div className="chips">
            {data.habits.map((h) => (
              <div key={h.id} className={`habit-chip ${h.done ? 'on' : ''}`}>
                <button
                  className="habit-toggle"
                  onClick={() => run(() => api.post(`/habits/${h.id}/toggle`, { date }))}
                  title={h.streak ? `${h.streak} day streak` : 'No streak yet'}
                  aria-pressed={h.done}
                >
                  <span className="tick">{h.done ? '✓' : ''}</span>
                  {h.name}
                  {h.streak > 0 && <span className="streak">{h.streak}d</span>}
                </button>
                <button
                  className="icon-btn tiny"
                  onClick={() => {
                    if (window.confirm(`Delete "${h.name}" and all of its ticks?`)) {
                      run(() => api.del(`/habits/${h.id}`));
                    }
                  }}
                  aria-label={`Delete habit: ${h.name}`}
                >
                  ×
                </button>
              </div>
            ))}
            {data.habits.length === 0 && (
              <p className="empty">
                No habits yet. Add one and tap it each day you keep it. Your streak shows up here.
              </p>
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Workout</h2>
          </div>
          <form className="workout-form" onSubmit={addWorkout}>
            <input
              className="grow"
              value={exercise}
              onChange={(e) => setExercise(e.target.value)}
              placeholder="Exercise, e.g. Bench press"
              list="today-exercises"
              aria-label="Exercise"
            />
            <datalist id="today-exercises">
              {exerciseNames.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <input
              className="num"
              type="number"
              min="0"
              value={sets}
              onChange={(e) => setSets(e.target.value)}
              placeholder="Sets"
              aria-label="Sets"
            />
            <input
              className="num"
              type="number"
              min="0"
              value={reps}
              onChange={(e) => setReps(e.target.value)}
              placeholder="Reps"
              aria-label="Reps"
            />
            <input
              className="num"
              type="number"
              min="0"
              step="0.5"
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
              placeholder="kg"
              aria-label="Weight in kg"
            />
            <button className="btn primary" type="submit" disabled={!exercise.trim()}>
              Log
            </button>
          </form>

          <ul className="list">
            {data.workouts.map((w) => (
              <li key={w.id} className="list-item">
                <div>
                  <strong>{w.exercise}</strong>
                  <span className="muted">
                    {' '}
                    {w.sets} × {w.reps} {w.weight ? `at ${w.weight} kg` : 'bodyweight'}
                  </span>
                </div>
                <button
                  className="icon-btn"
                  onClick={() => run(() => api.del(`/workouts/${w.id}`))}
                  aria-label={`Delete workout: ${w.exercise}`}
                >
                  ×
                </button>
              </li>
            ))}
            {data.workouts.length === 0 && (
              <li className="empty">Nothing logged for this day. Add your first set above.</li>
            )}
          </ul>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Meals</h2>
          </div>
          <form className="meal-form" onSubmit={addMeal}>
            <select value={mealType} onChange={(e) => setMealType(e.target.value)} aria-label="Meal type">
              {['Breakfast', 'Lunch', 'Dinner', 'Snack'].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <input
              className="grow"
              value={mealTitle}
              onChange={(e) => setMealTitle(e.target.value)}
              placeholder="What will you eat?"
              aria-label="Meal"
            />
            <select
              value={recipeId}
              onChange={(e) => pickRecipe(e.target.value)}
              aria-label="Pick a saved recipe"
            >
              <option value="">Recipe</option>
              {data.recipes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <button className="btn primary" type="submit" disabled={!mealTitle.trim()}>
              Add
            </button>
          </form>

          <ul className="list">
            {data.meals.map((m) => (
              <li key={m.id} className="list-item">
                <div>
                  <span className="tag">{m.meal_type}</span> {m.title}
                </div>
                <button
                  className="icon-btn"
                  onClick={() => run(() => api.del(`/meals/${m.id}`))}
                  aria-label={`Delete meal: ${m.title}`}
                >
                  ×
                </button>
              </li>
            ))}
            {data.meals.length === 0 && (
              <li className="empty">No meals planned for this day.</li>
            )}
          </ul>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Google Calendar</h2>
            <span className="hint">Events for this day</span>
          </div>
          {!cal.configured && (
            <p className="empty">
              No calendar connected. Add your Google Calendar secret iCal link in Settings. It
              shows up here on every day.
            </p>
          )}
          {cal.configured && cal.error && <div className="alert">{cal.error}</div>}
          {cal.configured && !cal.error && events.length === 0 && (
            <p className="empty">No events on this day.</p>
          )}
          <ul className="list">
            {events.map((ev, i) => (
              <li key={i} className="list-item">
                <div>
                  <strong>{ev.summary}</strong>
                  {ev.location && <span className="muted"> at {ev.location}</span>}
                </div>
                <span className="tag">{eventTime(ev)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
