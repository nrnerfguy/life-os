import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import Loading from '../Loading.jsx';

const RANGES = [7, 30, 90];

function Bars({ data, valueKey, label, color }) {
  const max = Math.max(1, ...data.map((d) => d[valueKey]));
  return (
    <div>
      <p className="chart-label">{label}</p>
      <div className="bars">
        {data.map((d) => (
          <div className="bar-col" key={d.date} title={`${d.date}: ${d[valueKey]}`}>
            <div
              className="bar"
              style={{
                height: `${(d[valueKey] / max) * 100}%`,
                background: d[valueKey] > 0 ? color : undefined,
              }}
            />
          </div>
        ))}
      </div>
      <div className="bar-axis">
        <span>{data[0]?.date.slice(5)}</span>
        <span>{data[data.length - 1]?.date.slice(5)}</span>
      </div>
    </div>
  );
}

function TrendChart({ points, emptyText, unit = 'kg' }) {
  if (points.length === 0) return <p className="empty">{emptyText}</p>;
  const W = 640;
  const H = 150;
  const PAD = 18;
  const vals = points.map((p) => p.value);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min;
  const x = (i) => (points.length === 1 ? W / 2 : PAD + (i * (W - 2 * PAD)) / (points.length - 1));
  const y = (v) => (span === 0 ? H / 2 : H - PAD - ((v - min) / span) * (H - 2 * PAD));
  const line = points.map((p, i) => `${x(i)},${y(p.value)}`).join(' ');
  const first = vals[0];
  const last = vals[vals.length - 1];
  const delta = Math.round((last - first) * 10) / 10;

  return (
    <div>
      <div className="row wrap">
        <div className="stat inline">
          <span className="stat-num">
            {last} {unit}
          </span>
          <span className="stat-label">Latest</span>
        </div>
        {points.length > 1 && (
          <div className="stat inline">
            <span className="stat-num">
              {delta > 0 ? '+' : ''}
              {delta} {unit}
            </span>
            <span className="stat-label">Change in this range</span>
          </div>
        )}
      </div>
      <svg className="line-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Trend chart">
        <polyline points={line} fill="none" stroke="var(--green)" strokeWidth="2.5" />
        {points.map((p, i) => (
          <circle key={p.date} cx={x(i)} cy={y(p.value)} r="4">
            <title>{`${p.date}: ${p.value} ${unit}`}</title>
          </circle>
        ))}
      </svg>
      <div className="bar-axis">
        <span>
          {points[0].date.slice(5)}: {first} {unit}
        </span>
        <span>
          {points[points.length - 1].date.slice(5)}: {last} {unit}
        </span>
      </div>
    </div>
  );
}

