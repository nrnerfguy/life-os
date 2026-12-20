// Mac desktop wrapper. Starts the Life OS server with Node, then opens a window.
// The packaged app loads this file from the life-os folder (through bootstrap.cjs
// and launcher.cjs), so updates from the repo change the window too.

const { app, BrowserWindow, Menu, dialog, screen, shell, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { childEnv, findNode, findRepoRoot, pullUpdates, isShellChange } = require('./updater.cjs');
const { MIN_WIDTH, MIN_HEIGHT, loadWindowState, saveWindowState } = require('./window-state.cjs');
const { buildMenu } = require('./menu.cjs');
const { splashUrl, errorPageUrl } = require('./pages.cjs');

const PORT = process.env.PORT || 3145;
const isPackaged = app.isPackaged;
const DEFAULT_WIDTH = 1220;
const DEFAULT_HEIGHT = 860;
const LOG_LIMIT = 300000;

let win = null;
let serverProcess = null;
let serverFailed = false;
let quitting = false;
let starting = false;
let updating = false;
let errorTail = '';
let context = { repoRoot: null, nodeBin: null };

// ---------- data folder and log file ----------

function dataFolder() {
  return path.join(app.getPath('userData'), 'data');
}

// Steps go to userData/data/life-os.log, so a failed launch leaves a trace.
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.join(' ')}`;
  console.log(line);
  try {
    const dir = dataFolder();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'life-os.log');
    try {
      if (fs.statSync(file).size > LOG_LIMIT) fs.renameSync(file, file + '.old');
    } catch {}
    fs.appendFileSync(file, line + '\n');
  } catch {}
}

// ---------- server helpers ----------

function startFailure(message) {
  const tail = errorTail.trim();
  return new Error(message + (tail ? '\n\n' + tail : ''));
}

function serverStopped() {
  return serverFailed || !serverProcess || serverProcess.exitCode !== null || serverProcess.signalCode !== null;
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
  if (!serverProcess) return Promise.resolve();
  const child = serverProcess;
  serverProcess = null;
  serverFailed = false;
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    // Keep the exit handler quiet when we stop the server ourselves.
    child.removeAllListeners('exit');
    child.once('exit', finish);
    try {
      child.kill();
    } catch {
      finish();
    }
    const timer = setTimeout(finish, 1500);
    if (timer.unref) timer.unref();
  });
}

function startServer(repoRoot, nodeBin) {
  const env = {
    ...childEnv([path.dirname(nodeBin)]),
    PORT: String(PORT),
    HOST: '127.0.0.1',
    LIFE_OS_PARENT_PID: String(process.pid),
    DATA_DIR: dataFolder(),
  };

  let entry;
  if (repoRoot) {
    entry = path.join(repoRoot, 'server', 'index.js');
    env.DIST_DIR = path.join(repoRoot, 'dist');
  } else {
    entry = path.join(process.resourcesPath, 'app', 'server.bundle.cjs');
    env.DIST_DIR = path.join(process.resourcesPath, 'app', 'dist');
  }

  serverFailed = false;
  errorTail = '';
  log('Starting server:', nodeBin, entry);
  let child;
  try {
    child = spawn(nodeBin, [entry], {
      cwd: path.dirname(entry),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    serverFailed = true;
    errorTail = String((err && err.message) || err);
    log('Server could not start:', errorTail);
    return;
  }
  serverProcess = child;

  const forward = (chunk, isError) => {
    const text = chunk.toString();
    if (isError) errorTail = (errorTail + text).slice(-1500);
    for (const line of text.split('\n')) {
      if (line.trim()) log(isError ? 'server error:' : 'server:', line.trim());
    }
  };
  if (child.stdout) child.stdout.on('data', (chunk) => forward(chunk, false));
  if (child.stderr) child.stderr.on('data', (chunk) => forward(chunk, true));

  child.on('error', (err) => {
    serverFailed = true;
    errorTail = String((err && err.message) || err);
    log('Server failed to start:', errorTail);
  });
  child.on('exit', (code, signal) => {
    log('Server exited.', `code ${code}`, signal ? `signal ${signal}` : '');
    if (quitting || !win || starting) return;
    showErrorPage(startFailure('The Life OS server stopped.'));
  });
}

// ---------- window ----------

function windowStateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadPage(url) {
  if (!win) return;
  try {
    const pending = win.loadURL(url);
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (err) {
    log('Could not load page:', String((err && err.message) || err));
  }
}

// Change the line of text on the splash page while startup work runs.
function setSplashStatus(text) {
  if (!win) return;
  try {
    const pending = win.webContents.executeJavaScript(
      `(() => { const el = document.getElementById('status'); if (el) el.textContent = ${JSON.stringify(text)}; })()`,
      true
    );
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch {}
}

function showErrorPage(err) {
  if (!win) return false;
  const message = String((err && err.message) || err || 'Something went wrong.');
  log('Error shown in window:', message.replace(/\n+/g, ' | '));
  const hint =
    'Close this window, then open Life OS again. If it still fails, open Life OS → Open Data Folder and read life-os.log.';
  try {
    loadPage(errorPageUrl('Life OS could not start', message, hint));
    return true;
  } catch {
    return false;
  }
}

function onceLoaded(target, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    if (target && target.webContents && typeof target.webContents.once === 'function') {
      target.webContents.once('did-finish-load', finish);
    }
    const timer = setTimeout(finish, timeoutMs);
    if (timer.unref) timer.unref();
  });
}

function createWindow() {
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
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  log('Window created.', saved ? `Restored bounds ${JSON.stringify(saved)}` : 'Default size');

  win.on('close', () => {
    if (!win) return;
    // Do not store the full-screen size; keep the last normal window bounds.
    if (win.isFullScreen && win.isFullScreen()) return;
    const bounds = win.isMaximized && win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    saveWindowState(windowStateFile(), bounds);
  });
  win.on('closed', () => {
    win = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  if (win.webContents.on) {
    win.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isMainFrame === false || errorCode === -3) return;
      if (!validatedURL || String(validatedURL).startsWith('data:')) return;
      log(`Page failed to load: ${errorDescription} (${errorCode}) ${validatedURL}`);
      showErrorPage(
        new Error(`The Life OS page did not load. ${errorDescription || 'Unknown error'} (${errorCode})`)
      );
    });
    win.webContents.on('render-process-gone', (event, details) => {
      log('Window stopped:', JSON.stringify(details || {}));
      if (details && details.reason === 'clean-exit') return;
      showErrorPage(new Error('The Life OS window stopped. Close this window and open Life OS again.'));
    });
  }

  loadPage(splashUrl());
  return win;
}

// ---------- menu actions ----------

function showInfo(message, detail) {
  const options = { type: 'info', title: 'Life OS', message };
  if (detail) options.detail = detail;
  if (win) dialog.showMessageBox(win, options).catch(() => {});
  else dialog.showMessageBox(options).catch(() => {});
}

// Start the app again so changed window files load on the next launch.
function restartForWindowUpdate() {
  log('Window files changed. Restarting with the new version.');
  quitting = true;
  if (app.relaunch) app.relaunch();
  app.quit();
}

function openFolder(sub) {
  const dir = path.join(dataFolder(), sub || '');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  shell.openPath(dir).catch(() => {});
}

// Check Git for newer code. Used by the menu and by the button in Settings.
// Resolves to { status }, where status is one of: current, reloaded, restarted,
// failed, skipped, no-repo, busy, starting, error.
async function performUpdateCheck() {
  if (updating) return { status: 'busy' };
  const { repoRoot, nodeBin } = context;
  if (starting) return { status: 'starting' };
  if (!repoRoot) return { status: 'no-repo' };

  updating = true;
  let shellUpdated = false;
  let serverStopped = false;
  try {
    const result = await pullUpdates(repoRoot, nodeBin, {
      onLine: (line) => log('update:', line),
      onChanged: (files) => {
        shellUpdated = isShellChange(files);
      },
    });
    log('Manual update check:', result);
    if (result === 'skipped' || result === 'failed' || result === 'current') {
      return { status: result };
    }
    if (quitting || !win) return { status: 'restarted' };

    if (shellUpdated) {
      restartForWindowUpdate();
      return { status: 'restarted' };
    }

    // New code is ready. Start the server again and reload the window so it runs now.
    await stopServer();
    serverStopped = true;
    errorTail = '';
    const target = `http://127.0.0.1:${PORT}`;
    startServer(repoRoot, nodeBin);
    await waitForServer(target);
    if (quitting || !win) return { status: 'restarted' };
    log('Update ready. Loading', target);
    loadPage(target);
    return { status: 'reloaded' };
  } catch (err) {
    log('Update check failed:', String((err && err.message) || err));
    // The old server is gone after a restart attempt, so show the error page.
    if (serverStopped) fail(err);
    return { status: 'error' };
  } finally {
    updating = false;
  }
}

