import React, { useEffect, useState } from 'react';
import Today from './views/Today.jsx';
import Tracker from './views/Tracker.jsx';
import Workouts from './views/Workouts.jsx';
import Recipes from './views/Recipes.jsx';
import Settings from './views/Settings.jsx';
import ErrorCard from './ErrorCard.jsx';
import Login from './Login.jsx';
import BrandMark from './BrandMark.jsx';
import { api, timeZoneName } from './api.js';
import {
  IconToday,
  IconTracker,
  IconWorkout,
  IconRecipe,
  IconSettings,
} from './icons.jsx';

const TABS = [
  { id: 'dashboard', label: 'Dashboard', icon: IconToday, View: Today },
  { id: 'tracker', label: 'Tracker', icon: IconTracker, View: Tracker },
  { id: 'workouts', label: 'Workouts', icon: IconWorkout, View: Workouts },
  { id: 'recipes', label: 'Recipes', icon: IconRecipe, View: Recipes },
  { id: 'settings', label: 'Settings', icon: IconSettings, View: Settings },
];

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <ErrorCard
          title="Something went wrong"
          message="This page hit an unexpected error. Your data is safe. Reload the window to try again."
        >
          <button className="btn primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </ErrorCard>
      );
    }
    return this.props.children;
  }
}

const TAB_KEY = 'life-os-tab';

function savedTab() {
  try {
    const saved = window.localStorage.getItem(TAB_KEY);
    if (TABS.some((t) => t.id === saved)) return saved;
  } catch {}
  return 'dashboard';
}

export default function App() {
  const [tab, setTab] = useState(savedTab);
  const [auth, setAuth] = useState(null);
  // Bumped when new website data lands on this Mac, so the open view loads it again.
  const [dataVersion, setDataVersion] = useState(0);
  const active = TABS.find((t) => t.id === tab) || TABS[0];
  const Current = active.View;
  const hosted = Boolean(auth && auth.required);
  const open = Boolean(auth && (!auth.required || auth.signedIn));

  // A website copy with LIFEOS_PASSWORD asks for a password first. The Mac app
  // has no password, so this check passes and the app opens as usual.
  useEffect(() => {
    let live = true;
    api
      .get('/auth/status')
      .then((status) => {
        if (!live) return;
        setAuth({
          required: Boolean(status && status.required),
          signedIn: Boolean(status && status.signedIn),
          codeRequired: Boolean(status && status.codeRequired),
        });
      })
      .catch(() => {
        // If the server cannot answer, let the views show their own error cards.
        if (live) setAuth({ required: false, signedIn: true, codeRequired: false });
      });
    return () => {
      live = false;
    };
  }, []);

  // If a request finds an ended session, go back to the sign-in screen.
  useEffect(() => {
    const needsSignIn = () => {
      setAuth((prev) =>
        prev && prev.required
          ? { required: true, signedIn: false, codeRequired: Boolean(prev.codeRequired) }
          : prev
      );
    };
    window.addEventListener('life-os-sign-in-needed', needsSignIn);
    return () => window.removeEventListener('life-os-sign-in-needed', needsSignIn);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(TAB_KEY, tab);
    } catch {}
    window.scrollTo(0, 0);
    if (open) document.title = `${active.label} · Life OS`;
  }, [tab, open, active.label]);

  // Ask the server when the Daily Photo reminder is due, then show one Mac
  // notification for the day. The server tracks the day in the Mac's time zone.
  useEffect(() => {
    if (!open) return undefined;
    if (!window.lifeOS || typeof window.lifeOS.showNotification !== 'function') {
      return undefined;
    }
    let live = true;
    let busy = false;
    const checkReminder = async () => {
      if (busy) return;
      busy = true;
      try {
        const tz = timeZoneName();
        const state = await api.get(`/photo-reminder?tz=${encodeURIComponent(tz)}`);
        if (!live || !state?.shouldNotify) return;
        const claim = await api.post('/photo-reminder/claim', { tz });
        if (live && claim?.notify) {
          await window.lifeOS.showNotification('Life OS', "Take today's photo.");
        }
      } catch {
        // Try again on the next check. A reminder must never break the app.
      } finally {
        busy = false;
      }
    };
    checkReminder();
    const timer = setInterval(checkReminder, 30000);
    window.addEventListener('focus', checkReminder);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('focus', checkReminder);
    };
  }, [open]);

  // On the Mac app, sync with the website when the window opens and when it comes
  // back to the front. New data from each side is added to the other side. The
  // server skips this when sync is off.
  useEffect(() => {
    if (!open || hosted) return undefined;
    let live = true;
    let lastTry = 0;
    const pull = async () => {
      if (Date.now() - lastTry < 60000) return;
      lastTry = Date.now();
      try {
        const result = await api.post('/sync/website/auto', {});
        if (live && result && result.applied) setDataVersion((v) => v + 1);
      } catch {
        // Website sync must never break the app.
      }
    };
    pull();
    const wake = () => {
      if (document.visibilityState === 'visible') pull();
    };
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      live = false;
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [open, hosted]);

  async function signOut() {
    try {
      await api.post('/auth/logout', {});
    } catch {}
    setAuth((prev) => ({
      required: true,
      signedIn: false,
      codeRequired: Boolean(prev && prev.codeRequired),
    }));
  }

  if (!auth) {
    return <div className="auth-boot" aria-busy="true" aria-label="Loading" />;
  }
  if (!open) {
    return (
      <Login
        codeRequired={Boolean(auth.codeRequired)}
        onSignedIn={() =>
          setAuth({
            required: true,
            signedIn: true,
            codeRequired: Boolean(auth.codeRequired),
          })
        }
      />
    );
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <BrandMark />
          Life OS
        </div>
        <nav className="nav" aria-label="Sections">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                className={`nav-btn ${tab === t.id ? 'active' : ''}`}
                onClick={() => setTab(t.id)}
                aria-current={tab === t.id ? 'page' : undefined}
              >
                <Icon />
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <p>
            {hosted
              ? 'Your tracker stays on your private server. Workout weights also sync with your Notion page.'
              : 'Your tracker stays on this Mac. Workout weights also sync with your Notion page.'}
          </p>
        </div>
      </aside>

      <main className="main">
        {/* A new website copy remounts the open view so it loads the new data.
            Settings stays mounted so its sync message stays on screen. */}
        <ErrorBoundary key={tab === 'settings' ? 'settings' : `${tab}:${dataVersion}`}>
          <Current
            goTo={setTab}
            hosted={hosted}
            codeRequired={Boolean(auth.codeRequired)}
            onSignOut={signOut}
            onSynced={() => setDataVersion((v) => v + 1)}
          />
        </ErrorBoundary>
      </main>

      <nav className="tabbar" aria-label="Sections">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              className={`tab-btn ${tab === t.id ? 'active' : ''}`}
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? 'page' : undefined}
            >
              <Icon />
              <span>{t.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
