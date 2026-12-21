import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function addedList(added) {
  if (!added) return [];
  const parts = [];
  const add = (n, one, many) => {
    if (Number(n) > 0) parts.push(plural(Number(n), one, many));
  };
  add(added.habits, 'new habit', 'new habits');
  add(added.habitTicks, 'habit tick', 'habit ticks');
  add(added.planItems, 'new planned task', 'new planned tasks');
  add(added.days, 'new day with a rating or note', 'new days with a rating or note');
  add(added.todos, 'to-do', 'to-dos');
  add(added.recipes, 'recipe', 'recipes');
  add(added.weeklyReviews, 'weekly review', 'weekly reviews');
  return parts;
}

function syncMessage(result) {
  const fromWebsite = addedList(result.added);
  const toWebsite = addedList(result.sent);
  const parts = ['Sync done.'];
  parts.push(
    fromWebsite.length
      ? `New on this Mac from your website: ${fromWebsite.join(', ')}.`
      : 'Nothing new came from your website.'
  );
  parts.push(
    toWebsite.length
      ? `New on your website from this Mac: ${toWebsite.join(', ')}.`
      : 'Nothing new went to your website.'
  );
  if (result.images_uploaded > 0) {
    parts.push(`${plural(result.images_uploaded, 'recipe photo', 'recipe photos')} went to your website.`);
  }
  if (result.images_copied > 0) {
    parts.push(`${plural(result.images_copied, 'recipe photo', 'recipe photos')} came from your website.`);
  }
  if (result.images_skipped > 0) {
    parts.push(
      `${plural(result.images_skipped, 'recipe photo', 'recipe photos')} could not be copied. Life OS tries again on the next sync.`
    );
  }
  if (result.notion_added) {
    parts.push('Life OS also connected Notion on this Mac from your website.');
  }
  parts.push('A safety copy of the old Mac data is in the backups folder.');
  return parts.join(' ');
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

// Mac-only card: two-way sync between this Mac and the website. New data from
// each side is added to the other side; nothing is replaced.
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
        next.auto
          ? 'Saved. Life OS syncs with your website when it opens or comes to the front. Click Sync now to sync once.'
          : 'Saved. Click Sync now to sync with your website.'
      );
    } catch (err) {
      setError(err.message || 'Could not save the website sync setup.');
    } finally {
      setBusy('');
    }
  }

  async function syncNow() {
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
    setBusy('sync');
    try {
      // Save the fields first, so Sync now always uses what is on screen.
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
      if (result && result.synced) {
        setMessage(syncMessage(result));
        if (result.applied && onSynced) onSynced();
      }
    } catch (err) {
      setError(err.message || 'Life OS could not sync with your website. Try again.');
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
      <h2>Website sync</h2>
      <p className="muted">
        Keep your Mac and your website data together. Life OS adds new data from one side to the
        other: habits and ticks, plans, ratings and notes, to-dos, weekly reviews, recipes and
        recipe photos. It also copies your Notion connection between the website and the Mac, so
        you can log workouts on your phone and see them here. Sync only adds. It does not erase,
        uncheck or rename items on the other side.
      </p>
      {status && status.configured && (
        <p className="hint">
          {status.last_at ? `Last sync: ${syncTimeLabel(status.last_at)}.` : 'Not synced yet.'}
        </p>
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
            <span>Sync with my website when Life OS opens or comes to the front</span>
          </label>
          <div className="row wrap">
            <button className="btn primary" type="submit" disabled={locked || !url.trim()}>
              {busy === 'save' ? 'Saving…' : 'Save'}
            </button>
            {status.configured && (
              <button type="button" className="btn ghost" onClick={syncNow} disabled={locked}>
                {busy === 'sync' ? 'Syncing…' : 'Sync now'}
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
