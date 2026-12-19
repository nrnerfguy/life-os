import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

export default function Settings() {
  const [calendarUrl, setCalendarUrl] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/settings')
      .then((s) => {
        setCalendarUrl(s.calendar_url || '');
        setLoaded(true);
      })
      .catch((err) => setError(err.message));
  }, []);

  async function save(e) {
    e.preventDefault();
    setMessage('');
    setError('');
    try {
      await api.put('/settings', { calendar_url: calendarUrl });
      setMessage('Saved. Open Today to see your events.');
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="view settings-copy">
      <header className="view-head">
        <div>
          <h1 className="view-title">Settings</h1>
          <p className="view-sub">Connect your calendar and keep a copy of your data.</p>
        </div>
      </header>

      {error && <div className="alert">{error}</div>}

      <section className="card">
        <h2>Google Calendar</h2>
        <p className="muted">
          Connect your calendar with a read-only link. Open Google Calendar on a computer, go to
          Settings, click your calendar, then copy the address under "Secret address in iCal format"
          and paste it below. Treat this link like a password: anyone with it can read your
          calendar.
        </p>
        <form className="stack-form" onSubmit={save}>
          <label className="field">
            <span>Secret iCal link</span>
            <input
              value={calendarUrl}
              onChange={(e) => setCalendarUrl(e.target.value)}
              placeholder="https://calendar.google.com/calendar/ical/.../private-....ics"
              disabled={!loaded}
            />
          </label>
          <div className="row">
            <button className="btn primary" type="submit" disabled={!loaded}>
              Save link
            </button>
            {message && <span className="ok">{message}</span>}
          </div>
        </form>
        <p className="hint">
          The app fetches this link directly from Google. Events show on the Today page for each
          day. Without a link, Today shows a short reminder instead.
        </p>
      </section>

      <section className="card">
        <h2>Backup</h2>
        <p className="muted">
          Life OS saves a backup file by itself each day. The files sit in the <code>backups</code>{' '}
          folder inside your data folder, and the app keeps the last 30 days. You can also download
          a copy now. It holds all your tasks, habits, workouts, recipes, meals, check-ins, goals
          and routines.
        </p>
        <div className="row">
          <a className="btn primary" href="/api/export" download>
            Download backup
          </a>
        </div>
      </section>

      <section className="card">
        <h2>Updates</h2>
        <p className="muted">
          Life OS checks for a new version from Git each time it opens. When a new version exists,
          it installs the changes and rebuilds before the window opens. The Mac app runs its window
          files from the <code>life-os</code> folder too, so updates arrive without rebuilding or
          replacing the app. Use <strong>Check for Updates…</strong> in the Life OS menu to check at
          any time. The <code>start-life-os.command</code> file also pulls the latest version before
          it starts.
        </p>
      </section>

      <section className="card">
        <h2>About</h2>
        <p className="muted small">
          Life OS keeps all records in a local data folder on this Mac. The desktop app stores it at{' '}
          <code>~/Library/Application Support/Life OS/data</code>, with daily backups in the{' '}
          <code>backups</code> folder inside it. There is no account and no cloud sync.
        </p>
      </section>
    </div>
  );
}
