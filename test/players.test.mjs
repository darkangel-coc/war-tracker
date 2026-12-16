import test from 'node:test';
import assert from 'node:assert/strict';
import { joinInfo, membershipText, playerWars } from '../js/players.js';

const roster = { trackingSince: '2026-12-10T00:00:00Z', players: {
  '#O': { name: 'Old', stints: [{ joined: null, left: null }] },
  '#N': { name: 'New', stints: [{ joined: '2026-12-17T05:00:00Z', left: null }] },
  '#R': { name: 'Ret', stints: [{ joined: null, left: '2026-12-12T00:00:00Z' }, { joined: '2026-12-15T00:00:00Z', left: null }] },
  '#F': { name: 'Gone', stints: [{ joined: '2026-12-11T00:00:00Z', left: '2026-12-14T00:00:00Z' }] },
} };

test('membership lines', () => {
  assert.equal(membershipText(joinInfo(roster, '#O')), 'Member since before Dec 10');
  assert.equal(membershipText(joinInfo(roster, '#N')), 'Joined Dec 17');
  assert.equal(membershipText(joinInfo(roster, '#R')), 'Back since Dec 15 (left Dec 12)');
  assert.equal(membershipText(joinInfo(roster, '#F')), 'Left the clan Dec 14');
  assert.equal(joinInfo(roster, '#X'), null);
  assert.equal(joinInfo(null, '#O'), null);
});

test('playerWars: newest first, attacks in order, targets by map position', () => {
  const w = (id, attacks) => ({
    id, attacksPerMember: 2,
    clan: { members: [{ tag: '#A', mapPosition: 3, townhallLevel: 15, attacks }] },
    opponent: { members: [{ tag: '#X', mapPosition: 1 }, { tag: '#Y', mapPosition: 2 }] },
  });
  const wars = [
    w('1', [{ order: 5, stars: 2, destructionPercentage: 80, defenderTag: '#Y' }, { order: 2, stars: 3, destructionPercentage: 100, defenderTag: '#X' }]),
    w('2', []),
    { id: '3', clan: { members: [] }, opponent: { members: [] } },
  ];
  const r = playerWars(wars, '#A');
  assert.deepEqual(r.map((x) => x.war.id), ['2', '1']);
  assert.deepEqual(r[1].attacks, [{ stars: 3, newStars: 3, destruction: 100, target: 1 }, { stars: 2, newStars: 2, destruction: 80, target: 2 }]);
});

test('new stars: only stars that beat the best earlier attack on the same base count', async () => {
  const { newStarsByOrder } = await import('../js/stats.js');
  const atk = (defenderTag, stars, order) => ({ defenderTag, stars, destructionPercentage: 50, order });
  const w = { clan: { members: [
    { tag: '#A', attacks: [atk('#X', 2, 1), atk('#Y', 3, 4)] },
    { tag: '#B', attacks: [atk('#X', 3, 2), atk('#X', 3, 3)] },
    { tag: '#C', attacks: [atk('#Y', 1, 5)] },
  ] } };
  const fresh = newStarsByOrder(w);
  assert.equal(fresh.get(1), 2); // first hit on X
  assert.equal(fresh.get(2), 1); // X was 2-starred: 1 new
  assert.equal(fresh.get(3), 0); // X already 3-starred
  assert.equal(fresh.get(4), 3); // first hit on Y
  assert.equal(fresh.get(5), 0); // weaker than the earlier 3
});
