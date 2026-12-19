import React, { useEffect, useState, useRef } from 'react';
import { api, localDate, formatLongDate } from '../api.js';
import Loading from '../Loading.jsx';

const emptyItem = { exercise: '', sets: '3', reps: '10', weight: '' };

export default function Workouts() {
  const [items, setItems] = useState(null);
  const [routines, setRoutines] = useState([]);
  const [exerciseNames, setExerciseNames] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef(null);

  const [date, setDate] = useState(localDate());
  const [exercise, setExercise] = useState('');
  const [sets, setSets] = useState('3');
  const [reps, setReps] = useState('10');
  const [weight, setWeight] = useState('');
  const [notes, setNotes] = useState('');

  const [routineName, setRoutineName] = useState('');
  const [routineItems, setRoutineItems] = useState([{ ...emptyItem }]);

  function flash(message) {
    setNotice(message);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 7000);
  }

  async function load() {
    try {
      const [workouts, routineList] = await Promise.all([
        api.get('/workouts'),
        api.get('/routines'),
      ]);
      setItems(workouts);
      setRoutines(routineList);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
    api
      .get('/exercises')
      .then(setExerciseNames)
      .catch(() => {});
    return () => clearTimeout(noticeTimer.current);
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (!exercise.trim()) return;
    setError('');
    try {
      const res = await api.post('/workouts', {
        date,
        exercise,
        sets: Number(sets) || 0,
        reps: Number(reps) || 0,
        weight: Number(weight) || 0,
        notes,
      });
      if (res.pr?.isRecord) {
        flash(
          res.pr.previousBest
            ? `New personal record: ${res.exercise} at ${res.weight} kg. Your old best was ${res.pr.previousBest} kg.`
            : `First record logged: ${res.exercise} at ${res.weight} kg.`
        );
      }
      setExercise('');
      setWeight('');
      setNotes('');
      await load();
      api.get('/exercises').then(setExerciseNames).catch(() => {});
    } catch (err) {
      setError(err.message);
    }
  }

  async function remove(id) {
    try {
      await api.del(`/workouts/${id}`);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  function updateRoutineItem(index, key, value) {
    setRoutineItems((list) => list.map((it, i) => (i === index ? { ...it, [key]: value } : it)));
  }

  function addRoutineItem() {
    setRoutineItems((list) => [...list, { ...emptyItem }]);
  }

  function removeRoutineItem(index) {
    setRoutineItems((list) => (list.length > 1 ? list.filter((_, i) => i !== index) : list));
  }

  async function saveRoutine(e) {
    e.preventDefault();
    if (!routineName.trim()) return;
    setError('');
    try {
      await api.post('/routines', { name: routineName, items: routineItems });
      setRoutineName('');
      setRoutineItems([{ ...emptyItem }]);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function deleteRoutine(id, name) {
    if (!window.confirm(`Delete the routine "${name}"? Your logged workouts stay.`)) return;
    try {
      await api.del(`/routines/${id}`);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function logRoutine(routine) {
    setError('');
    try {
      const res = await api.post(`/routines/${routine.id}/log`, { date });
      let message = `Logged ${res.count} ${res.count === 1 ? 'exercise' : 'exercises'} from "${routine.name}" on ${formatLongDate(date)}.`;
      if (res.prs.length > 0) {
        message += ` New personal record: ${res.prs
          .map((p) => `${p.exercise} at ${p.weight} kg`)
          .join(', ')}.`;
      }
      flash(message);
      await load();
      api.get('/exercises').then(setExerciseNames).catch(() => {});
    } catch (err) {
      setError(err.message);
    }
  }

  if (!items) {
    return error ? (
      <div className="view">
        <div className="alert">{error}</div>
      </div>
    ) : (
      <Loading />
    );
  }

  const groups = [];
  for (const w of items) {
    const last = groups[groups.length - 1];
    if (last && last.date === w.date) last.items.push(w);
    else groups.push({ date: w.date, items: [w] });
  }

  return (
    <div className="view">
      <header className="view-head">
        <div>
          <h1 className="view-title">Workouts</h1>
          <p className="view-sub">Log sets, save routines, and beat your best lifts.</p>
        </div>
      </header>

      {error && <div className="alert">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <section className="card">
        <h2>Log a set</h2>
        <form className="stack-form" onSubmit={submit}>
          <div className="log-row">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
            <input
              className="grow"
              value={exercise}
              onChange={(e) => setExercise(e.target.value)}
              placeholder="Exercise, e.g. Squat"
              list="workout-exercises"
              aria-label="Exercise"
            />
            <datalist id="workout-exercises">
              {exerciseNames.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>
          <div className="log-row">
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
            <input
              className="grow"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Notes, how it felt"
              aria-label="Notes"
            />
            <button className="btn primary" type="submit" disabled={!exercise.trim()}>
              Add
            </button>
          </div>
        </form>
        <p className="hint">
          Sets and reps count toward training volume. Weight is in kilograms. Leave weight empty for
          bodyweight moves. When you beat your best weight for an exercise, the app tells you.
        </p>
      </section>

      <section className="card">
        <h2>Routines</h2>
        <p className="hint">
          Save a set of exercises once, then log the whole routine to the date in Log a set above.
        </p>

        <form className="stack-form" onSubmit={saveRoutine}>
          <label className="field">
            <span>Routine name</span>
            <input
              value={routineName}
              onChange={(e) => setRoutineName(e.target.value)}
              placeholder="e.g. Push day, Morning home workout"
            />
          </label>

          <div className="routine-items">
            {routineItems.map((it, i) => (
              <div className="log-row" key={i}>
                <input
                  className="grow"
                  value={it.exercise}
                  onChange={(e) => updateRoutineItem(i, 'exercise', e.target.value)}
                  placeholder="Exercise"
                  list="workout-exercises"
                  aria-label={`Routine exercise ${i + 1}`}
                />
                <input
                  className="num"
                  type="number"
                  min="0"
                  value={it.sets}
                  onChange={(e) => updateRoutineItem(i, 'sets', e.target.value)}
                  placeholder="Sets"
                  aria-label="Sets"
                />
                <input
                  className="num"
                  type="number"
                  min="0"
                  value={it.reps}
                  onChange={(e) => updateRoutineItem(i, 'reps', e.target.value)}
                  placeholder="Reps"
                  aria-label="Reps"
                />
                <input
                  className="num"
                  type="number"
                  min="0"
                  step="0.5"
                  value={it.weight}
                  onChange={(e) => updateRoutineItem(i, 'weight', e.target.value)}
                  placeholder="kg"
                  aria-label="Weight in kg"
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => removeRoutineItem(i)}
                  aria-label={`Remove exercise ${i + 1}`}
                  disabled={routineItems.length === 1}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <div className="row wrap">
            <button type="button" className="btn ghost" onClick={addRoutineItem}>
              Add exercise
            </button>
            <button
              type="submit"
              className="btn primary"
              disabled={!routineName.trim() || !routineItems.some((it) => it.exercise.trim())}
            >
              Save routine
            </button>
          </div>
        </form>

        {routines.length > 0 && (
          <div className="routine-list">
            {routines.map((r) => (
              <div className="routine-card" key={r.id}>
                <div className="card-head">
                  <h3>{r.name}</h3>
                  <button
                    className="icon-btn"
                    onClick={() => deleteRoutine(r.id, r.name)}
                    aria-label={`Delete routine: ${r.name}`}
                  >
                    ×
                  </button>
                </div>
                <p className="hint">
                  {r.items
                    .map(
                      (it) =>
                        `${it.exercise} ${it.sets} × ${it.reps}${it.weight ? ` at ${it.weight} kg` : ''}`
                    )
                    .join(', ')}
                </p>
                <div>
                  <button className="btn soft small" onClick={() => logRoutine(r)}>
                    Log routine to {formatLongDate(date)}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {groups.length === 0 && (
        <div className="card empty-card">
          <p>No workouts logged yet. Add your first set above and it will show up here by day.</p>
        </div>
      )}

      {groups.length > 0 && (
        <section className="card">
          <h2>History</h2>
          <div className="history">
            {groups.map((g) => (
              <div className="history-day" key={g.date}>
                <h3 className="day-heading">{formatLongDate(g.date)}</h3>
                <ul className="list">
                  {g.items.map((w) => (
                    <li key={w.id} className="list-item">
                      <div>
                        <strong>{w.exercise}</strong>
                        <span className="muted">
                          {' '}
                          {w.sets} sets × {w.reps} reps{w.weight ? ` at ${w.weight} kg` : ' bodyweight'}
                        </span>
                        {w.notes && <p className="note-line">{w.notes}</p>}
                      </div>
                      <button
                        className="icon-btn"
                        onClick={() => remove(w.id)}
                        aria-label={`Delete workout: ${w.exercise}`}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
