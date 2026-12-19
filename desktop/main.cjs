// Mac desktop wrapper. Starts the Life OS server with Node, then opens a window.
// In the Git repo it runs the newest code from the repo.
// The packaged app also pulls updates from the repo clone when it can find it.

const { app, BrowserWindow, Menu, dialog, screen, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { childEnv, findNode, findRepoRoot, pullUpdates, needsRebuild } = require('./updater.cjs');
const { MIN_WIDTH, MIN_HEIGHT, loadWindowState, saveWindowState } = require('./window-state.cjs');
const { buildMenu } = require('./menu.cjs');

const PORT = process.env.PORT || 3145;
const isPackaged = app.isPackaged;
const DEFAULT_WIDTH = 1220;
const DEFAULT_HEIGHT = 860;

let win = null;
let serverProcess = null;
let quitting = false;
let starting = false;
let updating = false;
let errorTail = '';
let context = { repoRoot: null, builtCommit: '', nodeBin: null };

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
  // Keep the exit handler quiet when we stop the server ourselves.
  child.removeAllListeners('exit');
  try {
    child.kill();
  } catch {}
}

function startServer(repoRoot, nodeBin) {
  const env = {
    ...childEnv(),
    PORT: String(PORT),
    HOST: '127.0.0.1',
    LIFE_OS_PARENT_PID: String(process.pid),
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

// ---------- menu actions ----------

function windowStateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function showInfo(message, detail) {
  const options = { type: 'info', title: 'Life OS', message };
  if (detail) options.detail = detail;
  if (win) dialog.showMessageBox(win, options).catch(() => {});
  else dialog.showMessageBox(options).catch(() => {});
}

function showRebuildNotice(repoRoot) {
  showInfo(
    'A newer app window is ready.',
    `Rebuild Life OS.app once, then replace the copy in Applications:\n\ncd ${repoRoot}/desktop && npm run dist`
  );
}

function openFolder(sub) {
  const dir = path.join(app.getPath('userData'), 'data', sub || '');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  shell.openPath(dir).catch(() => {});
}

async function checkForUpdates() {
  if (updating) return;
  const { repoRoot, builtCommit, nodeBin } = context;
  if (!repoRoot && starting) {
    showInfo('Life OS is still starting', 'Try again in a moment.');
    return;
  }
  if (!repoRoot) {
    showInfo(
      'Could not check for updates',
      'Life OS could not find the life-os folder. Keep the folder in Documents to get updates.'
    );
    return;
  }

  updating = true;
  try {
    const result = pullUpdates(repoRoot);
    if (result === 'skipped') {
      showInfo('Could not check for updates', 'Life OS could not pull the newest code. Check your internet connection and try again.');
      return;
    }
    if (result === 'failed') {
      showInfo('The update did not finish', 'Life OS kept the current version. Use Life OS → Check for Updates… to try again.');
      return;
    }
    if (result === 'current') {
      showInfo('Life OS is up to date', 'You have the newest version.');
      return;
    }

    // New code is ready. Start the server again and reload the window so it runs now.
    stopServer();
    errorTail = '';
    const target = `http://127.0.0.1:${PORT}`;
    try {
      startServer(repoRoot, nodeBin);
      await waitForServer(target);
      if (win) win.loadURL(target);
    } catch (err) {
      fail(err);
      return;
    }
    if (needsRebuild(repoRoot, builtCommit)) showRebuildNotice(repoRoot);
  } finally {
    updating = false;
  }
}

function setupMenu() {
  if (!Menu || typeof Menu.buildFromTemplate !== 'function') return;
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(buildMenu({ checkForUpdates, openFolder }))
  );
}

// ---------- window and startup ----------

function showWindow(target) {
  const saved = loadWindowState(windowStateFile(), (bounds) =>
    screen && typeof screen.getDisplayMatching === 'function'
      ? screen.getDisplayMatching(bounds).workArea
      : null
  );
  const size = saved || { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  win = new BrowserWindow({
    width: size.width,
    height: size.height,
    ...(saved ? { x: saved.x, y: saved.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'Life OS',
    backgroundColor: '#f5f5f2',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.on('close', () => {
    if (!win) return;
    // Do not store the full-screen size; keep the last normal window bounds.
    if (win.isFullScreen && win.isFullScreen()) return;
    const bounds = win.isMaximized && win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    saveWindowState(windowStateFile(), bounds);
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

    context = { repoRoot, builtCommit, nodeBin };
    startServer(repoRoot, nodeBin);
    const target = `http://127.0.0.1:${PORT}`;
    await waitForServer(target);

    if (!isPackaged && process.platform === 'darwin' && app.dock && repoRoot) {
      const icon = path.join(repoRoot, 'desktop', 'build', 'icon.png');
      if (fs.existsSync(icon)) app.dock.setIcon(icon);
    }

    showWindow(target);

    if (isPackaged && repoRoot && needsRebuild(repoRoot, builtCommit)) showRebuildNotice(repoRoot);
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

  app
    .whenReady()
    .then(() => {
      setupMenu();
      return openApp();
    })
    .catch(fail);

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
