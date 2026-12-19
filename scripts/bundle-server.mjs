// Prepares files for the packaged Mac app:
// bundles the server and saves the repo path so the app finds its repo clone.
import { build } from 'esbuild';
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

fs.writeFileSync(
  path.join(root, 'desktop', 'repo.json'),
  JSON.stringify({ repoRoot: root }, null, 2) + '\n'
);
console.log(`Packaged app will load updates from ${root}`);
