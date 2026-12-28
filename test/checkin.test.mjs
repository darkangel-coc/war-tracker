import test from 'node:test';
import assert from 'node:assert/strict';
import { seasonEnd, seasonStart, missedWarStreak, attackedInWar, checkInList } from '../js/checkin.js';

test('season ends on the last Monday of the month at 05:00 UTC', () => {
  assert.equal(seasonEnd(2026, 11).toISOString(), '2026-12-28T05:00:00.000Z'); // Dec 2026
  assert.equal(seasonEnd(2026, 10).toISOString(), '2026-11-30T05:00:00.000Z'); // Nov 30 is a Monday
  assert.equal(seasonEnd(2027, 1).toISOString(), '2027-02-22T05:00:00.000Z');
});

test('season start is the previous season end', () => {
  assert.equal(seasonStart(new Date('2026-12-17T00:00:00Z')).toISOString(), '2026-11-30T05:00:00.000Z');
  assert.equal(seasonStart(new Date('2026-12-28T04:59:00Z')).toISOString(), '2026-11-30T05:00:00.000Z');
  assert.equal(seasonStart(new Date('2026-12-28T05:00:00Z')).toISOString(), '2026-12-28T05:00:00.000Z');
  assert.equal(seasonStart(new Date('2027-01-10T00:00:00Z')).toISOString(), '2026-12-28T05:00:00.000Z');
});

const war = (id, rows) => ({ id, state: 'warEnded', attacksPerMember: 2,
  clan: { members: rows.map(([tag, n]) => ({ tag, name: tag, attacks: Array.from({ length: n }, () => ({ stars: 1 })) })) } });

test('missed war streak skips wars they were not in', () => {
  const wars = [war('4', [['#A', 0]]), war('3', [['#B', 2]]), war('2', [['#A', 0]]), war('1', [['#A', 1]])];
  assert.equal(missedWarStreak(wars, '#A'), 2);
  assert.equal(missedWarStreak(wars, '#B'), 0);
});

const NOW = new Date('2026-12-20T00:00:00Z'); // season day 20
const mem = (tag, extra = {}) => ({ tag, name: tag.slice(1), role: 'member', townHallLevel: 15, attackWins: 20, donations: 100, ...extra });
// Members with normal season numbers, so the clan as a whole looks active (see activityUsable)
const crowd = ['#C1', '#C2', '#C3', '#C4'].map((t) => mem(t));
const roster = (joined = {}) => ({ trackingSince: '2026-12-16T18:05:00Z',
  players: Object.fromEntries(Object.entries(joined).map(([t, j]) => [t, { stints: [{ joined: j, left: null }] }])) });

test('needs two signs; one alone is not enough', () => {
  const members = [mem('#IDLE', { attackWins: 0, donations: 0 }), mem('#NODON', { donations: 0 }), mem('#OK')];
  const r = checkInList({ members, wars: [], roster: roster(), now: NOW });
  assert.deepEqual(r.list.map((x) => x.tag), ['#IDLE']);
  assert.deepEqual(r.list[0].reasons, ['0 attacks', '0 donations']);
  assert.equal(r.tooEarly, false);
});

test('missed wars count as a sign, and the in-game war switch is mentioned', () => {
  const wars = [war('2', [['#W', 0]]), war('1', [['#W', 0]])];
  const r = checkInList({ members: [mem('#W', { attackWins: 0, warPreference: 'out' }), ...crowd], wars, roster: roster(), now: NOW });
  assert.equal(r.list.length, 1);
  assert.deepEqual(r.list[0].reasons, ['0 attacks', 'missed 2 wars', 'war off']);
});

test('new members are left alone for 14 days', () => {
  const members = [mem('#NEW', { attackWins: 0, donations: 0 }), mem('#OLDER', { attackWins: 0, donations: 0 }), ...crowd];
  const r = checkInList({ members, wars: [], roster: roster({ '#NEW': '2026-12-10T00:00:00Z', '#OLDER': '2026-12-01T00:00:00Z' }), now: NOW });
  assert.deepEqual(r.list.map((x) => x.tag), ['#OLDER']);
});

test('early in the season, season numbers are ignored', () => {
  const early = new Date('2026-12-03T00:00:00Z'); // day 4 of the season that started Nov 30
  const r = checkInList({ members: [mem('#IDLE', { attackWins: 0, donations: 0 })], wars: [], roster: roster(), now: early });
  assert.equal(r.tooEarly, true);
  assert.equal(r.list.length, 0);
});

test('early in the season, being idle 7+ days is enough on its own, so a season reset does not clear the list', () => {
  const activity = { players: {
    '#IDLE': { watchingSince: '2026-12-16T21:05:49Z', lastActive: null }, // never seen active
    '#RECENT': { watchingSince: '2026-12-16T21:05:49Z', lastActive: '2026-12-26T00:00:00Z' },
  } };
  const members = [mem('#IDLE', { donations: 0, warPreference: 'out' }), mem('#RECENT', { donations: 0 }), ...crowd];
  const at = (t) => checkInList({ members, wars: [], roster: roster(), activity, now: new Date(t) });
  const before = at('2026-12-28T04:59:00Z');
  const after = at('2026-12-28T05:01:00Z'); // the season just reset
  assert.equal(before.tooEarly, false);
  assert.equal(after.tooEarly, true);
  assert.deepEqual(before.list.map((x) => x.tag), ['#IDLE']);
  assert.deepEqual(after.list.map((x) => x.tag), ['#IDLE']);
  assert.deepEqual(after.list[0].reasons, ['idle 11 days', 'war off']);
});

