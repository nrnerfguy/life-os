import React, { useEffect, useRef, useState } from 'react';
import { api, timeZoneName } from '../api.js';
import HelperSheet from '../HelperSheet.jsx';
import SettingsSection from '../SettingsSection.jsx';
import Loading from '../Loading.jsx';
import GoogleSettingsCard from '../GoogleSettingsCard.jsx';
import HabitsSettingsCard from '../HabitsSettingsCard.jsx';
import PhoneCodeCard from '../PhoneCodeCard.jsx';
import WebsiteSyncCard from '../WebsiteSyncCard.jsx';

const UPDATE_NOTES = {
  current: { kind: 'ok', text: 'Life OS is up to date.' },
  reloaded: { kind: 'ok', text: 'Update ready. Life OS is starting the new version.' },
  restarted: { kind: 'ok', text: 'Update ready. Life OS is starting the new version.' },
  skipped: {
    kind: 'error',
    text: 'Could not check for updates. Check your internet connection and try again.',
  },
  failed: {
    kind: 'error',
    text: 'The update did not finish. Life OS kept the last working version. Try again.',
  },
  'no-repo': {
    kind: 'error',
    text: 'Could not find the life-os folder. Keep the folder in Documents to get updates.',
  },
  busy: { kind: 'info', text: 'Life OS is busy. Try again in a moment.' },
  starting: { kind: 'info', text: 'Life OS is busy. Try again in a moment.' },
};
const UPDATE_ERROR = { kind: 'error', text: 'Could not finish the update check. Try again.' };
// The phone web app only: touch screens up to 960 px wide, so the Mac app never matches.
const PHONE_QUERY = '(pointer: coarse) and (max-width: 960px)';

function phoneNow() {
  try {
    return window.matchMedia(PHONE_QUERY).matches;
  } catch {
    return false;
  }
}

function countText(counts) {
  return [
    `${counts.habitTicks} habit ${counts.habitTicks === 1 ? 'tick' : 'ticks'}`,
    `${counts.planItems} planned ${counts.planItems === 1 ? 'task' : 'tasks'}`,
    `${counts.days} ${counts.days === 1 ? 'day' : 'days'} with a rating or note`,
    `${counts.todos} ${counts.todos === 1 ? 'to-do' : 'to-dos'}`,
    `${counts.recipes} ${counts.recipes === 1 ? 'recipe' : 'recipes'}`,
  ].join(', ');
}

