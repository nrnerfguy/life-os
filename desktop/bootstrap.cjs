// Entry point for the Life OS window. When the life-os folder is present, the
// window code loads from that folder (desktop/main.cjs), so Git updates change
// the window too and the app does not need to be rebuilt or replaced.

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { findRepoRoot } = require('./updater.cjs');

function note(text) {
  console.log(`launcher: ${text}`);
  try {
    const dir = path.join(app.getPath('userData'), 'data');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'life-os.log'), `${new Date().toISOString()} launcher: ${text}\n`);
  } catch {}
}

// Load the window code from the repo. If the repo is missing or its window
// code throws, use the copy built into the app.
function loadShell(repoRoot, bundledDir) {
  let error = null;
  if (repoRoot) {
    const repoEntry = path.join(repoRoot, 'desktop', 'main.cjs');
    try {
      require(repoEntry);
      return { entry: repoEntry, fromRepo: true, error: null };
    } catch (err) {
      error = String((err && err.message) || err);
    }
  }
  const bundledEntry = path.join(bundledDir, 'main.cjs');
  require(bundledEntry);
  return { entry: bundledEntry, fromRepo: false, error };
}

const { repoRoot } = findRepoRoot({
  packaged: !!app.isPackaged,
  resourcesPath: process.resourcesPath,
  appDir: path.join(__dirname, '..'),
});

const shell = loadShell(repoRoot, __dirname);
if (shell.error) {
  note(`Could not load the life-os window files (${shell.error}). Using the built-in window.`);
}
note(shell.fromRepo ? `Window files: ${shell.entry}` : `Window files: built-in (${shell.entry})`);
