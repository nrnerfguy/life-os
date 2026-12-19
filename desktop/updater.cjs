// Finds Node and the Life OS repo, and pulls updates from Git.
// Pure Node (no Electron), so it can be tested on its own.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync, spawn } = require('node:child_process');

const NODE_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const GIT_TIMEOUT = 15000;
const NPM_TIMEOUT = 240000;

function shellPath(extraDirs = []) {
  const current = (process.env.PATH || '').split(':').filter(Boolean);
  const dirs = [...extraDirs, ...NODE_DIRS, ...current].filter(Boolean);
  return dirs.filter((dir, i) => dirs.indexOf(dir) === i).join(':');
}

// extraDirs: folders to search first (for example, the folder that holds the Node binary).
function childEnv(extraDirs = []) {
  return { ...process.env, PATH: shellPath(extraDirs), GIT_TERMINAL_PROMPT: '0' };
}

function nodeDirs(nodeBin) {
  return nodeBin ? [path.dirname(nodeBin)] : [];
}

// Short sync command, used by needsRebuild.
function run(bin, args, cwd, extraDirs = []) {
  try {
    return execFileSync(bin, args, { cwd, env: childEnv(extraDirs), stdio: 'pipe', timeout: GIT_TIMEOUT })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

// Short async command; resolves to trimmed stdout, or null when it fails.
function runAsync(bin, args, cwd, extraDirs = []) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        cwd,
        env: childEnv(extraDirs),
        encoding: 'utf8',
        timeout: GIT_TIMEOUT,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout) => resolve(err ? null : String(stdout).trim())
    );
  });
}

// Long async command (git pull, npm). Sends each output line to onLine.
function runStream(bin, args, cwd, env, timeout, onLine) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ ok: false, tail: String((err && err.message) || err) });
      return;
    }
    let tail = '';
    const feed = (text) => {
      tail = (tail + text).slice(-1600);
      if (onLine) {
        for (const line of text.split('\n')) if (line.trim()) onLine(line.trim());
      }
    };
    if (child.stdout) child.stdout.on('data', (d) => feed(d.toString()));
    if (child.stderr) child.stderr.on('data', (d) => feed(d.toString()));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {}
    }, timeout);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok, tail });
    };
    child.on('error', (err) => {
      tail += '\n' + String((err && err.message) || err);
      finish(false);
    });
    child.on('close', (code) => finish(code === 0 && !timedOut));
  });
}

function findNode() {
  const home = os.homedir();
  const candidates = [
    process.env.LIFE_OS_NODE,
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/opt/homebrew/opt/node/bin/node',
    path.join(home, '.volta', 'bin', 'node'),
    path.join(home, '.local', 'bin', 'node'),
  ];
  try {
    const nvm = path.join(home, '.nvm', 'versions', 'node');
    const versions = fs.readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) candidates.push(path.join(nvm, v, 'bin', 'node'));
  } catch {}
  return candidates.find((file) => file && fs.existsSync(file)) || null;
}

function isRepo(dir) {
  return (
    !!dir &&
    fs.existsSync(path.join(dir, 'server', 'index.js')) &&
    fs.existsSync(path.join(dir, 'package.json'))
  );
}

function readBuildInfo(resourcesPath) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(resourcesPath, 'repo.json'), 'utf8'));
    return info && typeof info === 'object' ? info : null;
  } catch {
    return null;
  }
}

function findRepoRoot({ packaged, resourcesPath, appDir }) {
  const home = os.homedir();
  const buildInfo = packaged ? readBuildInfo(resourcesPath) : null;
  const candidates = [];
  if (process.env.LIFE_OS_REPO) candidates.push(process.env.LIFE_OS_REPO);
  if (buildInfo && buildInfo.repoRoot) candidates.push(buildInfo.repoRoot);
  if (!packaged && appDir) candidates.push(appDir);
  candidates.push(
    path.join(home, 'Documents', 'life-os'),
    path.join(home, 'life-os'),
    path.join(home, 'Desktop', 'life-os')
  );
  const repoRoot = candidates.find(isRepo) || null;
  const builtCommit = repoRoot && buildInfo && buildInfo.repoRoot === repoRoot ? buildInfo.commit || '' : '';
  return { repoRoot, builtCommit };
}

