import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCocTime, normalizeWar, summarizeWar, normalizeCwlWar } from '../scripts/lib.mjs';
import { run, saveCwl, updateRoster, updateActivity } from '../scripts/fetch.mjs';

const rawWar = (state = 'inWar', extra = {}) => ({
  state,
  teamSize: 2,
  attacksPerMember: 2,
  preparationStartTime: '20261215T120000.000Z',
  startTime: '20261216T120000.000Z',
  endTime: '20261217T120000.000Z',
  clan: {
    tag: '#2J9R2R2PP', name: 'Dark Angel', clanLevel: 10, stars: 5, destructionPercentage: 80, attacks: 3,
    badgeUrls: { small: 'https://api-assets.clashofclans.com/badges/70/x.png', medium: 'https://api-assets.clashofclans.com/badges/200/x.png' },
    members: [
      { tag: '#A', name: 'Alice', townhallLevel: 15, mapPosition: 1, opponentAttacks: 1,
        attacks: [
          { attackerTag: '#A', defenderTag: '#X', stars: 3, destructionPercentage: 100, order: 1, duration: 120 },
          { attackerTag: '#A', defenderTag: '#Y', stars: 2, destructionPercentage: 70, order: 3, duration: 150 },
        ] },
      { tag: '#B', name: 'Bob', townhallLevel: 14, mapPosition: 2, attacks: [
          { attackerTag: '#B', defenderTag: '#X', stars: 1, destructionPercentage: 40, order: 2 },
        ] },
    ],
  },
  opponent: {
    tag: '#OPP', name: 'Rivals', stars: 4, destructionPercentage: 70, attacks: 2,
    members: [{ tag: '#X', name: 'Xavier', townhallLevel: 15, mapPosition: 1 }],
  },
  ...extra,
});

function fakeApi({ war = rawWar() } = {}) {
  return async (p) => {
    if (p.endsWith('/currentwar')) return war;
    if (p.endsWith('/members')) return { items: [{ tag: '#A', name: 'Alice', role: 'leader' }, { tag: '#B', name: 'Bob', role: 'member' }] };
    if (p.startsWith('/players/')) return { townHallLevel: 15, warStars: 100, heroes: [{ name: 'Barbarian King', level: 80, maxLevel: 90, village: 'home' }, { name: 'Battle Machine', level: 30, maxLevel: 30, village: 'builderBase' }] };
    throw new Error('unexpected ' + p);
  };
}

const tmp = () => mkdtemp(path.join(tmpdir(), 'wt-'));
const quiet = () => {};

test('parseCocTime converts the API format', () => {
  assert.equal(parseCocTime('20261216T123000.000Z'), '2026-12-16T12:30:00Z');
  assert.equal(parseCocTime(undefined), null);
});

test('normalizeWar returns null when not in war', () => {
  assert.equal(normalizeWar({ state: 'notInWar' }), null);
});

test('summarizeWar counts attacks used and available', () => {
  const s = summarizeWar(normalizeWar(rawWar()));
  assert.equal(s.attacksUsed, 3);
  assert.equal(s.attacksAvailable, 4);
  assert.equal(s.id, '20261216T120000');
});

test('index rows carry destruction and badge, and a rollup file is written', async () => {
  const dataDir = await tmp();
  await run({ fetchJson: fakeApi(), dataDir, log: () => {} });
  const { wars } = JSON.parse(await readFile(path.join(dataDir, 'index.json'), 'utf8'));
  for (const k of ['clanDestruction', 'opponentDestruction', 'opponentBadge']) assert.ok(k in wars[0], k);
  const rollup = JSON.parse(await readFile(path.join(dataDir, 'rollup.json'), 'utf8'));
  assert.deepEqual(rollup, { keep: 30, wars: 0, players: {} }); // one war: nothing old enough to roll up
});

test('run saves war, index and members; second run changes nothing', async () => {
  const dataDir = await tmp();
  const logs = [];
  await run({ fetchJson: fakeApi(), dataDir, log: (l) => logs.push(l) });
  assert.deepEqual(await readdir(path.join(dataDir, 'wars')), ['20261216T120000.json']);
  const members = JSON.parse(await readFile(path.join(dataDir, 'members.json'), 'utf8'));
  assert.equal(members.members[0].heroes.length, 1); // builder base hero filtered out
  logs.length = 0;
  await run({ fetchJson: fakeApi(), dataDir, log: (l) => logs.push(l) });
  assert.ok(logs.every((l) => !/saved|updated/.test(l)), logs.join('\n'));
});