test('later in the season, being idle alone is still not enough', () => {
  const activity = { players: { '#S': { watchingSince: '2026-12-01T00:00:00Z', lastActive: '2026-12-10T00:00:00Z' } } };
  const r = checkInList({ members: [mem('#S'), ...crowd], wars: [], roster: roster(), activity, now: NOW });
  assert.equal(r.list.length, 0);
});

test('unknown season numbers never count against anyone', () => {
  const r = checkInList({ members: [mem('#X', { attackWins: null, donations: null })], wars: [], roster: null, now: NOW });
  assert.equal(r.list.length, 0);
  assert.equal(r.noData, true);
});

test('no activity for 7+ days is a sign, and shows as last active', async () => {
  const { lastActiveText, activityIsMinimum } = await import('../js/checkin.js');
  const activity = { players: {
    '#S': { watchingSince: '2026-12-01T00:00:00Z', lastActive: '2026-12-10T00:00:00Z' }, // 10 days idle
    '#F': { watchingSince: '2026-12-01T00:00:00Z', lastActive: '2026-12-19T12:00:00Z' }, // active yesterday-ish
  } };
  const members = [mem('#S', { attackWins: 0 }), mem('#F', { attackWins: 0 }), ...crowd];
  const r = checkInList({ members, wars: [], roster: roster(), activity, now: NOW });
  assert.deepEqual(r.list.map((x) => x.tag), ['#S']);
  assert.deepEqual(r.list[0].reasons, ['0 attacks', 'idle 10 days']);
  assert.equal(lastActiveText(r.list[0].seen, NOW), '10d ago');
  assert.equal(lastActiveText({ at: '2026-12-19T21:00:00Z' }, NOW), '3h ago');
  assert.equal(lastActiveText({ at: null, watchingSince: '2026-12-17T00:00:00Z' }, NOW), '3d+ ago');
  assert.equal(lastActiveText({ at: null, watchingSince: '2026-12-20T00:00:00Z' }, NOW), '—'); // watched for under a day
  assert.equal(activityIsMinimum({ at: null, watchingSince: '2026-12-17T00:00:00Z' }, NOW), true);
  assert.equal(activityIsMinimum({ at: null, watchingSince: '2026-12-20T00:00:00Z' }, NOW), false); // shows —, no plus
  assert.equal(activityIsMinimum({ at: '2026-12-19T21:00:00Z', watchingSince: '2026-12-17T00:00:00Z' }, NOW), false);
  assert.equal(activityIsMinimum(null, NOW), false);
});

test('never seen active only counts after 7 days of watching', () => {
  const activity = { players: { '#N': { watchingSince: '2026-12-17T00:00:00Z', lastActive: null } } };
  const r = checkInList({ members: [mem('#N', { attackWins: 0 }), ...crowd], wars: [], roster: roster(), activity, now: NOW });
  assert.equal(r.list.length, 0); // only 3 days of watching
});

test('a war attack in the last 7 days means active, even with 0 attack wins and 0 donations', () => {
  const live = { ...war('3', [['#WAR', 2], ['#NONE', 0]]), state: 'inWar', startTime: '2026-12-19T00:00:00Z' };
  const old = { ...war('1', [['#OLDWAR', 2]]), startTime: '2026-12-05T00:00:00Z' };
  const members = [...['#WAR', '#NONE', '#OLDWAR'].map((t) => mem(t, { attackWins: 0, donations: 0 })), ...crowd];
  const r = checkInList({ members, wars: [live, old], roster: roster(), now: NOW });
  assert.deepEqual(r.list.map((x) => x.tag).sort(), ['#NONE', '#OLDWAR']);
  assert.equal(attackedInWar([live], '#WAR', NOW), true);
  assert.equal(attackedInWar([live], '#NONE', NOW), false);
  assert.equal(attackedInWar([old], '#OLDWAR', NOW), false);
});

test('0 attacks is ignored when most of the clan shows 0 (the numbers cannot be trusted)', () => {
  const members = [mem('#A', { attackWins: 0, donations: 0 }), mem('#B', { attackWins: 0 }), mem('#C', { attackWins: 0 }), mem('#D')];
  const r = checkInList({ members, wars: [], roster: roster(), now: NOW });
  assert.equal(r.list.length, 0); // #A has only the 0 donations sign left
  const wars = [war('2', [['#A', 0]]), war('1', [['#A', 0]])];
  const r2 = checkInList({ members, wars, roster: roster(), now: NOW });
  assert.deepEqual(r2.list.map((x) => x.reasons), [['0 donations', 'missed 2 wars']]);
});
