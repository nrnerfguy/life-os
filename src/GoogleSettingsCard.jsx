import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

export default function GoogleSettingsCard() {
  const [gStatus, setGStatus] = useState(null);
  const [gStatusError, setGStatusError] = useState('');
  const [gClientId, setGClientId] = useState('');
  const [gClientSecret, setGClientSecret] = useState('');
  const [gSaving, setGSaving] = useState(false);
  const [gConnecting, setGConnecting] = useState(false);
  const [gAwaiting, setGAwaiting] = useState(false);
  const [gAuthUrl, setGAuthUrl] = useState('');
  const [gDisconnecting, setGDisconnecting] = useState(false);
  const [gMessage, setGMessage] = useState('');
  const [gError, setGError] = useState('');
  const [gCalendars, setGCalendars] = useState(null);
  const [gCalendarIds, setGCalendarIds] = useState([]);
  const [gDays, setGDays] = useState(7);
  const [gCalError, setGCalError] = useState('');
  const [gCalSaving, setGCalSaving] = useState(false);
  const [gCalMessage, setGCalMessage] = useState('');
  const gTries = useRef(0);

  async function refreshGoogle(announce = false) {
    try {
      const result = await api.get('/google/status');
      setGStatus(result);
      setGStatusError('');
      if (result.connected) {
        setGAwaiting(false);
        setGAuthUrl('');
        setGClientSecret('');
        setGError('');
        setGMessage('Google Calendar is connected.');
      }
      return result;
    } catch (err) {
      if (announce) setGStatusError(err.message);
      return null;
    }
  }

  async function loadCalendars() {
    setGCalError('');
    try {
      const result = await api.get('/google/calendars');
      if (!result.ok) {
        setGCalError(result.error || 'Could not read your Google calendars right now. Try again.');
        return;
      }
      setGCalendars(result.calendars || []);
      setGCalendarIds(result.selected || []);
      setGDays(result.days === 14 ? 14 : 7);
      setGCalError('');
    } catch (err) {
      setGCalError(err.message);
    }
  }

  async function loadGoogle() {
    const result = await refreshGoogle(false);
    if (result) {
      setGClientId((current) => current || result.client_id || '');
    } else {
      setGStatusError(
        'Could not load Google Calendar settings. Check that Life OS is running, then try again.'
      );
    }
  }

  useEffect(() => {
    loadGoogle();
  }, []);

  useEffect(() => {
    if (gStatus?.connected) {
      loadCalendars();
    } else {
      setGCalendars(null);
      setGCalendarIds([]);
      setGCalError('');
      setGCalMessage('');
    }
  }, [gStatus?.connected]);

  useEffect(() => {
    const onFocus = () => {
      refreshGoogle(false);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // While the browser sign-in is open, check until the connection is ready.
  useEffect(() => {
    if (!gAwaiting) return undefined;
    gTries.current = 0;
    const timer = setInterval(async () => {
      gTries.current += 1;
      const result = await refreshGoogle(false);
      if (result && result.connected) return;
      if (gTries.current >= 160) {
        setGAwaiting(false);
        setGError(
          'Still not connected. Finish the sign-in in your browser, then click Connect Google Calendar again.'
        );
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [gAwaiting]);

  async function saveGoogle(e) {
    e.preventDefault();
    setGSaving(true);
    setGError('');
    setGMessage('');
    try {
      const body = { client_id: gClientId.trim() };
      if (gClientSecret.trim()) body.client_secret = gClientSecret.trim();
      const result = await api.put('/google/credentials', body);
      setGStatus(result);
      setGStatusError('');
      setGClientSecret('');
      setGAwaiting(false);
      setGAuthUrl('');
      setGMessage(
        result.configured && !result.connected
          ? 'Saved. Click Connect Google Calendar to sign in.'
          : 'Saved.'
      );
    } catch (err) {
      setGError(err.message);
    } finally {
      setGSaving(false);
    }
  }

  async function connectGoogle() {
    setGConnecting(true);
    setGError('');
    setGMessage('');
    setGAuthUrl('');
    try {
      const result = await api.post('/google/connect', {});
      setGAuthUrl(result.url);
      setGAwaiting(true);
      window.open(result.url, '_blank', 'noopener');
    } catch (err) {
      setGError(err.message);
    } finally {
      setGConnecting(false);
    }
  }

  function toggleCalendar(id) {
    setGCalMessage('');
    setGCalendarIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  }

  async function saveCalendarPrefs() {
    if (gCalSaving) return;
    if (gCalendarIds.length === 0) {
      setGCalError('Pick at least one calendar.');
      return;
    }
    setGCalSaving(true);
    setGCalError('');
    setGCalMessage('');
    try {
      const result = await api.put('/google/calendars', {
        calendar_ids: gCalendarIds,
        days: gDays,
      });
      setGCalendarIds(result.calendar_ids);
      setGDays(result.days);
      setGStatus((current) =>
        current
          ? { ...current, days: result.days, calendar_ids: result.calendar_ids }
          : current
      );
      setGCalMessage('Calendar settings saved.');
    } catch (err) {
      setGCalError(err.message);
    } finally {
      setGCalSaving(false);
    }
  }

  async function disconnectGoogle() {
    if (!window.confirm('Disconnect Google Calendar? Life OS removes the saved Google connection.')) {
      return;
    }
    setGDisconnecting(true);
    setGError('');
    setGMessage('');
    try {
      const result = await api.post('/google/disconnect', {});
      setGStatus(result);
      setGStatusError('');
      setGAwaiting(false);
      setGAuthUrl('');
      setGMessage('Google Calendar disconnected.');
      setGCalendars(null);
      setGCalendarIds([]);
      setGCalError('');
      setGCalMessage('');
    } catch (err) {
      setGError(err.message);
    } finally {
      setGDisconnecting(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>Google Calendar · Next {gDays} days</h2>
        {gStatus?.connected ? (
          <span className="tag on-tag">Connected</span>
        ) : (
          <span className="tag">Not connected</span>
        )}
      </div>
      <p className="muted">
        Life OS shows events from the Google calendars you choose on the Dashboard. It only reads
        your calendar. It never changes or deletes events.
      </p>
      <ol className="steps-list">
        <li>
          Open{' '}
          <a href="https://console.cloud.google.com/" target="_blank" rel="noreferrer">
            Google Cloud Console
          </a>{' '}
          and create a project (or pick one). Keep it selected.
        </li>
        <li>
          Open the{' '}
          <a
            href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com"
            target="_blank"
            rel="noreferrer"
          >
            Google Calendar API
          </a>{' '}
          page and click <strong>Enable</strong>.
        </li>
        <li>
          Open{' '}
          <a
            href="https://console.cloud.google.com/auth/overview"
            target="_blank"
            rel="noreferrer"
          >
            Google Auth Platform
          </a>{' '}
          (also called OAuth consent screen) and click <strong>Get started</strong>. Choose{' '}
          <strong>External</strong>, add an app name and your email, and finish the setup. Then
          open <strong>Audience</strong> and add your own Google email as a{' '}
          <strong>test user</strong>.
        </li>
        <li>
          Open{' '}
          <a
            href="https://console.cloud.google.com/auth/clients"
            target="_blank"
            rel="noreferrer"
          >
            Clients
          </a>{' '}
          and click <strong>Create client</strong>. Choose <strong>Desktop app</strong>, click{' '}
          <strong>Create</strong>, and copy the <strong>Client ID</strong> and{' '}
          <strong>Client secret</strong>.
        </li>
        <li>
          Paste them below, click <strong>Save</strong>, then click{' '}
          <strong>Connect Google Calendar</strong> and allow read-only calendar access in your
          browser. If Google warns that Life OS is not verified or the app is in testing, click{' '}
          <strong>Advanced</strong>, then <strong>Continue</strong>.
        </li>
      </ol>
      <p className="hint">
        Google asks you to connect again about once a week while the app stays in Testing mode.
        To stop that, click <strong>Publish app</strong> on the Google Auth Platform (Audience
        page). You may see the unverified app warning again; continue as above.
      </p>

      <form className="stack-form" onSubmit={saveGoogle}>
        <label className="field">
          <span>Client ID</span>
          <input
            value={gClientId}
            onChange={(e) => setGClientId(e.target.value)}
            placeholder="Paste your Google Client ID"
            autoComplete="off"
            spellCheck="false"
          />
        </label>
        <label className="field">
          <span>
            Client secret{' '}
            {gStatus?.client_secret_saved ? '(saved — leave empty to keep it)' : ''}
          </span>
          <input
            type="password"
            value={gClientSecret}
            onChange={(e) => setGClientSecret(e.target.value)}
            placeholder={
              gStatus?.client_secret_saved
                ? 'Secret is saved on this Mac'
                : 'Paste your Google Client secret'
            }
            autoComplete="off"
            spellCheck="false"
          />
        </label>
        <div className="row wrap">
          <button
            className="btn primary"
            type="submit"
            disabled={
              gSaving ||
              !gClientId.trim() ||
              (!gStatus?.client_secret_saved && !gClientSecret.trim())
            }
          >
            {gSaving ? 'Saving…' : 'Save'}
          </button>
          {gStatus?.configured && !gStatus.connected && !gAwaiting && (
            <button
              type="button"
              className="btn soft"
              onClick={connectGoogle}
              disabled={gConnecting || gSaving}
            >
              {gConnecting ? 'Opening…' : 'Connect Google Calendar'}
            </button>
          )}
          {gStatus?.connected && (
            <button
              type="button"
              className="btn ghost"
              onClick={disconnectGoogle}
              disabled={gDisconnecting || gSaving}
            >
              {gDisconnecting ? 'Working…' : 'Disconnect'}
            </button>
          )}
          {gMessage && (
            <span className="ok" role="status">
              {gMessage}
            </span>
          )}
        </div>
      </form>
      {gStatusError && (
        <div className="alert" role="alert">
          {gStatusError}{' '}
          <button type="button" className="btn ghost small" onClick={loadGoogle}>
            Try again
          </button>
        </div>
      )}
      {gError && (
        <div className="alert" role="alert">
          {gError}
        </div>
      )}
      {gAwaiting && (
        <div className="alert success g-wait" role="status">
          <p>
            Finish the Google sign-in in your browser. This page updates by itself when the
            connection is ready.
          </p>
          {gAuthUrl && (
            <a className="btn ghost small" href={gAuthUrl} target="_blank" rel="noreferrer">
              Open Google sign-in again
            </a>
          )}
        </div>
      )}
      {gStatus?.needs_reconnect && !gStatus.connected && !gAwaiting && (
        <div className="alert" role="alert">
          Google ended the last connection. Click Connect Google Calendar to connect again.
        </div>
      )}
      {gStatus?.connected && (
        <div className="stack-form google-calendars">
          <div>
            <h3 className="sub">Calendars on the Dashboard</h3>
            {gCalError && (
              <div className="alert" role="alert">
                {gCalError}{' '}
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={loadCalendars}
                >
                  Try again
                </button>
              </div>
            )}
            {!gCalendars && !gCalError && <p className="hint">Loading your calendars…</p>}
            {gCalendars && gCalendars.length === 0 && (
              <p className="empty">Google did not list any calendars for this account.</p>
            )}
            {gCalendars && gCalendars.length > 0 && (
              <div className="calendar-picks">
                {gCalendars.map((calendar) => (
                  <label className="check calendar-pick" key={calendar.id}>
                    <input
                      type="checkbox"
                      checked={gCalendarIds.includes(calendar.id)}
                      onChange={() => toggleCalendar(calendar.id)}
                    />
                    <span>
                      {calendar.name}
                      {calendar.primary ? ' (main)' : ''}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="field narrow-field">
            <span>Days on the Dashboard</span>
            <div className="segmented" role="group" aria-label="Days on the Dashboard">
              {[7, 14].map((days) => (
                <button
                  key={days}
                  type="button"
                  className={gDays === days ? 'on' : ''}
                  onClick={() => {
                    setGDays(days);
                    setGCalMessage('');
                  }}
                  aria-pressed={gDays === days}
                >
                  {days} days
                </button>
              ))}
            </div>
          </div>
          <div className="row wrap">
            <button
              type="button"
              className="btn primary"
              onClick={saveCalendarPrefs}
              disabled={gCalSaving || !gCalendars || gCalendarIds.length === 0}
            >
              {gCalSaving ? 'Saving…' : 'Save calendar settings'}
            </button>
            {gCalMessage && (
              <span className="ok" role="status">
                {gCalMessage}
              </span>
            )}
          </div>
        </div>
      )}
      <p className="hint">
        The Client secret and Google connection stay only in the Life OS data folder on this Mac.
        Backup files leave them out. Life OS only reads your events to show the next 7 or 14 days.
      </p>
    </section>
  );
}