test('meta.json records when the data changed, and is left alone when nothing changed', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'wt-'));
  const quiet = () => {};
  await run({ fetchJson: fakeApi(), dataDir, log: quiet, now: Date.parse('2026-12-20T10:00:00Z') });
  const first = JSON.parse(await readFile(path.join(dataDir, 'meta.json'), 'utf8'));
  assert.equal(first.changedAt, '2026-12-20T10:00:00.000Z');
  await run({ fetchJson: fakeApi(), dataDir, log: quiet, now: Date.parse('2026-12-20T11:00:00Z') }); // same data an hour later
  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'meta.json'), 'utf8')).changedAt, first.changedAt);
});

test('notInWar saves no war file', async () => {
  const dataDir = await tmp();
  await run({ fetchJson: fakeApi({ war: { state: 'notInWar' } }), dataDir, log: quiet });
  assert.deepEqual(await readdir(path.join(dataDir, 'wars')).catch(() => []), []);
});

test('an ended war is not overwritten by older in-progress data', async () => {
  const dataDir = await tmp();
  await run({ fetchJson: fakeApi({ war: rawWar('warEnded') }), dataDir, log: quiet });
  await run({ fetchJson: fakeApi({ war: rawWar('inWar') }), dataDir, log: quiet });
  const war = JSON.parse(await readFile(path.join(dataDir, 'wars', '20261216T120000.json'), 'utf8'));
  assert.equal(war.state, 'warEnded');
});

// ---- profile refresh: only when asked, or for new members ----
function countingApi(memberItems) {
  const calls = [];
  const api = async (p) => {
    calls.push(p);
    if (p.endsWith('/currentwar')) return { state: 'notInWar' };
    if (p.endsWith('/members')) return { items: memberItems };
    if (p.startsWith('/players/')) return { townHallLevel: 16, warStars: 50, heroes: [{ name: 'Archer Queen', level: 70, maxLevel: 95, village: 'home' }] };
    throw new Error('unexpected ' + p);
  };
  return { api, profileCalls: () => calls.filter((c) => c.startsWith('/players/')).length };
}

test('without a refresh, saved profiles are kept and no profile calls are made', async () => {
  const dataDir = await tmp();
  const items = [{ tag: '#A', name: 'Alice', role: 'leader', townHallLevel: 16 }, { tag: '#B', name: 'Bob', role: 'member', townHallLevel: 15 }];
  await run({ fetchJson: countingApi(items).api, dataDir, log: quiet, refreshProfiles: true });

  const renamed = [{ ...items[0], name: 'Alice2', role: 'coLeader', townHallLevel: 17 }, items[1]];
  const c = countingApi(renamed);
  await run({ fetchJson: c.api, dataDir, log: quiet, refreshProfiles: false });
  assert.equal(c.profileCalls(), 0);
  const { members } = JSON.parse(await readFile(path.join(dataDir, 'members.json'), 'utf8'));
  assert.equal(members[0].name, 'Alice2');
  assert.equal(members[0].role, 'coLeader');
  assert.equal(members[0].townHallLevel, 17); // taken from the member list
  assert.equal(members[0].heroes[0].name, 'Archer Queen'); // kept from the saved profile
});

test('a new member gets a profile fetched even without a refresh', async () => {
  const dataDir = await tmp();
  const items = [{ tag: '#A', name: 'Alice', role: 'leader' }];
  await run({ fetchJson: countingApi(items).api, dataDir, log: quiet });
  const c = countingApi([...items, { tag: '#N', name: 'Newbie', role: 'member' }]);
  await run({ fetchJson: c.api, dataDir, log: quiet, refreshProfiles: false });
  assert.equal(c.profileCalls(), 1);
});

test('a refresh fetches every profile', async () => {
  const dataDir = await tmp();
  const items = [{ tag: '#A', name: 'Alice', role: 'leader' }, { tag: '#B', name: 'Bob', role: 'member' }];
  await run({ fetchJson: countingApi(items).api, dataDir, log: quiet });
  const c = countingApi(items);
  await run({ fetchJson: c.api, dataDir, log: quiet, refreshProfiles: true });
  assert.equal(c.profileCalls(), 2);
});

