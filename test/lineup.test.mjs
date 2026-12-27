import test from 'node:test';
import assert from 'node:assert/strict';
import { livePins, buildLineup, classify, heroRatio, isOptedOut, activityUsable, hitStats, hitWeight, playStreak } from '../js/lineup.js';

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
  assert.match(r.lineup[0].reason, /^Heroes 80%/);
});

test('reliability beats strength when there are more members than slots', () => {
  const wars = [
    war('2', [['#S', 'StrongSkipper', 0], ['#W', 'WeakReliable', 2]]),
    war('1', [['#S', 'StrongSkipper', 0], ['#W', 'WeakReliable', 2]]),
  ];
  const r = buildLineup({ members: [member('#S', 'StrongSkipper', 19), member('#W', 'WeakReliable', 12)], wars, teamSize: 1 });
  assert.equal(r.lineup[0].name, 'WeakReliable');
  assert.match(r.lineup[0].reason, /^Reliable · heroes/);
  assert.match(r.bench[0].reason, /^Shaky · skipped last war$/);
});

test('picked players are listed strongest first with positions', () => {
  const wars = [war('2', [['#A', 'A', 2], ['#B', 'B', 2]]), war('1', [['#A', 'A', 2], ['#B', 'B', 2]])];
  const r = buildLineup({ members: [member('#A', 'A', 14), member('#B', 'B', 18)], wars, teamSize: 2 });
  assert.deepEqual(r.lineup.map((p) => [p.position, p.name]), [[1, 'B'], [2, 'A']]);
});

test('classify tiers', () => {
  assert.equal(classify(null, 0), 'new');
  assert.equal(classify(null, 3), 'absent');
  assert.equal(classify({ wars: 1, used: 1, reliability: 0.5 }, 3), 'limited');
  assert.equal(classify({ wars: 1, used: 0, reliability: 0 }, 3), 'shaky'); // skipped every attack in their only war
  assert.equal(classify({ wars: 5, reliability: 0.9 }, 5), 'reliable');
  assert.equal(classify({ wars: 5, reliability: 0.6 }, 5), 'fine');
  assert.equal(classify({ wars: 5, reliability: 0.2 }, 5), 'shaky');
});

test('absent players fill last and the team size is capped at the member count', () => {
  const wars = [war('2', [['#A', 'A', 2], ['#B', 'B', 2]]), war('1', [['#A', 'A', 2], ['#B', 'B', 2]])];
  const members = [member('#A', 'A', 15), member('#B', 'B', 15), member('#N', 'Newbie', 19)];
  const r = buildLineup({ members, wars, teamSize: 2 });
  assert.equal(r.bench[0].name, 'Newbie');
  assert.match(r.bench[0].reason, /^Not in last 2 wars · heroes/);
  assert.equal(buildLineup({ members, wars, teamSize: 50 }).lineup.length, 3);
});

test('only the most recent window of wars counts', () => {
  const old = Array.from({ length: 8 }, (_, i) => war(`0${i}`, [['#A', 'A', 0]]));
  const recent = [war('99', [['#A', 'A', 2]]), war('98', [['#A', 'A', 2]])];
  const r = buildLineup({ members: [member('#A', 'A', 15)], wars: [...old, ...recent], teamSize: 1, window: 2 });
  assert.equal(r.lineup[0].status, 'reliable');
});

// ---- players with little history: in-game signals ----
const active = (m, attackWins) => ({ ...m, attackWins });

test('an active newcomer ranks above a shaky regular; an inactive one goes last', () => {
  const wars = [war('2', [['#S', 'Shaky', 0], ['#R', 'Reg', 2]]), war('1', [['#S', 'Shaky', 0], ['#R', 'Reg', 2]])];
  const members = [
    active(member('#S', 'Shaky', 16), 30), active(member('#R', 'Reg', 15), 30),
    active(member('#N', 'Newbie', 14), 25), active(member('#Z', 'Sleepy', 19), 0),
  ];
  const r = buildLineup({ members, wars, teamSize: 2 });
  assert.deepEqual(r.lineup.map((p) => p.name).sort(), ['Newbie', 'Reg']);
  assert.deepEqual(r.bench.map((p) => p.name), ['Shaky', 'Sleepy']);
  const newbie = r.lineup.find((p) => p.name === 'Newbie');
  assert.match(newbie.reason, /^Not in last 2 wars · active \(25\)$/);
  assert.match(r.bench[1].reason, /inactive \(0\)/);
});

