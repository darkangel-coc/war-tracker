import test from 'node:test';
import assert from 'node:assert/strict';
import { cwlProgress, planRound, CWL_ROUNDS } from '../js/cwl.js';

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

// ---------- round planner ----------
const mk = (n, state, rows) => round(n, state, rows);
const pool = (...names) => names.map(([tag, name, th = 15]) => ({ tag, name, townHallLevel: th }));
const lineupOf = (plan) => plan.lineup.map((p) => p.tag);

test('before the league: plans round 1 from the sign-ups, strongest first, nobody rests when 15 or fewer', () => {
  const plan = planRound(null, pool(['#A', 'Alice', 14], ['#B', 'Bob', 17], ['#C', 'Cy', 16]));
  assert.equal(plan.round, 1);
  assert.equal(plan.roundsRemaining, 7);
  assert.equal(plan.source, 'signup');
  assert.deepEqual(lineupOf(plan), ['#B', '#C', '#A']);
  assert.deepEqual(plan.bench, []);
});

test('more players than spots: those who must play come first, those who already have the stars fill last', () => {
  // 7 players, 3 spots. Round 5 is next (3 rounds remain: 5, 6, 7), target 8.
  const roster = ['#A', '#B', '#C', '#D', '#E', '#F', '#G'].map((tag, i) => ({ tag, name: tag.slice(1), townHallLevel: 15 + (i % 3) }));
  const hit = (s) => [{ stars: s, destructionPercentage: 90, order: 1, defenderTag: '#X' }];
  const s = {
    state: 'inWar', roster,
    rounds: [
      mk(1, 'warEnded', [['#A', 'A', hit(3)], ['#B', 'B', hit(3)], ['#C', 'C', hit(1)]]),
      mk(2, 'warEnded', [['#A', 'A', hit(3)], ['#B', 'B', hit(2)], ['#C', 'C', hit(0)]]),
      mk(3, 'warEnded', [['#A', 'A', hit(2)], ['#C', 'C', hit(0)], ['#D', 'D', hit(0)]]),
      mk(4, 'warEnded', [['#A', 'A', hit(0)], ['#E', 'E', hit(1)]]),
    ],
  };
  const plan = planRound(s, [], { size: 3 });
  assert.equal(plan.round, 5);
  assert.equal(plan.roundsRemaining, 3);
  // A has 8 (done). B has 5 (needs 3: one round). C 1 (needs 7: three rounds = must play). D 0 (needs 8: three rounds = must play).
  // E 1 (needs 7: must play). F, G 0 (need 8: must play). Several must-play players, more than 3 spots.
  const tiers = Object.fromEntries([...plan.lineup, ...plan.bench].map((p) => [p.tag, p.tier]));
  assert.equal(tiers['#A'], 2);
  assert.equal(tiers['#B'], 1);
  assert.deepEqual(['#C', '#D', '#E', '#F', '#G'].map((t) => tiers[t]), [0, 0, 0, 0, 0]);
  assert.equal(plan.lineup.length, 3);
  assert.ok(plan.lineup.every((p) => p.tier === 0)); // the spots go to those who must play
  assert.ok(plan.bench.some((p) => p.tag === '#A') && plan.bench.some((p) => p.tag === '#B'));
  assert.match(plan.lineup[0].reason, /must play every round/);
});

test('a player who cannot reach the stars any more is last; missed attacks go after others in the group', () => {
  const roster = ['#A', '#B', '#C'].map((tag) => ({ tag, name: tag.slice(1), townHallLevel: 15 }));
  const hit = (s) => [{ stars: s, destructionPercentage: 50, order: 1, defenderTag: '#X' }];
  const s = {
    state: 'inWar', roster,
    rounds: [
      mk(1, 'warEnded', [['#A', 'A', hit(1)], ['#B', 'B', []], ['#C', 'C', hit(1)]]),
      mk(2, 'warEnded', [['#A', 'A', hit(1)], ['#B', 'B', []], ['#C', 'C', hit(1)]]),
      mk(3, 'warEnded', [['#A', 'A', hit(1)], ['#B', 'B', []], ['#C', 'C', hit(1)]]),
      mk(4, 'warEnded', [['#A', 'A', hit(1)], ['#B', 'B', []], ['#C', 'C', hit(1)]]),
      mk(5, 'warEnded', [['#A', 'A', hit(1)], ['#B', 'B', []], ['#C', 'C', hit(1)]]),
      mk(6, 'warEnded', [['#A', 'A', hit(1)], ['#B', 'B', []], ['#C', 'C', hit(1)]]),
    ],
  };
  // Round 7 is the only one left: anyone with 6 stars needs 2 more = 1 round, so they must play; B has 0 and cannot reach 8.
  const plan = planRound(s, [], { size: 15 });
  assert.equal(plan.round, 7);
  const order = [...plan.lineup, ...plan.bench].map((p) => [p.tag, p.tier]).sort();
  assert.deepEqual(order, [['#A', 0], ['#B', 3], ['#C', 0]]);
  assert.equal(plan.outOfReach, 1);
  const b = plan.lineup.find((p) => p.tag === '#B');
  assert.match(b.reason, /can't reach 8/);
  assert.match(b.reason, /missed an attack/);
});

test('which round is planned: preparation = that round, battle day = the next, season over = nothing', () => {
  const roster = [{ tag: '#A', name: 'A', townHallLevel: 15 }];
  const base = { roster, state: 'inWar' };
  assert.equal(planRound({ ...base, rounds: [mk(1, 'warEnded', [['#A', 'A', []]]), mk(2, 'preparation', [['#A', 'A', []]])] }).round, 2);
  assert.equal(planRound({ ...base, rounds: [mk(1, 'warEnded', [['#A', 'A', []]]), mk(2, 'inWar', [['#A', 'A', []]])] }).round, 3);
  assert.equal(planRound({ ...base, rounds: [mk(1, 'warEnded', [['#A', 'A', []]])] }).round, 2); // next round not scheduled yet
  const done = { ...base, state: 'ended', rounds: Array.from({ length: 7 }, (_, i) => mk(i + 1, 'warEnded', [['#A', 'A', []]])) };
  assert.equal(planRound(done), null);
  assert.equal(planRound(null, []), null); // nobody signed up
});

test('an attack still due in the running round counts as three stars when planning the next round', () => {
  const roster = [{ tag: '#A', name: 'A', townHallLevel: 15 }];
  const hit = (s) => [{ stars: s, destructionPercentage: 90, order: 1, defenderTag: '#X' }];
  const rounds = [mk(1, 'warEnded', [['#A', 'A', hit(3)]]), mk(2, 'warEnded', [['#A', 'A', hit(3)]]), mk(3, 'inWar', [['#A', 'A', []]])];
  const plan = planRound({ state: 'inWar', roster, rounds }, []);
  assert.equal(plan.round, 4);
  assert.equal(plan.lineup[0].tier, 2); // 6 stars + the 3 still to come reaches 8
});