// onStep(text): short status for the window. onLine(line): command output for the log.
async function installAndBuild(repoRoot, changed, extraDirs = [], onStep, onLine) {
  const env = childEnv(extraDirs);
  const installArgs = ['install', '--no-audit', '--no-fund'];
  const steps = [];
  const needsRootInstall =
    changed.some((file) => /^package(-lock)?\.json$/.test(file)) ||
    !fs.existsSync(path.join(repoRoot, 'node_modules'));
  if (needsRootInstall) {
    steps.push({ label: 'Installing the latest files…', cwd: repoRoot, args: installArgs });
  }
  if (changed.some((file) => /^desktop\/package(-lock)?\.json$/.test(file))) {
    steps.push({ label: 'Installing the window files…', cwd: path.join(repoRoot, 'desktop'), args: installArgs });
  }
  steps.push({ label: 'Building the new version…', cwd: repoRoot, args: ['run', 'build'] });

  for (const step of steps) {
    if (onStep) onStep(step.label);
    const result = await runStream('npm', step.args, step.cwd, env, NPM_TIMEOUT, onLine);
    if (!result.ok) {
      console.warn('Update install failed. Starting the current version.');
      return false;
    }
  }
  return true;
}

// Build the app files again when they are missing (for example after a partial clone).
async function ensureBuilt(repoRoot, extraDirs, onStep, onLine) {
  const hasModules = fs.existsSync(path.join(repoRoot, 'node_modules'));
  const hasDist = fs.existsSync(path.join(repoRoot, 'dist', 'index.html'));
  if (hasModules && hasDist) return null;
  console.log('Life OS files are missing. Installing and building...');
  return (await installAndBuild(repoRoot, [], extraDirs, onStep, onLine)) ? 'updated' : 'failed';
}

// Pull the newest code from Git. Safe to skip when Git or the remote is missing.
// Returns 'updated' (new code, or missing files rebuilt, is ready), 'current'
// (already newest), 'failed' (new code pulled but the install or build failed),
// or 'skipped' (could not check).
async function pullUpdates(repoRoot, nodeBin, options = {}) {
  const { onStep, onLine } = options;
  if (!repoRoot) return 'skipped';
  const extra = nodeDirs(nodeBin);
  if (!(await runAsync('git', ['remote', 'get-url', 'origin'], repoRoot, extra))) {
    return (await ensureBuilt(repoRoot, extra, onStep, onLine)) || 'skipped';
  }

  const before = await runAsync('git', ['rev-parse', 'HEAD'], repoRoot, extra);
  if (!before) return (await ensureBuilt(repoRoot, extra, onStep, onLine)) || 'skipped';

  if (onStep) onStep('Checking for updates…');
  console.log('Checking for updates...');
  const pulled = await runStream('git', ['pull', '--ff-only'], repoRoot, childEnv(extra), GIT_TIMEOUT, onLine);
  if (!pulled.ok) {
    console.warn('Could not update now. Starting the current version.');
    return (await ensureBuilt(repoRoot, extra, onStep, onLine)) || 'skipped';
  }

  const after = await runAsync('git', ['rev-parse', 'HEAD'], repoRoot, extra);
  if (!after || after === before) {
    const rebuilt = await ensureBuilt(repoRoot, extra, onStep, onLine);
    if (rebuilt) return rebuilt;
    console.log('Life OS is up to date.');
    return 'current';
  }

  console.log('New version found. Installing and building...');
  const changed = ((await runAsync('git', ['diff', '--name-only', before, after], repoRoot, extra)) || '')
    .split('\n')
    .filter(Boolean);
  if (!(await installAndBuild(repoRoot, changed, extra, onStep, onLine))) return 'failed';
  return 'updated';
}

// True when the repo has a newer app window than the one built into the .app.
function needsRebuild(repoRoot, builtCommit) {
  if (!repoRoot || !builtCommit) return false;
  const changed = run(
    'git',
    [
      'diff',
      '--name-only',
      builtCommit,
      'HEAD',
      '--',
      'desktop/main.cjs',
      'desktop/pages.cjs',
      'desktop/updater.cjs',
      'desktop/window-state.cjs',
      'desktop/menu.cjs',
      'desktop/afterPack.cjs',
      'desktop/package.json',
    ],
    repoRoot
  );
  return !!changed;
}

module.exports = { shellPath, childEnv, findNode, findRepoRoot, pullUpdates, needsRebuild };
