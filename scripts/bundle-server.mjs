// Prepares files for the packaged Mac app:
// bundles the server and saves the repo path and commit so the app can pull updates.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await build({
  entryPoints: [path.join(root, 'server', 'index.js')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['node:sqlite'],
  outfile: path.join(root, 'desktop', 'server.bundle.cjs'),
  logLevel: 'info',
});

let commit = '';
try {
  commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
} catch {}

fs.writeFileSync(
  path.join(root, 'desktop', 'repo.json'),
  JSON.stringify({ repoRoot: root, commit }, null, 2) + '\n'
);
console.log(`Packaged app will pull updates from ${root} (built at ${commit || 'unknown commit'})`);
