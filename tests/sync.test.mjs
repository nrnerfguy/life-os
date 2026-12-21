import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = [];
const tempDirs = [];

after(() => {
  for (const server of servers) {
    try {
      server.child.kill();
    } catch {}
  }
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startServer(extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-sync-test-'));
  tempDirs.push(dir);
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dir,
      PORT: String(port),
      HOST: '127.0.0.1',
      DIST_DIR: path.join(os.tmpdir(), 'lifeos-no-dist-for-tests'),
      LIFEOS_PASSWORD: '',
      LIFEOS_CODE_SECRET: '',
      LIFEOS_SYNC_KEY: '',
      NOTION_TOKEN: '',
      TRUST_PROXY: '',
      ...extraEnv,
    },
    stdio: 'ignore',
  });
  const server = { child, dir, base: `http://127.0.0.1:${port}` };
  servers.push(server);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('The test server stopped early.');
    try {
      const res = await fetch(server.base + '/api/auth/status');
      if (res.ok) return server;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('The test server did not start.');
}

const jsonHeaders = (extra = {}) => ({ 'Content-Type': 'application/json', ...extra });
const SYNC_KEY = 'sync-key-for-tests-0123456789';
const IMAGE_SOUP = '0123456789abcdef.jpg';
const IMAGE_STEW = 'abcdef0123456789.png';
const IMAGE_MISSING = 'fedcba9876543210.jpg';
const ZERO_ADDED = {
  habits: 0,
  habitTicks: 0,
  planItems: 0,
  days: 0,
  todos: 0,
  recipes: 0,
  weeklyReviews: 0,
};

