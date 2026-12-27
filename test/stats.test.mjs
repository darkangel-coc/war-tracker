import test from 'node:test';
import assert from 'node:assert/strict';
import { defenseInfo, estimateDefense, statsFromWars, sortStats, starsText, roundPct, buildRollup, summaryResult, needsFinalCheck, recentWars } from '../js/stats.js';
import { hashPassphrase } from '../js/hash.js';

const atk = (stars, pct, order) => ({ defenderTag: '#X', stars, destructionPercentage: pct, order });
const war = (id, state, members) => ({
  id, state, attacksPerMember: 2,
  clan: { members: members.map(([tag, name, attacks]) => ({ tag, name, townhallLevel: 15, attacks })) },
});

test('stats count only ended wars', () => {
  const rows = statsFromWars([
    war('1', 'warEnded', [['#A', 'Alice', [atk(3, 100, 1), atk(2, 70, 2)]], ['#B', 'Bob', [atk(1, 40, 3)]]]),
    war('2', 'inWar', [['#A', 'Alice', []]]),
  ]);
  const a = rows.find((r) => r.tag === '#A');
  const b = rows.find((r) => r.tag === '#B');
  assert.equal(a.wars, 1);
  assert.equal(a.missed, 0);
  assert.equal(a.avgStars, 2.5);
  assert.equal(a.threeStarRate, 0.5);
  assert.equal(b.missed, 1);
  assert.equal(b.reliability, 0.5);
});

test('players with no attacks do not divide by zero', () => {
  const [p] = statsFromWars([war('1', 'warEnded', [['#A', 'Alice', []]])]);
  assert.equal(p.avgStars, 0);
  assert.equal(p.reliability, 0);
});

test('latest war supplies the name', () => {
  const rows = statsFromWars([
    war('2', 'warEnded', [['#A', 'NewName', [atk(1, 10, 1)]]]),
    war('1', 'warEnded', [['#A', 'OldName', [atk(1, 10, 1)]]]),
  ]);
  assert.equal(rows[0].name, 'NewName');
  assert.equal(rows[0].wars, 2);
});

test('sortStats and starsText', () => {
  const rows = [{ name: 'b', x: 1 }, { name: 'a', x: 2 }];
  assert.deepEqual(sortStats(rows, 'x').map((r) => r.name), ['a', 'b']);
  assert.deepEqual(sortStats(rows, 'name', 'asc').map((r) => r.name), ['a', 'b']);
  assert.equal(starsText(2), '★★☆');
});

test('passphrase hash ignores case and outer spaces', async () => {
  assert.equal(await hashPassphrase(' Hello ', 's'), await hashPassphrase('hello', 's'));
  assert.notEqual(await hashPassphrase('hello', 's'), await hashPassphrase('hello', 't'));
});

import { warResult, warRecord, playerForm } from '../js/stats.js';

const side = (stars, destruction) => ({ stars, destructionPercentage: destruction });

test('warResult: stars first, then destruction, then draw', () => {
  const w = (a, b) => ({ clan: side(...a), opponent: side(...b) });
  assert.equal(warResult(w([50, 80], [49, 99])), 'win');
  assert.equal(warResult(w([48, 90], [49, 10])), 'loss');
  assert.equal(warResult(w([50, 80.5], [50, 80.1])), 'win');
  assert.equal(warResult(w([50, 70], [50, 80])), 'loss');
  assert.equal(warResult(w([50, 80], [50, 80])), 'draw');
});

test('warRecord counts each result', () => {
  const w = (a, b) => ({ clan: side(a, 50), opponent: side(b, 50) });
  assert.deepEqual(warRecord([w(5, 1), w(5, 2), w(1, 5), w(3, 3)]), { win: 2, loss: 1, draw: 1 });
});

test('playerForm: full, part, none and out of the roster, oldest first', () => {
  const mk = (id, members) => ({ id, attacksPerMember: 2, clan: { members } });
  const m = (tag, n) => ({ tag, attacks: Array.from({ length: n }, () => ({})) });
  const wars = [mk('1', [m('#A', 2)]), mk('2', [m('#A', 1)]), mk('3', [m('#A', 0)]), mk('4', [m('#B', 2)])];
  assert.deepEqual(playerForm(wars, '#A'), ['full', 'part', 'none', 'out']);
});

