// Finds Node and the Life OS repo, and pulls updates from Git.
// Pure Node (no Electron), so it can be tested on its own.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { execFile, execFileSync, spawn } = require('node:child_process');

const NODE_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const GIT_TIMEOUT = 15000;
const NPM_TIMEOUT = 240000;
const NODE_DIST_URL = 'https://nodejs.org/dist';
// Keep equal to MIN_TZ_DATA in server/clock.js. The tests check that they match.
const MIN_TZ_DATA = '2026e';
const INDEX_TIMEOUT = 30000;
const DOWNLOAD_TIMEOUT = 60000;
const TAR_TIMEOUT = 180000;
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;

function shellPath(extraDirs = []) {
  const current = (process.env.PATH || '').split(':').filter(Boolean);
  const dirs = [...extraDirs, ...NODE_DIRS, ...current].filter(Boolean);
  return dirs.filter((dir, i) => dirs.indexOf(dir) === i).join(':');
}

// extraDirs: folders to search first (for example, the folder that holds the Node binary).
function childEnv(extraDirs = []) {
  return { ...process.env, PATH: shellPath(extraDirs), GIT_TERMINAL_PROMPT: '0' };
}

function nodeDirs(nodeBin) {
  return nodeBin ? [path.dirname(nodeBin)] : [];
}

// Short async command; resolves to trimmed stdout, or null when it fails.
function runAsync(bin, args, cwd, extraDirs = []) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        cwd,
        env: childEnv(extraDirs),
        encoding: 'utf8',
        timeout: GIT_TIMEOUT,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout) => resolve(err ? null : String(stdout).trim())
    );
  });
}

// Long async command (git pull, npm). Sends each output line to onLine.
function runStream(bin, args, cwd, env, timeout, onLine) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ ok: false, tail: String((err && err.message) || err) });
      return;
    }
    let tail = '';
    const feed = (text) => {
      tail = (tail + text).slice(-1600);
      if (onLine) {
        for (const line of text.split('\n')) if (line.trim()) onLine(line.trim());
      }
    };
    if (child.stdout) child.stdout.on('data', (d) => feed(d.toString()));
    if (child.stderr) child.stderr.on('data', (d) => feed(d.toString()));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {}
    }, timeout);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok, tail });
    };
    child.on('error', (err) => {
      tail += '\n' + String((err && err.message) || err);
      finish(false);
    });
    child.on('close', (code) => finish(code === 0 && !timedOut));
  });
}

