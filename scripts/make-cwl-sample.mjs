// Writes fake league data to test/fixtures/cwl-sample.json for trying the CWL pages locally:
//   node scripts/make-cwl-sample.mjs, then open http://localhost:8000/?sample#cwl
// Uses the clan's saved member list for names, but the attacks are made up (seeded, so the file is stable).
import { readFile, writeFile } from 'node:fs/promises';

const { members } = JSON.parse(await readFile(new URL('../data/members.json', import.meta.url)));
const roster = [...members].sort((a, b) => b.townHallLevel - a.townHallLevel).slice(0, 18)
  .map((m) => ({ tag: m.tag, name: m.name, townHallLevel: m.townHallLevel }));

let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const rounds = [];
for (let n = 1; n <= 4; n++) {
  const lineup = [...roster].sort(() => rand() - 0.5).slice(0, 15).sort((a, b) => b.townHallLevel - a.townHallLevel);
  const ended = n < 4;
  // a plan that was mostly followed: swap a couple of players out of it
  const spare = roster.filter((m) => !lineup.includes(m));
  const plan = { tags: [...lineup.slice(rand() < 0.5 ? 2 : 0).map((m) => m.tag), ...spare.slice(0, rand() < 0.5 ? 2 : 0).map((m) => m.tag)].slice(0, 15) };
  rounds.push({
    round: n,
    plan,
    state: ended ? 'warEnded' : 'preparation',
    opponent: { name: 'Sample Rivals', townhalls: Array.from({ length: 15 }, () => 14 + Math.floor(rand() * 4)) },
    clan: { members: lineup.map((m, i) => {
      const skip = ended && rand() < 0.1; // now and then someone forgets to attack
      const stars = rand() < 0.45 ? 3 : rand() < 0.6 ? 2 : rand() < 0.7 ? 1 : 0;
      const attacks = ended && !skip ? [{ defenderTag: `#E${i}`, stars, destructionPercentage: Math.min(100, stars * 30 + Math.floor(rand() * 15) + (stars === 3 ? 10 : 0)), order: i + 1 }] : [];
      return { tag: m.tag, name: m.name, townhallLevel: m.townHallLevel, attacks };
    }) },
  });
}
await writeFile(new URL('../test/fixtures/cwl-sample.json', import.meta.url), `${JSON.stringify({ season: '2027-01', state: 'preparation', roster, rounds }, null, 2)}\n`);
console.log(`Wrote ${rounds.length} rounds, ${roster.length} players.`);
