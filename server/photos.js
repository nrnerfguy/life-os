// Finds Daily Photo files. A day counts as done when an image file in the photo
// folder was created on that day (on macOS: the file creation date).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validTimeZone, zoneDateFormatter } from './clock.js';

const IMAGE_EXT = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.heic',
  '.heif',
  '.webp',
  '.gif',
  '.tif',
  '.tiff',
  '.bmp',
  '.avif',
  '.dng',
]);

const MAX_FILES = 5000;
const MAX_DEPTH = 4;

export function photoFolder() {
  return process.env.LIFE_PHOTO_DIR || path.join(os.homedir(), 'Documents', 'Life');
}

export function scanPhotos(folder = photoFolder(), timeZone = '') {
  const dates = {};
  // Use the Mac's time zone, so a photo taken near midnight lands on its own day.
  const dayFormat = zoneDateFormatter(validTimeZone(timeZone));
  let exists = false;
  try {
    exists = fs.statSync(folder).isDirectory();
  } catch {
    exists = false;
  }
  if (!exists) return { folder, exists, dates };

  let seen = 0;
  const walk = (dir, depth) => {
    if (seen >= MAX_FILES || depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= MAX_FILES) return;
      // Skip hidden files, including macOS "._" sidecar files.
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      if (!IMAGE_EXT.has(path.extname(entry.name).toLowerCase())) continue;
      seen += 1;
      // macOS keeps the creation date in birthtime. Other systems use mtime
      // (Linux test machines cannot set creation dates on files).
      let ms = stat.mtimeMs;
      if (process.platform === 'darwin' && stat.birthtimeMs > 0) ms = stat.birthtimeMs;
      const date = dayFormat.format(new Date(ms));
      dates[date] = (dates[date] || 0) + 1;
    }
  };
  walk(folder, 0);
  return { folder, exists, dates };
}