// Ask a Node binary whether it can run the Life OS server. Built-in SQLite
// works without a flag from Node 22.13. Also read its version and time zone
// data version, so the newest working Node can be picked.
function probeNode(file) {
  try {
    const out = execFileSync(
      file,
      [
        '-e',
        "try{require('node:sqlite');const v=process.versions;process.stdout.write(v.node+' '+(v.tz||''))}catch{process.exit(1)}",
      ],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    if (!out) return null;
    const [version, tz] = out.split(' ');
    return { file, version, tz: tz || '' };
  } catch {
    return null;
  }
}

function compareVersions(a, b) {
  const left = String(a || '').replace(/^v/i, '').split('.').map(Number);
  const right = String(b || '').replace(/^v/i, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = left[i] || 0;
    const y = right[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function tzRank(value) {
  const match = /^(\d{4})([a-z]+)$/i.exec(String(value || '').trim());
  if (!match) return -1;
  let letters = 0;
  for (const ch of match[2].toLowerCase()) letters = letters * 26 + (ch.charCodeAt(0) - 96);
  return Number(match[1]) * 100000 + letters;
}

function findNode(options = {}) {
  const home = os.homedir();
  const override = process.env.LIFE_OS_NODE;
  const candidates = [];
  const managedDir = options && options.managedDir;
  if (managedDir) {
    try {
      const versions = fs
        .readdirSync(managedDir)
        .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions) {
        candidates.push(path.join(managedDir, version, 'bin', 'node'));
      }
    } catch {}
  }
  candidates.push(
    override,
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/opt/homebrew/opt/node/bin/node',
    path.join(home, '.volta', 'bin', 'node'),
    path.join(home, '.local', 'bin', 'node')
  );
  try {
    const nvm = path.join(home, '.nvm', 'versions', 'node');
    const versions = fs.readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) candidates.push(path.join(nvm, v, 'bin', 'node'));
  } catch {}
  let best = null;
  const seen = new Set();
  for (const file of candidates) {
    if (!file || !fs.existsSync(file)) continue;
    let real = file;
    try {
      real = fs.realpathSync(file);
    } catch {}
    if (seen.has(real)) continue;
    seen.add(real);
    const info = probeNode(file);
    if (!info) continue;
    // An explicit LIFE_OS_NODE choice wins when it works. Callers can ask to
    // look for another Node that already has current time zone data.
    if (file === override && !(options && options.ignoreOverride)) return file;
    // Otherwise pick the newest time zone data first, then the newest Node.
    const tzDiff = best ? tzRank(info.tz) - tzRank(best.tz) : 1;
    if (!best || tzDiff > 0 || (tzDiff === 0 && compareVersions(info.version, best.version) > 0)) {
      best = info;
    }
  }
  return best ? best.file : null;
}

// ---------- automatic Node.js download ----------

// GET a small text file (the version list or the checksum list).
function getText(url, options = {}) {
  const { allowHttp = false, redirects = 5 } = options;
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      reject(new Error('The Node.js link is not valid.'));
      return;
    }
    if (target.protocol !== 'https:' && !(allowHttp && target.protocol === 'http:')) {
      reject(new Error('The Node.js link is not secure.'));
      return;
    }
    const client = target.protocol === 'http:' ? http : https;
    const req = client.get(target, { headers: { 'User-Agent': 'Life-OS' } }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) {
          reject(new Error('nodejs.org redirected too many times.'));
          return;
        }
        let next;
        try {
          next = new URL(res.headers.location, target).toString();
        } catch {
          reject(new Error('nodejs.org sent a bad link.'));
          return;
        }
        getText(next, { allowHttp, redirects: redirects - 1 }).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error(`nodejs.org answered with code ${status}.`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_TEXT_BYTES) {
          req.destroy();
          reject(new Error('nodejs.org sent a reply that is too large.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.setTimeout(INDEX_TIMEOUT, () => req.destroy(new Error('nodejs.org took too long to answer.')));
    req.on('error', reject);
  });
}

// Save a file from nodejs.org to disk. Reports download percent now and then.
function downloadFile(url, dest, options = {}) {
  const { allowHttp = false, redirects = 5, onProgress } = options;
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      reject(new Error('The Node.js download link is not valid.'));
      return;
    }
    if (target.protocol !== 'https:' && !(allowHttp && target.protocol === 'http:')) {
      reject(new Error('The Node.js download link is not secure.'));
      return;
    }
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        fs.unlinkSync(dest);
      } catch {}
      reject(err);
    };
    const client = target.protocol === 'http:' ? http : https;
    const req = client.get(target, { headers: { 'User-Agent': 'Life-OS' } }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) {
          fail(new Error('nodejs.org redirected too many times.'));
          return;
        }
        let next;
        try {
          next = new URL(res.headers.location, target).toString();
        } catch {
          fail(new Error('nodejs.org sent a bad link.'));
          return;
        }
        settled = true;
        downloadFile(next, dest, { allowHttp, redirects: redirects - 1, onProgress }).then(
          resolve,
          reject
        );
        return;
      }
      if (status !== 200) {
        res.resume();
        fail(new Error(`nodejs.org answered with code ${status}.`));
        return;
      }
      const total = Number(res.headers['content-length'] || 0);
      let received = 0;
      let nextReport = 10;
      const out = fs.createWriteStream(dest);
      const abort = (err) => {
        try {
          req.destroy();
        } catch {}
        try {
          res.destroy();
        } catch {}
        try {
          out.destroy();
        } catch {}
        fail(err);
      };
      res.on('data', (chunk) => {
        received += chunk.length;
        if (received > MAX_DOWNLOAD_BYTES) {
          abort(new Error('The Node.js download is too large.'));
          return;
        }
        if (total > 0 && onProgress) {
          const pct = Math.min(100, Math.floor((received / total) * 100));
          if (pct >= nextReport) {
            nextReport = pct + 10;
            onProgress(pct);
          }
        }
      });
      res.on('error', abort);
      res.on('aborted', () => abort(new Error('The Node.js download stopped early.')));
      out.on('error', abort);
      out.on('finish', () => {
        if (settled) return;
        settled = true;
        resolve({ bytes: received });
      });
      res.pipe(out);
    });
    req.setTimeout(DOWNLOAD_TIMEOUT, () => req.destroy(new Error('The Node.js download took too long.')));
    req.on('error', fail);
  });
}

