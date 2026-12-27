import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';

const FALLBACK_REPO = 'nrnerfguy/life-os';
const POLL_MS = 8000;

function issueTitle(text) {
  const line = text.split('\n').map((part) => part.trim()).find(Boolean) || 'New note';
  const clean = line.replace(/\s+/g, ' ');
  return `Helper: ${clean.length > 80 ? `${clean.slice(0, 77).trimEnd()}…` : clean}`;
}

// Used when one-tap send is off: open a ready GitHub issue in the browser.
function githubNewIssueUrl(repo, text) {
  const body = `${text}\n\n---\nSent from the Helper in the Life OS phone web app.`;
  const query = `title=${encodeURIComponent(issueTitle(text))}&body=${encodeURIComponent(body)}`;
  return `https://github.com/${repo || FALLBACK_REPO}/issues/new?${query}`;
}

function timeLabel(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function stateLabel(request) {
  if (request.done) return { text: 'Done', className: 'done' };
  if (request.state === 'working') return { text: 'Working…', className: 'working' };
  if (request.state === 'setup') return { text: 'Setup needed', className: 'failed' };
  if (request.state === 'failed') return { text: 'Not done', className: 'failed' };
  if (request.sent) return { text: 'Posted', className: 'sent' };
  if (request.error) return { text: 'Not posted', className: 'failed' };
  return { text: 'Not posted yet', className: '' };
}

function postedNotice(request) {
  return `Sent as issue #${request.issue_number}. The Helper starts on it by itself.`;
}

const STALE_MS = 10 * 60 * 1000;

function isStale(request) {
  // Count from the last state change, so Try again starts a fresh 10 minutes.
  const since = new Date(request.state_at || request.created_at).getTime();
  return !Number.isNaN(since) && Date.now() - since > STALE_MS;
}

function needsHelp(request) {
  return Boolean(request.sent && !request.done && (request.state === 'failed' || request.state === 'setup'));
}

// A note still waiting or working after 10 minutes probably lost its run.
// The user can ask for another try, the same as for a stopped note.
function isStuck(request) {
  return Boolean(request.sent && !request.done && !needsHelp(request) && isStale(request));
}

function isActive(request) {
  return Boolean(request.sent && !request.done && !needsHelp(request) && !isStale(request));
}

function canTryAgain(request, configured) {
  return Boolean(configured && (needsHelp(request) || isStuck(request)));
}

// Phone web app only. A bottom sheet where the user writes a fix or a new idea.
// The note is saved on the server and goes to GitHub issues. A GitHub Actions
// workflow reads the issue, makes the change by itself, and closes the issue.
export default function HelperSheet({ open, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [posted, setPosted] = useState(null);
  const [busyId, setBusyId] = useState(0);
  const [token, setToken] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [setupMessage, setSetupMessage] = useState('');
  const closeRef = useRef(null);
  const panelRef = useRef(null);
  const lastFocus = useRef(null);

  async function load(silent = false) {
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const result = await api.get('/helper');
      setData(result);
    } catch (err) {
      if (!silent) setLoadError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return undefined;
    load();
    setError('');
    setNotice('');
    setPosted(null);
    setSetupOpen(false);
    setToken('');
    setSetupError('');
    setSetupMessage('');
    lastFocus.current = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // Keep keyboard and screen-reader focus inside the sheet while it is open.
    const root = document.getElementById('root');
    if (root) root.inert = true;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;
      const focusable = [
        ...panelRef.current.querySelectorAll(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ),
      ].filter((el) => el.getClientRects().length > 0);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const inside = panelRef.current.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const frame = requestAnimationFrame(() => {
      if (closeRef.current) closeRef.current.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      if (root) root.inert = false;
      document.removeEventListener('keydown', onKey);
      const target = lastFocus.current;
      if (target && typeof target.focus === 'function') target.focus();
    };
    // Run when the sheet opens or closes, not when the parent renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // While a note is on its way, check GitHub every few seconds so the sheet
  // moves from Working to Done (or tells the user why it stopped) by itself.
  const activeKey =
    open && data
      ? (data.requests || [])
          .filter(isActive)
          .map((item) => `${item.id}:${item.state}`)
          .join(',')
      : '';
  useEffect(() => {
    if (!activeKey) return undefined;
    const timer = setInterval(() => {
      load(true);
    }, POLL_MS);
    return () => clearInterval(timer);
    // Only restart the timer when a note changes state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  if (!open) return null;

  const repo = data?.repo || FALLBACK_REPO;
  const configured = Boolean(data?.configured);
  const requests = data?.requests || [];

  function replaceRequest(request) {
    setData((current) => ({
      ...(current || { configured: false, source: '', repo: FALLBACK_REPO, requests: [] }),
      requests: [request, ...((current?.requests) || []).filter((item) => item.id !== request.id)].slice(
        0,
        10
      ),
    }));
  }

  function updateRequest(request) {
    setData((current) => ({
      ...current,
      requests: (current?.requests || []).map((item) => (item.id === request.id ? request : item)),
    }));
  }

  async function send(event) {
    event.preventDefault();
    if (sending) return;
    const note = text.trim();
    if (note.length < 2) {
      setError('Write a note for the Helper first.');
      return;
    }
    setSending(true);
    setError('');
    setNotice('');
    setSetupMessage('');
    setPosted(null);
    try {
      const result = await api.post('/helper/requests', { text: note });
      const request = result.request;
      setText('');
      setPosted(request);
      replaceRequest(request);
      if (request.sent) setNotice(postedNotice(request));
      else if (request.error) setError(request.error);
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  async function retry(id) {
    if (busyId) return;
    setBusyId(id);
    setError('');
    setNotice('');
    setSetupMessage('');
    try {
      const result = await api.post(`/helper/requests/${id}/send`, {});
      const request = result.request;
      updateRequest(request);
      setPosted((current) => (current && current.id === request.id ? request : current));
      if (request.sent) setNotice(postedNotice(request));
      else if (request.error) setError(request.error);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(0);
    }
  }

  async function retryIssue(id) {
    if (busyId) return;
    setBusyId(id);
    setError('');
    setNotice('');
    setSetupMessage('');
    try {
      const result = await api.post(`/helper/requests/${id}/retry`, {});
      updateRequest(result.request);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(0);
    }
  }

  async function saveToken(event) {
    event.preventDefault();
    if (savingToken) return;
    setSavingToken(true);
    setSetupError('');
    setSetupMessage('');
    setNotice('');
    setError('');
    setPosted(null);
    try {
      const result = await api.put('/helper/token', { token: token.trim() });
      setData((current) => ({ ...(current || {}), ...result }));
      setToken('');
      setSetupOpen(false);
      setSetupMessage('One-tap send is on. Notes now go to GitHub with one tap.');
    } catch (err) {
      setSetupError(err.message);
    } finally {
      setSavingToken(false);
    }
  }

  async function removeToken() {
    if (savingToken) return;
    setSavingToken(true);
    setSetupError('');
    setSetupMessage('');
    setNotice('');
    setError('');
    setPosted(null);
    try {
      const result = await api.del('/helper/token');
      setData((current) => ({ ...(current || {}), ...result }));
      setSetupMessage('One-tap send is off.');
    } catch (err) {
      setSetupError(err.message);
    } finally {
      setSavingToken(false);
    }
  }

  return createPortal(
    <div
      className="helper-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="helper-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="helper-title"
        ref={panelRef}
      >
        <div className="helper-grab" aria-hidden="true" />
        <div className="helper-head">
          <h2 id="helper-title">Helper</h2>
          <button
            type="button"
            className="helper-close"
            onClick={onClose}
            aria-label="Close Helper"
            ref={closeRef}
          >
            ×
          </button>
        </div>
        <p className="helper-copy">
          Send a fix or a new idea for Life OS. The Helper makes the change by itself. Watch the
          status here.
        </p>

        {!data && !loadError && <p className="hint">Loading…</p>}
        {loadError && (
          <div className="alert" role="alert">
            {loadError}{' '}
            <button type="button" className="btn ghost small" onClick={() => load()} disabled={loading}>
              {loading ? 'Trying…' : 'Try again'}
            </button>
          </div>
        )}

        {data && (
          <>
            <form className="helper-form" onSubmit={send}>
              <textarea
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  if (error) setError('');
                  if (notice) setNotice('');
                }}
                placeholder="For example: make the Tracker show one week."
                maxLength={2000}
                rows={4}
                aria-label="Note for the Helper"
                disabled={sending}
              />
              <button
                type="submit"
                className="btn primary"
                disabled={sending || text.trim().length < 2}
              >
                {sending ? 'Sending…' : 'Send to Helper'}
              </button>
            </form>
            <p className="hint helper-privacy">
              Your note becomes a public issue in {repo} on GitHub. The free AI service reads it
              and the repo code. Do not add private data.
            </p>
            {error && (
              <div className="alert" role="alert">
                {error}
              </div>
            )}
            {notice && (
              <div className="alert success" role="status">
                {notice}
              </div>
            )}
            {posted && !posted.sent && !posted.error && (
              <div className="helper-result">
                <p>Saved. Post it on GitHub so the Helper can see it.</p>
                <a
                  className="btn primary"
                  href={githubNewIssueUrl(repo, posted.text)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Post on GitHub
                </a>
              </div>
            )}

            {requests.length > 0 && (
              <div className="helper-recent">
                <h3>Recent notes</h3>
                <ul className="helper-list">
                  {requests.map((request) => {
                    const status = stateLabel(request);
                    return (
                      <li className="helper-item" key={request.id}>
                        <p className="helper-item-text">{request.text}</p>
                        <div className="helper-item-meta">
                          <span className={`helper-state ${status.className}`}>{status.text}</span>
                          {request.issue_url ? (
                            <a
                              className="helper-issue-link"
                              href={request.issue_url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              #{request.issue_number}
                            </a>
                          ) : null}
                          <span>{timeLabel(request.created_at)}</span>
                        </div>
                        {!request.sent && (
                          <div className="helper-item-actions">
                            {configured ? (
                              <button
                                type="button"
                                className="btn ghost small"
                                onClick={() => retry(request.id)}
                                disabled={busyId === request.id}
                              >
                                {busyId === request.id ? 'Sending…' : 'Try again'}
                              </button>
                            ) : (
                              <a
                                className="btn ghost small"
                                href={githubNewIssueUrl(repo, request.text)}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Post on GitHub
                              </a>
                            )}
                          </div>
                        )}
                        {request.error && !request.sent && (
                          <p className="helper-item-error">{request.error}</p>
                        )}
                        {needsHelp(request) && (
                          <p className="helper-item-note">
                            {request.state === 'setup'
                              ? 'Automatic changes need the free AI key. Steps are in Helper setup below.'
                              : 'The Helper could not do this one by itself. Open a chat and ask it to check Helper notes.'}
                          </p>
                        )}
                        {isStuck(request) && (
                          <p className="helper-item-note">
                            No answer yet. Tap Try again to run this note once more.
                          </p>
                        )}
                        {canTryAgain(request, configured) && (
                          <div className="helper-item-actions">
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => retryIssue(request.id)}
                              disabled={busyId === request.id}
                            >
                              {busyId === request.id ? 'Sending…' : 'Try again'}
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className="helper-setup">
              <button
                type="button"
                className="helper-setup-toggle"
                aria-expanded={setupOpen}
                onClick={() => {
                  setSetupOpen((value) => !value);
                  setSetupError('');
                  setSetupMessage('');
                }}
              >
                <span>Helper setup</span>
                <span className="helper-setup-chev" aria-hidden="true" />
              </button>
              {setupOpen && (
                <div className="helper-setup-body">
                  <div className="helper-setup-block">
                    <h3>Make changes by itself</h3>
                    {data.workflow_installed === true ? (
                      <p className="hint">
                        The workflow file is on GitHub. You only need the free AI key.
                      </p>
                    ) : (
                      <p className="hint">
                        The Helper needs the workflow file on GitHub and a free Google AI Studio
                        key. GitHub keeps the key. It does not go on this server.
                      </p>
                    )}
                    <ol className="helper-setup-steps">
                      {data.workflow_installed !== true && (
                        <li>
                          Tap{' '}
                          <a href="/api/helper/workflow" target="_blank" rel="noreferrer">
                            Add workflow file
                          </a>
                          , then tap Commit changes on GitHub. Do this once.
                        </li>
                      )}
                      <li>
                        Open{' '}
                        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
                          aistudio.google.com/apikey
                        </a>{' '}
                        and make a free API key.
                      </li>
                      <li>
                        Open the{' '}
                        <a
                          href={`https://github.com/${repo}/settings/secrets/actions`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Actions secrets page
                        </a>{' '}
                        for {repo}. Tap New repository secret. Name it HELPER_AI_KEY. Paste the key
                        and save.
                      </li>
                    </ol>
                  </div>
                  <div className="helper-setup-block">
                    <h3>One-tap send</h3>
                    {configured ? (
                      <>
                        <p className="hint">
                          {data.source === 'env'
                            ? `Notes go to github.com/${repo} with one tap. The token is set in Railway as LIFEOS_HELPER_TOKEN.`
                            : `Notes go to github.com/${repo} with one tap. The token is saved on this server and left out of backups.`}
                        </p>
                        {data.source === 'saved' && (
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={removeToken}
                            disabled={savingToken}
                          >
                            {savingToken ? 'Working…' : 'Turn off one-tap send'}
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <p className="hint">
                          Send notes with one tap: paste a GitHub token for the {repo} repo.
                        </p>
                        <ol className="helper-setup-steps">
                          <li>
                            In GitHub, open Settings → Developer settings → Personal access tokens →
                            Fine-grained tokens.
                          </li>
                          <li>Make a token for the {repo} repo with Issues read and write.</li>
                          <li>Paste it here and save.</li>
                        </ol>
                        <form className="helper-token-form" onSubmit={saveToken}>
                          <input
                            type="password"
                            value={token}
                            onChange={(event) => {
                              setToken(event.target.value);
                              if (setupError) setSetupError('');
                            }}
                            placeholder="github_pat_…"
                            aria-label="GitHub token"
                            autoComplete="off"
                            autoCapitalize="none"
                            spellCheck="false"
                            disabled={savingToken}
                          />
                          <button
                            type="submit"
                            className="btn soft"
                            disabled={savingToken || token.trim().length < 20}
                          >
                            {savingToken ? 'Checking…' : 'Save'}
                          </button>
                        </form>
                      </>
                    )}
                  </div>
                  {setupError && (
                    <div className="alert" role="alert">
                      {setupError}
                    </div>
                  )}
                </div>
              )}
            </div>
            {setupMessage && (
              <div className="alert success" role="status">
                {setupMessage}
              </div>
            )}
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
