import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

function countText(counts) {
  if (!counts) return '';
  return [
    `${counts.habitTicks} habit ${counts.habitTicks === 1 ? 'tick' : 'ticks'}`,
    `${counts.planItems} planned ${counts.planItems === 1 ? 'task' : 'tasks'}`,
    `${counts.days} ${counts.days === 1 ? 'day' : 'days'} with a rating or note`,
    `${counts.todos} ${counts.todos === 1 ? 'to-do' : 'to-dos'}`,
    `${counts.recipes} ${counts.recipes === 1 ? 'recipe' : 'recipes'}`,
  ].join(', ');
}

function syncTimeLabel(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

// Mac-only card: bring the website data onto this Mac (one way: website -> Mac).
export default function WebsiteSyncCard({ onSynced }) {
  const [status, setStatus] = useState(null);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const mounted = useRef(true);

  function applyStatus(next) {
    setStatus(next);
    setUrl(next.url || '');
    setAuto(Boolean(next.auto));
  }

  async function loadStatus() {
    setError('');
    try {
      const next = await api.get('/sync/website');
      if (!mounted.current) return;
      applyStatus(next);
      if (next.last_error) setError(next.last_error);
    } catch (err) {
      if (mounted.current) setError(err.message || 'Could not load the website sync setup.');
    }
  }

  useEffect(() => {
    mounted.current = true;
    loadStatus();
    return () => {
      mounted.current = false;
    };
  }, []);

  async function save(e) {
    e.preventDefault();
    if (busy) return;
    setMessage('');
    setError('');
    if (!url.trim()) {
      setError('Enter your website link first.');
      return;
    }
    if (status && !status.configured && !key.trim()) {
      setError('Paste the sync key from Railway first.');
      return;
    }
    setBusy('save');
    try {
      const next = await api.put('/sync/website', {
        url: url.trim(),
        key: key.trim() || undefined,
        auto,
      });
      applyStatus(next);
      setKey('');
      setMessage(
        next.local_changed
          ? 'Saved. This Mac has data that is not on the website. Click Get data now to replace the Mac data with the website data.'
          : next.auto
            ? 'Saved. Life OS gets website data when it opens. Click Get data now to get it once.'
            : 'Saved. Click Get data now to bring your website data to this Mac.'
      );
    } catch (err) {
      setError(err.message || 'Could not save the website sync setup.');
    } finally {
      setBusy('');
    }
  }

  async function getData() {
    if (busy || !status) return;
    setMessage('');
    setError('');
    if (!url.trim()) {
      setError('Enter your website link first.');
      return;
    }
    if (!status.configured && !key.trim()) {
      setError('Paste the sync key from Railway first.');
      return;
    }
    setBusy('run');
    try {
      // Save the fields first, so Get data now always uses what is on screen.
      const next = await api.put('/sync/website', {
        url: url.trim(),
        key: key.trim() || undefined,
        auto,
      });
      applyStatus(next);
      setKey('');
      const result = await api.post('/sync/website/run', {});
      const after = await api.get('/sync/website');
      applyStatus(after);
      if (result && result.applied) {
        const photos =
          result.images_skipped > 0
            ? ` ${result.images_skipped} recipe ${result.images_skipped === 1 ? 'photo' : 'photos'} could not be copied. Life OS tries again on the next sync.`
            : '';
        setMessage(
          `Data from your website is on this Mac: ${countText(result.counts)}. A safety copy of the old Mac data is in the backups folder.${photos}`
        );
        if (onSynced) onSynced();
      }
    } catch (err) {
      setError(err.message || 'Life OS could not get the website data. Try again.');
    } finally {
      setBusy('');
    }
  }

  async function turnOff() {
    if (busy) return;
    if (
      !window.confirm('Turn off website sync? Life OS removes the website link and key from this Mac.')
    ) {
      return;
    }
    setMessage('');
    setError('');
    setBusy('off');
    try {
      const next = await api.del('/sync/website');
      applyStatus(next);
      setKey('');
      setMessage('Website sync is off.');
    } catch (err) {
      setError(err.message || 'Could not turn off website sync.');
    } finally {
      setBusy('');
    }
  }

  const locked = Boolean(busy);

  return (
    <section className="card">
      <h2>Website data</h2>
      <p className="muted">
        Bring the data from your Life OS website to this Mac. Life OS copies the website habit
        ticks, plans, ratings, to-dos, weekly reviews, recipes and habit list to this Mac, and
        replaces the Mac data with them. It saves a safety copy of the Mac data first. This goes
        one way: changes on the Mac do not go to the website.
      </p>
      {status && status.configured && (
        <p className="hint">
          {status.last_at ? `Last sync: ${syncTimeLabel(status.last_at)}.` : 'Not synced yet.'}
        </p>
      )}
      {status && status.local_changed && (
        <div className="alert" role="status">
          This Mac has its own data that is not on the website, so Life OS did not replace it by
          itself. Click Get data now to replace the Mac data with the website data. Download a
          backup first to keep the Mac changes.
        </div>
      )}
      {!status && !error && <p className="hint">Loading…</p>}
      {!status && error && (
        <div className="alert" role="alert">
          {error}{' '}
          <button type="button" className="btn ghost small" onClick={loadStatus}>
            Try again
          </button>
        </div>
      )}
      {status && (
        <form className="stack-form" onSubmit={save}>
          <label className="field">
            <span>Website link</span>
            <input
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (error) setError('');
              }}
              placeholder="https://your-site.up.railway.app"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck="false"
              disabled={locked}
            />
          </label>
          <label className="field">
            <span>Sync key</span>
            <input
              type="password"
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                if (error) setError('');
              }}
              placeholder={
                status.configured
                  ? 'Key saved — leave empty to keep it'
                  : 'Paste LIFEOS_SYNC_KEY here'
              }
              autoComplete="off"
              autoCapitalize="none"
              spellCheck="false"
              disabled={locked}
            />
            <span className="field-hint">
              In Railway, open life-os → Variables → add <code>LIFEOS_SYNC_KEY</code> with a long
              random value, then click Deploy. Paste the same value here. Keep it private, like a
              password.
            </span>
          </label>
          <label className="check reminder-check">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
              disabled={locked}
            />
            <span>Get website data when Life OS opens or comes to the front</span>
          </label>
          <div className="row wrap">
            <button className="btn primary" type="submit" disabled={locked || !url.trim()}>
              {busy === 'save' ? 'Saving…' : 'Save'}
            </button>
            {status.configured && (
              <button type="button" className="btn ghost" onClick={getData} disabled={locked}>
                {busy === 'run' ? 'Getting data…' : 'Get data now'}
              </button>
            )}
            {status.configured && (
              <button type="button" className="btn ghost" onClick={turnOff} disabled={locked}>
                Turn off
              </button>
            )}
          </div>
        </form>
      )}
      {message && (
        <div className="alert success" role="status">
          {message}
        </div>
      )}
      {error && status && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