function latestLtsFrom(index) {
  let best = null;
  for (const entry of Array.isArray(index) ? index : []) {
    if (!entry || typeof entry.version !== 'string' || !entry.lts) continue;
    if (!/^v\d+\.\d+\.\d+$/.test(entry.version)) continue;
    if (!best || compareVersions(entry.version, best.version) > 0) best = entry;
  }
  return best;
}

async function fetchLatestLts(baseUrl = NODE_DIST_URL, options = {}) {
  const text = await getText(`${String(baseUrl).replace(/\/+$/, '')}/index.json`, options);
  let index;
  try {
    index = JSON.parse(text);
  } catch {
    throw new Error('nodejs.org sent a version list Life OS could not read.');
  }
  const best = latestLtsFrom(index);
  if (!best) throw new Error('nodejs.org has no LTS version listed.');
  return best;
}

// File name and index.json key for the Node.js tarball on this system.
function nodeTarball(platform, arch, version) {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    return { key: `osx-${arch}-tar`, name: `node-${version}-darwin-${arch}.tar.gz` };
  }
  if (platform === 'linux' && (arch === 'arm64' || arch === 'x64')) {
    return { key: `linux-${arch}`, name: `node-${version}-linux-${arch}.tar.gz` };
  }
  return null;
}

function shasumFor(text, name) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (match && (match[2] === name || match[2].endsWith('/' + name))) return match[1].toLowerCase();
  }
  return '';
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function extractArchive(archive, dest) {
  return new Promise((resolve, reject) => {
    execFile(
      'tar',
      ['-xzf', archive, '-C', dest, '--strip-components=1'],
      { timeout: TAR_TIMEOUT, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || '').trim().split('\n').slice(-1)[0];
          reject(new Error(`Life OS could not unpack Node.js.${detail ? ` ${detail}` : ''}`));
          return;
        }
        resolve();
      }
    );
  });
}

function cleanupOldNodes(managedDir, keepVersion) {
  try {
    for (const name of fs.readdirSync(managedDir)) {
      if (name === keepVersion || name.startsWith('.')) continue;
      if (/^v\d+\.\d+\.\d+$/.test(name)) {
        fs.rmSync(path.join(managedDir, name), { recursive: true, force: true });
      }
    }
  } catch {}
}

// Remove partial downloads and unpack folders left by a stopped copy.
function cleanupStaleNodes(managedDir) {
  try {
    for (const name of fs.readdirSync(managedDir)) {
      if (name.startsWith('.')) fs.rmSync(path.join(managedDir, name), { recursive: true, force: true });
    }
  } catch {}
}

