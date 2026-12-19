import React, { useEffect, useState } from 'react';
import { api, formatShortDate } from '../api.js';
import Loading from '../Loading.jsx';

const emptyGoal = { title: '', description: '', target_date: '' };

function daysUntil(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86400000);
}

function dueText(dateStr) {
  if (!dateStr) return 'No deadline';
  const diff = daysUntil(dateStr);
  if (diff === 0) return `Due today, ${formatShortDate(dateStr)}`;
  if (diff === 1) return `Due tomorrow, ${formatShortDate(dateStr)}`;
  if (diff > 1) return `Due ${formatShortDate(dateStr)}, ${diff} days left`;
  if (diff === -1) return `Was due yesterday, ${formatShortDate(dateStr)}`;
  return `Was due ${formatShortDate(dateStr)}, ${Math.abs(diff)} days ago`;
}

export default function Goals() {
  const [goals, setGoals] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState(emptyGoal);
  const [msDrafts, setMsDrafts] = useState({});

  async function load() {
    try {
      setGoals(await api.get('/goals'));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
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

  async function addGoal(e) {
    e.preventDefault();
    if (!form.title.trim()) return;
    await run(async () => {
      await api.post('/goals', form);
      setForm(emptyGoal);
    });
  }

  async function addMilestone(goalId, e) {
    e.preventDefault();
    const title = (msDrafts[goalId] || '').trim();
    if (!title) return;
    await run(async () => {
      await api.post(`/goals/${goalId}/milestones`, { title });
      setMsDrafts({ ...msDrafts, [goalId]: '' });
    });
  }

  if (!goals) {
    return (
      <div className="view">
        {error ? <div className="alert">{error}</div> : <Loading />}
      </div>
    );
  }

  const active = goals.filter((g) => g.status === 'active');
  const done = goals.filter((g) => g.status === 'done');

  function renderGoal(g) {
    const total = g.milestones.length;
    const finished = g.milestones.filter((m) => m.done).length;
    const pct = total > 0 ? Math.round((finished / total) * 100) : 0;
    return (
      <article className={`card goal-card ${g.status === 'done' ? 'goal-done' : ''}`} key={g.id}>
        <div className="card-head">
          <div>
            <h2>{g.title}</h2>
            <p className="hint">{g.status === 'done' ? 'Completed' : dueText(g.target_date)}</p>
          </div>
          <div className="row tight">
            <button
              className="btn soft small"
              onClick={() =>
                run(() =>
                  api.patch(`/goals/${g.id}`, { status: g.status === 'done' ? 'active' : 'done' })
                )
              }
            >
              {g.status === 'done' ? 'Reopen' : 'Mark done'}
            </button>
            <button
              className="icon-btn"
              onClick={() => {
                if (window.confirm(`Delete the goal "${g.title}" and its milestones?`)) {
                  run(() => api.del(`/goals/${g.id}`));
                }
              }}
              aria-label={`Delete goal: ${g.title}`}
            >
              ×
            </button>
          </div>
        </div>

        {g.description && <p className="goal-desc">{g.description}</p>}

        {(g.status === 'active' || total > 0) && (
          <div>
            <div className="progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin="0" aria-valuemax="100">
              <div className="progress-fill" style={{ width: `${pct}%` }} />
            </div>
            <p className="hint progress-note">
              {total > 0
                ? `${finished} of ${total} ${total === 1 ? 'milestone' : 'milestones'} done (${pct}%)`
                : 'No milestones yet. Add steps to break this goal down.'}
            </p>
          </div>
        )}

        <ul className="list">
          {g.milestones.map((m) => (
            <li key={m.id} className={`list-item ${m.done ? 'done' : ''}`}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!m.done}
                  onChange={() => run(() => api.patch(`/milestones/${m.id}`, { done: !m.done }))}
                />
                <span>{m.title}</span>
              </label>
              <button
                className="icon-btn"
                onClick={() => run(() => api.del(`/milestones/${m.id}`))}
                aria-label={`Delete milestone: ${m.title}`}
              >
                ×
              </button>
            </li>
          ))}
        </ul>

        {g.status === 'active' && (
          <form className="add-row" onSubmit={(e) => addMilestone(g.id, e)}>
            <input
              value={msDrafts[g.id] || ''}
              onChange={(e) => setMsDrafts({ ...msDrafts, [g.id]: e.target.value })}
              placeholder="Add a milestone"
              aria-label={`Add a milestone for ${g.title}`}
            />
            <button className="btn soft" type="submit" disabled={!(msDrafts[g.id] || '').trim()}>
              Add step
            </button>
          </form>
        )}
      </article>
    );
  }

  return (
    <div className="view">
      <header className="view-head">
        <div>
          <h1 className="view-title">Goals</h1>
          <p className="view-sub">Set a target, break it into milestones, and watch the bar fill.</p>
        </div>
      </header>

      {error && <div className="alert">{error}</div>}

      <section className="card">
        <h2>New goal</h2>
        <form className="goal-form" onSubmit={addGoal}>
          <label className="field grow">
            <span>Title</span>
            <input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="e.g. Bench press 80 kg"
            />
          </label>
          <label className="field">
            <span>Target date</span>
            <input
              type="date"
              value={form.target_date}
              onChange={(e) => setForm({ ...form, target_date: e.target.value })}
            />
          </label>
          <label className="field grow">
            <span>Why it matters</span>
            <input
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Optional note"
            />
          </label>
          <button className="btn primary" type="submit" disabled={!form.title.trim()}>
            Add goal
          </button>
        </form>
      </section>

      {goals.length === 0 && (
        <div className="card empty-card">
          <p>No goals yet. Add your first goal above, then break it into a few milestones.</p>
        </div>
      )}

      {active.length > 0 && (
        <div className="goal-list">
          <h2 className="section-title">In progress</h2>
          {active.map(renderGoal)}
        </div>
      )}

      {done.length > 0 && (
        <div className="goal-list">
          <h2 className="section-title">Completed</h2>
          {done.map(renderGoal)}
        </div>
      )}
    </div>
  );
}
