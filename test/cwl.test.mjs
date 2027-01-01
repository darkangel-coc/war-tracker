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

test('rows carry short tags for the table: must play, out of reach', () => {
  const roster = ['#A', '#B', '#C'].map((tag) => ({ tag, name: tag.slice(1), townHallLevel: 15 }));
  const hit = (s) => [{ stars: s, destructionPercentage: 50, order: 1, defenderTag: '#X' }];
  const rounds = [1, 2, 3, 4, 5, 6].map((n) => round(n, 'warEnded', [['#A', 'A', hit(1)], ['#B', 'B', []], ['#C', 'C', hit(1)]]));
  const plan = planRound({ state: 'inWar', roster, rounds }, []);
  const tags = Object.fromEntries([...plan.lineup, ...plan.bench].map((p) => [p.tag, p.tags]));
  assert.deepEqual(tags['#A'], ['must play']);
  assert.deepEqual(tags['#B'], ["can't reach 8"]);
  assert.ok(plan.lineup.every((p) => typeof p.left === 'number'));
});

test('leaders ticks move only their own player: nobody is pushed out or pulled in', () => {
  const signed = ['#A', '#B', '#C', '#D'].map((tag, i) => ({ tag, name: tag.slice(1), townHallLevel: 18 - i }));
  const tags = (opts) => lineupOf(planRound(null, signed, { size: 2, ...opts })).sort();
  assert.deepEqual(tags({}), ['#A', '#B']);
  assert.deepEqual(tags({ pinned: new Set(['#D']) }), ['#A', '#B', '#D']); // joins on top
  assert.deepEqual(tags({ away: new Set(['#A']) }), ['#B']); // leaves, #C does not fill the spot
  assert.deepEqual(tags({ pinned: new Set(['#B']) }), ['#A', '#B']); // already in: no change
  assert.deepEqual(tags({ pinned: new Set(['#D']), away: new Set(['#A']) }), ['#B', '#D']); // a swap by hand
  const plan = planRound(null, signed, { size: 2, away: new Set(['#A']) });
  assert.equal(plan.size, 1);
  assert.deepEqual(plan.bench.map((p) => p.tag), ['#A', '#C', '#D']); // resting: by town hall, unticked included
  assert.ok(plan.bench[0].away);
});

test('average destruction is per attack used, null before the first attack', () => {
  const roster = [{ tag: '#A', name: 'A', townHallLevel: 15 }, { tag: '#B', name: 'B', townHallLevel: 15 }];
  const hit = (s, d) => [{ stars: s, destructionPercentage: d, order: 1, defenderTag: '#X' }];
  const s = { state: 'inWar', roster, rounds: [round(1, 'warEnded', [['#A', 'A', hit(3, 100)], ['#B', 'B', []]]), round(2, 'warEnded', [['#A', 'A', hit(2, 75)], ['#B', 'B', []]])] };
  const rows = Object.fromEntries(cwlProgress(s).rows.map((r) => [r.tag, r]));
  assert.equal(rows['#A'].avgDestruction, 87.5);
  assert.equal(rows['#B'].avgDestruction, null);
});

test('blend: with spots to spare for the weak, a strong attacker plays before a weaker one who needs more rounds', () => {
  const roster = ['#A', '#B', '#C'].map((tag) => ({ tag, name: tag.slice(1), townHallLevel: 15 }));
  const hit = (s, d) => [{ stars: s, destructionPercentage: d, order: 1, defenderTag: '#X' }];
  const s = {
    state: 'inWar', roster,
    rounds: [
      round(1, 'warEnded', [['#A', 'A', hit(3, 100)], ['#B', 'B', hit(1, 40)], ['#C', 'C', hit(1, 40)]]),
      round(2, 'warEnded', [['#A', 'A', hit(3, 100)], ['#B', 'B', hit(1, 40)], ['#C', 'C', hit(1, 40)]]),
    ],
  };
  // Round 3, five rounds left. A has 6 stars (needs 1 round), B and C have 2 (need 2 rounds). Only one spot.
  const plan = planRound(s, [], { size: 1 });
  assert.equal(plan.round, 3);
  assert.deepEqual(lineupOf(plan), ['#A']); // performance outweighs B and C being a little more urgent
});

