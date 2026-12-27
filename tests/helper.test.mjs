import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];
const mocks = [];
const GOOD_TOKEN = 'github_pat_test_token_1234567890';
const READ_ONLY_TOKEN = 'github_pat_read_only_token_1234567890';

after(() => {
  for (const server of servers) {
    try {
      server.child.kill();
    } catch {}
    try {
      fs.rmSync(server.dir, { recursive: true, force: true });
    } catch {}
  }
  for (const mock of mocks) {
    try {
      mock.server.close();
    } catch {}
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// A small fake GitHub API: it knows one repo and its issues.
function startMockGithub() {
  const state = {
    repo: 'nrnerfguy/life-os',
    issues: [],
    nextNumber: 7,
    failCreate: false,
    failComment: false,
    workflowFile: false,
    closed: new Set(),
    calls: [],
    tokens: new Set([GOOD_TOKEN, READ_ONLY_TOKEN]),
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const send = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      let body = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = null;
        }
      }
      state.calls.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization || '',
        body,
      });
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const parts = String(req.url).split('?')[0].split('/').filter(Boolean);
      if (parts[0] !== 'repos' || `${parts[1]}/${parts[2]}` !== state.repo) {
        return send(404, { message: 'Not Found' });
      }
      // The workflow file check works without a token, like a public repo.
      if (req.method === 'GET' && parts[3] === 'contents') {
        if (!state.workflowFile) return send(404, { message: 'Not Found' });
        return send(200, {
          type: 'file',
          name: 'helper.yml',
          path: '.github/workflows/helper.yml',
        });
      }
      if (!state.tokens.has(token)) return send(401, { message: 'Bad credentials' });
      if (req.method === 'GET' && parts.length === 3) {
        return send(200, { full_name: state.repo, has_issues: true });
      }
      if (req.method === 'POST' && parts[3] === 'issues' && parts.length === 4) {
        if (token === READ_ONLY_TOKEN) {
          res.writeHead(403, {
            'Content-Type': 'application/json',
            'x-ratelimit-remaining': '40',
          });
          return res.end(JSON.stringify({ message: 'Resource not accessible by personal access token' }));
        }
        if (state.failCreate) return send(500, { message: 'Server error' });
        const number = state.nextNumber;
        state.nextNumber += 1;
        const issue = {
          number,
          html_url: `https://github.com/${state.repo}/issues/${number}`,
          state: 'open',
          title: body?.title || '',
          body: body?.body || '',
          labels: [],
          comments: [],
        };
        state.issues.push(issue);
        return send(201, issue);
      }
      if (req.method === 'POST' && parts[3] === 'issues' && parts[5] === 'comments' && parts.length === 6) {
        if (token === READ_ONLY_TOKEN) {
          res.writeHead(403, {
            'Content-Type': 'application/json',
            'x-ratelimit-remaining': '40',
          });
          return res.end(JSON.stringify({ message: 'Resource not accessible by personal access token' }));
        }
        if (state.failComment) return send(500, { message: 'Server error' });
        const issue = state.issues.find((item) => item.number === Number(parts[4]));
        if (!issue) return send(404, { message: 'Not Found' });
        issue.comments.push(body?.body || '');
        return send(201, { id: issue.comments.length });
      }
      if (req.method === 'GET' && parts[3] === 'issues' && parts.length === 5) {
        const issue = state.issues.find((item) => item.number === Number(parts[4]));
        if (!issue) return send(404, { message: 'Not Found' });
        return send(200, {
          number: issue.number,
          html_url: issue.html_url,
          state: state.closed.has(issue.number) ? 'closed' : 'open',
          labels: issue.labels.map((name) => ({ name })),
        });
      }
      return send(404, { message: 'Not Found' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const mock = { server, state, base: `http://127.0.0.1:${server.address().port}` };
      mocks.push(mock);
      resolve(mock);
    });
  });
}

async function startServer(extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-helper-test-'));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dir,
      PORT: String(port),
      HOST: '127.0.0.1',
      DIST_DIR: path.join(os.tmpdir(), 'lifeos-no-dist-for-tests'),
      LIFEOS_PASSWORD: '',
      LIFEOS_CODE_SECRET: '',
      LIFEOS_SYNC_KEY: '',
      LIFEOS_HELPER_TOKEN: '',
      LIFEOS_HELPER_REPO: '',
      TRUST_PROXY: '',
      ...extraEnv,
    },
    stdio: 'ignore',
  });
  const server = { child, dir, base: `http://127.0.0.1:${port}` };
  servers.push(server);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('The test server stopped early.');
    try {
      const res = await fetch(server.base + '/api/auth/status');
      if (res.ok) return server;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('The test server did not start.');
}

