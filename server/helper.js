// The Helper: notes from the phone web app go to GitHub issues in the life-os
// repo, where the Helper can pick them up. Set LIFEOS_HELPER_TOKEN on the
// server (or save a token in the Helper sheet) to post notes with one tap.
// The token never goes into a backup file and never goes back to the browser.
import { db, getSetting, setSetting, deleteSetting } from './db.js';

const DEFAULT_REPO = 'nrnerfguy/life-os';
const TEXT_MIN = 2;
const TEXT_MAX = 2000;
const TOKEN_RE = /^[\x21-\x7e]{20,500}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const LIST_LIMIT = 10;
const REFRESH_LIMIT = 5;
const COLUMNS = 'id, text, created_at, issue_number, issue_url, issue_state, last_error';

export class HelperError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'HelperError';
    this.status = status;
  }
}

function apiBase() {
  return String(process.env.LIFEOS_HELPER_API || 'https://api.github.com')
    .trim()
    .replace(/\/+$/, '');
}

export function helperRepo() {
  const raw = String(process.env.LIFEOS_HELPER_REPO || DEFAULT_REPO).trim();
  return REPO_RE.test(raw) ? raw : DEFAULT_REPO;
}

export function helperToken() {
  const envToken = String(process.env.LIFEOS_HELPER_TOKEN || '').trim();
  if (TOKEN_RE.test(envToken)) return { token: envToken, source: 'env' };
  const saved = String(getSetting('helper_github_token') || '').trim();
  if (TOKEN_RE.test(saved)) return { token: saved, source: 'saved' };
  return { token: '', source: '' };
}

export function helperStatus() {
  const { token, source } = helperToken();
  return { configured: Boolean(token), source, repo: helperRepo() };
}

function publicRequest(row) {
  return {
    id: row.id,
    text: row.text,
    created_at: row.created_at,
    sent: Boolean(row.issue_url),
    done: row.issue_state === 'closed',
    issue_number: row.issue_number || null,
    issue_url: row.issue_url || '',
    error: row.last_error || '',
  };
}

function requestById(id) {
  const row = db.prepare(`SELECT ${COLUMNS} FROM helper_requests WHERE id = ?`).get(id);
  return row ? publicRequest(row) : null;
}

export function cleanHelperText(raw) {
  if (typeof raw !== 'string') throw new HelperError('Write a note for the Helper first.');
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  if (text.length < TEXT_MIN) throw new HelperError('Write a note for the Helper first.');
  if (text.length > TEXT_MAX) {
    throw new HelperError(`That note is too long. Keep it to ${TEXT_MAX} characters or less.`);
  }
  return text;
}

export function insertHelperRequest(text) {
  const createdAt = new Date().toISOString();
  const info = db
    .prepare('INSERT INTO helper_requests (text, created_at) VALUES (?, ?)')
    .run(text, createdAt);
  return requestById(Number(info.lastInsertRowid));
}

export function listHelperRequests() {
  return db
    .prepare(`SELECT ${COLUMNS} FROM helper_requests ORDER BY id DESC LIMIT ?`)
    .all(LIST_LIMIT)
    .map(publicRequest);
}

function issueTitle(text) {
  const line = text.split('\n').map((part) => part.trim()).find(Boolean) || 'New note';
  const clean = line.replace(/\s+/g, ' ');
  return `Helper: ${clean.length > 80 ? `${clean.slice(0, 77).trimEnd()}…` : clean}`;
}

function issueBody(text, createdAt) {
  const when = String(createdAt || '').replace('T', ' ').slice(0, 16);
  return `${text}\n\n---\nSent from the Helper in the Life OS phone web app${
    when ? ` (${when} UTC)` : ''
  }.`;
}