test('activity is ignored right after a season reset (most of the clan at 0)', () => {
  const members = [active(member('#A', 'A', 15), 0), active(member('#B', 'B', 17), 0), active(member('#C', 'C', 16), 3)];
  assert.equal(activityUsable(members), false);
  const r = buildLineup({ members, wars: [], teamSize: 2 });
  assert.deepEqual(r.lineup.map((p) => p.name), ['B', 'C']);
  assert.ok(r.lineup.every((p) => p.status === 'new'));
});

test('unknown activity (profiles not refreshed yet) is not held against anyone', () => {
  const r = buildLineup({ members: [member('#A', 'A', 15), member('#B', 'B', 17)], wars: [], teamSize: 1 });
  assert.equal(r.lineup[0].name, 'B');
  assert.match(r.lineup[0].reason, /^Heroes 80%/);
});

test('new and returning members are labelled from the roster', () => {
  const roster = { trackingSince: '2026-12-10T00:00:00Z', players: {
    '#N': { name: 'Newbie', stints: [{ joined: '2026-12-17T05:00:00Z', left: null }] },
    '#B': { name: 'Back', stints: [{ joined: null, left: '2026-12-12T00:00:00Z' }, { joined: '2026-12-15T00:00:00Z', left: null }] },
  } };
  const r = buildLineup({ members: [active(member('#N', 'Newbie', 15), 10), active(member('#B', 'Back', 16), 10)], wars: [], teamSize: 2, roster });
  const by = Object.fromEntries(r.lineup.map((p) => [p.name, p.reason]));
  assert.match(by.Newbie, /^New \(Dec 17\) · active \(10\)/);
  assert.match(by.Back, /^Returning \(Dec 15\)/);
});

test('war preference "out" is detected', () => {
  assert.equal(isOptedOut({ warPreference: 'out' }), true);
  assert.equal(isOptedOut({ warPreference: 'in' }), false);
  assert.equal(isOptedOut({}), false);
});

// ---- harder hits ----
// rows: [tag, name, ownTH, [[targetTH, stars], ...]]
const hitWar = (id, rows) => {
  const opp = [];
  const members = rows.map(([tag, name, th, hits]) => ({
    tag, name, townhallLevel: th,
    attacks: hits.map(([tth, stars]) => {
      const dt = `#T${opp.length}`;
      opp.push({ tag: dt, townhallLevel: tth });
      return { defenderTag: dt, stars, destructionPercentage: stars * 33, order: opp.length }; // every attack has its own order, as in real wars
    }),
  }));
  return { id, state: 'warEnded', attacksPerMember: 2, clan: { members }, opponent: { members: opp } };
};

test('hitWeight rewards hitting up and discounts hitting down', () => {
  assert.equal(hitWeight(2), 1.25);
  assert.equal(hitWeight(0), 1);
  assert.equal(hitWeight(-1), 0.75);
  assert.equal(hitWeight(-3), 0.5);
});

test('hitStats weights stars by target town hall', () => {
  const w = hitWar('1', [['#A', 'A', 15, [[15, 3], [13, 3]]]]);
  const h = hitStats([w], '#A');
  assert.equal(h.hits, 2);
  assert.equal(h.up, 1);
  assert.equal(h.down, 1);
  assert.equal(h.score, (3 * 1 + 3 * 0.5) / 2);
  assert.equal(hitStats([w], '#Z').score, null);
});

