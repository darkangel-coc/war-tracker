import test from 'node:test';
import assert from 'node:assert/strict';
import { statsFromWars, sortStats, starsText } from '../js/stats.js';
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
