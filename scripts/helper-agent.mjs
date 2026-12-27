// The Helper agent. It runs in GitHub Actions when a Helper note arrives as an
// issue. It reads the note, lets a free AI model edit this repo, runs the build
// and tests, pushes the change to main, and closes the issue.
//
// Env:
//   GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL  (from GitHub Actions)
//   HELPER_AI_KEY    free Google AI Studio key (repo secret)
//   HELPER_AI_URL    OpenAI-compatible base URL (optional)
//   HELPER_AI_MODEL  model name (optional)
//   HELPER_ISSUE     run this issue number only (optional)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const NOTE_MARKER = 'Sent from the Helper in the Life OS phone web app';
export const RETRY_COMMENT = '/helper retry';
const TITLE_PREFIX = 'Helper: ';
const DEFAULT_AI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
const DEFAULT_AI_MODEL = 'gemini-3.8-flash';

export const LABELS = {
  working: {
    name: 'helper-working',
    color: 'd9b64a',
    description: 'The Helper is working on this note.',
  },
  failed: {
    name: 'helper-failed',
    color: 'c2412d',
    description: 'The Helper could not do this one by itself.',
  },
  setup: {
    name: 'helper-setup',
    color: '6b7280',
    description: 'Automatic changes need one more setup step.',
  },
};

const MAX_TURNS = 30;
const MAX_FIX_ROUNDS = 3;
const MAX_NO_CHANGE = 2;
const MAX_CHANGED_FILES = 20;
const MAX_ISSUES = 5;
const MAX_FILE_BYTES = 400000;
const READ_LIMIT = 120000;
const SEARCH_LIMIT = 40;
const BLOCKED_PREFIXES = [
  '.github/',
  'scripts/helper-agent',
  'scripts/helper-workflow',
  '.git/',
  'node_modules/',
];
const CHECK_SKIP_ENV = 'HELPER_SKIP_AGENT_TESTS';

// ---------- small helpers ----------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tail(text, max) {
  const value = String(text || '');
  return value.length > max ? `…${value.slice(-max)}` : value;
}

function oneLine(text, max) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

export function labelNames(issue) {
  const list = Array.isArray(issue?.labels) ? issue.labels : [];
  return list.map((label) => (typeof label === 'string' ? label : label?.name)).filter(Boolean);
}

export function extractNote(issue) {
  const body = String(issue?.body || '');
  const markerAt = body.lastIndexOf('\n---\n');
  let text = markerAt >= 0 ? body.slice(0, markerAt) : body;
  text = text.trim();
  if (!text) {
    text = String(issue?.title || '')
      .replace(/^Helper:\s*/, '')
      .trim();
  }
  return text;
}

export function isHelperIssue(issue, owner) {
  if (!issue || issue.pull_request) return false;
  const login = String(issue.user?.login || '').toLowerCase();
  if (!owner || login !== String(owner).toLowerCase()) return false;
  const title = String(issue.title || '');
  const body = String(issue.body || '');
  return title.startsWith(TITLE_PREFIX) && body.includes(NOTE_MARKER);
}

export function isBlockedPath(rawPath) {
  const rel = String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim();
  return BLOCKED_PREFIXES.some(
    (prefix) => rel === prefix.replace(/\/$/, '') || rel.startsWith(prefix)
  );
}

function repoPathFor(root, rawPath) {
  const raw = String(rawPath || '')
    .trim()
    .replace(/\\/g, '/');
  const hint = 'Use a path inside the repo. For example: src/views/Settings.jsx';
  if (!raw) return { error: 'Give a file path.' };
  if (raw.startsWith('/') || path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) return { error: hint };
  const rel = path.posix.normalize(raw).replace(/^\.\//, '');
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || rel.includes('/../')) {
    return { error: hint };
  }
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(path.resolve(root) + path.sep)) return { error: hint };
  return { rel, abs };
}

// ---------- GitHub API ----------

