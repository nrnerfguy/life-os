import React from 'react';

// The Life OS app icon as a small tile: day ring with a check mark.
export default function BrandMark() {
  return (
    <svg
      className="brand-mark"
      width="28"
      height="28"
      viewBox="0 0 28 28"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="brand-tile" x="0.5" y="0.5" width="27" height="27" rx="6.5" />
      <circle className="brand-track" cx="14" cy="14" r="8" />
      <path className="brand-arc" d="M14 6A8 8 0 1 1 6 14" />
      <path className="brand-check" d="M10.3 14.2l2.6 2.6 4.8-5.2" />
    </svg>
  );
}
