import test from 'node:test';
import assert from 'node:assert/strict';
import { triggerWorkflow, handleRequest, makeSession, normalizeTag } from '../worker/src/index.js';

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

// Edits need the session a leader gets by confirming their API token. The tests that are not about sign-in get a valid one
// added; a test that sets `session` itself (undefined too) is left alone.
const SESSION_SECRET = 'session-secret';
const withSession = async (body) => (body?.actor && !('session' in body)
  ? { ...body, session: await makeSession({ SESSION_SECRET }, normalizeTag(body.actor), Date.parse('2026-12-16T15:00:00.000Z')) } : body);

// ---------- availability ----------
const members = [
  { tag: '#LEAD', name: 'Leader', role: 'leader' },
  { tag: '#CL1', name: 'Co', role: 'coLeader' },
  { tag: '#ELD', name: 'Elder', role: 'admin' },
  { tag: '#MEM', name: 'Member', role: 'member' },
];

function setup({ war = 'W1', extraEnv = {} } = {}) {
  const store = new Map();
  const state = { war, tokenOk: true, apiCalls: [] };
  const env = {
    ...baseEnv,
    SESSION_SECRET,
    ...extraEnv,
    AVAIL: {
      get: async (k, type) => (store.has(k) ? (type === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null),
      put: async (k, v) => { store.set(k, v); },
    },
  };
  const site = async (url, init) => {
    if (url.includes('data/index.json')) return Response.json({ wars: state.war ? [{ id: state.war }] : [] });
    if (url.includes('data/members.json')) return Response.json({ members });
    if (url.includes('/verifytoken')) {
      state.apiCalls.push({ url, headers: init?.headers, body: init?.body });
      return Response.json({ status: state.tokenOk ? 'ok' : 'invalid' });
    }
    return new Response('nope', { status: 404 });
  };
  const call = async (method, path, body, origin = 'https://darkangel-coc.github.io') => {
    const req = new Request(`https://worker.test${path}`, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(await withSession(body)) : undefined,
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
  assert.deepEqual(r.body, { out: [], in: [], add: [], drop: [] });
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

test('add marks sit beside in, swap with out, and clear separately', async () => {
  const { call } = setup();
  let r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', in: true });
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', add: true });
  assert.deepEqual(r.body.in.map((m) => m.tag), ['#MEM']); // add does not replace the survey answer
  assert.deepEqual(r.body.add.map((m) => [m.tag, m.byName]), [['#MEM', 'Leader']]);
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true });
  assert.deepEqual(r.body.add, []); // out clears add (and replaces in)
  assert.deepEqual(r.body.out.map((m) => m.tag), ['#MEM']);
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', add: true });
  assert.deepEqual(r.body.out, []); // add clears out
  assert.equal(r.body.add.length, 1);
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', add: false });
  assert.deepEqual(r.body.add, []);
  await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', add: true });
  r = await call('POST', '/availability/clear', { actor: '#LEAD', kind: 'add' });
  assert.deepEqual(r.body.add, []);
  assert.equal((await call('POST', '/availability', { actor: '#MEM', target: '#MEM', add: true })).status, 403);
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', add: 'yes' })).status, 400);
});

test('drop marks swap with add, are cleared by in and out', async () => {
  const { call } = setup();
  let r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', add: true });
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', drop: true });
  assert.deepEqual(r.body.add, []);
  assert.deepEqual(r.body.drop.map((m) => m.tag), ['#MEM']);
  assert.deepEqual(r.body.out, []); // dropped from the lineup is not marked out
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', in: true });
  assert.deepEqual(r.body.drop, []); // a yes in the survey clears the drop
  await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', drop: true });
  r = await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true });
  assert.deepEqual(r.body.drop, []);
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', drop: 1 })).status, 400);
});