const jsonHeaders = (extra = {}) => ({ 'Content-Type': 'application/json', ...extra });

test('the Helper saves notes and posts them to GitHub when a token is set', async () => {
  const github = await startMockGithub();
  const server = await startServer({ LIFEOS_HELPER_API: github.base });
  const url = (p) => server.base + p;
  const post = (p, body) =>
    fetch(url(p), { method: 'POST', headers: jsonHeaders(), body: JSON.stringify(body) });
  const put = (p, body) =>
    fetch(url(p), { method: 'PUT', headers: jsonHeaders(), body: JSON.stringify(body) });

  // No token yet: the Helper is still there and the repo name comes back.
  let res = await fetch(url('/api/helper'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    configured: false,
    source: '',
    repo: 'nrnerfguy/life-os',
    workflow_installed: false,
    requests: [],
  });

  // Empty and long notes are refused with a clear message.
  res = await post('/api/helper/requests', { text: '   ' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'Write a note for the Helper first.' });
  res = await post('/api/helper/requests', { text: { a: 1 } });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'Write a note for the Helper first.' });
  res = await post('/api/helper/requests', { text: 12345 });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'Write a note for the Helper first.' });
  res = await post('/api/helper/requests', { text: 'x'.repeat(2001) });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /2000/);

  // Without a token the note is saved, but nothing goes to GitHub.
  res = await post('/api/helper/requests', {
    text: '  Make the Tracker show one week.\r\nUse big rows.  ',
  });
  assert.equal(res.status, 201);
  let saved = (await res.json()).request;
  assert.equal(saved.id, 1);
  assert.equal(saved.text, 'Make the Tracker show one week.\nUse big rows.');
  assert.equal(saved.sent, false);
  assert.equal(saved.done, false);
  assert.equal(saved.error, '');
  assert.equal(github.state.issues.length, 0);

  // Bad tokens are refused before they are saved.
  res = await put('/api/helper/token', { token: 'short' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /token/i);
  res = await put('/api/helper/token', { token: 'github_pat_wrong_token_1234567890' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'GitHub did not accept that token. Copy it again from GitHub.');

  // A good token is checked with GitHub and never comes back to the browser.
  res = await put('/api/helper/token', { token: GOOD_TOKEN });
  assert.equal(res.status, 200);
  const statusText = await res.text();
  assert.ok(!statusText.includes(GOOD_TOKEN));
  assert.deepEqual(JSON.parse(statusText), {
    configured: true,
    source: 'saved',
    repo: 'nrnerfguy/life-os',
  });

  // The setup link opens GitHub's new-file page with the workflow filled in.
  res = await fetch(url('/api/helper/workflow'), { redirect: 'manual' });
  assert.equal(res.status, 302);
  const workflowLocation = res.headers.get('location') || '';
  assert.ok(
    workflowLocation.startsWith('https://github.com/nrnerfguy/life-os/new/main?filename=')
  );
  assert.ok(workflowLocation.includes(encodeURIComponent('.github/workflows/helper.yml')));
  const workflowYaml = new URL(workflowLocation).searchParams.get('value') || '';
  assert.ok(workflowYaml.includes('node scripts/helper-agent.mjs'));
  assert.ok(workflowYaml.includes("'/helper retry'"));
  assert.ok(workflowLocation.length < 8192);
  github.state.workflowFile = true;

  // A new note goes to GitHub with one step.
  res = await post('/api/helper/requests', {
    text: 'Fix the tick button\nIt is hard to tap.',
  });
  assert.equal(res.status, 201);
  let sent = (await res.json()).request;
  assert.equal(sent.id, 2);
  assert.equal(sent.sent, true);
  assert.equal(sent.done, false);
  assert.equal(sent.issue_number, 7);
  assert.equal(sent.issue_url, 'https://github.com/nrnerfguy/life-os/issues/7');
  assert.equal(sent.error, '');
  assert.equal(github.state.issues.length, 1);
  assert.equal(github.state.issues[0].title, 'Helper: Fix the tick button');
  assert.ok(github.state.issues[0].body.includes('Fix the tick button\nIt is hard to tap.'));
  assert.ok(github.state.issues[0].body.includes('Sent from the Helper in the Life OS phone web app'));
  assert.equal(github.state.calls.at(-1).auth, `Bearer ${GOOD_TOKEN}`);

  // The list shows both notes, newest first, and keeps the token out.
  res = await fetch(url('/api/helper'));
  const listedText = await res.text();
  assert.ok(!listedText.includes(GOOD_TOKEN));
  const listed = JSON.parse(listedText);
  assert.equal(listed.configured, true);
  assert.equal(listed.source, 'saved');
  assert.equal(listed.workflow_installed, true);
  assert.deepEqual(
    listed.requests.map((item) => [item.id, item.sent]),
    [
      [2, true],
      [1, false],
    ]
  );

  // Try again posts an older saved note once. A sent note is never posted twice.
  res = await post('/api/helper/requests/1/send', {});
  assert.equal(res.status, 200);
  saved = (await res.json()).request;
  assert.equal(saved.sent, true);
  assert.equal(saved.issue_number, 8);
  assert.equal(github.state.issues.length, 2);
  res = await post('/api/helper/requests/2/send', {});
  assert.equal(res.status, 200);
  assert.equal((await res.json()).request.issue_number, 7);
  assert.equal(github.state.issues.length, 2);
  res = await post('/api/helper/requests/9999/send', {});
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'That note is not there any more.' });
  res = await post('/api/helper/requests/abc/send', {});
  assert.equal(res.status, 404);

  // A new issue is open, so the note shows Posted.
  let listedNow = await (await fetch(url('/api/helper'))).json();
  assert.equal(listedNow.requests.find((item) => item.id === 2).state, 'open');

  // The workflow puts labels on the issue while it works and if it stops.
  const issue7 = github.state.issues.find((item) => item.number === 7);
  issue7.labels = ['helper-working'];
  listedNow = await (await fetch(url('/api/helper'))).json();
  assert.equal(listedNow.requests.find((item) => item.id === 2).state, 'working');
  assert.equal(listedNow.requests.find((item) => item.id === 2).done, false);
  issue7.labels = ['helper-setup'];
  listedNow = await (await fetch(url('/api/helper'))).json();
  assert.equal(listedNow.requests.find((item) => item.id === 2).state, 'setup');
  issue7.labels = ['helper-failed'];
  listedNow = await (await fetch(url('/api/helper'))).json();
  assert.equal(listedNow.requests.find((item) => item.id === 2).state, 'failed');

  // Try again asks the workflow to run the note once more.
  res = await post('/api/helper/requests/2/retry', {});
  assert.equal(res.status, 200);
  let retried = (await res.json()).request;
  assert.equal(retried.id, 2);
  assert.equal(retried.state, 'working');
  assert.equal(retried.done, false);
  assert.ok(!Number.isNaN(Date.parse(retried.state_at)));
  assert.deepEqual(issue7.comments, ['/helper retry']);
  res = await post('/api/helper/requests/9999/retry', {});
  assert.equal(res.status, 404);
  res = await post('/api/helper/requests/abc/retry', {});
  assert.equal(res.status, 404);
  github.state.failComment = true;
  res = await post('/api/helper/requests/2/retry', {});
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error, 'GitHub did not accept the note. Try again in a moment.');
  github.state.failComment = false;

  // When the workflow closes the issue, the note shows Done on the next open.
  issue7.labels = [];
  github.state.closed.add(7);
  const afterClose = await (await fetch(url('/api/helper'))).json();
  assert.equal(afterClose.requests.find((item) => item.id === 2).done, true);
  assert.equal(afterClose.requests.find((item) => item.id === 2).state, 'closed');
  assert.equal(afterClose.requests.find((item) => item.id === 1).done, false);
  res = await post('/api/helper/requests/2/retry', {});
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'That note is already done.');

  // Backup files leave the saved token out.
  const exported = await (await fetch(url('/api/export'))).json();
  assert.ok(!exported.settings.some((row) => String(row.key).startsWith('helper_')));
  assert.ok(!JSON.stringify(exported).includes(GOOD_TOKEN));

  // A GitHub error keeps the note and shows why it did not post.
  github.state.failCreate = true;
  res = await post('/api/helper/requests', { text: 'Add a dark mode switch' });
  assert.equal(res.status, 201);
  let failed = (await res.json()).request;
  assert.equal(failed.sent, false);
  assert.equal(failed.error, 'GitHub did not accept the note. Try again in a moment.');
  assert.equal(github.state.issues.length, 2);
  github.state.failCreate = false;
  res = await post(`/api/helper/requests/${failed.id}/send`, {});
  assert.equal(res.status, 200);
  failed = (await res.json()).request;
  assert.equal(failed.sent, true);
  assert.equal(failed.error, '');
  assert.equal(github.state.issues.length, 3);

  // Turning off one-tap send keeps the saved notes.
  res = await fetch(url('/api/helper/token'), { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    configured: false,
    source: '',
    repo: 'nrnerfguy/life-os',
  });
  // Without a token, Try again on a posted note asks for one-tap send first.
  res = await post('/api/helper/requests/1/retry', {});
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'Turn on one-tap send first, then try again.');
  res = await post('/api/helper/requests', { text: 'One more note' });
  assert.equal(res.status, 201);
  const waiting = (await res.json()).request;
  assert.equal(waiting.sent, false);
  assert.equal(waiting.error, '');
  assert.equal(github.state.issues.length, 3);
  res = await post(`/api/helper/requests/${waiting.id}/retry`, {});
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'Post the note on GitHub first.');

  // A token that can see the repo but cannot write Issues fails with a clear reason.
  res = await put('/api/helper/token', { token: READ_ONLY_TOKEN });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).configured, true);
  res = await post('/api/helper/requests', { text: 'Needs Issues write' });
  assert.equal(res.status, 201);
  const refused = (await res.json()).request;
  assert.equal(refused.sent, false);
  assert.equal(
    refused.error,
    'GitHub refused the token for this repo. Check that it has Issues read and write, then try again.'
  );
  assert.equal(github.state.issues.length, 3);
  res = await fetch(url('/api/helper/token'), { method: 'DELETE' });
  assert.equal((await res.json()).configured, false);
});

