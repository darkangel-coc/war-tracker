import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptPayload, vapidAuth, isPushEndpoint, fromB64url, b64url, publicKeyFromJwk } from '../worker/src/push.js';
import { planReminders, planWarEnded, missedText } from '../worker/src/reminders.js';
import { handleRequest, sendReminders } from '../worker/src/index.js';

const subtle = crypto.subtle;
const enc = new TextEncoder();
const HOUR = 3600 * 1000;

// ---------- a fake browser: makes a subscription and can decrypt what it receives (RFC 8291, receiver side) ----------
async function fakeBrowser(endpoint = 'https://fcm.googleapis.com/fcm/send/abc123') {
  const keys = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await subtle.exportKey('raw', keys.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const subscription = { endpoint, keys: { p256dh: b64url(uaPublic), auth: b64url(auth) } };

  const hmac = async (key, data) => new Uint8Array(await subtle.sign('HMAC', await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data));
  const expand = async (prk, info, n) => (await hmac(prk, new Uint8Array([...info, 1]))).slice(0, n);
  async function decrypt(body) {
    const salt = body.slice(0, 16);
    const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
    const idlen = body[20];
    const asPublic = body.slice(21, 21 + idlen);
    const cipher = body.slice(21 + idlen);
    const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, keys.privateKey, 256));
    const ikm = await expand(await hmac(auth, ecdh), new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]), 32);
    const prk = await hmac(salt, ikm);
    const cek = await expand(prk, enc.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await expand(prk, enc.encode('Content-Encoding: nonce\0'), 12);
    const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
    assert.equal(plain.at(-1), 2, 'last-record delimiter');
    return { rs, idlen, text: new TextDecoder().decode(plain.slice(0, -1)) };
  }
  return { subscription, decrypt };
}

async function vapidJwk() {
  const k = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return subtle.exportKey('jwk', k.privateKey);
}

// ---------- encryption and VAPID ----------
test('payload encrypts so the subscribed browser can decrypt it', async () => {
  const b = await fakeBrowser();
  const body = await encryptPayload(b.subscription, '{"title":"Hi ✨"}');
  const out = await b.decrypt(body);
  assert.equal(out.text, '{"title":"Hi ✨"}');
  assert.equal(out.rs, 4096);
  assert.equal(out.idlen, 65);
});

test('VAPID header is a valid ES256 JWT for the push service origin', async () => {
  const jwk = await vapidJwk();
  const header = await vapidAuth('https://web.push.apple.com/abc/def', jwk, 'https://example.org/site', 1_000_000);
  const [, t, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, publicKeyFromJwk(jwk));
  const [h, c, sig] = t.split('.');
  const claims = JSON.parse(new TextDecoder().decode(fromB64url(c)));
  assert.deepEqual(claims, { aud: 'https://web.push.apple.com', exp: 1_000_000 + 12 * 3600, sub: 'https://example.org/site' });
  const pub = await subtle.importKey('raw', fromB64url(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, fromB64url(sig), enc.encode(`${h}.${c}`)));
});

