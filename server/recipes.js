// Recipe import. Reads only the recipe data a website publishes for machines
// (JSON-LD schema.org/Recipe). Missing values stay missing: nothing is guessed.

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const PAGE_TIMEOUT_MS = 20000;
const IMAGE_TIMEOUT_MS = 15000;
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export class RecipeError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.name = 'RecipeError';
    this.status = status;
  }
}

function fromCodePoint(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

export function decodeEntities(input) {
  return String(input ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => fromCodePoint(parseInt(dec, 10)))
    .replace(/&(nbsp|amp|quot|apos|lt|gt|#39);/gi, (match, name) => {
      const map = { nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', '#39': "'" };
      return map[String(name).toLowerCase()] ?? match;
    });
}

export function cleanText(value) {
  if (value === null || value === undefined) return '';
  const withoutTags = String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return decodeEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

function jsonLdBlocks(html) {
  const out = [];
  // HTML lets attribute values go unquoted, so accept both forms.
  const re =
    /<script\b[^>]*\btype\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json'|application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    let raw = match[1].trim();
    raw = raw
      .replace(/^<!--/, '')
      .replace(/-->$/, '')
      .replace(/^\/\*<!\[CDATA\[\*\//, '')
      .replace(/\/\*\]\]>\*\/$/, '')
      .trim();
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw));
    } catch {
      // Not valid JSON. Skip it; never guess from it.
    }
  }
  return out;
}

function isRecipeType(type) {
  if (Array.isArray(type)) return type.some(isRecipeType);
  if (typeof type !== 'string') return false;
  return type.toLowerCase().split(/[\/:]/).pop() === 'recipe';
}