async function loginWebsite(server, password) {
  const res = await fetch(server.base + '/api/auth/login', {
    method: 'POST',
    headers: jsonHeaders({ 'X-Forwarded-For': '203.0.113.50' }),
    body: JSON.stringify({ password }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function websiteFetch(server, cookie) {
  return (pathName, opts = {}) =>
    fetch(server.base + pathName, {
      ...opts,
      headers: jsonHeaders({ Cookie: cookie, ...(opts.headers || {}) }),
    });
}

function macFetch(server) {
  return (pathName, method, body) =>
    fetch(server.base + pathName, {
      method,
      headers: jsonHeaders(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

// Put a recipe (and maybe its photo) into a data file through a backup restore.
async function addRecipe(server, fetcher, recipe, imageBytes) {
  const exported = await (await fetcher('/api/export')).json();
  if (recipe.image_file && imageBytes) {
    fs.mkdirSync(path.join(server.dir, 'recipe-images'), { recursive: true });
    fs.writeFileSync(path.join(server.dir, 'recipe-images', recipe.image_file), imageBytes);
  }
  exported.recipes.push({
    name: recipe.name,
    source_url: recipe.url,
    site_name: 'Example',
    image_file: recipe.image_file || '',
    servings: '2',
    ingredients_json: '["Water"]',
    steps_json: '["Boil"]',
    nutrition_json: '{}',
    favorite: 0,
    created_at: '',
  });
  const res = await fetcher('/api/restore', {
    method: 'POST',
    body: JSON.stringify({ backup: exported }),
  });
  assert.equal(res.status, 200);
}

test('the website sync routes need the key and hide the Mac routes', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);

  // The website has to-dos with sync ids.
  let res = await w('/api/todos', {
    method: 'POST',
    body: JSON.stringify({ text: 'Phone task' }),
  });
  assert.equal(res.status, 200);

  for (const [method, route] of [
    ['GET', '/api/sync/export'],
    ['POST', '/api/sync/import'],
    ['GET', '/api/sync/recipe-image/' + IMAGE_SOUP],
    ['POST', '/api/sync/recipe-image/' + IMAGE_SOUP],
  ]) {
    const opts = { method, headers: jsonHeaders() };
    if (method === 'POST') opts.body = JSON.stringify({});
    res = await fetch(website.base + route, opts);
    assert.equal(res.status, 401, `${method} ${route} without key`);
    opts.headers = jsonHeaders({ 'x-lifeos-sync-key': 'wrong-key' });
    res = await fetch(website.base + route, opts);
    assert.equal(res.status, 401, `${method} ${route} wrong key`);
  }

  res = await fetch(website.base + '/api/sync/export', {
    headers: { 'x-lifeos-sync-key': SYNC_KEY },
  });
  assert.equal(res.status, 200);
  const exported = await res.json();
  assert.equal(exported.version, 6);
  assert.equal(exported.todos[0].text, 'Phone task');
  assert.match(exported.todos[0].uid, /^[a-z0-9-]{8,80}$/i);

  // The Mac-only sync setup routes are not on the website, even when signed in.
  for (const [method, route] of [
    ['GET', '/api/sync/website'],
    ['PUT', '/api/sync/website'],
    ['DELETE', '/api/sync/website'],
    ['POST', '/api/sync/website/run'],
    ['POST', '/api/sync/website/auto'],
  ]) {
    res = await fetch(website.base + route, { method });
    assert.equal(res.status, 404, `${method} ${route} signed out`);
    res = await fetch(website.base + route, { method, headers: { Cookie: cookie } });
    assert.equal(res.status, 404, `${method} ${route} signed in`);
  }

  // Without LIFEOS_SYNC_KEY on the website, the sync routes are not there.
  const plain = await startServer({ LIFEOS_PASSWORD: 'forest-green-2026', TRUST_PROXY: '1' });
  for (const [method, route] of [
    ['GET', '/api/sync/export'],
    ['POST', '/api/sync/import'],
    ['GET', '/api/sync/recipe-image/' + IMAGE_SOUP],
    ['POST', '/api/sync/recipe-image/' + IMAGE_SOUP],
  ]) {
    res = await fetch(plain.base + route, {
      method,
      headers: { 'x-lifeos-sync-key': SYNC_KEY },
    });
    assert.equal(res.status, 404, `${method} ${route} without sync key on website`);
  }
});

test('Sync now adds new data in both directions and keeps Mac data', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);

  // Data entered on the website, as if from the phone.
  let res = await w('/api/todos', {
    method: 'POST',
    body: JSON.stringify({ text: 'Phone task' }),
  });
  assert.equal(res.status, 200);
  res = await w('/api/tracker/toggle', {
    method: 'POST',
    body: JSON.stringify({ habit: 'wake_up', date: '2025-01-15' }),
  });
  assert.equal(res.status, 200);
  res = await w('/api/habits', {
    method: 'POST',
    body: JSON.stringify({ label: 'Stretch', group: 'night' }),
  });
  assert.equal(res.status, 200);
  const customHabit = (await res.json()).habits.find((habit) => habit.label === 'Stretch');
  assert.ok(customHabit);
  res = await w('/api/tracker/toggle', {
    method: 'POST',
    body: JSON.stringify({ habit: customHabit.key, date: '2025-01-16' }),
  });
  assert.equal(res.status, 200);
  res = await w('/api/plans', {
    method: 'PUT',
    body: JSON.stringify({ date: '2025-01-15', items: ['Phone plan', '', ''] }),
  });
  assert.equal(res.status, 200);
  res = await w('/api/day-meta', {
    method: 'PUT',
    body: JSON.stringify({ date: '2025-01-15', rating: 8, note: 'Good phone day' }),
  });
  assert.equal(res.status, 200);
  res = await w('/api/weekly-review', {
    method: 'PUT',
    body: JSON.stringify({ note: 'Phone week' }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).note, 'Phone week');

  const soupBytes = Buffer.from('fake-jpeg-bytes-for-soup');
  await addRecipe(
    website,
    w,
    { name: 'Soup', url: 'https://example.com/soup', image_file: IMAGE_SOUP },
    soupBytes
  );

  // The Mac has its own older data, a recipe with a photo, and its own settings.
  const mac = await startServer({});
  const m = macFetch(mac);
  const stewBytes = Buffer.from('fake-png-bytes-for-stew');
  await addRecipe(
    mac,
    (route, opts = {}) =>
      fetch(mac.base + route, { ...opts, headers: jsonHeaders() }),
    { name: 'Mac Stew', url: 'https://example.com/stew', image_file: IMAGE_STEW },
    stewBytes
  );
  res = await m('/api/todos', 'POST', { text: 'Old Mac task' });
  assert.equal(res.status, 200);
  res = await m('/api/tracker/toggle', 'POST', { habit: 'workout', date: '2025-01-14' });
  assert.equal(res.status, 200);
  res = await m('/api/plans', 'PUT', { date: '2025-01-14', items: ['Mac plan', '', ''] });
  assert.equal(res.status, 200);
  res = await m('/api/day-meta', 'PUT', {
    date: '2025-01-14',
    rating: 7,
    note: 'Good Mac day',
  });
  assert.equal(res.status, 200);
  res = await m('/api/habits', 'POST', { label: 'Mac Habit', group: 'morning' });
  assert.equal(res.status, 200);
  const macHabit = (await res.json()).habits.find((habit) => habit.label === 'Mac Habit');
  assert.ok(macHabit);
  const photoDir = path.join(mac.dir, 'photos-test');
  fs.mkdirSync(photoDir, { recursive: true });
  res = await m('/api/settings', 'PUT', {
    photo_folder: photoDir,
    photo_reminder_time: '21:15',
    notion_token: 'secret_mac_notion_token_123',
  });
  assert.equal(res.status, 200);

  // Set up sync with the website link and key.
  res = await m('/api/sync/website', 'PUT', {
    url: website.base,
    key: ` ${SYNC_KEY} `,
    auto: true,
  });
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.configured, true);
  assert.equal(saved.url, website.base);
  assert.equal(saved.auto, true);
  assert.ok(!JSON.stringify(saved).includes(SYNC_KEY));
  assert.equal('local_changed' in saved, false);

  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.ok, true);
  assert.equal(run.synced, true);
  assert.equal(run.applied, true);
  assert.deepEqual(run.added, {
    habits: 1,
    habitTicks: 2,
    planItems: 1,
    days: 1,
    todos: 1,
    recipes: 1,
    weeklyReviews: 1,
  });
  assert.deepEqual(run.sent, {
    habits: 1,
    habitTicks: 1,
    planItems: 1,
    days: 1,
    todos: 1,
    recipes: 1,
    weeklyReviews: 0,
  });
  assert.equal(run.images_copied, 1);
  assert.equal(run.images_uploaded, 1);
  assert.equal(run.images_skipped, 0);
  assert.ok(run.safety_file.startsWith('life-os-before-restore-'));
  const safety = JSON.parse(
    fs.readFileSync(path.join(mac.dir, 'backups', run.safety_file), 'utf8')
  );
  assert.deepEqual(
    safety.todos.map((row) => row.text),
    ['Old Mac task']
  );

  // The Mac kept its own data and got the new website data.
  const macExport = await (await fetch(mac.base + '/api/export')).json();
  assert.deepEqual(
    macExport.todos.map((row) => row.text).sort(),
    ['Old Mac task', 'Phone task']
  );
  assert.equal(new Set(macExport.todos.map((row) => row.uid)).size, 2);
  const tickKeys = macExport.habit_ticks.map((row) => `${row.habit}|${row.date}`);
  assert.ok(tickKeys.includes('workout|2025-01-14'));
  assert.ok(tickKeys.includes('wake_up|2025-01-15'));
  assert.ok(tickKeys.includes(`${customHabit.key}|2025-01-16`));
  assert.equal(
    macExport.habits.find((habit) => habit.key === customHabit.key)?.label,
    'Stretch'
  );
  assert.equal(
    macExport.habits.find((habit) => habit.key === macHabit.key)?.label,
    'Mac Habit'
  );
  assert.deepEqual(
    macExport.day_plans.map((row) => row.title).sort(),
    ['Mac plan', 'Phone plan']
  );
  assert.ok(
    macExport.days.some(
      (row) => row.date === '2025-01-14' && row.rating === 7 && row.note === 'Good Mac day'
    )
  );
  assert.ok(
    macExport.days.some(
      (row) => row.date === '2025-01-15' && row.rating === 8 && row.note === 'Good phone day'
    )
  );
  assert.equal(macExport.weekly_reviews.find((row) => row.note === 'Phone week')?.note, 'Phone week');
  assert.deepEqual(
    macExport.recipes.map((row) => [row.name, row.image_file]).sort(),
    [
      ['Mac Stew', IMAGE_STEW],
      ['Soup', IMAGE_SOUP],
    ]
  );

  // Mac settings stay, and secrets and sync setup stay out of the backup file.
  const settingMap = Object.fromEntries(macExport.settings.map((row) => [row.key, row.value]));
  assert.equal(settingMap.photo_reminder_time, '21:15');
  assert.equal(settingMap.photo_folder, photoDir);
  assert.ok(!('notion_token' in settingMap));
  for (const key of [
    'sync_url',
    'sync_key',
    'sync_auto',
    'sync_last_at',
    'sync_last_error',
    'sync_mac_hash',
  ]) {
    assert.ok(!(key in settingMap), `the backup file should not hold ${key}`);
  }

  // Recipe photos are on both sides now.
  const macSoup = await fetch(mac.base + '/api/recipe-images/' + IMAGE_SOUP);
  assert.equal(macSoup.status, 200);
  assert.deepEqual(Buffer.from(await macSoup.arrayBuffer()), soupBytes);
  const macRecipes = await (await fetch(mac.base + '/api/recipes')).json();
  assert.equal(macRecipes.length, 2);
  for (const recipe of macRecipes) {
    assert.ok(recipe.image_url.startsWith('/api/recipe-images/'), recipe.name);
  }

  const websiteExport = await (await w('/api/export')).json();
  assert.deepEqual(
    websiteExport.todos.map((row) => row.text).sort(),
    ['Old Mac task', 'Phone task']
  );
  const websiteTicks = websiteExport.habit_ticks.map((row) => `${row.habit}|${row.date}`);
  assert.ok(websiteTicks.includes('workout|2025-01-14'));
  assert.ok(websiteTicks.includes('wake_up|2025-01-15'));
  assert.deepEqual(
    websiteExport.day_plans.map((row) => row.title).sort(),
    ['Mac plan', 'Phone plan']
  );
  assert.ok(
    websiteExport.days.some(
      (row) => row.date === '2025-01-14' && row.rating === 7 && row.note === 'Good Mac day'
    )
  );
  assert.equal(
    websiteExport.habits.find((habit) => habit.key === macHabit.key)?.label,
    'Mac Habit'
  );
  assert.equal(
    websiteExport.recipes.find((row) => row.name === 'Mac Stew')?.image_file,
    IMAGE_STEW
  );
  const websiteStew = await w('/api/recipe-images/' + IMAGE_STEW);
  assert.equal(websiteStew.status, 200);
  assert.deepEqual(Buffer.from(await websiteStew.arrayBuffer()), stewBytes);
  const websiteRecipes = await (await w('/api/recipes')).json();
  assert.equal(websiteRecipes.length, 2);
  for (const recipe of websiteRecipes) {
    assert.ok(recipe.image_url.startsWith('/api/recipe-images/'), recipe.name);
  }

  // The Notion connection copied from the Mac, so phone workouts can save.
  const websiteSettings = await (await w('/api/settings')).json();
  assert.equal(websiteSettings.notion_configured, true);

  // Sync status reads clean after the sync.
  const afterStatus = await (await fetch(mac.base + '/api/sync/website')).json();
  assert.equal(afterStatus.configured, true);
  assert.equal(afterStatus.last_error, '');
  assert.ok(afterStatus.last_at);

  // A second sync adds nothing twice.
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const again = await res.json();
  assert.deepEqual(again.added, ZERO_ADDED);
  assert.deepEqual(again.sent, ZERO_ADDED);
  assert.equal(again.changed, 0);
  assert.equal(again.applied, false);
  assert.equal(again.images_copied, 0);
  assert.equal(again.images_uploaded, 0);
  const macTodosAfter = (await (await fetch(mac.base + '/api/todos')).json()).todos;
  assert.equal(macTodosAfter.length, 2);
  assert.equal((await (await w('/api/recipes')).json()).length, 2);
  assert.equal((await (await fetch(mac.base + '/api/recipes')).json()).length, 2);
});

test('auto sync adds new data and wrong keys show a clear error', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);
  let res = await w('/api/todos', {
    method: 'POST',
    body: JSON.stringify({ text: 'Phone one' }),
  });
  assert.equal(res.status, 200);

  const mac = await startServer({});
  const m = macFetch(mac);

  res = await m('/api/todos', 'POST', { text: 'Mac first' });
  assert.equal(res.status, 200);
  res = await m('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  assert.equal(res.status, 200);

  // The first automatic sync adds the phone task and keeps the Mac task.
  res = await m('/api/sync/website/auto', 'POST', {});
  assert.equal(res.status, 200);
  let auto = await res.json();
  assert.equal(auto.synced, true);
  assert.equal(auto.applied, true);
  let todos = (await (await fetch(mac.base + '/api/todos')).json()).todos.map((row) => row.text);
  assert.deepEqual(todos.sort(), ['Mac first', 'Phone one']);

  // A change on the Mac and a new change on the website: auto sync adds both.
  res = await m('/api/todos', 'POST', { text: 'Mac only' });
  assert.equal(res.status, 200);
  res = await w('/api/todos', { method: 'POST', body: JSON.stringify({ text: 'Phone two' }) });
  assert.equal(res.status, 200);
  auto = await (await m('/api/sync/website/auto', 'POST', {})).json();
  assert.equal(auto.applied, true);
  todos = (await (await fetch(mac.base + '/api/todos')).json()).todos.map((row) => row.text);
  assert.deepEqual(todos.sort(), ['Mac first', 'Mac only', 'Phone one', 'Phone two']);
  const websiteTexts = (await (await w('/api/export')).json()).todos
    .map((row) => row.text)
    .sort();
  assert.deepEqual(websiteTexts, ['Mac first', 'Mac only', 'Phone one', 'Phone two']);

  // A quiet sync with no new data changes nothing.
  auto = await (await m('/api/sync/website/auto', 'POST', {})).json();
  assert.equal(auto.applied, false);
  assert.equal(auto.changed, 0);
  assert.deepEqual(auto.added, ZERO_ADDED);
  assert.deepEqual(auto.sent, ZERO_ADDED);

  // A wrong key gives a clear error, saved for the sync card.
  res = await m('/api/sync/website', 'PUT', {
    url: website.base,
    key: 'wrong-sync-key-000000000000',
  });
  assert.equal(res.status, 200);
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 502);
  const failed = await res.json();
  assert.equal(failed.error, 'The sync key is not right. Check LIFEOS_SYNC_KEY in Railway.');
  let status = await (await fetch(mac.base + '/api/sync/website')).json();
  assert.equal(status.last_error, failed.error);
  auto = await (await m('/api/sync/website/auto', 'POST', {})).json();
  assert.equal(auto.skipped, 'error');
  assert.equal(auto.error, failed.error);

  // A website with old code gives a clear error too.
  const oldSite = await startServer({ LIFEOS_PASSWORD: 'forest-green-2026', TRUST_PROXY: '1' });
  res = await m('/api/sync/website', 'PUT', { url: oldSite.base, key: SYNC_KEY, auto: true });
  assert.equal(res.status, 200);
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 502);
  const oldReply = await res.json();
  assert.match(oldReply.error, /cannot sync with your Mac yet/);

  // A new right key clears the old error and syncs again.
  res = await m('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  status = await res.json();
  assert.equal(status.last_error, '');
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  assert.equal((await res.json()).synced, true);

  // Off means the Mac app does not call the website.
  res = await m('/api/sync/website', 'DELETE');
  assert.equal(res.status, 200);
  status = await res.json();
  assert.equal(status.configured, false);
  assert.equal(status.url, '');
  auto = await (await m('/api/sync/website/auto', 'POST', {})).json();
  assert.equal(auto.skipped, 'off');
});

test('a recipe photo that cannot be copied is not left as a broken image', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);
  await addRecipe(website, w, {
    name: 'Pie',
    url: 'https://example.com/pie',
    image_file: IMAGE_MISSING,
  });

  // The website recipe has a photo name but no photo file: no broken image there.
  const siteRecipes = await (await w('/api/recipes')).json();
  assert.equal(siteRecipes.length, 1);
  assert.equal(siteRecipes[0].name, 'Pie');
  assert.equal(siteRecipes[0].image_url, '');

  const mac = await startServer({});
  const m = macFetch(mac);
  let res = await m('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  assert.equal(res.status, 200);
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.synced, true);
  assert.equal(run.added.recipes, 1);
  assert.equal(run.images_copied, 0);
  assert.equal(run.images_skipped, 0);

  const macExport = await (await fetch(mac.base + '/api/export')).json();
  assert.equal(macExport.recipes.length, 1);
  assert.equal(macExport.recipes[0].name, 'Pie');
  assert.equal(macExport.recipes[0].image_file, '');
  const recipes = await (await fetch(mac.base + '/api/recipes')).json();
  assert.equal(recipes[0].image_url, '');

  // The next sync changes nothing: a photo name with no file on either side is
  // not adopted again, so the view does not reload on every sync.
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const again = await res.json();
  assert.equal(again.changed, 0);
  assert.equal(again.applied, false);
  assert.equal(again.images_copied, 0);
  assert.equal(again.images_skipped, 0);
  assert.equal((await (await fetch(mac.base + '/api/export')).json()).recipes[0].image_file, '');
  assert.equal((await (await w('/api/recipes')).json())[0].image_url, '');
});

