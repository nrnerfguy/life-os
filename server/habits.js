// The fixed daily routine, in the user's order, with morning / after school / night groups.
// The three Plan slots feed the daily to-do list and the "Complete Task #N" rows.

export const GROUPS = [
  { key: 'morning', label: 'Morning' },
  { key: 'afternoon', label: 'After school' },
  { key: 'night', label: 'Night' },
];

export const HABITS = [
  { key: 'wake_up', label: 'Wake Up', group: 'morning' },
  { key: 'make_bed', label: 'Make Bed', group: 'morning' },
  { key: 'sunlight', label: 'Sunlight/Letter Board', group: 'morning' },
  { key: 'workout', label: 'Workout', group: 'morning' },
  { key: 'brush_morning', label: 'Brush/Face', group: 'morning' },
  { key: 'breakfast', label: 'Breakfast', group: 'morning' },
  { key: 'plan', label: 'Plan', group: 'morning', special: 'plan' },

  { key: 'log_homework', label: 'Log Homework', group: 'afternoon' },
  { key: 'complete_1', label: 'Complete Task #1', group: 'afternoon', special: 'task', slot: 1 },
  { key: 'complete_2', label: 'Complete Task #2', group: 'afternoon', special: 'task', slot: 2 },
  { key: 'complete_3', label: 'Complete Task #3', group: 'afternoon', special: 'task', slot: 3 },
  { key: 'daily_photo', label: 'Daily Photo', group: 'afternoon', special: 'photo' },

  { key: 'face_night', label: 'Face/Brush', group: 'night' },
  { key: 'productive', label: 'Something Productive', group: 'night' },
  { key: 'reflection', label: 'Reflection', group: 'night' },
];

export const HABIT_MAP = Object.fromEntries(HABITS.map((h) => [h.key, h]));
export const TOTAL_HABITS = HABITS.length;

export function localDateStr(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isValidDate(text) {
  const value = String(text || '');
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [y, m, d] = match.slice(1).map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function shiftDate(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// The Monday that starts the week for a date (YYYY-MM-DD).
export function weekStartFor(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return shiftDate(dateStr, -((dow + 6) % 7));
}