// ---- a war whose end was never seen is finished from its last check ----
const AFTER_END = Date.parse('2026-12-17T13:00:00Z'); // rawWar ends 2026-12-17T12:00:00Z

test('a battle-day war replaced by a new war is marked ended from the last check', async () => {
  const dataDir = await tmp();
  await run({ fetchJson: fakeApi({ war: rawWar('inWar') }), dataDir, log: quiet });
  const next = rawWar('preparation', { startTime: '20261218T120000.000Z', endTime: '20261219T120000.000Z' });
  await run({ fetchJson: fakeApi({ war: next }), dataDir, log: quiet, now: AFTER_END });
  const old = JSON.parse(await readFile(path.join(dataDir, 'wars', '20261216T120000.json'), 'utf8'));
  assert.equal(old.state, 'warEnded');
  assert.equal(old.endedInferred, true);
  assert.equal(old.clan.members[0].attacks.length, 2); // attacks from the last check are kept
  const index = JSON.parse(await readFile(path.join(dataDir, 'index.json'), 'utf8'));
  assert.equal(index.wars.find((w) => w.id === '20261216T120000').endedInferred, true);
});

test('also when the clan is between wars (notInWar)', async () => {
  const dataDir = await tmp();
  await run({ fetchJson: fakeApi({ war: rawWar('inWar') }), dataDir, log: quiet });
  await run({ fetchJson: fakeApi({ war: { state: 'notInWar' } }), dataDir, log: quiet, now: AFTER_END });
  const old = JSON.parse(await readFile(path.join(dataDir, 'wars', '20261216T120000.json'), 'utf8'));
  assert.equal(old.state, 'warEnded');
});

test('a war is not finished early, and preparation-only wars are left alone', async () => {
  const dataDir = await tmp();
  await run({ fetchJson: fakeApi({ war: rawWar('inWar') }), dataDir, log: quiet });
  await run({ fetchJson: fakeApi({ war: { state: 'notInWar' } }), dataDir, log: quiet, now: Date.parse('2026-12-17T11:00:00Z') });
  let w = JSON.parse(await readFile(path.join(dataDir, 'wars', '20261216T120000.json'), 'utf8'));
  assert.equal(w.state, 'inWar'); // end time not reached yet

  const dir2 = await tmp();
  await run({ fetchJson: fakeApi({ war: rawWar('preparation') }), dataDir: dir2, log: quiet });
  await run({ fetchJson: fakeApi({ war: { state: 'notInWar' } }), dataDir: dir2, log: quiet, now: AFTER_END });
  w = JSON.parse(await readFile(path.join(dir2, 'wars', '20261216T120000.json'), 'utf8'));
  assert.equal(w.state, 'preparation');
});

test('a real ended result later replaces an inferred one', async () => {
  const dataDir = await tmp();
  await run({ fetchJson: fakeApi({ war: rawWar('inWar') }), dataDir, log: quiet });
  await run({ fetchJson: fakeApi({ war: { state: 'notInWar' } }), dataDir, log: quiet, now: AFTER_END });
  await run({ fetchJson: fakeApi({ war: rawWar('warEnded') }), dataDir, log: quiet, now: AFTER_END });
  const w = JSON.parse(await readFile(path.join(dataDir, 'wars', '20261216T120000.json'), 'utf8'));
  assert.equal(w.state, 'warEnded');
  assert.equal(w.endedInferred, undefined);
});

test('clan badge is kept (medium size), and missing badges are null', () => {
  const w = normalizeWar(rawWar());
  assert.equal(w.clan.badge, 'https://api-assets.clashofclans.com/badges/200/x.png');
  assert.equal(w.opponent.badge, null);
});

