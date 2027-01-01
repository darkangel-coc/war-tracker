// Clan War League helpers (no DOM), shared by the page and the tests.
// A season is 7 one-day rounds. Each round we field a lineup (15 players) and every player in it has one attack.
// A player's league medal share depends on the stars they earn over the whole season (config: cwlFullStars).

export const CWL_ROUNDS = 7;

/**
 * Season progress per player, from a saved season (data/cwl/<season>.json).
 * rows: everyone registered in the game or seen in a round lineup, best first.
 *   rounds  rounds they were in the lineup      stars   total stars       left  stars still needed
 *   byRound  { [round]: { ended, attack } } for the rounds they were in the lineup (attack is null if unused)
 *   avgDestruction  average destruction % of their attacks (null before the first attack)
 *   done    reached `fullStars`                 due     in a running round's lineup and not attacked yet
 */
export function cwlProgress(season, fullStars = 8) {
  const rounds = season?.rounds ?? [];
  const players = new Map();
  const get = (tag, name, townHallLevel) => {
    if (!players.has(tag)) players.set(tag, { tag, name, townHallLevel, rounds: 0, attacks: 0, stars: 0, destruction: 0, due: false, byRound: {} });
    return players.get(tag);
  };
  for (const m of season?.roster ?? []) get(m.tag, m.name, m.townHallLevel);
  for (const r of rounds) {
    for (const m of r.clan.members) {
      const p = get(m.tag, m.name, m.townhallLevel);
      p.rounds += 1;
      p.byRound[r.round] = { ended: r.state === 'warEnded', attack: m.attacks[0] ?? null };
      p.attacks += m.attacks.length;
      p.stars += m.attacks.reduce((n, a) => n + a.stars, 0);
      p.destruction += m.attacks.reduce((n, a) => n + (a.destructionPercentage ?? 0), 0);
      if (r.state !== 'warEnded' && m.attacks.length === 0) p.due = true;
    }
  }
  const rows = [...players.values()]
    .map((p) => ({ ...p, left: Math.max(0, fullStars - p.stars), done: p.stars >= fullStars, avgDestruction: p.attacks ? p.destruction / p.attacks : null }))
    .sort((a, b) => b.stars - a.stars || b.rounds - a.rounds || (b.townHallLevel ?? 0) - (a.townHallLevel ?? 0) || a.name.localeCompare(b.name));
  const roundsDone = rounds.filter((r) => r.state === 'warEnded').length;
  return {
    rows, fullStars, roundsDone, roundList: rounds.map((r) => r.round).sort((a, b) => a - b), roundsTotal: CWL_ROUNDS,
    current: rounds.find((r) => r.state !== 'warEnded') ?? null, // the round being prepared or fought
    finished: roundsDone >= CWL_ROUNDS || season?.state === 'ended',
  };
}

export const CWL_ROUND_SIZE = 15;
const MAX_STARS = 3; // one attack per round, three stars at most
const PRIOR_ATTACKS = 2; // the regular-war performance counts like this many CWL attacks
const MISSED_PENALTY = 0.1;

/** 0..1 from stars and destruction per attack; before any attack, the regular-war number (or a neutral .5). */
function performanceOf(p, prior) {
  const own = p.attacks ? 0.5 * (p.stars / p.attacks / MAX_STARS) + 0.5 * ((p.avgDestruction ?? 0) / 100) : 0;
  return (own * p.attacks + (prior ?? 0.5) * PRIOR_ATTACKS) / (p.attacks + PRIOR_ATTACKS);
}

/**
 * Who to field in the next round so as many players as possible can reach `fullStars` over the season.
 * Pool: the roster registered in the game once the league group exists, else the `signedUp` list
 * ([{ tag, name, townHallLevel }]). Advice only: the lineup is set in the game.
 *
 * Order of picks (every pick needs a spot of `size`):
 *   0 must play    needs a hit in every remaining round to still get there
 *   1 needs stars  can still get there; those needing the most rounds first, then who has played least, then town hall
 *   2 done         already has the stars, fills spare spots
 *   3 out of reach cannot get there any more, last
 * A player in a running round who has not attacked yet counts as getting 3 stars from it (not from the round being planned). Someone who missed an
 * attack in an ended round goes after the others in their group.
 * Options pinned / away: Sets of tags the leaders ticked in or unticked. They change only that player: one ticked in joins on
 * top of the suggested `size`, one unticked leaves, and nobody else moves. So the lineup can be over or under `size`.
 * Option heroes: Map of tag -> 0..1 (hero levels as a share of max), only for the order the players are listed in.
 * Option performance: Map of tag -> 0..1 from regular wars, used until a player has CWL attacks of their own.
 *
 * After the players who must play, everyone else is ranked by a blend: half urgency (the share of the remaining
 * rounds they still need to reach the stars) and half performance (CWL stars and destruction per attack, with the
 * regular-war number counting like PRIOR_ATTACKS attacks). Strong attackers play more, but nobody is left to miss
 * the target because they were never urgent enough.
 * Returns { round, roundsRemaining, size, lineup, bench, source, outOfReach } or null when there is nothing to plan.
 */