async function checkForUpdates() {
  const { status } = await performUpdateCheck();
  if (quitting || !win) return;
  if (status === 'busy') return;
  if (status === 'starting') {
    showInfo('Life OS is still starting', 'Try again in a moment.');
    return;
  }
  if (status === 'no-repo') {
    showInfo(
      'Could not check for updates',
      'Life OS could not find the life-os folder. Keep the folder in Documents to get updates.'
    );
    return;
  }
  if (status === 'skipped' || status === 'error') {
    showInfo('Could not check for updates', 'Life OS could not pull the newest code. Check your internet connection and try again.');
    return;
  }
  if (status === 'failed') {
    showInfo('The update did not finish', 'Life OS kept the last working version. Use Life OS → Check for Updates… to try again.');
    return;
  }
  if (status === 'current') {
    showInfo('Life OS is up to date', 'You have the newest version.');
  }
  // For reloaded and restarted, the window reloads or the app starts again by itself.
}

function setupMenu() {
  if (!Menu || typeof Menu.buildFromTemplate !== 'function') return;
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenu({ checkForUpdates, openFolder })));
}

// Let the Settings button ask the window to check for updates.
function setupIpc() {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return;
  ipcMain.handle('life-os:check-updates', (event) => {
    if (!win || event.sender !== win.webContents) return { status: 'error' };
    return performUpdateCheck();
  });
}