test('blend: players who must play still come before better performers', () => {
  const roster = ['#A', '#B'].map((tag) => ({ tag, name: tag.slice(1), townHallLevel: 15 }));
  const hit = (s, d) => [{ stars: s, destructionPercentage: d, order: 1, defenderTag: '#X' }];
  const rounds = [1, 2, 3, 4].map((n) => round(n, 'warEnded', [['#A', 'A', hit(3, 100)], ['#B', 'B', hit(0, 10)]]));
  // Round 5, three rounds left: B has 0 stars and needs 3 rounds (must play); A has 12 stars and is done.
  const plan = planRound({ state: 'inWar', roster, rounds }, [], { size: 1 });
  assert.deepEqual(lineupOf(plan), ['#B']);
});

test('regular-war performance decides before anyone has attacked in the league', () => {
  const signed = pool(['#A', 'A', 15], ['#B', 'B', 15], ['#C', 'C', 15]);
  const plan = planRound(null, signed, { size: 1, performance: new Map([['#A', 0.2], ['#B', 0.9], ['#C', 0.5]]) });
  assert.deepEqual(lineupOf(plan), ['#B']);
});

test('listed by town hall, then heroes; players in the game lineup follow the game order; picks do not change', () => {
  const roster = [['#A', 19], ['#B', 19], ['#C', 19], ['#D', 18], ['#E', 18]].map(([tag, townHallLevel]) => ({ tag, name: tag.slice(1), townHallLevel }));
  const heroes = new Map([['#A', 0.5], ['#B', 0.7], ['#C', 0.9], ['#D', 0.4], ['#E', 0.8]]);
  const before = planRound(null, roster, { size: 3, heroes });
  assert.deepEqual(lineupOf(before), ['#C', '#B', '#A']);
  assert.deepEqual(before.bench.map((p) => p.tag), ['#E', '#D']);
  // In the game A is above C: they swap the places they hold, B (not in the game lineup) stays where heroes put it
  const r1 = round(1, 'preparation', [['#A', 'A', []], ['#C', 'C', []]]);
  r1.clan.members.forEach((m, i) => { m.mapPosition = i + 1; });
  const plan = planRound({ state: 'preparation', roster, rounds: [r1] }, [], { size: 3, heroes, pinned: new Set(['#A', '#B', '#C']), away: new Set(['#D', '#E']) });
  assert.deepEqual(lineupOf(plan), ['#A', '#B', '#C']);
  assert.deepEqual(lineupOf(planRound(null, roster, { size: 3 })).sort(), lineupOf(before).sort());
});

test('the lineup already set in the game for the planned round does not change who is suggested', () => {
  const roster = ['#A', '#B', '#C', '#D'].map((tag, i) => ({ tag, name: tag.slice(1), townHallLevel: 18 - i }));
  const plan = (rounds) => planRound({ state: 'inWar', roster, rounds }, [], { size: 2 });
  const inLineup = (n, state, attacks = []) => round(n, state, [['#A', 'A', attacks], ['#B', 'B', attacks]]);
  // Round 1 in preparation: same picks with or without its lineup
  assert.deepEqual(lineupOf(plan([inLineup(1, 'preparation')])), ['#A', '#B']);
  // Round 1 on battle day, round 2 in preparation: round 1's attack is expected, round 2's is not
  const running = [inLineup(1, 'inWar')];
  const both = plan([...running, inLineup(2, 'preparation')]);
  assert.equal(both.round, 2);
  const needs = (p) => Object.fromEntries([...p.lineup, ...p.bench].map((r) => [r.tag, r.need]));
  assert.deepEqual(needs(both), { '#A': 5, '#B': 5, '#C': 8, '#D': 8 });
  assert.deepEqual(lineupOf(both).sort(), lineupOf(plan(running)).sort());
});