async function ghRequest(env, pathname, { method = 'GET', body, timeout = 20000 } = {}) {
  const base = String(env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  let res;
  try {
    res = await fetch(`${base}${pathname}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'life-os-helper-agent',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    return { ok: false, status: 0, data: null, error: `GitHub did not answer: ${err.message}` };
  }
  const text = await res.text().catch(() => '');
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return {
    ok: res.ok,
    status: res.status,
    data,
    error: res.ok ? '' : data?.message || `GitHub error ${res.status}`,
  };
}

const repoPath = (env, rest) => `/repos/${env.GITHUB_REPOSITORY}${rest}`;

async function ensureLabels(env) {
  for (const label of Object.values(LABELS)) {
    try {
      await ghRequest(env, repoPath(env, '/labels'), { method: 'POST', body: label });
    } catch {
      // A label that cannot be made now is not a reason to stop.
    }
  }
}

async function addLabels(env, number, names) {
  if (!names.length) return;
  try {
    await ghRequest(env, repoPath(env, `/issues/${number}/labels`), {
      method: 'POST',
      body: { labels: names },
    });
  } catch {}
}

async function removeLabel(env, number, name) {
  try {
    await ghRequest(env, repoPath(env, `/issues/${number}/labels/${encodeURIComponent(name)}`), {
      method: 'DELETE',
    });
  } catch {}
}

async function postComment(env, number, body) {
  const res = await ghRequest(env, repoPath(env, `/issues/${number}/comments`), {
    method: 'POST',
    body: { body },
  });
  return res.ok;
}

async function closeIssue(env, number) {
  await ghRequest(env, repoPath(env, `/issues/${number}`), {
    method: 'PATCH',
    body: { state: 'closed', state_reason: 'completed' },
  });
}

function setupMessage(repo) {
  return [
    'The Helper cannot make changes by itself yet.',
    '',
    '1. Make a free key at https://aistudio.google.com/apikey',
    `2. Open https://github.com/${repo}/settings/secrets/actions and choose "New repository secret".`,
    '3. Name it HELPER_AI_KEY, paste the key, then save.',
    '',
    'Then tap "Try again" in the Helper sheet on your phone, or send a new note.',
  ].join('\n');
}

function failedMessage(reason) {
  return [
    `The Helper could not do this one by itself: ${reason}`,
    '',
    'Open a chat with the Helper and ask it to check Helper notes.',
  ].join('\n');
}

// ---------- files and tools ----------

function runCommand(command, args, cwd, env, timeout) {
  try {
    const stdout = execFileSync(command, args, {
      cwd,
      env,
      timeout,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 20 * 1024 * 1024,
    });
    return { ok: true, output: String(stdout || '') };
  } catch (err) {
    const stdout = err && err.stdout ? String(err.stdout) : '';
    const stderr = err && err.stderr ? String(err.stderr) : '';
    const output = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim();
    return { ok: false, output: output || String((err && err.message) || 'The command failed.') };
  }
}

export function listRepoFiles(root) {
  const res = runCommand('git', ['ls-files'], root, process.env, 20000);
  if (!res.ok) return [];
  return res.output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function changedFiles(root) {
  const res = runCommand('git', ['status', '--porcelain'], root, process.env, 20000);
  if (!res.ok) return [];
  const files = [];
  for (const line of res.output.split('\n')) {
    if (line.length < 4) continue;
    let file = line.slice(3).trim();
    const arrow = file.indexOf(' -> ');
    if (arrow >= 0) file = file.slice(arrow + 4).trim();
    if (file.startsWith('"') && file.endsWith('"')) file = file.slice(1, -1);
    if (file && fs.existsSync(path.join(root, file))) files.push(file);
  }
  return [...new Set(files)];
}

function resetRepo(root) {
  runCommand('git', ['reset', '--hard', 'HEAD'], root, process.env, 30000);
  runCommand('git', ['clean', '-fd'], root, process.env, 30000);
}

function isTextFile(abs) {
  try {
    const fd = fs.openSync(abs, 'r');
    const buffer = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buffer, 0, 4096, 0);
    fs.closeSync(fd);
    return !buffer.subarray(0, bytes).includes(0);
  } catch {
    return false;
  }
}

function readTool(args, ctx) {
  const target = repoPathFor(ctx.root, args?.path);
  if (target.error) return target.error;
  if (!fs.existsSync(target.abs) || !fs.statSync(target.abs).isFile()) {
    return `There is no file at ${target.rel}.`;
  }
  if (!isTextFile(target.abs)) return `${target.rel} is not a text file.`;
  let content = fs.readFileSync(target.abs, 'utf8');
  if (content.length > READ_LIMIT) {
    content = `${content.slice(0, READ_LIMIT)}\n… [cut: the file is longer. Use search_files to find lines.]`;
  }
  return content;
}

function searchTool(args, ctx) {
  const query = String(args?.query || '').trim();
  if (query.length < 2) return 'Give at least 2 characters to search for.';
  const needle = query.toLowerCase();
  const matches = [];
  let cut = false;
  for (const rel of [...ctx.files].sort()) {
    const abs = path.join(ctx.root, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile() || !isTextFile(abs)) continue;
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].toLowerCase().includes(needle)) continue;
      if (matches.length >= SEARCH_LIMIT) {
        cut = true;
        break;
      }
      matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
    }
    if (cut) break;
  }
  if (matches.length === 0) return `No matches for "${query}".`;
  return `${matches.join('\n')}${cut ? '\n… [more matches not shown]' : ''}`;
}

