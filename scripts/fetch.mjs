// Fetch the current war and clan members from the Clash of Clans API
// (through the RoyaleAPI proxy) and save JSON snapshots under data/.
//
// Usage: COC_API_KEY=... node scripts/fetch.mjs
// Env:   CLAN_TAG   default "#2J9R2R2PP"
//        COC_API_BASE default "https://cocproxy.royaleapi.dev/v1"
//        REFRESH_PROFILES "false" = only fetch profiles for new members (the workflow sets this)

import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRollup } from '../js/stats.js';
import { buildLineup, livePins } from '../js/lineup.js';
import { checkInList } from '../js/checkin.js';
import { CONFIG } from '../js/config.js';
import { normalizeWar, normalizeCwlWar, normalizePlayer, summarizeWar, toJson, parseCocTime } from './lib.mjs';

const DEFAULT_CLAN_TAG = '#2J9R2R2PP';
const DEFAULT_BASE = 'https://cocproxy.royaleapi.dev/v1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Pause between the starts of two API calls: about 8 a second. Supercell publishes no limit; coc.py, a well-known
// client, keeps to 10 a second per key.
export const API_GAP_MS = 125;

export function makeFetchJson({ apiKey, base = DEFAULT_BASE, fetchImpl = fetch, gapMs = API_GAP_MS }) {
  let nextAt = 0;
  return async function fetchJson(pathname) {
    const now = Date.now();
    const at = Math.max(now, nextAt); // take the next free slot, so calls made at the same time queue up
    nextAt = at + gapMs;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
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

let writes = 0; // files written so far, so run() can tell whether anything changed

/** Write a file only if the content changed. Returns true when written. */
async function writeIfChanged(file, text) {
  try {
    if ((await readFile(file, 'utf8')) === text) return false;
  } catch {}
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  writes += 1;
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
    return null;
  }
  const file = path.join(dataDir, 'wars', `${war.id}.json`);
  const existing = await readJson(file);
  if (existing?.state === 'warEnded' && war.state !== 'warEnded') {
    log(`War ${war.id} already saved as ended, keeping it.`);
    return war.id;
  }
  // The plan saved during preparation stays with the war (see saveWarPlan)
  const changed = await writeIfChanged(file, toJson(existing?.plan ? { ...war, plan: existing.plan } : war));
  log(`War ${war.id} (${war.state}): ${changed ? 'saved' : 'unchanged'}.`);
  return war.id;
}

// ---------- Lineup plan snapshots ----------
// The page works out the suggested lineup every time it loads, so afterwards there is nothing to compare the war
// against. While a war is in preparation we save the suggestion (just the player tags) next to it, using the same rules and
// the leaders' In / Out marks (`pinned` = the ones a leader set in, `out` = the clan members they set out), so the page can show whether it was followed. A war's
// roster is locked once the war is found, so the plan is saved once. League rounds get no saved plan: their In ticks last one round.

/**
 * The leaders' war marks from the Worker: `out` and `in` (the thumbs), `add` and `drop` (the lineup checkbox).
 * Best effort: without them the plan is just the rules.
 */
export function makeFetchMarks(url, fetchImpl = fetch) {
  return async function fetchMarks() {
    const res = await fetchImpl(`${url}/availability`);
    if (!res.ok) throw new Error(`marks: ${res.status}`);
    const { out = [], in: pinned = [], add = [], drop = [] } = await res.json(); // add / drop: the leaders' lineup checkbox
    return { out, in: pinned, add, drop };
  };
}

async function readAllWars(dataDir) {
  const dir = path.join(dataDir, 'wars');
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
  return (await Promise.all(files.map((f) => readJson(path.join(dir, f))))).filter(Boolean);
}

async function saveWarPlan({ dataDir, currentId, marks, now, log }) {
  if (!currentId) return;
  const file = path.join(dataDir, 'wars', `${currentId}.json`);
  const war = await readJson(file);
  const members = (await readJson(path.join(dataDir, 'members.json')))?.members ?? [];
  // A regular war's roster is locked once the war is found, so the plan is saved once, the first run that sees it
  if (war?.state !== 'preparation' || war.plan || !members.length) return;
  const wars = await readAllWars(dataDir);
  const roster = await readJson(path.join(dataDir, 'roster.json'));
  const activity = await readJson(path.join(dataDir, 'activity.json'));
  const out = new Set(marks.out.map((o) => o.tag));
  // Marks are made before the war is found, so they count for it: only marks older than the war before it are stale
  const live = (list) => new Set(livePins(list ?? [], wars.filter((w) => w.id !== war.id)).map((m) => m.tag));
  const inactive = new Set(checkInList({ members, wars, roster, activity, now: new Date(now) }).list.map((p) => p.tag));
  const { lineup } = buildLineup({
    members: members.filter((m) => !out.has(m.tag)), wars, teamSize: war.teamSize, roster, rotateAfter: 0, inactive, now,
    pinned: live(marks.in),
    added: live(marks.add), // the lineup checkbox: ticked in or unticked out by hand
    dropped: live(marks.drop),
  });
  // Players a leader ticked in by hand are not the rules' suggestion: they go in `added`, so the page shows them as added
  const plan = {
    tags: lineup.filter((p) => !p.added).map((p) => p.tag),
    pinned: lineup.filter((p) => p.pinned).map((p) => p.tag),
    added: lineup.filter((p) => p.added).map((p) => p.tag),
    out: members.filter((m) => out.has(m.tag)).map((m) => m.tag),
  };
  const changed = await writeIfChanged(file, toJson({ ...war, plan }));
  log(`War plan ${currentId}: ${lineup.length} suggested, ${changed ? 'saved' : 'unchanged'}.`);
}

/**
 * A war's final state is only seen if a run happens after it ends and before the next war replaces it.
 * If that was missed, its file still says battle day. Once its end time has passed and it is no longer
 * the current war, mark it ended using the attacks from the last check, flagged endedInferred so the
 * site can say so. A war that was only ever seen in preparation has no attacks to judge, so it is left
 * alone (the site hides it once its end time has passed).
 */
export async function finalizeStaleWars({ dataDir, currentId, now, log }) {
  const dir = path.join(dataDir, 'wars');
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json'));
  for (const f of files) {
    const file = path.join(dir, f);
    const war = await readJson(file);
    if (!war || war.id === currentId || war.state !== 'inWar') continue;
    if (!war.endTime || Date.parse(war.endTime) > now) continue;
    await writeIfChanged(file, toJson({ ...war, state: 'warEnded', endedInferred: true }));
    log(`War ${war.id} ended without a final check, marked ended from the last check.`);
  }
}

// The page loads only the newest KEEP_WARS finished wars one by one (plus any war still running). Older wars stay
// in data/wars/ and are opened on demand; their per-player totals are in data/rollup.json so the Stats table still
// covers every war. The page reads `keep` from the rollup, so this is the only place to change it.
export const KEEP_WARS = 30;

export async function rebuildIndex({ dataDir, log }) {
  const dir = path.join(dataDir, 'wars');
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).sort().reverse();
  const wars = [];
  const full = [];
  for (const f of files) {
    const war = await readJson(path.join(dir, f));
    if (!war) continue;
    wars.push(summarizeWar(war));
    full.push(war);
  }
  const changed = await writeIfChanged(path.join(dataDir, 'index.json'), toJson({ wars }));
  log(`Index: ${wars.length} war(s), ${changed ? 'updated' : 'unchanged'}.`);
  const rollup = buildRollup(full, KEEP_WARS);
  const rolled = await writeIfChanged(path.join(dataDir, 'rollup.json'), toJson(rollup));
  log(`Rollup: ${rollup.wars} older war(s), ${rolled ? 'updated' : 'unchanged'}.`);
}

