import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

function eventTime(iso, label) {
  // The server sends a ready clock time that uses current time zone rules.
  if (label) return label;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function calendarDay(dateStr, today) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return {
    label:
      dateStr === today
        ? 'Today'
        : date.toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase(),
    day: d,
    month: date.toLocaleDateString(undefined, { month: 'short' }),
  };
}

export default function CalendarCard({ goTo }) {
  const [calendar, setCalendar] = useState(null);
  const [calError, setCalError] = useState('');
  const [calChecking, setCalChecking] = useState(false);
  const loadId = useRef(0);

  const loadCalendar = useCallback(
    async (quiet = false) => {
      const id = ++loadId.current;
      if (!quiet) setCalChecking(true);
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        // The server picks today in this time zone, so it uses current rules.
        const res = await api.get(`/google/events?tz=${encodeURIComponent(tz)}`);
        if (id !== loadId.current) return;
        setCalendar(res);
        setCalError('');
      } catch (err) {
        if (id === loadId.current) setCalError(err.message);
      } finally {
        if (id === loadId.current) setCalChecking(false);
      }
    },
    []
  );

  useEffect(() => {
    loadCalendar();
  }, [loadCalendar]);

  // Read the calendar again on the minute and when the window comes back.
  useEffect(() => {
    const timer = setInterval(() => loadCalendar(true), 60000);
    const onFocus = () => loadCalendar(true);
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadCalendar]);

  return (
    <section className="card calendar-card">
      <div className="card-head">
        <h2>Google Calendar</h2>
        <div className="row tight">
          {calendar && calendar.connected ? (
            <span className="tag on-tag">Connected</span>
          ) : calendar ? (
            <span className="tag">Not connected</span>
          ) : null}
          {calendar && calendar.ok && (
            <button
              className="btn ghost small"
              onClick={() => loadCalendar()}
              disabled={calChecking}
            >
              {calChecking ? 'Refreshing…' : 'Refresh'}
            </button>
          )}
        </div>
      </div>

      {!calendar ? (
        calError ? (
          <>
            <div className="alert" role="alert">
              {calError}
            </div>
            <div>
              <button className="btn ghost small" onClick={() => loadCalendar()}>
                Try again
              </button>
            </div>
          </>
        ) : (
          <p className="hint">Loading events…</p>
        )
      ) : !calendar.connected ? (
        <>
          {(calendar.error || calError) && (
            <div className="alert" role="alert">
              {calError || calendar.error}
            </div>
          )}
          <p className="empty">
            Connect Google Calendar in Settings to see the next 7 days of events here. Life OS
            only reads your calendar. It never changes your events.
          </p>
          <div>
            <button className="btn soft" onClick={() => goTo('settings')}>
              Open Settings
            </button>
          </div>
        </>
      ) : !calendar.ok ? (
        <>
          <div className="alert" role="alert">
            {calError || calendar.error || 'Could not read Google Calendar right now.'}
          </div>
          <div>
            <button
              className="btn ghost small"
              onClick={() => loadCalendar()}
              disabled={calChecking}
            >
              {calChecking ? 'Trying again…' : 'Try again'}
            </button>
          </div>
        </>
      ) : (
        <>
          {calError && (
            <div className="alert" role="alert">
              {calError}
            </div>
          )}
          <ol className="cal-week" aria-label="Events for the next 7 days">
            {calendar.days.map((day) => {
              const info = calendarDay(day.date, calendar.today);
              return (
                <li
                  key={day.date}
                  className={`cal-day ${day.date === calendar.today ? 'is-today' : ''}`}
                >
                  <div className="cal-day-head">
                    <span className="cal-dow">{info.label}</span>
                    <span className="cal-date">
                      <b>{info.day}</b>
                      <span>{info.month}</span>
                    </span>
                  </div>
                  {day.events.length === 0 ? (
                    <p className="cal-none">No events</p>
                  ) : (
                    <ul className="cal-events">
                      {day.events.map((event, index) => (
                        <li
                          key={`${event.id}-${index}`}
                          className={`cal-event ${event.allDay ? 'is-allday' : ''}`}
                        >
                          <span className="cal-time">
                            {event.allDay
                              ? 'All day'
                              : event.continuesBefore
                                ? `Until ${eventTime(event.end, event.endLabel)}`
                                : eventTime(event.start, event.startLabel)}
                          </span>
                          {event.url ? (
                            <a
                              className="cal-event-title"
                              href={event.url}
                              target="_blank"
                              rel="noreferrer"
                              title={event.title}
                            >
                              {event.title}
                            </a>
                          ) : (
                            <span className="cal-event-title" title={event.title}>
                              {event.title}
                            </span>
                          )}
                          {event.location && (
                            <span className="cal-loc" title={event.location}>
                              {event.location}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
          <p className="hint">
            Times use your Mac&apos;s clock. Click an event to open it in Google Calendar.
          </p>
        </>
      )}
    </section>
  );
}