test('a Notion connection on the website comes to the Mac when the Mac has none', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);
  let res = await w('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      notion_token: 'secret_site_notion_token_123456',
      notion_page_title: 'Workout Weight',
    }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).notion_configured, true);

  // The key-protected export file still leaves the Notion token out.
  res = await fetch(website.base + '/api/sync/export', {
    headers: { 'x-lifeos-sync-key': SYNC_KEY },
  });
  assert.equal(res.status, 200);
  assert.ok(!(await res.text()).includes('secret_site_notion_token_123456'));

  const mac = await startServer({});
  const m = macFetch(mac);
  let macSettings = await (await fetch(mac.base + '/api/settings')).json();
  assert.equal(macSettings.notion_configured, false);
  res = await m('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  assert.equal(res.status, 200);
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.notion_added, true);
  assert.equal(run.applied, true);
  macSettings = await (await fetch(mac.base + '/api/settings')).json();
  assert.equal(macSettings.notion_configured, true);
  const macExport = await (await fetch(mac.base + '/api/export')).json();
  assert.ok(!macExport.settings.some((row) => row.key === 'notion_token'));

  res = await m('/api/sync/website/run', 'POST', {});
  const again = await res.json();
  assert.equal(again.notion_added, false);
  assert.equal(again.applied, false);
});

