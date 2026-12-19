// Notion sync for the "Workout Weight" page. The page holds one plain table:
// row 1 is the header (Day, Place, then one column per exercise), each later
// row is one workout day, and each cell is text such as "70 lbs" (old) or
// "45lbs - 8 reps" (new). Life OS reads that table and patches single cells.

// 2022-06-28 is the stable version that accepts the "after" field when a new
// day row is added under the last day row (before the goals row).
export const NOTION_VERSION = '2022-06-28';

export class NotionError extends Error {
  constructor(message, { status = 0, code = '' } = {}) {
    super(message);
    this.name = 'NotionError';
    this.status = status;
    this.code = code;
  }
}

function apiBase() {
  return (process.env.NOTION_API_BASE || 'https://api.notion.com').replace(/\/+$/, '');
}

function notionMessage(status, code, pageTitle) {
  const page = pageTitle || 'Workout Weight';
  if (status === 401) {
    return 'Notion did not accept the token. Open Settings, check the integration secret, and save it again.';
  }
  if (status === 403 || status === 404 || code === 'object_not_found') {
    return `Life OS cannot open the “${page}” page in Notion. In Notion, open that page, click ••• then Connections, and connect your Life OS integration.`;
  }
  if (status === 429) return 'Notion is busy right now. Wait a few seconds and try again.';
  if (status >= 500) return 'Notion had a problem. Try again in a moment.';
  return 'Notion refused the request. Check the page and the connection, then try again.';
}

async function request(token, apiPath, { method = 'GET', body, pageTitle } = {}) {
  let res;
  try {
    res = await fetch(apiBase() + apiPath, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': NOTION_VERSION,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new NotionError(
      timeout
        ? 'Notion took too long to answer. Try again in a moment.'
        : 'Could not reach Notion. Check your internet connection and try again.'
    );
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    throw new NotionError(notionMessage(res.status, data?.code, pageTitle), {
      status: res.status,
      code: data?.code || '',
    });
  }
  return data;
}

export async function checkToken(token) {
  const data = await request(token, '/v1/users/me');
  return data?.bot?.workspace_name || data?.name || '';
}

function pageTitleOf(page) {
  const props = page?.properties || {};
  for (const key of Object.keys(props)) {
    const prop = props[key];
    if (prop && prop.type === 'title' && Array.isArray(prop.title)) {
      return prop.title.map((part) => part.plain_text ?? part.text?.content ?? '').join('');
    }
  }
  return page?.title || '';
}

