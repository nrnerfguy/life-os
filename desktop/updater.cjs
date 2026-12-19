// Finds Node and the Life OS repo, and pulls updates from Git.
// Pure Node (no Electron), so it can be tested on its own.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const NODE_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const GIT_TIMEOUT = 15000;

function shellPath() {
  const current = (process.env.PATH || '').split(':').filter(Boolean);
  return [...NODE_DIRS, ...current.filter((dir) => !NODE_DIRS.includes(dir))].join(':');
}

function childEnv() {
  return { ...process.env, PATH: shellPath(), GIT_TERMINAL_PROMPT: '0' };
}

function run(bin, args, cwd) {
  try {
    return execFileSync(bin, args, { cwd, env: childEnv(), stdio: 'pipe', timeout: GIT_TIMEOUT })
      .toString()
      .trim();
  } catch {
    return null;
  }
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

function installAndBuild(repoRoot, changed) {
  try {
    const needsRootInstall =
      changed.some((file) => /^package(-lock)?\.json$/.test(file)) ||
      !fs.existsSync(path.join(repoRoot, 'node_modules'));
    if (needsRootInstall) {
      execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: repoRoot, env: childEnv(), stdio: 'inherit' });
    }
    if (changed.some((file) => /^desktop\/package(-lock)?\.json$/.test(file))) {
      execFileSync('npm', ['install', '--no-audit', '--no-fund'], {
        cwd: path.join(repoRoot, 'desktop'),
        env: childEnv(),
        stdio: 'inherit',
      });
    }
    execFileSync('npm', ['run', 'build'], { cwd: repoRoot, env: childEnv(), stdio: 'inherit' });
    return true;
  } catch {
    console.warn('Update install failed. Starting the current version.');
    return false;
  }
}

// Pull the newest code from Git. Safe to skip when Git or the remote is missing.
// Returns 'updated', 'current' (already newest), 'failed' (new code pulled but
// the install or build failed), or 'skipped' (could not check).
function pullUpdates(repoRoot) {
  if (!repoRoot) return 'skipped';
  if (!run('git', ['remote', 'get-url', 'origin'], repoRoot)) return 'skipped';

  const before = run('git', ['rev-parse', 'HEAD'], repoRoot);
  if (!before) return 'skipped';

  console.log('Checking for updates...');
  try {
    execFileSync('git', ['pull', '--ff-only'], { cwd: repoRoot, env: childEnv(), stdio: 'inherit', timeout: GIT_TIMEOUT });
  } catch {
    console.warn('Could not update now. Starting the current version.');
    return 'skipped';
  }

  const after = run('git', ['rev-parse', 'HEAD'], repoRoot);
  if (!after || after === before) {
    console.log('Life OS is up to date.');
    return 'current';
  }

  console.log('New version found. Installing and building...');
  const changed = (run('git', ['diff', '--name-only', before, after], repoRoot) || '').split('\n').filter(Boolean);
  if (!installAndBuild(repoRoot, changed)) return 'failed';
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
