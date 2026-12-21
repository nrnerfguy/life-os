import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatLongDate, formatShortDate, timeZoneName } from '../api.js';
import Loading from '../Loading.jsx';
import ErrorCard from '../ErrorCard.jsx';
import Confetti, { useConfetti } from '../Confetti.jsx';
import TodoCard from '../TodoCard.jsx';
import CalendarCard from '../CalendarCard.jsx';
import NextUpCard from '../NextUpCard.jsx';
import WeeklyReviewCard from '../WeeklyReviewCard.jsx';

function greeting(hour) {
  if (typeof hour !== 'number' || Number.isNaN(hour)) return 'Hello';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function DayRing({ pct, done, total }) {
  const R = 50;
  const C = 2 * Math.PI * R;
  return (
    <div className="day-ring">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r={R} className="ring-track" />
        <circle
          cx="60"
          cy="60"
          r={R}
          className="ring-fill"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - pct / 100)}
          transform="rotate(-90 60 60)"
          style={{ '--ring-start': C }}
        />
      </svg>
      <div className="ring-label">
        <strong>{pct}%</strong>
        <span>{total ? `${done} of ${total} done` : 'No tasks yet'}</span>
      </div>
    </div>
  );
}

function CameraIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1.1-1.8h6.4L16.3 6h1.2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z" />
      <circle cx="12" cy="12.5" r="3.2" />
    </svg>
  );
}

