import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

// Mac-only card: shows the 6-digit code that the website asks for at sign-in.
// The server serves this code only on the local app, never on the website.
export default function PhoneCodeCard() {
  const [state, setState] = useState(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const secretRef = useRef(null);
  const copiedTimer = useRef(null);

  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        const result = await api.get('/device-code');
        if (!live) return;
        setState(result);
        setFailed(false);
      } catch {
        if (!live) return;
        // Do not leave an old code on screen: it would no longer work.
        setState(null);
        setFailed(true);
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      live = false;
      clearInterval(timer);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    };
  }, []);

  async function copySecret() {
    if (!state || !state.secret) return;
    try {
      await navigator.clipboard.writeText(state.secret);
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      if (secretRef.current) {
        secretRef.current.focus();
        secretRef.current.select();
      }
    }
  }

  return (
    <section className="card">
      <h2>Phone sign-in code</h2>
      <p className="muted">
        Your website asks for this 6-digit code together with your password. The code shows only
        here on your Mac. After you sign in on your phone, the phone stays signed in for 1 year.
      </p>
      {failed && (
        <div className="alert" role="alert">
          Could not load the code. Reload the window and try again.
        </div>
      )}
      {!state && !failed && <p className="hint">Loading the code…</p>}
      {state && (
        <>
          <div className="device-code">
            <span className="device-code-digits" aria-label="Current sign-in code">
              {state.code.slice(0, 3)} {state.code.slice(3)}
            </span>
            <span className="device-code-timer">New code in {state.secondsLeft} s</span>
          </div>
          <p className="hint">
            Type this code with your password when you sign in on your phone. It changes every
            30 seconds. The last code also works for up to 30 seconds after it changes.
          </p>
          <details className="device-code-setup">
            <summary>Set up in Railway</summary>
            <p className="hint">
              Copy this secret. In Railway, open the life-os service, click Variables, add{' '}
              <code>LIFEOS_CODE_SECRET</code>, and paste this secret as its value. Then click
              Deploy.
            </p>
            <div className="row wrap device-code-secret-row">
              <input
                ref={secretRef}
                className="device-code-secret"
                readOnly
                value={state.secret}
                aria-label="Railway secret"
                onFocus={(e) => e.target.select()}
              />
              <button type="button" className="btn ghost" onClick={copySecret}>
                {copied ? 'Copied' : 'Copy secret'}
              </button>
            </div>
            {copied && (
              <p className="ok" role="status">
                Secret copied. Paste it into Railway as LIFEOS_CODE_SECRET.
              </p>
            )}
          </details>
        </>
      )}
    </section>
  );
}