function writeTool(args, ctx) {
  const target = repoPathFor(ctx.root, args?.path);
  if (target.error) return target.error;
  if (isBlockedPath(target.rel)) {
    return `The Helper cannot change ${target.rel}. That file is protected.`;
  }
  const content = args?.content;
  if (typeof content !== 'string') return 'content must be the full text of the file.';
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    return 'That file is too large for one write. Make a smaller change.';
  }
  fs.mkdirSync(path.dirname(target.abs), { recursive: true });
  fs.writeFileSync(target.abs, content, 'utf8');
  ctx.files.add(target.rel);
  return `Wrote ${target.rel} (${content.split('\n').length} lines).`;
}

function editTool(args, ctx) {
  const target = repoPathFor(ctx.root, args?.path);
  if (target.error) return target.error;
  if (isBlockedPath(target.rel)) {
    return `The Helper cannot change ${target.rel}. That file is protected.`;
  }
  const oldText = args?.old_text;
  const newText = args?.new_text;
  if (typeof oldText !== 'string' || oldText.length === 0) {
    return 'old_text must be the exact text to replace.';
  }
  if (typeof newText !== 'string') return 'new_text must be text. It can be empty to remove the old text.';
  if (!fs.existsSync(target.abs) || !fs.statSync(target.abs).isFile()) {
    return `There is no file at ${target.rel}. Use write_file to make a new file.`;
  }
  const content = fs.readFileSync(target.abs, 'utf8');
  const parts = content.split(oldText);
  const count = parts.length - 1;
  if (count === 0) {
    return `old_text was not found in ${target.rel}. Read the file again and copy the exact text.`;
  }
  if (count > 1) {
    return `old_text matches ${count} times in ${target.rel}. Include more text around it so it matches once.`;
  }
  const next = parts.join(newText);
  if (Buffer.byteLength(next, 'utf8') > MAX_FILE_BYTES) {
    return 'That file would be too large. Make a smaller change.';
  }
  fs.writeFileSync(target.abs, next, 'utf8');
  return `Changed ${target.rel}.`;
}

export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read one text file in the repo.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Path from the repo root.' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Find lines that contain a word or phrase in the repo files.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to look for (not case sensitive).' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Replace one exact piece of text in an existing file. Use this for small changes.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_text: { type: 'string', description: 'Exact text to find. It must match once.' },
          new_text: { type: 'string', description: 'Text to put in its place.' },
        },
        required: ['path', 'old_text', 'new_text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Make a new file, or replace a whole file with new text.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string', description: 'The full text of the file.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'done',
      description: 'Call this when the change is ready. Life OS then runs the build and tests.',
      parameters: {
        type: 'object',
        properties: {
          summary: {
            type: 'string',
            description: 'What changed, in one or two short sentences of simple English.',
          },
        },
        required: ['summary'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cannot_do',
      description: 'Call this when the note cannot be done safely by you alone.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Why, in one short sentence of simple English.' },
        },
        required: ['reason'],
      },
    },
  },
];