test('a player who 3-stars equal bases beats one farming weaker bases in the same tier', () => {
  const rows = [['#F', 'Farmer', 16, [[13, 3], [13, 3]]], ['#H', 'Hitter', 15, [[15, 3], [15, 2]]]];
  const wars = [hitWar('2', rows), hitWar('1', rows)];
  const r = buildLineup({ members: [member('#F', 'Farmer', 16), member('#H', 'Hitter', 15)], wars, teamSize: 1, rotateAfter: 0 });
  assert.equal(r.lineup[0].name, 'Hitter');
  assert.match(r.lineup[0].reason, /hit 2\.5★$/); // a hit score: heroes left out
  assert.match(r.bench[0].reason, /hit 1\.5★ \(weaker bases\)/);
});

// ---- rotation ----
test('playStreak counts wars in a row from the newest', () => {
  const wars = [war('3', [['#A', 'A', 2]]), war('2', [['#A', 'A', 2]]), war('1', [['#B', 'B', 2]])];
  assert.equal(playStreak(wars, '#A'), 2);
  assert.equal(playStreak(wars, '#B'), 0);
});

test('rotation rests a long-streak player when a reliable one waits on the bench', () => {
  // #A and #B played the last 3 wars; #C (reliable) sat out the newest one.
  const wars = [
    war('4', [['#A', 'A', 2], ['#B', 'B', 2]]),
    war('3', [['#A', 'A', 2], ['#B', 'B', 2], ['#C', 'C', 2]]),
    war('2', [['#A', 'A', 2], ['#B', 'B', 2], ['#C', 'C', 2]]),
  ];
  const members = [member('#A', 'A', 17), member('#B', 'B', 14), member('#C', 'C', 13)];
  const r = buildLineup({ members, wars, teamSize: 2 });
  // B is the weaker of the two tied streaks, so B rests and C comes in
  assert.deepEqual(r.lineup.map((p) => p.name), ['A', 'C']);
  assert.equal(r.rotated, 1);
  assert.match(r.bench[0].reason, /^Resting: 3 wars in a row/);
  assert.match(r.lineup[1].reason, /^Rotated in · Reliable/);
  // switched off: no rotation
  const off = buildLineup({ members, wars, teamSize: 2, rotateAfter: 0 });
  assert.deepEqual(off.lineup.map((p) => p.name), ['A', 'B']);
});

test('rotation never brings in a shaky or inactive player', () => {
  const wars = [
    war('3', [['#A', 'A', 2], ['#S', 'S', 0]]),
    war('2', [['#A', 'A', 2], ['#S', 'S', 0]]),
    war('1', [['#A', 'A', 2], ['#S', 'S', 0]]),
  ];
  const r = buildLineup({ members: [member('#A', 'A', 15), member('#S', 'S', 15)], wars, teamSize: 1 });
  assert.equal(r.lineup[0].name, 'A');
  assert.equal(r.rotated, 0);
});

// ---- war size ----
test('suggestSize picks the largest size the ready players fill', async () => {
  const { suggestSize } = await import('../js/lineup.js');
  assert.equal(suggestSize(27), 25);
  assert.equal(suggestSize(23), 25); // up to 2 short: the rest are fill-ins
  assert.equal(suggestSize(22), 20);
  assert.equal(suggestSize(28), 30);
  assert.equal(suggestSize(30), 30);
  assert.equal(suggestSize(3), 5);
  assert.equal(suggestSize(60), 50);
});

test('ready count leaves out shaky and inactive players', () => {
  const wars = [
    war('2', [['#A', 'A', 2], ['#S', 'S', 0]]),
    war('1', [['#A', 'A', 2], ['#S', 'S', 0]]),
  ];
  const members = [member('#A', 'A', 15), member('#S', 'S', 15), member('#N', 'N', 15)];
  const r = buildLineup({ members, wars, teamSize: 5 });
  assert.equal(r.ready, 2); // A reliable, N new; S shaky
  assert.equal(r.suggestedSize, 5);
});