test('only real push services are accepted as endpoints', () => {
  assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/x'));
  assert.ok(isPushEndpoint('https://web.push.apple.com/QK/abc'));
  assert.ok(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'));
  assert.ok(!isPushEndpoint('http://fcm.googleapis.com/x'));
  assert.ok(!isPushEndpoint('https://evil.example/fcm.googleapis.com'));
  assert.ok(!isPushEndpoint('https://push.apple.com.evil.example/x'));
  assert.ok(!isPushEndpoint('not a url'));
});

// ---------- reminder rules ----------
const START = Date.parse('2026-12-16T15:15:00Z');
const END = START + 24 * HOUR;
const war = (members) => ({
  id: 'W1', state: 'inWar', attacksPerMember: 2, startTime: new Date(START).toISOString(), endTime: new Date(END).toISOString(),
  opponent: { name: 'Pakistan' }, clan: { members },
});
const m = (tag, attacks) => ({ tag, name: tag, attacks: Array.from({ length: attacks }, () => ({ stars: 3 })) });

test('battle-day start reminder only in the first 2 hours, only with attacks left', () => {
  const w = war([m('#AAA', 0), m('#BBB', 2)]);
  const early = planReminders({ war: w, now: START + 70 * 60 * 1000 });
  assert.deepEqual(early.map((r) => `${r.kind}:${r.tag}`), ['start:#AAA']);
  assert.match(early[0].body, /2 attacks to use/);
  assert.equal(planReminders({ war: w, now: START + 3 * HOUR }).length, 0);
});

test('ending reminder in the last 3.5 hours for players with attacks left', () => {
  const w = war([m('#AAA', 1), m('#BBB', 2), m('#CCC', 0)]);
  const r = planReminders({ war: w, now: END - (2 * HOUR + 50 * 60 * 1000) });
  assert.deepEqual(r.map((x) => `${x.kind}:${x.tag}`), ['ending:#AAA', 'ending:#CCC']);
  assert.equal(r[0].title, 'War ends in about 3 hours');
  assert.equal(r[0].body, 'You still have 1 attack vs Pakistan.');
  assert.equal(planReminders({ war: w, now: END - 5 * HOUR }).length, 0);
  assert.equal(planReminders({ war: w, now: END + 1000 }).length, 0);
});

test('already sent, marked out, or not in battle: no reminder', () => {
  const w = war([m('#AAA', 0), m('#BBB', 0)]);
  const now = END - 2 * HOUR;
  assert.deepEqual(planReminders({ war: w, now, sent: new Set(['ending:#AAA']), out: new Set(['#BBB']) }), []);
  assert.deepEqual(planReminders({ war: { ...w, state: 'preparation' }, now }), []);
  assert.deepEqual(planReminders({ war: { ...w, state: 'warEnded' }, now }), []);
});

// ---------- Worker: subscribe + timer ----------
async function setup({ pushStatus = 201 } = {}) {
  const store = new Map(); // key -> { value, metadata }
  const jwk = await vapidJwk();
  const members = [{ tag: '#AAA', name: 'Alpha', role: 'member' }, { tag: '#BBB', name: 'Bravo', role: 'member' }, { tag: '#LLL', name: 'Lead', role: 'coLeader' }];
  const state = { war: war([m('#AAA', 0), m('#BBB', 1)]), pushes: [], pushStatus, newer: [] };
  const env = {
    SITE_URL: 'https://site.test/war-tracker', ALLOWED_ORIGINS: 'https://darkangel-coc.github.io',
    VAPID_PRIVATE_JWK: JSON.stringify(jwk), VAPID_SUBJECT: 'https://site.test/war-tracker',
    AVAIL: {
      get: async (k, type) => (store.has(k) ? (type === 'json' ? JSON.parse(store.get(k).value) : store.get(k).value) : null),
      put: async (k, v, opts = {}) => { store.set(k, { value: v, metadata: opts.metadata }); },
      delete: async (k) => { store.delete(k); },
      list: async ({ prefix }) => ({ keys: [...store].filter(([k]) => k.startsWith(prefix)).map(([name, v]) => ({ name, metadata: v.metadata })), list_complete: true }),
    },
  };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('data/members.json')) return Response.json({ members });
    if (u.includes('data/index.json')) return Response.json({ wars: [{ id: 'W0', state: 'warEnded' }, { id: 'W1', state: state.war.state }, ...state.newer] });
    if (u.includes('data/wars/W1.json')) return Response.json(state.war);
    if (init.method === 'POST' && u.startsWith('https://fcm.googleapis.com/')) {
      state.pushes.push({ url: u, headers: init.headers, body: init.body });
      return new Response('', { status: state.pushStatus });
    }
    return new Response('nope', { status: 404 });
  };
  const call = (path, body) => handleRequest(new Request(`https://worker.test${path}`, {
    method: 'POST', headers: { Origin: 'https://darkangel-coc.github.io', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), env, fetchImpl, () => '2026-12-16T16:00:00.000Z');
  return { env, store, state, fetchImpl, call };
}

test('subscribe: clan member is stored and gets a test push they can decrypt', async () => {
  const t = await setup();
  const b = await fakeBrowser();
  const res = await t.call('/push/subscribe', { tag: 'aaa', subscription: b.subscription });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://darkangel-coc.github.io');
  const subs = [...t.store].filter(([k]) => k.startsWith('sub:'));
  assert.equal(subs.length, 1);
  assert.deepEqual(subs[0][1].metadata.tags, ['#AAA']);
  assert.equal(t.state.pushes.length, 1);
  assert.equal(t.state.pushes[0].headers['Content-Encoding'], 'aes128gcm');
  const msg = JSON.parse((await b.decrypt(t.state.pushes[0].body)).text);
  assert.equal(msg.title, 'War reminders are on');
  assert.match(msg.body, /Alpha/);
});

test('subscribe: non-members and non-push URLs are refused, nothing stored or sent', async () => {
  const t = await setup();
  const b = await fakeBrowser();
  assert.equal((await t.call('/push/subscribe', { tag: '#ZZZ', subscription: b.subscription })).status, 403);
  const evil = { ...b.subscription, endpoint: 'https://evil.example/x' };
  assert.equal((await t.call('/push/subscribe', { tag: '#AAA', subscription: evil })).status, 400);
  assert.equal(t.store.size, 0);
  assert.equal(t.state.pushes.length, 0);
});

test('subscribe: a device that rejects the test push is not kept', async () => {
  const t = await setup({ pushStatus: 410 });
  const b = await fakeBrowser();
  assert.equal((await t.call('/push/subscribe', { tag: '#AAA', subscription: b.subscription })).status, 502);
  assert.equal(t.store.size, 0);
});

test('unsubscribe removes the device', async () => {
  const t = await setup();
  const b = await fakeBrowser();
  await t.call('/push/subscribe', { tag: '#AAA', subscription: b.subscription });
  assert.equal((await t.call('/push/unsubscribe', { endpoint: b.subscription.endpoint })).status, 200);
  assert.equal([...t.store.keys()].filter((k) => k.startsWith('sub:')).length, 0);
});

test('timer sends due reminders once, skips players marked out, drops expired devices', async () => {
  const t = await setup();
  const a = await fakeBrowser('https://fcm.googleapis.com/fcm/send/aaa');
  const b = await fakeBrowser('https://fcm.googleapis.com/fcm/send/bbb');
  await t.call('/push/subscribe', { tag: '#AAA', subscription: a.subscription });
  await t.call('/push/subscribe', { tag: '#BBB', subscription: b.subscription });
  t.state.pushes.length = 0;

  const now = END - 2 * HOUR;
  const c1 = await sendReminders(t.env, t.fetchImpl, now);
  assert.deepEqual(c1, { due: 2, sent: 2, gone: 0, failed: 0 });
  const msgA = JSON.parse((await a.decrypt(t.state.pushes.find((p) => p.url.endsWith('aaa')).body)).text);
  assert.equal(msgA.body, 'You still have 2 attacks vs Pakistan.');
  assert.equal(msgA.url, 'https://site.test/war-tracker/#current');

  // Same hour again: nothing new
  assert.deepEqual(await sendReminders(t.env, t.fetchImpl, now + 60_000), { due: 0, sent: 0, gone: 0, failed: 0 });

  // New war: #B is marked out, #A's device has expired
  t.state.war = { ...war([m('#AAA', 0), m('#BBB', 0)]), id: 'W1' };
  await t.env.AVAIL.delete('sent:W1');
  await t.env.AVAIL.put('out', JSON.stringify({ marks: { '#BBB': { name: 'Bravo' } } }));
  t.state.pushStatus = 410;
  const c3 = await sendReminders(t.env, t.fetchImpl, now);
  assert.deepEqual(c3, { due: 1, sent: 0, gone: 1, failed: 0 });
  assert.equal([...t.store.keys()].filter((k) => k.startsWith('sub:')).length, 1);
});

test('timer does nothing when no war is in battle day', async () => {
  const t = await setup();
  t.state.war = { ...t.state.war, state: 'preparation' };
  assert.deepEqual(await sendReminders(t.env, t.fetchImpl, START), { due: 0, sent: 0, gone: 0, failed: 0 });
});

// ---------- "war ended" notice for leaders ----------
const ended = (over = {}) => ({ ...war([m('#AAA', 2)]), state: 'warEnded',
  clan: { stars: 45, destructionPercentage: 90, members: [] }, opponent: { name: 'Pakistan', stars: 40, destructionPercentage: 80 }, ...over });

test('war ended: leaders told once, with the result, only while it is the latest war', () => {
  const w = ended();
  const r = planWarEnded({ war: w, latestId: 'W1', leaders: ['#LLL', '#MMM'], now: END + HOUR });
  assert.deepEqual(r.map((x) => x.tag), ['#LLL', '#MMM']);
  assert.equal(r[0].title, 'War vs Pakistan ended: Won 45–40');
  assert.equal(r[0].body, 'Everyone used all their attacks. Time to start the next war search.');
  assert.deepEqual(planWarEnded({ war: w, latestId: 'W1', leaders: ['#LLL'], sent: new Set(['ended:#LLL']), now: END + HOUR }), []);
  assert.deepEqual(planWarEnded({ war: w, latestId: 'W2', leaders: ['#LLL'], now: END + HOUR }), [], 'next war already started');
  assert.deepEqual(planWarEnded({ war: w, latestId: 'W1', leaders: ['#LLL'], now: END + 7 * HOUR }), [], 'too long ago');
  assert.deepEqual(planWarEnded({ war: { ...w, state: 'inWar' }, latestId: 'W1', leaders: ['#LLL'], now: END + HOUR }), []);
});

test('war ended: result uses destruction on equal stars', () => {
  const tie = (x, y) => planWarEnded({ war: ended({ clan: { stars: 40, destructionPercentage: x }, opponent: { name: 'P', stars: 40, destructionPercentage: y } }), latestId: 'W1', leaders: ['#LLL'], now: END + HOUR })[0].title;
  assert.equal(tie(80, 70), 'War vs P ended: Won 40–40');
  assert.equal(tie(70, 80), 'War vs P ended: Lost 40–40');
  assert.equal(tie(75, 75), 'War vs P ended: Draw 40–40');
});

test('timer: war ended goes to subscribed leaders only, links to Past wars, not repeated', async () => {
  const t = await setup();
  const member = await fakeBrowser('https://fcm.googleapis.com/fcm/send/mem');
  const lead = await fakeBrowser('https://fcm.googleapis.com/fcm/send/lead');
  await t.call('/push/subscribe', { tag: '#AAA', subscription: member.subscription });
  await t.call('/push/subscribe', { tag: '#LLL', subscription: lead.subscription });
  t.state.pushes.length = 0;
  t.state.war = ended();

  assert.deepEqual(await sendReminders(t.env, t.fetchImpl, END + HOUR), { due: 1, sent: 1, gone: 0, failed: 0 });
  assert.equal(t.state.pushes.length, 1);
  assert.ok(t.state.pushes[0].url.endsWith('/lead'));
  const msg = JSON.parse((await lead.decrypt(t.state.pushes[0].body)).text);
  assert.equal(msg.title, 'War vs Pakistan ended: Won 45–40');
  assert.equal(msg.url, 'https://site.test/war-tracker/#past');
  assert.deepEqual(await sendReminders(t.env, t.fetchImpl, END + 2 * HOUR), { due: 0, sent: 0, gone: 0, failed: 0 });
});

test('timer: no war-ended notice once the next war has started', async () => {
  const t = await setup();
  const lead = await fakeBrowser('https://fcm.googleapis.com/fcm/send/lead');
  await t.call('/push/subscribe', { tag: '#LLL', subscription: lead.subscription });
  t.state.pushes.length = 0;
  t.state.war = ended();
  t.state.newer = [{ id: 'W2', state: 'preparation' }];
  assert.deepEqual(await sendReminders(t.env, t.fetchImpl, END + HOUR), { due: 0, sent: 0, gone: 0, failed: 0 });
  assert.equal(t.state.pushes.length, 0);
});

test('war ended: missed attacks listed, most missed first, long lists cut', () => {
  const mem = (name, n) => ({ tag: `#${name}`, name, attacks: Array.from({ length: n }, () => ({ stars: 2 })) });
  const w = { attacksPerMember: 2, clan: { members: [mem('Ann', 2), mem('Bob', 1), mem('Cat', 0), mem('Dan', 0)] } };
  assert.equal(missedText(w), 'Missed: Cat (2), Dan (2), Bob (1).');
  const many = { attacksPerMember: 2, clan: { members: Array.from({ length: 10 }, (_, i) => mem(`P${i}`, 1)) } };
  assert.match(missedText(many), /^Missed: P0 \(1\), .*P7 \(1\) and 2 more\.$/);
  const r = planWarEnded({ war: ended({ clan: { stars: 45, destructionPercentage: 90, members: w.clan.members } }), latestId: 'W1', leaders: ['#LLL'], now: END + HOUR });
  assert.equal(r[0].body, 'Missed: Cat (2), Dan (2), Bob (1). Time to start the next war search.');
});

test('subscribe: one device can follow several of the player\'s accounts', async () => {
  const t = await setup();
  const b = await fakeBrowser();
  assert.equal((await t.call('/push/subscribe', { tags: ['#AAA', 'bbb'], subscription: b.subscription })).status, 200);
  const sub = [...t.store].find(([k]) => k.startsWith('sub:'))[1];
  assert.deepEqual(sub.metadata.tags, ['#AAA', '#BBB']);
  assert.match(JSON.parse((await b.decrypt(t.state.pushes[0].body)).text).body, /Alpha and Bravo/);
  // changing the accounts later sends no second test push
  assert.equal((await t.call('/push/subscribe', { tags: ['#BBB'], subscription: b.subscription })).status, 200);
  assert.equal(t.state.pushes.length, 1);
  assert.deepEqual([...t.store].find(([k]) => k.startsWith('sub:'))[1].metadata.tags, ['#BBB']);
  // a tag that is not in the clan, or too many tags, is refused
  assert.equal((await t.call('/push/subscribe', { tags: ['#AAA', '#ZZZ'], subscription: b.subscription })).status, 403);
  assert.equal((await t.call('/push/subscribe', { tags: ['#AAA', '#BBB', '#LLL', '#CCC', '#DDD', '#EEE'], subscription: b.subscription })).status, 400);
});

test('timer: a device with two accounts gets one labelled reminder per account', async () => {
  const t = await setup();
  const b = await fakeBrowser();
  await t.call('/push/subscribe', { tags: ['#AAA', '#BBB'], subscription: b.subscription });
  t.state.pushes.length = 0;
  const c = await sendReminders(t.env, t.fetchImpl, END - 2 * HOUR);
  assert.equal(c.sent, 2);
  const msgs = await Promise.all(t.state.pushes.map(async (p) => JSON.parse((await b.decrypt(p.body)).text)));
  assert.deepEqual(msgs.map((x) => x.title.split(':')[0]).sort(), ['#AAA', '#BBB']); // war names in this fixture are the tags
  assert.notEqual(msgs[0].tag, msgs[1].tag, 'separate notifications, one does not replace the other');
});

test('timer: old one-account subscriptions still get reminders', async () => {
  const t = await setup();
  const b = await fakeBrowser();
  await t.call('/push/subscribe', { tag: '#AAA', subscription: b.subscription });
  const [k, v] = [...t.store].find(([key]) => key.startsWith('sub:'));
  const { tags, ...old } = v.metadata;
  t.store.set(k, { value: '', metadata: { ...old, tag: '#AAA' } });
  t.state.pushes.length = 0;
  const c = await sendReminders(t.env, t.fetchImpl, END - 2 * HOUR);
  assert.equal(c.sent, 1);
  assert.doesNotMatch(JSON.parse((await b.decrypt(t.state.pushes[0].body)).text).title, /^#AAA:/);
});
