import React, { useEffect, useState } from 'react';
import { localDate } from './api.js';
import Today from './views/Today.jsx';
import Week from './views/Week.jsx';
import Goals from './views/Goals.jsx';
import Workouts from './views/Workouts.jsx';
import Recipes from './views/Recipes.jsx';
import Progress from './views/Progress.jsx';
import Settings from './views/Settings.jsx';
import ErrorCard from './ErrorCard.jsx';
import {
  IconToday,
  IconWeek,
  IconGoals,
  IconWorkout,
  IconRecipe,
  IconProgress,
  IconSettings,
} from './icons.jsx';

const TABS = [
  { id: 'today', label: 'Today', icon: IconToday, View: Today },
  { id: 'week', label: 'Week', icon: IconWeek, View: Week },
  { id: 'goals', label: 'Goals', icon: IconGoals, View: Goals },
  { id: 'workouts', label: 'Workouts', icon: IconWorkout, View: Workouts },
  { id: 'recipes', label: 'Recipes', icon: IconRecipe, View: Recipes },
  { id: 'progress', label: 'Progress', icon: IconProgress, View: Progress },
  { id: 'settings', label: 'Settings', icon: IconSettings, View: Settings },
];

// The Life OS app icon as a small tile: day ring with a check mark.
function BrandMark() {
  return (
    <svg className="brand-mark" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
      <rect className="brand-tile" x="0.5" y="0.5" width="27" height="27" rx="6.5" />
      <circle className="brand-track" cx="14" cy="14" r="8" />
      <path className="brand-arc" d="M14 6A8 8 0 1 1 6 14" />
      <path className="brand-check" d="M10.3 14.2l2.6 2.6 4.8-5.2" />
    </svg>
  );
}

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
  return 'today';
}

export default function App() {
  const [tab, setTab] = useState(savedTab);
  const [focusDate, setFocusDate] = useState(localDate());
  const active = TABS.find((t) => t.id === tab) || TABS[0];
  const Current = active.View;

  useEffect(() => {
    try {
      window.localStorage.setItem(TAB_KEY, tab);
    } catch {}
    window.scrollTo(0, 0);
    document.title = `${active.label} · Life OS`;
  }, [tab]);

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
          <p>Everything is saved on this Mac. No account, no cloud.</p>
        </div>
      </aside>

      <main className="main">
        <ErrorBoundary key={tab}>
          <Current
            goTo={setTab}
            initialDate={focusDate}
            onDateChange={setFocusDate}
            onOpenDay={(d) => {
              setFocusDate(d);
              setTab('today');
            }}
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
