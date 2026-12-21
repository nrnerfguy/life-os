import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import BrandMark from './BrandMark.jsx';

// Shown when the website copy of Life OS has a password (LIFEOS_PASSWORD).
// With LIFEOS_CODE_SECRET it also asks for the 6-digit code from the Mac app.
export default function Login({ onSignedIn, codeRequired = false }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const codeRef = useRef(null);

  useEffect(() => {
    document.title = 'Sign in · Life OS';
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (busy || !password || (codeRequired && code.length !== 6)) return;
    setBusy(true);
    setError('');
    try {
      await api.post('/auth/login', codeRequired ? { password, code } : { password });
      setPassword('');
      setCode('');
      onSignedIn();
    } catch (err) {
      setBusy(false);
      const message = err.message || 'Could not sign in. Try again.';
      setError(message);
      if (message.startsWith('That code') && codeRef.current) {
        setCode('');
        codeRef.current.focus();
      } else if (inputRef.current) {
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
          <p className="login-sub">
            {codeRequired
              ? 'Enter your password and the 6-digit code from Life OS on your Mac.'
              : 'Enter your password to open your tracker.'}
          </p>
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
          {codeRequired && (
            <label className="field">
              <span>Code from your Mac</span>
              <input
                ref={codeRef}
                className="login-code-input"
                type="text"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (error) setError('');
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                autoCapitalize="none"
                spellCheck="false"
                disabled={busy}
              />
              <span className="field-hint">
                Life OS on your Mac → Settings → Phone sign-in code
              </span>
            </label>
          )}
          {error && (
            <div className="alert" role="alert">
              {error}
            </div>
          )}
          <button
            className="btn primary login-submit"
            type="submit"
            disabled={busy || !password || (codeRequired && code.length !== 6)}
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </main>
    </div>
  );
}
