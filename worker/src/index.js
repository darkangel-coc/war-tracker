// war-tracker Worker
//  1. Timer: asks GitHub to start the "Fetch war data" workflow (scheduled handler).
//  2. Shared "out" list for the Lineup tab, stored in Workers KV (fetch handler):
//       GET  /availability          -> { out: [{ tag, name, by, byName, at }] }        (anyone)
//       POST /availability          { actor, target, out: true|false }                 (leaders, co-leaders)
//       POST /availability/clear    { actor }                                          (leaders, co-leaders)
//  3. War reminders by Web Push (see push.js and reminders.js):
//       POST /push/subscribe        { tag, subscription }   a clan member's device signs up (a test push is sent)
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
const SUB_PREFIX = 'sub:';
const MAX_SUBS = 300;

// ---------- Timer ----------
export async function triggerWorkflow(env, fetchImpl = fetch) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.WORKFLOW_FILE}/dispatches`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'war-tracker-timer',
    },
    body: JSON.stringify({ ref: 'main' }),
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

/**
 * Who may change the list. LAX for now: the tag the person entered at the site's gate must belong to a
 * leader or co-leader in the saved member list. Tags are public, so this is not proof of identity.
 * To make it strict later, require an in-game API token here and check it with the Clash of Clans
 * POST /players/{tag}/verifytoken endpoint before trusting the tag.
 */
async function authorize(env, actorTag, members) {
  const tag = normalizeTag(actorTag);
  const m = members.find((x) => x.tag === tag);
  if (!m) return null;
  const extra = String(env.EXTRA_EDITORS ?? '').split(',').map(normalizeTag).filter(Boolean);
  return EDIT_ROLES.has(m.role) || extra.includes(m.tag) ? m : null;
}

function listOut(marks) {
  return Object.entries(marks)
    .map(([tag, v]) => ({ tag, name: v.name, by: v.by, byName: v.byName, at: v.at }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function cors(env, request) {
  const origin = request.headers.get('Origin') ?? '';
  const allowed = String(env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return allowed.includes(origin)
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' }
    : { Vary: 'Origin' };
}

const json = (body, status, headers) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

// ---------- Availability API ----------
export async function handleRequest(request, env, fetchImpl = fetch, now = () => new Date().toISOString()) {
  const url = new URL(request.url);
  const headers = cors(env, request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });

  if (url.pathname.startsWith('/push/')) return handlePush(request, env, url, headers, fetchImpl, now);

  const isList = url.pathname === '/availability';
  const isClear = url.pathname === '/availability/clear';
  if (!isList && !isClear) return json({ error: 'not_found' }, 404, headers);

  try {
    const marks = ((await env.AVAIL.get(KEY, 'json')) ?? { marks: {} }).marks ?? {};

    if (request.method === 'GET' && isList) return json({ out: listOut(marks) }, 200, headers);
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, headers);

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ error: 'bad_request' }, 400, headers);
    const { members = [] } = await siteJson(env, 'data/members.json', fetchImpl);
    const actor = await authorize(env, body.actor, members);
    if (!actor) return json({ error: 'not_allowed', message: 'Only leaders and co-leaders can change this list.' }, 403, headers);

    if (isClear) {
      await env.AVAIL.put(KEY, JSON.stringify({ marks: {} }));
      return json({ out: [] }, 200, headers);
    }

    const target = members.find((x) => x.tag === normalizeTag(body.target));
    if (!target || typeof body.out !== 'boolean') return json({ error: 'bad_request' }, 400, headers);
    if (body.out) {
      marks[target.tag] = { name: target.name, by: actor.tag, byName: actor.name, at: now() };
    } else {
      delete marks[target.tag];
    }
    // Players who left the clan are dropped from the list on every change.
    const current = new Set(members.map((m) => m.tag));
    for (const tag of Object.keys(marks)) if (!current.has(tag)) delete marks[tag];
    await env.AVAIL.put(KEY, JSON.stringify({ marks }));
    return json({ out: listOut(marks) }, 200, headers);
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
    for (const k of page.keys) if (k.metadata?.endpoint) subs.push({ key: k.name, ...k.metadata });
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
    const me = members.find((m) => m.tag === normalizeTag(body.tag));
    if (!me) return json({ error: 'not_allowed', message: 'Reminders are for clan members only.' }, 403, headers);

    const key = await subKey(sub.endpoint);
    const meta = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, tag: me.tag, at: now() };
    if (JSON.stringify(meta).length > 1000) return json({ error: 'bad_request', message: 'Subscription too large.' }, 400, headers);
    const existing = await listSubs(env);
    if (existing.length >= MAX_SUBS && !existing.some((x) => x.key === key)) {
      return json({ error: 'full', message: 'Too many devices signed up.' }, 429, headers);
    }

    // Send a test notification first: if the device can't receive it, don't keep the subscription.
    const result = await sendPush(meta, {
      title: 'War reminders are on', body: `Hi ${me.name}, you'll get a nudge when battle day starts and before the war ends.`,
      url: env.SITE_URL, tag: 'welcome',
    }, env, { fetchImpl });
    if (result !== 'ok') return json({ error: 'push_failed', message: 'This device did not accept notifications.' }, 502, headers);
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
    const extra = String(env.EXTRA_EDITORS ?? '').split(',').map(normalizeTag).filter(Boolean);
    const leaders = members.filter((m) => EDIT_ROLES.has(m.role) || extra.includes(m.tag)).map((m) => m.tag);
    due = planWarEnded({ war, latestId: latest.id, leaders, sent, now });
  }
  if (!due.length) return counts;

  const byTag = new Map();
  for (const s of await listSubs(env)) byTag.set(s.tag, [...(byTag.get(s.tag) ?? []), s]);
  counts.due = due.length;
  for (const r of due) {
    const devices = byTag.get(r.tag);
    if (!devices) continue; // not signed up (yet): nothing to mark, they may sign up later
    const page = r.kind === 'ended' ? '#past' : '#current';
    for (const d of devices) {
      try {
        const res = await sendPush(d, { title: r.title, body: r.body, url: `${env.SITE_URL}/${page}`, tag: `${war.id}-${r.kind}` }, env, { fetchImpl });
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
