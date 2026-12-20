// Google Calendar connection for the Dashboard's 7-day preview.
// Life OS uses OAuth with a local loopback address and read-only access to
// the primary calendar. The client secret and tokens stay in the local data
// folder and never go into a backup file.

import crypto from 'node:crypto';
import { getSetting, setSetting, deleteSetting } from './db.js';
import { isValidDate, shiftDate } from './habits.js';
import { timeLabel, validTimeZone, zoneDateStr } from './clock.js';

export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';

export class GoogleError extends Error {
  constructor(message, { status = 0, code = '', needsReconnect = false } = {}) {
    super(message);
    this.name = 'GoogleError';
    this.status = status;
    this.code = code;
    this.needsReconnect = needsReconnect;
  }
}

const strip = (value) => String(value || '').replace(/\/+$/, '');
const authUrl = () => process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenUrl = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const calendarBase = () =>
  strip(process.env.GOOGLE_CALENDAR_BASE || 'https://www.googleapis.com/calendar/v3');

const base64url = (buffer) =>
  buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Sign-in requests wait here for Google to send the browser back. Each state
// works once and expires after 15 minutes.
const pending = new Map();
const PENDING_TTL = 15 * 60 * 1000;

function cleanupPending() {
  const now = Date.now();
  for (const [key, item] of pending) {
    if (now - item.createdAt > PENDING_TTL) pending.delete(key);
  }
}

export function googleCredentials() {
  return {
    clientId: (getSetting('google_client_id') || '').trim(),
    clientSecret: (getSetting('google_client_secret') || '').trim(),
  };
}

