import React from 'react';

export default function Loading({ hero = false }) {
  return (
    <div className="view" aria-busy="true" aria-label="Loading">
      <div className={`skeleton ${hero ? 'sk-hero' : 'sk-title'}`} />
      <div className="sk-grid">
        <div className="skeleton sk-card" />
        <div className="skeleton sk-card" />
        <div className="skeleton sk-card" />
        <div className="skeleton sk-card" />
      </div>
    </div>
  );
}
