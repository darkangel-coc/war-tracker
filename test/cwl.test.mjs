import test from 'node:test';
import assert from 'node:assert/strict';
import { cwlProgress, CWL_ROUNDS } from '../js/cwl.js';

const hit = (stars) => ({ stars, destructionPercentage: 90, order: 1, defenderTag: '#X' });
const round = (n, state, rows) => ({ round: n, state, clan: { members: rows.map(([tag, name, attacks]) => ({ tag, name, townhallLevel: 15, attacks })) } });
const season = {
  state: 'inWar',
  roster: [{ tag: '#A', name: 'Alice', townHallLevel: 15 }, { tag: '#B', name: 'Bob', townHallLevel: 14 }, { tag: '#C', name: 'Cy', townHallLevel: 16 }],
  rounds: [
    round(1, 'warEnded', [['#A', 'Alice', [hit(3)]], ['#B', 'Bob', [hit(1)]]]),
    round(2, 'warEnded', [['#A', 'Alice', [hit(3)]], ['#B', 'Bob', []]]),
    round(3, 'inWar', [['#A', 'Alice', [hit(2)]], ['#B', 'Bob', []]]),
  ],
};

test('stars, rounds and stars left per player; best first, unused roster players included', () => {
  const p = cwlProgress(season, 8);
  assert.deepEqual(p.rows.map((r) => r.tag), ['#A', '#B', '#C']);
  const [a, b, c] = p.rows;
  assert.deepEqual([a.stars, a.rounds, a.attacks, a.left, a.done], [8, 3, 3, 0, true]); // 3+3+2 reaches 8
  assert.deepEqual([b.stars, b.rounds, b.attacks, b.left, b.done], [1, 3, 1, 7, false]);
  assert.deepEqual([c.stars, c.rounds, c.left], [0, 0, 8]); // registered, not played yet
});

test('a player in a running round who has not attacked is due; ended rounds never count', () => {
  const p = cwlProgress(season, 8);
  const by = Object.fromEntries(p.rows.map((r) => [r.tag, r]));
  assert.equal(by['#A'].due, false); // attacked in the running round
  assert.equal(by['#B'].due, true); // round 3 is running and Bob has not attacked (his round 2 miss is over)
  assert.equal(by['#C'].due, false);
});

test('round counts and the current round', () => {
  const p = cwlProgress(season, 8);
  assert.equal(p.roundsDone, 2);
  assert.equal(p.roundsTotal, CWL_ROUNDS);
  assert.equal(p.current.round, 3);
  assert.equal(p.finished, false);
  assert.equal(cwlProgress({ ...season, state: 'ended', rounds: season.rounds.map((r) => ({ ...r, state: 'warEnded' })) }).finished, true);
});

test('the star threshold is a setting; no season means no rows', () => {
  assert.equal(cwlProgress(season, 9).rows[0].left, 1);
  const none = cwlProgress(null);
  assert.deepEqual(none.rows, []);
  assert.equal(none.current, null);
});