// ---- join / leave tracking ----
test('roster: first run marks everyone as already a member; joins, leaves and returns are dated', () => {
  const T0 = '2026-12-17T00:00:00Z', T1 = '2026-12-18T00:00:00Z', T2 = '2026-12-19T00:00:00Z';
  let r = updateRoster(null, [{ tag: '#A', name: 'Alice' }, { tag: '#B', name: 'Bob' }], T0);
  assert.equal(r.trackingSince, T0);
  assert.deepEqual(r.players['#A'].stints, [{ joined: null, left: null }]);

  r = updateRoster(r, [{ tag: '#A', name: 'Alice' }, { tag: '#N', name: 'Newbie' }], T1); // Bob left, Newbie joined
  assert.deepEqual(r.players['#B'].stints, [{ joined: null, left: T1 }]);
  assert.deepEqual(r.players['#N'].stints, [{ joined: T1, left: null }]);

  r = updateRoster(r, [{ tag: '#A', name: 'Alice 2' }, { tag: '#N', name: 'Newbie' }, { tag: '#B', name: 'Bob' }], T2); // Bob back
  assert.deepEqual(r.players['#B'].stints, [{ joined: null, left: T1 }, { joined: T2, left: null }]);
  assert.equal(r.players['#A'].name, 'Alice 2');

  const same = updateRoster(r, [{ tag: '#A', name: 'Alice 2' }, { tag: '#N', name: 'Newbie' }, { tag: '#B', name: 'Bob' }], '2026-12-20T00:00:00Z');
  assert.deepEqual(same, r, 'no change when nobody joined or left');
});

test('roster: town hall history keeps a baseline and dates each change', () => {
  const T0 = '2026-12-17T00:00:00Z', T1 = '2026-12-18T00:00:00Z', T2 = '2026-12-19T00:00:00Z';
  let r = updateRoster(null, [{ tag: '#A', name: 'A', townHallLevel: 17 }], T0);
  assert.deepEqual(r.players['#A'].th, [{ level: 17, at: null }]);
  r = updateRoster(r, [{ tag: '#A', name: 'A', townHallLevel: 17 }, { tag: '#N', name: 'N', townHallLevel: 12 }], T1);
  assert.deepEqual(r.players['#A'].th, [{ level: 17, at: null }], 'no change, no entry');
  assert.deepEqual(r.players['#N'].th, [{ level: 12, at: T1 }], 'a new player starts from when they joined');
  r = updateRoster(r, [{ tag: '#A', name: 'A', townHallLevel: 18 }, { tag: '#N', name: 'N' }], T2); // N's level missing: kept
  assert.deepEqual(r.players['#A'].th, [{ level: 17, at: null }, { level: 18, at: T2 }]);
  assert.deepEqual(r.players['#N'].th, [{ level: 12, at: T1 }]);

  const old = { trackingSince: T0, players: { '#A': { name: 'A', stints: [{ joined: null, left: null }] } } }; // saved before th existed
  assert.deepEqual(updateRoster(old, [{ tag: '#A', name: 'A', townHallLevel: 16 }], T1).players['#A'].th, [{ level: 16, at: null }]);
});

test('run writes roster.json, and a second identical run leaves it alone', async () => {
  const dataDir = await tmp();
  await run({ fetchJson: fakeApi(), dataDir, log: quiet, now: Date.parse('2026-12-17T05:05:30Z') });
  const roster = JSON.parse(await readFile(path.join(dataDir, 'roster.json'), 'utf8'));
  assert.equal(roster.trackingSince, '2026-12-17T05:05:30Z');
  assert.deepEqual(Object.keys(roster.players), ['#A', '#B']);
});

test('profile fields for war preference and season activity are kept', async () => {
  const dataDir = await tmp();
  const api = async (p) => {
    if (p.endsWith('/currentwar')) return { state: 'notInWar' };
    if (p.endsWith('/members')) return { items: [{ tag: '#A', name: 'Alice', role: 'member' }] };
    return { townHallLevel: 16, warStars: 900, warPreference: 'out', attackWins: 42, donations: 300, donationsReceived: 120, heroes: [] };
  };
  await run({ fetchJson: api, dataDir, log: quiet });
  const { members } = JSON.parse(await readFile(path.join(dataDir, 'members.json'), 'utf8'));
  assert.deepEqual(
    [members[0].warPreference, members[0].attackWins, members[0].donations, members[0].donationsReceived],
    ['out', 42, 300, 120]);
});

// ---------- last active ----------
const mi = (tag, over = {}) => ({ tag, donations: 10, donationsReceived: 5, builderBaseTrophies: 2000, expLevel: 150, trophies: 4000, ...over });

test('activity: first sighting starts watching, no activity yet', () => {
  const a = updateActivity(null, [mi('#A')], [], 'T1');
  assert.deepEqual(a.players['#A'].watchingSince, 'T1');
  assert.equal(a.players['#A'].lastActive, null);
});

