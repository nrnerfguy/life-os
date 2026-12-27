import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LABELS,
  NOTE_MARKER,
  RETRY_COMMENT,
  extractNote,
  isBlockedPath,
  isHelperIssue,
  runHelper,
} from '../scripts/helper-agent.mjs';

const projectRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = Boolean(process.env.HELPER_SKIP_AGENT_TESTS);
const OWNER = 'nrnerfguy';
const REPO = 'nrnerfguy/life-os';
const sandboxes = [];
const mocks = [];

function agentTest(name, fn) {
  test(name, { skip: SKIP ? 'Skipped inside Helper checks' : false }, fn);
}

after(() => {
  for (const mock of mocks) {
    try {
      mock.server.close();
    } catch {}
  }
  for (const sandbox of sandboxes) {
    try {
      fs.rmSync(sandbox.dir, { recursive: true, force: true });
    } catch {}
  }
});

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: process.env });
}

// A throwaway copy of the repo, with node_modules linked, and a bare remote.
function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-agent-test-'));
  const root = path.join(dir, 'repo');
  const remote = path.join(dir, 'remote.git');
  fs.mkdirSync(root, { recursive: true });
  const listed = git(['ls-files', '-co', '--exclude-standard'], projectRoot)
    .split('\n')
    .filter(Boolean);
  for (const rel of listed) {
    const from = path.join(projectRoot, rel);
    if (!fs.existsSync(from) || !fs.statSync(from).isFile()) continue;
    const to = path.join(root, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  fs.symlinkSync(path.join(projectRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  git(['init', '-q', '-b', 'main'], root);
  git(['config', 'user.name', 'Test'], root);
  git(['config', 'user.email', 'test@example.com'], root);
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'Base'], root);
  execFileSync('git', ['init', '--bare', '-q', remote], { encoding: 'utf8' });
  git(['remote', 'add', 'origin', remote], root);
  git(['push', '-q', 'origin', 'HEAD:main'], root);
  const sandbox = { dir, root, remote };
  sandboxes.push(sandbox);
  return sandbox;
}

function publicIssue(issue, closed) {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: closed ? 'closed' : 'open',
    user: issue.user,
    labels: issue.labels.map((name) => ({ name })),
    html_url: issue.html_url,
    ...(issue.pull_request ? { pull_request: issue.pull_request } : {}),
  };
}

// One small server that acts as GitHub and as an OpenAI-compatible model.
function startMock() {
  const state = {
    issues: [],
    labels: new Set(),
    comments: [],
    closed: new Set(),
    aiScript: [],
    aiRequests: [],
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const send = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      let body = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = null;
        }
      }
      const url = new URL(req.url, 'http://mock');
      if (url.pathname === '/ai/chat/completions' && req.method === 'POST') {
        if (req.headers.authorization !== 'Bearer ai_test_key') {
          return send(401, { error: { message: 'Bad key' } });
        }
        state.aiRequests.push(body);
        const next = state.aiScript.shift();
        if (!next) return send(500, { error: { message: 'No script left' } });
        if (next.httpStatus) return send(next.httpStatus, next.payload || {});
        return send(200, {
          choices: [
            {
              index: 0,
              message: next.message,
              finish_reason: next.message.tool_calls ? 'tool_calls' : 'stop',
            },
          ],
        });
      }
      if (url.pathname.startsWith('/gh/repos/')) {
        if (req.headers.authorization !== 'Bearer gh_test_token') {
          return send(401, { message: 'Bad credentials' });
        }
        const parts = url.pathname.split('/').filter(Boolean);
        const rest = parts.slice(4);
        if (rest[0] === 'labels' && rest.length === 1 && req.method === 'POST') {
          const name = body?.name || '';
          if (!name || state.labels.has(name)) return send(422, { message: 'Validation Failed' });
          state.labels.add(name);
          return send(201, { name });
        }
        if (rest[0] === 'issues' && rest.length === 1 && req.method === 'GET') {
          const open = state.issues
            .filter((issue) => !state.closed.has(issue.number) && !issue.pull_request)
            .map((issue) => publicIssue(issue, false));
          return send(200, open);
        }
        const n = Number(rest[1]);
        const issue = state.issues.find((item) => item.number === n);
        if (rest[0] === 'issues' && Number.isInteger(n) && issue) {
          const closed = state.closed.has(n);
          if (rest.length === 2 && req.method === 'GET') return send(200, publicIssue(issue, closed));
          if (rest.length === 2 && req.method === 'PATCH') {
            if (body?.state === 'closed') state.closed.add(n);
            if (body?.state === 'open') state.closed.delete(n);
            return send(200, publicIssue(issue, state.closed.has(n)));
          }
          if (rest[2] === 'comments' && rest.length === 3 && req.method === 'POST') {
            state.comments.push({ number: n, body: body?.body || '' });
            return send(201, { id: state.comments.length });
          }
          if (rest[2] === 'labels' && rest.length === 3 && req.method === 'POST') {
            for (const name of body?.labels || []) {
              if (!issue.labels.includes(name)) issue.labels.push(name);
              state.labels.add(name);
            }
            return send(200, issue.labels.map((name) => ({ name })));
          }
          if (rest[2] === 'labels' && rest.length === 4 && req.method === 'DELETE') {
            const name = decodeURIComponent(rest[3]);
            issue.labels = issue.labels.filter((label) => label !== name);
            return send(200, issue.labels.map((label) => ({ name: label })));
          }
        }
      }
      return send(404, { message: 'Not Found' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const mock = {
        state,
        server,
        base: `http://127.0.0.1:${server.address().port}`,
        issue(issue) {
          const item = {
            number: issue.number,
            title: issue.title,
            body: issue.body,
            user: { login: issue.user || OWNER },
            labels: [...(issue.labels || [])],
            pull_request: issue.pull_request || null,
            html_url: `https://github.com/${REPO}/issues/${issue.number}`,
          };
          state.issues.push(item);
          return item;
        },
        issueByNumber(n) {
          return state.issues.find((item) => item.number === n);
        },
        script(...items) {
          state.aiScript.push(...items);
        },
      };
      mocks.push(mock);
      resolve(mock);
    });
  });
}

