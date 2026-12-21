import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatShortDate, timeZoneName } from './api.js';

export default function TodoCard({ onChange } = {}) {
  const [todos, setTodos] = useState(null);
  const [today, setToday] = useState('');
  const [newTodo, setNewTodo] = useState('');
  const [newDue, setNewDue] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [editDue, setEditDue] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [error, setError] = useState('');
  const [popId, setPopId] = useState(null);
  const popTimer = useRef(null);
  const loadId = useRef(0);

  function apply(res) {
    setTodos(res.todos);
    if (res.today) setToday(res.today);
  }

  const loadTodos = useCallback(async () => {
    const id = ++loadId.current;
    try {
      const res = await api.get(`/todos?tz=${encodeURIComponent(timeZoneName())}`);
      if (id !== loadId.current) return;
      apply(res);
      setError('');
    } catch (err) {
      if (id !== loadId.current) return;
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadTodos();
    return () => clearTimeout(popTimer.current);
  }, [loadTodos]);

  async function addTodo(e) {
    e.preventDefault();
    const text = newTodo.trim();
    if (!text || adding) return;
    setAdding(true);
    setError('');
    try {
      const res = await api.post('/todos', { text, due_date: newDue });
      apply(res);
      if (onChange) onChange();
      setNewTodo('');
      setNewDue('');
    } catch (err) {
      setError(err.message);
    } finally {
      setAdding(false);
    }
  }

  async function toggleTodo(id) {
    setError('');
    setBusyId(id);
    try {
      const res = await api.post(`/todos/${id}/toggle?tz=${encodeURIComponent(timeZoneName())}`, {});
      apply(res);
      if (onChange) onChange();
      const changed = res.todos.find((item) => item.id === id);
      if (changed && changed.done) {
        setPopId(id);
        clearTimeout(popTimer.current);
        popTimer.current = setTimeout(() => setPopId(null), 700);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId((current) => (current === id ? null : current));
    }
  }

  async function removeTodo(id) {
    setError('');
    setBusyId(id);
    try {
      const res = await api.del(`/todos/${id}?tz=${encodeURIComponent(timeZoneName())}`);
      apply(res);
      if (onChange) onChange();
      if (editingId === id) cancelEdit();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId((current) => (current === id ? null : current));
    }
  }

  function startEdit(item) {
    setError('');
    setEditingId(item.id);
    setEditText(item.text);
    setEditDue(item.due_date || '');
  }

  function cancelEdit() {
    setEditingId(null);
    setEditText('');
    setEditDue('');
  }

  async function saveEdit(e) {
    e.preventDefault();
    if (editSaving) return;
    const text = editText.trim();
    if (!text) {
      setError('Write a task first.');
      return;
    }
    setEditSaving(true);
    setError('');
    try {
      const res = await api.put(`/todos/${editingId}?tz=${encodeURIComponent(timeZoneName())}`, {
        text,
        due_date: editDue,
      });
      apply(res);
      if (onChange) onChange();
      cancelEdit();
    } catch (err) {
      setError(err.message);
    } finally {
      setEditSaving(false);
    }
  }

  const list = todos || [];
  const doneCount = list.filter((item) => item.done).length;
  const loading = todos === null && !error;

  return (
    <section className="card">
      <div className="card-head">
        <h2>To-do list</h2>
        {list.length > 0 && (
          <span className="hint">
            {doneCount} of {list.length} done
          </span>
        )}
      </div>
      <p className="hint hide-mobile">
        A general list for anything. It is separate from today&apos;s planned tasks and stays
        until you remove it.
      </p>
      <form className="add-row todo-add-row" onSubmit={addTodo}>
        <input
          className="grow"
          value={newTodo}
          onChange={(e) => setNewTodo(e.target.value)}
          placeholder="Add a to-do…"
          aria-label="New to-do"
          maxLength={300}
          disabled={adding || loading}
        />
        <input
          type="date"
          className="todo-due-input"
          value={newDue}
          onChange={(e) => setNewDue(e.target.value)}
          aria-label="Due date (optional)"
          title="Due date (optional)"
          disabled={adding || loading}
        />
        <button
          className="btn primary"
          type="submit"
          disabled={adding || loading || !newTodo.trim()}
        >
          {adding ? 'Adding…' : 'Add'}
        </button>
      </form>
      {error && (
        <div className="alert" role="alert">
          {error}
          {todos === null && (
            <>
              {' '}
              <button type="button" className="btn ghost small" onClick={loadTodos}>
                Try again
              </button>
            </>
          )}
        </div>
      )}
      {loading ? (
        <p className="hint">Loading to-dos…</p>
      ) : todos === null ? null : list.length === 0 ? (
        <p className="empty">No general to-dos yet. Add one above.</p>
      ) : (
        <ul className="list todo-list general-todos">
          {list.map((item) => {
            const overdue = item.due_date && !item.done && today && item.due_date < today;
            const editing = editingId === item.id;
            return (
              <li
                key={item.id}
                className={`list-item ${item.done ? 'done' : ''} ${
                  popId === item.id ? 'just-done' : ''
                } ${editing ? 'is-editing' : ''}`}
              >
                {editing ? (
                  <form
                    className="todo-edit-form"
                    onSubmit={saveEdit}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') cancelEdit();
                    }}
                  >
                    <input
                      className="grow"
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      maxLength={300}
                      aria-label="Edit to-do text"
                      autoFocus
                      disabled={editSaving}
                    />
                    <input
                      type="date"
                      className="todo-due-input"
                      value={editDue}
                      onChange={(e) => setEditDue(e.target.value)}
                      aria-label="Due date (optional)"
                      title="Due date (optional)"
                      disabled={editSaving}
                    />
                    <button
                      className="btn primary small"
                      type="submit"
                      disabled={editSaving || !editText.trim()}
                    >
                      {editSaving ? 'Saving…' : 'Save'}
                    </button>
                    <button
                      className="btn ghost small"
                      type="button"
                      onClick={cancelEdit}
                      disabled={editSaving}
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={item.done}
                        disabled={busyId === item.id}
                        onChange={() => toggleTodo(item.id)}
                      />
                      <span>{item.text}</span>
                    </label>
                    {item.due_date && (
                      <span className={`tag todo-due ${overdue ? 'overdue' : ''}`}>
                        Due {formatShortDate(item.due_date)}
                      </span>
                    )}
                    <div className="todo-actions">
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => startEdit(item)}
                        disabled={busyId === item.id}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Remove “${item.text}”`}
                        title="Remove"
                        onClick={() => removeTodo(item.id)}
                        disabled={busyId === item.id}
                      >
                        ×
                      </button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