test('activity: joining after watching began counts as activity, also for joiners saved before the fix', () => {
  let a = updateActivity(null, [mi('#A')], [], 'T1');
  a = updateActivity(a, [mi('#A'), mi('#N')], [], 'T2');
  assert.equal(a.players['#N'].lastActive, 'T2');
  assert.equal(a.players['#A'].lastActive, null);
  a.players['#N'].lastActive = null; // as saved by the old code
  a = updateActivity(a, [mi('#A'), mi('#N')], [], 'T3');
  assert.equal(a.players['#N'].lastActive, 'T2');
});

test('activity: donating, builder battles, XP and attacks count; trophies alone do not', () => {
  let a = updateActivity(null, [mi('#D'), mi('#B'), mi('#X'), mi('#T'), mi('#Q'), mi('#W')], [{ tag: '#W', attackWins: 3 }], 'T1');
  a = updateActivity(a, [
    mi('#D', { donations: 11 }), mi('#B', { builderBaseTrophies: 1980 }), mi('#X', { expLevel: 151 }),
    mi('#T', { trophies: 3950 }), mi('#Q'), mi('#W'),
  ], [{ tag: '#W', attackWins: 4 }], 'T2');
  const last = Object.fromEntries(Object.entries(a.players).map(([t, p]) => [t, p.lastActive]));
  assert.deepEqual(last, { '#D': 'T2', '#B': 'T2', '#X': 'T2', '#T': null, '#Q': null, '#W': 'T2' });
});

test('activity: season reset (donations back to 0) is not activity; leavers are dropped', () => {
  let a = updateActivity(null, [mi('#R'), mi('#L')], [], 'T1');
  a = updateActivity(a, [mi('#R', { donations: 0, donationsReceived: 0 })], [], 'T2');
  assert.equal(a.players['#R'].lastActive, null);
  assert.equal(a.players['#L'], undefined);
  a = updateActivity(a, [mi('#R', { donations: 4, donationsReceived: 0 })], [], 'T3');
  assert.equal(a.players['#R'].lastActive, 'T3');
});

test('activity: war attacks count, from the war start for old ones and from the fetch time for new ones', () => {
  const war = (attacks) => ({ startTime: '2026-12-18T15:06:04Z', clan: { members: [{ tag: '#J', attacks: Array(attacks).fill({}) }, { tag: '#K', attacks: [] }] } });
  // Attacked in a war we saw only afterwards: the war's start is the best we know
  let a = updateActivity(null, [mi('#J'), mi('#K')], [], 'T1', [war(2)]);
  assert.equal(a.players['#J'].lastActive, '2026-12-18T15:06:04Z');
  assert.equal(a.players['#K'].lastActive, null);
  // Same attacks next run: nothing new. A new attack: now.
  a = updateActivity(a, [mi('#J'), mi('#K')], [], 'T2', [war(2)]);
  assert.equal(a.players['#J'].lastActive, '2026-12-18T15:06:04Z');
  a = updateActivity(a, [mi('#J'), mi('#K')], [], 'T3', [war(3)]);
  assert.equal(a.players['#J'].lastActive, 'T3');
});

test('activity: raid attacks count, a new weekend starts again from 0, no raid data keeps the baseline', () => {
  const raid = (start, ...pairs) => ({ start, attacks: new Map(pairs) });
  // Raided in a weekend we saw only afterwards: the weekend's start is the best we know
  let a = updateActivity(null, [mi('#R'), mi('#S')], [], 'T1', [], raid('2026-12-19T07:00:00Z', ['#R', 5], ['#S', 0]));
  assert.equal(a.players['#R'].lastActive, '2026-12-19T07:00:00Z');
  assert.equal(a.players['#S'].lastActive, null);
  // Same weekend, one more attack: now. Raid API down: nothing new, baseline kept.
  a = updateActivity(a, [mi('#R'), mi('#S')], [], 'T2', [], raid('2026-12-19T07:00:00Z', ['#R', 6], ['#S', 0]));
  assert.equal(a.players['#R'].lastActive, 'T2');
  a = updateActivity(a, [mi('#R'), mi('#S')], [], 'T3', [], null);
  assert.equal(a.players['#R'].lastActive, 'T2');
  assert.equal(a.players['#R'].sig.c, 6);
  // New weekend: #S's first attack is activity even though 1 < the 6 of the weekend before
  a = updateActivity(a, [mi('#R'), mi('#S')], [], 'T4', [], raid('2026-12-26T07:00:00Z', ['#R', 0], ['#S', 1]));
  assert.equal(a.players['#S'].lastActive, 'T4');
  assert.equal(a.players['#R'].lastActive, 'T2');
});

