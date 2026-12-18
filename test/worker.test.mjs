import test from 'node:test';
import assert from 'node:assert/strict';
import { triggerWorkflow, handleRequest, normalizeTag } from '../worker/src/index.js';

const baseEnv = {
  GITHUB_REPO: 'darkangel-coc/war-tracker', WORKFLOW_FILE: 'fetch.yml', GITHUB_TOKEN: 'secret-token',
  SITE_URL: 'https://site.test/war-tracker', ALLOWED_ORIGINS: 'https://darkangel-coc.github.io',
};

// ---------- timer ----------
test('posts a workflow_dispatch for main with the token', async () => {
  let seen;
  await triggerWorkflow(baseEnv, async (url, init) => { seen = { url, init }; return new Response(null, { status: 204 }); });
  assert.equal(seen.url, 'https://api.github.com/repos/darkangel-coc/war-tracker/actions/workflows/fetch.yml/dispatches');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.Authorization, 'Bearer secret-token');
  assert.deepEqual(JSON.parse(seen.init.body), { ref: 'main' });
});

test('throws with the status when GitHub refuses', async () => {
  await assert.rejects(
    triggerWorkflow(baseEnv, async () => new Response('Bad credentials', { status: 401 })),
    /401 Bad credentials/,
  );
});

// ---------- availability ----------
const members = [
  { tag: '#LEAD', name: 'Leader', role: 'leader' },
  { tag: '#CL1', name: 'Co', role: 'coLeader' },
  { tag: '#ELD', name: 'Elder', role: 'admin' },
  { tag: '#MEM', name: 'Member', role: 'member' },
];

function setup({ war = 'W1', extraEnv = {} } = {}) {
  const store = new Map();
  const state = { war };
  const env = {
    ...baseEnv,
    ...extraEnv,
    AVAIL: {
      get: async (k, type) => (store.has(k) ? (type === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null),
      put: async (k, v) => { store.set(k, v); },
    },
  };
  const site = async (url) => {
    if (url.includes('data/index.json')) return Response.json({ wars: state.war ? [{ id: state.war }] : [] });
    if (url.includes('data/members.json')) return Response.json({ members });
    return new Response('nope', { status: 404 });
  };
  const call = async (method, path, body, origin = 'https://darkangel-coc.github.io') => {
    const req = new Request(`https://worker.test${path}`, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const res = await handleRequest(req, env, site, () => '2026-12-16T15:00:00.000Z');
    return { status: res.status, headers: res.headers, body: res.status === 204 ? null : await res.json() };
  };
  return { call, state, store };
}

test('normalizeTag accepts sloppy input and rejects junk', () => {
  assert.equal(normalizeTag(' co1 '), '#C01'); // letter O becomes zero, like the site gate
  assert.equal(normalizeTag('#lead'), '#LEAD');
  assert.equal(normalizeTag('<script>'), '');
});

test('anyone can read; the list starts empty', async () => {
  const { call } = setup();
  const r = await call('GET', '/availability');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { out: [], in: [] });
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://darkangel-coc.github.io');
});

test('a co-leader can mark a member out and back in', async () => {
  const { call } = setup();
  let r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.out, [{ tag: '#MEM', name: 'Member', by: '#LEAD', byName: 'Leader', at: '2026-12-16T15:00:00.000Z' }]);
  r = await call('GET', '/availability');
  assert.equal(r.body.out.length, 1);
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: false });
  assert.deepEqual(r.body.out, []);
});

test('in marks pin a player, replace an out mark, and clear separately', async () => {
  const { call } = setup();
  await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true });
  let r = await call('POST', '/availability', { actor: '#CL1', target: '#MEM', in: true });
  assert.deepEqual(r.body.out, []); // in replaces out
  assert.deepEqual(r.body.in.map((m) => [m.tag, m.byName]), [['#MEM', 'Co']]);
  r = await call('POST', '/availability', { actor: '#CL1', target: '#MEM', out: false });
  assert.equal(r.body.in.length, 1); // "back in" on the out list does not touch an in mark
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#ELD', out: true });
  r = await call('POST', '/availability/clear', { actor: '#LEAD', kind: 'in' });
  assert.deepEqual(r.body.in, []);
  assert.deepEqual(r.body.out.map((m) => m.tag), ['#ELD']); // clearing in leaves out alone
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', in: true });
  r = await call('POST', '/availability/clear', { actor: '#LEAD' });
  assert.deepEqual(r.body.out, []); // default clear is the out list
  assert.equal(r.body.in.length, 1);
  assert.equal((await call('POST', '/availability', { actor: '#MEM', target: '#MEM', in: true })).status, 403);
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', in: 'yes' })).status, 400);
});

