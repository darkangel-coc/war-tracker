// Pure stats helpers (no DOM), shared by the page and the tests.

export const isEnded = (war) => war.state === 'warEnded';

/** Percent rounded to `decimals` places that only reads 100 when it really is 100 (99.96 stays 99.9 or 99.96, never 100). */
export const roundPct = (n, decimals = 0) => {
  if (n >= 100) return 100;
  const f = 10 ** decimals;
  return Math.min((100 * f - 1) / f, Math.round(n * f) / f);
};

/** Per-player stats over ended wars only (a war in progress cannot have "missed" attacks yet). */
export function computePlayerStats(wars) {
  const ended = wars.filter(isEnded);
  const byTag = new Map();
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
  return [...byTag.values()].map((p) => ({
    ...p,
    totalWars: ended.length,
    missed: p.available - p.used,
    reliability: p.available ? p.used / p.available : 0,
    avgStars: p.used ? p.stars / p.used : 0,
    avgDestruction: p.used ? p.destruction / p.used : 0,
    threeStarRate: p.used ? p.threeStars / p.used : 0,
  }));
}

/** Oldest first in, so the latest war wins for name and town hall. */
export function statsFromWars(wars) {
  return computePlayerStats([...wars].sort((a, b) => a.id.localeCompare(b.id)));
}

export function sortStats(rows, key, dir = 'desc') {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    const cmp = typeof x === 'string' ? x.localeCompare(y) : x - y;
    // Ties: higher town hall first (not when sorting by player or town hall itself), then by name
    const th = key === 'name' || key === 'townhallLevel' ? 0 : (b.townhallLevel ?? 0) - (a.townhallLevel ?? 0);
    return cmp * sign || th || a.name.localeCompare(b.name);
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
export function warResult(war) {
  const a = war.clan.stars, b = war.opponent.stars;
  if (a !== b) return a > b ? 'win' : 'loss';
  const x = war.clan.destructionPercentage, y = war.opponent.destructionPercentage;
  if (x !== y) return x > y ? 'win' : 'loss';
  return 'draw';
}

export function warRecord(wars) {
  const rec = { win: 0, loss: 0, draw: 0 };
  for (const w of wars) rec[warResult(w)] += 1;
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