// ---------- Clan War League ----------
const OURS = '#2J9R2R2PP';
const cwlSide = (tag, name, members = []) => ({ tag, name, stars: 0, destructionPercentage: 0, attacks: 0, badgeUrls: { medium: 'https://api-assets.clashofclans.com/badges/200/' + name + '.png' }, members });
const cwlMember = (tag, name, attacks = []) => ({ tag, name, townhallLevel: 15, mapPosition: 1, attacks });
const cwlWar = (state, { weAreFirst = true, stars = 0 } = {}) => {
  const us = cwlSide(OURS, 'Dark Angel', [cwlMember('#A', 'Alice', stars ? [{ attackerTag: '#A', defenderTag: '#X', stars, destructionPercentage: 90, order: 1 }] : [])]);
  const them = cwlSide('#OPP', 'Rivals', [cwlMember('#X', 'Xavier')]);
  return { state, teamSize: 15, preparationStartTime: '20270101T080000.000Z', startTime: '20270102T080000.000Z', endTime: '20270103T080000.000Z',
    ...(weAreFirst ? { clan: us, opponent: them } : { clan: them, opponent: us }) };
};
const group = (rounds) => ({
  state: 'inWar', season: '2027-01',
  clans: [
    { tag: OURS, name: 'Dark Angel', members: [{ tag: '#A', name: 'Alice', townHallLevel: 15 }, { tag: '#B', name: 'Bob', townHallLevel: 14 }] },
    { tag: '#OPP', name: 'Rivals', members: [] },
  ],
  rounds,
});

test('normalizeCwlWar puts our clan first, one attack each, and keeps the opponent small', () => {
  const w = normalizeCwlWar(cwlWar('inWar', { weAreFirst: false, stars: 2 }), OURS);
  assert.equal(w.clan.tag, OURS);
  assert.equal(w.clan.members[0].attacks[0].stars, 2);
  assert.deepEqual(Object.keys(w.opponent).sort(), ['badge', 'destructionPercentage', 'name', 'stars', 'tag', 'townhalls']);
  assert.equal(normalizeCwlWar({ clan: cwlSide('#P', 'P'), opponent: cwlSide('#Q', 'Q'), state: 'inWar', startTime: '20270102T080000.000Z' }, OURS), null);
});

test('no league group (404) saves nothing and does not fail', async () => {
  const dataDir = await tmp();
  const logs = [];
  const fetchJson = async () => { throw new Error('404 /clans/x/currentwar/leaguegroup: not found'); };
  await saveCwl({ fetchJson, clanTag: OURS, dataDir, log: (l) => logs.push(l) });
  assert.deepEqual(logs, ['CWL: no league group.']);
  await assert.rejects(readdir(path.join(dataDir, 'cwl')));
});

test('a league season named by its full date (as the game does) is listed too, beside older month names', async () => {
  const dataDir = await tmp();
  const save = (season) => saveCwl({ fetchJson: async () => ({ ...group([]), season }), clanTag: OURS, dataDir, log: () => {} });
  await save('2026-12');
  await save('2027-01-01');
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, 'cwl', 'index.json'), 'utf8')), { seasons: ['2027-01-01', '2026-12'] });
});