function envFor(mock, extra = {}) {
  return {
    GITHUB_TOKEN: 'gh_test_token',
    GITHUB_REPOSITORY: REPO,
    GITHUB_API_URL: `${mock.base}/gh`,
    HELPER_AI_KEY: 'ai_test_key',
    HELPER_AI_URL: `${mock.base}/ai`,
    HELPER_AI_MODEL: 'test-model',
    HELPER_AI_RETRY_MS: '1',
    ...extra,
  };
}

function toolCall(id, name, args) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function reply(...calls) {
  return {
    message: {
      role: 'assistant',
      content: null,
      tool_calls: calls,
    },
  };
}

agentTest('Helper notes are read from issue bodies', () => {
  assert.equal(RETRY_COMMENT, '/helper retry');
  assert.equal(
    extractNote({
      title: 'Helper: Title',
      body: `Line one\nLine two\n\n---\n${NOTE_MARKER} (2026-12-27 10:00 UTC).`,
    }),
    'Line one\nLine two'
  );
  assert.equal(extractNote({ title: 'Helper: From the title', body: '' }), 'From the title');
  assert.equal(
    isHelperIssue({ title: 'Helper: X', body: NOTE_MARKER, user: { login: OWNER } }, OWNER),
    true
  );
  assert.equal(
    isHelperIssue({ title: 'Helper: X', body: NOTE_MARKER, user: { login: 'other' } }, OWNER),
    false
  );
  assert.equal(
    isHelperIssue({ title: 'Plain', body: NOTE_MARKER, user: { login: OWNER } }, OWNER),
    false
  );
  assert.equal(isBlockedPath('.github/workflows/helper.yml'), true);
  assert.equal(isBlockedPath('./scripts/helper-agent.mjs'), true);
  assert.equal(isBlockedPath('./scripts/helper-workflow.yml'), true);
  assert.equal(isBlockedPath('./src/App.jsx'), false);
});