// ---------- startup ----------

async function openApp() {
  if (starting || win) return;
  starting = true;
  try {
    log(
      'Opening Life OS.',
      isPackaged ? 'Packaged app.' : 'Dev app.',
      app.getVersion ? `Version ${app.getVersion()}.` : ''
    );

    // Show a window at once, so the user sees progress during updates and startup.
    const splash = createWindow();
    await onceLoaded(splash, 1500);
    if (quitting || !win) return;

    const { repoRoot } = findRepoRoot({
      packaged: isPackaged,
      resourcesPath: process.resourcesPath,
      appDir: path.join(__dirname, '..'),
    });

    const nodeBin = findNode();
    if (!nodeBin) {
      throw new Error('Life OS needs Node.js 22.13 or newer. Install the LTS version from nodejs.org, then open Life OS again.');
    }

    context = { repoRoot, nodeBin };
    log('Repo:', repoRoot || 'not found', '| Node:', nodeBin);

    let shellUpdated = false;
    const updateResult = await pullUpdates(repoRoot, nodeBin, {
      onStep: (text) => setSplashStatus(text),
      onLine: (line) => log('update:', line),
      onChanged: (files) => {
        shellUpdated = isShellChange(files);
      },
    });
    log('Update check:', updateResult);
    if (quitting || !win) return;

    if (shellUpdated) {
      setSplashStatus('Restarting with the new version…');
      restartForWindowUpdate();
      return;
    }

    if (repoRoot && !fs.existsSync(path.join(repoRoot, 'dist', 'index.html'))) {
      throw new Error(
        'Life OS could not build the app files. Open Terminal in the life-os folder and run: npm install && npm run build'
      );
    }

    setSplashStatus('Starting up…');
    startServer(repoRoot, nodeBin);
    const target = `http://127.0.0.1:${PORT}`;
    await waitForServer(target);
    if (quitting || !win) return;

    if (process.platform === 'darwin' && app.dock && repoRoot) {
      const icon = path.join(repoRoot, 'desktop', 'build', 'icon.png');
      if (fs.existsSync(icon)) app.dock.setIcon(icon);
    }

    log('Server is ready. Loading', target);
    loadPage(target);

    if (updateResult === 'failed') {
      showInfo(
        'The update did not finish',
        'Life OS found new code but could not install or build it. Life OS started with the last working version. Use Life OS → Check for Updates… to try again.'
      );
    }
  } catch (err) {
    fail(err);
  } finally {
    starting = false;
  }
}

function fail(err) {
  if (quitting) return;
  const message = String((err && err.message) || err);
  log('Could not start:', message.replace(/\n+/g, ' | '));
  if (showErrorPage(err)) return;
  dialog.showErrorBox('Life OS could not start', message);
  app.quit();
}

// ---------- single copy ----------

const ackFile = path.join(app.getPath('userData'), 'second-instance');
const lockAskedAt = Date.now();
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // Another copy holds the lock and should bring its window forward. If it does
  // not answer (for example, an old copy with no window), say so before closing.
  setTimeout(() => {
    let answered = false;
    try {
      answered = Number(fs.readFileSync(ackFile, 'utf8').trim()) >= lockAskedAt - 50;
    } catch {}
    log(answered ? 'Another copy answered. This copy closes.' : 'Another copy did not answer.');
    if (!answered) {
      dialog.showErrorBox(
        'Life OS is already open',
        'Another copy of Life OS is open, but it did not show a window.\n\nQuit Life OS in the Dock or in Activity Monitor, then open Life OS again.'
      );
    }
    app.quit();
  }, 1200);
} else {
  app.on('second-instance', () => {
    try {
      fs.mkdirSync(path.dirname(ackFile), { recursive: true });
      fs.writeFileSync(ackFile, String(Date.now()));
    } catch {}
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    } else if (!starting && !quitting) {
      openApp();
    }
  });

  app
    .whenReady()
    .then(() => {
      setupMenu();
      setupIpc();
      return openApp();
    })
    .catch(fail);

  app.on('activate', () => {
    if (!win && !starting && !quitting) openApp();
  });
}

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  log('Quitting.');
  stopServer();
});
