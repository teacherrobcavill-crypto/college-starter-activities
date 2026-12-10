import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, '.cf-assets');
const PUBLIC_DIR = path.join(ROOT, 'public');
const LIB_DIR = path.join(ROOT, 'lib');

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT_DIR, 'lib'), { recursive: true });

for (const entry of fs.readdirSync(PUBLIC_DIR, { withFileTypes: true })) {
  if (entry.isFile()) {
    fs.copyFileSync(path.join(PUBLIC_DIR, entry.name), path.join(OUT_DIR, entry.name));
  }
}

for (const entry of fs.readdirSync(LIB_DIR, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.mjs') && entry.name !== 'sqlite-store.mjs') {
    fs.copyFileSync(path.join(LIB_DIR, entry.name), path.join(OUT_DIR, 'lib', entry.name));
  }
}

console.log(`Prepared Cloudflare static assets in ${OUT_DIR}`);
