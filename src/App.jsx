import React, { useState } from 'react';
import { localDate } from './api.js';
import Today from './views/Today.jsx';
import Week from './views/Week.jsx';
import Goals from './views/Goals.jsx';
import Workouts from './views/Workouts.jsx';
import Recipes from './views/Recipes.jsx';
import Progress from './views/Progress.jsx';
import Settings from './views/Settings.jsx';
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

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <span />
    </span>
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
        <div className="view">
          <div className="card crash-card">
            <h1 className="view-title">Something went wrong</h1>
            <p className="muted">
              This page hit an unexpected error. Your data is safe. Reload the window to try again.
            </p>
            <div>
              <button className="btn primary" onClick={() => window.location.reload()}>
                Reload
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [tab, setTab] = useState('today');
  const [focusDate, setFocusDate] = useState(localDate());
  const Current = TABS.find((t) => t.id === tab)?.View || Today;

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
