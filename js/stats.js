// Pure stats helpers (no DOM), shared by the page and the tests.

export const isEnded = (war) => war.state === 'warEnded';

/** The newest `n` finished wars, oldest first. */
export const recentWars = (wars, n) => wars.filter(isEnded).sort((a, b) => a.id.localeCompare(b.id)).slice(-n);

/**
 * The newest war is past its end time but its final result is not saved yet. The API only has the current war, so a
 * new war started now would replace it and its last attacks would be lost.
 */
export function needsFinalCheck(wars, now = Date.now()) {
  const newest = [...wars].sort((a, b) => b.id.localeCompare(a.id))[0];
  return !!newest && !isEnded(newest) && !!newest.endTime && Date.parse(newest.endTime) <= now;
}

/** Percent rounded to `decimals` places that only reads 100 when it really is 100 (99.96 stays 99.9 or 99.96, never 100). */
export const roundPct = (n, decimals = 0) => {
  if (n >= 100) return 100;
  const f = 10 ** decimals;
  return Math.min((100 * f - 1) / f, Math.round(n * f) / f);
};

const SUMS = ['wars', 'available', 'used', 'stars', 'destruction', 'threeStars'];

/**
 * Per-player stats over ended wars only (a war in progress cannot have "missed" attacks yet).
 * `base` is an optional rollup ({ wars, players }, see buildRollup) of older wars that are not loaded one by one:
 * its totals are added first, so the numbers are the same as if every war were loaded.
 */
export function computePlayerStats(wars, base = null) {
  const ended = wars.filter(isEnded);
  const byTag = new Map();
  for (const [tag, r] of Object.entries(base?.players ?? {})) byTag.set(tag, { tag, ...r });
  for (const war of ended) {
    for (const m of war.clan.members) {
      const p = byTag.get(m.tag) ?? {
        tag: m.tag, name: m.name, townhallLevel: m.townhallLevel,
        wars: 0, available: 0, used: 0, stars: 0, destruction: 0, threeStars: 0,
      };
      // wars are processed oldest first below, so the last write is the latest name and TH
      p.name = m.name;
      p.townhallLevel = m.townhallLevel;
      p.wars += 1;
      p.available += war.attacksPerMember;
      p.used += m.attacks.length;
      for (const a of m.attacks) {
        p.stars += a.stars;
        p.destruction += a.destructionPercentage;
        if (a.stars === 3) p.threeStars += 1;
      }
      byTag.set(m.tag, p);
    }
  }
  const totalWars = ended.length + (base?.wars ?? 0);
  return [...byTag.values()].map((p) => ({
    ...p,
    totalWars,
    missed: p.available - p.used,
    reliability: p.available ? p.used / p.available : 0,
    avgStars: p.used ? p.stars / p.used : 0,
    avgDestruction: p.used ? p.destruction / p.used : 0,
    threeStarRate: p.used ? p.threeStars / p.used : 0,
  }));
}

/** Oldest first in, so the latest war wins for name and town hall. */
export function statsFromWars(wars, base = null) {
  return computePlayerStats([...wars].sort((a, b) => a.id.localeCompare(b.id)), base);
}

/**
 * Totals per player for every ended war except the newest `keep`, so the page only has to load the newest
 * ones one by one (data/rollup.json, written by the hourly fetch). Add it back with computePlayerStats(recent, rollup).
 */
export function buildRollup(wars, keep) {
  const ended = wars.filter(isEnded).sort((a, b) => b.id.localeCompare(a.id));
  const older = ended.slice(keep);
  const players = {};
  for (const p of statsFromWars(older)) {
    players[p.tag] = { name: p.name, townhallLevel: p.townhallLevel, ...Object.fromEntries(SUMS.map((k) => [k, p[k]])) };
  }
  return { keep, wars: older.length, players };
}

/**
 * A current member who has not been in a finished war yet has no row in the totals. Add an empty one, so a new
 * player is listed (with nothing to show yet) instead of missing from the table.
 * Rows of current members also take their town hall from the member list, so an upgrade shows before their next
 * war ends (a war keeps the town hall a player had when it started). Players who left keep their last war's.
 */
export function withNewMembers(stats, members) {
  const th = new Map(members.map((m) => [m.tag, m.townHallLevel]));
  stats = stats.map((r) => (th.get(r.tag) ? { ...r, townhallLevel: th.get(r.tag) } : r));
  const seen = new Set(stats.map((r) => r.tag));
  const totalWars = stats[0]?.totalWars ?? 0;
  const fresh = members.filter((m) => !seen.has(m.tag)).map((m) => ({
    tag: m.tag, name: m.name, townhallLevel: m.townHallLevel,
    wars: 0, available: 0, used: 0, stars: 0, destruction: 0, threeStars: 0,
    totalWars, missed: 0, reliability: 0, avgStars: 0, avgDestruction: 0, threeStarRate: 0,
  }));
  return [...stats, ...fresh];
}

/** Quick filters for the Stats table. Friendly labels: who used every attack, and who missed some. */
export const PLAYER_FILTERS = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'full', label: 'Used all attacks', test: (r) => r.available > 0 && r.missed === 0 },
  { key: 'missed', label: 'Missed some', test: (r) => r.missed > 0 },
];

export function filterStats(rows, key) {
  const f = PLAYER_FILTERS.find((x) => x.key === key) ?? PLAYER_FILTERS[0];
  return rows.filter(f.test);
}

