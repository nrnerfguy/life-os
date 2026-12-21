// Mac desktop wrapper. Starts the Life OS server with Node, then opens a window.
// The packaged app loads this file from the life-os folder (through bootstrap.cjs
// and launcher.cjs), so updates from the repo change the window too.

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  screen,
  shell,
  ipcMain,
  Tray,
  nativeImage,
  Notification,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { childEnv, ensureCurrentNode, findRepoRoot, pullUpdates, isShellChange } = require('./updater.cjs');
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
let errorShown = false;
let quitting = false;
let starting = false;
let updating = false;
let errorTail = '';
let context = { repoRoot: null, nodeBin: null };
let tray = null;
let quickWin = null;
let quickBlurTimer = null;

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
    // The desktop app listens on this Mac only, so it never uses the website password gate.
    LIFEOS_PASSWORD: '',
    LIFEOS_CODE_SECRET: '',
    LIFEOS_SYNC_KEY: '',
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
    'Close this window, then open Life OS again from the menu bar icon or the Dock. If it still fails, open Life OS → Open Data Folder and read life-os.log.';
  try {
    errorShown = true;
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
  errorShown = false;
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
      // Keep the Daily Photo reminder timer running when the window is hidden in the menu bar.
      backgroundThrottling: false,
    },
  });

  log('Window created.', saved ? `Restored bounds ${JSON.stringify(saved)}` : 'Default size');

  win.on('close', (event) => {
    if (!win) return;
    // Do not store the full-screen size; keep the last normal window bounds.
    if (!(win.isFullScreen && win.isFullScreen())) {
      const bounds = win.isMaximized && win.isMaximized() ? win.getNormalBounds() : win.getBounds();
      saveWindowState(windowStateFile(), bounds);
    }
    // Closing the main window hides it in the menu bar. Use Quit Life OS or Cmd+Q to stop it.
    // An error page closes for real, so the hint to close and open again works.
    if (!quitting && !errorShown) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    win = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  if (win.webContents.on) {
    win.webContents.on('did-finish-load', () => {
      try {
        const url = win && win.webContents ? win.webContents.getURL() : '';
        if (url && !url.startsWith('data:')) errorShown = false;
      } catch {}
    });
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
  const parent = win && win.isVisible && win.isVisible() ? win : null;
  if (parent) dialog.showMessageBox(parent, options).catch(() => {});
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

// Get a newer Node.js and start the local server with it again. Used by the
// Try again button in Settings when the time zone warning shows.
async function fixTimeZone() {
  if (updating || starting) return { ok: false };
  if (quitting || !win) return { ok: false };
  updating = true;
  let serverStopped = false;
  try {
    const info = await ensureCurrentNode({
      userDataDir: app.getPath('userData'),
      onLog: (line) => log('node:', line),
    });
    if (!info.nodeBin || !info.current) {
      log('Time zone fix did not find a current Node.js:', info.error || 'no Node.js');
      return { ok: false };
    }
    await stopServer();
    serverStopped = true;
    errorTail = '';
    context = { ...context, nodeBin: info.nodeBin };
    const target = `http://127.0.0.1:${PORT}`;
    startServer(context.repoRoot, info.nodeBin);
    await waitForServer(target);
    if (quitting || !win) return { ok: true };
    log('Current Node.js ready. Loading', target, 'with', info.nodeBin);
    loadPage(target);
    return { ok: true };
  } catch (err) {
    log('Time zone fix failed:', String((err && err.message) || err).replace(/\n+/g, ' | '));
    if (serverStopped) fail(err);
    return { ok: false };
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

// ---------- menu bar quick panel ----------

function macTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

// Small JSON request from the desktop wrapper to the local Life OS server.
function apiRequest(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = payload
      ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
      : {};
    const req = http.request(
      { host: '127.0.0.1', port: Number(PORT), path: apiPath, method, headers },
      (res) => {
        let text = '';
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {}
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
          else {
            reject(
              new Error((data && data.error) || `Life OS answered with code ${res.statusCode}.`)
            );
          }
        });
      }
    );
    req.on('error', () => reject(new Error('Life OS is still starting. Try again in a moment.')));
    req.setTimeout(10000, () => req.destroy(new Error('Life OS took too long to answer.')));
    if (payload) req.write(payload);
    req.end();
  });
}

function hideQuickPanel() {
  if (quickWin && quickWin.isVisible()) quickWin.hide();
}

function showMainWindow() {
  hideQuickPanel();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  if (!starting && !quitting) openApp();
}

function createQuickPanel() {
  if (quickWin) return quickWin;
  quickWin = new BrowserWindow({
    width: 340,
    height: 560,
    show: false,
    frame: false,
    resizable: false,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#f5f5f2',
    webPreferences: {
      preload: path.join(__dirname, 'quick-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    quickWin.setAlwaysOnTop(true, 'floating');
  } catch {}
  quickWin.on('blur', () => {
    if (!quickWin || quitting) return;
    if (quickWin.webContents.isDevToolsOpened && quickWin.webContents.isDevToolsOpened()) return;
    clearTimeout(quickBlurTimer);
    quickBlurTimer = setTimeout(() => {
      if (quickWin && !quickWin.isFocused() && !quitting) quickWin.hide();
    }, 150);
  });
  quickWin.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      quickWin.hide();
    }
  });
  quickWin.on('closed', () => {
    quickWin = null;
  });
  quickWin.loadFile(path.join(__dirname, 'quick.html')).catch((err) => {
    log('Could not load the quick panel:', String((err && err.message) || err));
  });
  return quickWin;
}

function positionQuickPanel() {
  if (!quickWin) return;
  const width = 340;
  const height = 560;
  const bounds = tray && tray.getBounds ? tray.getBounds() : null;
  let display = null;
  if (bounds && screen && screen.getDisplayNearestPoint) {
    display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
  } else if (screen && screen.getPrimaryDisplay) {
    display = screen.getPrimaryDisplay();
  }
  const area = (display && display.workArea) || { x: 0, y: 0, width: 1440, height: 900 };
  let x = bounds
    ? Math.round(bounds.x + bounds.width / 2 - width / 2)
    : area.x + area.width - width - 12;
  let y = bounds ? Math.round(bounds.y + bounds.height + 6) : area.y + 12;
  if (bounds && bounds.y > area.y + area.height / 2) {
    y = Math.round(bounds.y - height - 6);
  }
  x = Math.min(Math.max(x, area.x + 8), area.x + area.width - width - 8);
  y = Math.min(Math.max(y, area.y + 8), area.y + area.height - height - 8);
  quickWin.setPosition(x, y, false);
}

function showQuickPanel() {
  const panel = createQuickPanel();
  clearTimeout(quickBlurTimer);
  positionQuickPanel();
  panel.show();
  panel.focus();
  const sendShow = () => {
    if (!panel || panel.isDestroyed()) return;
    panel.webContents.send('life-os:quick-show');
    panel.focus();
  };
  if (panel.webContents.isLoading && panel.webContents.isLoading()) {
    panel.webContents.once('did-finish-load', sendShow);
  } else {
    sendShow();
  }
}

function toggleQuickPanel() {
  if (quickWin && quickWin.isVisible()) hideQuickPanel();
  else showQuickPanel();
}

function trayIconPath() {
  const candidates = [];
  if (context.repoRoot) {
    candidates.push(path.join(context.repoRoot, 'desktop', 'build', 'trayTemplate.png'));
  }
  candidates.push(path.join(process.resourcesPath, 'app', 'trayTemplate.png'));
  candidates.push(path.join(__dirname, 'build', 'trayTemplate.png'));
  return candidates.find((file) => fs.existsSync(file)) || '';
}

function setupTray() {
  if (!Tray || tray) return;
  const iconPath = trayIconPath();
  if (!iconPath) {
    log('Tray icon not found. Menu bar quick add is off.');
    return;
  }
  try {
    const icon = nativeImage.createFromPath(iconPath);
    if (process.platform === 'darwin' && icon.setTemplateImage) icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.setToolTip('Life OS');
    const menu = Menu.buildFromTemplate([
      { label: 'Open Life OS', click: () => showMainWindow() },
      { label: 'Quick Add…', click: () => showQuickPanel() },
      { type: 'separator' },
      { label: 'Check for Updates…', click: () => checkForUpdates() },
      { label: 'Open Data Folder', click: () => openFolder('') },
      { type: 'separator' },
      { label: 'Quit Life OS', click: () => { quitting = true; app.quit(); } },
    ]);
    tray.on('click', () => toggleQuickPanel());
    tray.on('right-click', () => tray.popUpContextMenu(menu));
  } catch (err) {
    log('Could not create the menu bar icon:', String((err && err.message) || err));
  }
}

// Let the Settings button ask the window to check for updates, choose a folder
// and show notifications. The quick panel has its own small set of actions.
function setupIpc() {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return;
  ipcMain.handle('life-os:check-updates', (event) => {
    if (!win || event.sender !== win.webContents) return { status: 'error' };
    return performUpdateCheck();
  });
  ipcMain.handle('life-os:fix-time-zone', (event) => {
    if (!win || event.sender !== win.webContents) return { ok: false };
    return fixTimeZone();
  });
  ipcMain.handle('life-os:choose-photo-folder', async (event, current) => {
    if (!win || event.sender !== win.webContents) return { canceled: true, path: '' };
    const fallback = app.getPath('pictures');
    const defaultPath =
      typeof current === 'string' && current && fs.existsSync(current) ? current : fallback;
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose Daily Photo folder',
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return {
      canceled: Boolean(result.canceled),
      path: result.canceled ? '' : result.filePaths[0] || '',
    };
  });
  ipcMain.handle('life-os:choose-backup-folder', async (event, current) => {
    if (!win || event.sender !== win.webContents) return { canceled: true, path: '' };
    const fallback = app.getPath('documents');
    const defaultPath =
      typeof current === 'string' && current && fs.existsSync(current) ? current : fallback;
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose backup folder',
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return {
      canceled: Boolean(result.canceled),
      path: result.canceled ? '' : result.filePaths[0] || '',
    };
  });
  ipcMain.handle('life-os:show-notification', (event, payload) => {
    if (!win || event.sender !== win.webContents) return { ok: false };
    try {
      if (!Notification || (Notification.isSupported && !Notification.isSupported())) {
        return { ok: false };
      }
      const title = String(payload?.title || 'Life OS').slice(0, 80);
      const body = String(payload?.body || '').slice(0, 240);
      new Notification({ title, body }).show();
      return { ok: true };
    } catch (err) {
      log('Notification failed:', String((err && err.message) || err));
      return { ok: false };
    }
  });
  const fromQuick = (event) => Boolean(quickWin && event.sender === quickWin.webContents);
  ipcMain.handle('life-os:quick-load', async (event) => {
    if (!fromQuick(event)) return { error: 'Not allowed.' };
    try {
      const query = `tz=${encodeURIComponent(macTimeZone())}`;
      const [day, todos] = await Promise.all([
        apiRequest('GET', `/api/day?${query}`),
        apiRequest('GET', `/api/todos?${query}`),
      ]);
      return {
        today: day.today,
        habits: (day.habits || [])
          .filter((habit) => !habit.special)
          .map((habit) => ({ key: habit.key, label: habit.label, done: habit.done })),
        todos: (todos.todos || []).filter((todo) => !todo.done),
      };
    } catch (err) {
      return { error: String((err && err.message) || 'Could not load today.') };
    }
  });
  ipcMain.handle('life-os:quick-add-todo', async (event, text) => {
    if (!fromQuick(event)) return { error: 'Not allowed.' };
    const value = String(text || '').trim();
    if (!value) return { error: 'Write a task first.' };
    try {
      await apiRequest('POST', `/api/todos?tz=${encodeURIComponent(macTimeZone())}`, {
        text: value,
      });
      return { ok: true };
    } catch (err) {
      return { error: String((err && err.message) || 'Could not add the task.') };
    }
  });
  ipcMain.handle('life-os:quick-toggle-habit', async (event, habit) => {
    if (!fromQuick(event)) return { error: 'Not allowed.' };
    try {
      const tz = macTimeZone();
      const query = `tz=${encodeURIComponent(tz)}`;
      const day = await apiRequest('GET', `/api/day?${query}`);
      const item = (day.habits || []).find((entry) => entry.key === habit && !entry.special);
      if (!item) return { error: 'That habit cannot be ticked here.' };
      await apiRequest('POST', '/api/tracker/toggle', { date: day.today, habit, tz });
      return { ok: true };
    } catch (err) {
      return { error: String((err && err.message) || 'Could not tick that habit.') };
    }
  });
  ipcMain.handle('life-os:quick-toggle-todo', async (event, id) => {
    if (!fromQuick(event)) return { error: 'Not allowed.' };
    try {
      await apiRequest(
        'POST',
        `/api/todos/${Number(id)}/toggle?tz=${encodeURIComponent(macTimeZone())}`,
        {}
      );
      return { ok: true };
    } catch (err) {
      return { error: String((err && err.message) || 'Could not change the task.') };
    }
  });
  ipcMain.handle('life-os:quick-open-app', (event) => {
    if (!fromQuick(event)) return { ok: false };
    showMainWindow();
    return { ok: true };
  });
  ipcMain.handle('life-os:quick-hide', (event) => {
    if (!fromQuick(event)) return { ok: false };
    hideQuickPanel();
    return { ok: true };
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

    // Use a Node with current time zone data. When this Mac's Node is old or
    // missing, Life OS gets the newest LTS version from nodejs.org by itself.
    const nodeInfo = await ensureCurrentNode({
      userDataDir: app.getPath('userData'),
      onStep: (text) => setSplashStatus(text),
      onLog: (line) => log('node:', line),
    });
    if (quitting || !win) return;

    const nodeBin = nodeInfo.nodeBin;
    if (!nodeBin) {
      throw new Error(
        'Life OS needs Node.js 22.13 or newer. Life OS tried to get the newest LTS version from nodejs.org for you, but could not. Check your internet connection, then open Life OS again.' +
          (nodeInfo.error ? `\n\n${nodeInfo.error}` : '')
      );
    }

    context = { repoRoot, nodeBin };
    log(
      'Repo:',
      repoRoot || 'not found',
      '| Node:',
      nodeBin,
      `(${nodeInfo.version || 'unknown version'}, time zone data ${nodeInfo.tz || 'unknown'})`,
      nodeInfo.error ? `| Node.js update failed: ${nodeInfo.error}` : ''
    );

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
    showMainWindow();
  });

  app
    .whenReady()
    .then(() => {
      setupMenu();
      setupIpc();
      setupTray();
      return openApp();
    })
    .catch(fail);

  app.on('activate', () => {
    showMainWindow();
  });
}

app.on('window-all-closed', () => {
  if (quitting) app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  clearTimeout(quickBlurTimer);
  log('Quitting.');
  stopServer();
});
