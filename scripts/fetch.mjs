// Fetch the current war and clan members from the Clash of Clans API
// (through the RoyaleAPI proxy) and save JSON snapshots under data/.
//
// Usage: COC_API_KEY=... node scripts/fetch.mjs
// Env:   CLAN_TAG   default "#2J9R2R2PP"
//        COC_API_BASE default "https://cocproxy.royaleapi.dev/v1"

import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeWar, normalizePlayer, summarizeWar, toJson } from './lib.mjs';

const DEFAULT_CLAN_TAG = '#2J9R2R2PP';
const DEFAULT_BASE = 'https://cocproxy.royaleapi.dev/v1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function makeFetchJson({ apiKey, base = DEFAULT_BASE, fetchImpl = fetch }) {
  return async function fetchJson(pathname) {
    const res = await fetchImpl(base + pathname, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    if (res.ok) return res.json();
    const body = await res.text().catch(() => '');
    const hints = {
      400: 'bad request (check the clan tag)',
      403: 'access denied: wrong or expired key, key not allowed for the proxy IP, or the war log is private',
      404: 'not found (check the clan tag)',
      429: 'rate limited, try again later',
      503: 'API under maintenance',
    };
    throw new Error(`${res.status} ${pathname}: ${hints[res.status] ?? 'request failed'} ${body.slice(0, 200)}`);
  };
}

/** Write a file only if the content changed. Returns true when written. */
async function writeIfChanged(file, text) {
  try {
    if ((await readFile(file, 'utf8')) === text) return false;
  } catch {}
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return true;
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function saveWar({ fetchJson, clanTag, dataDir, log }) {
  const raw = await fetchJson(`/clans/${encodeURIComponent(clanTag)}/currentwar`);
  const war = normalizeWar(raw);
  if (!war) {
    log(`No war to save (state: ${raw.state}).`);
    return;
  }
  const file = path.join(dataDir, 'wars', `${war.id}.json`);
  const existing = await readJson(file);
  if (existing?.state === 'warEnded' && war.state !== 'warEnded') {
    log(`War ${war.id} already saved as ended, keeping it.`);
    return;
  }
  const changed = await writeIfChanged(file, toJson(war));
  log(`War ${war.id} (${war.state}): ${changed ? 'saved' : 'unchanged'}.`);
}

async function rebuildIndex({ dataDir, log }) {
  const dir = path.join(dataDir, 'wars');
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).sort().reverse();
  const wars = [];
  for (const f of files) {
    const war = await readJson(path.join(dir, f));
    if (war) wars.push(summarizeWar(war));
  }
  const changed = await writeIfChanged(path.join(dataDir, 'index.json'), toJson({ wars }));
  log(`Index: ${wars.length} war(s), ${changed ? 'updated' : 'unchanged'}.`);
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function saveMembers({ fetchJson, clanTag, dataDir, log }) {
  const { items = [] } = await fetchJson(`/clans/${encodeURIComponent(clanTag)}/members`);
  const players = await mapLimit(items, 5, async (m) => {
    try {
      return normalizePlayer(m, await fetchJson(`/players/${encodeURIComponent(m.tag)}`));
    } catch (e) {
      log(`Player ${m.tag} skipped: ${e.message}`);
      return normalizePlayer(m, null);
    }
  });
  const changed = await writeIfChanged(path.join(dataDir, 'members.json'), toJson({ members: players }));
  log(`Members: ${players.length}, ${changed ? 'updated' : 'unchanged'}.`);
}

export async function run({ fetchJson, clanTag = DEFAULT_CLAN_TAG, dataDir = path.join(ROOT, 'data'), log = console.log }) {
  await saveWar({ fetchJson, clanTag, dataDir, log });
  await rebuildIndex({ dataDir, log });
  await saveMembers({ fetchJson, clanTag, dataDir, log });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiKey = process.env.COC_API_KEY;
  if (!apiKey) {
    console.error('COC_API_KEY is not set.');
    process.exit(1);
  }
  run({
    fetchJson: makeFetchJson({ apiKey, base: process.env.COC_API_BASE || DEFAULT_BASE }),
    clanTag: process.env.CLAN_TAG || DEFAULT_CLAN_TAG,
  }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
