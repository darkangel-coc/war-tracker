// war-tracker Worker
//  1. Timer: asks GitHub to start the "Fetch war data" workflow (scheduled handler).
//  2. Shared "out" list for the Lineup tab, stored in Workers KV (fetch handler):
//       GET  /availability          -> { out: [{ tag, name, by, byName, at }] }        (anyone)
//       POST /availability          { actor, target, out: true|false }                 (leaders, co-leaders)
//       POST /availability/clear    { actor }                                          (leaders, co-leaders)
//
// Secrets: GITHUB_TOKEN (fine-grained, this repo only, Actions: read and write).
// Bindings: AVAIL (KV namespace). Vars: GITHUB_REPO, WORKFLOW_FILE, SITE_URL, ALLOWED_ORIGINS, EXTRA_EDITORS.
//
// "Out" marks stay until a leader or co-leader ticks the player back in, or clears the list, so players who
// are inactive for a long time do not need marking again every war. Each mark records who set it and when.

const EDIT_ROLES = new Set(['leader', 'coLeader']);
const KEY = 'out';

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

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(triggerWorkflow(env));
  },
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};
