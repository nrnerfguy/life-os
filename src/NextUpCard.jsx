import React, { useEffect, useState } from 'react';
import { api, formatShortDate, timeZoneName } from './api.js';

function whenLabel(event, today) {
  if (event.date === today) {
    if (event.all_day) return 'Today · All day';
    if (event.continues_before) {
      return event.end_label ? `Today · Until ${event.end_label}` : 'Today';
    }
    if (event.ongoing) return event.end_label ? `Now · Until ${event.end_label}` : 'Now';
    return event.start_label ? `Today · ${event.start_label}` : 'Today';
  }
  const [y, m, d] = event.date.split('-').map(Number);
  const day = new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  if (event.all_day) return `${day} · All day`;
  return event.start_label ? `${day} · ${event.start_label}` : day;
}

// The next calendar event and any due or overdue to-dos. The card stays out
// of the way when there is nothing to show.
export default function NextUpCard({ version = 0 }) {
  const [data, setData] = useState(null);

  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const res = await api.get(`/next-up?tz=${encodeURIComponent(timeZoneName())}`);
        if (live) setData(res);
      } catch {
        // Keep the last list. The card must never break the Dashboard.
      }
    }
    load();
    const timer = setInterval(load, 60000);
    window.addEventListener('focus', load);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [version]);

  if (!data) return null;
  const event = data.event;
  const todos = data.todos || [];
  if (!event && todos.length === 0) return null;
  const shownTodos = todos.slice(0, 5);
  const extra = todos.length - shownTodos.length;

  return (
    <section className="card next-up-card">
      <div className="card-head">
        <h2>Next up</h2>
        <span className="hint">Your next calendar event and due to-dos</span>
      </div>
      <ul className="list next-up-list">
        {event && (
          <li className="list-item next-up-item">
            <span className="next-up-when">{whenLabel(event, data.today)}</span>
            {event.url ? (
              <a
                className="next-up-title"
                href={event.url}
                target="_blank"
                rel="noreferrer"
                title={event.title}
              >
                {event.title}
              </a>
            ) : (
              <span className="next-up-title" title={event.title}>
                {event.title}
              </span>
            )}
            {event.location && (
              <span className="next-up-loc" title={event.location}>
                {event.location}
              </span>
            )}
          </li>
        )}
        {shownTodos.map((todo) => (
          <li className="list-item next-up-item" key={todo.id}>
            <span className={`tag todo-due next-up-due ${todo.overdue ? 'overdue' : ''}`}>
              {todo.overdue ? `Overdue · ${formatShortDate(todo.due_date)}` : 'Due today'}
            </span>
            <span className="next-up-title" title={todo.text}>
              {todo.text}
            </span>
          </li>
        ))}
      </ul>
      {extra > 0 && (
        <p className="hint">
          And {extra} more due {extra === 1 ? 'task' : 'tasks'} in your to-do list.
        </p>
      )}
    </section>
  );
}