export function loadTokens() {
  const raw = getSetting('google_tokens');
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function saveTokens(tokens) {
  setSetting('google_tokens', JSON.stringify(tokens));
}

export function clearTokens({ reconnect = false } = {}) {
  deleteSetting('google_tokens');
  if (reconnect) setSetting('google_needs_reconnect', '1');
  else deleteSetting('google_needs_reconnect');
}

export function googleSelectedDays() {
  return Number(getSetting('google_days')) === 14 ? 14 : 7;
}

export function selectedCalendarIds() {
  try {
    const raw = JSON.parse(getSetting('google_calendar_ids') || '[]');
    if (Array.isArray(raw)) {
      const ids = [...new Set(raw.map((id) => String(id || '').trim()).filter(Boolean))];
      if (ids.length > 0) return ids.slice(0, 50);
    }
  } catch {}
  return ['primary'];
}

export function googleStatus() {
  const { clientId, clientSecret } = googleCredentials();
  const tokens = loadTokens();
  return {
    configured: Boolean(clientId && clientSecret),
    connected: Boolean(tokens && tokens.refresh_token),
    needs_reconnect: getSetting('google_needs_reconnect') === '1',
    client_id: clientId,
    client_secret_saved: Boolean(clientSecret),
    days: googleSelectedDays(),
    calendar_ids: selectedCalendarIds(),
  };
}

export function saveCredentials({ clientId, clientSecret } = {}) {
  const current = googleCredentials();
  const nextId = clientId !== undefined ? String(clientId || '').trim() : current.clientId;
  const secretInput = clientSecret !== undefined ? String(clientSecret || '').trim() : '';
  const nextSecret = secretInput || current.clientSecret;
  if (!nextId) throw new GoogleError('Paste your Google Client ID first.');
  if (!nextSecret) throw new GoogleError('Paste your Google Client secret first.');
  if (nextId !== current.clientId || nextSecret !== current.clientSecret) {
    setSetting('google_client_id', nextId);
    setSetting('google_client_secret', nextSecret);
    // A new app uses a new connection. Drop the old tokens and sign-in links.
    pending.clear();
    clearTokens();
    deleteSetting('google_calendar_ids');
  }
  return googleStatus();
}

export function startAuth(redirectUri) {
  const { clientId, clientSecret } = googleCredentials();
  if (!clientId || !clientSecret) {
    throw new GoogleError('Add your Google Client ID and Client secret in Settings first.');
  }
  cleanupPending();
  const state = base64url(crypto.randomBytes(16));
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  pending.set(state, { verifier, redirectUri, createdAt: Date.now() });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${authUrl()}?${params.toString()}`;
}

export function takePending(state) {
  cleanupPending();
  const key = String(state || '');
  const item = pending.get(key);
  if (!item) return null;
  pending.delete(key);
  return item;
}

function tokenMessage(code) {
  if (code === 'invalid_grant') {
    return 'Google did not accept this sign-in. It may have expired or was already used. Go back to Life OS and click Connect Google Calendar again.';
  }
  if (code === 'redirect_uri_mismatch') {
    return 'Google refused the return address. Make the OAuth client type Desktop app, then try again.';
  }
  if (code === 'invalid_client' || code === 'unauthorized_client') {
    return 'Google did not accept the Client ID or Client secret. Check both in Settings, save them again, and retry.';
  }
  return 'Google refused the request. Check your setup in Settings and try again.';
}

async function postForm(url, fields) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new GoogleError('Could not reach Google. Check your internet connection and try again.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    const code = String(data?.error || '');
    throw new GoogleError(tokenMessage(code), { status: res.status, code });
  }
  return data || {};
}

export async function exchangeCode(code, state) {
  const item = takePending(state);
  if (!item) {
    throw new GoogleError(
      'This sign-in link expired. Go back to Life OS and click Connect Google Calendar again.',
      { code: 'state' }
    );
  }
  const { clientId, clientSecret } = googleCredentials();
  if (!clientId || !clientSecret) {
    throw new GoogleError('Google app credentials are missing. Save them in Settings and try again.');
  }
  const data = await postForm(tokenUrl(), {
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: item.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: item.verifier,
  });
  if (!data.access_token) throw new GoogleError('Google did not return a sign-in token. Try again.');
  const previous = loadTokens() || {};
  const refreshToken = data.refresh_token || previous.refresh_token || '';
  if (!refreshToken) {
    throw new GoogleError(
      'Google did not return a long-lived connection. Remove Life OS from myaccount.google.com/permissions, then click Connect Google Calendar again.'
    );
  }
  saveTokens({
    refresh_token: refreshToken,
    access_token: data.access_token,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000 - 60000,
    token_type: data.token_type || 'Bearer',
    scope: data.scope || GOOGLE_SCOPE,
  });
  deleteSetting('google_needs_reconnect');
}

async function freshAccessToken(force = false) {
  const tokens = loadTokens();
  if (!tokens || !tokens.refresh_token) {
    throw new GoogleError('Google Calendar is not connected.', { needsReconnect: true });
  }
  if (!force && tokens.access_token && Number(tokens.expires_at || 0) > Date.now() + 30000) {
    return tokens.access_token;
  }
  const { clientId, clientSecret } = googleCredentials();
  if (!clientId || !clientSecret) {
    clearTokens({ reconnect: true });
    throw new GoogleError('Google app credentials are missing. Add them in Settings and connect again.', {
      needsReconnect: true,
    });
  }
  let data;
  try {
    data = await postForm(tokenUrl(), {
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: tokens.refresh_token,
      grant_type: 'refresh_token',
    });
  } catch (err) {
    if (
      err instanceof GoogleError &&
      (err.code === 'invalid_grant' || err.code === 'invalid_client' || err.code === 'unauthorized_client')
    ) {
      clearTokens({ reconnect: true });
      throw new GoogleError(
        err.code === 'invalid_grant'
          ? 'Google Calendar needs you to connect again. Open Settings and click Connect Google Calendar.'
          : err.message,
        { needsReconnect: true, code: err.code, status: err.status }
      );
    }
    throw err;
  }
  if (!data.access_token) throw new GoogleError('Google did not return a new access token. Try again.');
  saveTokens({
    ...tokens,
    access_token: data.access_token,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000 - 60000,
    token_type: data.token_type || tokens.token_type || 'Bearer',
    scope: data.scope || tokens.scope || GOOGLE_SCOPE,
  });
  return data.access_token;
}

function calendarErrorMessage(status, data) {
  const detail = data?.error?.message ? String(data.error.message).toLowerCase() : '';
  if (status === 401) {
    return 'Google did not accept the saved connection. Open Settings and connect Google Calendar again.';
  }
  if (status === 403) {
    if (
      detail.includes('disabled') ||
      detail.includes('has not been used') ||
      detail.includes('accessnotconfigured')
    ) {
      return 'Google Calendar API is turned off in your Google Cloud project. Turn it on, then try again.';
    }
    if (detail.includes('rate limit') || detail.includes('quota')) {
      return 'Google Calendar is busy right now. Wait a minute and try again.';
    }
    return 'Google refused the calendar request. Open Settings, check the Google connection, and try again.';
  }
  if (status === 404) return 'Google could not find your main calendar. Check Google Calendar and try again.';
  if (status === 429) return 'Google Calendar is busy right now. Wait a minute and try again.';
  if (status >= 500) return 'Google Calendar had a problem. Try again in a moment.';
  return 'Google Calendar refused the request. Try again.';
}

async function googleGetJson(token, url) {
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new GoogleError('Could not reach Google Calendar. Check your internet connection and try again.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    throw new GoogleError(calendarErrorMessage(res.status, data), { status: res.status });
  }
  return data || {};
}

function calendarEventsRequest(token, calendarId, params) {
  const id = encodeURIComponent(calendarId || 'primary');
  return googleGetJson(token, `${calendarBase()}/calendars/${id}/events?${params.toString()}`);
}

// List the calendars the connected Google account can show, and the saved choices.
export async function listCalendars() {
  const status = googleStatus();
  if (!status.configured || !status.connected) {
    throw new GoogleError('Connect Google Calendar in Settings first.');
  }
  let token = await freshAccessToken(false);
  const pageUrl = (pageToken) => {
    const params = new URLSearchParams({ maxResults: '250' });
    if (pageToken) params.set('pageToken', pageToken);
    return `${calendarBase()}/users/me/calendarList?${params.toString()}`;
  };
  const items = [];
  let pageToken = '';
  try {
    for (let round = 0; round < 5; round++) {
      let data;
      try {
        data = await googleGetJson(token, pageUrl(pageToken));
      } catch (err) {
        if (err instanceof GoogleError && err.status === 401) {
          token = await freshAccessToken(true);
          data = await googleGetJson(token, pageUrl(pageToken));
        } else {
          throw err;
        }
      }
      if (Array.isArray(data.items)) items.push(...data.items);
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
  } catch (err) {
    if (err instanceof GoogleError) throw err;
    throw new GoogleError(
      'Could not read your Google calendars right now. Try again in a moment.'
    );
  }
  const calendars = items
    .filter((item) => item && !item.deleted && item.id)
    .map((item) => ({
      id: String(item.id),
      name: String(item.summaryOverride || item.summary || item.id).trim() || String(item.id),
      primary: Boolean(item.primary),
    }))
    .sort((a, b) => {
      if (a.primary !== b.primary) return a.primary ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  const stored = selectedCalendarIds();
  const valid = stored.filter((id) => calendars.some((calendar) => calendar.id === id));
  const primary = calendars.find((calendar) => calendar.primary)?.id;
  const selected = valid.length > 0 ? valid : [primary || calendars[0]?.id].filter(Boolean);
  return { calendars, selected, days: googleSelectedDays() };
}

function safeLink(value) {
  const link = String(value || '');
  return /^https:\/\//i.test(link) ? link : '';
}

function zoneOffsetMs(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second')
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// The moment local midnight starts on a date in the user's time zone.
function zonedMidnight(dateStr, timeZone) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  let ms = guess - zoneOffsetMs(new Date(guess), timeZone);
  // A second pass keeps the right hour when the clocks change near midnight.
  ms = guess - zoneOffsetMs(new Date(ms), timeZone);
  return new Date(ms);
}

export async function eventsPreview({ days = 7, today: todayParam = '', timeZone: tzParam = '' } = {}) {
  const span = Number(days) === 14 ? 14 : 7;
  const status = googleStatus();
  const state = { configured: status.configured, connected: status.connected };
  if (!status.configured || !status.connected) {
    return {
      ...state,
      ok: false,
      days: [],
      error: status.needs_reconnect
        ? 'Google Calendar needs you to connect again. Open Settings and click Connect Google Calendar.'
        : '',
    };
  }

  const timeZone = validTimeZone(tzParam);
  const requested = String(todayParam || '');
  const todayStr = isValidDate(requested) ? requested : zoneDateStr(new Date(), timeZone);
  const dayList = [];
  for (let i = 0; i < span; i++) dayList.push(shiftDate(todayStr, i));
  const start = zonedMidnight(todayStr, timeZone);
  const end = zonedMidnight(shiftDate(todayStr, span), timeZone);
  const params = new URLSearchParams({
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
    timeZone,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '250',
  });

  const failure = (err) => {
    if (err instanceof GoogleError) {
      if (err.needsReconnect) {
        const latest = googleStatus();
        return {
          configured: latest.configured,
          connected: latest.connected,
          ok: false,
          days: [],
          error: err.message,
        };
      }
      return { ...state, ok: false, days: [], error: err.message };
    }
    return {
      ...state,
      ok: false,
      days: [],
      error: 'Could not read Google Calendar right now. Try again in a moment.',
    };
  };

  let batches;
  try {
    const ids = selectedCalendarIds();
    let token = await freshAccessToken(false);
    const fetchAll = async (accessToken) =>
      Promise.allSettled(ids.map((id) => calendarEventsRequest(accessToken, id, params)));
    let outcomes = await fetchAll(token);
    if (
      outcomes.some(
        (outcome) =>
          outcome.status === 'rejected' &&
          outcome.reason instanceof GoogleError &&
          outcome.reason.status === 401
      )
    ) {
      // An access token can end early. Get a new one once, then retry.
      token = await freshAccessToken(true);
      outcomes = await fetchAll(token);
    }
    const done = outcomes
      .filter((outcome) => outcome.status === 'fulfilled')
      .map((outcome) => outcome.value);
    const failed = outcomes
      .filter((outcome) => outcome.status === 'rejected')
      .map((outcome) => outcome.reason);
    // A calendar removed from Google should not hide the other chosen calendars.
    if (done.length === 0 && failed.length > 0) {
      const allMissing = outcomes.every(
        (outcome) =>
          outcome.status === 'rejected' &&
          outcome.reason instanceof GoogleError &&
          [404, 410].includes(outcome.reason.status)
      );
      if (allMissing && !ids.includes('primary')) {
        // All chosen calendars are gone. Use the main calendar, as Settings does.
        batches = [await calendarEventsRequest(token, 'primary', params)];
        setSetting('google_calendar_ids', JSON.stringify(['primary']));
      } else {
        throw failed[0];
      }
    } else {
      batches = done;
    }
  } catch (err) {
    return failure(err);
  }

  const dayMap = new Map(dayList.map((date) => [date, []]));
  const items = [];
  const seenEvents = new Set();
  for (const data of batches) {
    for (const item of Array.isArray(data.items) ? data.items : []) {
      if (!item || item.status === 'cancelled') continue;
      const key = `${item.id || ''}|${item.start?.date || item.start?.dateTime || ''}`;
      if (seenEvents.has(key)) continue;
      seenEvents.add(key);
      items.push(item);
    }
  }
  for (const item of items) {
    if (!item || item.status === 'cancelled') continue;
    const base = {
      id: String(item.id || ''),
      title: String(item.summary || '').trim() || 'Untitled event',
      location: String(item.location || '').trim().slice(0, 200),
      url: safeLink(item.htmlLink),
    };
    if (item.start?.date) {
      // All-day events use calendar dates. The end date is the day after the last day.
      const startDay = String(item.start.date);
      const endDay = item.end?.date ? String(item.end.date) : shiftDate(startDay, 1);
      const firstDay = dayList[0];
      const afterLast = shiftDate(dayList[dayList.length - 1], 1);
      let cursor = startDay > firstDay ? startDay : firstDay;
      const stop = endDay < afterLast ? endDay : afterLast;
      for (let guard = 0; cursor < stop && guard < span; guard++) {
        if (dayMap.has(cursor)) {
          dayMap.get(cursor).push({
            ...base,
            allDay: true,
            start: startDay,
            end: endDay,
          });
        }
        cursor = shiftDate(cursor, 1);
      }
    } else if (item.start?.dateTime) {
      const startDate = new Date(item.start.dateTime);
      if (Number.isNaN(startDate.getTime())) continue;
      const endRaw = item.end?.dateTime || item.start.dateTime;
      const endDate = new Date(endRaw);
      const day = zoneDateStr(startDate, timeZone);
      const timed = {
        ...base,
        allDay: false,
        start: item.start.dateTime,
        end: endRaw,
        startLabel: timeLabel(item.start.dateTime, timeZone, item.start.timeZone),
        endLabel: timeLabel(endRaw, timeZone, item.end?.timeZone || item.start.timeZone),
      };
      if (dayMap.has(day)) {
        dayMap.get(day).push({ ...timed, continuesBefore: false });
      } else if (endDate > start && startDate < end) {
        // An event that began before today and runs into today still shows on today.
        dayMap.get(dayList[0]).push({ ...timed, continuesBefore: true });
      }
    }
  }

  const list = dayList.map((date) => {
    const events = dayMap.get(date);
    events.sort((a, b) => {
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      const diff = Date.parse(a.start) - Date.parse(b.start);
      return Number.isNaN(diff) ? 0 : diff;
    });
    return { date, events };
  });

  return {
    ...state,
    ok: true,
    today: todayStr,
    time_zone: timeZone,
    days: list,
    fetched_at: new Date().toISOString(),
  };
}