test('add marks expire after a few days', async () => {
  const { call, store } = setup();
  store.set('out', JSON.stringify({ marks: {
    'pick:#MEM': { name: 'Member', by: '#LEAD', byName: 'Leader', at: '2026-12-10T00:00:00.000Z', kind: 'add' }, // 6 days before "now"
    'pick:#ELD': { name: 'Elder', by: '#LEAD', byName: 'Leader', at: '2026-12-15T00:00:00.000Z', kind: 'add' },
  } }));
  assert.deepEqual((await call('GET', '/availability')).body.add.map((m) => m.tag), ['#ELD']);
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
  assert.deepEqual((await call('GET', '/cwl/picks')).body, { out: [], in: [], add: [], drop: [] });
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
  assert.deepEqual((await call('GET', '/availability')).body, { out: [], in: [], add: [], drop: [] }); // separate from the war marks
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
  const env = { ...baseEnv, SESSION_SECRET, AVAIL: {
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
      method: 'POST', headers: { Origin: 'https://darkangel-coc.github.io', 'Content-Type': 'application/json' }, body: JSON.stringify(await withSession({ actor })),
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

// ---------- token sign-in ----------
const secrets = { COC_API_KEY: 'api-key', SESSION_SECRET };
const verify = (call, tag = '#LEAD', token = 'abc12345') => call('POST', '/auth/verify', { tag, token });

test('a leader verifies with the in-game token and gets a session; the token is not kept', async () => {
  const { call, state, store } = setup({ extraEnv: secrets });
  const r = await verify(call);
  assert.equal(r.status, 200);
  assert.equal(r.body.tag, '#LEAD');
  assert.match(r.body.session, /^\d+\.[\w-]+$/);
  assert.equal(state.apiCalls.length, 1);
  assert.equal(state.apiCalls[0].url, 'https://cocproxy.royaleapi.dev/v1/players/%23LEAD/verifytoken');
  assert.equal(state.apiCalls[0].headers.Authorization, 'Bearer api-key');
  assert.deepEqual(JSON.parse(state.apiCalls[0].body), { token: 'abc12345' });
  assert.ok(![...store.values()].some((v) => String(v).includes('abc12345')), 'the token is never saved');
  assert.ok(!JSON.stringify(r.body).includes('abc12345'));
});

test('a wrong token is refused and nothing changes', async () => {
  const { call, state } = setup({ extraEnv: secrets });
  state.tokenOk = false;
  const r = await verify(call);
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'wrong_token');
  assert.equal(r.body.session, undefined);
});

test('only leaders and co-leaders can verify; members need no token', async () => {
  const { call } = setup({ extraEnv: secrets });
  assert.equal((await verify(call, '#MEM')).status, 403);
  assert.equal((await verify(call, '#NOPE')).status, 403);
  assert.equal((await call('POST', '/auth/verify', { tag: '#LEAD', token: '!!' })).status, 400);
});

test('token sign-in says so when it is not set up', async () => {
  const { call } = setup();
  assert.equal((await verify(call)).status, 501);
});

test('the tag alone never edits or refreshes, whether the leader has verified before or not; the session does', async () => {
  const { call, store } = setup({ extraEnv: secrets });
  const paths = [['/availability', { target: '#MEM', out: true }], ['/availability/clear', {}], ['/cwl', { target: '#MEM', in: true }],
    ['/cwl/clear', {}], ['/cwl/picks', { target: '#MEM', in: true }], ['/cwl/picks/clear', {}], ['/refresh', {}]];
  const refused = async (actor) => {
    for (const [path, body] of paths) {
      const r = await call('POST', path, { actor, session: undefined, ...body });
      assert.equal(r.status, 403, path);
      assert.equal(r.body.error, 'verify_required', path);
    }
  };
  await refused('#CL1'); // never verified
  assert.equal(store.size, 0); // nothing was saved
  const { body: { session } } = await verify(call);
  await refused('#LEAD'); // verified, but this caller does not have the session
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', session, target: '#MEM', out: true })).status, 200);
  assert.equal((await call('POST', '/cwl', { actor: '#LEAD', session, target: '#MEM', in: true })).status, 200);
});

test('without the session secret nobody can edit', async () => {
  const { call } = setup({ extraEnv: { SESSION_SECRET: undefined } });
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', target: '#MEM', out: true })).status, 403);
});

test('a session is only good for its own tag, unaltered and unexpired', async () => {
  const { call } = setup({ extraEnv: secrets });
  const { body: { session } } = await verify(call);
  await verify(call, '#CL1');
  const edit = { target: '#MEM', out: true };
  assert.equal((await call('POST', '/availability', { actor: '#CL1', session, ...edit })).status, 403); // someone else's session
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', session: session.slice(0, -2) + 'xx', ...edit })).status, 403);
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', session: '1.' + session.split('.')[1], ...edit })).status, 403);
  assert.equal((await call('POST', '/availability', { actor: '#LEAD', session: undefined, ...edit })).status, 403);
});

test('a demoted verified leader cannot edit even with a valid session', async () => {
  const { call } = setup({ extraEnv: secrets });
  const { body: { session } } = await verify(call, '#CL1');
  members.find((m) => m.tag === '#CL1').role = 'member';
  try {
    assert.equal((await call('POST', '/availability', { actor: '#CL1', session, target: '#MEM', out: true })).status, 403);
  } finally {
    members.find((m) => m.tag === '#CL1').role = 'coLeader';
  }
});

test('verify tries are limited per tag', async () => {
  const { call, state } = setup({ extraEnv: secrets });
  state.tokenOk = false;
  for (let i = 0; i < 8; i++) assert.equal((await verify(call)).status, 403);
  assert.equal((await verify(call)).status, 429);
  assert.equal(state.apiCalls.length, 8, 'the 9th try never reaches the API');
});
