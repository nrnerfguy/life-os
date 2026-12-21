import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatShortDate, timeZoneName } from './api.js';

// One calm review for the current week: habit average, perfect days, workouts
// and a note. Weeks run Monday to Sunday in the Mac's time zone.
export default function WeeklyReviewCard({ today, refreshKey = '' }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState('');
  const loadId = useRef(0);
  const savedNoteRef = useRef('');
  const lastKeyRef = useRef('');

  const load = useCallback(async (quiet = false) => {
    const id = ++loadId.current;
    if (!quiet) setError('');
    try {
      const res = await api.get(`/weekly-review?tz=${encodeURIComponent(timeZoneName())}`);
      if (id !== loadId.current) return;
      const serverNote = res.note || '';
      setData(res);
      // A quiet refresh keeps unsaved words in the box. A full load takes the
      // saved note (first load or a new week).
      setNote((current) => (quiet && current !== savedNoteRef.current ? current : serverNote));
      savedNoteRef.current = serverNote;
      setError('');
      setFlash('');
    } catch (err) {
      if (id === loadId.current && !quiet) setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Refresh the numbers when today's summary changes (a tick or photo from
  // another window or the menu bar panel).
  useEffect(() => {
    if (!refreshKey || lastKeyRef.current === refreshKey) return;
    if (lastKeyRef.current === '') {
      lastKeyRef.current = refreshKey;
      return;
    }
    lastKeyRef.current = refreshKey;
    load(true);
  }, [refreshKey, load]);

  useEffect(() => {
    const onFocus = () => load(true);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  // Follow the week when Monday arrives while the app stays open.
  useEffect(() => {
    if (!data || !today) return;
    if (today < data.week_start || today > data.week_end) load();
  }, [today, data, load]);

  async function save(e) {
    e.preventDefault();
    if (!data || saving) return;
    setSaving(true);
    setError('');
    setFlash('');
    try {
      const res = await api.put('/weekly-review', { note, tz: timeZoneName() });
      const serverNote = res.note || '';
      savedNoteRef.current = serverNote;
      setData(res);
      setNote(serverNote);
      setFlash('Note saved');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  const changed = Boolean(data) && note !== (data.note || '');

  return (
    <section className="card weekly-review-card">
      <div className="card-head">
        <h2>Weekly review</h2>
        {data && (
          <span className="hint">
            {formatShortDate(data.week_start)} – {formatShortDate(data.week_end)}
          </span>
        )}
      </div>
      {!data ? (
        error ? (
          <>
            <div className="alert" role="alert">
              {error}
            </div>
            <div>
              <button className="btn ghost small" onClick={() => load()}>
                Try again
              </button>
            </div>
          </>
        ) : (
          <p className="hint">Loading this week…</p>
        )
      ) : (
        <>
          <p className="hint hide-mobile">This week so far. Each week keeps its own note.</p>
          <div className="stat-row weekly-stats">
            <div className="stat">
              <span className="stat-num">{data.average}%</span>
              <span className="stat-label">Average day</span>
            </div>
            <div className="stat">
              <span className="stat-num">{data.perfect_days}</span>
              <span className="stat-label">
                Perfect {data.perfect_days === 1 ? 'day' : 'days'}
              </span>
            </div>
            <div className="stat">
              <span className="stat-num">{data.workouts}</span>
              <span className="stat-label">
                {data.workouts === 1 ? 'Workout' : 'Workouts'}
              </span>
            </div>
          </div>
          {error && (
            <div className="alert" role="alert">
              {error}
            </div>
          )}
          <form className="stack-form" onSubmit={save}>
            <label className="field">
              <span>Note for this week</span>
              <textarea
                rows={3}
                value={note}
                maxLength={5000}
                onChange={(e) => {
                  setNote(e.target.value);
                  setFlash('');
                }}
                placeholder="What went well? What will you change next week?"
              />
            </label>
            <div className="row wrap">
              <button className="btn primary" type="submit" disabled={saving || !changed}>
                {saving ? 'Saving…' : 'Save note'}
              </button>
              {flash && (
                <span className="ok" role="status">
                  {flash}
                </span>
              )}
            </div>
          </form>
        </>
      )}
    </section>
  );
}