export function runTool(name, args, ctx) {
  switch (name) {
    case 'read_file':
      return readTool(args, ctx);
    case 'search_files':
      return searchTool(args, ctx);
    case 'edit_file':
      return editTool(args, ctx);
    case 'write_file':
      return writeTool(args, ctx);
    case 'done': {
      const summary = oneLine(args?.summary, 400) || 'Updated Life OS.';
      ctx.done = summary;
      return 'Life OS will run the build and tests now.';
    }
    case 'cannot_do': {
      ctx.cannot = oneLine(args?.reason, 400) || 'The Helper could not do this one by itself.';
      return 'OK.';
    }
    default:
      return `There is no tool named "${name}".`;
  }
}

// ---------- checks ----------

export function runChecks(root) {
  const env = { ...process.env, CI: '1', [CHECK_SKIP_ENV]: '1' };
  const parts = [];
  const steps = [
    ['run', ['run', 'build'], 240000],
    ['test', ['test'], 360000],
    ['diff', ['diff', '--check'], 30000],
  ];
  for (const [name, args, timeout] of steps) {
    const command = name === 'diff' ? 'git' : 'npm';
    const res = runCommand(command, args, root, env, timeout);
    parts.push(`> ${command} ${args.join(' ')}\n${tail(res.output, 5000)}`.trim());
    if (!res.ok) return { ok: false, output: parts.join('\n\n') };
  }
  return { ok: true, output: parts.join('\n\n') };
}

// ---------- AI model ----------

function systemPrompt(files) {
  return [
    'You are the Helper for Life OS, a private app for one person. It runs as a Mac desktop app (Electron) and as a hosted phone web app (Express server + React, SQLite data). The code is in the current folder.',
    '',
    'The owner sent a short note from the Helper sheet on their phone. Make that change in the code now. Work alone and finish the job.',
    '',
    'HOW TO WORK',
    '1. Read the files you need before you change them. Use search_files to find code.',
    '2. Make the smallest change that does what the note asks. Match the style around it.',
    '3. Use edit_file for small changes in existing files. old_text must match the file exactly and only once. Use write_file for new files or a full rewrite.',
    '4. You cannot run shell commands. When you call done, Life OS runs "npm run build" and "npm test" and sends you the error if they fail. Fix the error, then call done again.',
    '5. Finish by calling done with a short summary in simple English (one or two sentences). If the note cannot be done safely, call cannot_do with a short reason.',
    '',
    'PROJECT RULES',
    '- Use simple English in UI text: short sentences, active voice, common words, no jargon.',
    '- Do not add npm packages. Use only packages already in package.json.',
    '- Keep every existing feature and all data. Do not remove things unless the note asks for it.',
    '- Look: minimal black and white, one forest green accent, Fraunces (headings) and Figtree (UI) fonts.',
    '- Mac app: desktop/ (Electron shell). Web UI: src/ (React). Server: server/ (Express + SQLite). Tests: tests/*.test.mjs, run by "npm test".',
    '- Phone-only styles live in src/styles.css inside the "@media (pointer: coarse) and (max-width: 960px)" block. Do not change the Mac app UI unless the note asks for it.',
    '- Never change files in .github/, scripts/helper-agent*.mjs, or scripts/helper-workflow*.yml.',
    '- Never put secrets, tokens or private data in code, logs or files.',
    '',
    'FILES IN THE REPO',
    files.join('\n'),
  ].join('\n');
}

