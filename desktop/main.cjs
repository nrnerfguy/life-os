// Mac desktop wrapper. Starts the Life OS server with Node, then opens a window.
// In the Git repo it runs the newest code from the repo.
// The packaged app also pulls updates from the repo clone when it can find it.

const { app, BrowserWindow, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const { execFileSync, spawn } = require('node:child_process');

const PORT = process.env.PORT || 3145;
const isPackaged = app.isPackaged;
const NODE_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];

let win = null;
let serverProcess = null;
let quitting = false;
let notice = '';
let errorTail = '';

function shellPath() {
  const current = (process.env.PATH || '').split(':').filter(Boolean);
  return [...NODE_DIRS, ...current.filter((dir) => !NODE_DIRS.includes(dir))].join(':');
}

function childEnv() {
  return { ...process.env, PATH: shellPath(), GIT_TERMINAL_PROMPT: '0' };
}

function run(bin, args, cwd) {
  try {
    return execFileSync(bin, args, { cwd, env: childEnv(), stdio: 'pipe', timeout: 60000 }).toString().trim();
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

function findRepoRoot() {
  const home = os.homedir();
  const candidates = [];
  if (process.env.LIFE_OS_REPO) candidates.push(process.env.LIFE_OS_REPO);
  if (isPackaged) {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, 'repo.json'), 'utf8'));
      if (info.repoRoot) candidates.push(info.repoRoot);
    } catch {}
  } else {
    candidates.push(path.join(__dirname, '..'));
  }
  candidates.push(
    path.join(home, 'Documents', 'life-os'),
    path.join(home, 'life-os'),
    path.join(home, 'Desktop', 'life-os')
  );
  return candidates.find(isRepo) || null;
}

// Pull the newest code from Git. Safe to skip when Git or the remote is missing.
function pullUpdates(repoRoot) {
  if (!repoRoot) return;
  if (!run('git', ['remote', 'get-url', 'origin'], repoRoot)) return;

  const before = run('git', ['rev-parse', 'HEAD'], repoRoot);
  if (!before) return;

  console.log('Checking for updates...');
  try {
    execFileSync('git', ['pull', '--ff-only'], { cwd: repoRoot, env: childEnv(), stdio: 'inherit', timeout: 60000 });
  } catch {
    console.warn('Could not update now. Starting the current version.');
    return;
  }

  const after = run('git', ['rev-parse', 'HEAD'], repoRoot);
  if (!after || after === before) {
    console.log('Life OS is up to date.');
    return;
  }

  console.log('New version found. Installing and building...');
  const changed = (run('git', ['diff', '--name-only', before, after], repoRoot) || '').split('\n');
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
  } catch {
    console.warn('Update install failed. Starting the current version.');
  }

  if (changed.includes('desktop/main.cjs')) {
    notice =
      'Life OS updated. Quit and open it again. If the window looks the same, rebuild the app once:\ncd ~/Documents/life-os/desktop && npm run dist';
  }
}

function waitForServer(url, tries = 40) {
  return new Promise((resolve, reject) => {
    const attempt = (n) => {
      http
        .get(url + '/api/settings', (res) => {
          res.resume();
          resolve();
        })
        .on('error', () => {
          if (n <= 0) reject(new Error('The Life OS server did not start.' + (errorTail ? '\n\n' + errorTail : '')));
          else setTimeout(() => attempt(n - 1), 250);
        });
    };
    attempt(tries);
  });
}

function startServer(repoRoot, nodeBin) {
  const env = {
    ...childEnv(),
    PORT: String(PORT),
    HOST: '127.0.0.1',
    DATA_DIR: path.join(app.getPath('userData'), 'data'),
  };

  let entry;
  if (repoRoot) {
    entry = path.join(repoRoot, 'server', 'index.js');
    env.DIST_DIR = path.join(repoRoot, 'dist');
  } else {
    entry = path.join(process.resourcesPath, 'app', 'server.bundle.cjs');
    env.DIST_DIR = path.join(process.resourcesPath, 'app', 'dist');
  }

  serverProcess = spawn(nodeBin, [entry], { cwd: path.dirname(entry), env, stdio: ['ignore', 'inherit', 'pipe'] });
  serverProcess.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    process.stderr.write(text);
    errorTail = (errorTail + text).slice(-1500);
  });
  serverProcess.on('error', (err) => {
    errorTail = String((err && err.message) || err);
  });
}

function stopServer() {
  if (!serverProcess) return;
  const child = serverProcess;
  serverProcess = null;
  try {
    child.kill();
  } catch {}
}

async function openApp() {
  const repoRoot = findRepoRoot();
  pullUpdates(repoRoot);

  const nodeBin = findNode();
  if (!nodeBin) {
    throw new Error('Life OS needs Node.js. Install the LTS version from nodejs.org, then open Life OS again.');
  }

  startServer(repoRoot, nodeBin);
  const target = `http://127.0.0.1:${PORT}`;
  await waitForServer(target);

  if (!isPackaged && process.platform === 'darwin' && app.dock && repoRoot) {
    const icon = path.join(repoRoot, 'desktop', 'build', 'icon.png');
    if (fs.existsSync(icon)) app.dock.setIcon(icon);
  }

  win = new BrowserWindow({
    width: 1220,
    height: 860,
    minWidth: 760,
    minHeight: 600,
    title: 'Life OS',
    backgroundColor: '#f5f5f2',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadURL(target);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (notice) {
    const text = notice;
    notice = '';
    dialog.showMessageBox(win, { type: 'info', message: text }).catch(() => {});
  }
}

function fail(err) {
  dialog.showErrorBox('Life OS could not start', String((err && err.message) || err));
  app.quit();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(openApp).catch(fail);
}

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && !quitting) {
    openApp().catch(fail);
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  stopServer();
});
