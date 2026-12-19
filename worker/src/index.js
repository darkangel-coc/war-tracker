// war-tracker Worker
//  1. Timer: asks GitHub to start the "Fetch war data" workflow (scheduled handler).
//  2. Shared "out" list for the Lineup tab, stored in Workers KV (fetch handler):
//       GET  /availability          -> { out: [{ tag, name, by, byName, at }], in: [...] }   (anyone)
//       POST /availability          { actor, target, out: true|false }  or  { actor, target, in: true|false }
//                                   or  { actor, target, add|drop: true|false }
//                                                                                      (leaders, co-leaders)
//       POST /availability/clear    { actor, kind?: 'out' | 'in' }  clears the out list (default) or the in list
//                                                                                      (leaders, co-leaders)
//     "In" marks pin a player into the lineup. A player is either out or in, never both. In marks expire after
//     IN_TTL_DAYS days, so last war's picks do not carry into the next war.
//     "Add" / "drop" marks are a leader's lineup checkbox: ticked in or unticked out by hand (the survey answer stays in /
//     out). They expire after IN_TTL_DAYS and are listed as { add: [...], drop: [...] }. See PICK_PREFIX for how they mix.
//  1b. Sign-in proof for leaders (optional, per leader):
//       POST /auth/verify           { tag, token }   checks the in-game API token with the Clash of Clans verifytoken call, marks
//                                                    the tag as verified and returns { ok, tag, name, session }
//     Once a leader is verified, their edits need { actor, session }: the bare tag is no longer enough for that tag. A leader who
//     never verified still works with the tag alone. The token is never stored or logged. Needs the secrets COC_API_KEY and
//     SESSION_SECRET (and COC_API_BASE if the key is not meant for the RoyaleAPI proxy).
//  2a. The same In / Out marks for the Clan War League plan, kept apart from the war marks (their own KV key), so
//      a 👍 on the Lineup tab does not change the league plan and the other way round:
//       GET  /cwl/picks             -> { out: [...], in: [...] }                       (anyone)
//       POST /cwl/picks             { actor, target, out|in: true|false }              (leaders, co-leaders)
//       POST /cwl/picks/clear       { actor, kind?: 'out' | 'in' }                     (leaders, co-leaders)
//     League marks last all season: both kinds expire after CWL_TTL_DAYS days.
//  2b. Shared Clan War League sign-up list (who wants to be in the league roster), its own key in KV:
//       GET  /cwl                   -> { cwl: [{ tag, name, by, byName, at }] }         (anyone)
//       POST /cwl                   { actor, target, in: true|false }                  (leaders, co-leaders)
//       POST /cwl/clear             { actor }                                          (leaders, co-leaders)
//     Sign-ups expire after CWL_TTL_DAYS days, so last season's list does not carry into the next one.
//     POST /refresh                 { actor }   fetch the data now, skipping the 20-minute guard  (leaders, co-leaders;
//                                              at most once per REFRESH_GAP_MIN minutes for the whole clan)
//  3. War reminders by Web Push (see push.js and reminders.js):
//       POST /push/subscribe        { tags, subscription }  a clan member's device signs up for up to MAX_TAGS of
//                                                           their accounts (a test push is sent the first time)
//       POST /push/unsubscribe      { endpoint }
//     A second timer (REMINDER_CRON) checks the saved war and sends "battle day started" and
//     "war ends soon, you still have attacks" once per war per player, plus "war ended, start the next
//     search" to leaders and co-leaders.
//
// Secrets: GITHUB_TOKEN (fine-grained, this repo only, Actions: read and write),
//          VAPID_PRIVATE_JWK (P-256 key for Web Push; its public half is in the site's js/config.js).
// Bindings: AVAIL (KV namespace). Vars: GITHUB_REPO, WORKFLOW_FILE, SITE_URL, ALLOWED_ORIGINS, EXTRA_EDITORS,
//          VAPID_SUBJECT, REMINDER_CRON.
//
// "Out" marks stay until a leader or co-leader ticks the player back in, or clears the list, so players who
// are inactive for a long time do not need marking again every war. Each mark records who set it and when.

import { sendPush, isPushEndpoint } from './push.js';
import { planReminders, planWarEnded } from './reminders.js';