test('a Mac recipe photo replaces a missing website photo for the same recipe', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);
  await addRecipe(website, w, {
    name: 'Stew',
    url: 'https://example.com/stew',
    image_file: '1111222233334444.jpg',
  });

  const mac = await startServer({});
  const macJsonFetch = (route, opts = {}) =>
    fetch(mac.base + route, { ...opts, headers: jsonHeaders() });
  const photo = Buffer.from('good-mac-stew-photo');
  await addRecipe(
    mac,
    macJsonFetch,
    { name: 'Stew', url: 'https://example.com/stew', image_file: IMAGE_STEW },
    photo
  );
  const m = macFetch(mac);
  let res = await m('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  assert.equal(res.status, 200);
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.synced, true);
  assert.equal(run.sent.recipes, 0);
  assert.equal(run.images_uploaded, 1);
  assert.equal(run.images_copied, 0);

  const siteRecipes = await (await w('/api/recipes')).json();
  assert.equal(siteRecipes.length, 1);
  assert.equal(siteRecipes[0].image_url, `/api/recipe-images/${IMAGE_STEW}`);
  const file = await w(`/api/recipe-images/${IMAGE_STEW}`);
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), photo);

  // A second sync does not send the photo again.
  res = await m('/api/sync/website/run', 'POST', {});
  const again = await res.json();
  assert.equal(again.images_uploaded, 0);
  assert.equal(again.changed, 0);
  assert.equal(again.applied, false);
});