// Talk to any OpenAI-compatible chat endpoint (Gemini by default).
async function callModel(env, messages) {
  const base = String(env.HELPER_AI_URL || DEFAULT_AI_URL).replace(/\/+$/, '');
  const model = String(env.HELPER_AI_MODEL || DEFAULT_AI_MODEL).trim();
  const retryMs = Number(env.HELPER_AI_RETRY_MS || 4000);
  let last = { kind: 'failed', message: 'The AI service did not answer.' };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let res;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.HELPER_AI_KEY}`,
        },
        body: JSON.stringify({ model, messages, tools: TOOLS, tool_choice: 'auto' }),
        signal: AbortSignal.timeout(180000),
      });
    } catch (err) {
      last = { kind: 'failed', message: 'The AI service did not answer. Try again in a moment.' };
      if (attempt < 2) await sleep(retryMs * (attempt + 1));
      continue;
    }
    if (res.ok) {
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      const message = data?.choices?.[0]?.message;
      if (message && typeof message === 'object') return { ok: true, message, model };
      last = { kind: 'failed', message: 'The AI service sent an empty reply. Try again in a moment.' };
      if (attempt < 2) await sleep(retryMs * (attempt + 1));
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, kind: 'setup', message: 'The AI key was not accepted.' };
    }
    if (res.status === 404) {
      return {
        ok: false,
        kind: 'failed',
        message: `The AI model "${model}" was not found. Set the HELPER_AI_MODEL variable to a model your key can use.`,
      };
    }
    if (res.status === 429) {
      last = {
        kind: 'failed',
        message: 'The free AI key is busy or out of quota right now. Try again later.',
      };
      if (attempt < 2) {
        await sleep(retryMs * (attempt + 1));
        continue;
      }
      return { ok: false, ...last };
    }
    if (res.status >= 500) {
      last = { kind: 'failed', message: 'The AI service had a problem. Try again in a moment.' };
      if (attempt < 2) {
        await sleep(retryMs * (attempt + 1));
        continue;
      }
      return { ok: false, ...last };
    }
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {}
    return {
      ok: false,
      kind: 'failed',
      message: `The AI service refused the request (${res.status}).${detail ? ` ${oneLine(detail, 200)}` : ''}`,
    };
  }
  return { ok: false, ...last };
}

// ---------- one note ----------

async function failIssue(env, issue, { root, kind, reason, log }) {
  resetRepo(root);
  const number = issue.number;
  const label = kind === 'setup' ? LABELS.setup : LABELS.failed;
  const other = kind === 'setup' ? LABELS.failed : LABELS.setup;
  await removeLabel(env, number, LABELS.working.name);
  await removeLabel(env, number, other.name);
  await addLabels(env, number, [label.name]);
  const body = kind === 'setup' ? setupMessage(env.GITHUB_REPOSITORY) : failedMessage(reason);
  await postComment(env, number, body);
  log(`#${number}: ${kind}: ${reason}`);
  return { issue: number, status: kind, reason };
}

export async function commitAndPush(env, issue, summary, root) {
  const files = changedFiles(root);
  const subject = oneLine(String(issue.title || '').replace(/^Helper:\s*/, ''), 68) || 'Phone note';
  const message = [`Helper: ${subject}`, '', summary, '', `Closes #${issue.number}`, ''].join('\n');
  const added = runCommand('git', ['add', '-A'], root, process.env, 30000);
  if (!added.ok) return { ok: false, error: 'Could not stage the change.' };
  const committed = runCommand(
    'git',
    [
      '-c',
      'user.name=Life OS Helper',
      '-c',
      'user.email=life-os-helper@users.noreply.github.com',
      'commit',
      '-m',
      message,
    ],
    root,
    process.env,
    30000
  );
  if (!committed.ok) return { ok: false, error: 'Could not save the change as a commit.' };
  let pushed = runCommand('git', ['push', 'origin', 'HEAD:main'], root, process.env, 60000);
  if (!pushed.ok) {
    // Someone else pushed at the same time. Move our commit on top, then try once more.
    const rebased = runCommand(
      'git',
      ['pull', '--rebase', 'origin', 'main'],
      root,
      process.env,
      60000
    );
    if (rebased.ok) {
      pushed = runCommand('git', ['push', 'origin', 'HEAD:main'], root, process.env, 60000);
    } else {
      runCommand('git', ['rebase', '--abort'], root, process.env, 20000);
    }
  }
  if (!pushed.ok) {
    resetRepo(root);
    return { ok: false, error: 'Could not push the change to main. Try again in a moment.' };
  }
  const sha = runCommand('git', ['rev-parse', '--short', 'HEAD'], root, process.env, 15000);
  return { ok: true, sha: sha.ok ? sha.output.trim() : '', files };
}