agentTest('the workflow, server, sheet, and agent agree on names', () => {
  const workflow = fs.readFileSync(path.join(projectRoot, 'scripts/helper-workflow.yml'), 'utf8');
  const server = fs.readFileSync(path.join(projectRoot, 'server/helper.js'), 'utf8');
  const sheet = fs.readFileSync(path.join(projectRoot, 'src/HelperSheet.jsx'), 'utf8');
  assert.equal(LABELS.working.name, 'helper-working');
  assert.equal(LABELS.failed.name, 'helper-failed');
  assert.equal(LABELS.setup.name, 'helper-setup');
  // The server reads the labels the agent writes, and the sheet matches the title prefix.
  for (const name of ['helper-working', 'helper-failed', 'helper-setup']) {
    assert.ok(server.includes(`'${name}'`), `server/helper.js must know ${name}`);
  }
  assert.ok(server.includes("'/helper retry'"));
  assert.ok(sheet.includes('Helper: '));
  assert.ok(sheet.includes('HELPER_AI_KEY'));
  assert.ok(sheet.includes('aistudio.google.com/apikey'));
  assert.ok(sheet.includes('settings/secrets/actions'));
  // The workflow watches the same comment the server posts and starts the same script.
  assert.ok(workflow.includes("'/helper retry'"));
  assert.ok(workflow.includes("'Helper: '"));
  assert.ok(workflow.includes('scripts/helper-agent.mjs'));
  assert.ok(workflow.includes('secrets.HELPER_AI_KEY'));
  assert.ok(workflow.includes('helper-failed'));
  assert.ok(workflow.includes('helper-working'));
  assert.ok(workflow.includes('issues:'));
  assert.ok(workflow.includes('types: [opened]'));
  assert.ok(workflow.includes('issue_comment:'));
  assert.ok(workflow.includes('workflow_dispatch:'));
  assert.ok(workflow.includes('contents: write'));
  assert.ok(workflow.includes('issues: write'));
  assert.ok(workflow.includes('group: helper'));
  assert.ok(workflow.includes('cancel-in-progress: false'));
  assert.ok(workflow.includes('secrets.GITHUB_TOKEN'));
  assert.ok(workflow.includes('failure() || cancelled()'));
});

