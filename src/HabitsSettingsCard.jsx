import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import SettingsSection from './SettingsSection.jsx';

function blankRow(habit) {
  return {
    key: habit.key,
    label: habit.label,
    group: habit.group,
    hidden: Boolean(habit.hidden),
    locked: Boolean(habit.locked),
    ticks: Math.max(0, Number(habit.ticks) || 0),
    deletable: Boolean(habit.deletable),
  };
}

// Rename, reorder, hide and add daily habits. Ticks stay on the habit key, so
// a rename or a short break never removes old records. A habit the user added
// can be deleted, with a clear warning that its ticks go too.
export default function HabitsSettingsCard({ fold = false, open = false, onToggle }) {
  const [groups, setGroups] = useState([]);
  const [habits, setHabits] = useState(null);
  const [newLabel, setNewLabel] = useState('');
  const [newGroup, setNewGroup] = useState('morning');
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [confirmKey, setConfirmKey] = useState('');
  const [deleting, setDeleting] = useState(false);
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
    setConfirmKey('');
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
      setConfirmKey('');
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

  function askDelete(key) {
    setMessage('');
    setError('');
    setConfirmKey(key);
  }

  async function removeHabit(key) {
    if (deleting) return;
    setDeleting(true);
    setError('');
    setMessage('');
    try {
      const result = await api.del(`/habits/${encodeURIComponent(key)}`);
      setGroups(result.groups || []);
      // Keep unsaved edits and order on the other rows.
      setHabits((current) => current.filter((habit) => habit.key !== key));
      setConfirmKey('');
      setMessage('Habit deleted.');
    } catch (err) {
      setError(err.message);
      setConfirmKey('');
      // Pull the latest list so a stale row does not block the next save.
      try {
        apply(await api.get('/habits'));
      } catch {}
    } finally {
      setDeleting(false);
    }
  }

  function cancelDelete(key) {
    setConfirmKey('');
    // Put focus back on the row's Delete button after the warning closes.
    requestAnimationFrame(() => {
      const button = document.querySelector(`button[data-delete-key="${key}"]`);
      if (button) button.focus();
    });
  }

  function deleteWarning(habit) {
    const count = habit.ticks || 0;
    if (count === 0) {
      return 'This habit has no ticks yet. A backup from before the delete can still bring it back.';
    }
    return `This removes the habit and its ${count} ${
      count === 1 ? 'tick' : 'ticks'
    }. It will not count on past days any more. A backup from before the delete can still bring it back.`;
  }

  function deleteButton(habit) {
    return (
      <button
        type="button"
        className="btn ghost small habit-delete-btn"
        onClick={() => askDelete(habit.key)}
        disabled={saving || deleting}
        aria-label={`Delete ${habit.label}`}
        data-delete-key={habit.key}
      >
        Delete
      </button>
    );
  }

  function confirmBlock(habit) {
    const count = habit.ticks || 0;
    return (
      <li
        className="alert habit-confirm"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !deleting) {
            event.preventDefault();
            event.stopPropagation();
            cancelDelete(habit.key);
          }
        }}
      >
        <div className="habit-confirm-body" role="alert">
          <p className="habit-confirm-title">Delete “{habit.label}”?</p>
          <p className="habit-confirm-text">{deleteWarning(habit)}</p>
        </div>
        <div className="row wrap">
          <button
            type="button"
            className="btn danger small"
            onClick={() => removeHabit(habit.key)}
            disabled={deleting}
          >
            {deleting ? 'Deleting…' : count === 0 ? 'Delete habit' : 'Delete habit and its ticks'}
          </button>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => cancelDelete(habit.key)}
            disabled={deleting}
            autoFocus
          >
            Cancel
          </button>
        </div>
      </li>
    );
  }

  if (!habits) {
    return (
      <SettingsSection fold={fold} open={open} onToggle={onToggle} title="Habits">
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
      </SettingsSection>
    );
  }

  return (
    <SettingsSection
      fold={fold}
      open={open}
      onToggle={onToggle}
      title="Habits"
      summary={`${habits.length} ${habits.length === 1 ? 'habit' : 'habits'}`}
      className="habit-settings"
    >
      <h2>Habits</h2>
      {fold ? (
        <p className="muted">
          Rename, reorder, hide or add daily habits. Hidden habits keep their ticks.
        </p>
      ) : (
        <p className="muted">
          Rename, reorder, hide or add daily habits. You can delete a habit you added, but its
          ticks are removed too. Hidden habits keep their old ticks and stop counting until you
          show them again. Plan, Complete Task #1–#3 and Daily Photo stay fixed.
        </p>
      )}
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
                    <React.Fragment key={habit.key}>
                      <li className={`habit-row ${habit.locked ? 'is-locked' : ''}`}>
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
                              disabled={saving || deleting}
                            />
                            <select
                              value={habit.group}
                              onChange={(e) => patch(habit.key, { group: e.target.value })}
                              aria-label={`Group for ${habit.label || 'habit'}`}
                              disabled={saving || deleting}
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
                                disabled={saving || deleting || !canUp}
                                aria-label={`Move ${habit.label} up`}
                                title="Move up"
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="btn ghost small"
                                onClick={() => move(habit.key, 1)}
                                disabled={saving || deleting || !canDown}
                                aria-label={`Move ${habit.label} down`}
                                title="Move down"
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                className="btn ghost small"
                                onClick={() => patch(habit.key, { hidden: true })}
                                disabled={saving || deleting}
                                aria-label={`Hide ${habit.label}`}
                              >
                                Hide
                              </button>
                              {habit.deletable && deleteButton(habit)}
                            </div>
                          </>
                        )}
                      </li>
                      {confirmKey === habit.key && confirmBlock(habit)}
                    </React.Fragment>
                  );
                })}
              </ul>
              {hidden.length > 0 && (
                <ul className="habit-rows habit-hidden-rows" aria-label={`Hidden habits in ${group.label}`}>
                  {hidden.map((habit) => (
                    <React.Fragment key={habit.key}>
                      <li className="habit-row habit-row-hidden">
                        <span className="habit-name-fixed">{habit.label}</span>
                        <span className="muted small">Hidden</span>
                        <div className="habit-row-actions">
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => patch(habit.key, { hidden: false })}
                            disabled={saving || deleting}
                            aria-label={`Show ${habit.label}`}
                          >
                            Show
                          </button>
                          {habit.deletable && deleteButton(habit)}
                        </div>
                      </li>
                      {confirmKey === habit.key && confirmBlock(habit)}
                    </React.Fragment>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        <div className="row wrap">
          <button className="btn primary" type="submit" disabled={saving || deleting}>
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
          <button className="btn soft" type="submit" disabled={adding || deleting || !newLabel.trim()}>
            {adding ? 'Adding…' : 'Add habit'}
          </button>
        </div>
        <p className="hint">
          {fold ? 'A new habit starts today.' : 'A new habit starts today. It shows in the Tracker and the menu bar panel.'}
        </p>
      </form>
    </SettingsSection>
  );
}