test('league season: finds our war in each round, keeps ended rounds, index lists seasons', async () => {
  const dataDir = await tmp();
  const calls = [];
  let r1 = cwlWar('warEnded', { weAreFirst: false, stars: 3 });
  const api = (rounds) => async (p) => {
    calls.push(p);
    if (p.endsWith('/leaguegroup')) return group(rounds);
    const tag = decodeURIComponent(p.split('/').pop());
    if (tag === '#R1B') return r1;
    if (tag === '#R2D') return cwlWar('inWar');
    // the other matches of the round belong to other clans
    return { state: 'inWar', startTime: '20270102T080000.000Z', clan: cwlSide('#P', 'P'), opponent: cwlSide('#Q', 'Q') };
  };
  const rounds = [{ warTags: ['#R1A', '#R1B', '#R1C', '#R1D'] }, { warTags: ['#R2A', '#R2B', '#R2C', '#R2D'] }, { warTags: ['#0', '#0', '#0', '#0'] }];
  const logs = [];
  await saveCwl({ fetchJson: api(rounds), clanTag: OURS, dataDir, log: (l) => logs.push(l) });
  const season = JSON.parse(await readFile(path.join(dataDir, 'cwl', '2027-01.json'), 'utf8'));
  assert.equal(season.rounds.length, 2); // the unscheduled round is left out
  assert.deepEqual(season.rounds.map((r) => [r.round, r.warTag, r.state]), [[1, '#R1B', 'warEnded'], [2, '#R2D', 'inWar']]);
  assert.deepEqual(season.roster.map((m) => m.tag), ['#A', '#B']);
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, 'cwl', 'index.json'), 'utf8')), { seasons: ['2027-01'] });
  assert.match(logs.at(-1), /CWL 2027-01: 2 round\(s\), saved/);

  calls.length = 0;
  r1 = null; // round 1 is ended and saved: it must not be fetched again, and round 2 goes straight to its known war
  await saveCwl({ fetchJson: api(rounds), clanTag: OURS, dataDir, log: (l) => logs.push(l) });
  assert.deepEqual(calls.filter((c) => c.includes('/wars/')).map((c) => decodeURIComponent(c.split('/').pop())), ['#R2D']);
  assert.match(logs.at(-1), /unchanged/);
});

// ---------- plan snapshots ----------
const savedWar = async (dataDir) => JSON.parse(await readFile(path.join(dataDir, 'wars', '20261216T120000.json'), 'utf8'));

test('a war in preparation gets a plan once (marks respected); a later change to the marks does not alter it', async () => {
  const dataDir = await tmp();
  const marks = { out: [{ tag: '#B' }], in: [] }; // Bob marked out
  const fetchMarks = async () => marks;
  await run({ fetchJson: fakeApi({ war: rawWar('preparation') }), dataDir, log: quiet, fetchMarks }); // first run: members not saved yet
  assert.equal((await savedWar(dataDir)).plan, undefined);
  await run({ fetchJson: fakeApi({ war: rawWar('preparation') }), dataDir, log: quiet, fetchMarks });
  assert.deepEqual((await savedWar(dataDir)).plan, { tags: ['#A'], pinned: [], added: [], out: ['#B'] });
  marks.out = [];
  marks.in = [{ tag: '#B' }]; // the roster is locked now: a later change must not rewrite the plan
  await run({ fetchJson: fakeApi({ war: rawWar('preparation') }), dataDir, log: quiet, fetchMarks });
  await run({ fetchJson: fakeApi({ war: rawWar('inWar') }), dataDir, log: quiet, fetchMarks });
  assert.deepEqual((await savedWar(dataDir)).plan, { tags: ['#A'], pinned: [], added: [], out: ['#B'] });
});

test('a failing marks call does not stop the fetch', async () => {
  const dataDir = await tmp();
  const logs = [];
  await run({ fetchJson: fakeApi({ war: rawWar('preparation') }), dataDir, log: (l) => logs.push(l), fetchMarks: async () => { throw new Error('down'); } });
  assert.ok(logs.some((l) => /Marks skipped: down/.test(l)));
  assert.ok((await savedWar(dataDir)).id);
});

test('a player ticked in by hand is saved as added, not as suggested; an unticked one is left out of the plan', async () => {
  const dataDir = await tmp();
  const fetchMarks = async () => ({ out: [], in: [], add: [{ tag: '#B' }], drop: [{ tag: '#A' }] });
  await run({ fetchJson: fakeApi({ war: rawWar('preparation') }), dataDir, log: quiet, fetchMarks }); // first run: members not saved yet
  await run({ fetchJson: fakeApi({ war: rawWar('preparation') }), dataDir, log: quiet, fetchMarks });
  const { plan } = await savedWar(dataDir);
  assert.deepEqual(plan.added, ['#B']);
  assert.ok(!plan.tags.includes('#B'));
  assert.ok(!plan.tags.includes('#A'));
});