test('percent only reads 100 when it is exactly 100', () => {
  assert.equal(roundPct(100), 100);
  assert.equal(roundPct(99.96), 99);
  assert.equal(roundPct(99.5), 99);
  assert.equal(roundPct(98.4), 98);
  assert.equal(roundPct(50.5), 51);
  assert.equal(roundPct(0), 0);
});

test('percent with decimals keeps them and still never reads 100 early', () => {
  assert.equal(roundPct(98.88, 2), 98.88);
  assert.equal(roundPct(98.88, 1), 98.9);
  assert.equal(roundPct(50, 1), 50);
  assert.equal(roundPct(99.996, 2), 99.99);
  assert.equal(roundPct(99.96, 1), 99.9);
  assert.equal(roundPct(100, 2), 100);
});

test('sortStats breaks town hall ties by hero level', () => {
  const rows = [
    { name: 'a', townhallLevel: 17, heroPct: 0.5 }, { name: 'b', townhallLevel: 17, heroPct: 0.9 },
    { name: 'c', townhallLevel: 18, heroPct: 0.1 },
  ];
  assert.deepEqual(sortStats(rows, 'townhallLevel').map((r) => r.name), ['c', 'b', 'a']);
  assert.deepEqual(sortStats(rows, 'townhallLevel', 'asc').map((r) => r.name), ['b', 'a', 'c']);
});

test('sortStats breaks ties by higher town hall, then name', () => {
  const rows = [
    { name: 'b', townhallLevel: 13, avgStars: 3 }, { name: 'a', townhallLevel: 13, avgStars: 3 },
    { name: 'c', townhallLevel: 19, avgStars: 3 }, { name: 'd', townhallLevel: 19, avgStars: 2 },
  ];
  assert.deepEqual(sortStats(rows, 'avgStars').map((r) => r.name), ['c', 'a', 'b', 'd']);
  assert.deepEqual(sortStats(rows, 'avgStars', 'asc').map((r) => r.name), ['d', 'c', 'a', 'b']); // ties still TH first
  assert.deepEqual(sortStats(rows, 'townhallLevel').map((r) => r.name), ['c', 'd', 'a', 'b']); // own key: name only
});

// ---------- rollup of older wars ----------
const history = () => {
  const names = { '#A': 'Alice', '#B': 'Bob', '#C': 'Cy' };
  const ids = ['1', '2', '3', '4', '5', '6'];
  return ids.map((id, i) => {
    const rows = Object.entries(names)
      .filter(([tag]) => !(tag === '#C' && i > 2)) // Cy left after war 3
      .map(([tag, name]) => [tag, i === 5 && tag === '#A' ? 'Alice 2' : name,
        Array.from({ length: (i + tag.charCodeAt(1)) % 3 }, (_, k) => atk(((i + k) % 3) + 1, 40 + i * 9 + k * 7, k + 1))]);
    return war(id, 'warEnded', rows);
  });
};

test('rollup + newest wars give the same stats as loading every war', () => {
  const wars = history();
  const all = statsFromWars(wars);
  const rollup = buildRollup(wars, 2); // wars 1-4 are rolled up, 5-6 are loaded
  assert.equal(rollup.wars, 4);
  const merged = statsFromWars(wars.filter((w) => ['5', '6'].includes(w.id)), rollup);
  const byTag = (rows) => Object.fromEntries(rows.map((r) => [r.tag, r]));
  assert.deepEqual(byTag(merged), byTag(all));
  assert.equal(merged[0].totalWars, 6);
});

test('rollup keeps players who left, and only counts ended wars', () => {
  const wars = [...history(), war('7', 'inWar', [['#A', 'Alice', []]])];
  const rollup = buildRollup(wars, 1);
  assert.equal(rollup.wars, 5);
  assert.ok(rollup.players['#C']); // Cy only played early wars
  assert.deepEqual(buildRollup(wars, 99), { keep: 99, wars: 0, players: {} }); // nothing old enough yet
});