const EDIT_ROLES = new Set(['leader', 'coLeader']);
const KEY = 'out';
export const IN_TTL_DAYS = 3;
const CWL_KEY = 'cwl';
const CWL_PICKS_KEY = 'cwlpicks';
export const CWL_TTL_DAYS = 30;
const SUB_PREFIX = 'sub:';
export const MAX_TAGS = 5;
export const REFRESH_GAP_MIN = 5;
const REFRESH_KEY = 'refresh:last';
const MAX_SUBS = 300;

// ---------- Timer ----------
export async function triggerWorkflow(env, fetchImpl = fetch, inputs = undefined) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.WORKFLOW_FILE}/dispatches`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'war-tracker-timer',
    },
    body: JSON.stringify(inputs ? { ref: 'main', inputs } : { ref: 'main' }),
  });
  // GitHub answers 204 No Content when the run was queued.
  if (res.status !== 204) {
    const body = await res.text().catch(() => '');
    throw new Error(`GitHub refused the trigger: ${res.status} ${body.slice(0, 200)}`);
  }
}

// ---------- Helpers ----------
export function normalizeTag(input) {
  const t = String(input ?? '').trim().toUpperCase().replace(/^#/, '').replace(/O/g, '0');
  return /^[0-9A-Z]{3,12}$/.test(t) ? `#${t}` : '';
}

/** Read one of the site's public JSON files, skipping caches so it is the latest saved data. */
async function siteJson(env, file, fetchImpl) {
  const res = await fetchImpl(`${env.SITE_URL}/${file}?t=${Date.now()}`, { headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error(`${file}: ${res.status}`);
  return res.json();
}

const editors = (env) => String(env.EXTRA_EDITORS ?? '').split(',').map(normalizeTag).filter(Boolean);
const canEditList = (env, m) => EDIT_ROLES.has(m.role) || editors(env).includes(m.tag);

/** Who may change a list: a leader or co-leader of the saved member list. A leader who has verified their in-game API token
 *  (see /auth/verify) must also send their session, so the public tag alone no longer works for them. A leader who never
 *  verified still works with the tag alone. Returns the member, or null. */
async function authorize(env, actorTag, members, session, nowMs = Date.now()) {
  const tag = normalizeTag(actorTag);
  const m = members.find((x) => x.tag === tag);
  if (!m || !canEditList(env, m)) return null;
  if (await env.AVAIL.get(VERIFIED_PREFIX + m.tag)) {
    if (!(await checkSession(env, m.tag, session, nowMs))) return { verifyRequired: true };
  }
  return m;
}

/** authorize + the answer to send when it fails: { actor } or { denied: Response }. */
async function guard(env, body, members, headers, message, now) {
  const actor = await authorize(env, body?.actor, members, body?.session, Date.parse(now()));
  if (actor?.verifyRequired) {
    return { denied: json({ error: 'verify_required', message: 'Confirm with your API token to do this.' }, 403, headers) };
  }
  return actor ? { actor } : { denied: json({ error: 'not_allowed', message }, 403, headers) };
}

// ---------- Sign-in proof (in-game API token) ----------
const VERIFIED_PREFIX = 'verified:';
const TRIES_PREFIX = 'vtry:';
const SESSION_DAYS = 180;
const VERIFY_TRIES_PER_HOUR = 8;
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (str) => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hmacKey = (env, usage) => crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);

/** A session proves "this browser verified this tag": `<expiry ms>.<signature of tag + expiry>`. */
async function makeSession(env, tag, nowMs) {
  const exp = nowMs + SESSION_DAYS * 86400000;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env, 'sign'), enc.encode(`${tag}.${exp}`));
  return `${exp}.${b64url(sig)}`;
}
async function checkSession(env, tag, session, nowMs) {
  if (!env.SESSION_SECRET || typeof session !== 'string') return false;
  const [exp, sig] = session.split('.');
  if (!/^\d+$/.test(exp ?? '') || Number(exp) < nowMs || !sig) return false;
  try {
    return await crypto.subtle.verify('HMAC', await hmacKey(env, 'verify'), unb64url(sig), enc.encode(`${tag}.${exp}`));
  } catch {
    return false;
  }
}