test('plans in a taken slot move to a free slot and empty day fields fill in', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);
  let res = await w('/api/plans', {
    method: 'PUT',
    body: JSON.stringify({ date: '2025-02-01', items: ['Phone A', '', ''] }),
  });
  assert.equal(res.status, 200);
  res = await w('/api/day-meta', {
    method: 'PUT',
    body: JSON.stringify({ date: '2025-02-01', rating: 9, note: '' }),
  });
  assert.equal(res.status, 200);

  const mac = await startServer({});
  const m = macFetch(mac);
  res = await m('/api/plans', 'PUT', { date: '2025-02-01', items: ['Mac A', '', ''] });
  assert.equal(res.status, 200);
  res = await m('/api/day-meta', 'PUT', { date: '2025-02-01', rating: null, note: 'Mac note' });
  assert.equal(res.status, 200);
  res = await m('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  assert.equal(res.status, 200);
  res = await m('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.added.planItems, 1);
  assert.equal(run.added.days, 1);

  const macExport = await (await fetch(mac.base + '/api/export')).json();
  assert.deepEqual(
    macExport.day_plans.map((row) => [row.slot, row.title]),
    [
      [1, 'Mac A'],
      [2, 'Phone A'],
    ]
  );
  assert.equal(macExport.days[0].rating, 9);
  assert.equal(macExport.days[0].note, 'Mac note');

  const websiteExport = await (await w('/api/export')).json();
  assert.deepEqual(
    [...websiteExport.day_plans].map((row) => [row.slot, row.title]),
    [
      [1, 'Phone A'],
      [2, 'Mac A'],
    ]
  );
  assert.equal(websiteExport.days[0].rating, 9);
  assert.equal(websiteExport.days[0].note, 'Mac note');

  // Sync again: the tasks on both sides match, so no doubles appear.
  res = await m('/api/sync/website/run', 'POST', {});
  const again = await res.json();
  assert.equal(again.added.planItems, 0);
  assert.equal(again.sent.planItems, 0);
  assert.equal((await (await fetch(mac.base + '/api/export')).json()).day_plans.length, 2);
  assert.equal((await (await w('/api/export')).json()).day_plans.length, 2);
});

