import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLineup, classify, heroRatio } from '../js/lineup.js';

const atk = (stars = 2) => ({ defenderTag: '#X', stars, destructionPercentage: 70, order: 1 });
// attacks: how many of 2 attacks the player used in this war; null = not in the roster
const war = (id, rows) => ({
  id, state: 'warEnded', attacksPerMember: 2,
  clan: { members: rows.filter(([, , n]) => n !== null).map(([tag, name, n]) => ({
    tag, name, townhallLevel: 15, attacks: Array.from({ length: n }, () => atk()) })) },
});
const member = (tag, name, th, level = 80, warStars = 100) => ({
  tag, name, role: 'member', townHallLevel: th, warStars, heroes: [{ name: 'King', level, maxLevel: 100 }],
});

test('heroRatio is level over max level', () => {
  assert.equal(heroRatio([{ level: 50, maxLevel: 100 }, { level: 100, maxLevel: 100 }]), 0.75);
  assert.equal(heroRatio([]), 0);
});

test('with no finished wars, ranking is strength only', () => {
  const r = buildLineup({
    members: [member('#A', 'Low', 14), member('#B', 'High', 17), member('#C', 'Mid', 16)],
    wars: [], teamSize: 2,
  });
  assert.deepEqual(r.lineup.map((p) => p.name), ['High', 'Mid']);
  assert.deepEqual(r.bench.map((p) => p.name), ['Low']);
  assert.match(r.lineup[0].reason, /No war history yet/);
});

test('reliability beats strength when there are more members than slots', () => {
  const wars = [
    war('2', [['#S', 'StrongSkipper', 0], ['#W', 'WeakReliable', 2]]),
    war('1', [['#S', 'StrongSkipper', 0], ['#W', 'WeakReliable', 2]]),
  ];
  const r = buildLineup({ members: [member('#S', 'StrongSkipper', 19), member('#W', 'WeakReliable', 12)], wars, teamSize: 1 });
  assert.equal(r.lineup[0].name, 'WeakReliable');
  assert.match(r.lineup[0].reason, /^Reliable: 4\/4 attacks used in 2 wars/);
  assert.match(r.bench[0].reason, /0\/4 attacks used in 2 wars, so placed after/);
});

test('picked players are listed strongest first with positions', () => {
  const wars = [war('2', [['#A', 'A', 2], ['#B', 'B', 2]]), war('1', [['#A', 'A', 2], ['#B', 'B', 2]])];
  const r = buildLineup({ members: [member('#A', 'A', 14), member('#B', 'B', 18)], wars, teamSize: 2 });
  assert.deepEqual(r.lineup.map((p) => [p.position, p.name]), [[1, 'B'], [2, 'A']]);
});

test('classify tiers', () => {
  assert.equal(classify(null, 0), 'new');
  assert.equal(classify(null, 3), 'absent');
  assert.equal(classify({ wars: 1, reliability: 0 }, 3), 'limited');
  assert.equal(classify({ wars: 5, reliability: 0.9 }, 5), 'reliable');
  assert.equal(classify({ wars: 5, reliability: 0.6 }, 5), 'fine');
  assert.equal(classify({ wars: 5, reliability: 0.2 }, 5), 'shaky');
});

test('absent players fill last and the team size is capped at the member count', () => {
  const wars = [war('2', [['#A', 'A', 2], ['#B', 'B', 2]]), war('1', [['#A', 'A', 2], ['#B', 'B', 2]])];
  const members = [member('#A', 'A', 15), member('#B', 'B', 15), member('#N', 'Newbie', 19)];
  const r = buildLineup({ members, wars, teamSize: 2 });
  assert.equal(r.bench[0].name, 'Newbie');
  assert.match(r.bench[0].reason, /Not in the last 2 wars/);
  assert.equal(buildLineup({ members, wars, teamSize: 50 }).lineup.length, 3);
});

test('only the most recent window of wars counts', () => {
  const old = Array.from({ length: 8 }, (_, i) => war(`0${i}`, [['#A', 'A', 0]]));
  const recent = [war('99', [['#A', 'A', 2]]), war('98', [['#A', 'A', 2]])];
  const r = buildLineup({ members: [member('#A', 'A', 15)], wars: [...old, ...recent], teamSize: 1, window: 2 });
  assert.equal(r.lineup[0].status, 'reliable');
});
