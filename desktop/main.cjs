// Mac desktop wrapper. Runs the Life OS server inside Electron and opens a window.
// Data is stored in server/data/life.db in the project folder.

const { app, BrowserWindow, shell } = require('electron');
const path = require('node:path');
const http = require('node:http');
const { execSync } = require('node:child_process');

const PORT = process.env.PORT || 3145;
const root = path.join(__dirname, '..');

let win;

function run(cmd) {
  try {
    return execSync(cmd, { cwd: root, stdio: 'pipe' }).toString().trim();
  } catch {
    return null;
  }
}

// Pull the latest version from Git when a remote is set. Safe to skip.
function pullUpdates() {
  const remote = run('git remote get-url origin');
  if (!remote) return;

  const before = run('git rev-parse HEAD');
  if (!before) return;

  console.log('Checking for updates...');
  try {
    execSync('git pull --ff-only', { cwd: root, stdio: 'inherit' });
  } catch {
    console.warn('Could not update now. Starting the current version.');
    return;
  }

  const after = run('git rev-parse HEAD');
  if (!after || after === before) {
    console.log('Life OS is up to date.');
    return;
  }

  console.log('New version found. Installing and building...');
  const changed = run(`git diff --name-only ${before} ${after}`) || '';
  try {
    if (/package(-lock)?\.json|desktop\/package\.json/.test(changed)) {
      execSync('npm install --no-audit --no-fund', { cwd: root, stdio: 'inherit' });
    }
    execSync('npm run build', { cwd: root, stdio: 'inherit' });
  } catch {
    console.warn('Update install failed. Starting the current version.');
  }
  if (changed.includes('desktop/main.cjs')) {
    console.log('The app window code changed. Quit and open Life OS again to apply it.');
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
          if (n <= 0) reject(new Error('Server did not start.'));
          else setTimeout(() => attempt(n - 1), 250);
        });
    };
    attempt(tries);
  });
}

async function createWindow() {
  pullUpdates();
  process.env.PORT = String(PORT);
  await import(path.join(root, 'server', 'index.js'));
  const target = `http://localhost:${PORT}`;
  await waitForServer(target);

  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 600,
    title: 'Life OS',
    backgroundColor: '#edf0f5',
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

app.whenReady().then(createWindow);

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});