// ---------- Clan War League ----------
// A league season is 7 one-day rounds. The league group (who is in it, and the war tag of each round's matches) is
// at /currentwar/leaguegroup; it is a 404 when the clan is not in a league. Each round has 4 wars, one of them ours:
// find it once, then keep refreshing just that war until it ends. Saved to data/cwl/<season>.json; the page reads
// the newest season listed in data/cwl/index.json. The game names a season 2027-01-01; older docs say 2027-01: both work.
export async function saveCwl({ fetchJson, clanTag, dataDir, log }) {
  let group;
  try {
    group = await fetchJson(`/clans/${encodeURIComponent(clanTag)}/currentwar/leaguegroup`);
  } catch (e) {
    if (/^404 /.test(e.message)) { log('CWL: no league group.'); return; }
    throw e;
  }
  if (!group?.season || !group.clans?.length) { log('CWL: no league group.'); return; }

  const file = path.join(dataDir, 'cwl', `${group.season}.json`);
  const before = await readJson(file);
  const ours = group.clans.find((c) => c.tag === clanTag);
  const rounds = [];
  for (const [i, round] of (group.rounds ?? []).entries()) {
    const tags = (round.warTags ?? []).filter((t) => t && t !== '#0'); // '#0' = round not scheduled yet
    if (!tags.length) break;
    const known = before?.rounds?.find((r) => r.round === i + 1);
    if (known?.state === 'warEnded') { rounds.push(known); continue; }
    let found = null;
    for (const warTag of known?.warTag ? [known.warTag] : tags) {
      const war = normalizeCwlWar(await fetchJson(`/clanwarleagues/wars/${encodeURIComponent(warTag)}`), clanTag);
      if (war) { found = { round: i + 1, warTag, ...war }; break; }
    }
    if (found || known) rounds.push(found ?? known);
  }
  const roster = (ours?.members ?? []).map((m) => ({ tag: m.tag, name: m.name, townHallLevel: m.townHallLevel }));
  const data = {
    season: group.season,
    state: group.state,
    clanTag,
    roster,
    clans: group.clans.map((c) => ({ tag: c.tag, name: c.name })),
    rounds,
  };
  const changed = await writeIfChanged(file, toJson(data));
  const seasons = (await readdir(path.join(dataDir, 'cwl'))).filter((f) => /^\d{4}-\d{2}(-\d{2})?\.json$/.test(f)).map((f) => f.slice(0, -5)).sort().reverse();
  await writeIfChanged(path.join(dataDir, 'cwl', 'index.json'), toJson({ seasons }));
  log(`CWL ${group.season}: ${rounds.length} round(s), ${changed ? 'saved' : 'unchanged'}.`);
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

/**
 * The member list (1 call) is read every run. Player profiles (1 call each, for hero levels) are only
 * fetched for everyone when refreshProfiles is true (the default: every fetch), and
 * otherwise only for players who are new to the list. Everyone else keeps their saved profile,
 * with name, role and town hall updated from the member list.
 */
/**
 * Who joined and left, and when. The API has no join date, so we record it ourselves from the member list:
 *   { trackingSince, players: { "#TAG": { name, stints: [{ joined, left }], th: [{ level, at }] } } }
 * `joined: null` means "already a member when tracking started". A player who leaves and comes back gets a new
 * stint. `th` is the town hall history: the first entry is the baseline (`at: null` when it was already that level
 * when tracking started, or when this field was added), then one entry per change. The file only changes when
 * someone joins, leaves, is renamed or upgrades their town hall, so it causes few commits.
 */
export function updateRoster(roster, items, nowIso) {
  const out = roster ? structuredClone(roster) : { trackingSince: nowIso, players: {} };
  const first = !roster;
  const current = new Set(items.map((m) => m.tag));
  for (const m of items) {
    const p = out.players[m.tag];
    if (!p) {
      out.players[m.tag] = { name: m.name, stints: [{ joined: first ? null : nowIso, left: null }] };
      if (m.townHallLevel) out.players[m.tag].th = [{ level: m.townHallLevel, at: first ? null : nowIso }];
    } else {
      if (p.name !== m.name) p.name = m.name;
      if (p.stints.at(-1).left) p.stints.push({ joined: nowIso, left: null });
      if (m.townHallLevel) {
        if (!p.th) p.th = [{ level: m.townHallLevel, at: null }];
        else if (p.th.at(-1).level !== m.townHallLevel) p.th.push({ level: m.townHallLevel, at: nowIso });
      }
    }
  }
  for (const [tag, p] of Object.entries(out.players)) {
    const last = p.stints.at(-1);
    if (!current.has(tag) && !last.left) last.left = nowIso;
  }
  return out;
}

// ---------- Last active ----------
// The API has no "last online", so we watch numbers that only change when someone plays, and note the time of the
// fetch where one changed. Home village trophies are left out: they also drop when others attack you offline.
// Donations going down (season reset) is not activity.
// war attacks count too: `w` is the number of war attacks they have made in the saved wars
// `c` is their Clan Capital raid attacks in the latest raid weekend, `cs` that weekend's start
const activitySig = (m, player, warAttacks = 0, raid = null) => ({
  d: m.donations ?? null, r: m.donationsReceived ?? null, b: m.builderBaseTrophies ?? null,
  x: m.expLevel ?? null, a: player?.attackWins ?? null, w: warAttacks,
  ...(raid ? { c: raid.attacks.get(m.tag) ?? 0, cs: raid.start } : {}),
});
const went = (now, before, up = true) => now != null && before != null && (up ? now > before : now !== before);

/**
 * `wars` are the saved wars. A new war attack is activity at the time we see it. Attacks from before we saw them have no
 * time of their own, so the war's start counts: they attacked at some point after it (a lower bound, never too recent).
 */
export function updateActivity(activity, items, players, nowIso, wars = [], raid = null) {
  const out = activity ? structuredClone(activity) : { players: {} };
  // When watching began: anyone first seen after it joined the clan then, and joining is activity
  const started = Object.values(out.players).map((p) => p.watchingSince).filter(Boolean).sort()[0] ?? null;
  const byTag = new Map((players ?? []).map((p) => [p.tag, p]));
  const warAttacks = new Map(); // tag -> { n: attacks made, since: start of the latest war they attacked in }
  for (const w of wars) {
    for (const m of w.clan?.members ?? []) {
      if (!m.attacks?.length) continue;
      const cur = warAttacks.get(m.tag) ?? { n: 0, since: null };
      cur.n += m.attacks.length;
      if (w.startTime && (!cur.since || w.startTime > cur.since)) cur.since = w.startTime;
      warAttacks.set(m.tag, cur);
    }
  }
  for (const m of items) {
    const war = warAttacks.get(m.tag);
    const sig = activitySig(m, byTag.get(m.tag), war?.n ?? 0, raid);
    const raided = sig.c > 0 ? raid.start : null; // attacked in the latest raid weekend: it started before they did
    const since = [war?.since, raided].filter(Boolean).sort().pop() ?? null;
    const prev = out.players[m.tag];
    if (!raid && prev?.sig?.cs != null) Object.assign(sig, { c: prev.sig.c, cs: prev.sig.cs }); // no raid data this run: keep what we had
    if (!prev) { out.players[m.tag] = { watchingSince: nowIso, lastActive: started ? nowIso : since, sig }; continue; }
    if (!prev.lastActive && started && prev.watchingSince > started) prev.lastActive = prev.watchingSince; // joined before this fix
    const p = prev.sig ?? {};
    // A new raid weekend starts counting from 0, so its first attack is a rise even when the old weekend had more
    const newRaid = sig.c != null && p.cs != null && (p.cs === sig.cs ? went(sig.c, p.c) : sig.c > 0);
    if (went(sig.d, p.d) || went(sig.r, p.r) || went(sig.b, p.b, false) || went(sig.x, p.x) || went(sig.a, p.a) || went(sig.w, p.w) || newRaid) {
      prev.lastActive = nowIso;
    } else if (since && (!prev.lastActive || since > prev.lastActive)) {
      prev.lastActive = since;
    }
    prev.sig = sig;
  }
  for (const tag of Object.keys(out.players)) if (!items.some((m) => m.tag === tag)) delete out.players[tag]; // left the clan
  return out;
}

/**
 * The latest Clan Capital raid weekend: { start, attacks: Map(tag -> raid attacks made) }, or null. Best effort, like the
 * league: raids must never break the regular fetch.
 */
export async function fetchRaid({ fetchJson, clanTag, log }) {
  try {
    const { items = [] } = await fetchJson(`/clans/${encodeURIComponent(clanTag)}/capitalraidseasons?limit=1`);
    const season = items[0];
    const start = parseCocTime(season?.startTime);
    if (!start) return null;
    return { start, attacks: new Map((season.members ?? []).map((m) => [m.tag, m.attacks ?? 0])) };
  } catch (e) {
    log(`Raids skipped: ${e.message}`);
    return null;
  }
}

async function saveActivity({ dataDir, items, players, now, log, raid = null }) {
  if (!items.length) return;
  const file = path.join(dataDir, 'activity.json');
  const next = updateActivity(await readJson(file), items, players, new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), await readAllWars(dataDir), raid);
  const changed = await writeIfChanged(file, toJson(next));
  log(`Activity: ${changed ? 'updated' : 'unchanged'}.`);
}

