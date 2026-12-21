import React, { useEffect, useState } from 'react';
import { api } from './api.js';

function blankRow(habit) {
  return {
    key: habit.key,
    label: habit.label,
    group: habit.group,
    hidden: Boolean(habit.hidden),
    locked: Boolean(habit.locked),
  };
}

// Rename, reorder, hide and add daily habits. Ticks stay on the habit key, so
// a rename or a short break never removes old records.
export default function HabitsSettingsCard() {
  const [groups, setGroups] = useState([]);
  const [habits, setHabits] = useState(null);
  const [newLabel, setNewLabel] = useState('');
  const [newGroup, setNewGroup] = useState('morning');
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  function apply(result) {
    setGroups(result.groups || []);
    setHabits((result.habits || []).map(blankRow));
  }

  async function load() {
    try {
      apply(await api.get('/habits'));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function patch(key, change) {
    setMessage('');
    setHabits((current) =>
      current.map((habit) => (habit.key === key ? { ...habit, ...change } : habit))
    );
  }

  // Swap a habit with its neighbor in the same group. Hidden habits keep their
  // place, so showing a hidden habit later brings it back where it was.
  function move(key, delta) {
    if (!habits) return;
    const target = habits.find((habit) => habit.key === key);
    if (!target || target.locked || target.hidden) return;
    const visible = habits.filter(
      (habit) => habit.group === target.group && !habit.hidden
    );
    const at = visible.findIndex((habit) => habit.key === key);
    const neighbor = visible[at + delta];
    // Fixed habits keep their place, so a normal habit cannot jump past them.
    if (!neighbor || neighbor.locked) return;
    setMessage('');
    setHabits((current) => {
      const next = [...current];
      const from = next.findIndex((habit) => habit.key === key);
      const to = next.findIndex((habit) => habit.key === neighbor.key);
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }

  async function save(e) {
    e.preventDefault();
    if (!habits || saving) return;
    if (habits.some((habit) => !habit.locked && !habit.label.trim())) {
      setError('Each habit needs a name.');
      setMessage('');
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const result = await api.put('/habits', {
        habits: habits.map(({ key, label, group, hidden }) => ({ key, label, group, hidden })),
      });
      apply(result);
      setMessage('Habits saved.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function add(e) {
    e.preventDefault();
    const label = newLabel.trim();
    if (!label || adding) return;
    setAdding(true);
    setError('');
    setMessage('');
    try {
      const result = await api.post('/habits', { label, group: newGroup });
      setGroups(result.groups || []);
      // Keep unsaved names, groups, hidden marks and order; add only new rows.
      setHabits((current) => {
        const serverHabits = result.habits || [];
        const drafts = new Map(current.map((habit) => [habit.key, habit]));
        const serverKeys = new Set(serverHabits.map((habit) => habit.key));
        const kept = current.filter((habit) => serverKeys.has(habit.key));
        const added = serverHabits
          .filter((habit) => !drafts.has(habit.key))
          .map(blankRow);
        return [...kept, ...added];
      });
      setNewLabel('');
      setMessage(`Added “${label}”.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setAdding(false);
    }
  }

  if (!habits) {
    return (
      <section className="card">
        <h2>Habits</h2>
        {error ? (
          <div className="alert" role="alert">
            {error}{' '}
            <button type="button" className="btn ghost small" onClick={load}>
              Try again
            </button>
          </div>
        ) : (
          <p className="hint">Loading habits…</p>
        )}
      </section>
    );
  }

  return (
    <section className="card habit-settings">
      <h2>Habits</h2>
      <p className="muted">
        Rename, reorder, hide or add daily habits. Hidden habits keep their old ticks and stop
        counting until you show them again. Plan, Complete Task #1–#3 and Daily Photo stay fixed.
      </p>
      <form className="stack-form" onSubmit={save}>
        {groups.map((group) => {
          const visible = habits.filter((habit) => habit.group === group.key && !habit.hidden);
          const hidden = habits.filter((habit) => habit.group === group.key && habit.hidden);
          return (
            <div className="habit-group" key={group.key}>
              <h3 className="sub">{group.label}</h3>
              <ul className="habit-rows">
                {visible.map((habit, index) => {
                  const prev = visible[index - 1];
                  const next = visible[index + 1];
                  const canUp = !habit.locked && Boolean(prev) && !prev.locked;
                  const canDown = !habit.locked && Boolean(next) && !next.locked;
                  return (
                  <li className={`habit-row ${habit.locked ? 'is-locked' : ''}`} key={habit.key}>
                    {habit.locked ? (
                      <>
                        <span className="habit-name-fixed">{habit.label}</span>
                        <span className="tag">Fixed</span>
                      </>
                    ) : (
                      <>
                        <input
                          value={habit.label}
                          maxLength={60}
                          onChange={(e) => patch(habit.key, { label: e.target.value })}
                          aria-label={`Name for ${habit.label || 'habit'}`}
                          disabled={saving}
                        />
                        <select
                          value={habit.group}
                          onChange={(e) => patch(habit.key, { group: e.target.value })}
                          aria-label={`Group for ${habit.label || 'habit'}`}
                          disabled={saving}
                        >
                          {groups.map((option) => (
                            <option key={option.key} value={option.key}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        <div className="habit-row-actions">
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => move(habit.key, -1)}
                            disabled={saving || !canUp}
                            aria-label={`Move ${habit.label} up`}
                            title="Move up"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => move(habit.key, 1)}
                            disabled={saving || !canDown}
                            aria-label={`Move ${habit.label} down`}
                            title="Move down"
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => patch(habit.key, { hidden: true })}
                            disabled={saving}
                            aria-label={`Hide ${habit.label}`}
                          >
                            Hide
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                  );
                })}
              </ul>
              {hidden.length > 0 && (
                <ul className="habit-rows habit-hidden-rows" aria-label={`Hidden habits in ${group.label}`}>
                  {hidden.map((habit) => (
                    <li className="habit-row habit-row-hidden" key={habit.key}>
                      <span className="habit-name-fixed">{habit.label}</span>
                      <span className="muted small">Hidden</span>
                      <div className="habit-row-actions">
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() => patch(habit.key, { hidden: false })}
                          disabled={saving}
                          aria-label={`Show ${habit.label}`}
                        >
                          Show
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        <div className="row wrap">
          <button className="btn primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save habits'}
          </button>
          {message && (
            <span className="ok" role="status">
              {message}
            </span>
          )}
        </div>
      </form>
      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}
      <form className="stack-form habit-add-form" onSubmit={add}>
        <h3 className="sub">Add a habit</h3>
        <div className="row wrap">
          <input
            className="grow"
            value={newLabel}
            maxLength={60}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="New habit name"
            aria-label="New habit name"
            disabled={adding}
          />
          <select
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
            aria-label="Group for the new habit"
            disabled={adding}
          >
            {groups.map((group) => (
              <option key={group.key} value={group.key}>
                {group.label}
              </option>
            ))}
          </select>
          <button className="btn soft" type="submit" disabled={adding || !newLabel.trim()}>
            {adding ? 'Adding…' : 'Add habit'}
          </button>
        </div>
        <p className="hint">A new habit starts today. It shows in the Tracker and the menu bar panel.</p>
      </form>
    </section>
  );
}