export default function Progress() {
  const [data, setData] = useState(null);
  const [range, setRange] = useState(30);
  const [error, setError] = useState('');
  const [exerciseName, setExerciseName] = useState('');
  const [history, setHistory] = useState(null);

  useEffect(() => {
    let live = true;
    api
      .get(`/progress?days=${range}`)
      .then((res) => {
        if (live) {
          setData(res);
          setError('');
          setExerciseName((current) => current || res.exercises[0]?.exercise || '');
        }
      })
      .catch((err) => {
        if (live) setError(err.message);
      });
    return () => {
      live = false;
    };
  }, [range]);

  useEffect(() => {
    if (!exerciseName) {
      setHistory(null);
      return;
    }
    let live = true;
    api
      .get(`/exercise-history?name=${encodeURIComponent(exerciseName)}`)
      .then((res) => {
        if (live) setHistory(res.points);
      })
      .catch(() => {
        if (live) setHistory([]);
      });
    return () => {
      live = false;
    };
  }, [exerciseName]);

  if (!data) {
    return (
      <div className="view">
        {error ? <div className="alert">{error}</div> : <Loading />}
      </div>
    );
  }

  const days = data.days;
  const sum = (list, key) => list.reduce((a, d) => a + d[key], 0);
  const avg = (list, key) => {
    const vals = list.map((d) => d[key]).filter((v) => typeof v === 'number');
    if (vals.length === 0) return null;
    return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  };
  const tasks = sum(days, 'tasks');
  const workouts = sum(days, 'workouts');
  const habitDays = Number(data.habitDays) || 0;
  const habitPct =
    habitDays > 0 ? Math.min(100, Math.round((sum(days, 'habits') / habitDays) * 100)) : 0;
  const moodAvg = avg(days, 'mood');
  const energyAvg = avg(days, 'energy');
  const weightPoints = data.weights.map((w) => ({ date: w.date, value: w.weight }));

  return (
    <div className="view">
      <header className="view-head">
        <div>
          <h1 className="view-title">Progress</h1>
          <p className="view-sub">Small wins add up. Here is the last {range} days.</p>
        </div>
        <div className="segmented" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r}
              className={range === r ? 'on' : ''}
              onClick={() => setRange(r)}
              aria-pressed={range === r}
            >
              {r} days
            </button>
          ))}
        </div>
      </header>

      {error && <div className="alert">{error}</div>}

      <div className="stat-row">
        <div className="stat">
          <span className="stat-num">{tasks}</span>
          <span className="stat-label">Tasks done, {range} days</span>
        </div>
        <div className="stat">
          <span className="stat-num">{habitPct}%</span>
          <span className="stat-label">Habits kept, {range} days</span>
        </div>
        <div className="stat">
          <span className="stat-num">{workouts}</span>
          <span className="stat-label">Exercises logged, {range} days</span>
        </div>
        <div className="stat">
          <span className="stat-num">{Math.round(sum(days, 'volume')).toLocaleString()}</span>
          <span className="stat-label">Training volume, {range} days</span>
        </div>
      </div>

      <section className="card">
        <h2>Daily follow-through</h2>
        <div className="charts">
          <Bars data={days} valueKey="tasks" label="Tasks completed each day" color="var(--ink)" />
          <Bars data={days} valueKey="habits" label="Habits kept each day" color="var(--green)" />
          <Bars data={days} valueKey="volume" label="Training volume each day" color="#9aa39b" />
        </div>
      </section>

      <div className="grid-2">
        <section className="card">
          <h2>Body weight</h2>
          <TrendChart
            points={weightPoints}
            emptyText="Add your body weight in the Daily check-in on the Today page to see the trend here."
          />
        </section>

        <section className="card">
          <h2>How you felt</h2>
          {moodAvg === null && energyAvg === null ? (
            <p className="empty">
              Use the Daily check-in on the Today page to track mood and energy. Averages show up
              here once you log a few days.
            </p>
          ) : (
            <div className="row wrap">
              <div className="stat inline">
                <span className="stat-num">{moodAvg === null ? '—' : `${moodAvg}/5`}</span>
                <span className="stat-label">Average mood, {range} days</span>
              </div>
              <div className="stat inline">
                <span className="stat-num">{energyAvg === null ? '—' : `${energyAvg}/5`}</span>
                <span className="stat-label">Average energy, {range} days</span>
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="card">
        <h2>Exercise progress</h2>
        {data.exercises.length === 0 ? (
          <p className="empty">Log workouts to see your best lifts and progress here.</p>
        ) : (
          <>
            <label className="field narrow-field">
              <span>Exercise</span>
              <select value={exerciseName} onChange={(e) => setExerciseName(e.target.value)}>
                {data.exercises.map((e) => (
                  <option key={e.exercise} value={e.exercise}>
                    {e.exercise}
                  </option>
                ))}
              </select>
            </label>
            {history === null ? (
              <p className="empty">Loading chart...</p>
            ) : (
              <TrendChart
                points={history.map((p) => ({ date: p.date, value: p.weight }))}
                emptyText="No weighted sets logged for this exercise yet. Add a weight when you log it to see the chart."
              />
            )}
          </>
        )}
      </section>

      <section className="card">
        <h2>Exercise records</h2>
        <p className="hint">All-time bests. Change compares your latest weight with the first one you logged.</p>
        {data.exercises.length === 0 && (
          <p className="empty">Log workouts to see your best lifts here.</p>
        )}
        {data.exercises.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Exercise</th>
                  <th>Best weight</th>
                  <th>Last session</th>
                  <th>Change</th>
                  <th>Sessions</th>
                </tr>
              </thead>
              <tbody>
                {data.exercises.map((e) => {
                  const change =
                    e.first_weight && e.last?.weight
                      ? Math.round((e.last.weight - e.first_weight) * 10) / 10
                      : null;
                  return (
                    <tr key={e.exercise}>
                      <td data-label="Exercise">
                        <strong>{e.exercise}</strong>
                      </td>
                      <td data-label="Best weight">{e.best ? `${e.best} kg` : 'Bodyweight'}</td>
                      <td data-label="Last session">
                        {e.last
                          ? `${e.last.sets} × ${e.last.reps}${e.last.weight ? ` at ${e.last.weight} kg` : ''} on ${e.last.date.slice(5)}`
                          : '—'}
                      </td>
                      <td data-label="Change" className={change > 0 ? 'good' : ''}>
                        {change === null ? '—' : `${change > 0 ? '+' : ''}${change} kg`}
                      </td>
                      <td data-label="Sessions">{e.sessions}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