test('war results and the record work from index rows too', () => {
  const full = (a, b, x, y) => ({ clan: { stars: a, destructionPercentage: x }, opponent: { stars: b, destructionPercentage: y } });
  const sum = (a, b, x, y) => ({ clanStars: a, opponentStars: b, clanDestruction: x, opponentDestruction: y });
  for (const args of [[74, 75, 99.68, 100], [5, 3, 50, 90], [4, 4, 80, 70], [4, 4, 60, 70], [4, 4, 70, 70]]) {
    assert.equal(summaryResult(sum(...args)), warResult(full(...args)), args.join());
  }
  assert.deepEqual(warRecord([sum(5, 3, 1, 1), sum(1, 3, 1, 1), sum(2, 2, 5, 5), full(9, 1, 0, 0)]), { win: 2, loss: 1, draw: 1 });
});

test('equal average stars: better average destruction first, then town hall', () => {
  const rows = [
    { name: 'a', townhallLevel: 19, avgStars: 2.5, avgDestruction: 80 },
    { name: 'b', townhallLevel: 13, avgStars: 2.5, avgDestruction: 90 },
    { name: 'c', townhallLevel: 15, avgStars: 2.5, avgDestruction: 80 },
    { name: 'd', townhallLevel: 19, avgStars: 3, avgDestruction: 70 },
  ];
  assert.deepEqual(sortStats(rows, 'avgStars').map((r) => r.name), ['d', 'b', 'a', 'c']);
  assert.deepEqual(sortStats(rows, 'avgStars', 'asc').map((r) => r.name), ['b', 'a', 'c', 'd']); // ties keep the same order
});

test('filterStats: used all attacks, missed some', async () => {
  const { filterStats } = await import('../js/stats.js');
  const rows = [
    { tag: '#A', available: 4, missed: 0 },
    { tag: '#B', available: 4, missed: 2 },
    { tag: '#C', available: 0, missed: 0 }, // no wars yet: not "used all"
  ];
  assert.deepEqual(filterStats(rows, 'all').map((r) => r.tag), ['#A', '#B', '#C']);
  assert.deepEqual(filterStats(rows, 'full').map((r) => r.tag), ['#A']);
  assert.deepEqual(filterStats(rows, 'missed').map((r) => r.tag), ['#B']);
  assert.equal(filterStats(rows, 'nope').length, 3);
});

test('planCheck counts suggested players who played and lists who was added', async () => {
  const { planCheck } = await import('../js/stats.js');
  assert.equal(planCheck(null, []), null);
  assert.equal(planCheck({ tags: [] }, []), null);
  const members = [{ tag: '#A', name: 'Al' }, { tag: '#C', name: 'Cy' }];
  const c = planCheck({ tags: ['#A', '#B'] }, members);
  assert.deepEqual([c.followed, c.total], [1, 2]);
  assert.deepEqual(c.added, [{ tag: '#C', name: 'Cy' }]);
  assert.deepEqual(c.left, ['#B']);
});

test('withNewMembers lists a member with no finished war yet, with empty totals', async () => {
  const { withNewMembers } = await import('../js/stats.js');
  const base = [{ tag: '#A', name: 'Ann', totalWars: 3, used: 4 }];
  const rows = withNewMembers(base, [{ tag: '#A', name: 'Ann', townHallLevel: 15 }, { tag: '#N', name: 'New', townHallLevel: 16 }]);
  assert.equal(rows.length, 2);
  const n = rows.find((r) => r.tag === '#N');
  assert.deepEqual([n.name, n.townhallLevel, n.wars, n.totalWars, n.available, n.missed], ['New', 16, 0, 3, 0, 0]);
  assert.equal(rows.find((r) => r.tag === '#A').used, 4); // existing rows are untouched
});

