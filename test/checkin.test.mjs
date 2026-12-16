import test from 'node:test';
import assert from 'node:assert/strict';
import { seasonEnd, seasonStart, missedWarStreak, checkInList } from '../js/checkin.js';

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
const roster = (joined = {}) => ({ trackingSince: '2026-12-16T18:05:00Z',
  players: Object.fromEntries(Object.entries(joined).map(([t, j]) => [t, { stints: [{ joined: j, left: null }] }])) });

test('needs two signs; one alone is not enough', () => {
  const members = [mem('#IDLE', { attackWins: 0, donations: 0 }), mem('#NODON', { donations: 0 }), mem('#OK')];
  const r = checkInList({ members, wars: [], roster: roster(), now: NOW });
  assert.deepEqual(r.list.map((x) => x.tag), ['#IDLE']);
  assert.deepEqual(r.list[0].reasons, ['0 multiplayer attacks this season', '0 donations this season']);
  assert.equal(r.tooEarly, false);
});

test('missed wars count as a sign, and the in-game war switch is mentioned', () => {
  const wars = [war('2', [['#W', 0]]), war('1', [['#W', 0]])];
  const r = checkInList({ members: [mem('#W', { attackWins: 0, warPreference: 'out' })], wars, roster: roster(), now: NOW });
  assert.equal(r.list.length, 1);
  assert.deepEqual(r.list[0].reasons, ['0 multiplayer attacks this season', 'used no attacks in their last 2 wars', 'war switched off in game']);
});

test('new members are left alone for 14 days', () => {
  const members = [mem('#NEW', { attackWins: 0, donations: 0 }), mem('#OLDER', { attackWins: 0, donations: 0 })];
  const r = checkInList({ members, wars: [], roster: roster({ '#NEW': '2026-12-10T00:00:00Z', '#OLDER': '2026-12-01T00:00:00Z' }), now: NOW });
  assert.deepEqual(r.list.map((x) => x.tag), ['#OLDER']);
});

test('early in the season, season numbers are ignored', () => {
  const early = new Date('2026-12-03T00:00:00Z'); // day 4 of the season that started Nov 30
  const r = checkInList({ members: [mem('#IDLE', { attackWins: 0, donations: 0 })], wars: [], roster: roster(), now: early });
  assert.equal(r.tooEarly, true);
  assert.equal(r.list.length, 0);
});

test('unknown season numbers never count against anyone', () => {
  const r = checkInList({ members: [mem('#X', { attackWins: null, donations: null })], wars: [], roster: null, now: NOW });
  assert.equal(r.list.length, 0);
  assert.equal(r.noData, true);
});