function backupDateLabel(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

function dayLabel(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export default function Settings({ hosted = false, codeRequired = false, onSignOut, onSynced }) {
  const [settings, setSettings] = useState(null);
  const [token, setToken] = useState('');
  const [pageTitle, setPageTitle] = useState('Workout Weight');
  const [status, setStatus] = useState(null);
  const [updateNote, setUpdateNote] = useState(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [tzFixing, setTzFixing] = useState(false);
  const [tzError, setTzError] = useState('');
  // Phone web app layout: folded rows and the Helper button. The Mac app never matches.
  const [isPhone, setIsPhone] = useState(phoneNow);
  const [openFold, setOpenFold] = useState('');
  const [helperOpen, setHelperOpen] = useState(false);

  const [photoFolderSaving, setPhotoFolderSaving] = useState(false);
  const [photoMessage, setPhotoMessage] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [reminderEnabled, setReminderEnabled] = useState(true);
  const [reminderTime, setReminderTime] = useState('20:00');
  const [reminderSaving, setReminderSaving] = useState(false);

  const [restoreFile, setRestoreFile] = useState(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState('');
  const [restoreError, setRestoreError] = useState('');
  const backupInputRef = useRef(null);
  const errorRef = useRef(null);
  const canChooseFolder = Boolean(
    window.lifeOS && typeof window.lifeOS.choosePhotoFolder === 'function'
  );
  const canChooseBackupFolder = Boolean(
    window.lifeOS && typeof window.lifeOS.chooseBackupFolder === 'function'
  );
  const canFixTimeZone = Boolean(
    !hosted && window.lifeOS && typeof window.lifeOS.fixTimeZone === 'function'
  );

  const [autoEnabled, setAutoEnabled] = useState(false);
  const [autoFolder, setAutoFolder] = useState('');
  const [autoSaving, setAutoSaving] = useState(false);
  const [autoRunning, setAutoRunning] = useState(false);
  const [autoMessage, setAutoMessage] = useState('');
  const [autoError, setAutoError] = useState('');

  function applySettings(result) {
    setSettings(result);
    setPageTitle(result.notion_page_title || 'Workout Weight');
    setReminderEnabled(result.photo_reminder_enabled !== false);
    setReminderTime(result.photo_reminder_time || '20:00');
    setAutoEnabled(Boolean(result.auto_backup_enabled));
    setAutoFolder(result.auto_backup_folder || '');
  }

  async function loadSettings() {
    try {
      const result = await api.get('/settings');
      applySettings(result);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    loadSettings();
  }, []);

  const phoneWeb = hosted && isPhone;

  // Keep the phone layout in step if the screen turns or changes width.
  useEffect(() => {
    let mq;
    try {
      mq = window.matchMedia(PHONE_QUERY);
    } catch {
      return undefined;
    }
    const onChange = () => {
      setIsPhone(mq.matches);
      if (!mq.matches) {
        setOpenFold('');
        setHelperOpen(false);
      }
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else if (mq.removeListener) mq.removeListener(onChange);
    };
  }, []);

  useEffect(() => {
    if (phoneWeb) return;
    setOpenFold('');
    setHelperOpen(false);
  }, [phoneWeb]);

  // Show a failed action near the user, not at the top of a long folded card.
  useEffect(() => {
    if (!error || !isPhone) return;
    const alert = errorRef.current;
    if (alert && typeof alert.scrollIntoView === 'function') {
      alert.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [error, isPhone]);

  function toggleFold(key) {
    setOpenFold((current) => (current === key ? '' : key));
  }

  async function testConnection() {
    setChecking(true);
    setStatus(null);
    try {
      const result = await api.get('/notion/status');
      setStatus(result);
    } catch (err) {
      setStatus({ ok: false, error: err.message });
    } finally {
      setChecking(false);
    }
  }

  async function saveNotion(e) {
    e.preventDefault();
    setSaving(true);
    setMessage('');
    setError('');
    setStatus(null);
    try {
      const body = { notion_page_title: pageTitle };
      if (token.trim()) body.notion_token = token.trim();
      const result = await api.put('/settings', body);
      applySettings(result);
      setToken('');
      setMessage('Saved.');
      setSaving(false);
      if (result.notion_configured) await testConnection();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  async function checkUpdates() {
    setCheckingUpdates(true);
    setUpdateNote(null);
    try {
      if (!window.lifeOS || typeof window.lifeOS.checkForUpdates !== 'function') {
        const inApp = /Electron/i.test(navigator.userAgent || '');
        setUpdateNote(
          inApp
            ? { kind: 'error', text: 'Could not check for updates. Quit and open Life OS again.' }
            : { kind: 'info', text: 'Open Life OS on your Mac to check for updates.' }
        );
        return;
      }
      const result = await window.lifeOS.checkForUpdates();
      setUpdateNote(UPDATE_NOTES[result && result.status] || UPDATE_ERROR);
    } catch (err) {
      setUpdateNote(UPDATE_ERROR);
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function retryTimeZone() {
    if (tzFixing || !canFixTimeZone) return;
    setTzFixing(true);
    setTzError('');
    try {
      const result = await window.lifeOS.fixTimeZone();
      if (!result || !result.ok) {
        setTzError(
          'Life OS still could not get the newest Node.js. Check your internet connection, then try again.'
        );
      }
      // When it works, Life OS starts again with the newer Node.js and reloads this page.
    } catch (err) {
      setTzError(
        'Life OS still could not get the newest Node.js. Check your internet connection, then try again.'
      );
    } finally {
      setTzFixing(false);
    }
  }

  async function choosePhotoFolder() {
    if (!canChooseFolder || photoFolderSaving) return;
    setPhotoMessage('');
    setPhotoError('');
    try {
      const result = await window.lifeOS.choosePhotoFolder(settings.photo_folder);
      if (!result || result.canceled || !result.path) return;
      setPhotoFolderSaving(true);
      const updated = await api.put('/settings', { photo_folder: result.path });
      applySettings(updated);
      setPhotoMessage('Photo folder saved.');
    } catch (err) {
      setPhotoError(err.message);
    } finally {
      setPhotoFolderSaving(false);
    }
  }

  async function resetPhotoFolder() {
    if (photoFolderSaving) return;
    setPhotoFolderSaving(true);
    setPhotoMessage('');
    setPhotoError('');
    try {
      const updated = await api.put('/settings', { photo_folder: '' });
      applySettings(updated);
      setPhotoMessage('Photo folder set to the default.');
    } catch (err) {
      setPhotoError(err.message);
    } finally {
      setPhotoFolderSaving(false);
    }
  }

  async function saveReminder(e) {
    e.preventDefault();
    if (reminderSaving) return;
    setReminderSaving(true);
    setPhotoMessage('');
    setPhotoError('');
    try {
      const updated = await api.put('/settings', {
        photo_reminder_enabled: reminderEnabled,
        photo_reminder_time: reminderTime,
      });
      applySettings(updated);
      setPhotoMessage('Photo reminder saved.');
    } catch (err) {
      setPhotoError(err.message);
    } finally {
      setReminderSaving(false);
    }
  }

  async function chooseBackupFolder() {
    if (!canChooseBackupFolder || autoSaving) return;
    setAutoMessage('');
    setAutoError('');
    try {
      const result = await window.lifeOS.chooseBackupFolder(autoFolder);
      if (!result || result.canceled || !result.path) return;
      setAutoFolder(result.path);
      setAutoMessage('Folder picked. Save to use it.');
    } catch (err) {
      setAutoError(err.message);
    }
  }

  async function saveAutoBackup(e) {
    e.preventDefault();
    if (autoSaving) return;
    setAutoSaving(true);
    setAutoMessage('');
    setAutoError('');
    try {
      const updated = await api.put('/settings', {
        auto_backup_enabled: autoEnabled,
        auto_backup_folder: autoFolder.trim(),
      });
      applySettings(updated);
      if (updated.auto_backup_last_error) {
        setAutoError(updated.auto_backup_last_error);
      } else if (updated.auto_backup_enabled && updated.auto_backup_last_date) {
        setAutoMessage('Automatic backup is on. Today’s backup is in the folder.');
      } else if (updated.auto_backup_enabled) {
        setAutoMessage('Automatic backup is on.');
      } else {
        setAutoMessage('Automatic backup is off.');
      }
    } catch (err) {
      setAutoError(err.message);
    } finally {
      setAutoSaving(false);
    }
  }

  async function runAutoBackupNow() {
    if (autoRunning) return;
    setAutoRunning(true);
    setAutoMessage('');
    setAutoError('');
    try {
      const result = await api.post('/auto-backup/run', {});
      setAutoMessage(`Backup saved: ${result.file}`);
    } catch (err) {
      setAutoError(err.message);
    } finally {
      await loadSettings();
      setAutoRunning(false);
    }
  }

  function resetRestore() {
    setRestoreFile(null);
    setRestoreError('');
    if (backupInputRef.current) backupInputRef.current.value = '';
  }

  async function onBackupFile(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setRestoreMessage('');
    setRestoreError('');
    setRestoreFile(null);
    if (file.size > 10 * 1024 * 1024) {
      setRestoreError('That file is too large to be a Life OS backup.');
      return;
    }
    let backup;
    try {
      backup = JSON.parse(await file.text());
    } catch {
      setRestoreError('That file is not valid JSON. Pick a Life OS backup file.');
      return;
    }
    setRestoreBusy(true);
    try {
      const preview = await api.post('/restore/preview', { backup });
      setRestoreFile({ ...preview, fileName: file.name, backup });
    } catch (err) {
      setRestoreError(err.message);
    } finally {
      setRestoreBusy(false);
    }
  }

  async function confirmRestore() {
    if (!restoreFile || restoreBusy) return;
    setRestoreBusy(true);
    setRestoreError('');
    setRestoreMessage('');
    try {
      const result = await api.post('/restore', { backup: restoreFile.backup });
      setRestoreFile(null);
      setRestoreMessage(
        `Backup restored. ${countText(result.counts)}. A safety copy is in the backups folder.`
      );
      await loadSettings();
    } catch (err) {
      setRestoreError(err.message);
    } finally {
      setRestoreBusy(false);
    }
  }

  async function disconnect() {
    if (!window.confirm('Disconnect Notion? Life OS removes the saved token.')) return;
    setSaving(true);
    setMessage('');
    setError('');
    setStatus(null);
    try {
      const result = await api.put('/settings', { notion_token: '' });
      applySettings(result);
      setToken('');
      setMessage('Notion disconnected.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    return (
      <div className="view">
        {error ? (
          <div className="alert">
            {error}{' '}
            <button className="btn ghost small" onClick={loadSettings}>
              Try again
            </button>
          </div>
        ) : (
          <Loading />
        )}
      </div>
    );
  }

  return (
    <div className="view settings-copy">
      <header className="view-head settings-head">
        <div>
          <h1 className="view-title">Settings</h1>
          <p className="view-sub">
            {phoneWeb
              ? 'Connect Notion, edit habits, keep backups, and sign out.'
              : 'Connect Notion and Google Calendar, and keep a copy of your data.'}
          </p>
        </div>
        {phoneWeb && (
          <button type="button" className="helper-trigger" onClick={() => setHelperOpen(true)}>
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" />
            </svg>
            Helper
          </button>
        )}
      </header>

      {error && (
        <div className="alert" ref={errorRef}>
          {error}
        </div>
      )}
      {settings.time_zone_data_ok === false && (
        <div className="alert" role="alert">
          {hosted ? (
            <>
              The time zone data on this server is old
              {settings.time_zone_data ? ` (${settings.time_zone_data})` : ''}. Dates and clock
              times can be one hour off. Update the site to use a newer Node.js.
            </>
          ) : (
            <>
              Life OS could not get the newest Node.js by itself. The time zone data is old
              {settings.time_zone_data ? ` (${settings.time_zone_data})` : ''}. Dates and clock
              times can be one hour off. Check your internet connection, then{' '}
              {canFixTimeZone
                ? 'try again.'
                : 'quit Life OS with Command-Q, then open it again.'}{' '}
              {canFixTimeZone && (
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={retryTimeZone}
                  disabled={tzFixing}
                >
                  {tzFixing ? 'Trying again…' : 'Try again'}
                </button>
              )}
              {tzError && <div className="small">{tzError}</div>}
            </>
          )}
        </div>
      )}

      <SettingsSection
        fold={phoneWeb}
        open={openFold === 'notion'}
        onToggle={() => toggleFold('notion')}
        title="Notion"
        summary={settings.notion_configured ? 'Connected' : 'Not connected'}
        summaryOn={settings.notion_configured}
      >
        <div className="card-head">
          <h2>Notion · Workout Weight</h2>
          {settings.notion_configured ? (
            <span className="tag on-tag">Connected</span>
          ) : (
            <span className="tag">Not connected</span>
          )}
        </div>
        <p className="muted">
          {phoneWeb
            ? 'Sync your Workout Weight table with Notion in both directions.'
            : 'Life OS syncs your Workout Weight table in Notion in both directions. Weights and reps you enter in Life OS go into the right Notion cell. Edits you make in Notion show up in Life OS when the Workouts page loads or when you press Sync now.'}
        </p>
        <ol className={settings.notion_configured ? 'steps-list hide-mobile' : 'steps-list'}>
          <li>
            Go to{' '}
            <a href="https://www.notion.so/my-integrations" target="_blank" rel="noreferrer">
              notion.so/my-integrations
            </a>{' '}
            and click <strong>New integration</strong>. Name it Life OS and choose your workspace.
          </li>
          <li>
            Open the integration and copy its <strong>Internal Integration Secret</strong>.
          </li>
          <li>
            In Notion, open your <strong>Workout Weight</strong> page, click <strong>•••</strong>{' '}
            at the top right, open <strong>Connections</strong>, and add the Life OS integration.
          </li>
          <li>Paste the secret below and save.</li>
        </ol>

        <form className="stack-form" onSubmit={saveNotion}>
          <label className="field">
            <span>
              Integration secret{' '}
              {settings.notion_configured ? '(saved — leave empty to keep it)' : ''}
            </span>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={
                settings.notion_configured
                  ? phoneWeb
                    ? 'Token is saved on this server'
                    : 'Token is saved on this Mac'
                  : 'Paste your Notion secret here'
              }
              autoComplete="off"
              spellCheck="false"
            />
          </label>
          <label className="field narrow-field">
            <span>Notion page name</span>
            <input
              value={pageTitle}
              onChange={(e) => setPageTitle(e.target.value)}
              placeholder="Workout Weight"
            />
          </label>
          <div className="row wrap">
            <button
              className="btn primary"
              type="submit"
              disabled={
                saving || !pageTitle.trim() || (!settings.notion_configured && !token.trim())
              }
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            {settings.notion_configured && (
              <button
                type="button"
                className="btn ghost"
                onClick={testConnection}
                disabled={checking || saving}
              >
                {checking ? 'Checking Notion…' : 'Test connection'}
              </button>
            )}
            {settings.notion_configured && (
              <button
                type="button"
                className="btn ghost"
                onClick={disconnect}
                disabled={saving || checking}
              >
                Disconnect
              </button>
            )}
            {message && <span className="ok">{message}</span>}
          </div>
        </form>

        {checking && (
          <p className="hint">Checking the token and opening the page in Notion…</p>
        )}
        {status && status.ok && (
          <div className="alert success" role="status">
            Connected to “{status.pageTitle}”. Found {status.exercises} exercise columns and{' '}
            {status.days} workout {status.days === 1 ? 'day' : 'days'}.
          </div>
        )}
        {status && !status.ok && (
          <div className="alert" role="alert">
            {status.error || 'Could not connect to Notion.'}
          </div>
        )}
        <p className="hint">
          {hosted
            ? phoneWeb
              ? 'The secret stays on this server. Backup files leave it out.'
              : 'The secret is stored in the data folder on this server. Backup files leave it out.'
            : 'The secret is stored only in the Life OS data folder on this Mac. Backup files leave it out.'}
        </p>
      </SettingsSection>

      {!hosted && <GoogleSettingsCard />}

      {!hosted && (
      <section className="card">
        <h2>Daily Photo</h2>
        <p className="muted">
          The Daily Photo row ticks itself when an image file in this folder has that creation
          date. The reminder card on the Dashboard hides on days with a photo.
        </p>
        <p>
          <code>{settings.photo_folder}</code>{' '}
          {settings.photo_folder_exists ? (
            <span className="ok">· folder found</span>
          ) : (
            <span className="muted">· folder not found yet</span>
          )}
        </p>
        <p className="hint">
          Life OS looks in the folder and its subfolders for JPG, PNG, HEIC, HEIF, WebP, GIF,
          TIFF, BMP, AVIF and DNG files.
        </p>
        {canChooseFolder && (
          <div className="row wrap">
            <button
              type="button"
              className="btn ghost"
              onClick={choosePhotoFolder}
              disabled={photoFolderSaving}
            >
              {photoFolderSaving ? 'Saving…' : 'Choose folder…'}
            </button>
            {settings.photo_folder_custom && (
              <button
                type="button"
                className="btn ghost"
                onClick={resetPhotoFolder}
                disabled={photoFolderSaving}
              >
                Use default folder
              </button>
            )}
          </div>
        )}
        {!canChooseFolder && (
          <p className="hint">Open Life OS on your Mac to choose a folder.</p>
        )}
        <form className="stack-form reminder-form" onSubmit={saveReminder}>
          <h3 className="sub">Photo reminder</h3>
          <label className="check reminder-check">
            <input
              type="checkbox"
              checked={reminderEnabled}
              onChange={(e) => {
                setReminderEnabled(e.target.checked);
                setPhotoMessage('');
              }}
            />
            <span>Send a Mac notification when today has no photo</span>
          </label>
          <label className="field narrow-field">
            <span>Reminder time</span>
            <input
              type="time"
              value={reminderTime}
              onChange={(e) => {
                setReminderTime(e.target.value);
                setPhotoMessage('');
              }}
              required
              disabled={!reminderEnabled}
            />
          </label>
          <div className="row wrap">
            <button
              className="btn primary"
              type="submit"
              disabled={reminderSaving || !reminderTime}
            >
              {reminderSaving ? 'Saving…' : 'Save reminder'}
            </button>
            {photoMessage && (
              <span className="ok" role="status">
                {photoMessage}
              </span>
            )}
          </div>
        </form>
        <p className="hint">
          The app must be open or in the menu bar at this time. Allow Life OS in System Settings →
          Notifications if macOS asks.
        </p>
        {photoError && (
          <div className="alert" role="alert">
            {photoError}
          </div>
        )}
      </section>
      )}

      <HabitsSettingsCard
        fold={phoneWeb}
        open={openFold === 'habits'}
        onToggle={() => toggleFold('habits')}
      />

      <SettingsSection
        fold={phoneWeb}
        open={openFold === 'backup'}
        onToggle={() => toggleFold('backup')}
        title="Backup"
        summary="Download or restore"
      >
        <h2>Backup</h2>
        {phoneWeb ? (
          <p className="muted">
            Life OS saves a backup file each day. Download a copy or restore a backup file.
          </p>
        ) : (
          <p className="muted">
            Life OS saves a backup file by itself each day. The files sit in the <code>backups</code>{' '}
            folder inside your data folder, and the app keeps the last 30 days. You can also download
            a copy now. It holds your habit setup and ticks, daily plans, general to-do list, day
            ratings and notes, weekly reviews, and saved recipes. Your Notion token and Google
            connection details are not included.
          </p>
        )}
        {!phoneWeb && (
        <form className="stack-form auto-backup-form" onSubmit={saveAutoBackup}>
          <h3 className="sub">Automatic backup folder</h3>
          <label className="check reminder-check">
            <input
              type="checkbox"
              checked={autoEnabled}
              onChange={(e) => {
                setAutoEnabled(e.target.checked);
                setAutoMessage('');
                setAutoError('');
              }}
            />
            <span>Save a backup file each day in a folder I choose</span>
          </label>
          <label className="field">
            <span>Backup folder</span>
            <div className="row wrap backup-folder-row">
              <input
                className="grow"
                value={autoFolder}
                onChange={(e) => {
                  setAutoFolder(e.target.value);
                  setAutoMessage('');
                  setAutoError('');
                }}
                placeholder={
                  canChooseBackupFolder
                    ? 'Pick a folder for your daily backups'
                    : '/Users/you/Documents/Life OS Backups'
                }
                spellCheck="false"
                aria-label="Backup folder path"
              />
              {canChooseBackupFolder && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={chooseBackupFolder}
                  disabled={autoSaving}
                >
                  Choose folder…
                </button>
              )}
            </div>
          </label>
          <div className="row wrap">
            <button className="btn primary" type="submit" disabled={autoSaving}>
              {autoSaving ? 'Saving…' : 'Save backup settings'}
            </button>
            {settings.auto_backup_folder && (
              <button
                type="button"
                className="btn ghost"
                onClick={runAutoBackupNow}
                disabled={autoRunning || autoSaving}
              >
                {autoRunning ? 'Saving backup…' : 'Back up now'}
              </button>
            )}
            {autoMessage && (
              <span className="ok" role="status">
                {autoMessage}
              </span>
            )}
          </div>
          {settings.auto_backup_enabled &&
            settings.auto_backup_folder &&
            !settings.auto_backup_folder_exists &&
            !settings.auto_backup_last_error &&
            !autoError && (
              <div className="alert" role="alert">
                That backup folder does not exist right now. Pick a folder that is there.
              </div>
            )}
          {!autoError && settings.auto_backup_enabled && settings.auto_backup_last_error && (
            <div className="alert" role="alert">
              {settings.auto_backup_last_error}
            </div>
          )}
          {settings.auto_backup_last_date &&
            !(settings.auto_backup_enabled && settings.auto_backup_last_error) && (
              <p className="hint">
                Last automatic backup: {dayLabel(settings.auto_backup_last_date)}. The folder
                keeps the newest 30 files.
              </p>
            )}
          {autoError && (
            <div className="alert" role="alert">
              {autoError}
            </div>
          )}
          <p className="hint">
            Each day Life OS writes <code>life-os-backup-YYYY-MM-DD.json</code> into the folder.
            The file holds the same data as Download backup.
          </p>
        </form>
        )}
        <div className="row wrap">
          <a
            className="btn primary"
            href={`/api/export?tz=${encodeURIComponent(timeZoneName())}`}
            download
          >
            Download backup
          </a>
          <button
            type="button"
            className="btn ghost"
            onClick={() => backupInputRef.current?.click()}
            disabled={restoreBusy}
          >
            {restoreBusy && !restoreFile ? 'Checking…' : 'Restore backup…'}
          </button>
          <input
            ref={backupInputRef}
            type="file"
            accept=".json,application/json"
            onChange={onBackupFile}
            hidden
          />
        </div>
        {!phoneWeb && (
          <p className="hint">
            Restore reads a backup file, shows what it will replace, and saves a safety copy before
            changing anything. Notion and Google connections stay as they are.
          </p>
        )}
        {restoreError && (
          <div className="alert" role="alert">
            {restoreError}
          </div>
        )}
        {restoreMessage && (
          <div className="alert success" role="status">
            {restoreMessage}
          </div>
        )}
        {restoreFile && (
          <div className="restore-preview">
            <h3 className="sub">Restore this backup?</h3>
            <p className="muted small">
              {restoreFile.fileName}
              {restoreFile.exported_at ? ` · from ${backupDateLabel(restoreFile.exported_at)}` : ''}
            </p>
            <p>This backup has {countText(restoreFile.counts)}.</p>
            <p className="muted small">
              Your current data has {countText(restoreFile.current)}. Restoring replaces these with
              the backup.
            </p>
            <div className="row wrap">
              <button
                type="button"
                className="btn primary"
                onClick={confirmRestore}
                disabled={restoreBusy}
              >
                {restoreBusy ? 'Restoring…' : 'Restore this backup'}
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={resetRestore}
                disabled={restoreBusy}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </SettingsSection>

      {!hosted && <WebsiteSyncCard onSynced={onSynced} />}

      {!hosted && <PhoneCodeCard />}

      {!hosted && (
      <section className="card">
        <h2>Updates</h2>
        <p className="muted">
          Life OS checks for a new version from Git each time it opens. It pulls and builds the new
          code by itself. The Mac app loads its window and web files from the <code>life-os</code>{' '}
          folder too, so updates arrive without rebuilding or replacing the app. Use the button
          below or <strong>Check for Updates…</strong> in the Life OS menu to check at any time.
          The <code>start-life-os.command</code> file also pulls the latest version before it
          starts.
        </p>
        <div className="row wrap">
          <button
            type="button"
            className="btn primary"
            onClick={checkUpdates}
            disabled={checkingUpdates}
          >
            {checkingUpdates ? 'Checking for updates…' : 'Check for updates'}
          </button>
        </div>
        {checkingUpdates && (
          <p className="hint">
            Life OS is getting the newest code and building it. This can take a minute.
          </p>
        )}
        {updateNote && updateNote.kind === 'ok' && (
          <div className="alert success" role="status">
            {updateNote.text}
          </div>
        )}
        {updateNote && updateNote.kind === 'error' && (
          <div className="alert" role="alert">
            {updateNote.text}
          </div>
        )}
        {updateNote && updateNote.kind === 'info' && (
          <p className="hint" role="status">
            {updateNote.text}
          </p>
        )}
      </section>
      )}

      {hosted && (
        <SettingsSection
          fold={phoneWeb}
          open={openFold === 'password'}
          onToggle={() => toggleFold('password')}
          title="Password"
          summary="Signed in"
        >
          <h2>Password</h2>
          <p className="muted">
            {phoneWeb
              ? codeRequired
                ? 'You sign in with your password and the 6-digit code from your Mac. This phone stays signed in for 1 year.'
                : 'You sign in with your password. This phone stays signed in for 1 year.'
              : codeRequired
                ? 'This Life OS site asks for your password and the 6-digit code from Life OS on your Mac before it shows any data. Your browser stays signed in for 1 year, or until you sign out.'
                : 'This Life OS site asks for your password before it shows any data. Your browser stays signed in for 1 year, or until you sign out.'}
          </p>
          <div className="row wrap">
            <button type="button" className="btn ghost" onClick={onSignOut}>
              Sign out
            </button>
          </div>
        </SettingsSection>
      )}

      <SettingsSection
        fold={phoneWeb}
        open={openFold === 'about'}
        onToggle={() => toggleFold('about')}
        title="About"
      >
        <h2>About</h2>
        {hosted ? (
          phoneWeb ? (
            <p className="muted small">
              Life OS keeps your records on this server and saves a backup each day. Only
              workout weights and reps go to Notion.
            </p>
          ) : (
            <p className="muted small">
              Life OS keeps your records in the data folder on its server. It saves a backup file
              each day in the <code>backups</code> folder inside it. No account is needed beyond
              your {codeRequired ? 'site password and the code from your Mac' : 'site password'}. Only
              workout weights and reps go to Notion, and Notion works only after you connect it
              yourself.
            </p>
          )
        ) : (
          <p className="muted small">
            Life OS keeps your records in a local data folder on this Mac. The desktop app stores
            it at <code>~/Library/Application Support/Life OS/data</code>, with daily backups in
            the <code>backups</code> folder inside it. No account is needed. Only workout weights
            and reps go to Notion, and Life OS only reads your Google Calendar for the Dashboard
            preview. Each one works only after you connect it yourself.
          </p>
        )}
      </SettingsSection>

      {phoneWeb && <HelperSheet open={helperOpen} onClose={() => setHelperOpen(false)} />}
    </div>
  );
}