test('withNewMembers uses the current town hall for members, the last war one for players who left', async () => {
  const { withNewMembers } = await import('../js/stats.js');
  const base = [{ tag: '#A', name: 'Ann', townhallLevel: 17, totalWars: 3 }, { tag: '#L', name: 'Left', townhallLevel: 14, totalWars: 3 }];
  const rows = withNewMembers(base, [{ tag: '#A', name: 'Ann', townHallLevel: 18 }]);
  assert.equal(rows.find((r) => r.tag === '#A').townhallLevel, 18);
  assert.equal(rows.find((r) => r.tag === '#L').townhallLevel, 14);
  assert.equal(base[0].townhallLevel, 17); // the input is not changed
});

test('defenseInfo: unknown for old wars, none when nobody got to the base, hit with the best attack', () => {
  assert.deepEqual(defenseInfo({ opponentAttacks: 2 }), { kind: 'unknown' }); // saved before defense was kept
  assert.deepEqual(defenseInfo({ opponentAttacks: 0, defense: null }), { kind: 'none', attacked: false });
  assert.deepEqual(defenseInfo({ opponentAttacks: 1, defense: null }), { kind: 'none', attacked: true });
  assert.deepEqual(defenseInfo({ opponentAttacks: 2, defense: { stars: 3, destructionPercentage: 100 } }), { kind: 'hit', stars: 3, destruction: 100 });
});

test('estimateDefense: the total matches the enemy stars, untouched bases stay null, known bases are kept', () => {
  const m = (tag, pos, hits) => ({ tag, mapPosition: pos, opponentAttacks: hits });
  const war = { opponent: { stars: 8 }, clan: { members: [m('#A', 1, 3), m('#B', 2, 1), m('#C', 3, 2), m('#D', 4, 0)] } };
  const sum = (g) => [...g.values()].reduce((n, d) => n + (d?.stars ?? 0), 0);
  const g = estimateDefense(war);
  assert.equal(sum(g), 8); // 3 attacked bases = 9 stars, one missing
  assert.equal(g.get('#D'), null);
  assert.equal(g.get('#B').stars, 2); // attacked the fewest times: it held
  const k = estimateDefense({ ...war, opponent: { stars: 7 } }, { '#C': 2 });
  assert.equal(sum(k), 7);
  assert.equal(k.get('#C').stars, 2); // remembered, not moved
  const wiped = estimateDefense({ ...war, opponent: { stars: 9 } });
  assert.deepEqual([wiped.get('#A').stars, wiped.get('#B').stars, wiped.get('#C').stars], [3, 3, 3]);
});

test('needsFinalCheck: only when the newest war is past its end without a saved final result', () => {
  const now = Date.parse('2026-12-25T14:20:00Z');
  const war = (id, state, endTime) => ({ id, state, endTime });
  const old = war('20261222T142829', 'warEnded', '2026-12-23T14:28:29Z');
  const over = war('20261224T140802', 'inWar', '2026-12-25T14:08:02Z');
  assert.equal(needsFinalCheck([old, over], now), true);
  assert.equal(needsFinalCheck([old, { ...over, state: 'warEnded' }], now), false); // final result saved
  assert.equal(needsFinalCheck([old, { ...over, endTime: '2026-12-25T15:08:02Z' }], now), false); // still running
  assert.equal(needsFinalCheck([over, war('20261226T132529', 'preparation', '2026-12-27T13:25:29Z')], now), false); // already replaced: too late
  assert.equal(needsFinalCheck([], now), false);
});

test('recentWars: the newest finished wars only, so an old miss drops off', () => {
  const war = (n, used) => ({ id: `2026120${n}T000000`, state: 'warEnded', attacksPerMember: 2, opponent: { members: [] },
    clan: { members: [{ tag: '#A', name: 'A', townhallLevel: 15, attacks: Array.from({ length: used }, (_, i) => ({ order: i + 1, stars: 3, destructionPercentage: 100, defenderTag: `#E${i}` })) }] } });
  const wars = [war(3, 2), war(1, 0), war(2, 2), { ...war(4, 0), state: 'inWar' }];
  assert.deepEqual(recentWars(wars, 2).map((w) => w.id), ['20261202T000000', '20261203T000000']); // the running war is not counted
  assert.equal(statsFromWars(recentWars(wars, 3))[0].reliability, 4 / 6);
  assert.equal(statsFromWars(recentWars(wars, 2))[0].reliability, 1); // the miss in war 1 is gone
});