async function handleVerify(request, env, headers, fetchImpl, now) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, headers);
  const body = await request.json().catch(() => null);
  const tag = normalizeTag(body?.tag);
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  if (!tag || !/^[A-Za-z0-9]{4,64}$/.test(token)) return json({ error: 'bad_request', message: 'Enter your tag and token.' }, 400, headers);
  if (!env.COC_API_KEY || !env.SESSION_SECRET) return json({ error: 'not_configured', message: 'Token sign-in is not set up yet.' }, 501, headers);
  try {
    const { members = [] } = await siteJson(env, 'data/members.json', fetchImpl);
    const m = members.find((x) => x.tag === tag);
    if (!m || !canEditList(env, m)) return json({ error: 'not_allowed', message: 'Only leaders and co-leaders need a token.' }, 403, headers);

    // A few tries an hour per tag, so the page cannot be used to hammer the API
    const tries = Number((await env.AVAIL.get(TRIES_PREFIX + tag)) ?? 0);
    if (tries >= VERIFY_TRIES_PER_HOUR) return json({ error: 'too_many', message: 'Too many tries. Wait an hour.' }, 429, headers);
    await env.AVAIL.put(TRIES_PREFIX + tag, String(tries + 1), { expirationTtl: 3600 });

    const base = env.COC_API_BASE || 'https://cocproxy.royaleapi.dev/v1';
    const res = await fetchImpl(`${base}/players/${encodeURIComponent(tag)}/verifytoken`, {
      method: 'POST', headers: { Authorization: `Bearer ${env.COC_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) return json({ error: 'upstream', message: 'Could not check with Supercell right now.' }, 502, headers);
    if (result.status !== 'ok') return json({ error: 'wrong_token', message: 'That token does not match this tag.' }, 403, headers);

    await env.AVAIL.put(VERIFIED_PREFIX + tag, now());
    return json({ ok: true, tag, name: m.name, session: await makeSession(env, tag, Date.parse(now())) }, 200, headers);
  } catch (e) {
    return json({ error: 'server_error', message: String(e.message ?? e) }, 500, headers);
  }
}

/** The two lists of marks. `ttl` is how many days a mark of each kind lasts (null = until cleared). */
const WAR_MARKS = { key: KEY, ttl: { in: IN_TTL_DAYS, add: IN_TTL_DAYS, drop: IN_TTL_DAYS, out: null } };
const CWL_MARKS = { key: CWL_PICKS_KEY, ttl: { in: CWL_TTL_DAYS, add: CWL_TTL_DAYS, drop: CWL_TTL_DAYS, out: CWL_TTL_DAYS } };

// A leader's lineup checkbox: "add" (ticked in by hand) or "drop" (unticked out of the lineup, but not marked out). One of
// the two per player, saved under PICK_PREFIX + tag, so it sits beside the player's in/out mark (the survey answer).
// Setting out clears it; setting add clears an out mark; setting in clears a drop.
const PICK_PREFIX = 'pick:';
const PICK_KINDS = new Set(['add', 'drop']);
const markKeyOf = (kind, tag) => (PICK_KINDS.has(kind) ? PICK_PREFIX + tag : tag);
const tagOf = (key) => (key.startsWith(PICK_PREFIX) ? key.slice(PICK_PREFIX.length) : key);

/** Marks of one kind ('out', 'in', 'add' or 'drop'). Old saved marks have no kind and are out marks. */
function listMarks(marks, kind, now, ttl) {
  const days = ttl[kind];
  return Object.entries(marks)
    .filter(([, v]) => (v.kind ?? 'out') === kind)
    .filter(([, v]) => days == null || !v.at || Date.parse(now) - Date.parse(v.at) < days * 86400000)
    .map(([key, v]) => ({ tag: tagOf(key), name: v.name, by: v.by, byName: v.byName, at: v.at }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const lists = (marks, now, ttl) => ({ out: listMarks(marks, 'out', now, ttl), in: listMarks(marks, 'in', now, ttl), add: listMarks(marks, 'add', now, ttl), drop: listMarks(marks, 'drop', now, ttl) });

function cors(env, request) {
  const origin = request.headers.get('Origin') ?? '';
  const allowed = String(env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return allowed.includes(origin)
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' }
    : { Vary: 'Origin' };
}

const json = (body, status, headers) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

// ---------- Refresh now ----------
async function handleRefresh(request, env, headers, fetchImpl, now) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, headers);
  const body = await request.json().catch(() => null);
  try {
    const { members = [] } = await siteJson(env, 'data/members.json', fetchImpl);
    const { actor, denied } = await guard(env, body, members, headers, 'Only leaders can refresh.', now);
    if (denied) return denied;

    const last = await env.AVAIL.get(REFRESH_KEY);
    const wait = last ? Date.parse(last) + REFRESH_GAP_MIN * 60000 - Date.parse(now()) : 0;
    if (wait > 0) {
      return json({ error: 'too_soon', message: `Try again in ${Math.ceil(wait / 60000)}m` }, 429, headers);
    }
    await triggerWorkflow(env, fetchImpl, { force: 'true' });
    await env.AVAIL.put(REFRESH_KEY, now(), { expirationTtl: 3600 });
    return json({ ok: true, at: now() }, 200, headers);
  } catch (e) {
    return json({ error: 'server_error', message: String(e.message ?? e) }, 500, headers);
  }
}

// ---------- Availability API ----------
export async function handleRequest(request, env, fetchImpl = fetch, now = () => new Date().toISOString()) {
  const url = new URL(request.url);
  const headers = cors(env, request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });

  if (url.pathname.startsWith('/push/')) return handlePush(request, env, url, headers, fetchImpl, now);
  if (url.pathname === '/refresh') return handleRefresh(request, env, headers, fetchImpl, now);
  if (url.pathname === '/auth/verify') return handleVerify(request, env, headers, fetchImpl, now);

  if (url.pathname === '/cwl' || url.pathname === '/cwl/clear') return handleCwl(request, env, url, headers, fetchImpl, now);

  const isList = url.pathname === '/availability' || url.pathname === '/cwl/picks';
  const isClear = url.pathname === '/availability/clear' || url.pathname === '/cwl/picks/clear';
  if (!isList && !isClear) return json({ error: 'not_found' }, 404, headers);
  const { key: markKey, ttl } = url.pathname.startsWith('/cwl/') ? CWL_MARKS : WAR_MARKS; // the league plan has its own marks

  try {
    const marks = ((await env.AVAIL.get(markKey, 'json')) ?? { marks: {} }).marks ?? {};

    if (request.method === 'GET' && isList) return json(lists(marks, now(), ttl), 200, headers);
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, headers);

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ error: 'bad_request' }, 400, headers);
    const { members = [] } = await siteJson(env, 'data/members.json', fetchImpl);
    const { actor, denied } = await guard(env, body, members, headers, 'Only leaders and co-leaders can change this list.', now);
    if (denied) return denied;

    if (isClear) {
      const kind = ['in', 'add', 'drop'].includes(body.kind) ? body.kind : 'out';
      for (const [tag, v] of Object.entries(marks)) if ((v.kind ?? 'out') === kind) delete marks[tag];
      await env.AVAIL.put(markKey, JSON.stringify({ marks }));
      return json(lists(marks, now(), ttl), 200, headers);
    }

    const target = members.find((x) => x.tag === normalizeTag(body.target));
    const kind = ['in', 'add', 'drop'].find((k) => typeof body[k] === 'boolean') ?? 'out';
    if (!target || typeof body[kind] !== 'boolean') return json({ error: 'bad_request' }, 400, headers);
    const slot = markKeyOf(kind, target.tag);
    if (body[kind]) {
      const mark = { name: target.name, by: actor.tag, byName: actor.name, at: now(), kind };
      // Out and in replace each other (a player is either out or in). Add and drop replace each other (one slot) and sit
      // beside in; out clears both, add clears out, in clears drop.
      if (kind === 'out') delete marks[PICK_PREFIX + target.tag];
      if (kind === 'in' && marks[PICK_PREFIX + target.tag]?.kind === 'drop') delete marks[PICK_PREFIX + target.tag];
      if (kind === 'add' && (marks[target.tag]?.kind ?? 'out') === 'out') delete marks[target.tag];
      marks[slot] = mark;
    } else if ((marks[slot]?.kind ?? 'out') === kind) {
      delete marks[slot]; // only clears a mark of the same kind
    }
    // Players who left the clan are dropped from the list on every change.
    const current = new Set(members.map((m) => m.tag));
    for (const key of Object.keys(marks)) if (!current.has(tagOf(key))) delete marks[key];
    await env.AVAIL.put(markKey, JSON.stringify({ marks }));
    return json(lists(marks, now(), ttl), 200, headers);
  } catch (e) {
    return json({ error: 'server_error', message: String(e.message ?? e) }, 500, headers);
  }
}

// ---------- Clan War League sign-ups ----------
function listCwl(marks, now) {
  return Object.entries(marks)
    .filter(([, v]) => !v.at || Date.parse(now) - Date.parse(v.at) < CWL_TTL_DAYS * 86400000)
    .map(([tag, v]) => ({ tag, name: v.name, by: v.by, byName: v.byName, at: v.at }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function handleCwl(request, env, url, headers, fetchImpl, now) {
  const isClear = url.pathname === '/cwl/clear';
  try {
    const marks = ((await env.AVAIL.get(CWL_KEY, 'json')) ?? { marks: {} }).marks ?? {};
    if (request.method === 'GET' && !isClear) return json({ cwl: listCwl(marks, now()) }, 200, headers);
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, headers);

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ error: 'bad_request' }, 400, headers);
    const { members = [] } = await siteJson(env, 'data/members.json', fetchImpl);
    const { actor, denied } = await guard(env, body, members, headers, 'Only leaders and co-leaders can change this list.', now);
    if (denied) return denied;

    if (isClear) {
      await env.AVAIL.put(CWL_KEY, JSON.stringify({ marks: {} }));
      return json({ cwl: [] }, 200, headers);
    }
    const target = members.find((x) => x.tag === normalizeTag(body.target));
    if (!target || typeof body.in !== 'boolean') return json({ error: 'bad_request' }, 400, headers);
    if (body.in) marks[target.tag] = { name: target.name, by: actor.tag, byName: actor.name, at: now() };
    else delete marks[target.tag];
    const current = new Set(members.map((m) => m.tag)); // players who left the clan drop off
    for (const tag of Object.keys(marks)) if (!current.has(tag)) delete marks[tag];
    await env.AVAIL.put(CWL_KEY, JSON.stringify({ marks }));
    return json({ cwl: listCwl(marks, now()) }, 200, headers);
  } catch (e) {
    return json({ error: 'server_error', message: String(e.message ?? e) }, 500, headers);
  }
}

// ---------- War reminders (Web Push) ----------
async function subKey(endpoint) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)));
  return SUB_PREFIX + [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** All saved subscriptions. Each lives in the key's metadata, so one list call returns everything. */
export async function listSubs(env) {
  const subs = [];
  let cursor;
  do {
    const page = await env.AVAIL.list({ prefix: SUB_PREFIX, cursor });
    for (const k of page.keys) {
      if (k.metadata?.endpoint) subs.push({ key: k.name, ...k.metadata, tags: k.metadata.tags ?? [k.metadata.tag] });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return subs;
}

async function handlePush(request, env, url, headers, fetchImpl, now) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, headers);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'bad_request' }, 400, headers);
  try {
    if (url.pathname === '/push/unsubscribe') {
      if (typeof body.endpoint !== 'string') return json({ error: 'bad_request' }, 400, headers);
      await env.AVAIL.delete(await subKey(body.endpoint));
      return json({ ok: true }, 200, headers);
    }
    if (url.pathname !== '/push/subscribe') return json({ error: 'not_found' }, 404, headers);

    const sub = body.subscription;
    if (!sub || !isPushEndpoint(sub.endpoint) || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string') {
      return json({ error: 'bad_request', message: 'That is not a push subscription this server can use.' }, 400, headers);
    }
    const { members = [] } = await siteJson(env, 'data/members.json', fetchImpl);
    const asked = [...new Set((Array.isArray(body.tags) ? body.tags : [body.tag]).map(normalizeTag).filter(Boolean))];
    if (!asked.length) return json({ error: 'bad_request', message: 'No player tag given.' }, 400, headers);
    if (asked.length > MAX_TAGS) return json({ error: 'bad_request', message: `Up to ${MAX_TAGS} accounts per device.` }, 400, headers);
    const accounts = asked.map((t) => members.find((m) => m.tag === t));
    const missing = asked.filter((_, i) => !accounts[i]);
    if (missing.length) {
      return json({ error: 'not_allowed', message: `Reminders are for clan members only (${missing.join(', ')} is not in the clan).` }, 403, headers);
    }

    const key = await subKey(sub.endpoint);
    const meta = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, tags: accounts.map((m) => m.tag), at: now() };
    if (JSON.stringify(meta).length > 1000) return json({ error: 'bad_request', message: 'Subscription too large.' }, 400, headers);
    const existing = await listSubs(env);
    const known = existing.some((x) => x.key === key);
    if (existing.length >= MAX_SUBS && !known) {
      return json({ error: 'full', message: 'Too many devices signed up.' }, 429, headers);
    }

    // First sign-up: send a test notification, and don't keep the subscription if the device can't receive it.
    // Changing the accounts of a device that already works needs no new test.
    if (!known) {
      const names = accounts.map((m) => m.name).join(' and ');
      const result = await sendPush(meta, {
        title: 'War reminders are on', body: `Hi ${names}, you'll get a nudge when battle day starts and before the war ends.`,
        url: env.SITE_URL, tag: 'welcome',
      }, env, { fetchImpl });
      if (result !== 'ok') return json({ error: 'push_failed', message: 'This device did not accept notifications.' }, 502, headers);
    }
    await env.AVAIL.put(key, '', { metadata: meta });
    return json({ ok: true }, 200, headers);
  } catch (e) {
    return json({ error: 'server_error', message: String(e.message ?? e) }, 500, headers);
  }
}

