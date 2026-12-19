import React, { useEffect, useId, useRef, useState } from 'react';

// Searchable exercise picker: type to filter, click or use the arrow keys and Enter.
export default function ExercisePicker({
  id,
  value,
  exercises,
  onChange,
  placeholder = 'Search exercises…',
  ariaLabel = 'Exercise',
  autoFocus = false,
  allowClear = true,
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(value || '');
  const [typing, setTyping] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  const selectOnUp = useRef(false);
  const listId = useId();

  // Follow outside changes (Edit, a new day, the progress pick), but never wipe
  // text while the user is typing a search.
  useEffect(() => {
    if (typing) return;
    setText(value || '');
  }, [value, typing]);

  const trimmed = text.trim().toLowerCase();
  const filtered =
    typing && trimmed ? exercises.filter((name) => name.toLowerCase().includes(trimmed)) : exercises;
  const activeIndex = filtered.length ? Math.min(active, filtered.length - 1) : -1;
  const activeName = activeIndex >= 0 ? filtered[activeIndex] : '';

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const node = document.getElementById(`${listId}-opt-${activeIndex}`);
    if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, listId]);

  function openList() {
    setOpen(true);
    setTyping(false);
    setText(value || '');
    const index = value ? exercises.indexOf(value) : -1;
    setActive(index >= 0 ? index : 0);
  }

  function handleFocus() {
    selectOnUp.current = Boolean(value);
    openList();
  }

  function handleMouseDown() {
    selectOnUp.current = !open && Boolean(value);
  }

  function handleMouseUp(e) {
    // Clicking a chosen name selects it, so the next key typed starts a new search.
    if (selectOnUp.current) {
      e.preventDefault();
      selectOnUp.current = false;
      if (inputRef.current) inputRef.current.select();
    }
  }

  function handleClick() {
    if (open) return;
    openList();
  }

  function choose(name) {
    onChange(name);
    setText(name);
    setTyping(false);
    setOpen(false);
    selectOnUp.current = false;
    const index = exercises.indexOf(name);
    setActive(index >= 0 ? index : 0);
    if (inputRef.current) inputRef.current.focus();
  }

  function closeAndCommit() {
    setOpen(false);
    setTyping(false);
    const wanted = text.trim();
    const exact = wanted
      ? exercises.find((name) => name.toLowerCase() === wanted.toLowerCase())
      : null;
    if (exact) {
      if (exact !== value) onChange(exact);
      setText(exact);
    } else {
      setText(value || '');
    }
  }

  function handleChange(e) {
    const next = e.target.value;
    setText(next);
    setTyping(true);
    setOpen(true);
    setActive(0);
    selectOnUp.current = false;
    if (value && next !== value) onChange('');
  }

  function handleKeyDown(e) {
    selectOnUp.current = false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        openList();
        return;
      }
      if (filtered.length > 0) setActive((activeIndex + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openList();
        return;
      }
      if (filtered.length > 0) setActive((activeIndex - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      if (open) {
        e.preventDefault();
        if (activeName) choose(activeName);
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        setOpen(false);
        setTyping(false);
        setText(value || '');
      }
    }
  }

  function clear(e) {
    e.preventDefault();
    onChange('');
    setText('');
    setTyping(false);
    setOpen(true);
    setActive(0);
    if (inputRef.current) inputRef.current.focus();
  }

  return (
    <div className="picker">
      <input
        ref={inputRef}
        id={id}
        className={`picker-input ${allowClear ? 'has-clear' : ''}`}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={open && activeName ? `${listId}-opt-${activeIndex}` : undefined}
        aria-label={ariaLabel}
        value={text}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck="false"
        autoFocus={autoFocus}
        onFocus={handleFocus}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onClick={handleClick}
        onBlur={closeAndCommit}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
      />
      {allowClear && text && (
        <button
          type="button"
          className="picker-clear"
          tabIndex={-1}
          aria-label="Clear exercise"
          onMouseDown={(e) => e.preventDefault()}
          onClick={clear}
        >
          ×
        </button>
      )}
      {open && (
        <ul className="picker-list" id={listId} role="listbox" aria-label={ariaLabel}>
          {filtered.length === 0 ? (
            <li className="picker-empty">
              {exercises.length === 0
                ? 'No exercises yet.'
                : `No exercise matches “${text.trim()}”.`}
            </li>
          ) : (
            filtered.map((name, index) => (
              <li
                key={name}
                id={`${listId}-opt-${index}`}
                role="option"
                aria-selected={name === value}
                className={`picker-option ${index === activeIndex ? 'active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(name)}
              >
                <span>{name}</span>
                {name === value && (
                  <span className="picker-check" aria-hidden="true">
                    ✓
                  </span>
                )}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
