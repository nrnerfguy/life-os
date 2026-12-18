// Bundles the server and its dependencies into one file for the packaged Mac app.
import { build } from 'esbuild';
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