test('hit score counts only new stars, and a hit on an already 3-starred base is not judged at all', () => {
  const opp = [{ tag: '#T1', townhallLevel: 15 }, { tag: '#T2', townhallLevel: 15 }];
  const w = { id: '1', state: 'warEnded', attacksPerMember: 2, opponent: { members: opp }, clan: { members: [
    { tag: '#A', name: 'A', townhallLevel: 15, attacks: [{ defenderTag: '#T1', stars: 3, destructionPercentage: 100, order: 1 }] },
    { tag: '#B', name: 'B', townhallLevel: 15, attacks: [
      { defenderTag: '#T1', stars: 3, destructionPercentage: 100, order: 2 }, // already 3-starred by A: left out of the score
      { defenderTag: '#T2', stars: 2, destructionPercentage: 80, order: 3 }] },
  ] } };
  assert.equal(hitStats([w], '#A').score, 3);
  assert.equal(hitStats([w], '#B').score, 2); // only the 2-star hit counts
});

test('war off in game does not leave a player out; it is noted in the Why', () => {
  const wars = [war('2', [['#E', 'Egme', 2]]), war('1', [['#E', 'Egme', 2]])];
  const r = buildLineup({ members: [{ ...member('#E', 'Egme', 15), warPreference: 'out' }, member('#B', 'B', 14)], wars, teamSize: 2 });
  const egme = r.lineup.find((p) => p.tag === '#E');
  assert.ok(egme, 'still in the lineup');
  assert.match(egme.reason, /^Reliable.* · war off$/);
});

test('members on the Inactive list go last when they have little history, even if season activity is ignored', () => {
  const wars = [war('1', [['#R', 'Reg', 2]])];
  const members = [member('#R', 'Reg', 15), member('#N', 'Newbie', 14), member('#Z', 'Sleepy', 19)];
  const r = buildLineup({ members, wars, teamSize: 2, inactive: new Set(['#Z']) });
  assert.deepEqual(r.lineup.map((p) => p.name).sort(), ['Newbie', 'Reg']);
  assert.match(r.bench[0].reason, /inactive/);
  assert.doesNotMatch(r.bench[0].reason, /inactive \(0\)/); // not from attack wins, so no "(0)"
});

test('players set in come first, whatever their record, and are never rested', () => {
  const wars = [war('3', [['#R', 'Reg', 2], ['#S', 'Shaky', 0], ['#N', 'Newbie', null]]),
    war('2', [['#R', 'Reg', 2], ['#S', 'Shaky', 0]]), war('1', [['#R', 'Reg', 2], ['#S', 'Shaky', 0]])];
  const members = [member('#R', 'Reg', 15), member('#S', 'Shaky', 14), member('#N', 'Newbie', 19)];
  const plain = buildLineup({ members, wars, teamSize: 2, rotateAfter: 0 });
  assert.ok(!plain.lineup.some((p) => p.name === 'Shaky')); // shaky misses out normally
  const r = buildLineup({ members, wars, teamSize: 2, rotateAfter: 3, pinned: new Set(['#S']) });
  assert.equal(r.lineup[0].name, 'Shaky'); // on top, ahead of stronger players
  assert.equal(r.lineup[0].reason.split(' · ')[0], 'Set in');
  assert.equal(r.lineup.length, 2);
  assert.ok(!r.bench.some((p) => p.name === 'Shaky')); // Shaky has a streak of 3 but is pinned, so no resting
  assert.ok(r.bench.some((p) => p.name === 'Reg' && p.rested)); // the unpinned player with the same streak does rest
});

test('more set in than spots: the strongest of them fill the war, the rest wait', () => {
  const members = [member('#A', 'A', 15), member('#B', 'B', 17), member('#C', 'C', 19)];
  const r = buildLineup({ members, wars: [], teamSize: 2, pinned: new Set(['#A', '#B', '#C']) });
  assert.deepEqual(r.lineup.map((p) => p.name), ['C', 'B']);
  assert.match(r.bench[0].reason, /^Set in, no room/);
});

test('In marks only count if set after the latest war started', () => {
  const wars = [
    { id: '2', state: 'inWar', preparationStartTime: '2026-12-17T15:00:00Z', startTime: '2026-12-18T15:00:00Z', clan: { members: [] } },
    { id: '1', state: 'warEnded', preparationStartTime: '2026-12-14T15:00:00Z', startTime: '2026-12-15T15:00:00Z', clan: { members: [] } },
  ];
  const marks = [{ tag: '#OLD', at: '2026-12-17T14:00:00Z' }, { tag: '#NEW', at: '2026-12-17T16:00:00Z' }];
  assert.deepEqual(livePins(marks, wars).map((m) => m.tag), ['#NEW']); // #OLD was set before war 2 started
  assert.deepEqual(livePins(marks, []).map((m) => m.tag), ['#OLD', '#NEW']); // no war saved yet: all count
  assert.deepEqual(livePins(undefined, wars), []); // an older Worker has no in list
});