export async function findPage(token, title) {
  const wanted = String(title || '').trim().toLowerCase();
  let cursor;
  for (let round = 0; round < 5; round++) {
    const body = {
      query: title,
      filter: { value: 'page', property: 'object' },
      page_size: 100,
    };
    if (cursor) body.start_cursor = cursor;
    const data = await request(token, '/v1/search', { method: 'POST', body, pageTitle: title });
    const hits = (data.results || []).filter(
      (page) => page.object === 'page' && !page.in_trash && !page.archived
    );
    const exact = hits.find((page) => pageTitleOf(page).trim().toLowerCase() === wanted);
    if (exact) return { id: exact.id, title: pageTitleOf(exact) || title, url: exact.url || '' };
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  throw new NotionError(
    `Life OS could not find a Notion page named “${title}”. Check the page name in Settings. Then open the page in Notion, click ••• then Connections, and connect your Life OS integration.`,
    { status: 404, code: 'page_not_found' }
  );
}

export async function blockChildren(token, blockId, pageTitle) {
  const out = [];
  let cursor;
  for (let round = 0; round < 20; round++) {
    let apiPath = `/v1/blocks/${encodeURIComponent(blockId)}/children?page_size=100`;
    if (cursor) apiPath += `&start_cursor=${encodeURIComponent(cursor)}`;
    const data = await request(token, apiPath, { pageTitle });
    out.push(...(data.results || []));
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return out;
}

export async function findTableId(token, pageId, pageTitle) {
  const blocks = await blockChildren(token, pageId, pageTitle);
  const table = blocks.find((block) => block.type === 'table' && !block.in_trash && !block.archived);
  if (!table) {
    throw new NotionError(
      `Life OS found the “${pageTitle}” page in Notion, but it has no table on it.`,
      { status: 404, code: 'table_not_found' }
    );
  }
  return table.id;
}

// ---------- pure parsing helpers ----------

const MONTHS = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "July 5, 2026", "Oct 19, 2026", "2026-12-19" -> "2026-12-19". Anything else -> null.
export function parseDayText(raw) {
  const text = String(raw ?? '').trim();
  let year;
  let month;
  let day;
  let match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    match = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/);
    if (!match) return null;
    month = MONTHS[match[1].slice(0, 3).toLowerCase()];
    day = Number(match[2]);
    year = Number(match[3]);
  }
  if (!month || year < 1900 || year > 2200 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function formatDayText(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  return `${MONTH_SHORT[month - 1]} ${day}, ${year}`;
}

// Reads cells like "70 lbs", "30 lbs each", "85+ extra lbs", "90",
// "45lbs - 8 reps", "30lbs each - 10 reps" or "!".
export function parseCellText(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { text: '', weight: null, reps: null, qualifier: '' };
  let weightPart = text;
  let reps = null;
  const parts = text.match(/^(.*?)\s*[-–—]\s*(\d+)\s*reps?\b(.*)$/i);
  if (parts) {
    weightPart = parts[1];
    reps = Number(parts[2]);
  }
  const weightMatch = weightPart.match(/^\s*(\d+(?:\.\d+)?)\s*(\+)?\s*(.*)$/);
  if (!weightMatch) return { text, weight: null, reps, qualifier: '' };
  const weight = Number(weightMatch[1]);
  const rest = `${weightMatch[2] || ''} ${weightMatch[3] || ''}`.toLowerCase();
  const qualifier = /extra/.test(rest) ? 'extra' : /each/.test(rest) ? 'each' : '';
  return { text, weight: Number.isFinite(weight) ? weight : null, reps, qualifier };
}

// New cell text written to Notion, for example "45lbs - 8 reps".
export function formatCellText(weight, reps) {
  const w = Number(weight);
  const text = Number.isInteger(w) ? String(w) : String(Math.round(w * 100) / 100);
  if (reps === null || reps === undefined || reps === '') return `${text}lbs`;
  return `${text}lbs - ${Number(reps)} reps`;
}

function cellPlainText(cell) {
  if (!Array.isArray(cell)) return '';
  return cell.map((item) => item.plain_text ?? item.text?.content ?? '').join('');
}

// Turns the table_row blocks into headers and parsed rows. rawCells keep the
// original rich text so an update to one cell can send the other cells back intact.
export function parseTableBlocks(blocks) {
  const rows = (blocks || []).filter(
    (block) => block.type === 'table_row' && !block.in_trash && !block.archived
  );
  if (rows.length === 0) return { headers: [], headerBlockId: null, rows: [] };
  const headerRaw = rows[0].table_row?.cells || [];
  const headers = headerRaw.map((cell) => cellPlainText(cell).replace(/\s+/g, ' ').trim());
  const width = headers.length;
  const parsedRows = rows.slice(1).map((block) => {
    const rawCells = block.table_row?.cells || [];
    const texts = [];
    for (let i = 0; i < width; i++) texts.push(cellPlainText(rawCells[i] || []));
    const dayText = (texts[0] || '').trim();
    const place = (texts[1] || '').trim();
    const date = parseDayText(dayText);
    const cells = {};
    for (let i = 2; i < width; i++) {
      const name = headers[i];
      if (!name) continue;
      cells[name] = parseCellText(texts[i] || '');
    }
    return { blockId: block.id, dayText, place, date, cells, rawCells };
  });
  return { headers, headerBlockId: rows[0].id, rows: parsedRows };
}

export function findColumnIndex(parsed, exercise) {
  return parsed.headers.findIndex((name, index) => index >= 2 && name === exercise);
}

// Client-safe view of the table: exercise names and one entry per day.
export function tableToClientData(parsed, pageTitle) {
  const exercises = [];
  for (let i = 2; i < parsed.headers.length; i++) {
    const name = parsed.headers[i];
    if (name && !exercises.includes(name)) exercises.push(name);
  }
  const days = [];
  for (const row of parsed.rows) {
    if (!row.date) continue;
    const entries = {};
    for (const name of exercises) {
      const cell = row.cells[name];
      if (cell && cell.text) {
        entries[name] = {
          text: cell.text,
          weight: cell.weight,
          reps: cell.reps,
          qualifier: cell.qualifier,
        };
      }
    }
    days.push({ date: row.date, dayText: row.dayText, place: row.place, entries });
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  const places = [...new Set(days.map((day) => day.place).filter(Boolean))];
  return { pageTitle, exercises, days, places };
}

// Notion rich_text for a request: keeps text, links and annotations so cells we
// do not touch keep their look.
export function richTextForRow(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const out = [];
  for (const item of items) {
    if (!item) continue;
    const content = item.plain_text ?? item.text?.content ?? '';
    const link = item.text?.link ?? (item.href ? { url: item.href } : null);
    const rich = {
      type: 'text',
      text: { content, link: link && link.url ? { url: link.url } : null },
    };
    if (item.annotations) rich.annotations = item.annotations;
    out.push(rich);
  }
  return out;
}

export async function updateTableRow(token, rowBlockId, cells, pageTitle) {
  return request(token, `/v1/blocks/${encodeURIComponent(rowBlockId)}`, {
    method: 'PATCH',
    body: { table_row: { cells } },
    pageTitle,
  });
}

export async function appendTableRow(token, tableId, afterBlockId, texts, pageTitle) {
  const body = {
    children: [
      {
        object: 'block',
        type: 'table_row',
        table_row: {
          cells: texts.map((text) =>
            text ? [{ type: 'text', text: { content: String(text) } }] : []
          ),
        },
      },
    ],
  };
  if (afterBlockId) body.after = afterBlockId;
  return request(token, `/v1/blocks/${encodeURIComponent(tableId)}/children`, {
    method: 'PATCH',
    body,
    pageTitle,
  });
}
