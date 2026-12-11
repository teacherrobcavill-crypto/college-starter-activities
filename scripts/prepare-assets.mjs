import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, '.cf-assets');
const PUBLIC_DIR = path.join(ROOT, 'public');
const LIB_DIR = path.join(ROOT, 'lib');

const SERVER_ONLY_LIB_FILES = new Set(['sqlite-store.mjs', 'starter-api.mjs', 'starter-session.mjs']);

function copyDirRecursive(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
copyDirRecursive(PUBLIC_DIR, OUT_DIR);

fs.mkdirSync(path.join(OUT_DIR, 'lib'), { recursive: true });
for (const entry of fs.readdirSync(LIB_DIR, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.mjs') && !SERVER_ONLY_LIB_FILES.has(entry.name)) {
    fs.copyFileSync(path.join(LIB_DIR, entry.name), path.join(OUT_DIR, 'lib', entry.name));
  }
}

console.log(`Prepared Cloudflare static assets in ${OUT_DIR}`);