test('thMatchup compares the strongest of each side', async () => {
  const { thMatchup } = await import('../js/lineup.js');
  assert.equal(thMatchup([], [15]), null);
  const even = thMatchup([15, 15, 15, 14], [15, 15, 15, 15]);
  assert.equal(even.band, 'even');
  const slight = thMatchup([15, 15], [16, 15, 14]); // them: top 2 = 16, 15
  assert.equal(slight.n, 2);
  assert.equal(slight.band, 'slight');
  assert.ok(slight.diff < 0);
  assert.equal(thMatchup([17, 17], [15, 15]).band, 'clear');
});

test('capped at the war size: ready players beyond it wait in next in line', () => {
  const members = Array.from({ length: 7 }, (_, i) => member(`#N${i}`, `N${i}`, 15)); // all new = ready
  const r = buildLineup({ members, wars: [], teamSize: 5 });
  assert.equal(r.lineup.length, 5);
  assert.equal(r.bench.length, 2);
  assert.equal(r.ready, 7);
  assert.equal(r.suggestedSize, 5);
});

test('added by hand: the player joins on top of the size, nobody is pushed out, and the suggested size stays', () => {
  const wars = [
    war('2', [['#A', 'A', 2], ['#S', 'S', 0]]),
    war('1', [['#A', 'A', 2], ['#S', 'S', 0]]),
  ];
  const members = [member('#A', 'A', 15), member('#S', 'S', 15), member('#X', 'X', 14)];
  const plain = buildLineup({ members, wars, teamSize: 1 });
  assert.deepEqual(plain.lineup.map((p) => p.tag), ['#A']);
  const r = buildLineup({ members, wars, teamSize: 1, added: new Set(['#S']) });
  assert.deepEqual(r.lineup.map((p) => p.tag).sort(), ['#A', '#S']); // A keeps the spot, S comes on top
  assert.match(r.lineup.find((p) => p.tag === '#S').reason, /^Added/);
  assert.equal(r.lineup.find((p) => p.tag === '#S').pinned, false);
  assert.equal(r.ready, plain.ready); // ticks never move the suggested size
  assert.equal(r.suggestedSize, plain.suggestedSize);
});

test('dropped by a leader: the player leaves, nobody fills the spot, and the suggested size stays', () => {
  const members = Array.from({ length: 6 }, (_, i) => member(`#N${i}`, `N${i}`, 15));
  const plain = buildLineup({ members, wars: [], teamSize: 5 });
  const gone = plain.lineup[0].tag;
  const r = buildLineup({ members, wars: [], teamSize: 5, dropped: new Set([gone]) });
  assert.equal(r.lineup.length, 4);
  assert.ok(!r.lineup.some((p) => p.tag === gone));
  assert.match(r.bench.find((p) => p.tag === gone).reason, /^Removed/);
  assert.equal(r.ready, 6);
  assert.equal(r.waiting, 1); // the sixth, still ready, left out only by the size
  const pinned = buildLineup({ members, wars: [], teamSize: 5, dropped: new Set([gone]), pinned: new Set([gone]) });
  assert.ok(pinned.lineup.some((p) => p.tag === gone)); // set in wins
});

test('marked out: never picked, not counted ready, listed last in next in line', () => {
  const members = Array.from({ length: 7 }, (_, i) => member(`#N${i}`, `N${i}`, 15));
  const r = buildLineup({ members, wars: [], teamSize: 5, out: new Set(['#N0', '#N1']) });
  assert.equal(r.lineup.length, 5);
  assert.ok(!r.lineup.some((p) => p.out));
  assert.equal(r.ready, 5);
  assert.equal(r.waiting, 0);
  assert.deepEqual(r.bench.slice(-2).map((p) => p.tag).sort(), ['#N0', '#N1']);
  assert.ok(r.bench.slice(-2).every((p) => p.out && /^Set out/.test(p.reason)));
});