// Pick a Node that has current time zone data. When no such Node is found,
// get the newest LTS version from nodejs.org and keep it in userData/node.
// Returns { nodeBin, version, tz, downloaded, current, error }. nodeBin is
// null only when no working Node exists and the download failed too.
async function ensureCurrentNode(options = {}) {
  const userDataDir = options.userDataDir;
  if (!userDataDir) throw new Error('Life OS needs a folder to keep Node.js.');
  const managedDir = options.managedDir || path.join(userDataDir, 'node');
  const baseUrl = options.baseUrl || NODE_DIST_URL;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const allowHttp = Boolean(options.allowHttp);
  const onStep = options.onStep || (() => {});
  const onLog = options.onLog || (() => {});
  const find = options.findNode || findNode;
  const probe = options.probeNode || probeNode;
  const needRank = tzRank(MIN_TZ_DATA);

  const bestNow = (ignoreOverride = false) => {
    const file = find({ managedDir, ignoreOverride });
    return file ? probe(file) : null;
  };
  const okNode = (info) => info && tzRank(info.tz) >= needRank;
  const answer = (info, extra = {}) => ({
    nodeBin: info ? info.file : null,
    version: info ? info.version : '',
    tz: info ? info.tz : '',
    downloaded: false,
    current: okNode(info),
    error: null,
    ...extra,
  });

  const first = bestNow();
  if (okNode(first)) return answer(first);
  // An old LIFE_OS_NODE choice gives way to a current Node already on disk.
  const firstOther = bestNow(true);
  if (okNode(firstOther)) return answer(firstOther);

  let failure = null;
  let part = '';
  let tempDir = '';
  try {
    onStep('Getting the newest Node.js…');
    const lts = await fetchLatestLts(baseUrl, { allowHttp });
    const tarball = nodeTarball(platform, arch, lts.version);
    if (!tarball) throw new Error(`Life OS cannot get Node.js for ${platform} ${arch}.`);
    if (Array.isArray(lts.files) && !lts.files.includes(tarball.key)) {
      throw new Error(`Node.js ${lts.version} has no download for this Mac.`);
    }

    const finalDir = path.join(managedDir, lts.version);
    const finalBin = path.join(finalDir, 'bin', 'node');
    if (fs.existsSync(finalBin)) {
      const here = probe(finalBin);
      if (okNode(here)) {
        cleanupOldNodes(managedDir, lts.version);
        cleanupStaleNodes(managedDir);
        return answer(here);
      }
      if (here) {
        throw new Error(`Node.js ${lts.version} has old time zone data (${here.tz || 'unknown'}).`);
      }
      // A broken copy is replaced with a fresh download.
      fs.rmSync(finalDir, { recursive: true, force: true });
    }

    fs.mkdirSync(managedDir, { recursive: true });
    cleanupStaleNodes(managedDir);
    part = path.join(managedDir, `.${tarball.name}.${process.pid}.part`);
    onLog(`Downloading ${tarball.name} from nodejs.org`);
    await downloadFile(`${String(baseUrl).replace(/\/+$/, '')}/${lts.version}/${tarball.name}`, part, {
      allowHttp,
      onProgress: (pct) => onStep(`Getting the newest Node.js… ${pct}%`),
    });

    onStep('Checking the Node.js download…');
    const sums = await getText(
      `${String(baseUrl).replace(/\/+$/, '')}/${lts.version}/SHASUMS256.txt`,
      { allowHttp }
    );
    const expected = shasumFor(sums, tarball.name);
    if (!expected) throw new Error('Life OS could not find the checksum for this Node.js file.');
    const actual = await sha256File(part);
    if (actual !== expected) throw new Error('The Node.js download did not match its checksum.');

    onStep('Unpacking the newest Node.js…');
    tempDir = path.join(managedDir, `.unpack-${lts.version}-${process.pid}`);
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.mkdirSync(tempDir, { recursive: true });
    await extractArchive(part, tempDir);
    const tempBin = path.join(tempDir, 'bin', 'node');
    if (!fs.existsSync(tempBin)) throw new Error('The Node.js download did not hold a working copy.');
    fs.chmodSync(tempBin, 0o755);
    const unpacked = probe(tempBin);
    if (!unpacked) throw new Error('The new Node.js could not start on this Mac.');
    if (!okNode(unpacked)) {
      throw new Error(`The newest Node.js still has old time zone data (${unpacked.tz || 'unknown'}).`);
    }
    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(tempDir, finalDir);
    tempDir = '';
    const installed = probe(finalBin) || { ...unpacked, file: finalBin };
    cleanupOldNodes(managedDir, lts.version);
    onLog(`Using Node.js ${installed.version} (time zone data ${installed.tz}) at ${finalBin}`);
    return answer(installed, { downloaded: true });
  } catch (err) {
    failure = String((err && err.message) || err);
    onLog(`Could not get the newest Node.js: ${failure}`);
  } finally {
    if (part) {
      try {
        fs.unlinkSync(part);
      } catch {}
    }
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const fallback = first || firstOther;
  if (fallback) return answer(fallback, { error: failure });
  return {
    nodeBin: null,
    version: '',
    tz: '',
    downloaded: false,
    current: false,
    error: failure,
  };
}

function isRepo(dir) {
  return (
    typeof dir === 'string' &&
    dir.length > 0 &&
    fs.existsSync(path.join(dir, 'server', 'index.js')) &&
    fs.existsSync(path.join(dir, 'package.json'))
  );
}

function readBuildInfo(resourcesPath) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(resourcesPath, 'repo.json'), 'utf8'));
    return info && typeof info === 'object' ? info : null;
  } catch {
    return null;
  }
}

function findRepoRoot({ packaged, resourcesPath, appDir }) {
  const home = os.homedir();
  const buildInfo = packaged ? readBuildInfo(resourcesPath) : null;
  const candidates = [];
  if (process.env.LIFE_OS_REPO) candidates.push(process.env.LIFE_OS_REPO);
  if (buildInfo && typeof buildInfo.repoRoot === 'string' && buildInfo.repoRoot) {
    candidates.push(buildInfo.repoRoot);
  }
  if (!packaged && appDir) candidates.push(appDir);
  candidates.push(
    path.join(home, 'Documents', 'life-os'),
    path.join(home, 'life-os'),
    path.join(home, 'Desktop', 'life-os')
  );
  return { repoRoot: candidates.find(isRepo) || null };
}