export function planRound(season, signedUp = [], { fullStars = 8, size = CWL_ROUND_SIZE, pinned = new Set(), away = new Set(), performance = new Map(), heroes = new Map() } = {}) {
  const progress = cwlProgress(season, fullStars);
  const current = progress.current;
  let round;
  if (!season) round = 1;
  else if (progress.finished) return null;
  else if (current?.state === 'preparation') round = current.round; // lineup can still change on preparation day
  else if (current) round = current.round + 1;
  else round = progress.roundsDone + 1;
  if (round > progress.roundsTotal) return null;
  const roundsRemaining = progress.roundsTotal - round + 1;

  const registered = new Set((season?.roster ?? []).map((m) => m.tag));
  // Only the rounds before the one being planned count: being in its lineup in the game already is not an attack to expect
  const earlier = season ? { ...season, rounds: (season.rounds ?? []).filter((r) => r.round < round) } : season;
  const byTag = new Map(cwlProgress(earlier, fullStars).rows.map((r) => [r.tag, r]));
  const source = registered.size ? 'roster' : 'signup';
  const pool = registered.size
    ? [...registered].map((tag) => byTag.get(tag))
    : signedUp.map((m) => byTag.get(m.tag) ?? { tag: m.tag, name: m.name, townHallLevel: m.townHallLevel, rounds: 0, attacks: 0, stars: 0, destruction: 0, due: false, left: fullStars, done: fullStars <= 0, avgDestruction: null });
  if (!pool.length) return null;

  const rows = pool.map((p) => {
    const need = Math.max(0, fullStars - p.stars - (p.due ? MAX_STARS : 0));
    const roundsNeeded = Math.ceil(need / MAX_STARS);
    const missed = p.attacks < p.rounds - (p.due ? 1 : 0); // was in a lineup of an ended round and did not attack
    const natural = need === 0 ? 2 : roundsNeeded > roundsRemaining ? 3 : roundsNeeded === roundsRemaining ? 0 : 1;
    const isAway = away.has(p.tag);
    const urgency = natural === 1 ? roundsNeeded / roundsRemaining : 0;
    const performanceScore = performanceOf(p, performance.get(p.tag));
    const score = 0.5 * urgency + 0.5 * performanceScore - (missed ? MISSED_PENALTY : 0);
    const row = { ...p, need, roundsNeeded, missed, tier: natural, away: isAway, performance: performanceScore, score };
    return { ...row, reason: reasonFor(row, fullStars, roundsRemaining), tags: tagsFor(row, fullStars) };
  }).sort((a, b) => group(a) - group(b)
    || (group(a) === 1 ? b.score - a.score : group(a) === 0 ? b.roundsNeeded - a.roundsNeeded || a.rounds - b.rounds : a.missed - b.missed)
    || (b.townHallLevel ?? 0) - (a.townHallLevel ?? 0) || a.name.localeCompare(b.name));

  // The suggested lineup first, as if nobody had ticked anything; then the leaders' ticks, each moving only its own player
  const suggested = new Set(rows.slice(0, size).map((r) => r.tag));
  const plays = (r) => !r.away && (suggested.has(r.tag) || pinned.has(r.tag));
  const lineup = rows.filter(plays);
  // Listed like the map: town hall, then heroes. Players already in this round's lineup in the game keep the game's own order
  // (it also counts defenses, which we cannot see): they share out the places they hold in the list by map position.
  const byStrength = (a, b) => (b.townHallLevel ?? 0) - (a.townHallLevel ?? 0) || (heroes.get(b.tag) ?? 0) - (heroes.get(a.tag) ?? 0) || a.name.localeCompare(b.name);
  const position = new Map((season?.rounds?.find((r) => r.round === round)?.clan.members ?? [])
    .filter((m) => m.mapPosition != null).map((m) => [m.tag, m.mapPosition]));
  const listed = (players) => {
    const sorted = [...players].sort(byStrength);
    const inGame = sorted.filter((p) => position.has(p.tag)).sort((a, b) => position.get(a.tag) - position.get(b.tag));
    return sorted.map((p) => (position.has(p.tag) ? inGame.shift() : p));
  };
  return {
    round, roundsRemaining, size: lineup.length, source,
    lineup: listed(lineup),
    bench: listed(rows.filter((r) => !plays(r))), // same order, unticked players included
    outOfReach: rows.filter((r) => r.tier === 3 && !r.away).length,
  };
}

// Short flags for the table; the numbers (stars, rounds) have their own columns.
function tagsFor(p, fullStars) {
  const tags = [];
  if (p.tier === 0) tags.push('must play');
  if (p.tier === 3) tags.push(`can't reach ${fullStars}`);
  return tags;
}

// Sort groups: must play, the blended pool (needs stars or already has them), out of reach
const group = (r) => (r.tier === 1 || r.tier === 2 ? 1 : r.tier);

function reasonFor(p, fullStars, roundsRemaining) {
  const parts = [];
  if (p.tier === 2) parts.push(`${p.stars}★, has ${fullStars}`);
  else if (p.tier === 3) parts.push(`${p.stars}★, can't reach ${fullStars}`);
  else {
    parts.push(`${p.stars}/${fullStars}★`);
    parts.push(p.rounds ? `${p.rounds} round${p.rounds === 1 ? '' : 's'} played` : 'not played yet');
    if (p.tier === 0) parts.push(`must play${roundsRemaining > 1 ? ' every round' : ''}`);
  }
  if (p.missed) parts.push('missed an attack');
  return parts.join(' · ');
}
