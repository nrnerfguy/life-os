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
const IMAGE = '0123456789abcdef.jpg';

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

test('the website export needs the sync key and hides the Mac sync routes', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);

  let res = await fetch(website.base + '/api/sync/export');
  assert.equal(res.status, 401);
  res = await fetch(website.base + '/api/sync/export', {
    headers: { 'x-lifeos-sync-key': 'wrong-key' },
  });
  assert.equal(res.status, 401);
  res = await fetch(website.base + '/api/sync/export', {
    headers: { 'x-lifeos-sync-key': SYNC_KEY },
  });
  assert.equal(res.status, 200);
  const exported = await res.json();
  assert.equal(exported.version, 6);
  assert.ok(Array.isArray(exported.todos));
  assert.ok(Array.isArray(exported.recipes));
  assert.ok(Array.isArray(exported.habits));

  // Recipe photos use the same key.
  res = await fetch(website.base + '/api/sync/recipe-image/' + IMAGE);
  assert.equal(res.status, 401);
  res = await fetch(website.base + '/api/sync/recipe-image/' + IMAGE, {
    headers: { 'x-lifeos-sync-key': SYNC_KEY },
  });
  assert.equal(res.status, 404);
  res = await fetch(website.base + '/api/sync/recipe-image/not-a-file.jpg', {
    headers: { 'x-lifeos-sync-key': SYNC_KEY },
  });
  assert.equal(res.status, 404);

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

  // Without LIFEOS_SYNC_KEY on the website, the export route is not there.
  const plain = await startServer({ LIFEOS_PASSWORD: 'forest-green-2026', TRUST_PROXY: '1' });
  res = await fetch(plain.base + '/api/sync/export', {
    headers: { 'x-lifeos-sync-key': SYNC_KEY },
  });
  assert.equal(res.status, 404);
});

test('Get data now copies website data to the Mac and keeps Mac settings', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);

  // Data entered on the website.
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

  // A saved recipe with a photo, put on the website through a restore.
  const imageBytes = Buffer.from('fake-jpeg-bytes-for-sync-test');
  fs.mkdirSync(path.join(website.dir, 'recipe-images'), { recursive: true });
  fs.writeFileSync(path.join(website.dir, 'recipe-images', IMAGE), imageBytes);
  const exported = await (await w('/api/export')).json();
  exported.recipes.push({
    id: 1,
    name: 'Soup',
    source_url: 'https://example.com/soup',
    site_name: 'Example',
    image_file: IMAGE,
    servings: '2',
    ingredients_json: '["Water"]',
    steps_json: '["Boil"]',
    nutrition_json: '{}',
    favorite: 1,
    created_at: '',
  });
  res = await w('/api/restore', { method: 'POST', body: JSON.stringify({ backup: exported }) });
  assert.equal(res.status, 200);

  // The Mac has older data and its own settings.
  const mac = await startServer({});
  res = await fetch(mac.base + '/api/todos', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ text: 'Old Mac task' }),
  });
  assert.equal(res.status, 200);
  const photoDir = path.join(mac.dir, 'photos-test');
  fs.mkdirSync(photoDir, { recursive: true });
  res = await fetch(mac.base + '/api/settings', {
    method: 'PUT',
    headers: jsonHeaders(),
    body: JSON.stringify({ photo_folder: photoDir, photo_reminder_time: '21:15' }),
  });
  assert.equal(res.status, 200);

  // Set up sync with the website link and key.
  res = await fetch(mac.base + '/api/sync/website', {
    method: 'PUT',
    headers: jsonHeaders(),
    body: JSON.stringify({ url: website.base, key: ` ${SYNC_KEY} `, auto: true }),
  });
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.configured, true);
  assert.equal(saved.url, website.base);
  assert.equal(saved.auto, true);
  assert.ok(!JSON.stringify(saved).includes(SYNC_KEY));

  res = await fetch(mac.base + '/api/sync/website/run', {
    method: 'POST',
    headers: jsonHeaders(),
    body: '{}',
  });
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.applied, true);
  assert.deepEqual(run.counts, {
    habitTicks: 1,
    planItems: 1,
    days: 1,
    todos: 1,
    recipes: 1,
  });
  assert.equal(run.images_copied, 1);
  assert.ok(run.safety_file.startsWith('life-os-before-restore-'));
  assert.ok(fs.existsSync(path.join(mac.dir, 'backups', run.safety_file)));

  // Mac data is now the website data.
  const macExport = await (await fetch(mac.base + '/api/export')).json();
  assert.deepEqual(
    macExport.todos.map((row) => row.text),
    ['Phone task']
  );
  assert.ok(macExport.habit_ticks.some((row) => row.habit === 'wake_up' && row.date === '2025-01-15'));
  assert.deepEqual(
    macExport.day_plans.map((row) => row.title),
    ['Phone plan']
  );
  assert.ok(
    macExport.days.some(
      (row) => row.date === '2025-01-15' && row.rating === 8 && row.note === 'Good phone day'
    )
  );
  assert.equal(macExport.recipes.length, 1);
  assert.equal(macExport.recipes[0].name, 'Soup');
  assert.equal(macExport.recipes[0].image_file, IMAGE);

  // Mac settings stay, and the sync setup stays out of the backup file.
  const settingMap = Object.fromEntries(macExport.settings.map((row) => [row.key, row.value]));
  assert.equal(settingMap.photo_reminder_time, '21:15');
  assert.equal(settingMap.photo_folder, photoDir);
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
  assert.equal(run.images_skipped, 0);

  // The recipe photo came over too.
  res = await fetch(mac.base + '/api/recipe-images/' + IMAGE);
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), imageBytes);

  // Sync status reads clean after the copy.
  const after = await (await fetch(mac.base + '/api/sync/website')).json();
  assert.equal(after.configured, true);
  assert.equal(after.local_changed, false);
  assert.equal(after.last_error, '');
  assert.ok(after.last_at);
});

