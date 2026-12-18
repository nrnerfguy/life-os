// Minimal iCalendar reader for Google Calendar secret .ics links.

function unescapeText(s) {
  return s
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function parseDate(value, dateOnly) {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, z] = m;
  if (dateOnly || hh === undefined) {
    return { start: `${y}-${mo}-${d}`, allDay: true };
  }
  if (z) {
    const dt = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mm, +(ss || 0)));
    return { start: dt.toISOString(), allDay: false };
  }
  // Floating local time: keep wall clock, no zone.
  return { start: `${y}-${mo}-${d}T${hh}:${mm}:${ss || '00'}`, allDay: false };
}

export function parseIcal(text) {
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const events = [];
  let cur = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      cur = { summary: '', location: '', allDay: false, start: null, end: null };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (cur && cur.start && cur.summary) events.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i);
    const val = line.slice(i + 1);

    if (key.startsWith('DTSTART')) {
      const p = parseDate(val, key.includes('VALUE=DATE'));
      if (p) {
        cur.start = p.start;
        cur.allDay = p.allDay;
      }
    } else if (key.startsWith('DTEND')) {
      const p = parseDate(val, key.includes('VALUE=DATE'));
      if (p) cur.end = p.start;
    } else if (key === 'SUMMARY') {
      cur.summary = unescapeText(val);
    } else if (key === 'LOCATION') {
      cur.location = unescapeText(val);
    }
  }
  return events;
}

export async function fetchIcalEvents(url) {
  if (!url) return { events: [], error: 'No calendar URL set.' };
  const safeUrl = url.trim().replace(/^webcal:\/\//i, 'https://');
  if (!/^https?:\/\//i.test(safeUrl)) {
    return { events: [], error: 'Calendar URL must start with https://' };
  }
  try {
    const res = await fetch(safeUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { events: [], error: `Calendar returned ${res.status}. Check the link.` };
    const text = await res.text();
    return { events: parseIcal(text), error: null };
  } catch (e) {
    return { events: [], error: 'Could not fetch calendar. Check the link or your connection.' };
  }
}
