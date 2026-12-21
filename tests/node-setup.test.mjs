import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { MIN_TZ_DATA } from '../server/clock.js';

const require = createRequire(import.meta.url);
const {
  MIN_TZ_DATA: UPDATER_MIN_TZ_DATA,
  compareVersions,
  ensureCurrentNode,
  findNode,
  latestLtsFrom,
  shasumFor,
  nodeTarball,
} = require('../desktop/updater.cjs');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Small http site that looks like nodejs.org/dist for one fake LTS release.
// The tarball holds a shell script that answers the Node.js probe.
async function startFakeNodeSite({ tamper = false } = {}) {
  const dir = tempDir('lifeos-node-site-');
  const version = 'v99.12.3';
  const name = `node-${version}-darwin-arm64`;
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, name, 'bin'), { recursive: true });
  const nodeFile = path.join(src, name, 'bin', 'node');
  fs.writeFileSync(nodeFile, '#!/bin/sh\necho "99.12.3 2026f"\n');
  fs.chmodSync(nodeFile, 0o755);
  const archive = path.join(dir, `${name}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', src, name]);
  const bytes = fs.readFileSync(archive);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  const badHash = (hash[0] === '0' ? '1' : '0') + hash.slice(1);
  const index = [
    { version: 'v100.0.0-nightly', lts: false, files: ['osx-arm64-tar'] },
    { version, lts: 'Test', files: ['osx-arm64-tar', 'osx-x64-tar'] },
    { version: 'v98.0.0', lts: 'Older', files: ['osx-arm64-tar'] },
  ];
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/index.json') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(index));
      return;
    }
    if (req.url === `/${version}/SHASUMS256.txt`) {
      res.end(`${tamper ? badHash : hash}  ${name}.tar.gz\n${'b'.repeat(64)}  node-${version}-linux-x64.tar.gz\n`);
      return;
    }
    if (req.url === `/${version}/${name}.tar.gz`) {
      res.setHeader('content-length', String(bytes.length));
      res.end(bytes);
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    dir,
    version,
    name,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('the Mac app and the server ask for the same time zone data', () => {
  assert.equal(UPDATER_MIN_TZ_DATA, MIN_TZ_DATA);
  assert.equal(compareVersions('v26.15.1', '24.22.1') > 0, true);
  assert.equal(compareVersions('24.9.0', '24.10.0') < 0, true);
  assert.equal(compareVersions('24.10.0', '24.10.0'), 0);
  assert.equal(
    shasumFor(`${'a'.repeat(64)}  node-v1.0.0-darwin-arm64.tar.gz\n`, 'node-v1.0.0-darwin-arm64.tar.gz'),
    'a'.repeat(64)
  );
  assert.equal(shasumFor('', 'node-v1.0.0-darwin-arm64.tar.gz'), '');
  assert.deepEqual(nodeTarball('darwin', 'arm64', 'v26.15.1'), {
    key: 'osx-arm64-tar',
    name: 'node-v26.15.1-darwin-arm64.tar.gz',
  });
  assert.equal(nodeTarball('darwin', 'ia32', 'v26.15.1'), null);
  const best = latestLtsFrom([
    { version: 'v27.0.0-alpha.1', lts: false },
    { version: 'v25.1.0', lts: 'old' },
    { version: 'v26.15.1', lts: 'Lithium' },
  ]);
  assert.equal(best.version, 'v26.15.1');
  assert.equal(latestLtsFrom([]), null);
});

test('a current Node is used as is, with no download', async () => {
  const userDataDir = tempDir('lifeos-node-user-');
  try {
    let asked = 0;
    const result = await ensureCurrentNode({
      userDataDir,
      findNode: () => '/fake/node',
      probeNode: () => ({ file: '/fake/node', version: '24.22.1', tz: '2026e' }),
      baseUrl: 'https://not-used.test',
      onStep: () => {
        asked += 1;
      },
    });
    assert.deepEqual(result, {
      nodeBin: '/fake/node',
      version: '24.22.1',
      tz: '2026e',
      downloaded: false,
      current: true,
      error: null,
    });
    assert.equal(asked, 0);
    assert.equal(fs.existsSync(path.join(userDataDir, 'node')), false);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('an old Node makes Life OS download, check and unpack the newest LTS', async () => {
  const site = await startFakeNodeSite();
  const userDataDir = tempDir('lifeos-node-user-');
  const steps = [];
  const logs = [];
  try {
    // Leftovers from a stopped copy must go away too.
    fs.mkdirSync(path.join(userDataDir, 'node', 'v24.0.0'), { recursive: true });
    fs.writeFileSync(path.join(userDataDir, 'node', '.stale.part'), 'x');
    fs.mkdirSync(path.join(userDataDir, 'node', '.unpack-old'), { recursive: true });
    const result = await ensureCurrentNode({
      userDataDir,
      baseUrl: site.baseUrl,
      allowHttp: true,
      platform: 'darwin',
      arch: 'arm64',
      findNode: () => null,
      onStep: (text) => steps.push(text),
      onLog: (text) => logs.push(text),
    });
    const expected = path.join(userDataDir, 'node', site.version, 'bin', 'node');
    assert.equal(result.nodeBin, expected);
    assert.equal(result.version, '99.12.3');
    assert.equal(result.tz, '2026f');
    assert.equal(result.downloaded, true);
    assert.equal(result.current, true);
    assert.equal(result.error, null);
    assert.equal(fs.existsSync(expected), true);
    assert.deepEqual(fs.readdirSync(path.join(userDataDir, 'node')), [site.version]);
    assert.ok(steps.some((text) => text.includes('%')));
    assert.ok(steps.includes('Unpacking the newest Node.js…'));
    assert.ok(logs.some((line) => line.includes('Downloading')));
    assert.ok(site.requests.includes(`/${site.version}/${site.name}.tar.gz`));
    assert.ok(site.requests.includes(`/${site.version}/SHASUMS256.txt`));
    assert.ok(site.requests.includes('/index.json'));
  } finally {
    await site.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(site.dir, { recursive: true, force: true });
  }
});

test('an old LIFE_OS_NODE choice gives way to a current Node already on disk', async () => {
  const userDataDir = tempDir('lifeos-node-user-');
  try {
    const result = await ensureCurrentNode({
      userDataDir,
      baseUrl: 'https://not-used.test',
      findNode: (options) => (options.ignoreOverride ? '/managed/node' : '/override/node'),
      probeNode: (file) => ({
        file,
        version: file === '/managed/node' ? '26.15.1' : '22.11.0',
        tz: file === '/managed/node' ? '2026e' : '2025c',
      }),
    });
    assert.equal(result.nodeBin, '/managed/node');
    assert.equal(result.version, '26.15.1');
    assert.equal(result.tz, '2026e');
    assert.equal(result.downloaded, false);
    assert.equal(result.current, true);
    assert.equal(result.error, null);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('a bad checksum keeps the old Node and removes the bad download', async () => {
  const site = await startFakeNodeSite({ tamper: true });
  const userDataDir = tempDir('lifeos-node-user-');
  try {
    const result = await ensureCurrentNode({
      userDataDir,
      baseUrl: site.baseUrl,
      allowHttp: true,
      platform: 'darwin',
      arch: 'arm64',
      findNode: () => '/old/node',
      probeNode: () => ({ file: '/old/node', version: '22.11.0', tz: '2025c' }),
    });
    assert.equal(result.nodeBin, '/old/node');
    assert.equal(result.version, '22.11.0');
    assert.equal(result.tz, '2025c');
    assert.equal(result.downloaded, false);
    assert.equal(result.current, false);
    assert.match(result.error, /checksum/i);
    assert.equal(fs.existsSync(path.join(userDataDir, 'node', site.version)), false);
    const left = fs.existsSync(path.join(userDataDir, 'node'))
      ? fs.readdirSync(path.join(userDataDir, 'node'))
      : [];
    assert.deepEqual(left, []);
  } finally {
    await site.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(site.dir, { recursive: true, force: true });
  }
});

test('with no Node at all and no download, Life OS gets no Node back', async () => {
  const userDataDir = tempDir('lifeos-node-user-');
  try {
    const result = await ensureCurrentNode({
      userDataDir,
      baseUrl: 'http://127.0.0.1:1',
      allowHttp: true,
      platform: 'darwin',
      arch: 'arm64',
      findNode: () => null,
      probeNode: () => null,
    });
    assert.equal(result.nodeBin, null);
    assert.equal(result.current, false);
    assert.equal(result.downloaded, false);
    assert.ok(result.error);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('findNode looks in the Life OS Node folder it keeps', () => {
  const userDataDir = tempDir('lifeos-node-user-');
  const saved = process.env.LIFE_OS_NODE;
  try {
    delete process.env.LIFE_OS_NODE;
    const managedDir = path.join(userDataDir, 'node');
    const binDir = path.join(managedDir, 'v99.99.99', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fake = path.join(binDir, 'node');
    fs.writeFileSync(fake, '#!/bin/sh\necho "99.99.99 9999z"\n');
    fs.chmodSync(fake, 0o755);
    assert.equal(findNode({ managedDir }), fake);
  } finally {
    if (saved === undefined) delete process.env.LIFE_OS_NODE;
    else process.env.LIFE_OS_NODE = saved;
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