test('in marks expire after a few days', async () => {
  const { call, store } = setup();
  store.set('out', JSON.stringify({ marks: {
    '#MEM': { name: 'Member', by: '#LEAD', byName: 'Leader', at: '2026-12-10T00:00:00.000Z', kind: 'in' }, // 6 days before "now"
    '#ELD': { name: 'Elder', by: '#LEAD', byName: 'Leader', at: '2026-12-15T00:00:00.000Z', kind: 'in' },
  } }));
  assert.deepEqual((await call('GET', '/availability')).body.in.map((m) => m.tag), ['#ELD']);
});

test('CWL picks: own list apart from the war marks, same rules, last all season', async () => {
  const { call, store } = setup();
  assert.deepEqual((await call('GET', '/cwl/picks')).body, { out: [], in: [] });
  // the same player can be out of a war and in for the league
  await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true });
  let r = await call('POST', '/cwl/picks', { actor: '#CL1', target: '#MEM', in: true });
  assert.deepEqual(r.body.in.map((m) => [m.tag, m.byName]), [['#MEM', 'Co']]);
  assert.deepEqual(r.body.out, []);
  assert.deepEqual((await call('GET', '/availability')).body.out.map((m) => m.tag), ['#MEM']); // war marks untouched
  assert.deepEqual((await call('GET', '/availability')).body.in, []);
  // in and out exclude each other inside the league list
  r = await call('POST', '/cwl/picks', { actor: '#CL1', target: '#MEM', out: true });
  assert.deepEqual([r.body.in.length, r.body.out.length], [0, 1]);
  // only leaders and co-leaders; bad input
  assert.equal((await call('POST', '/cwl/picks', { actor: '#ELD', target: '#MEM', in: true })).status, 403);
  assert.equal((await call('POST', '/cwl/picks', { actor: '#LEAD', target: '#GONE', in: true })).status, 400);
  assert.equal((await call('POST', '/cwl/picks', { actor: '#LEAD', target: '#MEM', in: 'yes' })).status, 400);
  // clearing the league list leaves the war marks alone
  r = await call('POST', '/cwl/picks/clear', { actor: '#LEAD', kind: 'out' });
  assert.deepEqual(r.body.out, []);
  assert.equal((await call('GET', '/availability')).body.out.length, 1);
  // both kinds expire after the season length, not after 3 days
  store.set('cwlpicks', JSON.stringify({ marks: {
    '#MEM': { name: 'Member', by: '#LEAD', byName: 'Leader', at: '2026-12-10T00:00:00.000Z', kind: 'in' }, // 6 days old: still live
    '#ELD': { name: 'Elder', by: '#LEAD', byName: 'Leader', at: '2026-11-01T00:00:00.000Z', kind: 'out' }, // 45 days old: gone
  } }));
  r = await call('GET', '/cwl/picks');
  assert.deepEqual([r.body.in.map((m) => m.tag), r.body.out.map((m) => m.tag)], [['#MEM'], []]);
});

test('CWL sign-ups: anyone reads, leaders change, own list, expire, clear', async () => {
  const { call, store } = setup();
  assert.deepEqual((await call('GET', '/cwl')).body, { cwl: [] });
  let r = await call('POST', '/cwl', { actor: '#LEAD', target: '#MEM', in: true });
  assert.deepEqual(r.body.cwl.map((m) => [m.tag, m.byName]), [['#MEM', 'Leader']]);
  assert.deepEqual((await call('GET', '/availability')).body, { out: [], in: [] }); // separate from the war marks
  assert.equal((await call('POST', '/cwl', { actor: '#ELD', target: '#MEM', in: true })).status, 403);
  assert.equal((await call('POST', '/cwl', { actor: '#LEAD', target: '#GONE', in: true })).status, 400);
  assert.equal((await call('POST', '/cwl', { actor: '#LEAD', target: '#MEM', in: 'yes' })).status, 400);
  r = await call('POST', '/cwl', { actor: '#CL1', target: '#MEM', in: false });
  assert.deepEqual(r.body.cwl, []);
  store.set('cwl', JSON.stringify({ marks: {
    '#MEM': { name: 'Member', by: '#LEAD', byName: 'Leader', at: '2026-11-01T00:00:00.000Z' }, // 45 days before "now"
    '#ELD': { name: 'Elder', by: '#LEAD', byName: 'Leader', at: '2026-12-10T00:00:00.000Z' },
  } }));
  assert.deepEqual((await call('GET', '/cwl')).body.cwl.map((m) => m.tag), ['#ELD']);
  assert.equal((await call('POST', '/cwl/clear', { actor: '#MEM' })).status, 403);
  assert.deepEqual((await call('POST', '/cwl/clear', { actor: '#LEAD' })).body, { cwl: [] });
  assert.equal((await call('DELETE', '/cwl')).status, 405);
});