function findRecipeNode(node, depth = 0) {
  if (!node || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findRecipeNode(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof node !== 'object') return null;
  if (isRecipeType(node['@type'])) return node;
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement']) {
    if (node[key]) {
      const hit = findRecipeNode(node[key], depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function collectSteps(value, out, depth = 0) {
  if (value === null || value === undefined || depth > 5) return;
  if (typeof value === 'string') {
    const parts = String(value)
      .split(/\r?\n|<br\s*\/?>|<\/li>|<\/p>|<\/div>/i)
      .map(cleanText)
      .filter(Boolean);
    if (parts.length > 0) out.push(...parts);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectSteps(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    if (value.itemListElement) {
      collectSteps(value.itemListElement, out, depth + 1);
      return;
    }
    const text = cleanText(value.text ?? value.name ?? '');
    if (text) out.push(text);
  }
}

function pickImageUrl(image) {
  if (!image) return '';
  if (typeof image === 'string') return image;
  if (Array.isArray(image)) {
    for (const item of image) {
      const found = pickImageUrl(item);
      if (found) return found;
    }
    return '';
  }
  if (typeof image === 'object') return image.url || image.contentUrl || image['@id'] || '';
  return '';
}

function resolveUrl(value, pageUrl) {
  if (!value) return '';
  try {
    const url = new URL(String(value).trim(), pageUrl);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

const NUTRITION_KEYS = [
  'calories',
  'proteinContent',
  'carbohydrateContent',
  'fatContent',
  'fiberContent',
  'sugarContent',
  'saturatedFatContent',
  'transFatContent',
  'cholesterolContent',
  'sodiumContent',
  'servingSize',
];

function extractNutrition(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of NUTRITION_KEYS) {
    const value = raw[key];
    if (typeof value === 'string' || typeof value === 'number') {
      const text = cleanText(value);
      if (text) out[key] = text;
    }
  }
  return out;
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

// Returns the recipe found in the page's structured data, or null.
export function extractRecipeFromHtml(html, pageUrl) {
  const blocks = jsonLdBlocks(String(html || ''));
  if (blocks.length === 0) return null;
  let recipe = null;
  for (const block of blocks) {
    recipe = findRecipeNode(block);
    if (recipe) break;
  }
  if (!recipe) return null;

  const name = cleanText(recipe.name);
  if (!name) return null;

  const rawIngredients = recipe.recipeIngredient ?? recipe.ingredients ?? [];
  const ingredients = (Array.isArray(rawIngredients) ? rawIngredients : [rawIngredients])
    .flatMap((item) => (typeof item === 'string' ? item.split(/\r?\n/) : [item]))
    .map(cleanText)
    .filter(Boolean);

  const steps = [];
  collectSteps(recipe.recipeInstructions ?? recipe.instructions, steps);

  const imageUrl = resolveUrl(pickImageUrl(recipe.image), pageUrl);
  const siteName =
    cleanText(recipe.publisher?.name || recipe.sourceOrganization?.name || '') || hostnameOf(pageUrl);
  const yieldValue = recipe.recipeYield;
  const servings = cleanText(
    Array.isArray(yieldValue) ? yieldValue.join(', ') : yieldValue ?? ''
  );
  const nutrition = extractNutrition(recipe.nutrition);

  return {
    name,
    siteName,
    sourceUrl: pageUrl,
    servings,
    ingredients,
    steps,
    nutrition,
    imageUrl,
  };
}

const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

// Follow redirects by hand: every hop must be http(s) and the count is limited.
async function fetchFollowingRedirects(url, options, maxRedirects = 5) {
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(current, { ...options, redirect: 'manual' });
    if (!REDIRECT_STATUSES.includes(res.status)) return { res, finalUrl: current };
    const location = res.headers.get('location');
    if (res.body) res.body.cancel().catch(() => {});
    let next;
    try {
      next = new URL(location || '', current);
    } catch {
      throw new Error('Bad redirect.');
    }
    if (!location || !['http:', 'https:'].includes(next.protocol)) {
      throw new Error('Bad redirect.');
    }
    current = next.href;
  }
  throw new Error('Too many redirects.');
}

// Read a response body and stop as soon as it passes maxBytes.
async function readCapped(res, maxBytes) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

export async function fetchRecipePage(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw new RecipeError('That is not a full link. Paste a link that starts with https://', 400);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new RecipeError('Only http and https links work.', 400);
  }

  let res;
  let finalUrl;
  try {
    const result = await fetchFollowingRedirects(url.href, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    res = result.res;
    finalUrl = result.finalUrl;
  } catch (err) {
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new RecipeError(
      timedOut
        ? 'The site took too long to answer. Nothing was saved.'
        : 'Could not open that link. Check your internet connection and the link. Nothing was saved.',
      502
    );
  }
  if (!res.ok) {
    throw new RecipeError(`The site answered with error ${res.status}. Nothing was saved.`, 502);
  }
  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('html') && !contentType.includes('xhtml')) {
    throw new RecipeError('That link is not a web page. Nothing was saved.', 422);
  }
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_HTML_BYTES) {
    throw new RecipeError('That page is too large to read. Nothing was saved.', 422);
  }

  let buffer;
  try {
    buffer = await readCapped(res, MAX_HTML_BYTES);
  } catch {
    throw new RecipeError('Could not finish reading the page. Nothing was saved.', 502);
  }
  if (buffer === null) {
    throw new RecipeError('That page is too large to read. Nothing was saved.', 422);
  }

  const recipe = extractRecipeFromHtml(buffer.toString('utf8'), finalUrl || url.href);
  if (!recipe) {
    throw new RecipeError(
      'This page does not publish recipe data that Life OS can read (a machine-readable list of ingredients and values). Life OS does not guess. Nothing was saved.',
      422
    );
  }
  if (recipe.ingredients.length === 0) {
    throw new RecipeError('The page has recipe data, but no ingredients. Nothing was saved.', 422);
  }
  return recipe;
}

export async function downloadRecipeImage(imageUrl) {
  if (!imageUrl) return null;
  try {
    const { res } = await fetchFollowingRedirects(imageUrl, {
      headers: {
        'User-Agent': UA,
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      },
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const type = String(res.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const ext =
      {
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'image/gif': 'gif',
        'image/avif': 'avif',
      }[type] || '';
    if (!ext) return null;
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > MAX_IMAGE_BYTES) return null;
    const buffer = await readCapped(res, MAX_IMAGE_BYTES);
    if (!buffer || buffer.length === 0) return null;
    return { buffer, ext };
  } catch {
    return null;
  }
}
