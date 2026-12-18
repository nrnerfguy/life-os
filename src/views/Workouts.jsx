import React, { useEffect, useState } from 'react';
import { api, localDate, formatLongDate } from '../api.js';
import Loading from '../Loading.jsx';

export default function Workouts() {
  const [items, setItems] = useState(null);
  const [exerciseNames, setExerciseNames] = useState([]);
  const [error, setError] = useState('');
  const [date, setDate] = useState(localDate());
  const [exercise, setExercise] = useState('');
  const [sets, setSets] = useState('3');
  const [reps, setReps] = useState('10');
  const [weight, setWeight] = useState('');
  const [notes, setNotes] = useState('');

  async function load() {
    try {
      setItems(await api.get('/workouts'));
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
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (!exercise.trim()) return;
    setError('');
    try {
      await api.post('/workouts', {
        date,
        exercise,
        sets: Number(sets) || 0,
        reps: Number(reps) || 0,
        weight: Number(weight) || 0,
        notes,
      });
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
          <p className="view-sub">Every set you log builds the record on the Progress page.</p>
        </div>
      </header>

      {error && <div className="alert">{error}</div>}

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
          bodyweight moves.
        </p>
      </section>

      {groups.length === 0 && (
        <div className="card empty-card">
          <p>No workouts logged yet. Add your first set above and it will show up here by day.</p>
        </div>
      )}

      {groups.map((g) => (
        <section className="card" key={g.date}>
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
        </section>
      ))}
    </div>
  );
}