async function githubFetch(pathname, { token, method = 'GET', body, timeout = 12000 } = {}) {
  return fetch(`${apiBase()}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'life-os-helper',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
}

function githubErrorMessage(status) {
  const repo = helperRepo();
  if (status === 401) return 'GitHub did not accept the token. Check the token and try again.';
  if (status === 403) {
    return 'GitHub refused the token for this repo. Check that it has Issues read and write, then try again.';
  }
  if (status === 404) {
    return `GitHub could not find the ${repo} repo for this token. Check the repo and the token access.`;
  }
  if (status === 410) {
    return `Issues are off for the ${repo} repo. Turn on Issues on GitHub, then try again.`;
  }
  if (status === 429) return 'GitHub is busy right now. Wait a minute, then try again.';
  if (status === 422) {
    return 'GitHub did not accept the note. Change the note a little, then try again.';
  }
  return 'GitHub did not accept the note. Try again in a moment.';
}

async function createGitHubIssue({ token, text, createdAt }) {
  let res;
  try {
    res = await githubFetch(`/repos/${helperRepo()}/issues`, {
      token,
      method: 'POST',
      body: { title: issueTitle(text), body: issueBody(text, createdAt) },
    });
  } catch {
    throw new HelperError(
      'Life OS could not reach GitHub. Check the internet connection, then try again.',
      502
    );
  }
  if (!res.ok) {
    // GitHub sends 403 for a token without access and for the rate limit.
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      throw new HelperError('GitHub is busy right now. Wait a minute, then try again.', 502);
    }
    throw new HelperError(githubErrorMessage(res.status), 502);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  const number = Number(data?.number);
  if (!Number.isInteger(number) || number <= 0) {
    throw new HelperError('GitHub did not send back the new issue. Try again in a moment.', 502);
  }
  return {
    number,
    url:
      typeof data.html_url === 'string' && data.html_url
        ? data.html_url
        : `https://github.com/${helperRepo()}/issues/${number}`,
    state: data.state === 'closed' ? 'closed' : 'open',
  };
}

// Try to post one saved note. A failure stays on the note, so the user can try
// again without typing the note a second time.
export async function trySendHelperRequest(id) {
  const row = db
    .prepare('SELECT id, text, created_at, issue_url FROM helper_requests WHERE id = ?')
    .get(id);
  if (!row) throw new HelperError('That note is not there any more.', 404);
  if (row.issue_url) return requestById(row.id);
  const { token } = helperToken();
  if (!token) return requestById(row.id);
  try {
    const issue = await createGitHubIssue({ token, text: row.text, createdAt: row.created_at });
    db.prepare(
      'UPDATE helper_requests SET issue_number = ?, issue_url = ?, issue_state = ?, last_error = ? WHERE id = ?'
    ).run(issue.number, issue.url, issue.state, '', row.id);
  } catch (err) {
    const message =
      err instanceof HelperError
        ? err.message
        : 'Life OS could not send the note to GitHub. Try again.';
    db.prepare('UPDATE helper_requests SET last_error = ? WHERE id = ?').run(message, row.id);
  }
  return requestById(row.id);
}

// Check the newest open issues, so a note shows "Done" after the Helper closes it.
export async function refreshHelperIssueStates() {
  const { token } = helperToken();
  if (!token) return;
  const rows = db
    .prepare(
      "SELECT id, issue_number FROM helper_requests WHERE issue_url <> '' AND issue_state <> 'closed' AND issue_number IS NOT NULL ORDER BY id DESC LIMIT ?"
    )
    .all(REFRESH_LIMIT);
  if (rows.length === 0) return;
  await Promise.all(
    rows.map(async (row) => {
      try {
        const res = await githubFetch(`/repos/${helperRepo()}/issues/${row.issue_number}`, {
          token,
          timeout: 4000,
        });
        if (!res.ok) return;
        const data = await res.json();
        const state = data?.state === 'closed' ? 'closed' : data?.state === 'open' ? 'open' : '';
        if (!state) return;
        db.prepare('UPDATE helper_requests SET issue_state = ? WHERE id = ?').run(state, row.id);
      } catch {
        // Keep the last known state. The next open tries again.
      }
    })
  );
}

export async function saveHelperToken(raw) {
  const token = String(raw ?? '').trim();
  if (!token) throw new HelperError('Paste a GitHub token first.');
  if (!TOKEN_RE.test(token)) {
    throw new HelperError('That does not look like a GitHub token. Copy it again from GitHub.');
  }
  let res;
  try {
    res = await githubFetch(`/repos/${helperRepo()}`, { token, timeout: 10000 });
  } catch {
    throw new HelperError(
      'Life OS could not reach GitHub. Check the internet connection, then try again.',
      502
    );
  }
  if (res.status === 401) {
    throw new HelperError('GitHub did not accept that token. Copy it again from GitHub.');
  }
  if (res.status === 404) {
    throw new HelperError(
      `GitHub could not find the ${helperRepo()} repo for that token. Check that the token can use this repo.`
    );
  }
  if (!res.ok) {
    throw new HelperError('GitHub could not check that token right now. Try again in a moment.', 502);
  }
  setSetting('helper_github_token', token);
  return helperStatus();
}

export function clearHelperToken() {
  deleteSetting('helper_github_token');
  return helperStatus();
}

export async function sendNote(text) {
  const clean = cleanHelperText(text);
  const row = insertHelperRequest(clean);
  return trySendHelperRequest(row.id);
}