export async function processIssue(env, issue, { root = process.cwd(), log = () => {} } = {}) {
  const number = issue.number;
  if (issue.state === 'closed') {
    log(`#${number}: already closed.`);
    return { issue: number, status: 'skipped', reason: 'closed' };
  }
  const key = String(env.HELPER_AI_KEY || '').trim();
  if (!key) {
    return failIssue(env, issue, {
      root,
      kind: 'setup',
      reason: 'No AI key is saved in the repo yet.',
      log,
    });
  }

  await removeLabel(env, number, LABELS.failed.name);
  await removeLabel(env, number, LABELS.setup.name);
  await addLabels(env, number, [LABELS.working.name]);
  await postComment(env, number, 'Working on it.');

  const files = listRepoFiles(root);
  const messages = [
    { role: 'system', content: systemPrompt(files) },
    { role: 'user', content: `Note from the owner's phone:\n\n${extractNote(issue)}` },
  ];
  const ctx = { root, files: new Set(files), done: '', cannot: '' };
  let fixRounds = 0;
  let noChangeRounds = 0;

  for (let turn = 0; turn < MAX_TURNS; turn += 1) {
    const ai = await callModel(env, messages);
    if (!ai.ok) {
      return failIssue(env, issue, {
        root,
        kind: ai.kind === 'setup' ? 'setup' : 'failed',
        reason: ai.message,
        log,
      });
    }
    const message = ai.message;
    messages.push(message);
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    log(
      `#${number} turn ${turn + 1}: ${
        calls.map((call) => call?.function?.name || 'call').join(', ') || 'text'
      }`
    );

    if (calls.length === 0) {
      const text = oneLine(message.content, 400);
      if (!text) {
        return failIssue(env, issue, {
          root,
          kind: 'failed',
          reason: 'The Helper did not get a reply from the AI service.',
          log,
        });
      }
      // Some models answer in text instead of calling a tool. Use it as the summary if files changed.
      ctx.done = text;
    }

    for (const call of calls) {
      const callId = call?.id || `call_${turn}_${Math.random().toString(36).slice(2, 8)}`;
      let result;
      if (ctx.done || ctx.cannot) {
        result = 'Skipped.';
      } else {
        const name = call?.function?.name || '';
        const raw = call?.function?.arguments;
        let args = {};
        let parseError = '';
        if (typeof raw === 'string' && raw.trim()) {
          try {
            args = JSON.parse(raw);
          } catch {
            parseError = 'The tool arguments were not valid JSON. Call the tool again with valid JSON.';
          }
        } else if (raw && typeof raw === 'object') {
          args = raw;
        }
        result = parseError || runTool(name, args, ctx);
      }
      messages.push({ role: 'tool', tool_call_id: callId, content: String(result) });
    }

    if (ctx.cannot) {
      return failIssue(env, issue, { root, kind: 'failed', reason: ctx.cannot, log });
    }
    if (!ctx.done) continue;

    const changed = changedFiles(root);
    if (changed.length === 0) {
      noChangeRounds += 1;
      if (noChangeRounds > MAX_NO_CHANGE) {
        return failIssue(env, issue, {
          root,
          kind: 'failed',
          reason: 'The Helper did not find a change to make.',
          log,
        });
      }
      ctx.done = '';
      messages.push({
        role: 'user',
        content:
          'You did not change any file yet. Make the change now, then call done again. If you cannot do it, call cannot_do.',
      });
      continue;
    }

    const blocked = changed.filter(isBlockedPath);
    if (blocked.length > 0) {
      return failIssue(env, issue, {
        root,
        kind: 'failed',
        reason: `The change would touch a protected file (${blocked[0]}).`,
        log,
      });
    }
    if (changed.length > MAX_CHANGED_FILES) {
      return failIssue(env, issue, {
        root,
        kind: 'failed',
        reason: `The change touched too many files (${changed.length}).`,
        log,
      });
    }

    const checks = runChecks(root);
    if (!checks.ok) {
      fixRounds += 1;
      if (fixRounds > MAX_FIX_ROUNDS) {
        return failIssue(env, issue, {
          root,
          kind: 'failed',
          reason: 'The change did not pass the build and tests.',
          log,
        });
      }
      ctx.done = '';
      messages.push({
        role: 'user',
        content: `The build or tests failed after your change. Fix the problem, then call done again.\n\n${tail(checks.output, 6000)}`,
      });
      continue;
    }

    const summary = ctx.done;
    const pushed = await commitAndPush(env, issue, summary, root);
    if (!pushed.ok) {
      return failIssue(env, issue, { root, kind: 'failed', reason: pushed.error, log });
    }
    await postComment(
      env,
      number,
      `Done. ${summary}\n\nCommit ${pushed.sha || 'on main'}. Railway puts it on the site in a few minutes.`
    );
    await removeLabel(env, number, LABELS.working.name);
    await closeIssue(env, number);
    log(`#${number}: done: ${summary}`);
    return { issue: number, status: 'done', summary, sha: pushed.sha, files: pushed.files };
  }

  return failIssue(env, issue, {
    root,
    kind: 'failed',
    reason: 'The Helper used too many steps without a result.',
    log,
  });
}