/** Timer job: send the reminders that are due. Returns counts for the logs. */
export async function sendReminders(env, fetchImpl = fetch, now = Date.now()) {
  const counts = { due: 0, sent: 0, gone: 0, failed: 0 };
  const { wars = [] } = await siteJson(env, 'data/index.json', fetchImpl);
  const latest = [...wars].sort((a, b) => b.id.localeCompare(a.id))[0];
  // Battle day reminders for the war in progress, or the "war ended" notice for the war that just finished
  if (!latest || (latest.state !== 'inWar' && latest.state !== 'warEnded')) return counts;
  const war = await siteJson(env, `data/wars/${latest.id}.json`, fetchImpl);

  const sentKey = `sent:${war.id}`;
  const sent = new Set((await env.AVAIL.get(sentKey, 'json')) ?? []);
  let due;
  if (war.state === 'inWar') {
    const out = new Set(Object.keys(((await env.AVAIL.get(KEY, 'json')) ?? {}).marks ?? {}));
    due = planReminders({ war, sent, out, now });
  } else {
    const { members = [] } = await siteJson(env, 'data/members.json', fetchImpl);
    const extra = editors(env);
    const leaders = members.filter((m) => EDIT_ROLES.has(m.role) || extra.includes(m.tag)).map((m) => m.tag);
    due = planWarEnded({ war, latestId: latest.id, leaders, sent, now });
  }
  if (!due.length) return counts;

  const byTag = new Map();
  for (const s of await listSubs(env)) for (const t of s.tags) byTag.set(t, [...(byTag.get(t) ?? []), s]);
  counts.due = due.length;
  const endedSentTo = new Set(); // one "war ended" notice per device, even with two leader accounts on it
  for (const r of due) {
    const devices = byTag.get(r.tag);
    if (!devices) continue; // not signed up (yet): nothing to mark, they may sign up later
    const page = r.kind === 'ended' ? '#past' : '#current';
    for (const d of devices) {
      if (r.kind === 'ended') {
        if (endedSentTo.has(d.key)) continue;
        endedSentTo.add(d.key);
      }
      // A device that follows several accounts needs to know which one the reminder is for
      const title = d.tags.length > 1 && r.name ? `${r.name}: ${r.title}` : r.title;
      const tag = r.kind === 'ended' ? `${war.id}-ended` : `${war.id}-${r.kind}-${r.tag}`;
      try {
        const res = await sendPush(d, { title, body: r.body, url: `${env.SITE_URL}/${page}`, tag }, env, { fetchImpl });
        if (res === 'gone') { await env.AVAIL.delete(d.key); counts.gone++; } else counts.sent++;
      } catch {
        counts.failed++;
      }
    }
    sent.add(`${r.kind}:${r.tag}`);
  }
  await env.AVAIL.put(sentKey, JSON.stringify([...sent]), { expirationTtl: 5 * 24 * 3600 });
  return counts;
}

export default {
  async scheduled(event, env, ctx) {
    if (env.REMINDER_CRON && event.cron === env.REMINDER_CRON) {
      ctx.waitUntil(sendReminders(env).then((c) => console.log('reminders', JSON.stringify(c))));
    } else {
      ctx.waitUntil(triggerWorkflow(env));
    }
  },
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};
