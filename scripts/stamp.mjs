// Cache-busting. GitHub Pages lets browsers keep files for 10 minutes, so right after a deploy a
// phone can mix new HTML with old JS. This writes "?v=<hash>" onto every CSS/JS reference, where the
// hash covers the content of css/ and js/. Change a file, the hash changes, browsers fetch fresh copies.
//
//   node scripts/stamp.mjs           rewrite the stamps
//   node scripts/stamp.mjs --check   exit 1 if any stamp is out of date

import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAMP = /\?v=[0-9a-f]{8}/g;

async function listFiles(dir, ext) {
  const names = (await readdir(path.join(ROOT, dir))).filter((f) => f.endsWith(ext)).sort();
  return names.map((n) => `${dir}/${n}`);
}

export function stripStamps(text) {
  return text.replace(STAMP, '');
}

export function versionOf(files) {
  const h = createHash('sha256');
  for (const [name, text] of files) h.update(name + '\n' + stripStamps(text) + '\n');
  return h.digest('hex').slice(0, 8);
}

export function applyStamp(kind, text, v) {
  const clean = stripStamps(text);
  if (kind === 'html') {
    return clean.replace(/((?:href|src)="(?:css\/[\w-]+\.css|js\/app\.js))"/g, `$1?v=${v}"`);
  }
  // JS modules: from './x.js'
  return clean.replace(/(from\s+'\.\/[\w-]+\.js)'/g, `$1?v=${v}'`);
}

async function main() {
  const check = process.argv.includes('--check');
  const assets = [...(await listFiles('css', '.css')), ...(await listFiles('js', '.js'))];
  const contents = await Promise.all(assets.map(async (f) => [f, await readFile(path.join(ROOT, f), 'utf8')]));
  const v = versionOf(contents);

  const targets = [['index.html', 'html'], ...(await listFiles('js', '.js')).map((f) => [f, 'js'])];
  const stale = [];
  for (const [file, kind] of targets) {
    const abs = path.join(ROOT, file);
    const before = await readFile(abs, 'utf8');
    const after = applyStamp(kind, before, v);
    if (before !== after) {
      stale.push(file);
      if (!check) await writeFile(abs, after);
    }
  }
  if (check) {
    if (stale.length) { console.error(`Stamps out of date (${stale.join(', ')}). Run: node scripts/stamp.mjs`); process.exit(1); }
    console.log(`Stamps current (v=${v}).`);
  } else {
    console.log(stale.length ? `Stamped v=${v}: ${stale.join(', ')}` : `Already current (v=${v}).`);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
