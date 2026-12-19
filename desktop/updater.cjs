// Finds Node and the Life OS repo, and pulls updates from Git.
// Pure Node (no Electron), so it can be tested on its own.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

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

function run(bin, args, cwd, extraDirs = []) {
  try {
    return execFileSync(bin, args, { cwd, env: childEnv(extraDirs), stdio: 'pipe', timeout: GIT_TIMEOUT })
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

function installAndBuild(repoRoot, changed, extraDirs = []) {
  const env = childEnv(extraDirs);
  try {
    const needsRootInstall =
      changed.some((file) => /^package(-lock)?\.json$/.test(file)) ||
      !fs.existsSync(path.join(repoRoot, 'node_modules'));
    if (needsRootInstall) {
      execFileSync('npm', ['install', '--no-audit', '--no-fund'], {
        cwd: repoRoot,
        env,
        stdio: 'inherit',
        timeout: NPM_TIMEOUT,
      });
    }
    if (changed.some((file) => /^desktop\/package(-lock)?\.json$/.test(file))) {
      execFileSync('npm', ['install', '--no-audit', '--no-fund'], {
        cwd: path.join(repoRoot, 'desktop'),
        env,
        stdio: 'inherit',
        timeout: NPM_TIMEOUT,
      });
    }
    execFileSync('npm', ['run', 'build'], {
      cwd: repoRoot,
      env,
      stdio: 'inherit',
      timeout: NPM_TIMEOUT,
    });
    return true;
  } catch {
    console.warn('Update install failed. Starting the current version.');
    return false;
  }
}

// Build the app files again when they are missing (for example after a partial clone).
function ensureBuilt(repoRoot, extraDirs) {
  const hasModules = fs.existsSync(path.join(repoRoot, 'node_modules'));
  const hasDist = fs.existsSync(path.join(repoRoot, 'dist', 'index.html'));
  if (hasModules && hasDist) return null;
  console.log('Life OS files are missing. Installing and building...');
  return installAndBuild(repoRoot, [], extraDirs) ? 'updated' : 'failed';
}

// Pull the newest code from Git. Safe to skip when Git or the remote is missing.
// Returns 'updated' (new code, or missing files rebuilt, is ready), 'current'
// (already newest), 'failed' (new code pulled but the install or build failed),
// or 'skipped' (could not check).
function pullUpdates(repoRoot, nodeBin) {
  if (!repoRoot) return 'skipped';
  const extra = nodeDirs(nodeBin);
  if (!run('git', ['remote', 'get-url', 'origin'], repoRoot, extra)) {
    return ensureBuilt(repoRoot, extra) || 'skipped';
  }

  const before = run('git', ['rev-parse', 'HEAD'], repoRoot, extra);
  if (!before) return ensureBuilt(repoRoot, extra) || 'skipped';

  console.log('Checking for updates...');
  try {
    execFileSync('git', ['pull', '--ff-only'], {
      cwd: repoRoot,
      env: childEnv(extra),
      stdio: 'inherit',
      timeout: GIT_TIMEOUT,
    });
  } catch {
    console.warn('Could not update now. Starting the current version.');
    return ensureBuilt(repoRoot, extra) || 'skipped';
  }

  const after = run('git', ['rev-parse', 'HEAD'], repoRoot, extra);
  if (!after || after === before) {
    const rebuilt = ensureBuilt(repoRoot, extra);
    if (rebuilt) return rebuilt;
    console.log('Life OS is up to date.');
    return 'current';
  }

  console.log('New version found. Installing and building...');
  const changed = (run('git', ['diff', '--name-only', before, after], repoRoot, extra) || '')
    .split('\n')
    .filter(Boolean);
  if (!installAndBuild(repoRoot, changed, extra)) return 'failed';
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
