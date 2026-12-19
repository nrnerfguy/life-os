import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  api,
  localDate,
  addDays,
  startOfWeek,
  formatShortDate,
  eventLocalDate,
  eventTime,
} from '../api.js';
import Loading from '../Loading.jsx';
import ErrorCard from '../ErrorCard.jsx';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export default function Week({ onOpenDay }) {
  const today = localDate();
  const [start, setStart] = useState(startOfWeek(today));
  const [data, setData] = useState(null);
  const [cal, setCal] = useState({ configured: false, events: [], error: null });
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState({});
  const loadId = useRef(0);
  // Always load the week that is on screen now, even from an older click handler.
  const startRef = useRef(start);
  startRef.current = start;

  const load = useCallback(async () => {
    const target = startRef.current;
    const id = ++loadId.current;
    try {
      const [week, calendar] = await Promise.all([
        api.get(`/week?start=${target}`),
        api.get('/calendar'),
      ]);
      if (id !== loadId.current) return; // A newer load started while this one ran.
      setData(week);
      setCal(calendar);
      setError('');
    } catch (err) {
      if (id === loadId.current) setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [start, load]);

  async function run(fn) {
    setError('');
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function addTask(date, e) {
    e.preventDefault();
    const title = (drafts[date] || '').trim();
    if (!title) return;
    await run(async () => {
      await api.post('/tasks', { title, date });
      setDrafts({ ...drafts, [date]: '' });
    });
  }

  const isThisWeek = start === startOfWeek(today);

  if (!data || data.start !== start) {
    if (error) {
      return (
        <ErrorCard title="Could not load this week" message={error}>
          <button
            className="btn primary"
            onClick={() => {
              setError('');
              load();
            }}
          >
            Try again
          </button>
          {!isThisWeek && (
            <button className="btn ghost" onClick={() => setStart(startOfWeek(today))}>
              Back to this week
            </button>
          )}
        </ErrorCard>
      );
    }
    return (
      <div className="view">
        <Loading />
      </div>
    );
  }

  const end = data.end;

  return (
    <div className="view">
      <header className="view-head">
        <div>
          <h1 className="view-title">Week</h1>
          <p className="view-sub">
            {formatShortDate(start)} to {formatShortDate(end)}. Plan tasks and see your events for
            each day.
          </p>
        </div>
        <div className="row tight">
          <button className="btn ghost" onClick={() => setStart(addDays(start, -7))} aria-label="Previous week">
            ←
          </button>
          <button className="btn ghost" onClick={() => setStart(startOfWeek(today))} disabled={isThisWeek}>
            This week
          </button>
          <button className="btn ghost" onClick={() => setStart(addDays(start, 7))} aria-label="Next week">
            →
          </button>
        </div>
      </header>

      {error && <div className="alert">{error}</div>}
      {cal.configured && cal.error && <div className="alert">{cal.error}</div>}

      <div className="week-grid">
        {data.days.map((day, i) => {
          const events = cal.events
            .filter((ev) => eventLocalDate(ev) === day.date)
            .sort((a, b) => String(a.start).localeCompare(String(b.start)));
          const done = day.tasks.filter((t) => t.done).length;
          const isToday = day.date === today;
          return (
            <section className={`card day-card ${isToday ? 'today' : ''}`} key={day.date}>
              <div className="day-head">
                <div>
                  <h2 className="day-name">{WEEKDAYS[i]}</h2>
                  <p className="hint">{formatShortDate(day.date)}</p>
                </div>
                {isToday && <span className="day-badge">Today</span>}
              </div>

              <ul className="list compact">
                {day.tasks.map((t) => (
                  <li key={t.id} className={`list-item ${t.done ? 'done' : ''}`}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={!!t.done}
                        onChange={() => run(() => api.patch(`/tasks/${t.id}`, { done: !t.done }))}
                      />
                      <span>{t.title}</span>
                    </label>
                    <button
                      className="icon-btn tiny"
                      onClick={() => run(() => api.del(`/tasks/${t.id}`))}
                      aria-label={`Delete task: ${t.title}`}
                    >
                      ×
                    </button>
                  </li>
                ))}
                {day.tasks.length === 0 && <li className="empty small-empty">No tasks yet.</li>}
              </ul>

              <form className="add-row small-add" onSubmit={(e) => addTask(day.date, e)}>
                <input
                  value={drafts[day.date] || ''}
                  onChange={(e) => setDrafts({ ...drafts, [day.date]: e.target.value })}
                  placeholder="Add a task"
                  aria-label={`Add a task for ${day.date}`}
                />
                <button className="btn soft small" type="submit" disabled={!(drafts[day.date] || '').trim()}>
                  Add
                </button>
              </form>

              {events.length > 0 && (
                <div className="day-events">
                  <h3 className="sub">Events</h3>
                  <ul className="list compact">
                    {events.map((ev, idx) => (
                      <li key={idx} className="list-item">
                        <span className="event-name">{ev.summary}</span>
                        <span className="tag">{eventTime(ev)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="day-foot">
                {(day.tasks.length > 0 || day.meals.length > 0 || day.workouts > 0) && (
                  <span className="hint">
                    {done}/{day.tasks.length} {day.tasks.length === 1 ? 'task' : 'tasks'},{' '}
                    {day.meals.length} {day.meals.length === 1 ? 'meal' : 'meals'}, {day.workouts}{' '}
                    {day.workouts === 1 ? 'exercise' : 'exercises'}
                  </span>
                )}
                <button className="btn ghost small" onClick={() => onOpenDay(day.date)}>
                  Open day
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