export default function Today({ goTo, hosted = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [busySlot, setBusySlot] = useState(null);
  const [actionError, setActionError] = useState('');
  const [carrying, setCarrying] = useState(false);
  const [carryFlash, setCarryFlash] = useState('');
  const [nextUpVersion, setNextUpVersion] = useState(0);
  const [confetti, celebrate] = useConfetti();
  const loadId = useRef(0);
  const completeRef = useRef(null);
  const [popSlot, setPopSlot] = useState(null);
  const popTimer = useRef(null);

  const load = useCallback(
    async (quiet = false) => {
      const id = ++loadId.current;
      if (!quiet) setChecking(true);
      try {
        // The server picks today and the hour in this time zone, so it uses current rules.
        const res = await api.get(`/day?tz=${encodeURIComponent(timeZoneName())}`);
        if (id !== loadId.current) return;
        setData(res);
        setError('');
      } catch (err) {
        if (id === loadId.current && !quiet) setError(err.message);
      } finally {
        if (id === loadId.current) setChecking(false);
      }
    },
    []
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => () => clearTimeout(popTimer.current), []);

  // Looking for a photo again lets the reminder hide by itself after the Shortcut saves one.
  useEffect(() => {
    const timer = setInterval(() => load(true), 60000);
    const onFocus = () => load(true);
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  // One little burst when today reaches 100%, even if the last tick came from a photo.
  useEffect(() => {
    if (!data || !data.total) return;
    const complete = data.doneCount === data.total;
    if (completeRef.current === false && complete) celebrate();
    completeRef.current = complete;
  }, [data, celebrate]);

  async function carryTasks() {
    if (carrying) return;
    setActionError('');
    setCarryFlash('');
    setCarrying(true);
    try {
      const res = await api.post('/plans/carry', { tz: timeZoneName() });
      const titles = res.carried?.titles || [];
      await load(true);
      setCarryFlash(
        `Moved ${titles.length} unfinished ${titles.length === 1 ? 'task' : 'tasks'} from ${formatShortDate(res.carried.fromDate)}.`
      );
    } catch (err) {
      setActionError(err.message);
    } finally {
      setCarrying(false);
    }
  }

  async function togglePlanItem(slot) {
    setActionError('');
    setBusySlot(slot);
    const item = data?.plan.find((entry) => entry.slot === slot);
    const turningOn = Boolean(item && !item.done);
    try {
      await api.post('/tracker/toggle', {
        date: data.today,
        habit: `complete_${slot}`,
        tz: timeZoneName(),
      });
      await load(true);
      if (turningOn) {
        setPopSlot(slot);
        clearTimeout(popTimer.current);
        popTimer.current = setTimeout(() => setPopSlot(null), 700);
      }
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusySlot(null);
    }
  }

  if (!data) {
    if (error) {
      return (
        <ErrorCard title="Could not load today" message={error}>
          <button
            className="btn primary"
            onClick={() => {
              setError('');
              load();
            }}
          >
            Try again
          </button>
        </ErrorCard>
      );
    }
    return (
      <div className="view">
        <Loading hero />
      </div>
    );
  }

  const planItems = data.plan.filter((item) => item.title);
  const planDone = planItems.filter((item) => item.done).length;
  const pct = data.pct ?? 0;

  return (
    <div className="view">
      {error && <div className="alert">{error}</div>}
      <section className="hero">
        <div className="hero-top">
          <div>
            <p className="hero-greet">{greeting(data.hour)}</p>
            <h1 className="hero-date">{formatLongDate(data.today)}</h1>
          </div>
          <DayRing pct={pct} done={data.doneCount} total={data.total} />
        </div>
        <div className="hero-bottom">
          <div className="hero-stats">
            <span className="hero-stat">
              <b>
                {data.doneCount}/{data.total}
              </b>
              habits today
            </span>
            {planItems.length > 0 && (
              <span className="hero-stat">
                <b>
                  {planDone}/{planItems.length}
                </b>
                planned tasks done
              </span>
            )}
          </div>
          <div className="hero-controls">
            <button className="hero-btn" onClick={() => goTo('tracker')}>
              Open Tracker
            </button>
          </div>
        </div>
      </section>

      {actionError && <div className="alert">{actionError}</div>}

      <NextUpCard version={nextUpVersion} />

      {!hosted && !data.photo.done && (
        <section className="card photo-card">
          <div className="photo-icon">
            <CameraIcon />
          </div>
          <div className="photo-copy">
            <span className="eyebrow">Daily Photo</span>
            <h2>Take today&apos;s photo.</h2>
            <p className="muted">
              This reminder hides as soon as a photo taken today is in{' '}
              <code>{data.photo.folder}</code>.
            </p>
            {!data.photo.exists && (
              <p className="hint">That folder does not exist yet. Make the folder or check your Shortcut.</p>
            )}
          </div>
          <button className="btn ghost" onClick={() => load()} disabled={checking}>
            {checking ? 'Checking…' : 'Check again'}
          </button>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>Today&apos;s planned tasks</h2>
          {planItems.length > 0 && (
            <span className="hint">
              {planDone} of {planItems.length} done
            </span>
          )}
        </div>
        <p className="hint hide-mobile">Your plan for today, from the Tracker.</p>
        {planItems.length === 0 ? (
          <>
            <p className="empty">
              Nothing planned yet. Open the Tracker, click the Plan cell in today&apos;s column,
              and write your 3 things for today. They show up here right away.
            </p>
            <div>
              <button className="btn soft" onClick={() => goTo('tracker')}>
                Open Tracker
              </button>
            </div>
          </>
        ) : (
          <ul className="list todo-list">
            {planItems.map((item) => (
              <li
                key={item.slot}
                className={`list-item ${item.done ? 'done' : ''} ${
                  popSlot === item.slot ? 'just-done' : ''
                }`}
              >
                <label className="check">
                  <input
                    type="checkbox"
                    checked={item.done}
                    disabled={busySlot === item.slot}
                    onChange={() => togglePlanItem(item.slot)}
                  />
                  <span>{item.title}</span>
                </label>
                <span className="tag">Task #{item.slot}</span>
              </li>
            ))}
          </ul>
        )}
        {data.carry && data.carry.eligible > 0 && data.carry.openSlots > 0 && (
          <div className="row wrap carry-row">
            <button className="btn soft" onClick={carryTasks} disabled={carrying}>
              {carrying
                ? 'Moving…'
                : `Move ${data.carry.items.length} unfinished ${
                    data.carry.items.length === 1 ? 'task' : 'tasks'
                  } to today`}
            </button>
            <span className="hint">From {formatShortDate(data.carry.fromDate)}.</span>
          </div>
        )}
        {carryFlash && (
          <p className="ok" role="status">
            {carryFlash}
          </p>
        )}
      </section>

      <TodoCard onChange={() => setNextUpVersion((value) => value + 1)} />

      <WeeklyReviewCard
        today={data.today}
        refreshKey={`${data.today}|${data.doneCount}|${data.total}`}
      />

      {!hosted && <CalendarCard goTo={goTo} />}
      <Confetti burst={confetti} />
    </div>
  );
}