async function saveRoster({ dataDir, items, now, log }) {
  if (!items.length) return; // an empty list is more likely an API hiccup than everyone leaving
  const file = path.join(dataDir, 'roster.json');
  const before = await readJson(file);
  const roster = updateRoster(before, items, new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  const changed = await writeIfChanged(file, toJson(roster));
  log(`Roster: ${changed ? 'updated' : 'unchanged'}.`);
}

async function saveMembers({ fetchJson, clanTag, dataDir, log, refreshProfiles, now }) {
  const file = path.join(dataDir, 'members.json');
  const { items = [] } = await fetchJson(`/clans/${encodeURIComponent(clanTag)}/members`);
  const saved = new Map(((await readJson(file))?.members ?? []).map((m) => [m.tag, m]));

  let fetched = 0;
  const players = await mapLimit(items, 5, async (m) => {
    const kept = saved.get(m.tag);
    if (kept && !refreshProfiles) {
      return { ...kept, name: m.name, role: m.role, townHallLevel: m.townHallLevel ?? kept.townHallLevel };
    }
    fetched += 1;
    try {
      return normalizePlayer(m, await fetchJson(`/players/${encodeURIComponent(m.tag)}`));
    } catch (e) {
      log(`Player ${m.tag} skipped: ${e.message}`);
      return kept ?? normalizePlayer(m, null);
    }
  });
  const changed = await writeIfChanged(file, toJson({ members: players }));
  log(`Members: ${players.length}, ${fetched} profile(s) fetched, ${changed ? 'updated' : 'unchanged'}.`);
  await saveRoster({ dataDir, items, now, log });
  await saveActivity({ dataDir, items, players, now, log, raid: await fetchRaid({ fetchJson, clanTag, log }) });
}

export async function run({
  fetchJson, clanTag = DEFAULT_CLAN_TAG, dataDir = path.join(ROOT, 'data'), log = console.log, refreshProfiles = true,
  now = Date.now(), fetchMarks = null,
}) {
  const writesBefore = writes;
  const currentId = await saveWar({ fetchJson, clanTag, dataDir, log });
  // Mark a war whose end was missed as ended first: the plan only counts ended wars, so one still saved as battle day
  // would be left out and its attacks would not count
  await finalizeStaleWars({ dataDir, currentId, now, log });
  // Plans must never break the regular war fetch either
  const marks = await Promise.resolve(fetchMarks ? fetchMarks() : { out: [], in: [] }).catch((e) => { log(`Marks skipped: ${e.message}`); return { out: [], in: [] }; });
  try {
    await saveWarPlan({ dataDir, currentId, marks, now, log });
  } catch (e) {
    log(`War plan skipped: ${e.message}`);
  }
  await rebuildIndex({ dataDir, log });
  await saveMembers({ fetchJson, clanTag, dataDir, log, refreshProfiles, now });
  // The league must never break the regular war fetch
  try {
    await saveCwl({ fetchJson, clanTag, dataDir, log });
  } catch (e) {
    log(`CWL skipped: ${e.message}`);
  }
  // When the data last changed, for the page header (it used to ask GitHub's API, which limits anonymous callers)
  if (writes > writesBefore) await writeIfChanged(path.join(dataDir, 'meta.json'), toJson({ changedAt: new Date(now).toISOString() }));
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
    refreshProfiles: process.env.REFRESH_PROFILES !== 'false',
    fetchMarks: makeFetchMarks(process.env.AVAILABILITY_URL || CONFIG.availabilityUrl),
  }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