// ---------- entry ----------

// Notes that still need a run: from the owner, from the Helper sheet, and not
// already marked as stopped. A note stuck at working (a run that died) is
// picked up again here.
async function listPending(env, owner, log, skipNumber) {
  const listed = await ghRequest(env, repoPath(env, '/issues?state=open&per_page=50'));
  if (!listed.ok || !Array.isArray(listed.data)) {
    throw new Error('Could not list the open issues.');
  }
  const pending = listed.data
    .filter((issue) => isHelperIssue(issue, owner))
    .filter((issue) => issue.number !== skipNumber)
    .filter((issue) => {
      const names = labelNames(issue);
      return !names.includes(LABELS.failed.name) && !names.includes(LABELS.setup.name);
    })
    .sort((a, b) => a.number - b.number)
    .slice(0, MAX_ISSUES);
  log(`Pending Helper notes: ${pending.map((issue) => `#${issue.number}`).join(', ') || 'none'}`);
  return pending;
}

export async function runHelper(env, { root = process.cwd(), log = () => {} } = {}) {
  const repo = String(env.GITHUB_REPOSITORY || '').trim();
  const owner = repo.split('/')[0];
  if (!repo || !owner || !env.GITHUB_TOKEN) {
    throw new Error('Missing GITHUB_REPOSITORY or GITHUB_TOKEN.');
  }
  await ensureLabels(env);
  const manual = Number(env.HELPER_ISSUE || 0);
  const results = [];
  if (Number.isInteger(manual) && manual > 0) {
    const got = await ghRequest(env, repoPath(env, `/issues/${manual}`));
    if (!got.ok || !got.data) throw new Error(`Could not read issue #${manual}.`);
    if (!isHelperIssue(got.data, owner)) {
      log(`Issue #${manual} is not a Helper note. Nothing to do.`);
    } else {
      results.push(await processIssue(env, got.data, { root, log }));
    }
    // A manual run still drains the other waiting notes, so a queued note is
    // not left behind when one note is sent again from the phone.
    for (const issue of await listPending(env, owner, log, manual)) {
      results.push(await processIssue(env, issue, { root, log }));
    }
    return results;
  }
  for (const issue of await listPending(env, owner, log, 0)) {
    results.push(await processIssue(env, issue, { root, log }));
  }
  return results;
}

async function main() {
  const results = await runHelper(process.env, {
    root: process.cwd(),
    log: (line) => console.log(line),
  });
  console.log(`Helper results: ${JSON.stringify(results)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}
