// Copy the zero-build PWA into www/ for Capacitor. GitHub Pages still serves the repo root.
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dest = join(root, 'www');

const entries = [
  'index.html',
  'manifest.json',
  'manifest.webmanifest',
  'sw.js',
  '.nojekyll',
  'src',
  'styles',
  'icons'
];

rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });

for (const entry of entries) {
  const from = join(root, entry);
  if (!existsSync(from)) {
    throw new Error('Missing web asset: ' + entry);
  }
  cpSync(from, join(dest, entry), { recursive: true });
}

console.log('Copied Route Assistant web assets to www/');
