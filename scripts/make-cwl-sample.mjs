// Writes fake league data for trying the CWL pages locally (just open http://localhost:8000/#cwl on localhost):
//   test/fixtures/cwl-sample.json          the season in progress: rounds 1-2 done, round 3 being fought, round 4 in preparation
//   test/fixtures/cwl-sample-2026-12.json  a finished season (7 rounds), for the season picker on the Results tab
// Run: node scripts/make-cwl-sample.mjs. Uses the clan's saved member list for names, but the attacks are made up
// (seeded, so the files are stable).
import { readFile, writeFile } from 'node:fs/promises';

const here = (p) => new URL(p, import.meta.url);
const { members } = JSON.parse(await readFile(here('../data/members.json')));
const roster = [...members].sort((a, b) => b.townHallLevel - a.townHallLevel).slice(0, 18)
  .map((m) => ({ tag: m.tag, name: m.name, townHallLevel: m.townHallLevel }));

// Real badge URLs from the saved wars: ours for "us", and the two saved opponents' for the league opponents
const ours = JSON.parse(await readFile(here('../data/wars/20261218T150604.json')));
const theirs = [ours.opponent.badge, JSON.parse(await readFile(here('../data/wars/20261216T151505.json'))).opponent.badge];

let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const iso = (y, m, d, h) => new Date(Date.UTC(y, m, d, h)).toISOString().replace('.000Z', 'Z');

/** A plan that was mostly followed: two players swapped for others, two of the rest set in. Only the current season has plans. */
const planFor = (lineup, n) => {
  if (n < 3) return undefined;
  const spare = roster.filter((m) => !lineup.includes(m));
  const tags = [...lineup.slice(2).map((m) => m.tag), ...spare.slice(0, 2).map((m) => m.tag)];
  return { tags, pinned: lineup.slice(2, 4).map((m) => m.tag), out: [lineup[0].tag] };
};

/** One season. `stateOf(n)`: 'warEnded' | 'inWar' | 'preparation' for round n. */
function makeSeason({ id, year, month, names, count, stateOf, state }) {
  const rounds = [];
  for (let n = 1; n <= count; n++) {
    const lineup = [...roster].sort(() => rand() - 0.5).slice(0, 15).sort((a, b) => b.townHallLevel - a.townHallLevel);
    const st = stateOf(n);
    rounds.push({
      round: n,
      state: st,
      teamSize: 15,
      startTime: iso(year, month, n + 1, 8),
      endTime: iso(year, month, n + 2, 8),
      plan: planFor(lineup, n),
      opponent: { name: names[n - 1], badge: theirs[n % 2], townhalls: Array.from({ length: 15 }, () => 14 + Math.floor(rand() * 4)) },
      clan: { badge: ours.clan.badge, stars: 0, destructionPercentage: 0, members: lineup.map((m, i) => {
        const skip = (st === 'warEnded' && rand() < 0.1) || (st === 'inWar' && rand() < 0.4); // someone forgets, or has not attacked yet today
        const stars = rand() < 0.45 ? 3 : rand() < 0.6 ? 2 : rand() < 0.7 ? 1 : 0;
        const attacks = st !== 'preparation' && !skip ? [{ defenderTag: `#E${i}`, stars, destructionPercentage: Math.min(100, stars * 30 + Math.floor(rand() * 15) + (stars === 3 ? 10 : 0)), order: i + 1 }] : [];
        return { tag: m.tag, name: m.name, townhallLevel: m.townHallLevel, mapPosition: i + 1, attacks };
      }) },
    });
  }
  for (const r of rounds) { // card totals from the attacks
    const hits = r.clan.members.flatMap((m) => m.attacks);
    r.clan.stars = hits.reduce((n, a) => n + a.stars, 0);
    r.clan.destructionPercentage = hits.length ? Math.round(hits.reduce((n, a) => n + a.destructionPercentage, 0) / 15 * 100) / 100 : 0;
    r.opponent.stars = Math.max(0, r.clan.stars - 3 + Math.floor(rand() * 8));
    r.opponent.destructionPercentage = r.state === 'preparation' ? 0 : Math.round(r.clan.destructionPercentage * 90) / 100;
  }
  return { season: id, state, roster, rounds };
}

const current = makeSeason({
  id: '2027-01', year: 2027, month: 0, count: 4, state: 'preparation',
  names: ['Moonlit Raiders', 'Iron Phoenix', 'Night Owls', 'Oms Avengers'],
  stateOf: (n) => (n < 3 ? 'warEnded' : n === 3 ? 'inWar' : 'preparation'),
});
const past = makeSeason({
  id: '2026-12', year: 2026, month: 11, count: 7, state: 'ended',
  names: ['Storm Wolves', 'Dragon Keep', 'Blue Lagoon', 'Red Falcons', 'Silver Arrows', 'Pixel Pirates', 'Golden Hour'],
  stateOf: () => 'warEnded',
});
await writeFile(here('../test/fixtures/cwl-sample.json'), `${JSON.stringify(current, null, 2)}\n`);
await writeFile(here('../test/fixtures/cwl-sample-2026-12.json'), `${JSON.stringify(past, null, 2)}\n`);
console.log(`Wrote ${current.rounds.length} + ${past.rounds.length} rounds, ${roster.length} players.`);
