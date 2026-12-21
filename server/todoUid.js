// Stable ids for to-dos, so the same task matches on the Mac and the website
// when the two data files are merged.
import crypto from 'node:crypto';

export const TODO_UID_RE = /^[a-z0-9-]{8,80}$/i;

// A new random id for a task the user adds.
export function newTodoUid() {
  return crypto.randomUUID();
}

// A stable id from the words, due date and creation time. Copies of the same
// task in two data files get the same id.
export function todoUidFor(row) {
  const text = String(row?.text ?? '');
  const created = String(row?.created_at ?? '');
  const due = String(row?.due_date ?? '');
  return crypto
    .createHash('sha256')
    .update(`todo|${text}|${created}|${due}`)
    .digest('hex')
    .slice(0, 24);
}

// Pick the id for a to-do row. Keep a valid given id; otherwise make a stable
// one. Add a suffix when another task already has that id.
export function pickTodoUid(row, used) {
  const given = typeof row?.uid === 'string' ? row.uid.trim() : '';
  if (TODO_UID_RE.test(given)) {
    if (used.has(given)) return given;
    used.add(given);
    return given;
  }
  const base = todoUidFor(row);
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}