test('why: heroes only when there is no hit score', () => {
  const rows = [['#A', 'A', 15, [[15, 3], [15, 2]]]];
  const r = buildLineup({ members: [member('#A', 'A', 15), member('#N', 'N', 15)], wars: [hitWar('2', rows), hitWar('1', rows)], teamSize: 5 });
  const a = [...r.lineup, ...r.bench].find((p) => p.tag === '#A');
  const n = [...r.lineup, ...r.bench].find((p) => p.tag === '#N');
  assert.match(a.reason, /hit /);
  assert.doesNotMatch(a.reason, /heroes/);
  assert.match(n.reason, /heroes/);
});

// ---- shaky fill-ins ----
test('shaky fill-ins: recent attackers come first, one who skipped their latest war fills last', () => {
  const wars = [
    war('3', [['#A', 'A', 2], ['#S1', 'Skipper', 0], ['#S2', 'Hitter', 1], ['#S3', 'Hitter2', 2]]),
    war('2', [['#A', 'A', 2], ['#S1', 'Skipper', 2], ['#S2', 'Hitter', 0], ['#S3', 'Hitter2', 0]]),
    war('1', [['#A', 'A', 2], ['#S1', 'Skipper', 0], ['#S2', 'Hitter', 0], ['#S3', 'Hitter2', 0]]),
  ];
  const members = [member('#A', 'A', 15), member('#S1', 'Skipper', 19), member('#S2', 'Hitter', 14), member('#S3', 'Hitter2', 13)];
  const r = buildLineup({ members, wars, teamSize: 3, rotateAfter: 0 });
  assert.deepEqual(r.lineup.map((p) => p.name).sort(), ['A', 'Hitter', 'Hitter2']);
  assert.ok(r.bench.some((p) => p.name === 'Skipper'));
  const all = buildLineup({ members, wars, teamSize: 4, rotateAfter: 0 });
  assert.equal(all.lineup.length, 4); // nobody else left: the skipper fills the last spot
  const one = buildLineup({ members, wars, teamSize: 2, rotateAfter: 0 });
  assert.ok(one.lineup.some((p) => p.name === 'Hitter2')); // used 2 in the latest war, ahead of Hitter (1)
  assert.ok(!one.lineup.some((p) => p.name === 'Hitter'));
  const set = buildLineup({ members, wars, teamSize: 3, rotateAfter: 0, pinned: new Set(['#S1']) });
  assert.ok(set.lineup.some((p) => p.name === 'Skipper')); // a leader's set-in still wins
});

test('a shaky player in the lineup is labelled Fill-in, on the bench Shaky', () => {
  const wars = [
    war('2', [['#A', 'A', 2], ['#H', 'Hitter', 1], ['#K', 'Skipper', 0]]),
    war('1', [['#A', 'A', 2], ['#H', 'Hitter', 0], ['#K', 'Skipper', 0]]),
  ];
  const members = [member('#A', 'A', 15), member('#H', 'Hitter', 14), member('#K', 'Skipper', 13)];
  const r = buildLineup({ members, wars, teamSize: 3, rotateAfter: 0 });
  assert.match(r.lineup.find((p) => p.name === 'Hitter').reason, /^Fill-in/);
  assert.match(r.lineup.find((p) => p.name === 'Skipper').reason, /^Fill-in · skipped last war/);
  const bench = buildLineup({ members, wars, teamSize: 1, rotateAfter: 0 }).bench;
  assert.match(bench.find((p) => p.name === 'Skipper').reason, /^Shaky · skipped last war/);
});