test('the Helper needs the website password and takes a token from Railway too', async () => {
  const github = await startMockGithub();

  // Password on: no Helper route without a signed-in browser.
  const locked = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    TRUST_PROXY: '1',
    LIFEOS_HELPER_API: github.base,
  });
  let res = await fetch(locked.base + '/api/helper');
  assert.equal(res.status, 401);
  res = await fetch(locked.base + '/api/helper/workflow', { redirect: 'manual' });
  assert.equal(res.status, 401);
  res = await fetch(locked.base + '/api/helper/requests', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ text: 'Sneak in' }),
  });
  assert.equal(res.status, 401);
  res = await fetch(locked.base + '/api/helper/token', {
    method: 'PUT',
    headers: jsonHeaders(),
    body: JSON.stringify({ token: GOOD_TOKEN }),
  });
  assert.equal(res.status, 401);

  res = await fetch(locked.base + '/api/auth/login', {
    method: 'POST',
    headers: jsonHeaders({ 'X-Forwarded-For': '203.0.113.80' }),
    body: JSON.stringify({ password: 'forest-green-2026' }),
  });
  assert.equal(res.status, 200);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  res = await fetch(locked.base + '/api/helper', { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).configured, false);

  // Token from Railway works at once and cannot be removed from the page.
  const open = await startServer({
    LIFEOS_HELPER_API: github.base,
    LIFEOS_HELPER_TOKEN: GOOD_TOKEN,
    LIFEOS_HELPER_REPO: 'nrnerfguy/life-os',
  });
  res = await fetch(open.base + '/api/helper');
  let text = await res.text();
  assert.ok(!text.includes(GOOD_TOKEN));
  let status = JSON.parse(text);
  assert.equal(status.configured, true);
  assert.equal(status.source, 'env');
  assert.equal(status.repo, 'nrnerfguy/life-os');
  res = await fetch(open.base + '/api/helper/token', { method: 'DELETE' });
  status = await res.json();
  assert.equal(status.configured, true);
  assert.equal(status.source, 'env');
  res = await fetch(open.base + '/api/helper/requests', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ text: 'Send this one with Railway token' }),
  });
  assert.equal(res.status, 201);
  const sent = (await res.json()).request;
  assert.equal(sent.sent, true);
  assert.equal(github.state.issues.length, 1);
  assert.equal(github.state.issues[0].title, 'Helper: Send this one with Railway token');
});
