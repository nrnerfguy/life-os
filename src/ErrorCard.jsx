import React from 'react';

// A clear message when a page or a day cannot load, with one or two actions.
export default function ErrorCard({ title, message, children }) {
  return (
    <div className="view">
      <div className="card crash-card error-card" role="alert">
        <h1 className="view-title">{title}</h1>
        {message && <p className="muted">{message}</p>}
        {children && <div className="row wrap">{children}</div>}
      </div>
    </div>
  );
}
