import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCocTime, normalizeWar, summarizeWar } from '../scripts/lib.mjs';
import { run } from '../scripts/fetch.mjs';

const rawWar = (state = 'inWar', extra = {}) => ({
  state,
  teamSize: 2,
  attacksPerMember: 2,
  preparationStartTime: '20261215T120000.000Z',
  startTime: '20261216T120000.000Z',
  endTime: '20261217T120000.000Z',
  clan: {
    tag: '#2J9R2R2PP', name: 'Dark Angel', clanLevel: 10, stars: 5, destructionPercentage: 80, attacks: 3,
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