// onStep(text): short status for the window. onLine(line): command output for the log.
async function installAndBuild(repoRoot, changed, extraDirs = [], onStep, onLine) {
  const env = childEnv(extraDirs);
  const installArgs = ['install', '--no-audit', '--no-fund'];
  const steps = [];
  const needsRootInstall =
    changed.some((file) => /^package(-lock)?\.json$/.test(file)) ||
    !fs.existsSync(path.join(repoRoot, 'node_modules'));
  if (needsRootInstall) {
    steps.push({ label: 'Installing the latest files…', cwd: repoRoot, args: installArgs });
  }
  if (changed.some((file) => /^desktop\/package(-lock)?\.json$/.test(file))) {
    steps.push({ label: 'Installing the window files…', cwd: path.join(repoRoot, 'desktop'), args: installArgs });
  }
  steps.push({ label: 'Building the new version…', cwd: repoRoot, args: ['run', 'build'] });

  for (const step of steps) {
    if (onStep) onStep(step.label);
    const result = await runStream('npm', step.args, step.cwd, env, NPM_TIMEOUT, onLine);
    if (!result.ok) {
      console.warn('Update install failed. Starting the current version.');
      return false;
    }
  }
  return true;
}

// Build the app files again when they are missing (for example after a partial clone).
async function ensureBuilt(repoRoot, extraDirs, onStep, onLine) {
  const hasModules = fs.existsSync(path.join(repoRoot, 'node_modules'));
  const hasDist = fs.existsSync(path.join(repoRoot, 'dist', 'index.html'));
  if (hasModules && hasDist) return null;
  console.log('Life OS files are missing. Installing and building...');
  return (await installAndBuild(repoRoot, [], extraDirs, onStep, onLine)) ? 'updated' : 'failed';
}

// Pull the newest code from Git. Safe to skip when Git or the remote is missing.
// onChanged(files) runs when a pull changed files and they installed and built.
// Returns 'updated' (new code, or missing files rebuilt, is ready), 'current'
// (already newest), 'failed' (new code pulled but the install or build failed),
// or 'skipped' (could not check).
async function pullUpdates(repoRoot, nodeBin, options = {}) {
  const { onStep, onLine, onChanged } = options;
  if (!repoRoot) return 'skipped';
  const extra = nodeDirs(nodeBin);
  if (!(await runAsync('git', ['remote', 'get-url', 'origin'], repoRoot, extra))) {
    return (await ensureBuilt(repoRoot, extra, onStep, onLine)) || 'skipped';
  }

  const before = await runAsync('git', ['rev-parse', 'HEAD'], repoRoot, extra);
  if (!before) return (await ensureBuilt(repoRoot, extra, onStep, onLine)) || 'skipped';

  if (onStep) onStep('Checking for updates…');
  console.log('Checking for updates...');
  const pulled = await runStream('git', ['pull', '--ff-only'], repoRoot, childEnv(extra), GIT_TIMEOUT, onLine);
  if (!pulled.ok) {
    console.warn('Could not update now. Starting the current version.');
    return (await ensureBuilt(repoRoot, extra, onStep, onLine)) || 'skipped';
  }

  const after = await runAsync('git', ['rev-parse', 'HEAD'], repoRoot, extra);
  if (!after || after === before) {
    const rebuilt = await ensureBuilt(repoRoot, extra, onStep, onLine);
    if (rebuilt) return rebuilt;
    console.log('Life OS is up to date.');
    return 'current';
  }

  console.log('New version found. Installing and building...');
  const changed = ((await runAsync('git', ['diff', '--name-only', before, after], repoRoot, extra)) || '')
    .split('\n')
    .filter(Boolean);
  if (!(await installAndBuild(repoRoot, changed, extra, onStep, onLine))) return 'failed';
  if (onChanged) onChanged(changed);
  return 'updated';
}

// Files under desktop/ that the running window loads from the repo.
const SHELL_FILES = [
  'desktop/main.cjs',
  'desktop/pages.cjs',
  'desktop/updater.cjs',
  'desktop/window-state.cjs',
  'desktop/menu.cjs',
  'desktop/preload.cjs',
  'desktop/quick-preload.cjs',
  'desktop/quick.html',
];

// True when a pull changed window files, so the app should start again to use them.
function isShellChange(files) {
  return (files || []).some((file) => SHELL_FILES.includes(file));
}

module.exports = {
  shellPath,
  childEnv,
  findNode,
  findRepoRoot,
  pullUpdates,
  isShellChange,
  ensureCurrentNode,
  MIN_TZ_DATA,
  tzRank,
  compareVersions,
  shasumFor,
  latestLtsFrom,
  nodeTarball,
};
