// Clock and calendar helpers that use the server's time zone data.
// The desktop window can carry old time zone data, so the server prepares
// clock labels and calendar days for the window.

export function validTimeZone(name) {
  const value = String(name || '').trim();
  const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  if (!value) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    return value;
  } catch {
    return fallback;
  }
}

// Calendar day (YYYY-MM-DD) for a moment, seen from the user's time zone.
export function zoneDateStr(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

// Hour of the day (0 to 23) for a moment, seen from the user's time zone.
export function zoneHour(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  return Number.isFinite(hour) ? hour % 24 : 0;
}

// Milliseconds from a moment until the next calendar day starts in the user's
// time zone. Days can be 23 or 25 hours long when clocks change.
export function msUntilNextDay(date, timeZone) {
  const now = date.getTime();
  const today = zoneDateStr(date, timeZone);
  let lo = now + 1;
  let hi = now + 27 * 60 * 60 * 1000;
  while (zoneDateStr(new Date(hi), timeZone) === today && hi - now < 72 * 60 * 60 * 1000) {
    hi += 24 * 60 * 60 * 1000;
  }
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (zoneDateStr(new Date(mid), timeZone) === today) lo = mid + 1;
    else hi = mid;
  }
  return lo - now;
}

// Clock time for a moment in the user's time zone, such as "9:30 AM".
// When the source text names the user's own time zone, use its wall time as
// is. That source (such as Google Calendar) uses current time zone rules,
// while this Mac's desktop window or Node can have old time zone data.
export function timeLabel(value, timeZone, zoneName = '') {
  const raw = String(value || '');
  if (zoneName && zoneName.toLowerCase() === timeZone.toLowerCase()) {
    const match = /T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(raw);
    if (match && !(match[3] === 'Z' && timeZone !== 'UTC' && timeZone !== 'Etc/UTC')) {
      const hour = Number(match[1]);
      if (hour <= 23) {
        const hour12 = hour % 12 === 0 ? 12 : hour % 12;
        return `${hour12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
      }
    }
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}
