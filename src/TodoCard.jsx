import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

export default function TodoCard() {
  const [todos, setTodos] = useState(null);
  const [newTodo, setNewTodo] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');
  const [popId, setPopId] = useState(null);
  const popTimer = useRef(null);
  const loadId = useRef(0);

  const loadTodos = useCallback(async () => {
    const id = ++loadId.current;
    try {
      const res = await api.get('/todos');
      if (id !== loadId.current) return;
      setTodos(res.todos);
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
      const res = await api.post('/todos', { text });
      setTodos(res.todos);
      setNewTodo('');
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
      const res = await api.post(`/todos/${id}/toggle`, {});
      setTodos(res.todos);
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
      const res = await api.del(`/todos/${id}`);
      setTodos(res.todos);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId((current) => (current === id ? null : current));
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
      <p className="hint">
        A general list for anything. It is separate from today&apos;s planned tasks and stays
        until you remove it.
      </p>
      <form className="add-row" onSubmit={addTodo}>
        <input
          className="grow"
          value={newTodo}
          onChange={(e) => setNewTodo(e.target.value)}
          placeholder="Add a to-do…"
          aria-label="New to-do"
          maxLength={300}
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
          {list.map((item) => (
            <li
              key={item.id}
              className={`list-item ${item.done ? 'done' : ''} ${
                popId === item.id ? 'just-done' : ''
              }`}
            >
              <label className="check">
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={busyId === item.id}
                  onChange={() => toggleTodo(item.id)}
                />
                <span>{item.text}</span>
              </label>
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
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
