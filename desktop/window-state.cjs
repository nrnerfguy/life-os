// Saves and restores the window size and position. Pure Node, so it can be tested on its own.

const fs = require('node:fs');
const path = require('node:path');

const MIN_WIDTH = 760;
const MIN_HEIGHT = 600;

// workAreaFor(bounds) returns the usable screen area for those bounds, or null.
function loadWindowState(file, workAreaFor) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!saved || typeof saved !== 'object') return null;
    const { width, height, x, y } = saved;
    if (![width, height, x, y].every(Number.isFinite)) return null;
    const bounds = {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.max(MIN_WIDTH, Math.round(width)),
      height: Math.max(MIN_HEIGHT, Math.round(height)),
    };
    // Ignore a saved spot that is no longer on any screen (for example, a removed display).
    const area = workAreaFor ? workAreaFor(bounds) : null;
    if (!area) return bounds;
    const overlapW = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
    const overlapH = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
    if (overlapW < 240 || overlapH < 120) return null;
    // Keep the window inside the screen.
    bounds.width = Math.min(bounds.width, area.width);
    bounds.height = Math.min(bounds.height, area.height);
    bounds.x = Math.min(Math.max(bounds.x, area.x), area.x + area.width - bounds.width);
    bounds.y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - bounds.height);
    return bounds;
  } catch {
    return null;
  }
}

function saveWindowState(file, bounds) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(bounds));
  } catch {}
}

module.exports = { MIN_WIDTH, MIN_HEIGHT, loadWindowState, saveWindowState };
