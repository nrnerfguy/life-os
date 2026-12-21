// Pick the next calendar event for the Dashboard's Next up card.
// An all-day entry for today stays in the background while a timed event is
// still ongoing or coming later today. The all-day entry only wins when it
// comes on an earlier day than the next timed event.

function eventBase(event, day) {
  return {
    id: event.id,
    title: event.title,
    url: event.url || '',
    location: event.location || '',
    all_day: Boolean(event.allDay),
    date: day.date,
    start_label: event.startLabel || '',
    end_label: event.endLabel || '',
    continues_before: Boolean(event.continuesBefore),
  };
}

export function firstUpcomingEvent(preview, nowMs) {
  if (!preview || !preview.ok) return null;
  let timed = null;
  let allDay = null;
  for (const day of preview.days || []) {
    for (const event of day.events || []) {
      const base = eventBase(event, day);
      if (event.allDay) {
        if (!allDay) allDay = { ...base, ongoing: day.date === preview.today };
        continue;
      }
      if (timed) continue;
      const startMs = Date.parse(event.start);
      const endMs = Date.parse(event.end || event.start);
      if (Number.isNaN(startMs)) continue;
      if (!Number.isNaN(endMs) && endMs <= nowMs) continue;
      timed = { ...base, ongoing: startMs <= nowMs };
    }
  }
  if (timed && allDay) return allDay.date < timed.date ? allDay : timed;
  return timed || allDay;
}
