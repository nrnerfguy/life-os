import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstUpcomingEvent } from '../server/nextUp.js';
import { summarizeWeek } from '../server/review.js';

const NOW = Date.parse('2026-12-20T15:00:00Z');

function timed(id, title, start, end) {
  return {
    id,
    title,
    allDay: false,
    start,
    end,
    startLabel: '10:00 AM',
    endLabel: '11:00 AM',
  };
}

function allDay(id, title) {
  return { id, title, allDay: true, start: '2026-12-20', end: '2026-12-21' };
}

function preview(days) {
  return { ok: true, today: '2026-12-20', days };
}

test('firstUpcomingEvent skips ended events and picks the next timed one', () => {
  const p = preview([
    {
      date: '2026-12-20',
      events: [
        timed('past', 'Past', '2026-12-20T13:00:00Z', '2026-12-20T14:00:00Z'),
        timed('next', 'Dentist', '2026-12-20T16:00:00Z', '2026-12-20T17:00:00Z'),
        timed('later', 'Later', '2026-12-20T19:00:00Z', '2026-12-20T20:00:00Z'),
      ],
    },
  ]);
  const ev = firstUpcomingEvent(p, NOW);
  assert.equal(ev.id, 'next');
  assert.equal(ev.date, '2026-12-20');
  assert.equal(ev.ongoing, false);
  assert.equal(ev.all_day, false);
});

test('firstUpcomingEvent marks an event in progress as ongoing', () => {
  const p = preview([
    {
      date: '2026-12-20',
      events: [timed('now', 'Class', '2026-12-20T14:30:00Z', '2026-12-20T15:30:00Z')],
    },
  ]);
  const ev = firstUpcomingEvent(p, NOW);
  assert.equal(ev.id, 'now');
  assert.equal(ev.ongoing, true);
});

test('a timed event later today wins over an all-day entry for today', () => {
  const p = preview([
    {
      date: '2026-12-20',
      events: [
        allDay('trip', 'Field trip'),
        timed('dentist', 'Dentist', '2026-12-20T16:00:00Z', '2026-12-20T17:00:00Z'),
      ],
    },
  ]);
  assert.equal(firstUpcomingEvent(p, NOW).id, 'dentist');
});

test('an all-day entry today shows when no timed event is left today', () => {
  const p = preview([
    {
      date: '2026-12-20',
      events: [
        allDay('trip', 'Field trip'),
        timed('past', 'Past', '2026-12-20T13:00:00Z', '2026-12-20T14:00:00Z'),
      ],
    },
    {
      date: '2026-12-21',
      events: [timed('tomorrow', 'Dentist', '2026-12-21T16:00:00Z', '2026-12-21T17:00:00Z')],
    },
  ]);
  const ev = firstUpcomingEvent(p, NOW);
  assert.equal(ev.id, 'trip');
  assert.equal(ev.all_day, true);
  assert.equal(ev.ongoing, true);
});

test('firstUpcomingEvent returns null without a usable calendar', () => {
  assert.equal(firstUpcomingEvent(null, NOW), null);
  assert.equal(firstUpcomingEvent({ ok: false, days: [] }, NOW), null);
  assert.equal(firstUpcomingEvent({ ok: true, today: '2026-12-20', days: [] }, NOW), null);
});

test('summarizeWeek averages elapsed days and counts perfect days and workouts', () => {
  // Wednesday: three elapsed days out of a Monday-to-Sunday week.
  const week = summarizeWeek({
    weekStart: '2026-12-14',
    today: '2026-12-16',
    total: 10,
    days: [
      { date: '2026-12-14', done: 10, workout: true },
      { date: '2026-12-15', done: 5, workout: false },
      { date: '2026-12-16', done: 0, workout: false },
    ],
  });
  assert.equal(week.weekEnd, '2026-12-20');
  assert.equal(week.daysElapsed, 3);
  assert.equal(week.average, 50);
  assert.equal(week.perfectDays, 1);
  assert.equal(week.workouts, 1);
});

test('summarizeWeek handles a one-day week and zero totals', () => {
  const first = summarizeWeek({
    weekStart: '2026-12-20',
    today: '2026-12-20',
    total: 15,
    days: [{ date: '2026-12-20', done: 3, workout: false }],
  });
  assert.equal(first.daysElapsed, 1);
  assert.equal(first.average, 20);
  assert.equal(first.perfectDays, 0);
  const none = summarizeWeek({
    weekStart: '2026-12-20',
    today: '2026-12-20',
    total: 0,
    days: [{ date: '2026-12-20', done: 0, workout: false }],
  });
  assert.equal(none.average, 0);
  assert.equal(none.perfectDays, 0);
});
