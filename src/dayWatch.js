import { api, timeZoneName } from './api.js';

// Call onChange when the server's calendar day differs from the one a page
// shows. The server gives the delay to the next midnight, so old time zone
// data in the desktop window cannot make the check run at the wrong hour.
// getToday returns the day the page currently shows.
export function watchDayChange(getToday, onChange) {
  let stopped = false;
  let timer = null;
  let checking = false;

  function schedule(delay) {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(check, delay);
  }

  async function check() {
    if (stopped || checking) return;
    checking = true;
    clearTimeout(timer);
    try {
      const res = await api.get(`/clock?tz=${encodeURIComponent(timeZoneName())}`);
      if (stopped) return;
      const known = getToday();
      const moved = Boolean(known && res.today && res.today !== known);
      const ms = Number(res.nextDayIn);
      // Check at the next midnight. Check at least once a minute too, so a
      // wake from sleep or a clock change does not leave the day stale.
      const wait = Number.isFinite(ms) && ms > 0 ? Math.min(ms, 60000) : 60000;
      schedule(wait + 1000);
      if (moved) onChange(res.today);
    } catch {
      schedule(60000);
    } finally {
      checking = false;
    }
  }

  function onWake() {
    if (document.visibilityState === 'hidden') return;
    check();
  }

  check();
  window.addEventListener('focus', onWake);
  document.addEventListener('visibilitychange', onWake);
  return () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('focus', onWake);
    document.removeEventListener('visibilitychange', onWake);
  };
}