test('hitStats ignores hits on a base an earlier attack had already 3-starred', () => {
  const a = (tag, stars, order, defenderTag = '#T1') => ({ attackerTag: tag, defenderTag, stars, destructionPercentage: stars * 33, order });
  const w = {
    id: '1', state: 'warEnded', attacksPerMember: 2,
    clan: { members: [
      { tag: '#E', name: 'Early', townhallLevel: 15, attacks: [a('#E', 3, 1)] },
      { tag: '#L', name: 'Late', townhallLevel: 15, attacks: [a('#L', 3, 2), a('#L', 2, 3, '#T2')] },
      { tag: '#M', name: 'OnlyLate', townhallLevel: 15, attacks: [a('#M', 3, 4)] },
    ] },
    opponent: { members: [{ tag: '#T1', townhallLevel: 15 }, { tag: '#T2', townhallLevel: 15 }] },
  };
  const late = hitStats([w], '#L');
  assert.equal(late.hits, 1); // the hit on the already wiped base is left out
  assert.equal(late.score, 2);
  assert.equal(hitStats([w], '#M').score, null); // only a mop-up: no score, ranks as an average hitter
  assert.equal(hitStats([w], '#E').hits, 1); // the first 3-star still counts
});

test('the reason has at most 2 parts and never repeats one (rotated in, war off)', async () => {
  const { explain, MAX_REASON_PARTS } = await import('../js/lineup.js');
  const base = { status: 'absent', warOff: true, active: true, attackWins: 5, heroPct: 0.9, hit: { hits: 0 }, stat: null, join: null, rotatedIn: true };
  const parts = explain(base, 3, true).split(' · ');
  assert.equal(MAX_REASON_PARTS, 2);
  assert.equal(parts.length, 2);
  assert.equal(new Set(parts).size, parts.length); // "war off" never twice
  assert.ok(!parts.some((t) => /^heroes/.test(t))); // the least useful part goes first
  // a fill-in who skipped: the hit score goes first, then the last of the rest (war off)
  const fill = explain({ status: 'shaky', warOff: true, lastUsed: 0, hit: { hits: 2, score: 0.3, up: 1 }, heroPct: 0.4, stat: { wars: 3 } }, 3, true);
  assert.equal(fill, 'Fill-in · skipped last war');
});

test('joined under 2 days ago: held back in next in line and not counted ready, unless a leader puts them in', async () => {
  const { buildLineup: build } = await import('../js/lineup.js');
  const now = Date.parse('2026-12-27T15:00:00Z');
  const mem = (tag, townHallLevel) => ({ tag, name: tag, role: 'member', townHallLevel, heroes: [], warStars: 0, attackWins: 5 });
  const members = [...[1, 2, 3, 4, 5].map((n) => mem(`#OLD${n}`, 12)), mem('#NEW', 17), mem('#BACK', 17), mem('#DAY', 16)];
  const roster = { trackingSince: '2026-12-16T20:00:00Z', players: {
    '#NEW': { stints: [{ joined: '2026-12-27T05:00:00Z', left: null }] },
    '#BACK': { stints: [{ joined: null, left: '2026-12-20T05:00:00Z' }, { joined: '2026-12-27T05:00:00Z', left: null }] },
    '#DAY': { stints: [{ joined: '2026-12-25T14:00:00Z', left: null }] },
  } };
  const go = (extra = {}) => build({ members, wars: [], teamSize: 10, roster, now, ...extra });
  const tags = (list) => list.map((p) => p.tag);
  const r = go();
  assert.equal(r.ready, 6); // five regulars and the one past 2 days
  assert.ok(tags(r.lineup).includes('#DAY'));
  assert.deepEqual(tags(r.bench).sort(), ['#BACK', '#NEW']); // not even as fill-ins, though the war has room
  assert.match(r.bench.find((p) => p.tag === '#NEW').reason, /^New \(.*\) · may be in a war$/);
  assert.equal(r.waiting, 0);
  assert.ok(!tags(go({ now: now + 24 * 3600000 }).lineup).includes('#NEW')); // 34 hours in: still held
  assert.ok(tags(go({ pinned: new Set(['#NEW']) }).lineup).includes('#NEW'));
  const ticked = go({ added: new Set(['#NEW']) });
  assert.ok(tags(ticked.lineup).includes('#NEW'));
  assert.equal(ticked.ready, 6); // a tick never moves the count
  assert.ok(tags(go({ now: now + 48 * 3600000 }).lineup).includes('#NEW')); // 2 days later they are picked as usual
});