test('auto sync waits when the Mac has changes and the key is checked', async () => {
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
  const macJson = (route, method, body) =>
    fetch(mac.base + route, {
      method,
      headers: jsonHeaders(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  res = await macJson('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  assert.equal(res.status, 200);

  // First automatic copy: the Mac has not synced yet, so it copies.
  res = await macJson('/api/sync/website/auto', 'POST', {});
  assert.equal(res.status, 200);
  let auto = await res.json();
  assert.equal(auto.applied, true);
  let todos = (await (await fetch(mac.base + '/api/todos')).json()).todos.map((row) => row.text);
  assert.deepEqual(todos, ['Phone one']);

  // A change on the Mac and a new change on the website: the automatic copy waits.
  res = await macJson('/api/todos', 'POST', { text: 'Mac only' });
  assert.equal(res.status, 200);
  res = await w('/api/todos', { method: 'POST', body: JSON.stringify({ text: 'Phone two' }) });
  assert.equal(res.status, 200);
  let status = await (await fetch(mac.base + '/api/sync/website')).json();
  assert.equal(status.local_changed, true);
  res = await macJson('/api/sync/website/auto', 'POST', {});
  auto = await res.json();
  assert.equal(auto.skipped, 'local-changed');
  todos = (await (await fetch(mac.base + '/api/todos')).json()).todos.map((row) => row.text);
  assert.deepEqual(todos, ['Phone one', 'Mac only']);

  // Get data now replaces the Mac data with the website data.
  res = await macJson('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.applied, true);
  todos = (await (await fetch(mac.base + '/api/todos')).json()).todos.map((row) => row.text);
  assert.deepEqual(todos, ['Phone one', 'Phone two']);
  status = await (await fetch(mac.base + '/api/sync/website')).json();
  assert.equal(status.local_changed, false);

  // A wrong key gives a clear error, saved for the sync card.
  res = await macJson('/api/sync/website', 'PUT', {
    url: website.base,
    key: 'wrong-sync-key-000000000000',
  });
  assert.equal(res.status, 200);
  res = await macJson('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 502);
  const failed = await res.json();
  assert.equal(failed.error, 'The sync key is not right. Check LIFEOS_SYNC_KEY in Railway.');
  status = await (await fetch(mac.base + '/api/sync/website')).json();
  assert.equal(status.last_error, failed.error);
  res = await macJson('/api/sync/website/auto', 'POST', {});
  auto = await res.json();
  assert.equal(auto.skipped, 'error');
  assert.equal(auto.error, failed.error);

  // A new right key clears the old error and syncs again.
  res = await macJson('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  status = await res.json();
  assert.equal(status.last_error, '');
  res = await macJson('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  assert.equal((await res.json()).applied, true);

  // Off means the Mac app does not call the website.
  res = await macJson('/api/sync/website', 'DELETE');
  assert.equal(res.status, 200);
  status = await res.json();
  assert.equal(status.configured, false);
  assert.equal(status.url, '');
  res = await macJson('/api/sync/website/auto', 'POST', {});
  assert.equal((await res.json()).skipped, 'off');
});

test('the first automatic copy waits when the Mac already has data', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const mac = await startServer({});
  const macJson = (route, method, body) =>
    fetch(mac.base + route, {
      method,
      headers: jsonHeaders(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  let res = await macJson('/api/todos', 'POST', { text: 'Precious Mac task' });
  assert.equal(res.status, 200);
  res = await macJson('/api/sync/website', 'PUT', {
    url: website.base,
    key: SYNC_KEY,
    auto: true,
  });
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.local_changed, true);
  assert.match(saved.last_error, /^$/);

  // The website is empty here: an automatic copy must not wipe the Mac data.
  res = await macJson('/api/sync/website/auto', 'POST', {});
  const auto = await res.json();
  assert.equal(auto.skipped, 'local-changed');
  let todos = (await (await fetch(mac.base + '/api/todos')).json()).todos.map((row) => row.text);
  assert.deepEqual(todos, ['Precious Mac task']);

  // Get data now is the user's choice. It replaces the Mac data and keeps a safety copy.
  res = await macJson('/api/sync/website/run', 'POST', {});
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.applied, true);
  assert.equal(run.counts.todos, 0);
  const safety = JSON.parse(
    fs.readFileSync(path.join(mac.dir, 'backups', run.safety_file), 'utf8')
  );
  assert.deepEqual(
    safety.todos.map((row) => row.text),
    ['Precious Mac task']
  );
  todos = (await (await fetch(mac.base + '/api/todos')).json()).todos.map((row) => row.text);
  assert.deepEqual(todos, []);

  // A Mac with no data can take the first automatic copy without a click.
  const freshMac = await startServer({});
  res = await fetch(freshMac.base + '/api/sync/website', {
    method: 'PUT',
    headers: jsonHeaders(),
    body: JSON.stringify({ url: website.base, key: SYNC_KEY, auto: true }),
  });
  assert.equal((await res.json()).local_changed, false);
  res = await fetch(freshMac.base + '/api/sync/website/auto', {
    method: 'POST',
    headers: jsonHeaders(),
    body: '{}',
  });
  assert.equal((await res.json()).applied, true);
});

test('a recipe photo that cannot be copied is not left as a broken image', async () => {
  const website = await startServer({
    LIFEOS_PASSWORD: 'forest-green-2026',
    LIFEOS_SYNC_KEY: SYNC_KEY,
    TRUST_PROXY: '1',
  });
  const cookie = await loginWebsite(website, 'forest-green-2026');
  const w = websiteFetch(website, cookie);
  const exported = await (await w('/api/export')).json();
  const missingImage = 'fedcba9876543210.jpg';
  exported.recipes.push({
    id: 1,
    name: 'Pie',
    source_url: 'https://example.com/pie',
    site_name: 'Example',
    image_file: missingImage,
    servings: '4',
    ingredients_json: '["Flour"]',
    steps_json: '["Bake"]',
    nutrition_json: '{}',
    favorite: 0,
    created_at: '',
  });
  let res = await w('/api/restore', { method: 'POST', body: JSON.stringify({ backup: exported }) });
  assert.equal(res.status, 200);

  const mac = await startServer({});
  res = await fetch(mac.base + '/api/sync/website', {
    method: 'PUT',
    headers: jsonHeaders(),
    body: JSON.stringify({ url: website.base, key: SYNC_KEY, auto: true }),
  });
  assert.equal(res.status, 200);
  res = await fetch(mac.base + '/api/sync/website/run', {
    method: 'POST',
    headers: jsonHeaders(),
    body: '{}',
  });
  assert.equal(res.status, 200);
  const run = await res.json();
  assert.equal(run.applied, true);
  assert.equal(run.images_copied, 0);
  assert.equal(run.images_skipped, 1);

  const macExport = await (await fetch(mac.base + '/api/export')).json();
  assert.equal(macExport.recipes.length, 1);
  assert.equal(macExport.recipes[0].name, 'Pie');
  assert.equal(macExport.recipes[0].image_file, '');
  const recipes = await (await fetch(mac.base + '/api/recipes')).json();
  assert.equal(recipes[0].image_url, '');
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
