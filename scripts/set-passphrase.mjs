// Usage: node scripts/set-passphrase.mjs "the passphrase"
// Writes the salted hash into js/config.js. Pass an empty string to turn the gate off.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassphrase } from '../js/hash.js';

const phrase = process.argv[2];
if (phrase === undefined) {
  console.error('Usage: node scripts/set-passphrase.mjs "the passphrase"');
  process.exit(1);
}
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../js/config.js');
const src = await readFile(file, 'utf8');
const salt = /passphraseSalt:\s*'([^']*)'/.exec(src)?.[1] ?? '';
const hash = phrase === '' ? '' : await hashPassphrase(phrase, salt);
await writeFile(file, src.replace(/passphraseHash:\s*'[^']*'/, `passphraseHash: '${hash}'`));
console.log(hash ? 'Passphrase set (not case sensitive).' : 'Gate turned off.');
