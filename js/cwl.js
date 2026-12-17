// Clan War League helpers (no DOM), shared by the page and the tests.
// A season is 7 one-day rounds. Each round we field a lineup (15 players) and every player in it has one attack.
// A player's league medal share depends on the stars they earn over the whole season (config: cwlFullStars).

export const CWL_ROUNDS = 7;

/**
 * Season progress per player, from a saved season (data/cwl/<season>.json).
 * rows: everyone registered in the game or seen in a round lineup, best first.
 *   rounds  rounds they were in the lineup      stars   total stars       left  stars still needed
 *   done    reached `fullStars`                 due     in a running round's lineup and not attacked yet
 */
export function cwlProgress(season, fullStars = 8) {
  const rounds = season?.rounds ?? [];
  const players = new Map();
  const get = (tag, name, townHallLevel) => {
    if (!players.has(tag)) players.set(tag, { tag, name, townHallLevel, rounds: 0, attacks: 0, stars: 0, due: false });
    return players.get(tag);
  };
  for (const m of season?.roster ?? []) get(m.tag, m.name, m.townHallLevel);
  for (const r of rounds) {
    for (const m of r.clan.members) {
      const p = get(m.tag, m.name, m.townhallLevel);
      p.rounds += 1;
      p.attacks += m.attacks.length;
      p.stars += m.attacks.reduce((n, a) => n + a.stars, 0);
      if (r.state !== 'warEnded' && m.attacks.length === 0) p.due = true;
    }
  }
  const rows = [...players.values()]
    .map((p) => ({ ...p, left: Math.max(0, fullStars - p.stars), done: p.stars >= fullStars }))
    .sort((a, b) => b.stars - a.stars || b.rounds - a.rounds || (b.townHallLevel ?? 0) - (a.townHallLevel ?? 0) || a.name.localeCompare(b.name));
  const roundsDone = rounds.filter((r) => r.state === 'warEnded').length;
  return {
    rows, fullStars, roundsDone, roundsTotal: CWL_ROUNDS,
    current: rounds.find((r) => r.state !== 'warEnded') ?? null, // the round being prepared or fought
    finished: roundsDone >= CWL_ROUNDS || season?.state === 'ended',
  };
}