export function sortStats(rows, key, dir = 'desc') {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    const cmp = typeof x === 'string' ? x.localeCompare(y) : x - y;
    // Ties: on average stars, the better average destruction first; then higher town hall first (not when
    // sorting by player), then heroes (% of max level, not when sorting by player); then by name
    const dest = key === 'avgStars' ? (b.avgDestruction ?? 0) - (a.avgDestruction ?? 0) : 0;
    const th = key === 'name' || key === 'townhallLevel' ? 0 : (b.townhallLevel ?? 0) - (a.townhallLevel ?? 0);
    const hero = key === 'name' ? 0 : (b.heroPct ?? 0) - (a.heroPct ?? 0);
    return cmp * sign || dest || th || hero || a.name.localeCompare(b.name);
  });
}

/**
 * New stars per attack, as the game counts them: an attack only earns the stars that beat the best earlier
 * attack (by order) on the same base. Our attacks only. Returns a Map from attack order to new stars.
 */
export function newStarsByOrder(war) {
  const attacks = war.clan.members.flatMap((m) => m.attacks).sort((a, b) => a.order - b.order);
  const best = new Map();
  const out = new Map();
  for (const a of attacks) {
    const before = best.get(a.defenderTag) ?? 0;
    out.set(a.order, Math.max(0, a.stars - before));
    best.set(a.defenderTag, Math.max(before, a.stars));
  }
  return out;
}

export function starsText(n) {
  return '★'.repeat(n) + '☆'.repeat(Math.max(0, 3 - n));
}

/** Clash of Clans rule: more stars wins, then higher destruction, otherwise a draw. */
function resultOf(ourStars, theirStars, ourDestruction, theirDestruction) {
  if (ourStars !== theirStars) return ourStars > theirStars ? 'win' : 'loss';
  if (ourDestruction !== theirDestruction) return ourDestruction > theirDestruction ? 'win' : 'loss';
  return 'draw';
}

export const warResult = (war) => resultOf(war.clan.stars, war.opponent.stars, war.clan.destructionPercentage, war.opponent.destructionPercentage);

/** The same, from a row of data/index.json (no need to load the whole war). */
export const summaryResult = (s) => resultOf(s.clanStars, s.opponentStars, s.clanDestruction, s.opponentDestruction);

/** Wins, losses and draws. Each item is a full war or an index row. */
export function warRecord(items) {
  const rec = { win: 0, loss: 0, draw: 0 };
  for (const w of items) rec[w.clan ? warResult(w) : summaryResult(w)] += 1;
  return rec;
}

/** One status per war, oldest first: 'full' (all attacks), 'part', 'none', or 'out' (not in the roster). */
export function playerForm(endedWarsOldestFirst, tag) {
  return endedWarsOldestFirst.map((w) => {
    const m = w.clan.members.find((x) => x.tag === tag);
    if (!m) return 'out';
    const n = m.attacks.length;
    return n >= w.attacksPerMember ? 'full' : n > 0 ? 'part' : 'none';
  });
}

/**
 * How the enemy did against one of our bases, from the war member's `defense` (their best attack on it).
 * kind 'unknown': the war was saved before this was kept (no `defense` field); 'none': nobody (or no recorded attack)
 * got to it, `attacked` says whether the enemy attacked at all; 'hit': `stars` and `destruction` of their best attack.
 */
export function defenseInfo(m) {
  if (m.defense === undefined) return { kind: 'unknown' };
  if (!m.defense) return { kind: 'none', attacked: (m.opponentAttacks ?? 0) > 0 };
  return { kind: 'hit', stars: m.defense.stars, destruction: m.defense.destructionPercentage };
}

/**
 * A guess at each base's best enemy attack for a war saved before `defense` was kept (local trying only). The total is
 * exact: the enemy's stars (`war.opponent.stars`) over the bases they attacked (`opponentAttacks` > 0). Which bases held is
 * a guess: bases attacked the fewest times lose a star first. `known` is { tag: stars } for bases we remember.
 * Returns a Map tag -> { stars, destructionPercentage } | null (null: not attacked).
 */
export function estimateDefense(war, known = {}) {
  const attacked = war.clan.members.filter((m) => (m.opponentAttacks ?? 0) > 0);
  const stars = new Map(attacked.map((m) => [m.tag, known[m.tag] ?? 3]));
  // stars already taken off by `known` count towards the missing total
  let missing = attacked.length * 3 - (war.opponent.stars ?? 0) - attacked.reduce((n, m) => n + (3 - stars.get(m.tag)), 0);
  const order = attacked.filter((m) => !(m.tag in known)).sort((a, b) => a.opponentAttacks - b.opponentAttacks || b.mapPosition - a.mapPosition);
  while (missing > 0 && order.some((m) => stars.get(m.tag) > 0)) {
    for (const m of order) {
      if (missing > 0 && stars.get(m.tag) > 0) { stars.set(m.tag, stars.get(m.tag) - 1); missing -= 1; }
    }
  }
  return new Map(war.clan.members.map((m) => {
    const s = stars.get(m.tag);
    return [m.tag, s === undefined ? null : { stars: s, destructionPercentage: s === 3 ? 100 : [38, 56, 83][s] }];
  }));
}

/**
 * Was the saved plan followed? `plan` is { tags } saved while the war (or league round) was in preparation, `members`
 * the war roster that played. followed = suggested players who are in the roster; added = roster players who were not
 * suggested; left = suggested players who are not in it. Null when there is no plan.
 */
export function planCheck(plan, members) {
  if (!plan?.tags?.length) return null;
  const played = new Set(members.map((m) => m.tag));
  const planned = new Set(plan.tags);
  return {
    followed: plan.tags.filter((t) => played.has(t)).length,
    left: plan.tags.filter((t) => !played.has(t)), // suggested but not in the roster
    total: plan.tags.length,
    added: members.filter((m) => !planned.has(m.tag)).map((m) => ({ tag: m.tag, name: m.name })),
  };
}
