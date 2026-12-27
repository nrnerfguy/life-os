import React, { useId } from 'react';

// A Settings card. On the phone web app it folds into one tap row; the Mac app
// and wide screens keep the plain card.
export default function SettingsSection({
  fold = false,
  open = false,
  onToggle,
  title,
  summary = '',
  summaryOn = false,
  className = '',
  children,
}) {
  const bodyId = useId();
  const cardClass = `card${className ? ` ${className}` : ''}`;
  if (!fold) return <section className={cardClass}>{children}</section>;
  return (
    <section className={`${cardClass} settings-fold${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="settings-fold-head"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={onToggle}
      >
        <span className="settings-fold-title">{title}</span>
        {summary ? (
          <span className={`settings-fold-summary${summaryOn ? ' on' : ''}`}>{summary}</span>
        ) : null}
        <span className="settings-fold-chev" aria-hidden="true" />
      </button>
      {open ? (
        <div className="settings-fold-body" id={bodyId}>
          {children}
        </div>
      ) : null}
    </section>
  );
}