test('a league round gets no saved plan (its In ticks last one round)', async () => {
  const dataDir = await tmp();
  const api = async (p) => {
    if (p.endsWith('/leaguegroup')) return group([{ warTags: ['#R1A', '#R1B', '#R1C', '#R1D'] }]);
    const tag = decodeURIComponent(p.split('/').pop());
    if (tag === '#R1B') return cwlWar('preparation');
    return { state: 'inWar', startTime: '20270102T080000.000Z', clan: cwlSide('#P', 'P'), opponent: cwlSide('#Q', 'Q') };
  };
  await saveCwl({ fetchJson: api, clanTag: OURS, dataDir, log: quiet });
  const saved = JSON.parse(await readFile(path.join(dataDir, 'cwl', '2027-01.json'), 'utf8'));
  assert.equal(saved.rounds[0].plan, undefined);
});

test('makeFetchMarks reads the war marks: thumbs and the lineup checkbox', async () => {
  const { makeFetchMarks } = await import('../scripts/fetch.mjs');
  const fetchImpl = async (url) => (new URL(url).pathname === '/availability'
    ? Response.json({ out: [{ tag: '#O' }], in: [{ tag: '#I' }], add: [{ tag: '#A' }], drop: [{ tag: '#D' }] })
    : new Response('nope', { status: 404 }));
  const marks = await makeFetchMarks('https://w.test', fetchImpl)();
  assert.deepEqual([marks.out, marks.in, marks.add, marks.drop].map((l) => l.map((m) => m.tag)), [['#O'], ['#I'], ['#A'], ['#D']]);
});

test('a war whose end was missed counts in the next plan (it is marked ended before the plan is built)', async () => {
  const dataDir = await tmp();
  const at = (tag, name, th, pos, n) => ({ tag, name, townhallLevel: th, mapPosition: pos,
    attacks: Array.from({ length: n }, (_, i) => ({ attackerTag: tag, defenderTag: '#X', stars: 3, destructionPercentage: 100, order: pos * 10 + i })) });
  const base = rawWar('inWar');
  const old = { ...base, clan: { ...base.clan, members: [at('#A', 'Alice', 15, 1, 0), at('#B', 'Bob', 14, 2, 2)] } }; // Alice skipped, last seen on battle day
  await run({ fetchJson: fakeApi({ war: old }), dataDir, log: quiet });
  const next = rawWar('preparation', { teamSize: 1, startTime: '20261218T120000.000Z', endTime: '20261219T120000.000Z' });
  const fetchMarks = async () => ({ out: [], in: [] });
  await run({ fetchJson: fakeApi({ war: next }), dataDir, log: quiet, now: AFTER_END, fetchMarks }); // members saved on this run
  await run({ fetchJson: fakeApi({ war: next }), dataDir, log: quiet, now: AFTER_END, fetchMarks });
  const plan = JSON.parse(await readFile(path.join(dataDir, 'wars', '20261218T120000.json'), 'utf8')).plan;
  assert.deepEqual(plan.tags, ['#B']); // with the old war counted, Bob (2 attacks) beats Alice (none); uncounted, Alice's town hall would win
});

test('the enemy\'s best attack on each of our bases is kept as defense (null when nobody attacked it)', () => {
  const raw = rawWar('inWar');
  raw.clan.members[0].bestOpponentAttack = { attackerTag: '#X', defenderTag: '#A', stars: 3, destructionPercentage: 100, order: 5, duration: 90 };
  raw.clan.members[0].opponentAttacks = 1;
  const war = normalizeWar(raw);
  assert.deepEqual(war.clan.members[0].defense, { stars: 3, destructionPercentage: 100 });
  assert.equal(war.clan.members[1].defense, null);
  assert.equal(war.opponent.members[0].defense, undefined); // the opponent side is kept small
});

test('makeFetchJson spaces out calls made at the same time', async () => {
  const { makeFetchJson } = await import('../scripts/fetch.mjs');
  const starts = [];
  const fetchImpl = async () => { starts.push(performance.now()); return { ok: true, json: async () => ({}) }; };
  const fetchJson = makeFetchJson({ apiKey: 'k', base: 'https://api.test', fetchImpl, gapMs: 30 });
  await Promise.all([1, 2, 3, 4].map((n) => fetchJson(`/${n}`)));
  assert.equal(starts.length, 4);
  assert.ok(starts[3] - starts[0] >= 80, `4 calls took ${starts[3] - starts[0]} ms`); // 3 gaps of 30, minus timer rounding
});
