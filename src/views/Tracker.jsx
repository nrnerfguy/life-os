import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, formatLongDate, formatShortDate, timeZoneName } from '../api.js';
import { watchDayChange } from '../dayWatch.js';
import Loading from '../Loading.jsx';
import ErrorCard from '../ErrorCard.jsx';
import Confetti, { useConfetti } from '../Confetti.jsx';
import { IconNote } from '../icons.jsx';

const RANGES = [7, 30, 90];
const WEEKDAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
// The phone web app only: touch screens up to 960 px wide, so the Mac app never matches.
const PHONE_QUERY = '(pointer: coarse) and (max-width: 960px)';

function phoneNow() {
  try {
    return window.matchMedia(PHONE_QUERY).matches;
  } catch {
    return false;
  }
}

function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function lastDayOfMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function shiftDate(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function weekdayLetter(date) {
  const [y, m, d] = date.split('-').map(Number);
  return WEEKDAY_LETTERS[new Date(y, m - 1, d).getDay()];
}

function dayNum(date) {
  return Number(date.slice(8, 10));
}

function metaRating(meta) {
  return meta && meta.rating != null ? meta.rating : null;
}

function metaNote(meta) {
  return meta ? (meta.note || '').trim() : '';
}

function noteLabel(date, meta) {
  const rating = metaRating(meta);
  const note = metaNote(meta);
  const ratingText = rating != null ? `Rated ${rating} of 10` : 'No rating';
  const noteText = note
    ? `Note: ${note.length > 160 ? `${note.slice(0, 160)}…` : note}`
    : 'No note';
  const end = /[.!?…]$/.test(noteText) ? '' : '.';
  return `${formatLongDate(date)}. ${ratingText}. ${noteText}${end}`;
}

function PctBars({ days }) {
  const dense = days.length > 45;
  return (
    <div>
      <div
        className="bars pct-bars"
        style={{ gap: dense ? 1 : undefined }}
        role="img"
        aria-label="Daily completion percentage"
      >
        {days.map((day) => {
          const tip = `${formatShortDate(day.date)}: ${day.pct}% (${day.done} of ${day.total})${day.rating ? ` · rated ${day.rating}/10` : ''}`;
          return (
            <div className="bar-col" key={day.date} title={tip}>
              <div
                className="bar"
                style={{
                  height: `${day.pct}%`,
                  background: day.pct > 0 ? 'var(--green)' : undefined,
                }}
              />
            </div>
          );
        })}
      </div>
      <div className="bar-axis">
        <span>{formatShortDate(days[0].date)}</span>
        <span>{formatShortDate(days[days.length - 1].date)}</span>
      </div>
    </div>
  );
}

export default function Tracker({ hosted = false }) {
  // The server sends today and the current month, so old time zone data in
  // the desktop window cannot pick the wrong day.
  const [month, setMonth] = useState('');
  const [selected, setSelected] = useState('');
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState('');
  const [confetti, celebrate] = useConfetti();

  const [planEditor, setPlanEditor] = useState(null);
  const [planError, setPlanError] = useState('');
  const [planSaving, setPlanSaving] = useState(false);

  const [rating, setRating] = useState(null);
  const [note, setNote] = useState('');
  const [metaDirty, setMetaDirty] = useState(false);
  const [metaSaving, setMetaSaving] = useState(false);
  const [metaFlash, setMetaFlash] = useState('');
  const metaKeyRef = useRef('');
  // Async tracker replies check the latest drafts and editor state.
  const metaDirtyRef = useRef(false);
  const planEditorRef = useRef(null);
  metaDirtyRef.current = metaDirty;
  planEditorRef.current = planEditor;
  const completeRef = useRef(new Map());
  const [noteTip, setNoteTip] = useState(null);
  const tipTimerRef = useRef(null);
  const tipHoverRef = useRef(false);
  const noteTipOpen = Boolean(noteTip);
  const [popped, setPopped] = useState('');
  const popRef = useRef(null);
  const popTimerRef = useRef(null);
  const planFormRef = useRef(null);
  const errorRef = useRef(null);

  const [range, setRange] = useState(30);
  const [progress, setProgress] = useState(null);
  const [progressError, setProgressError] = useState('');
  // Match the phone web app, never the Mac app.
  const [isPhone, setIsPhone] = useState(phoneNow);
  const [progressOpen, setProgressOpen] = useState(() => !phoneNow());

  // Show a failed action near the user, not at the top of a long page.
  useEffect(() => {
    if (!error || !isPhone) return;
    const alert = errorRef.current;
    if (alert && typeof alert.scrollIntoView === 'function') {
      alert.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [error, isPhone]);

  // Bring the plan editor into view when it opens from a scrolled list.
  const planEditorDate = planEditor?.date || '';
  useEffect(() => {
    if (!isPhone || !planEditorDate) return undefined;
    const form = planFormRef.current;
    if (!form) return undefined;
    const frame = requestAnimationFrame(() => {
      const rect = form.getBoundingClientRect();
      if (rect.top < 8 || rect.bottom > window.innerHeight - 8) {
        form.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [isPhone, planEditorDate]);

  // Keep the phone layout in step if the screen turns or changes width.
  useEffect(() => {
    let mq;
    try {
      mq = window.matchMedia(PHONE_QUERY);
    } catch {
      return undefined;
    }
    const onChange = () => {
      const phone = mq.matches;
      setIsPhone(phone);
      setProgressOpen(!phone);
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else if (mq.removeListener) mq.removeListener(onChange);
    };
  }, []);
  const loadedKeyRef = useRef('');
  const todayRef = useRef('');

  useEffect(() => {
    const key = `${month}|${version}`;
    // The first load sets the month; do not fetch that same month again.
    if (month && loadedKeyRef.current === key) return undefined;
    let live = true;
    setLoadError('');
    const monthQuery = month ? `month=${encodeURIComponent(month)}&` : '';
    const tz = encodeURIComponent(timeZoneName());
    api
      .get(`/tracker?${monthQuery}tz=${tz}`)
      .then((res) => {
        if (!live) return;
        const prevToday = todayRef.current;
        if (res.today) todayRef.current = res.today;
        setData(res);
        loadedKeyRef.current = `${res.month}|${version}`;
        setLoadError('');
        if (!month) {
          setMonth(res.month);
          setSelected((current) => current || res.today);
          return;
        }
        if (!prevToday || !res.today || prevToday === res.today) return;
        // The server moved to a new day. Update the today marker and limits,
        // but keep unsaved edits and days the user picked.
        const oldMonth = prevToday.slice(0, 7);
        if (month !== oldMonth) return;
        const newMonth = res.today.slice(0, 7);
        if (newMonth !== month) {
          // The page showed the current month. Follow it into the new month.
          if (metaDirtyRef.current || planEditorRef.current) return;
          setMonth(newMonth);
          setSelected(res.today);
          closeNoteTip();
          setError('');
          return;
        }
        if (!metaDirtyRef.current && !planEditorRef.current) {
          setSelected((current) => (current === prevToday ? res.today : current));
        }
      })
      .catch((err) => {
        if (live) setLoadError(err.message);
      });
    return () => {
      live = false;
    };
  }, [month, version]);

  useEffect(() => {
    let live = true;
    api
      .get(`/habit-progress?days=${range}&tz=${encodeURIComponent(timeZoneName())}`)
      .then((res) => {
        if (!live) return;
        setProgress(res);
        setProgressError('');
      })
      .catch((err) => {
        if (live) setProgressError(err.message);
      });
    return () => {
      live = false;
    };
  }, [range, version]);

  // Refresh after midnight so the today marker and future-day limits stay current.
  useEffect(
    () =>
      watchDayChange(
        () => todayRef.current,
        () => setVersion((v) => v + 1)
      ),
    []
  );

  // Load the rating and note for the selected day. Drafts stay put when other
  // parts of the grid reload for the same day.
  useEffect(() => {
    if (!data || data.month !== month) return;
    const key = `${month}|${selected || ''}`;
    if (metaKeyRef.current === key) return;
    metaKeyRef.current = key;
    setMetaFlash('');
    setMetaDirty(false);
    if (!selected) {
      setRating(null);
      setNote('');
      return;
    }
    const meta = data.meta[selected] || { rating: null, note: '' };
    setRating(meta.rating ?? null);
    setNote(meta.note || '');
  }, [data, month, selected]);

  // Confetti once when a day reaches 100%; the first load stays quiet.
  useEffect(() => {
    if (!data || !Array.isArray(data.days)) return;
    const prev = completeRef.current;
    const next = new Map();
    let newlyComplete = false;
    for (const date of data.days) {
      if (date > data.today) continue;
      const complete = (data.done[date]?.length || 0) === data.total;
      next.set(date, complete);
      if (complete && prev.get(date) === false) newlyComplete = true;
    }
    completeRef.current = next;
    if (newlyComplete) celebrate();
  }, [data, celebrate]);

  // Pop a habit cell once the new tick arrives. Loads and month changes stay still.
  useEffect(() => {
    if (!data || !popRef.current) return;
    const [date, habit] = popRef.current.split('|');
    if (data.month !== date.slice(0, 7)) {
      popRef.current = null;
      return;
    }
    if (!data.done[date]?.includes(habit)) return;
    popRef.current = null;
    setPopped(`${date}|${habit}`);
    clearTimeout(popTimerRef.current);
    popTimerRef.current = setTimeout(() => setPopped(''), 520);
  }, [data]);

  // Hide the note popover when the page or grid moves, or on a press outside it.
  // Scrolling inside the popover itself does not close it.
  useEffect(() => {
    if (!noteTipOpen) return undefined;
    const hide = (event) => {
      const target = event?.target;
      if (target && typeof target.closest === 'function') {
        if (target.closest('.t-note-tip')) return;
        if (event.type === 'pointerdown' && target.closest('.t-note-btn')) return;
      }
      clearTipTimer();
      tipHoverRef.current = false;
      setNoteTip(null);
    };
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    document.addEventListener('pointerdown', hide, true);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      document.removeEventListener('pointerdown', hide, true);
    };
  }, [noteTipOpen]);

  useEffect(
    () => () => {
      clearTipTimer();
      clearTimeout(popTimerRef.current);
    },
    []
  );

  const doneLookup = useMemo(() => {
    if (!data) return new Map();
    return new Map(Object.entries(data.done).map(([date, keys]) => [date, new Set(keys)]));
  }, [data]);

  const groups = useMemo(() => {
    if (!data) return [];
    return data.groups.map((group) => ({
      ...group,
      habits: data.habits.filter((habit) => habit.group === group.key),
    }));
  }, [data]);

  if (!data || data.month !== month) {
    if (loadError) {
      return (
        <ErrorCard title="Could not load the tracker" message={loadError}>
          <button className="btn primary" onClick={() => setVersion((v) => v + 1)}>
            Try again
          </button>
        </ErrorCard>
      );
    }
    return (
      <div className="view">
        <Loading />
      </div>
    );
  }

  const today = data.today;
  const currentMonth = today.slice(0, 7);

  function goMonth(delta) {
    const next = shiftMonth(month, delta);
    if (next > currentMonth) return;
    setLoadError('');
    setMonth(next);
    setSelected(next === currentMonth ? today : isPhone ? lastDayOfMonth(next) : null);
    setPlanEditor(null);
    closeNoteTip();
    setError('');
  }

  function goThisMonth() {
    setLoadError('');
    setMonth(currentMonth);
    setSelected(today);
    setPlanEditor(null);
    closeNoteTip();
    setError('');
  }

  function selectDay(date) {
    if (date > today) return;
    setSelected(date);
    if (planEditor && planEditor.date !== date) setPlanEditor(null);
  }

  // Phone day arrows: move one day at a time and load the month when needed.
  function stepDay(delta) {
    const next = shiftDate(selected || today, delta);
    if (next > today) return;
    setSelected(next);
    if (planEditor && planEditor.date !== next) setPlanEditor(null);
    closeNoteTip();
    setError('');
    setLoadError('');
    const nextMonth = next.slice(0, 7);
    if (nextMonth !== month) setMonth(nextMonth);
  }

  function backToToday() {
    setSelected(today);
    if (planEditor && planEditor.date !== today) setPlanEditor(null);
    closeNoteTip();
    setError('');
    setLoadError('');
    if (month !== currentMonth) setMonth(currentMonth);
  }

  function clearTipTimer() {
    if (tipTimerRef.current) {
      clearTimeout(tipTimerRef.current);
      tipTimerRef.current = null;
    }
  }

  // Place the note popover on the roomier side, kept inside the window edges.
  function showNoteTip(event, date) {
    clearTipTimer();
    tipHoverRef.current = false;
    const rect = event.currentTarget.getBoundingClientRect();
    const width = Math.min(276, window.innerWidth - 24);
    const half = width / 2;
    const center = rect.left + rect.width / 2;
    const left = Math.max(12 + half, Math.min(center, window.innerWidth - 12 - half));
    // The date and rating stay fixed, so leave room for them and the padding.
    const spaceAbove = rect.top - 12;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    let above = spaceAbove >= spaceBelow;
    if (spaceAbove >= 312) above = true;
    else if (spaceBelow >= 312) above = false;
    const bodyMax = Math.max(60, Math.min(260, (above ? spaceAbove : spaceBelow) - 48));
    setNoteTip({
      date,
      left,
      top: above ? rect.top - 9 : rect.bottom + 9,
      above,
      width,
      shift: center - left,
      bodyMax,
    });
  }

  function hideNoteTip(date) {
    clearTipTimer();
    tipHoverRef.current = false;
    setNoteTip((current) => (current && current.date === date ? null : current));
  }

  // Give the pointer a moment to move from the icon onto the popover.
  function delayHideNoteTip(date) {
    clearTipTimer();
    tipTimerRef.current = setTimeout(() => {
      tipTimerRef.current = null;
      if (!tipHoverRef.current) hideNoteTip(date);
    }, 200);
  }

  function closeNoteTip() {
    clearTipTimer();
    tipHoverRef.current = false;
    setNoteTip(null);
  }

  // Show the new tick at once, then let the fresh server data confirm it.
  function applyLocalToggle(date, key, nextDone) {
    setData((current) => {
      if (!current) return current;
      const list = current.done[date] || [];
      const has = list.includes(key);
      if (has === nextDone) return current;
      const doneList = nextDone ? [...list, key] : list.filter((item) => item !== key);
      const pct = { ...current.pct };
      if (current.total) pct[date] = Math.round((doneList.length / current.total) * 100);
      return { ...current, done: { ...current.done, [date]: doneList }, pct };
    });
  }

  async function toggle(date, key) {
    setError('');
    setBusy(`${date}|${key}`);
    const cellKey = `${date}|${key}`;
    const turningOn = !doneLookup.get(date)?.has(key);
    if (turningOn) popRef.current = cellKey;
    else if (popRef.current === cellKey) popRef.current = null;
    // The Mac app keeps its old flow: wait for the server reply, then refresh.
    if (isPhone) applyLocalToggle(date, key, turningOn);
    try {
      await api.post('/tracker/toggle', { date, habit: key, tz: timeZoneName() });
      setVersion((v) => v + 1);
    } catch (err) {
      if (isPhone) {
        applyLocalToggle(date, key, !turningOn);
        setPopped((current) => (current === cellKey ? '' : current));
      }
      if (popRef.current === cellKey) popRef.current = null;
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  function openPlan(date) {
    if (date > today) return;
    const existing = data.plans[date] || [];
    const items = [1, 2, 3].map((slot) => existing.find((item) => item.slot === slot)?.title || '');
    setSelected(date);
    setPlanError('');
    setPlanEditor({ date, items });
  }

  async function savePlan(e) {
    e.preventDefault();
    if (!planEditor) return;
    setPlanSaving(true);
    setPlanError('');
    try {
      await api.put('/plans', { date: planEditor.date, items: planEditor.items, tz: timeZoneName() });
      setPlanEditor(null);
      setVersion((v) => v + 1);
    } catch (err) {
      setPlanError(err.message);
    } finally {
      setPlanSaving(false);
    }
  }

  async function saveMeta(e) {
    e.preventDefault();
    if (!selected) return;
    setMetaSaving(true);
    setError('');
    setMetaFlash('');
    try {
      await api.put('/day-meta', { date: selected, rating, note, tz: timeZoneName() });
      setMetaDirty(false);
      setMetaFlash('Saved');
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setMetaSaving(false);
    }
  }

  const firstEmpty = planEditor
    ? planEditor.items.findIndex((value) => !value.trim())
    : -1;
  const focusPlanIndex = isPhone && firstEmpty === -1 ? 0 : firstEmpty;

  const tipMeta = noteTip ? data.meta[noteTip.date] : null;
  const tipRating = metaRating(tipMeta);
  const tipNote = metaNote(tipMeta);

  function renderProgress() {
    return (
      <>
      <header className="progress-head">
        <div className="progress-head-copy">
          <h2 className="section-title">Progress</h2>
          <p className="view-sub">
            Percentages of the {data.total} daily tasks you complete, and how steady you are.
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              className={range === r ? 'on' : ''}
              onClick={() => setRange(r)}
              aria-pressed={range === r}
            >
              {r} days
            </button>
          ))}
        </div>
      </header>

      {progressError && <div className="alert">{progressError}</div>}

      {!progress ? (
        <div className="card empty-card">
          <p>Loading progress…</p>
        </div>
      ) : (
        <>
          <div className="stat-row">
            <div className="stat">
              <span className="stat-num">{progress.average}%</span>
              <span className="stat-label">
                Average day, last {progress.days.length}{' '}
                {progress.days.length === 1 ? 'day' : 'days'}
              </span>
            </div>
            <div className="stat">
              <span className="stat-num">{progress.streak}</span>
              <span className="stat-label">Day streak</span>
            </div>
            <div className="stat">
              <span className="stat-num">{progress.trackedDays}</span>
              <span className="stat-label">Days with a tick</span>
            </div>
            <div className="stat">
              <span className="stat-num">{progress.perfectDays}</span>
              <span className="stat-label">Perfect days (100%)</span>
            </div>
          </div>

          <section className="card">
            <div className="card-head">
              <h2>Daily completion</h2>
              <span className="hint hide-mobile">Each bar is one day. Hover for the numbers.</span>
            </div>
            <PctBars days={progress.days} />
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Consistency by habit</h2>
              <span className="hint">Share of days each task was done</span>
            </div>
            <div className="consistency">
              {data.groups.map((group) => (
                <div className="consistency-group" key={group.key}>
                  <div className="consistency-title">{group.label}</div>
                  {progress.habits
                    .filter((habit) => habit.group === group.key)
                    .map((habit) => (
                      <div className="consistency-row" key={habit.key}>
                        <span className="consistency-label">{habit.label}</span>
                        <div
                          className="consistency-track"
                          role="img"
                          aria-label={`${habit.label}: ${habit.pct}% of days`}
                        >
                          <div className="consistency-fill" style={{ width: `${habit.pct}%` }} />
                        </div>
                        <span className="consistency-num">{habit.pct}%</span>
                        <span className="consistency-count">
                          {habit.done}/{habit.possible}
                        </span>
                      </div>
                    ))}
                </div>
              ))}
            </div>
          </section>
        </>
      )}
      </>
    );
  }

  return (
    <div className="view">
      <header className="view-head">
        <div>
          <h1 className="view-title">Habit Tracker</h1>
          <p className="view-sub hide-mobile">
            Tick each day like your paper tracker. Click a Plan cell to set the 3 things for that
            day.
          </p>
        </div>
        <div className="month-nav">
          <button
            type="button"
            className="btn ghost small"
            onClick={() => goMonth(-1)}
            aria-label="Previous month"
          >
            ←
          </button>
          <span className="month-label">{monthLabel(month)}</span>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => goMonth(1)}
            aria-label="Next month"
            disabled={month >= currentMonth}
          >
            →
          </button>
          {month !== currentMonth && (
            <button type="button" className="btn soft small" onClick={goThisMonth}>
              This month
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="alert" role="alert" ref={errorRef}>
          {error}
        </div>
      )}
      {loadError && (
        <div className="alert" role="alert">
          Could not reload the tracker. {loadError}{' '}
          <button type="button" className="btn ghost small" onClick={() => setVersion((v) => v + 1)}>
            Try again
          </button>
        </div>
      )}

      <section className="card tracker-card">
        <div className="card-head tracker-desktop-head">
          <h2>Daily grid</h2>
          <div className="row wrap">
            {month === currentMonth && (
              <span className="today-chip">
                Today {data.pct[today] ?? 0}% · {data.done[today]?.length || 0}/{data.total}
              </span>
            )}
            <span className="hint">Click a cell to tick it. The × mark means done.</span>
          </div>
        </div>
        <div className="tracker-mobile-head">
          <h2>Daily habits</h2>
          {month === currentMonth && (
            <span className="today-chip">
              {data.pct[today] ?? 0}% · {data.done[today]?.length || 0}/{data.total} today
            </span>
          )}
        </div>

        {planEditor && (
          <form className="plan-editor" onSubmit={savePlan} ref={planFormRef}>
            <div className="plan-editor-head">
              <div>
                <span className="eyebrow">Plan for {formatLongDate(planEditor.date)}</span>
                <p className="hint">
                  These 3 things go to your daily to-do list on the Dashboard. Tick Complete Task
                  #1–#3 as you finish them.
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPlanEditor(null)}
                aria-label="Close plan editor"
              >
                ×
              </button>
            </div>
            <div className="plan-inputs">
              {planEditor.items.map((value, index) => (
                <label className="plan-input" key={index}>
                  <span className="plan-num">{index + 1}</span>
                  <input
                    value={value}
                    maxLength={300}
                    autoFocus={index === focusPlanIndex}
                    onChange={(e) => {
                      const next = [...planEditor.items];
                      next[index] = e.target.value;
                      setPlanEditor({ ...planEditor, items: next });
                    }}
                    placeholder={`Thing ${index + 1} to finish`}
                    aria-label={`Plan item ${index + 1}`}
                  />
                </label>
              ))}
            </div>
            {planError && <div className="alert">{planError}</div>}
            <div className="row wrap">
              <button className="btn primary" type="submit" disabled={planSaving}>
                {planSaving ? 'Saving…' : 'Save plan'}
              </button>
              <button type="button" className="btn ghost" onClick={() => setPlanEditor(null)}>
                Cancel
              </button>
              <span className="hint">Clear a box and save to remove that task.</span>
            </div>
          </form>
        )}

        <div className="tracker-mobile">
          <div className="m-day-nav">
            <button
              type="button"
              className="m-day-step"
              onClick={() => stepDay(-1)}
              aria-label="Previous day"
            >
              ‹
            </button>
            <div className="m-day-label">
              <strong>{formatLongDate(selected || today)}</strong>
              {(selected || today) === today ? (
                <span className="m-today-tag">Today</span>
              ) : (
                <button type="button" className="m-today-back" onClick={backToToday}>
                  Back to today
                </button>
              )}
            </div>
            <button
              type="button"
              className="m-day-step"
              onClick={() => stepDay(1)}
              disabled={(selected || today) >= today}
              aria-label="Next day"
            >
              ›
            </button>
          </div>
          {groups.map((group) => (
            <div className="m-group" key={group.key}>
              <h3 className="m-group-title">{group.label}</h3>
              <div className="m-habits">
                {group.habits.map((habit) => {
                  const day = selected || today;
                  const done = doneLookup.get(day)?.has(habit.key) || false;
                  if (habit.special === 'photo') {
                    return (
                      <div className={`m-habit static ${done ? 'done' : ''}`} key={habit.key}>
                        <span className="m-habit-label">{habit.label}</span>
                        <span className={`m-habit-state ${done ? 'on' : ''}`}>
                          {done ? 'Done' : 'Not done'}
                        </span>
                      </div>
                    );
                  }
                  if (habit.special === 'plan') {
                    return (
                      <button
                        type="button"
                        className={`m-habit ${done ? 'done' : ''}`}
                        key={habit.key}
                        onClick={() => openPlan(day)}
                        aria-label={`Plan, ${formatLongDate(day)}: ${done ? 'set' : 'not set'}. Open planner.`}
                      >
                        <span className="m-habit-label">{habit.label}</span>
                        <span className={`m-check ${done ? 'on' : ''}`} aria-hidden="true">
                          {done ? '✓' : '+'}
                        </span>
                      </button>
                    );
                  }
                  return (
                    <button
                      type="button"
                      className={`m-habit ${done ? 'done' : ''} ${
                        popped === `${day}|${habit.key}` ? 'pop' : ''
                      }`}
                      key={habit.key}
                      disabled={busy === `${day}|${habit.key}`}
                      aria-pressed={done}
                      onClick={() => toggle(day, habit.key)}
                    >
                      <span className="m-habit-label">{habit.label}</span>
                      <span className={`m-check ${done ? 'on' : ''}`} aria-hidden="true">
                        {done ? '✓' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          <p className="hint">
            {hosted
              ? 'Daily Photo works in the Mac app. Ratings and notes are below.'
              : `Daily Photo ticks by itself from ${data.photo.folder}. Ratings and notes are below.`}
          </p>
        </div>

        <div className="tracker-desktop">
        <div className="tracker-scroll">
          <table className="tracker-table">
            <colgroup>
              <col className="t-label-col" />
              {data.days.map((date) => (
                <col key={date} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className="t-label" scope="col">
                  Habit
                </th>
                {data.days.map((date) => {
                  const future = date > today;
                  const isToday = date === today;
                  const isSelected = date === selected;
                  return (
                    <th
                      key={date}
                      scope="col"
                      className={`t-day-col ${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''}`}
                    >
                      <button
                        type="button"
                        className="t-day"
                        onClick={() => selectDay(date)}
                        disabled={future}
                        aria-label={formatLongDate(date)}
                        aria-pressed={isSelected}
                      >
                        <span className="t-weekday">{weekdayLetter(date)}</span>
                        <span className="t-num">{dayNum(date)}</span>
                      </button>
                    </th>
                  );
                })}
              </tr>
              <tr className="t-pct-row">
                <th className="t-label" scope="row">
                  Day %
                </th>
                {data.days.map((date) => (
                  <td
                    key={date}
                    className={`t-pct ${date === today ? 'is-today' : ''} ${date === selected ? 'is-selected' : ''}`}
                  >
                    {data.pct[date] === null ? '' : `${data.pct[date]}%`}
                  </td>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => {
                return (
                  <React.Fragment key={group.key}>
                    <tr className="t-group">
                      <th scope="row">{group.label}</th>
                      {data.days.map((date) => (
                        <td
                          key={date}
                          className={`${date === today ? 'is-today' : ''} ${
                            date === selected ? 'is-selected' : ''
                          }`}
                        />
                      ))}
                    </tr>
                    {group.habits.map((habit) => (
                      <tr key={habit.key}>
                        <th scope="row" className="t-habit">
                          {habit.label}
                        </th>
                        {data.days.map((date) => {
                          const future = date > today;
                          const isDone = doneLookup.get(date)?.has(habit.key) || false;
                          const isToday = date === today;
                          const isSelected = date === selected;
                          const tdClass = `${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''}`;

                          if (habit.special === 'photo') {
                            return (
                              <td key={date} className={`t-cell-wrap ${tdClass}`}>
                                <span
                                  className={`t-cell static ${isDone ? 'on' : ''}`}
                                  title={`Automatic: a photo saved in ${data.photo.folder} on this day marks it done.`}
                                  aria-label={`Daily Photo, ${formatLongDate(date)}: ${isDone ? 'done' : 'not done'}`}
                                >
                                  {isDone ? '×' : ''}
                                </span>
                              </td>
                            );
                          }

                          if (habit.special === 'plan') {
                            return (
                              <td key={date} className={`t-cell-wrap ${tdClass}`}>
                                <button
                                  type="button"
                                  className={`t-cell plan ${isDone ? 'on' : ''}`}
                                  disabled={future}
                                  onClick={() => openPlan(date)}
                                  title={
                                    future
                                      ? 'You cannot plan a future day.'
                                      : isDone
                                        ? 'Edit the plan for this day'
                                        : 'Click to plan 3 things'
                                  }
                                  aria-label={`Plan, ${formatLongDate(date)}: ${isDone ? 'set' : 'not set'}. Open planner.`}
                                >
                                  {isDone ? '×' : <span className="plan-hint" aria-hidden="true">+</span>}
                                </button>
                              </td>
                            );
                          }

                          return (
                            <td key={date} className={`t-cell-wrap ${tdClass}`}>
                              <button
                                type="button"
                                className={`t-cell ${isDone ? 'on' : ''} ${
                                  popped === `${date}|${habit.key}` ? 'pop' : ''
                                }`}
                                disabled={future || busy === `${date}|${habit.key}`}
                                onClick={() => toggle(date, habit.key)}
                                aria-pressed={isDone}
                                aria-label={`${habit.label}, ${formatLongDate(date)}: ${isDone ? 'done' : 'not done'}`}
                              >
                                {isDone ? '×' : ''}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </React.Fragment>
                );
              })}
              <tr className="t-notes-row">
                <th scope="row" className="t-notes-label">
                  Rating &amp; note
                </th>
                {data.days.map((date) => {
                  const meta = data.meta[date];
                  const rating = metaRating(meta);
                  const note = metaNote(meta);
                  const cellClass = `t-note-wrap ${date === today ? 'is-today' : ''} ${
                    date === selected ? 'is-selected' : ''
                  }`;
                  if (date > today || (rating == null && !note)) {
                    return <td key={date} className={cellClass} />;
                  }
                  return (
                    <td key={date} className={cellClass}>
                      <button
                        type="button"
                        className="t-note-btn"
                        aria-label={noteLabel(date, meta)}
                        onClick={(e) => {
                          selectDay(date);
                          showNoteTip(e, date);
                        }}
                        onMouseEnter={(e) => showNoteTip(e, date)}
                        onMouseLeave={(e) => {
                          if (document.activeElement === e.currentTarget) return;
                          delayHideNoteTip(date);
                        }}
                        onFocus={(e) => showNoteTip(e, date)}
                        onBlur={() => {
                          if (tipHoverRef.current) return;
                          hideNoteTip(date);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') hideNoteTip(date);
                        }}
                      >
                        <IconNote />
                      </button>
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
        <p className="hint">
          {hosted ? (
            <>
              Daily Photo needs the Mac app and its photo folder. Days with a rating or note show
              a small note icon in the Rating &amp; note row. Hover it to read them.
            </>
          ) : (
            <>
              Daily Photo ticks by itself when an image file for that day is in{' '}
              <code>{data.photo.folder}</code>
              {data.photo.exists ? '' : ' (the folder does not exist yet)'}. Days with a rating
              or note show a small note icon in the Rating &amp; note row. Hover it to read
              them.
            </>
          )}
        </p>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>{selected ? `Rate ${formatLongDate(selected)}` : 'Day rating & note'}</h2>
          {selected && (
            <span className="hint">
              {data.done[selected]?.length || 0} of {data.total} tasks done that day
            </span>
          )}
        </div>
        {!selected ? (
          <p className="empty">Click a day in the grid to give it a rating and a note.</p>
        ) : (
          <form className="stack-form" onSubmit={saveMeta}>
            <div className="field">
              <span>Overall rating for the day</span>
              <div className="rating" role="group" aria-label="Day rating from 1 to 10">
                {Array.from({ length: 10 }, (_, i) => i + 1).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`rating-btn ${rating === value ? 'on' : ''}`}
                    onClick={() => {
                      setRating(rating === value ? null : value);
                      setMetaDirty(true);
                      setMetaFlash('');
                    }}
                    aria-pressed={rating === value}
                    title={`${value} of 10`}
                  >
                    {value}
                  </button>
                ))}
                {rating ? <span className="rating-label">{rating}/10</span> : null}
              </div>
            </div>
            <label className="field">
              <span>Note (optional)</span>
              <textarea
                rows={3}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                  setMetaDirty(true);
                  setMetaFlash('');
                }}
                placeholder="How did the day go? What helped, what would you change?"
              />
            </label>
            <div className="row wrap">
              <button className="btn primary" type="submit" disabled={metaSaving || !metaDirty}>
                {metaSaving ? 'Saving…' : 'Save day'}
              </button>
              {metaFlash && <span className="ok">{metaFlash}</span>}
              <span className="hint hide-mobile">Click the same number again to clear the rating.</span>
            </div>
          </form>
        )}
      </section>

      {isPhone ? (
        <details
          className="progress-details"
          open={progressOpen}
          onToggle={(event) => {
            const next = event.currentTarget.open;
            if (next !== progressOpen) setProgressOpen(next);
          }}
        >
          <summary className="progress-summary">
            <span className="section-title">Progress</span>
            <span className="progress-summary-hint">
              {progress ? `${progress.average}% average · ${progress.streak} day streak` : 'Open'}
            </span>
          </summary>
          <div className="progress-body">{renderProgress()}</div>
        </details>
      ) : (
        renderProgress()
      )}
      {noteTip && tipMeta && (
        <div
          id="t-note-tip"
          role="tooltip"
          className={`t-note-tip ${noteTip.above ? '' : 'below'}`}
          style={{
            left: `${noteTip.left}px`,
            top: `${noteTip.top}px`,
            maxWidth: `${noteTip.width}px`,
            '--shift': `${noteTip.shift}px`,
          }}
          onMouseEnter={() => {
            clearTipTimer();
            tipHoverRef.current = true;
          }}
          onMouseLeave={() => hideNoteTip(noteTip.date)}
        >
          <div className="t-note-tip-head">
            <span className="t-note-tip-date">{formatShortDate(noteTip.date)}</span>
            {tipRating != null ? (
              <span className="t-note-tip-rating">{tipRating}/10</span>
            ) : (
              <span className="t-note-tip-none">No rating</span>
            )}
          </div>
          <div className="t-note-tip-body" style={{ maxHeight: `${noteTip.bodyMax}px` }}>
            {tipNote ? (
              <p className="t-note-tip-text">{tipNote}</p>
            ) : (
              <p className="t-note-tip-text muted">No note for this day.</p>
            )}
          </div>
        </div>
      )}
      <Confetti burst={confetti} />
    </div>
  );
}