agentTest('the Helper changes a file, checks it, pushes to main, and closes the note', async () => {
  const { root, remote } = makeSandbox();
  const mock = await startMock();
  mock.issue({
    number: 11,
    title: 'Helper: Add a line to DEPLOY.md',
    body: `Add the words "Helper made this change." under Good to know in DEPLOY.md.\n\n---\n${NOTE_MARKER} (2026-12-27 10:00 UTC).`,
  });
  mock.script(
    reply(toolCall('c1', 'read_file', { path: 'DEPLOY.md' })),
    reply(
      toolCall('c2', 'edit_file', {
        path: 'DEPLOY.md',
        old_text: '## Good to know',
        new_text: '## Helper test line\n\nHelper made this change.\n\n## Good to know',
      })
    ),
    reply(toolCall('c3', 'done', { summary: 'Added a test line to DEPLOY.md.' }))
  );

  const results = await runHelper(envFor(mock), { root, log: () => {} });
  assert.deepEqual(
    results.map((item) => [item.issue, item.status]),
    [[11, 'done']]
  );

  const message = git(['--git-dir', remote, 'log', '-1', '--format=%B', 'main']);
  assert.match(message, /^Helper: Add a line to DEPLOY\.md/);
  assert.match(message, /Added a test line to DEPLOY\.md\./);
  assert.match(message, /Closes #11/);
  const deploy = git(['--git-dir', remote, 'show', 'main:DEPLOY.md']);
  assert.ok(deploy.includes('Helper made this change.'));
  assert.equal(git(['--git-dir', remote, 'rev-list', '--count', 'main']).trim(), '2');

  assert.ok(mock.state.closed.has(11));
  const issue = mock.issueByNumber(11);
  assert.ok(!issue.labels.includes(LABELS.working.name));
  const comments = mock.state.comments.filter((item) => item.number === 11).map((item) => item.body);
  assert.equal(comments[0], 'Working on it.');
  assert.match(comments.at(-1), /^Done\. Added a test line to DEPLOY\.md\./);
  assert.match(comments.at(-1), /Commit [a-f0-9]+/);
  for (const label of Object.values(LABELS)) {
    assert.ok(mock.state.labels.has(label.name));
  }

  // The model got the project rules and the file text. Tool calls came back in order.
  const first = mock.state.aiRequests[0];
  assert.equal(first.model, 'test-model');
  assert.equal(first.messages[0].role, 'system');
  assert.match(first.messages[0].content, /simple English/);
  assert.ok(first.messages[0].content.includes('scripts/helper-agent'));
  assert.ok(first.messages[0].content.includes('src/styles.css'));
  assert.ok(first.messages[1].content.includes('Good to know in DEPLOY.md'));
  const second = mock.state.aiRequests[1].messages;
  assert.ok(second.some((m) => m.role === 'assistant' && Array.isArray(m.tool_calls)));
  assert.ok(
    second.some((m) => m.role === 'tool' && String(m.content).includes('# Put Life OS online'))
  );
});

agentTest('the Helper fixes the code when the build fails', async () => {
  const { root, remote } = makeSandbox();
  const originalBrand = fs.readFileSync(path.join(root, 'src/BrandMark.jsx'), 'utf8');
  const mock = await startMock();
  mock.issue({
    number: 12,
    title: 'Helper: Add a note to DEPLOY.md',
    body: `Add the words "Second line." to DEPLOY.md under Steps.\n\n---\n${NOTE_MARKER}`,
  });
  mock.script(
    reply(
      toolCall('b1', 'write_file', {
        path: 'src/BrandMark.jsx',
        content: 'export default function BrandMark( {',
      }),
      toolCall('b2', 'edit_file', {
        path: 'DEPLOY.md',
        old_text: '## Steps',
        new_text: 'Second line.\n\n## Steps',
      }),
      toolCall('b3', 'done', { summary: 'Added a line to DEPLOY.md.' })
    ),
    reply(
      toolCall('f1', 'write_file', { path: 'src/BrandMark.jsx', content: originalBrand }),
      toolCall('f2', 'done', { summary: 'Added a line to DEPLOY.md.' })
    )
  );

  const results = await runHelper(envFor(mock), { root, log: () => {} });
  assert.deepEqual(
    results.map((item) => item.status),
    ['done']
  );

  // After the failed build, the model got the error and fixed the file.
  const second = mock.state.aiRequests[1].messages;
  assert.ok(second.some((m) => m.role === 'user' && String(m.content).includes('build or tests failed')));

  const deploy = git(['--git-dir', remote, 'show', 'main:DEPLOY.md']);
  assert.ok(deploy.includes('Second line.'));
  const brand = git(['--git-dir', remote, 'show', 'main:src/BrandMark.jsx']);
  assert.equal(brand, originalBrand);
  assert.equal(git(['--git-dir', remote, 'rev-list', '--count', 'main']).trim(), '2');
  assert.ok(mock.state.closed.has(12));
});

agentTest('the Helper marks a note it cannot do and leaves the repo alone', async () => {
  const { root, remote } = makeSandbox();
  const mock = await startMock();
  mock.issue({
    number: 13,
    title: 'Helper: Add dark mode',
    body: `Add a dark mode switch everywhere.\n\n---\n${NOTE_MARKER}`,
  });
  mock.script(reply(toolCall('n1', 'cannot_do', { reason: 'This needs a design choice from you.' })));

  const results = await runHelper(envFor(mock), { root, log: () => {} });
  assert.deepEqual(
    results.map((item) => [item.issue, item.status]),
    [[13, 'failed']]
  );
  const issue = mock.issueByNumber(13);
  assert.ok(issue.labels.includes(LABELS.failed.name));
  assert.ok(!issue.labels.includes(LABELS.working.name));
  assert.ok(!mock.state.closed.has(13));
  const last = mock.state.comments.at(-1).body;
  assert.match(last, /This needs a design choice from you\./);
  assert.match(last, /Open a chat with the Helper and ask it to check Helper notes\./);
  assert.equal(git(['--git-dir', remote, 'rev-list', '--count', 'main']).trim(), '1');
});

agentTest('the Helper refuses protected files and does not loop forever', async () => {
  const { root, remote } = makeSandbox();
  const mock = await startMock();
  mock.issue({
    number: 14,
    title: 'Helper: Change the workflow',
    body: `Change the workflow file.\n\n---\n${NOTE_MARKER}`,
  });
  mock.script(
    reply(
      toolCall('p1', 'write_file', {
        path: '.github/workflows/helper.yml',
        content: 'name: Other\n',
      }),
      toolCall('p2', 'done', { summary: 'Changed the workflow.' })
    ),
    reply(toolCall('p3', 'cannot_do', { reason: 'The workflow file is protected.' }))
  );

  const results = await runHelper(envFor(mock), { root, log: () => {} });
  assert.deepEqual(
    results.map((item) => item.status),
    ['failed']
  );
  const toolMessage = mock.state.aiRequests[1].messages.find((m) => m.role === 'tool');
  assert.match(String(toolMessage.content), /protected/);
  assert.ok(mock.state.aiRequests[1].messages.some((m) => m.role === 'user' && String(m.content).includes('did not change any file')));
  const issue = mock.issueByNumber(14);
  assert.ok(issue.labels.includes(LABELS.failed.name));
  assert.equal(git(['--git-dir', remote, 'rev-list', '--count', 'main']).trim(), '1');
});

agentTest('without an AI key the Helper asks for setup and touches nothing', async () => {
  const { root, remote } = makeSandbox();
  const mock = await startMock();
  mock.issue({
    number: 15,
    title: 'Helper: Change the title',
    body: `Change the title.\n\n---\n${NOTE_MARKER}`,
  });

  const results = await runHelper({ ...envFor(mock), HELPER_AI_KEY: '' }, { root, log: () => {} });
  assert.deepEqual(
    results.map((item) => [item.issue, item.status]),
    [[15, 'setup']]
  );
  assert.equal(mock.state.aiRequests.length, 0);
  const issue = mock.issueByNumber(15);
  assert.ok(issue.labels.includes(LABELS.setup.name));
  assert.ok(!issue.labels.includes(LABELS.working.name));
  assert.ok(!mock.state.closed.has(15));
  const comment = mock.state.comments.at(-1).body;
  assert.match(comment, /HELPER_AI_KEY/);
  assert.match(comment, /aistudio\.google\.com\/apikey/);
  assert.match(comment, /Try again/);
  assert.equal(git(['--git-dir', remote, 'rev-list', '--count', 'main']).trim(), '1');
});

agentTest('a bad AI key marks the note for setup', async () => {
  const { root } = makeSandbox();
  const mock = await startMock();
  mock.issue({
    number: 16,
    title: 'Helper: Change the title',
    body: `Change the title.\n\n---\n${NOTE_MARKER}`,
  });
  mock.script({ httpStatus: 401, payload: { error: { message: 'Invalid API key' } } });

  const results = await runHelper(envFor(mock), { root, log: () => {} });
  assert.deepEqual(
    results.map((item) => item.status),
    ['setup']
  );
  assert.ok(mock.issueByNumber(16).labels.includes(LABELS.setup.name));
  assert.match(mock.state.comments.at(-1).body, /HELPER_AI_KEY/);
});

agentTest('the Helper picks only its own notes and runs one issue when asked', async () => {
  const { root } = makeSandbox();
  const mock = await startMock();
  mock.issue({ number: 21, title: 'Helper: Note one', body: `First note.\n\n---\n${NOTE_MARKER}` });
  mock.issue({
    number: 22,
    title: 'Helper: Note two',
    body: `Second note.\n\n---\n${NOTE_MARKER}`,
    labels: [LABELS.failed.name],
  });
  mock.issue({ number: 23, title: 'A normal issue', body: 'Not from the Helper.' });
  mock.issue({
    number: 24,
    title: 'Helper: From someone else',
    body: `Sneaky.\n\n---\n${NOTE_MARKER}`,
    user: 'mallory',
  });
  mock.issue({
    number: 25,
    title: 'Helper: A pull request',
    body: `Fix.\n\n---\n${NOTE_MARKER}`,
    pull_request: {},
  });

  mock.script(reply(toolCall('q1', 'cannot_do', { reason: 'Too vague.' })));
  const results = await runHelper(envFor(mock), { root, log: () => {} });
  assert.deepEqual(
    results.map((item) => [item.issue, item.status]),
    [[21, 'failed']]
  );
  for (const n of [22, 23, 24, 25]) {
    assert.equal(mock.state.comments.filter((item) => item.number === n).length, 0);
  }

  // A new note waits while a manual run retries an old failed note.
  mock.issue({ number: 26, title: 'Helper: Note three', body: `Third note.\n\n---\n${NOTE_MARKER}` });
  mock.script(
    reply(toolCall('r1', 'cannot_do', { reason: 'Still too vague.' })),
    reply(toolCall('s1', 'cannot_do', { reason: 'Also too vague.' }))
  );
  const manual = await runHelper({ ...envFor(mock), HELPER_ISSUE: '22' }, { root, log: () => {} });
  assert.deepEqual(
    manual.map((item) => [item.issue, item.status]),
    [
      [22, 'failed'],
      [26, 'failed'],
    ]
  );
  assert.ok(mock.state.comments.some((item) => item.number === 22));
  assert.ok(mock.state.comments.some((item) => item.number === 26));
});
