import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import BrandMark from './BrandMark.jsx';

// Shown when the website copy of Life OS has a password (LIFEOS_PASSWORD).
export default function Login({ onSignedIn }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    document.title = 'Sign in · Life OS';
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError('');
    try {
      await api.post('/auth/login', { password });
      setPassword('');
      onSignedIn();
    } catch (err) {
      setBusy(false);
      setError(err.message || 'Could not sign in. Try again.');
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      }
    }
  }

  return (
    <div className="login-page">
      <main className="login-card">
        <div className="brand login-brand">
          <BrandMark />
          Life OS
        </div>
        <div className="login-copy">
          <h1 className="login-title">Welcome back</h1>
          <p className="login-sub">Enter your password to open your tracker.</p>
        </div>
        <form className="stack-form" onSubmit={submit}>
          <label className="field">
            <span>Password</span>
            <input
              ref={inputRef}
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError('');
              }}
              autoFocus
              autoComplete="current-password"
              autoCapitalize="none"
              spellCheck="false"
              disabled={busy}
            />
          </label>
          {error && (
            <div className="alert" role="alert">
              {error}
            </div>
          )}
          <button className="btn primary login-submit" type="submit" disabled={busy || !password}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </main>
    </div>
  );
}
