import React, { useEffect, useRef, useState } from 'react';
import { api, formatShortDate, timeZoneName } from '../api.js';
import { watchDayChange } from '../dayWatch.js';
import Loading from '../Loading.jsx';
import ErrorCard from '../ErrorCard.jsx';
import ExercisePicker from '../ExercisePicker.jsx';

function formatDayOption(date, place) {
  const [y, m, d] = date.split('-').map(Number);
  const label = new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return place ? `${label} · ${place}` : label;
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
          pathLength="1"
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

const MAX_EXERCISES = 40;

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
  const nextEntryId = useRef(1);
  const [form, setForm] = useState(() => ({
    date: '',
    place: '',
    entries: [{ id: 0, exercise: '', weight: '', reps: '' }],
  }));
  const [focusRowId, setFocusRowId] = useState(-1);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [editingCell, setEditingCell] = useState(null);
  const [flash, setFlash] = useState('');
  const [viewDay, setViewDay] = useState('');
  const [progressExercise, setProgressExercise] = useState('');
  const formRef = useRef(null);
  const flashTimer = useRef(null);
  const todayRef = useRef('');

  function makeEntry() {
    const entry = { id: nextEntryId.current, exercise: '', weight: '', reps: '' };
    nextEntryId.current += 1;
    return entry;
  }

  async function load(quiet = false) {
    if (quiet) setSyncing(true);
    else setLoading(true);
    try {
      // The server picks today and the clock label in this time zone, so it uses current rules.
      const res = await api.get(`/notion/workouts?tz=${encodeURIComponent(timeZoneName())}`);
      const prevToday = todayRef.current;
      if (res.today) todayRef.current = res.today;
      setData(res);
      // Start the day box on the server's today. A box left on the old today
      // follows the new day; a day the user picked stays.
      if (res.today) {
        setForm((current) => {
          if (!current.date) return { ...current, date: res.today };
          if (prevToday && prevToday !== res.today && current.date === prevToday) {
            return { ...current, date: res.today };
          }
          return current;
        });
      }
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

  // Refresh after midnight so the day limit and the default day stay current.
  useEffect(
    () =>
      watchDayChange(
        () => todayRef.current,
        () => load(true)
      ),
    []
  );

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

  // A "New best" mark for each lift that was higher than every earlier lift
  // of the same exercise. Ties do not count as a new best.
  const prKeys = new Set();
  const bestSoFar = new Map();
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    for (const name of exercises) {
      const entry = day.entries?.[name];
      if (entry && typeof entry.weight === 'number') {
        const prev = bestSoFar.get(name);
        if (prev === undefined || entry.weight > prev) {
          prKeys.add(`${day.date}|${name}`);
          bestSoFar.set(name, entry.weight);
        }
      }
    }
  }

  const isBlank = (entry) => !entry.exercise && !entry.weight && !entry.reps;
  const isComplete = (entry) =>
    !!entry.exercise &&
    Number(entry.weight) > 0 &&
    Number.isInteger(Number(entry.reps)) &&
    Number(entry.reps) >= 1;
  const filledEntries = form.entries.filter((entry) => !isBlank(entry));
  const filledNames = filledEntries.map((entry) => entry.exercise.trim()).filter(Boolean);
  const hasDuplicates = new Set(filledNames).size !== filledNames.length;
  const entriesComplete = filledEntries.length > 0 && filledEntries.every(isComplete);
  const canSave =
    !saving &&
    entriesComplete &&
    !hasDuplicates &&
    (rowForFormDate || form.place.trim().length > 0);
  const canClear = Boolean(
    editingCell &&
      form.date === editingCell.date &&
      form.entries.length === 1 &&
      form.entries[0].exercise.trim() === editingCell.exercise &&
      rowForFormDate?.entries?.[editingCell.exercise]
  );

  let formHint;
  if (filledEntries.length === 0) {
    formHint = rowForFormDate
      ? 'Pick an exercise, then add weight and reps.'
      : 'Pick an exercise and a place, then add weight and reps.';
  } else if (hasDuplicates) {
    formHint = 'Each exercise can only be used once for a day. Remove the duplicate row.';
  } else if (!entriesComplete) {
    formHint = 'Add a weight above 0 and whole reps for each exercise.';
  } else if (!rowForFormDate && !form.place.trim()) {
    formHint = 'Add a place for this day so Life OS can add the day row to Notion.';
  } else if (filledEntries.length === 1) {
    const only = filledEntries[0];
    formHint = `Will write “${weightText(only.weight)}lbs - ${Number(only.reps)} reps” into the ${only.exercise} cell.`;
  } else {
    const shown = filledNames.slice(0, 2).join(', ');
    formHint = `Will write ${filledNames.length} exercises into Notion: ${shown}${
      filledNames.length > 2 ? ` and ${filledNames.length - 2} more` : ''
    }.`;
  }

  function updateEntry(id, patch) {
    setForm((current) => ({
      ...current,
      entries: current.entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    }));
  }

  function addEntry() {
    if (form.entries.length >= MAX_EXERCISES) return;
    const entry = makeEntry();
    setFocusRowId(entry.id);
    setForm((current) => ({ ...current, entries: [...current.entries, entry] }));
  }

  function removeEntry(id) {
    setForm((current) => ({
      ...current,
      entries: current.entries.filter((entry) => entry.id !== id),
    }));
  }

  async function saveLift(e) {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setSaveError('');
    setFlash('');
    const payload = filledEntries.map((entry) => ({
      exercise: entry.exercise.trim(),
      weight: Number(entry.weight),
      reps: Number(entry.reps),
    }));
    const priorBests = new Map();
    for (const entry of payload) {
      let top = null;
      for (const day of days) {
        if (day.date === form.date) continue;
        const old = day.entries?.[entry.exercise];
        if (old && typeof old.weight === 'number' && (top === null || old.weight > top)) {
          top = old.weight;
        }
      }
      priorBests.set(entry.exercise, top);
    }
    try {
      const res = await api.put(`/notion/cells?tz=${encodeURIComponent(timeZoneName())}`, {
        date: form.date,
        place: form.place.trim(),
        entries: payload,
      });
      const prevToday = todayRef.current;
      if (res.today) todayRef.current = res.today;
      setData(res);
      if (res.today) {
        setForm((current) =>
          prevToday && prevToday !== res.today && current.date === prevToday
            ? { ...current, date: res.today }
            : current
        );
      }
      setViewDay(form.date);
      const saved = res.updated?.entries || [];
      const dayLabel = formatDayOption(form.date, '');
      const newBests = payload
        .filter((entry) => {
          const prev = priorBests.get(entry.exercise);
          return prev === null || entry.weight > prev;
        })
        .map((entry) => entry.exercise);
      const bestText = newBests.length > 0 ? ` New best: ${newBests.join(', ')}.` : '';
      setFlash(
        saved.length === 1
          ? `Saved ${saved[0].text} for ${saved[0].exercise} on ${dayLabel} in Notion.${bestText}`
          : `Saved ${saved.length} exercises on ${dayLabel} in Notion.${bestText}`
      );
      clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(''), 7000);
      const freshEntry = makeEntry();
      setForm((current) => ({ ...current, entries: [freshEntry] }));
      setFocusRowId(-1);
      setEditingCell(null);
      setProgressExercise(payload[0].exercise);
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function clearEntry() {
    if (!canClear || saving) return;
    const date = form.date;
    const exercise = editingCell.exercise;
    setSaving(true);
    setSaveError('');
    setFlash('');
    try {
      const res = await api.post(`/notion/cells/clear?tz=${encodeURIComponent(timeZoneName())}`, {
        date,
        exercise,
      });
      const prevToday = todayRef.current;
      if (res.today) todayRef.current = res.today;
      setData(res);
      if (res.today) {
        setForm((current) =>
          prevToday && prevToday !== res.today && current.date === prevToday
            ? { ...current, date: res.today }
            : current
        );
      }
      setViewDay(date);
      setFlash(`Cleared ${exercise} on ${formatDayOption(date, '')} in Notion.`);
      clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(''), 7000);
      const freshEntry = makeEntry();
      setForm((current) => ({ ...current, entries: [freshEntry] }));
      setFocusRowId(-1);
      setEditingCell(null);
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  }

  function editEntry(exercise, entry) {
    const freshEntry = makeEntry();
    setEditingCell({ date: viewDay, exercise });
    setForm((current) => ({
      ...current,
      date: viewDay,
      entries: [
        {
          ...freshEntry,
          exercise,
          weight: entry.weight != null ? String(entry.weight) : '',
          reps: entry.reps != null ? String(entry.reps) : '',
        },
      ],
    }));
    setFocusRowId(-1);
    setSaveError('');
    setFlash('');
    if (formRef.current && typeof formRef.current.scrollIntoView === 'function') {
      const reduce =
        window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      formRef.current.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
  }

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
          {data.fetchedAtLabel && <span className="hint">Synced {data.fetchedAtLabel}</span>}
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
          <h2>Log a workout</h2>
          <span className="hint">
            Add one or more exercises for a day. Writes straight to Notion, e.g. “45lbs - 8 reps”
          </span>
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
          <div className="lift-meta">
            <label className="field">
              <span>Day</span>
              <input
                type="date"
                value={form.date}
                max={data.today || ''}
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
          </div>

          <div className="lift-rows">
            {form.entries.map((entry, index) => (
              <div className="lift-row" key={entry.id}>
                <div className="field lift-exercise">
                  {index === 0 && <span>Exercise</span>}
                  <ExercisePicker
                    id={`lift-exercise-${entry.id}`}
                    value={entry.exercise}
                    exercises={exercises}
                    onChange={(name) => updateEntry(entry.id, { exercise: name })}
                    placeholder="Search exercises…"
                    ariaLabel={`Exercise ${index + 1}`}
                    autoFocus={entry.id === focusRowId}
                  />
                </div>
                <label className="field">
                  {index === 0 && <span>Weight (lbs)</span>}
                  <input
                    type="number"
                    min="0"
                    max="2000"
                    step="0.5"
                    inputMode="decimal"
                    value={entry.weight}
                    onChange={(e) => updateEntry(entry.id, { weight: e.target.value })}
                    placeholder="45"
                    aria-label={`Weight in pounds for exercise ${index + 1}`}
                  />
                </label>
                <label className="field">
                  {index === 0 && <span>Reps</span>}
                  <input
                    type="number"
                    min="1"
                    max="500"
                    step="1"
                    inputMode="numeric"
                    value={entry.reps}
                    onChange={(e) => updateEntry(entry.id, { reps: e.target.value })}
                    placeholder="8"
                    aria-label={`Reps for exercise ${index + 1}`}
                  />
                </label>
                {form.entries.length > 1 && (
                  <button
                    type="button"
                    className="icon-btn lift-remove-btn"
                    onClick={() => removeEntry(entry.id)}
                    aria-label={`Remove exercise ${index + 1}`}
                    title="Remove this exercise"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="row wrap">
            <button className="btn primary" type="submit" disabled={!canSave}>
              {saving ? 'Saving to Notion…' : 'Save to Notion'}
            </button>
            <button
              className="btn ghost"
              type="button"
              onClick={addEntry}
              disabled={saving || form.entries.length >= MAX_EXERCISES}
            >
              + Add another exercise
            </button>
            {canClear && (
              <button
                type="button"
                className="btn ghost"
                onClick={clearEntry}
                disabled={saving}
                title="Remove this value from the Notion cell. The day row stays."
              >
                Clear this entry
              </button>
            )}
            <span className="hint">{formHint}</span>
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
                          {prKeys.has(`${activeDay.date}|${entry.name}`) && (
                            <span className="tag on-tag best-tag">New best</span>
                          )}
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
            <div className="field narrow-field">
              <span>Exercise</span>
              <ExercisePicker
                id="progress-exercise"
                value={progressExercise}
                exercises={usedExercises}
                onChange={(name) => name && setProgressExercise(name)}
                placeholder="Search exercises…"
                ariaLabel="Exercise for the progress chart"
                allowClear={false}
              />
            </div>
            {points.length === 0 ? (
              <p className="empty">No weights to chart for this exercise yet.</p>
            ) : (
              <div className="trend" key={progressExercise}>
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