test('elders, members and unknown tags cannot change the list', async () => {
  const { call } = setup();
  for (const actor of ['#ELD', '#MEM', '#NOPE', '']) {
    const r = await call('POST', '/availability', { actor, target: '#MEM', out: true });
    assert.equal(r.status, 403, actor);
  }
});

test('bad requests are refused', async () => {
  const { call } = setup();
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', target: '#GONE', out: true })).status, 400);
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: 'yes' })).status, 400);
  assert.equal((await call('DELETE', '/availability')).status, 405);
  assert.equal((await call('GET', '/other')).status, 404);
});

test('marks stay across wars until someone ticks the player back in', async () => {
  const { call, state } = setup({ war: 'W1' });
  await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true });
  state.war = 'W2';
  state.war = 'W3';
  assert.equal((await call('GET', '/availability')).body.out.length, 1);
});

test('players who left the clan drop off the list on the next change', async () => {
  const { call, store } = setup();
  store.set('out', JSON.stringify({ marks: { '#LEFT': { name: 'Gone', by: '#LEAD', byName: 'Leader', at: 'x' } } }));
  const r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true });
  assert.deepEqual(r.body.out.map((m) => m.tag), ['#MEM']);
});

test('clear empties the list, leaders only', async () => {
  const { call } = setup();
  await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true });
  assert.equal((await call('POST', '/availability/clear', { actor: '#MEM' })).status, 403);
  assert.deepEqual((await call('POST', '/availability/clear', { actor: '#CL1' })).body.out, []);
});

test('preflight answers allowed origins only', async () => {
  const { call } = setup();
  const ok = await call('OPTIONS', '/availability');
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://darkangel-coc.github.io');
  const other = await call('OPTIONS', '/availability', null, 'https://evil.test');
  assert.equal(other.headers.get('Access-Control-Allow-Origin'), null);
});


test('EXTRA_EDITORS lets a listed member edit, and only members', async () => {
  const plain = setup();
  assert.equal((await plain.call('POST', '/availability', { actor: '#ELD', target: '#MEM', out: true })).status, 403);
  const withExtra = setup({ extraEnv: { EXTRA_EDITORS: 'eld, #NOTAMEMBER' } });
  assert.equal((await withExtra.call('POST', '/availability', { actor: '#ELD', target: '#MEM', out: true })).status, 200);
  assert.equal((await withExtra.call('POST', '/availability', { actor: '#NOTAMEMBER', target: '#MEM', out: true })).status, 403);
});

// ---------- refresh now ----------
function refreshSetup() {
  const store = new Map();
  const dispatched = [];
  let clock = '2026-12-16T15:00:00.000Z';
  const env = { ...baseEnv, AVAIL: {
    get: async (k) => store.get(k) ?? null,
    put: async (k, v) => { store.set(k, v); },
  } };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('data/members.json')) return Response.json({ members });
    if (u.endsWith('/dispatches')) { dispatched.push(JSON.parse(init.body)); return new Response(null, { status: 204 }); }
    return new Response('nope', { status: 404 });
  };
  const call = async (actor) => {
    const req = new Request('https://worker.test/refresh', {
      method: 'POST', headers: { Origin: 'https://darkangel-coc.github.io', 'Content-Type': 'application/json' }, body: JSON.stringify({ actor }),
    });
    const res = await handleRequest(req, env, fetchImpl, () => clock);
    return { status: res.status, body: await res.json() };
  };
  return { call, dispatched, setClock: (c) => { clock = c; } };
}

test('refresh: leaders start a forced fetch; members cannot', async () => {
  const t = refreshSetup();
  assert.equal((await t.call('#MEM')).status, 403);
  assert.equal(t.dispatched.length, 0);
  const r = await t.call('#CL1');
  assert.equal(r.status, 200);
  assert.deepEqual(t.dispatched, [{ ref: 'main', inputs: { force: 'true' } }]);
});

test('refresh: once per 5 minutes for the whole clan', async () => {
  const t = refreshSetup();
  assert.equal((await t.call('#LEAD')).status, 200);
  t.setClock('2026-12-16T15:03:00.000Z');
  const again = await t.call('#CL1'); // a different leader, 3 minutes later
  assert.equal(again.status, 429);
  assert.equal(again.body.message, 'Try again in 2m');
  t.setClock('2026-12-16T15:05:00.000Z');
  assert.equal((await t.call('#CL1')).status, 200);
  assert.equal(t.dispatched.length, 2);
});
