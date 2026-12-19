// Mac desktop wrapper. Starts the Life OS server with Node, then opens a window.
// In the Git repo it runs the newest code from the repo.
// The packaged app also pulls updates from the repo clone when it can find it.

const { app, BrowserWindow, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { childEnv, findNode, findRepoRoot, pullUpdates, needsRebuild } = require('./updater.cjs');

const PORT = process.env.PORT || 3145;
const isPackaged = app.isPackaged;

let win = null;
let serverProcess = null;
let quitting = false;
let starting = false;
let errorTail = '';

function startFailure(message) {
  const tail = errorTail.trim();
  return new Error(message + (tail ? '\n\n' + tail : ''));
}

function serverStopped() {
  return !serverProcess || serverProcess.exitCode !== null || serverProcess.signalCode !== null;
}

function waitForServer(url, tries = 40) {
  return new Promise((resolve, reject) => {
    const attempt = (n) => {
      if (serverStopped()) {
        reject(startFailure('The Life OS server stopped before the app could open.'));
        return;
      }
      const retry = () => {
        if (serverStopped()) {
          reject(startFailure('The Life OS server stopped before the app could open.'));
        } else if (n <= 0) {
          reject(startFailure('The Life OS server did not start.'));
        } else {
          setTimeout(() => attempt(n - 1), 250);
        }
      };
      const req = http.get(url + '/api/settings', (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve();
        } else if (n <= 0) {
          reject(startFailure(`The Life OS server answered with code ${res.statusCode}.`));
        } else {
          setTimeout(() => attempt(n - 1), 250);
        }
      });
      req.setTimeout(1000, () => req.destroy(new Error('Request timed out.')));
      req.on('error', retry);
    };
    attempt(tries);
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

  const child = spawn(nodeBin, [entry], { cwd: path.dirname(entry), env, stdio: ['ignore', 'inherit', 'pipe'] });
  serverProcess = child;
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    process.stderr.write(text);
    errorTail = (errorTail + text).slice(-1500);
  });
  child.on('error', (err) => {
    errorTail = String((err && err.message) || err);
  });
  child.on('exit', () => {
    if (quitting || !win) return;
    dialog.showErrorBox('Life OS stopped', startFailure('The Life OS server closed.').message);
    app.quit();
  });
}

function showWindow(target) {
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
}

async function openApp() {
  if (starting || win) return;
  starting = true;
  try {
    const { repoRoot, builtCommit } = findRepoRoot({
      packaged: isPackaged,
      resourcesPath: process.resourcesPath,
      appDir: path.join(__dirname, '..'),
    });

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

    showWindow(target);

    if (isPackaged && repoRoot && needsRebuild(repoRoot, builtCommit)) {
      dialog
        .showMessageBox(win, {
          type: 'info',
          title: 'Life OS',
          message: 'A newer app window is ready.',
          detail: `Rebuild Life OS.app once, then replace the copy in Applications:\n\ncd ${repoRoot}/desktop && npm run dist`,
        })
        .catch(() => {});
    }
  } finally {
    starting = false;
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

  app.on('activate', () => {
    if (!win && !starting && !quitting) openApp().catch(fail);
  });
}

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  stopServer();
});