test('the sync setup checks the link and keeps the key private', async () => {
  const mac = await startServer({});
  const put = (body) =>
    fetch(mac.base + '/api/sync/website', {
      method: 'PUT',
      headers: jsonHeaders(),
      body: JSON.stringify(body),
    });

  let res = await put({ url: 'https://example.com', key: '' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /sync key/);

  res = await put({ url: 'ftp://example.com', key: 'abcdefghijklmnop' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /website link/);

  res = await put({ url: 'https://user:pass@example.com', key: 'abcdefghijklmnop' });
  assert.equal(res.status, 400);

  res = await put({ url: 'https://example.com', key: 'key with spaces here' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /no spaces/);

  res = await put({ url: 'my-site.up.railway.app', key: '  abcdefghijklmnop  ', auto: false });
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.url, 'https://my-site.up.railway.app');
  assert.equal(saved.configured, true);
  assert.equal(saved.auto, false);
  assert.ok(!JSON.stringify(saved).includes('abcdefghijklmnop'));

  // A new link without a key keeps the saved key.
  res = await put({ url: 'https://other.example.com' });
  assert.equal(res.status, 200);
  const moved = await res.json();
  assert.equal(moved.url, 'https://other.example.com');
  assert.equal(moved.configured, true);
  assert.equal(moved.auto, true);

  const status = await (await fetch(mac.base + '/api/sync/website')).json();
  assert.ok(!JSON.stringify(status).includes('abcdefghijklmnop'));

  // Backup files leave the sync setup out.
  const exported = await (await fetch(mac.base + '/api/export')).json();
  const keys = exported.settings.map((row) => row.key);
  for (const key of ['sync_url', 'sync_key', 'sync_auto', 'sync_last_at', 'sync_mac_hash']) {
    assert.ok(!keys.includes(key));
  }

  res = await fetch(mac.base + '/api/sync/website', { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).configured, false);
});
