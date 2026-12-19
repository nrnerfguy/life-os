import React, { useEffect, useRef, useState } from 'react';
import { api, localDate, formatShortDate } from '../api.js';
import Loading from '../Loading.jsx';
import ErrorCard from '../ErrorCard.jsx';

function formatDayOption(date, place) {
  const [y, m, d] = date.split('-').map(Number);
  const label = new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return place ? `${label} · ${place}` : label;
}

function timeOf(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

function weightText(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value ?? '');
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

// Points for one exercise, oldest first. Only cells with a number are charted.
function seriesFor(days, exercise) {
  const points = [];
  for (const day of days || []) {
    const entry = day.entries?.[exercise];
    if (entry && typeof entry.weight === 'number') {
      points.push({
        date: day.date,
        weight: entry.weight,
        reps: entry.reps,
        text: entry.text,
      });
    }
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
  return points;
}

function LineChart({ points }) {
  const W = 680;
  const H = 190;
  const PAD_X = 28;
  const PAD_Y = 22;
  const vals = points.map((p) => p.weight);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (min === max) {
    min -= 5;
    max += 5;
  }
  const pad = (max - min) * 0.12;
  min -= pad;
  max += pad;
  const x = (i) => (points.length === 1 ? W / 2 : PAD_X + (i * (W - 2 * PAD_X)) / (points.length - 1));
  const y = (v) => H - PAD_Y - ((v - min) / (max - min)) * (H - 2 * PAD_Y);
  const line = points.map((p, i) => `${x(i)},${y(p.weight)}`).join(' ');

  return (
    <svg
      className="line-chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="Weight progress over time"
    >
      {points.length > 1 && (
        <polyline
          points={line}
          fill="none"
          stroke="var(--green)"
          strokeWidth="2.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {points.map((p, i) => (
        <circle key={`${p.date}-${i}`} cx={x(i)} cy={y(p.weight)} r="4.5">
          <title>{`${formatDayOption(p.date, '')}: ${p.weight} lbs${p.reps ? ` × ${p.reps} reps` : ''}`}</title>
        </circle>
      ))}
    </svg>
  );
}

const CONNECT_STEPS = (
  <ol className="steps-list">
    <li>
      Go to{' '}
      <a href="https://www.notion.so/my-integrations" target="_blank" rel="noreferrer">
        notion.so/my-integrations
      </a>{' '}
      and click <strong>New integration</strong>. Name it Life OS and pick your workspace.
    </li>
    <li>
      Open the integration and copy its <strong>Internal Integration Secret</strong>.
    </li>
    <li>
      In Notion, open your <strong>Workout Weight</strong> page, click <strong>•••</strong> at the
      top right, open <strong>Connections</strong>, and add the Life OS integration.
    </li>
    <li>
      In Life OS, open <strong>Settings</strong> and paste the secret into the Notion box.
    </li>
  </ol>
);

export default function Workouts({ goTo }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    date: localDate(),
    place: '',
    exercise: '',
    weight: '',
    reps: '',
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [flash, setFlash] = useState('');
  const [viewDay, setViewDay] = useState('');
  const [progressExercise, setProgressExercise] = useState('');
  const formRef = useRef(null);
  const flashTimer = useRef(null);

  async function load(quiet = false) {
    if (quiet) setSyncing(true);
    else setLoading(true);
    try {
      const res = await api.get('/notion/workouts');
      setData(res);
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setSyncing(false);
    }
  }

  useEffect(() => {
    load();
    return () => clearTimeout(flashTimer.current);
  }, []);

  useEffect(() => {
    if (!data || !data.configured || !Array.isArray(data.days)) return;
    setViewDay((current) =>
      current && data.days.some((day) => day.date === current)
        ? current
        : data.days.length > 0
          ? data.days[data.days.length - 1].date
          : ''
    );
    const used = data.exercises
      .map((name) => ({ name, count: seriesFor(data.days, name).length }))
      .filter((item) => item.count > 0)
      .sort((a, b) => b.count - a.count)
      .map((item) => item.name);
    setProgressExercise((current) => (current && used.includes(current) ? current : used[0] || ''));
  }, [data]);

  if (loading && !data) {
    return (
      <div className="view">
        <Loading />
      </div>
    );
  }

  if (error && !data) {
    return (
      <ErrorCard title="Could not load workouts" message={error}>
        <button className="btn primary" onClick={() => load()}>
          Try again
        </button>
      </ErrorCard>
    );
  }

  if (data && !data.configured) {
    return (
      <div className="view">
        <header className="view-head">
          <div>
            <h1 className="view-title">Workouts</h1>
            <p className="view-sub">
              Your Notion “Workout Weight” table, in both directions.
            </p>
          </div>
        </header>
        <section className="card setup-card">
          <h2>Connect your Notion page</h2>
          <p className="muted">
            Life OS reads your Workout Weight table from Notion and writes weights and reps back
            into the same cells. To connect it:
          </p>
          {CONNECT_STEPS}
          <div>
            <button className="btn primary" onClick={() => goTo('settings')}>
              Open Settings
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (data && !data.ok && !Array.isArray(data.days)) {
    return (
      <div className="view">
        <header className="view-head">
          <div>
            <h1 className="view-title">Workouts</h1>
            <p className="view-sub">
              Your Notion “Workout Weight” table, in both directions.
            </p>
          </div>
        </header>
        <ErrorCard title="Notion did not answer" message={data.error || 'Try again in a moment.'}>
          <button className="btn primary" onClick={() => load()}>
            Try again
          </button>
          <button className="btn ghost" onClick={() => goTo('settings')}>
            Open Settings
          </button>
        </ErrorCard>
      </div>
    );
  }

  const days = Array.isArray(data.days) ? data.days : [];
  const exercises = Array.isArray(data.exercises) ? data.exercises : [];
  const sortedDays = [...days].sort((a, b) => b.date.localeCompare(a.date));
  const rowForFormDate = days.find((day) => day.date === form.date) || null;
  const activeDay = days.find((day) => day.date === viewDay) || null;
  const activeEntries = activeDay
    ? exercises
        .filter((name) => activeDay.entries?.[name])
        .map((name) => ({ name, ...activeDay.entries[name] }))
    : [];

  const usedExercises = exercises.filter((name) => seriesFor(days, name).length > 0);
  const points = seriesFor(days, progressExercise);
  const latest = points[points.length - 1];
  const first = points[0];
  const best = points.reduce((top, point) => (point.weight > top ? point.weight : top), 0);
  const delta = latest && first ? Math.round((latest.weight - first.weight) * 10) / 10 : 0;

  const canSave =
    !saving &&
    !!form.exercise &&
    Number(form.weight) > 0 &&
    Number.isInteger(Number(form.reps)) &&
    Number(form.reps) >= 1 &&
    (rowForFormDate || form.place.trim().length > 0);

  async function saveLift(e) {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setSaveError('');
    setFlash('');
    try {
      const res = await api.put('/notion/cell', {
        date: form.date,
        place: form.place.trim(),
        exercise: form.exercise,
        weight: Number(form.weight),
        reps: Number(form.reps),
      });
      setData(res);
      setViewDay(form.date);
      setFlash(
        `Saved ${res.updated.text} for ${form.exercise} on ${formatDayOption(form.date, '')} in Notion.`
      );
      clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(''), 7000);
      setForm((current) => ({ ...current, weight: '', reps: '' }));
      setProgressExercise(form.exercise);
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  }

  function editEntry(exercise, entry) {
    setForm((current) => ({
      ...current,
      date: viewDay,
      exercise,
      weight: entry.weight != null ? String(entry.weight) : '',
      reps: entry.reps != null ? String(entry.reps) : '',
    }));
    setSaveError('');
    setFlash('');
    if (formRef.current && typeof formRef.current.scrollIntoView === 'function') {
      formRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  const previewWeight = weightText(form.weight || 0);
  const previewReps = form.reps || 0;

  return (
    <div className="view">
      <header className="view-head">
        <div>
          <h1 className="view-title">Workouts</h1>
          <p className="view-sub">
            Weights and reps for every exercise, shared with your Notion “
            {data.pageTitle || 'Workout Weight'}” page.
          </p>
        </div>
        <div className="row wrap">
          {data.fetchedAt && <span className="hint">Synced {timeOf(data.fetchedAt)}</span>}
          <button className="btn ghost small" onClick={() => load(true)} disabled={syncing}>
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      </header>

      {error && <div className="alert">{error}</div>}
      {data.stale && data.error && (
        <div className="alert">
          Showing the last copy from Notion. {data.error}
        </div>
      )}
      {!data.stale && data.ok === false && data.error && (
        <div className="alert">{data.error}</div>
      )}

      <section className="card" ref={formRef}>
        <div className="card-head">
          <h2>Log a lift</h2>
          <span className="hint">Writes straight to Notion, e.g. “45lbs - 8 reps”</span>
        </div>
        {saveError && (
          <div className="alert" role="alert">
            {saveError}
          </div>
        )}
        {flash && (
          <div className="alert success" role="status">
            {flash}
          </div>
        )}
        <form className="stack-form" onSubmit={saveLift}>
          <div className="lift-grid">
            <label className="field">
              <span>Day</span>
              <input
                type="date"
                value={form.date}
                max={localDate()}
                onChange={(e) => e.target.value && setForm({ ...form, date: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Place</span>
              <input
                value={rowForFormDate ? rowForFormDate.place || '' : form.place}
                onChange={(e) => setForm({ ...form, place: e.target.value })}
                placeholder={rowForFormDate ? 'In Notion' : 'e.g. Crunch'}
                list="notion-places"
                disabled={!!rowForFormDate}
              />
              <datalist id="notion-places">
                {(data.places && data.places.length > 0 ? data.places : ['Goodlife', 'Crunch']).map(
                  (place) => (
                    <option key={place} value={place} />
                  )
                )}
              </datalist>
              <span className="field-hint">
                {rowForFormDate
                  ? `This day is already in Notion${rowForFormDate.place ? ` (${rowForFormDate.place})` : ''}.`
                  : 'Place is added with the new day row in Notion.'}
              </span>
            </label>
            <label className="field lift-exercise">
              <span>Exercise</span>
              <select
                value={form.exercise}
                onChange={(e) => setForm({ ...form, exercise: e.target.value })}
              >
                <option value="">Pick a column</option>
                {exercises.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Weight (lbs)</span>
              <input
                type="number"
                min="0"
                max="2000"
                step="0.5"
                inputMode="decimal"
                value={form.weight}
                onChange={(e) => setForm({ ...form, weight: e.target.value })}
                placeholder="45"
              />
            </label>
            <label className="field">
              <span>Reps</span>
              <input
                type="number"
                min="1"
                max="500"
                step="1"
                inputMode="numeric"
                value={form.reps}
                onChange={(e) => setForm({ ...form, reps: e.target.value })}
                placeholder="8"
              />
            </label>
          </div>
          <div className="row wrap">
            <button className="btn primary" type="submit" disabled={!canSave}>
              {saving ? 'Saving to Notion…' : 'Save to Notion'}
            </button>
            <span className="hint">
              {form.exercise && Number(form.weight) > 0 && Number(form.reps) > 0
                ? `Will write “${previewWeight}lbs - ${previewReps} reps” into the ${form.exercise} cell.`
                : rowForFormDate
                  ? 'Pick an exercise, then add weight and reps.'
                  : 'Pick an exercise and a place, then add weight and reps.'}
            </span>
          </div>
        </form>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Days in Notion</h2>
          {sortedDays.length > 0 && (
            <select
              className="day-select"
              value={viewDay}
              onChange={(e) => setViewDay(e.target.value)}
              aria-label="Choose a workout day"
            >
              {sortedDays.map((day) => (
                <option key={day.date} value={day.date}>
                  {formatDayOption(day.date, day.place)}
                </option>
              ))}
            </select>
          )}
        </div>
        {sortedDays.length === 0 ? (
          <p className="empty">
            No workout days in Notion yet. Log your first lift above and Life OS adds a day row
            for you.
          </p>
        ) : (
          <>
            <div className="day-meta">
              {activeDay && (
                <>
                  <span className="day-meta-date">{formatDayOption(activeDay.date, '')}</span>
                  {activeDay.place && <span className="tag">{activeDay.place}</span>}
                  <span className="hint">
                    {activeEntries.length}{' '}
                    {activeEntries.length === 1 ? 'exercise' : 'exercises'} logged
                  </span>
                </>
              )}
            </div>
            {activeEntries.length === 0 ? (
              <p className="empty">This day has no lifts logged yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="table day-table">
                  <thead>
                    <tr>
                      <th>Exercise</th>
                      <th>Value in Notion</th>
                      <th>Weight</th>
                      <th>Reps</th>
                      <th aria-label="Edit" />
                    </tr>
                  </thead>
                  <tbody>
                    {activeEntries.map((entry) => (
                      <tr key={entry.name}>
                        <td data-label="Exercise">
                          <strong>{entry.name}</strong>
                        </td>
                        <td data-label="Value in Notion">{entry.text}</td>
                        <td data-label="Weight">
                          {entry.weight != null ? `${entry.weight} lbs` : '—'}
                        </td>
                        <td data-label="Reps">
                          {entry.reps != null ? (
                            entry.reps
                          ) : (
                            <span className="muted">not logged</span>
                          )}
                        </td>
                        <td className="cell-action" data-label="Edit">
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => editEntry(entry.name, entry)}
                          >
                            Edit
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Strength progress</h2>
          <span className="hint">Weight over time for one exercise</span>
        </div>
        {usedExercises.length === 0 ? (
          <p className="empty">
            No weights to chart yet. Log a lift above and your progress line starts here.
          </p>
        ) : (
          <>
            <label className="field narrow-field">
              <span>Exercise</span>
              <select
                value={progressExercise}
                onChange={(e) => setProgressExercise(e.target.value)}
              >
                {usedExercises.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {points.length === 0 ? (
              <p className="empty">No weights to chart for this exercise yet.</p>
            ) : (
              <div className="trend">
                <div className="row wrap trend-stats">
                  <div className="stat inline">
                    <span className="stat-num">{latest.weight} lbs</span>
                    <span className="stat-label">
                      Latest{latest.reps ? ` · ${latest.reps} reps` : ''}
                    </span>
                  </div>
                  <div className="stat inline">
                    <span className="stat-num">{best} lbs</span>
                    <span className="stat-label">Best</span>
                  </div>
                  {points.length > 1 && (
                    <div className="stat inline">
                      <span className="stat-num">
                        {delta > 0 ? '+' : ''}
                        {delta} lbs
                      </span>
                      <span className="stat-label">Since {formatShortDate(first.date)}</span>
                    </div>
                  )}
                  <div className="stat inline">
                    <span className="stat-num">{points.length}</span>
                    <span className="stat-label">
                      {points.length === 1 ? 'Session' : 'Sessions'}
                    </span>
                  </div>
                </div>
                <div className="trend-plot">
                  <LineChart points={points} />
                  <div className="bar-axis">
                    {points.length > 1 && (
                      <span>
                        {formatShortDate(first.date)}: {first.weight} lbs
                      </span>
                    )}
                    <span>
                      {formatShortDate(latest.date)}: {latest.weight} lbs
                    </span>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
