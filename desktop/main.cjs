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
const LOG_LIMIT = 300000;

let win = null;
let serverProcess = null;
let serverFailed = false;
let quitting = false;
let starting = false;
let updating = false;
let errorTail = '';
let context = { repoRoot: null, builtCommit: '', nodeBin: null };

// ---------- log file (userData/data/life-os.log) ----------

function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.join(' ')}`;
  console.log(line);
  try {
    const dir = path.join(app.getPath('userData'), 'data');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'life-os.log');
    try {
      if (fs.statSync(file).size > LOG_LIMIT) fs.renameSync(file, file + '.old');
    } catch {}
    fs.appendFileSync(file, line + '\n');
  } catch {}
}

// ---------- built-in pages ----------

function pageUrl(html) {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const PAGE_HEAD = `<!doctype html><html><head><meta charset="utf-8"><title>Life OS</title><style>
html,body{min-height:100%;margin:0}
body{box-sizing:border-box;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:48px;background:#f5f5f2;color:#111311;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:560px;text-align:center}
.mark{width:38px;height:38px;margin:0 auto 18px;border-radius:50%;border:3px solid #dfe5df;border-top-color:#1f6b47;animation:spin .9s linear infinite}
h1{margin:0 0 10px;font-size:22px;font-weight:600;letter-spacing:-.01em}
p{margin:0;color:#5b615c;font-size:14px;line-height:1.5}
pre{margin:18px 0;padding:14px 16px;border-radius:10px;background:#fff;border:1px solid #e2e4df;color:#333834;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;text-align:left;white-space:pre-wrap;word-break:break-word;max-height:45vh;overflow:auto;-webkit-user-select:text;user-select:text}
h1,pre,p{-webkit-user-select:text;user-select:text}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.mark{animation:none}}
</style></head><body>`;

function splashUrl() {
  return pageUrl(
    PAGE_HEAD +
      `<div class="wrap" role="status" aria-live="polite"><div class="mark" aria-hidden="true"></div><h1>Life OS</h1><p>Starting up…</p></div></body></html>`
  );
}

function errorPageUrl(title, message, hint) {
  return pageUrl(
    PAGE_HEAD +
      `<div class="wrap" role="alert"><h1>${esc(title)}</h1><pre>${esc(message)}</pre><p>${esc(hint)}</p></div></body></html>`
  );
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

  if (child.stdout) {
    child.stdout.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) if (line.trim()) log('server:', line.trim());
    });
  }
  if (child.stderr) {
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      errorTail = (errorTail + text).slice(-1500);
      for (const line of text.split('\n')) if (line.trim()) log('server error:', line.trim());
    });
  }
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
  if (starting) {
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
    const result = pullUpdates(repoRoot, nodeBin);
    log('Manual update check:', result);
    if (result === 'skipped') {
      showInfo('Could not check for updates', 'Life OS could not pull the newest code. Check your internet connection and try again.');
      return;
    }
    if (result === 'failed') {
      showInfo('The update did not finish', 'Life OS kept the last working version. Use Life OS → Check for Updates… to try again.');
      return;
    }
    if (result === 'current') {
      showInfo('Life OS is up to date', 'You have the newest version.');
      return;
    }

    // New code is ready. Start the server again and reload the window so it runs now.
    await stopServer();
    errorTail = '';
    const target = `http://127.0.0.1:${PORT}`;
    startServer(repoRoot, nodeBin);
    await waitForServer(target);
    if (quitting || !win) return;
    log('Update ready. Loading', target);
    loadPage(target);
    if (needsRebuild(repoRoot, builtCommit)) showRebuildNotice(repoRoot);
  } catch (err) {
    fail(err);
  } finally {
    updating = false;
  }
}

function setupMenu() {
  if (!Menu || typeof Menu.buildFromTemplate !== 'function') return;
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenu({ checkForUpdates, openFolder })));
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

    const { repoRoot, builtCommit } = findRepoRoot({
      packaged: isPackaged,
      resourcesPath: process.resourcesPath,
      appDir: path.join(__dirname, '..'),
    });

    const nodeBin = findNode();
    if (!nodeBin) {
      throw new Error('Life OS needs Node.js. Install the LTS version from nodejs.org, then open Life OS again.');
    }

    context = { repoRoot, builtCommit, nodeBin };
    log('Repo:', repoRoot || 'not found', '| Node:', nodeBin, '| Built from:', builtCommit || 'unknown');

    const updateResult = pullUpdates(repoRoot, nodeBin);
    log('Update check:', updateResult);
    if (quitting || !win) return;

    if (repoRoot && !fs.existsSync(path.join(repoRoot, 'dist', 'index.html'))) {
      throw new Error(
        'Life OS could not build the app files. Open Terminal in the life-os folder and run: npm install && npm run build'
      );
    }

    startServer(repoRoot, nodeBin);
    const target = `http://127.0.0.1:${PORT}`;
    await waitForServer(target);
    if (quitting || !win) return;

    if (!isPackaged && process.platform === 'darwin' && app.dock && repoRoot) {
      const icon = path.join(repoRoot, 'desktop', 'build', 'icon.png');
      if (fs.existsSync(icon)) app.dock.setIcon(icon);
    }

    log('Server is ready. Loading', target);
    loadPage(target);

    if (isPackaged && repoRoot && needsRebuild(repoRoot, builtCommit)) showRebuildNotice(repoRoot);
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
  const message = String((err && err.message) || err);
  log('Could not start:', message.replace(/\n+/g, ' | '));
  if (showErrorPage(err)) return;
  dialog.showErrorBox('Life OS could not start', message);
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
    } else if (!starting && !quitting) {
      openApp();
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
