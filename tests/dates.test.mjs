import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MIN_TZ_DATA,
  msUntilNextDay,
  tzDataIsCurrent,
  validTimeZone,
  zoneDateStr,
  zoneMinutes,
} from '../server/clock.js';
import { isValidDate, shiftDate, weekStartFor } from '../server/habits.js';
import { scanPhotos } from '../server/photos.js';

const MOMENT = new Date('2026-12-20T05:30:00Z');

test('zoneDateStr and zoneMinutes use the requested time zone', () => {
  assert.equal(zoneDateStr(MOMENT, 'America/Edmonton'), '2026-12-19');
  assert.equal(zoneDateStr(MOMENT, 'Asia/Tokyo'), '2026-12-20');
  assert.equal(zoneDateStr(MOMENT, 'Pacific/Kiritimati'), '2026-12-20');
  assert.equal(zoneMinutes(MOMENT, 'America/Edmonton'), 23 * 60 + 30);
  assert.equal(zoneMinutes(MOMENT, 'Asia/Tokyo'), 14 * 60 + 30);
  assert.equal(zoneMinutes(MOMENT, 'UTC'), 5 * 60 + 30);
});

test('validTimeZone keeps real names and replaces bad names', () => {
  assert.equal(validTimeZone('America/Edmonton'), 'America/Edmonton');
  assert.equal(validTimeZone('Mars/Olympus'), validTimeZone(''));
  assert.ok(validTimeZone('').length > 0);
});

test('msUntilNextDay finds local midnight, including a near-midnight moment', () => {
  // 05:30 UTC is 23:30 in Edmonton in December, so midnight is 30 minutes away.
  assert.equal(msUntilNextDay(MOMENT, 'America/Edmonton'), 30 * 60 * 1000);
  assert.equal(msUntilNextDay(new Date('2026-12-20T23:59:30Z'), 'UTC'), 30000);
});

test('tzDataIsCurrent compares year and letter releases', () => {
  assert.equal(MIN_TZ_DATA, '2026e');
  assert.equal(tzDataIsCurrent('2026e'), true);
  assert.equal(tzDataIsCurrent('2026f'), true);
  assert.equal(tzDataIsCurrent('2027a'), true);
  assert.equal(tzDataIsCurrent('2026d'), false);
  assert.equal(tzDataIsCurrent('2025b'), false);
  assert.equal(tzDataIsCurrent(''), false);
});

test('isValidDate and shiftDate handle month and year edges', () => {
  assert.equal(isValidDate('2026-12-20'), true);
  assert.equal(isValidDate('2026-02-30'), false);
  assert.equal(isValidDate('not-a-date'), false);
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDate('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftDate('2028-03-01', -1), '2028-02-29');
});

test('weekStartFor finds the Monday of the week', () => {
  assert.equal(weekStartFor('2026-12-20'), '2026-12-14');
  assert.equal(weekStartFor('2026-12-14'), '2026-12-14');
  assert.equal(weekStartFor('2026-12-16'), '2026-12-14');
  assert.equal(weekStartFor('2027-01-01'), '2026-12-28');
});

test('scanPhotos puts a photo near midnight on the Mac day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-photo-test-'));
  try {
    const file = path.join(dir, 'photo.jpg');
    fs.writeFileSync(file, 'x');
    fs.utimesSync(file, MOMENT, MOMENT);
    assert.deepEqual(scanPhotos(dir, 'America/Edmonton').dates, { '2026-12-19': 1 });
    assert.deepEqual(scanPhotos(dir, 'Asia/Tokyo').dates, { '2026-12-20': 1 });
    assert.deepEqual(scanPhotos(path.join(dir, 'missing'), 'UTC'), {
      folder: path.join(dir, 'missing'),
      exists: false,
      dates: {},
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
