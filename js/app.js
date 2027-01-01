import { CONFIG } from './config.js?v=f81c8c58';
import { hashPassphrase } from './hash.js?v=f81c8c58';
import { isClanMember, normalizeTag } from './gate.js?v=f81c8c58';
import { roundPct, statsFromWars, withNewMembers, sortStats, filterStats, PLAYER_FILTERS, starsText, isEnded, warResult, summaryResult, warRecord, playerForm, newStarsByOrder, planCheck, defenseInfo, estimateDefense, needsFinalCheck, recentWars } from './stats.js?v=f81c8c58';
import { cwlProgress, planRound, CWL_ROUND_SIZE } from './cwl.js?v=f81c8c58';
import { WINDOW, RELIABLE_AT, FINE_AT, buildLineup, livePins, activityUsable, ROTATE_AFTER, SIZES, heroRatio, thMatchup } from './lineup.js?v=f81c8c58';
import { checkInList, lastActive, lastActiveText, activityIsMinimum } from './checkin.js?v=f81c8c58';
import { joinInfo, membershipText, thUpgrades, fmtDay, playerWars } from './players.js?v=f81c8c58';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'wt-unlocked';
const SESSION_KEY = 'wt-session'; // proof from the token check, sent with a verified leader's edits

/** Build an element. Children are added as text, never as HTML, so player names cannot inject markup. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

// Whole percent by default; pass decimals for totals and averages (a trailing .0 is dropped: 50%, 98.9%)
const pct = (n, decimals = 0) => `${roundPct(n, decimals)}%`;
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
// Date only, for lists of wars: wars can't overlap, so the date alone tells them apart
const fmtWarDay = (iso) => (iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '—');
const fmtShort = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
const STATE_LABEL = { preparation: 'Preparation', inWar: 'Battle day', warEnded: 'Ended' };
const RESULT_LABEL = { win: 'Win', loss: 'Loss', draw: 'Draw' };
const resultBadge = (r) => h('span', { class: `badge res-${r}` }, RESULT_LABEL[r]);

// ---------- Sign-in (player tag) and passphrase gate ----------
// With gate 'tag' the page is open to read. Signing in with a clan player tag is only for the things that
// need to know who you are: war reminders, and the leader tools (Lineup edits, Refresh, Inactive list).
// With gate 'passphrase' the whole page stays locked until the phrase is entered.
async function currentMembers() {
  return (await getJson('data/members.json')).members;
}

/** Show the gate card and wait. `check(value)` returns what to remember, or null if the value is wrong.
 *  Resolves to that value, or to null if the visitor cancels (only possible when `cancelable`). */
function askGate({ hint, type, placeholder, check, wrong, cancelable, help = false, label = 'Player tag' }) {
  $('gate-hint').textContent = hint;
  $('gate-help').hidden = !help;
  $('gate-help').open = false;
  $('gate-input').setAttribute('aria-label', label);
  $('gate-input').setAttribute('autocapitalize', label === 'API token' ? 'off' : 'characters'); // the token is case sensitive
  $('gate-input').spellcheck = false;
  $('gate-input').type = type;
  $('gate-input').placeholder = placeholder;
  $('gate-input').value = '';
  $('gate-error').hidden = true;
  $('gate-cancel').hidden = !cancelable;
  $('gate').classList.toggle('overlay', !!cancelable);
  $('gate').hidden = false;
  // Focus the box on desktop only: on a phone it would open the keyboard and push the card around
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) $('gate-input').focus();

  return new Promise((resolve) => {
    const close = (value) => { $('gate').hidden = true; resolve(value); };
    $('gate-cancel').onclick = () => close(null);
    $('gate').onkeydown = (e) => { if (cancelable && e.key === 'Escape') close(null); };
    $('gate-form').onsubmit = async (e) => {
      e.preventDefault();
      let stored = null;
      try {
        stored = await check($('gate-input').value);
      } catch {
        $('gate-error').textContent = 'Could not check right now. Try again.';
        $('gate-error').hidden = false;
        return;
      }
      if (stored) return close(stored);
      $('gate-error').textContent = wrong;
      $('gate-error').hidden = false;
      $('gate-input').select();
    };
  });
}

/** Passphrase mode only: true once the visitor may see the page. */
async function unlocked() {
  if (CONFIG.gate !== 'passphrase' || !CONFIG.passphraseHash) return true;
  if (localStorage.getItem(STORE_KEY) === CONFIG.passphraseHash) return true;
  localStorage.removeItem(STORE_KEY);
  $('app').hidden = true; // it was shown early with placeholders; back to the gate
  const stored = await askGate({
    hint: 'Enter the clan passphrase to continue.',
    type: 'password',
    placeholder: '',
    check: async (v) => {
      const hash = await hashPassphrase(v, CONFIG.passphraseSalt);
      return hash === CONFIG.passphraseHash ? hash : null;
    },
    wrong: 'That is not the passphrase.',
  });
  localStorage.setItem(STORE_KEY, stored);
  return true;
}

/** Tag mode: ask for a clan player tag, remember it and reload so every tool sees who is signed in. */
async function signIn() {
  const stored = await askGate({
    hint: 'Enter your Clash of Clans player tag (like #ABC123). Clan members only.',
    type: 'text',
    placeholder: '#PLAYERTAG',
    check: async (v) => (isClanMember(v, await currentMembers()) ? normalizeTag(v) : null),
    wrong: 'That tag is not in the clan. Check it and try again.',
    cancelable: true,
  });
  if (!stored) return;
  // Leaders and co-leaders confirm with their in-game API token too: the tag alone is public
  if (needsToken(stored, await currentMembers()) && !(await verifyToken(stored))) return;
  localStorage.setItem(STORE_KEY, stored);
  location.reload();
}

const NOT_SET_UP = 'not-set-up';
const needsToken = (tag, members) => {
  const m = members.find((x) => x.tag === tag);
  return !!CONFIG.availabilityUrl && !!m && (EDIT_ROLES.has(m.role) || (CONFIG.extraEditors ?? []).includes(m.tag));
};

/** Ask for the in-game API token, have the Worker check it with Supercell and keep the session it returns.
 *  The token itself is never saved. Resolves to true once verified, false if cancelled. */
async function verifyToken(tag) {
  const session = await askGate({
    hint: 'Leaders confirm with the API token from the game.',
    type: 'text', placeholder: 'API token', label: 'API token', help: true, cancelable: true,
    check: async (v) => {
      const res = await fetch(`${CONFIG.availabilityUrl}/auth/verify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag, token: v.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.session) return data.session;
      if (res.status === 501) return NOT_SET_UP; // the Worker has no token sign-in yet: let them in as before
      if (res.status === 403 || res.status === 400) return null; // wrong token
      throw new Error(data.message || res.status); // anything else: "could not check right now"
    },
    wrong: 'That token does not match this tag. Use the newest one from the game.',
  });
  if (!session) return false;
  if (session !== NOT_SET_UP) localStorage.setItem(SESSION_KEY, session);
  return true;
}

// ---------- Data ----------
async function getJson(path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  // The service worker marks answers that came from its saved copy because the network failed
  $('offline').hidden = res.headers.get('X-From-Saved-Copy') !== '1';
  return res.json();
}

// Local trying only (see useSample below): until a real war has a saved plan, give the newest finished wars made-up ones
// so the "plan followed" column and tile can be seen. Kept in memory, nothing is written. ?sample=off turns it off.
function addSampleWarPlans(wars, members) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).get('sample') !== 'off';
  if (!local || wars.some((w) => w.plan)) return;
  const ended = wars.filter(isEnded).sort((a, b) => b.id.localeCompare(a.id)).slice(0, 3);
  ended.forEach((war, i) => {
    const tags = war.clan.members.map((m) => m.tag);
    const spare = members.filter((m) => !tags.includes(m.tag)).slice(0, i + 1).map((m) => m.tag);
    war.plan = { tags: [...tags.slice(i + 1), ...spare] }; // i + 1 played without being suggested, and as many suggested ones are not in the war
  });
  // the war running now: two players swapped for two clan members who are not in the war
  const active = wars.find((w) => !isEnded(w));
  if (active) {
    const inWar = new Set(active.clan.members.map((m) => m.tag));
    const spare = members.filter((m) => !inWar.has(m.tag)).slice(0, 2).map((m) => m.tag);
    active.plan = { tags: [...active.clan.members.slice(2).map((m) => m.tag), ...spare], pinned: active.clan.members.slice(2, 4).map((m) => m.tag), out: [active.clan.members[0].tag] };
  }
}

// Local trying only: wars saved before the fetch kept the enemy's best attack have no Defense data, so on localhost
// guess it from what is saved (estimateDefense: the enemy's total stars are exact, which bases held is a guess) plus what
// is remembered for sure (SAMPLE_DEFENSE_KNOWN). Kept in memory, nothing is written. ?sample=off turns it off. Never active on the live site.
const SAMPLE_DEFENSE_KNOWN = { '20261220T150006': { 'Flash⚡️': 2, Robb: 2 } }; // war id -> player name -> stars the enemy got
const SAMPLE_DEFENSE_SKIP = new Set(['20261218T150604']); // not trusted: left blank
function addSampleDefense(wars) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).get('sample') !== 'off';
  if (!local) return;
  for (const war of wars) {
    if (SAMPLE_DEFENSE_SKIP.has(war.id) || war.clan.members.some((m) => m.defense !== undefined)) continue;
    const names = SAMPLE_DEFENSE_KNOWN[war.id] ?? {};
    const known = Object.fromEntries(war.clan.members.filter((m) => m.name in names).map((m) => [m.tag, names[m.name]]));
    const guess = estimateDefense(war, known);
    war.clan.members.forEach((m) => { m.defense = guess.get(m.tag); });
  }
}

// Local trying only: ?war=prep|battle|end (or none) shows the newest war in preparation, on battle day, or finished,
// and ?war=unsaved shows it just ended with no final check yet (the leaders' "Refresh before starting" note),
// to see every page in each state. In memory only. Never active on the live site.
function forceWarState(wars, summaries) {
  const want = new URLSearchParams(location.search).get('war');
  const state = { none: 'warEnded', end: 'warEnded', prep: 'preparation', battle: 'inWar', unsaved: 'inWar' }[want];
  if (!state || !['localhost', '127.0.0.1'].includes(location.hostname)) return;
  const newest = [...wars].sort((a, b) => b.id.localeCompare(a.id))[0];
  if (!newest) return;
  newest.state = state;
  if (want === 'unsaved') newest.endTime = new Date(Date.now() - 10 * 60000).toISOString();
  const row = summaries.find((x) => x.id === newest.id);
  if (row) row.state = state;
}

// Only the newest `rollup.keep` finished wars (and any war still running) are loaded one by one. Older wars are
// opened on demand from the Past wars tab; their totals are in the rollup. `summaries` has every war, newest first.
async function loadAll() {
  const [index, membersFile, roster, activity, rollup] = await Promise.all([
    getJson('data/index.json'),
    getJson('data/members.json').catch(() => ({ members: [] })),
    getJson('data/roster.json').catch(() => null), // join/leave history, saved by the fetch from Dec 17
    getJson('data/activity.json').catch(() => null), // last active, worked out by the fetch
    getJson('data/rollup.json').catch(() => null), // totals of the older wars (missing: load every war)
  ]);
  let room = rollup?.keep ?? Infinity;
  const toLoad = index.wars.filter((w) => !isEnded(w) || room-- > 0);
  const wars = await Promise.all(toLoad.map((w) => getJson(`data/wars/${w.id}.json`)));
  addSampleWarPlans(wars, membersFile.members);
  addSampleDefense(wars);
  forceWarState(wars, index.wars);
  return { wars: wars.sort((a, b) => b.id.localeCompare(a.id)), summaries: index.wars, rollup, members: membersFile.members, roster, activity };
}

/** When the data last changed: data/meta.json (written by the fetch), else the repo's latest data commit. Best effort. */
async function showUpdated() {
  let when = null;
  try {
    when = (await getJson('data/meta.json')).changedAt;
  } catch {
    try { // older data without meta.json; GitHub limits anonymous calls, so this can fail
      const [commit] = await (await fetch(`https://api.github.com/repos/${CONFIG.repo}/commits?path=data&per_page=1`)).json();
      when = commit.commit.committer.date;
    } catch {}
  }
  $('updated').textContent = when ? `Data last changed ${fmtDate(when)}` : '';
}

// ---------- War view ----------
// Town hall icon with its level number. Falls back to plain "TH17" text if there's no image for that level.
function thIcon(level) {
  const n = Number(level);
  if (!n) return null;
  const chip = h('span', { class: 'th', title: `Town Hall ${n}` });
  const img = h('img', { src: `assets/th/th${n}.webp`, alt: `TH${n}`, decoding: 'sync', on: { error: () => { chip.classList.add('noimg'); img.remove(); } } });
  chip.append(img, h('span', { class: 'th-lvl' }, n));
  return chip;
}
// Start loading the town hall icons the page will need, so they are ready when the tables are drawn.
function preloadThIcons(members, wars) {
  const levels = new Set(members.map((m) => m.townHallLevel));
  for (const w of wars) for (const m of w.clan?.members ?? []) levels.add(m.townhallLevel);
  for (const n of levels) if (Number(n)) new Image().src = `assets/th/th${Number(n)}.webp`;
}
const playerHref = (tag) => `#player/${String(tag).replace(/^#/, '')}`;
// Player profiles are for signed-in visitors only (when the page is open to read)
const canSeeProfiles = () => CONFIG.gate !== 'tag' || !!localStorage.getItem(STORE_KEY);
const nameCell = (name, level, tag) => h('td', { class: 'sticky-col' }, canSeeProfiles()
  ? h('a', { class: 'who', href: playerHref(tag), title: `${name}: open player page` }, thIcon(level), h('span', { class: 'pname' }, name))
  : h('span', { class: 'who', title: name }, thIcon(level), h('span', { class: 'pname' }, name)));

// Clan badge from the API. Only Supercell's API image host is used, and a broken image just disappears.
function badgeImg(url, size = 'sm') {
  if (!url || !/^https:\/\/api-assets\.clashofclans\.com\//.test(url)) return null;
  return h('img', { class: `clan-badge ${size}`, src: url, alt: '', loading: size === 'lg' ? null : 'lazy', on: { error: (e) => e.target.remove() } });
}

function stat(label, value, sub) {
  return h('div', { class: 'stat' },
    h('div', { class: 'label' }, label),
    h('div', { class: 'value' }, value),
    sub ? h('div', { class: 'sub' }, sub) : null);
}

/** "vs Opponent" with a badge: the result of a finished war, the state of one that is not. */
function warTitle(p, name, clanBadge, badge) {
  $(`${p}-title`).replaceChildren(...['vs ', badgeImg(clanBadge, 'md'), `${name} `, badge].filter(Boolean));
}

function renderWar(war, p) {
  const ended = isEnded(war);
  const used = war.clan.members.reduce((n, m) => n + m.attacks.length, 0);
  const avail = war.clan.members.length * war.attacksPerMember;
  const live = war.state === 'inWar';

  warTitle(p, war.opponent.name, war.opponent.badge, ended ? resultBadge(warResult(war))
    : h('span', { class: `badge ${live ? 'live' : ''}` }, STATE_LABEL[war.state] ?? war.state));

  $(`${p}-summary`).replaceChildren(
    stat(h('span', {}, badgeImg(war.clan.badge), 'Us'), `${war.clan.stars} ★`, `${pct(war.clan.destructionPercentage, 2)} destruction`),
    stat(h('span', {}, badgeImg(war.opponent.badge), 'Them'), `${war.opponent.stars} ★`, `${pct(war.opponent.destructionPercentage, 2)} destruction`),
    stat('Attacks used', `${used} / ${avail}`,
      war.endedInferred ? 'from the last check before the end, late attacks may be missing'
        : ended ? (avail - used ? `${avail - used} unused` : 'everyone used all attacks') : 'war not finished'),
    war.state === 'preparation'
      ? stat('Starts', fmtShort(war.startTime), `${war.teamSize} vs ${war.teamSize}`)
      : stat(ended ? 'Ended' : 'Ends', fmtShort(war.endTime), `${war.teamSize} vs ${war.teamSize}`),
  );

  const planned = war.plan?.tags && p !== 'past' ? new Set(war.plan.tags) : null; // the plan saved during preparation, shown on the active war only
  const setIn = new Set(war.plan?.pinned ?? []); // the ones a leader set in
  const setOut = new Set(war.plan?.out ?? []); // the ones a leader set out
  const oppPos = new Map(war.opponent.members.map((m) => [m.tag, m.mapPosition]));
  const fresh = newStarsByOrder(war);
  const cols = Array.from({ length: war.attacksPerMember }, (_, i) => `Attack ${i + 1}`);
  const rows = [...war.clan.members].sort((a, b) => a.mapPosition - b.mapPosition).map((m) => {
    const attacks = [...m.attacks].sort((a, b) => a.order - b.order);
    const cells = cols.map((_, i) => {
      const a = attacks[i];
      if (!a) return h('td', { class: ended ? 'missed' : 'dim' }, ended ? 'not used' : 'waiting');
      return h('td', {}, ...attackBody(a.stars, fresh.get(a.order) ?? a.stars, a.destructionPercentage, oppPos.get(a.defenderTag)));
    });
    return h('tr', {},
      h('td', { class: 'num dim' }, m.mapPosition),
      nameCell(m.name, m.townhallLevel, m.tag),
      planned ? h('td', { class: 'fl-col hide-sm' }, fromIcon(setIn.has(m.tag) ? 'in' : planned.has(m.tag) ? 'suggested' : setOut.has(m.tag) ? 'out' : 'added')) : null,
      ...cells,
      defenseCell(m));
  });

  // Players the plan suggested who are not in the war, below the roster like "Resting this round" in the CWL plan
  const byTag = new Map(playerView.members.map((m) => [m.tag, m]));
  const left = (planned ? planCheck(war.plan, war.clan.members)?.left ?? [] : []).map((t) => byTag.get(t) ?? { tag: t, name: t });
  const leftRows = left.length ? [
    h('tr', { class: 'sep' }, h('td', { colspan: 4 + cols.length }, 'Dropped from lineup')),
    ...left.map((m) => h('tr', { class: 'rest' },
      h('td', { class: 'num dim' }, ''),
      nameCell(m.name, m.townHallLevel, m.tag),
      h('td', { class: 'fl-col hide-sm' }, fromIcon('suggested')),
      ...cols.map(() => h('td', { class: 'dim' }, '—')),
      h('td', { class: 'dim' }, '—'))),
  ] : [];

  const key = $(`${p}-key`); // the legend for the icons, only while there is a plan to compare with
  if (key) {
    key.hidden = !planned;
    if (planned) key.replaceChildren(h('b', {}, 'From lineup: '), ...['in', 'suggested', 'added', 'out'].flatMap((k, n) => [n ? ' · ' : '', fromIcon(k), ` ${FROM_LINEUP[k].text}`]));
  }

  $(`${p}-table`).replaceChildren(
    h('thead', {}, h('tr', {},
      h('th', { class: 'num' }, '#'), h('th', { class: 'sticky-col' }, 'Player'),
      planned ? h('th', { class: 'fl-col hide-sm', title: 'Set in by a leader, suggested by the rules, or added after the plan' }, 'From lineup') : null,
      ...cols.map((c) => h('th', {}, c)),
      h('th', { title: 'The best attack the enemy made on this base' }, 'Defense'))),
    h('tbody', {}, rows, leftRows));
}

// ---------- Players view ----------
const FORM_WARS = WINDOW; // the Stats table covers these wars; a player's own page has every war
const PLAYER_COLS = [
  { key: 'rank', label: '#', num: true, sortable: false }, // the place in the current sort
  { key: 'name', label: 'Player', sortDir: 'asc', cls: 'sticky-col' },
  { key: 'townhallLevel', label: 'TH', num: true, cls: 'hide-sm' }, // kept for sorting by town hall; the icon beside the name shows it too
  { key: 'wars', label: 'Wars', num: true, cls: 'hide-sm' },
  { key: 'reliability', label: 'Attacks', num: true },
  { key: 'form', label: 'By war', sortable: false },
  { key: 'avgStars', label: 'Avg ★', num: true },
  { key: 'avgDestruction', label: 'Avg %', num: true, cls: 'hide-sm' },
  { key: 'threeStarRate', label: '3★ rate', num: true, cls: 'hide-sm' },
];

const FORM_TEXT = { full: 'used all attacks', part: 'used some attacks', none: 'did not attack', out: 'not in the roster' };
const view = { sortKey: 'avgStars', sortDir: 'desc', filter: 'all', showFormer: false, stats: [], allStats: [], currentTags: new Set(), formWars: [] };

/** A row of small dots, oldest war on the left. Hover (or long-press) a dot to see the war. */
function formDots(tag) {
  if (!view.formWars.length) view.formWars = recentWars(playerView.wars, FORM_WARS); // the Lineup tab can draw before the Stats tab is set up
  const statuses = playerForm(view.formWars, tag);
  return h('span', { class: 'form', role: 'img', 'aria-label': `Last ${statuses.length} wars` },
    statuses.map((st, i) => h('span', {
      class: `dot ${st}`,
      title: `${fmtShort(view.formWars[i].startTime)}: ${FORM_TEXT[st]}`,
    })));
}

/** A row of filter chips (pill buttons); `pick(key)` runs when one is clicked. */
function filterChips(box, options, current, pick) {
  box.replaceChildren(...options.map((f) => h('button', {
    type: 'button', class: `filter ${current === f.key ? 'active' : ''}`, 'aria-pressed': String(current === f.key),
    on: { click: () => pick(f.key) },
  }, f.label)));
}

function renderPlayers() {
  const isFormer = (r) => view.currentTags.size > 0 && !view.currentTags.has(r.tag);
  const sorted = (list) => sortStats(filterStats(list, view.filter), view.sortKey, view.sortDir);
  const rows = sorted(view.stats.filter((r) => !isFormer(r)));
  const formerRows = view.showFormer ? sorted(view.stats.filter(isFormer)) : []; // below the current members, under a divider

  filterChips($('players-filters'), PLAYER_FILTERS, view.filter, (key) => { view.filter = key; renderPlayers(); });

  const head = h('tr', {}, PLAYER_COLS.map((c) => c.sortable === false ? h('th', { class: c.num ? 'num' : '' }, c.label) : h('th', {
    class: `sortable ${c.num ? 'num' : ''} ${c.cls ?? ''}`,
    title: 'Click to sort',
    on: { click: () => {
      view.sortDir = view.sortKey === c.key ? (view.sortDir === 'desc' ? 'asc' : 'desc') : (c.sortDir ?? 'desc');
      view.sortKey = c.key;
      renderPlayers();
    } },
  }, c.label + (view.sortKey === c.key ? (view.sortDir === 'desc' ? ' ▾' : ' ▴') : ''))));

  // Same cut-offs as the lineup: 80%+ used is reliable (plain), 50-80% yellow, under 50% red. No finished war yet: plain.
  const usedClass = (r) => (!r.available || r.reliability >= RELIABLE_AT ? '' : r.reliability >= FINE_AT ? 'some-missed' : 'missed');
  const statRow = (r, n, cls = '') => h('tr', { class: cls },
    h('td', { class: 'num dim' }, n),
    nameCell(r.name, r.townhallLevel, r.tag),
    h('td', { class: 'num hide-sm' }, `TH${r.townhallLevel}`),
    h('td', { class: 'num hide-sm' }, `${r.wars}/${r.totalWars}`),
    h('td', { class: `num ${usedClass(r)}` }, `${r.used}/${r.available}`),
    h('td', {}, formDots(r.tag)),
    h('td', { class: 'num' }, r.avgStars.toFixed(2)),
    h('td', { class: 'num hide-sm' }, pct(r.avgDestruction, 1)),
    h('td', { class: 'num hide-sm' }, pct(r.threeStarRate * 100, 1)));

  const body = [
    ...rows.map((r, i) => statRow(r, i + 1)),
    ...(formerRows.length ? [
      h('tr', { class: 'sep' }, h('td', { colspan: PLAYER_COLS.length }, 'Former members')),
      ...formerRows.map((r, i) => statRow(r, rows.length + i + 1, 'rest')),
    ] : []),
  ];

  $('players-table').replaceChildren(h('thead', {}, head), h('tbody', {}, body));
  if (!rows.length && !formerRows.length) $('players-table').append(h('caption', { class: 'empty' }, 'Nothing yet'));
}

// ---------- Player page ----------
const ROLE_LABEL = { leader: 'Leader', coLeader: 'Co-leader', admin: 'Elder', member: 'Member' };
const playerView = { wars: [], members: [], roster: null, rollup: null, lastTab: 'stats' };

/**
 * Stars like the game shows them: new stars bright, stars already taken by an earlier attack on that base dim,
 * missing stars empty.
 */
function starsEl(stars, fresh = stars) {
  const old = Math.max(0, stars - fresh);
  const title = old === 0 ? `${stars} new star${stars === 1 ? '' : 's'}`
    : fresh === 0 ? `${stars} star${stars === 1 ? '' : 's'}, all already taken (no new stars)`
    : `${stars} stars, ${fresh} new`;
  return h('span', { class: 'stars', title, 'aria-label': title },
    old ? h('span', { class: 'taken' }, '★'.repeat(old)) : null,
    '★'.repeat(stars - old),
    h('span', { class: 'off' }, '☆'.repeat(Math.max(0, 3 - stars))));
}

/** One attack: stars, then "100% · #5" (destruction and the base it hit). */
function attackBody(stars, fresh, destruction, target) {
  return [starsEl(stars, fresh), ' ', h('span', { class: 'atk-pct' }, pct(destruction),
    target ? h('span', { class: 'target', title: `Hit base #${target}` }, `#${target}`) : null)];
}

// How the enemy did against this base (see defenseInfo): their best attack, muted when they 3-starred it so the bases that held stand out
function defenseCell(m) {
  const d = defenseInfo(m);
  if (d.kind === 'unknown') return h('td', { class: 'dim', title: 'Not saved for this war' }, '—');
  if (d.kind === 'none') return h('td', { class: 'dim' }, d.attacked ? '—' : 'not hit');
  const title = d.stars === 3 ? 'Enemy 3-starred this base' : `Held: the enemy got ${d.stars} star${d.stars === 1 ? '' : 's'}`;
  return h('td', { class: d.stars === 3 ? 'def-wiped' : '', title },
    h('span', { class: 'stars' }, '★'.repeat(d.stars), h('span', { class: 'off' }, '☆'.repeat(3 - d.stars))), ' ', h('span', { class: 'atk-pct' }, pct(d.destruction)));
}

function attackCell(a) {
  if (!a) return h('td', { class: 'dim' }, '—');
  return h('td', {}, ...attackBody(a.stars, a.newStars, a.destruction, a.target));
}

const HERO_SHORT = { 'Barbarian King': 'BK', 'Archer Queen': 'AQ', 'Grand Warden': 'GW', 'Royal Champion': 'RC', 'Minion Prince': 'MP', 'Dragon Duke': 'DD' };
const heroShort = (name) => HERO_SHORT[name] ?? name.split(/\s+/).map((w) => w[0]).join('').toUpperCase();

function renderPlayer(tag) {
  if (!canSeeProfiles()) {
    $('panel-player').replaceChildren(
      h('a', { class: 'back', href: `#${playerView.lastTab}` }, '← Back'),
      h('h2', {}, 'Sign in to see player profiles'),
      h('p', {}, h('button', { type: 'button', class: 'btn', on: { click: signIn } }, 'Sign in')));
    return;
  }
  if (!playerView.loaded) { // opened from a link: data still on its way
    $('panel-player').replaceChildren(
      h('a', { class: 'back', href: `#${playerView.lastTab}` }, '← Back'),
      h('div', { class: 'player-head', 'aria-busy': 'true' }, h('span', { class: 'skel skel-dot big' }), h('div', {}, skelLine('10rem'), skelLine('6rem'))),
      h('div', { class: 'summary' }, skelCards(4)));
    return;
  }
  const member = playerView.members.find((m) => m.tag === tag);
  const history = playerWars(playerView.wars, tag);
  const ended = history.filter((x) => isEnded(x.war));
  const ps = view.allStats.find((s) => s.tag === tag); // every war, includes older wars from the rollup
  const name = member?.name ?? history[0]?.war.clan.members.find((m) => m.tag === tag)?.name;
  const th = member?.townHallLevel ?? history[0]?.townhallLevel;
  const panel = $('panel-player');
  const back = h('a', { class: 'back', href: `#${playerView.lastTab}` }, '← Back');

  if (!name) {
    panel.replaceChildren(back, h('h2', {}, 'Player not found'), h('p', { class: 'muted' }, `No member or saved war has the tag ${tag}.`));
    return;
  }

  const info = joinInfo(playerView.roster, tag);
  const out = lineupView.out.get(tag);
  const chips = [
    member ? h('span', { class: 'chip' }, ROLE_LABEL[member.role] ?? member.role) : h('span', { class: 'chip warn' }, 'Not in the clan now'),
    info && membershipText(info) ? h('span', { class: 'chip' }, membershipText(info)) : null,
    member && iAmLeader(playerView.members) && lastActive(playerView.activity, tag) ? h('span', { class: 'chip' }, `Last activity: ${lastActiveText(lastActive(playerView.activity, tag))}`) : null,
    member?.warPreference ? h('span', { class: `chip ${member.warPreference === 'out' ? 'warn' : 'ok'}` }, member.warPreference === 'out' ? 'War off in game' : 'War on in game') : null,
    out ? h('span', { class: 'chip warn' }, `Marked out by ${out.byName ?? '?'}`) : null,
  ];

  // Attack wins leaves out ranked battles, so it reads 0 for most of the clan: only show it when it means something, else just the donations
  const season = member && typeof member.attackWins === 'number' && activityUsable(playerView.members)
    ? stat('Attack wins', String(member.attackWins), typeof member.donations === 'number' ? `${member.donations} donated · ${member.donationsReceived ?? 0} received` : '')
    : member && typeof member.donations === 'number'
      ? stat('Donated', member.donations.toLocaleString(), `${(member.donationsReceived ?? 0).toLocaleString()} received`)
      : null;
  const cards = [
    stat('Attacks used', ps ? `${ps.used}/${ps.available}` : '—', ps ? `${pct(ps.reliability * 100, 1)} in ${ps.wars} finished war${ps.wars === 1 ? '' : 's'}` : 'no finished wars here yet'),
    stat('Avg stars', ps?.used ? ps.avgStars.toFixed(2) : '—', ps?.used ? `${pct(ps.avgDestruction, 1)} avg destruction` : ''),
    stat('3★ rate', ps?.used ? pct(ps.threeStarRate * 100, 1) : '—', ps?.used ? `${ps.threeStars} of ${ps.used} attacks` : ''),
    stat('War stars', member?.warStars != null ? member.warStars.toLocaleString() : '—', 'lifetime, all clans'),
    season,
    member?.heroes?.length ? stat('Heroes', pct(heroRatio(member.heroes) * 100), 'of max level') : null,
  ];

  const heroes = member?.heroes?.length
    ? h('div', { class: 'heroes' }, member.heroes.map((x) => h('span', {
      class: `hero${x.level >= x.maxLevel ? ' maxed' : ''}`, title: `${x.name} ${x.level}/${x.maxLevel}`,
    }, h('b', {}, heroShort(x.name)), ` ${x.level}`, h('span', { class: 'dim' }, `/${x.maxLevel}`))))
    : null;

  const per = Math.max(2, ...history.map((x) => x.war.attacksPerMember ?? 2));
  const rows = history.map(({ war, attacks, mapPosition }) => {
    const r = isEnded(war) ? warResult(war) : null;
    return h('tr', {},
      h('td', { class: 'sticky-col' }, new Date(war.startTime).toLocaleDateString([], { month: 'short', day: 'numeric' })),
      h('td', { class: 'num dim', title: 'This player\'s own base number in that war. The numbers in the attacks are the enemy base numbers.' }, mapPosition ? `#${mapPosition}` : '—'),
      h('td', { class: 'opp' }, badgeImg(war.opponent.badge), h('span', { class: 'pname' }, war.opponent.name)),
      ...Array.from({ length: per }, (_, i) => attackCell(attacks[i])),
      h('td', {}, r ? resultBadge(r) : h('span', { class: 'badge live', title: STATE_LABEL[war.state] ?? war.state }, war.state === 'preparation' ? 'Prep' : 'Live')));
  });
  const table = history.length
    ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { class: 'sticky-col' }, 'War'), h('th', { class: 'num', title: 'This player\'s own base number in that war. The numbers in the attacks are the enemy base numbers.' }, '#'), h('th', {}, 'Opponent'),
        ...Array.from({ length: per }, (_, i) => h('th', {}, `Attack ${i + 1}`)), h('th', {}, 'Result'))),
      h('tbody', {}, rows)))
    : h('p', { class: 'muted' }, 'Not in any saved war yet.');

  const leagueBox = h('div', { class: 'league' }); // filled in once the league files are loaded
  panel.replaceChildren(
    back,
    h('div', { class: 'player-head' }, thIcon(th), h('div', {}, h('h2', {}, name), h('p', { class: 'muted tag' }, tag))),
    h('p', { class: 'chips' }, chips),
    h('div', { class: 'summary' }, cards),
    heroes,
    h('h3', {}, 'Wars', playerView.rollup?.wars ? h('span', { class: 'muted' }, ` latest ${playerView.rollup.keep}`) : null),
    table,
    leagueBox,
  );
  fillLeague(leagueBox, tag);
}

/** Every saved league season, newest first (made-up ones on localhost when there is no real data, see useSample). */
let leagueSeasons = null;
async function loadLeagueSeasons() {
  if (leagueSeasons) return leagueSeasons;
  try {
    let ids, file;
    if (await useSample()) {
      ids = ['2027-01', '2026-12'];
      file = (sid) => (sid === '2027-01' ? 'test/fixtures/cwl-sample.json' : `test/fixtures/cwl-sample-${sid}.json`);
    } else {
      ids = (await getJson('data/cwl/index.json')).seasons ?? [];
      file = (sid) => `data/cwl/${sid}.json`;
    }
    leagueSeasons = await Promise.all(ids.map((sid) => getJson(file(sid))));
  } catch {
    leagueSeasons = []; // no league data yet
  }
  return leagueSeasons;
}

/** The League section of a profile: one row per saved season the player was in a round of, each round as stars and percent. */
async function fillLeague(box, tag) {
  const stars = CONFIG.cwlFullStars;
  const found = (await loadLeagueSeasons()).map((season) => {
    const progress = cwlProgress(season, stars);
    const row = progress.rows.find((r) => r.tag === tag);
    return row?.rounds ? { season, progress, row } : null;
  }).filter(Boolean);
  if (!found.length) return; // nothing to show: no section at all
  const last = Math.max(...found.flatMap((f) => f.progress.roundList));
  const rounds = Array.from({ length: last }, (_, i) => i + 1);
  box.replaceChildren(
    h('h3', {}, 'League'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {},
        h('th', { class: 'sticky-col' }, 'Season'),
        h('th', { class: 'num' }, 'Stars'),
        ...rounds.map((n) => h('th', {}, `Round ${n}`)))),
      h('tbody', {}, found.map(({ season, row }) => h('tr', {},
        h('td', { class: 'sticky-col' }, fmtSeason(season.season)),
        h('td', { class: 'num' }, row.stars),
        ...rounds.map((n) => roundCell(row.byRound?.[n]))))))));
}

// ---------- Lineup view ----------
// The "out" list is shared through the Worker (CONFIG.availabilityUrl), so every leader sees the same marks.
// Anyone can read it. Leaders and co-leaders (by the tag entered at the gate) can change it; the Worker
// checks this too. Marks stay until someone ticks the player back in.
const EDIT_ROLES = new Set(['leader', 'coLeader']);
// A leader or co-leader on this device: they see the Inactive list and Last activity, which are not for the whole clan
function iAmLeader(members) {
  const me = members.find((m) => m.tag === localStorage.getItem(STORE_KEY));
  return !!me && (EDIT_ROLES.has(me.role) || (CONFIG.extraEditors ?? []).includes(me.tag));
}
// Rotation (rest players who played the last 3 wars) is switched off and its checkbox hidden for now.
// Set ROTATION_ON to true and remove `hidden` from the checkbox in index.html to bring it back.
const ROTATION_ON = false;
const lineupView = { rotate: ROTATION_ON && localStorage.getItem('wt-rotate') !== 'off', wars: [], members: [], roster: null, teamSize: 25, out: new Map(), pinned: new Map(), added: new Map(), dropped: new Map(), cwlAdded: new Map(), cwlDropped: new Map(), canEdit: false, myTag: '', busy: false, error: '', offline: false, inactive: new Set(), activity: null };

// A local copy (localhost) never changes the live marks: the Worker holds the clan's real lists, so a test tick would
// show for every leader. It works on its own copy instead: the live lists as they were when first read in this tab, with
// the same rules as the Worker. A new tab starts again from the live lists. Add ?live to the address to use the Worker.
const localCopy = ['localhost', '127.0.0.1'].includes(location.hostname) && !new URLSearchParams(location.search).has('live');

async function localApi(path, body) {
  const list = path.replace(/\/clear$/, ''); // the list a clear empties
  const key = `wt-local:${list}`;
  let state = JSON.parse(sessionStorage.getItem(key) ?? 'null');
  if (!state) {
    const res = await fetch(CONFIG.availabilityUrl + list, { cache: 'no-store' });
    state = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(state.message || `The server answered ${res.status}.`);
  }
  if (body) state = localChange(state, list, path !== list, body);
  sessionStorage.setItem(key, JSON.stringify(state));
  return state;
}

// The Worker's rules on a copy. Marks: In and Out replace each other, so do the checkbox's add and drop; setting Out
// clears add / drop, add clears Out, In clears drop; turning one off only removes a mark of that kind. Sign-ups: in or not.
function localChange(state, list, isClear, body) {
  if (list === '/cwl') {
    if (isClear) return { cwl: [] };
    const cwl = (state.cwl ?? []).filter((o) => o.tag !== body.target);
    if (body.in) cwl.push(localMark(body.target));
    return { cwl };
  }
  const lists = Object.fromEntries(['out', 'in', 'add', 'drop'].map((k) => [k, [...(state[k] ?? [])]]));
  if (isClear) { lists[body.kind ?? 'out'] = []; return lists; }
  const kind = ['in', 'add', 'drop'].find((k) => typeof body[k] === 'boolean') ?? 'out';
  const drop = (k) => { lists[k] = lists[k].filter((o) => o.tag !== body.target); };
  if (!body[kind]) { drop(kind); return lists; }
  const together = kind === 'add' || kind === 'drop' ? ['add', 'drop'] : ['out', 'in'];
  together.forEach(drop);
  if (kind === 'out') { drop('add'); drop('drop'); }
  if (kind === 'add') drop('out');
  if (kind === 'in') drop('drop');
  lists[kind].push(localMark(body.target));
  return lists;
}

function localMark(tag) {
  const name = (t) => lineupView.members.find((m) => m.tag === t)?.name ?? t;
  return { tag, name: name(tag), by: lineupView.myTag, byName: name(lineupView.myTag), at: new Date().toISOString() };
}

async function availabilityApi(path, body) {
  return localCopy ? localApi(path, body) : workerApi(path, body);
}

async function workerApi(path, body, retried = false) {
  const session = localStorage.getItem(SESSION_KEY);
  const res = await fetch(CONFIG.availabilityUrl + path, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(session ? { session, ...body } : body) }
    : { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  // A leader on a browser without the proof (an old sign-in, or it expired): confirm once, then repeat the change
  if (body && data.error === 'verify_required' && !retried && (await verifyToken(body.actor))) return workerApi(path, body, true);
  if (!res.ok) throw new Error(data.message || `The server answered ${res.status}.`);
  return data;
}

// The Worker answers { out: [...], in: [...] } (an older Worker has no `in`). The war and the league plan keep their own
// marks (scope 'war' or 'cwl'): a mark on one never shows on the other.
const marksPath = (scope) => (scope === 'cwl' ? '/cwl/picks' : '/availability');
function applyMarks(data, scope = 'war') {
  const out = new Map((data?.out ?? []).map((o) => [o.tag, o]));
  if (scope === 'cwl') {
    // The league plan's In checkbox: ticked in ("add") or unticked ("drop"). Only the round being planned uses them (cwlRoundMarks).
    lineupView.cwlAdded = new Map((data?.add ?? []).map((o) => [o.tag, o]));
    lineupView.cwlDropped = new Map((data?.drop ?? []).map((o) => [o.tag, o]));
    return;
  }
  lineupView.out = out;
  lineupView.pinned = new Map(livePins(data?.in, lineupView.wars).map((o) => [o.tag, o])); // marks from before the last war ended are old
  lineupView.added = new Map(livePins(data?.add, lineupView.wars).map((o) => [o.tag, o])); // same rule for the leaders' lineup checkbox
  lineupView.dropped = new Map(livePins(data?.drop, lineupView.wars).map((o) => [o.tag, o]));
}

// A failed fetch (no connection) is a TypeError; anything else is the server answering with a problem
function setLineupError(e, text) {
  lineupView.offline = e instanceof TypeError;
  lineupView.error = lineupView.offline ? 'No internet' : `${text} ${e.message}`;
}

function cloudOffIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M3 3l18 18M7.5 7.6A5.5 5.5 0 0 0 7 18h11a4 4 0 0 0 1.6-.3M9.2 4.9A5.5 5.5 0 0 1 17 9.5a4 4 0 0 1 3.4 5');
  svg.append(path);
  return svg;
}

async function loadSharedOut() {
  if (!CONFIG.availabilityUrl) return;
  try {
    applyMarks(await availabilityApi('/availability'));
    lineupView.error = '';
  } catch (e) {
    setLineupError(e, 'Could not load the out list.');
  }
  // The league marks are their own list; an older Worker without it just leaves them empty
  try { applyMarks(await availabilityApi('/cwl/picks'), 'cwl'); } catch { applyMarks(null, 'cwl'); }
  renderLineup();
  if (cwlReady) renderCwl();
}

async function changeOut(path, body, scope = 'war') {
  if (!lineupView.canEdit || lineupView.busy) return;
  lineupView.busy = true;
  renderLineup();
  if (cwlReady) renderCwl();
  try {
    applyMarks(await availabilityApi(path, { actor: lineupView.myTag, ...body }), scope);
    lineupView.error = '';
  } catch (e) {
    setLineupError(e, 'Not saved.');
  }
  lineupView.busy = false;
  renderLineup();
  if (cwlReady) renderCwl();
}

const setOut = (tag, isOut, scope = 'war') => changeOut(marksPath(scope), { target: tag, out: isOut }, scope);
const setIn = (tag, isIn, scope = 'war') => changeOut(marksPath(scope), { target: tag, in: isIn }, scope);
// The lineup checkbox: tick puts a player in by hand, untick takes them out of the lineup (to Next in line, not the Out list)
const setPicked = (tag, inLineup) => changeOut(marksPath('war'), { target: tag, [inLineup ? 'add' : 'drop']: true });

// One control per player: 👍 gets a spot (a survey yes, or a leader's call), 👎 no spot. Tap the lit one again to clear it;
// with neither lit the rules decide. The Worker keeps In and Out exclusive: setting one replaces the other.
function surveyButtons(p) {
  const pinned = lineupView.pinned;
  const outList = lineupView.out;
  const isIn = pinned.has(p.tag);
  const isOut = outList.has(p.tag);
  const locked = !lineupView.canEdit || lineupView.busy;
  const button = (kind, on, label, action) => {
    const b = h('button', {
      type: 'button', class: `mark-btn ${kind}${on ? ' on' : ''}`, 'aria-pressed': String(on), 'aria-label': `${label} ${p.name}`,
      title: label, disabled: locked, on: { click: action },
    });
    b.append(thumb(kind));
    return b;
  };
  return h('span', { class: 'survey' },
    button('up', isIn, isIn ? 'Gets a spot, tap to clear' : 'Gets a spot', () => setIn(p.tag, !isIn)),
    button('down', isOut, isOut ? 'No spot, tap to clear' : 'No spot', () => setOut(p.tag, !isOut)));
}

// The league plan's ticks count for the round being planned only: those set before the latest round's battle day began
// were for an earlier round. Before round 1 starts, all of them count.
function cwlRoundMarks() {
  const starts = (cwlView.latest?.rounds ?? []).filter((r) => r.state === 'inWar' || r.state === 'warEnded')
    .map((r) => Date.parse(r.startTime)).filter(Number.isFinite);
  const cutoff = starts.length ? Math.max(...starts) : -Infinity;
  const live = (marks) => new Map([...marks].filter(([, o]) => !o.at || Date.parse(o.at) > cutoff));
  return { added: live(lineupView.cwlAdded), dropped: live(lineupView.cwlDropped) };
}

// The league plan's In checkbox: ticked = plays this round. Ticking or unticking moves only that player, nobody else, so the
// lineup can go over or under 15 (the Lineup card says so). Both replace each other in the Worker.
function cwlBox(p, plays, tickedIn, unticked) {
  const mark = tickedIn ?? unticked;
  const by = mark ? ` (${unticked ? 'unticked' : 'ticked'} by ${mark.byName ?? '?'})` : '';
  return h('input', {
    type: 'checkbox', checked: plays, title: (plays ? 'Plays this round' : 'Rests this round') + by,
    'aria-label': `${p.name} plays this round`, disabled: !lineupView.canEdit || lineupView.busy,
    on: { change: () => changeOut(marksPath('cwl'), { target: p.tag, [plays ? 'drop' : 'add']: true }, 'cwl') },
  });
}

// Who set a mark and when: the name, with the date on a second line (the cell wraps, so a long name or date never
// widens the table on a tablet). A leader sees who to ask about a change.
function markedByCell(o, cls = 'hide-sm') {
  return h('td', { class: `dim marked-by ${cls}`.trim() },
    o ? h('span', { class: 'mb-name' }, o.byName ?? '?') : null,
    o?.at ? h('span', { class: 'mb-at' }, fmtShort(o.at)) : null);
}
// "2h ago", "5d ago" or "Nd+ ago" from the activity file
const activeCell = (tag) => h('td', { class: 'dim active-col' }, lastActiveText(lastActive(lineupView.activity, tag)));

// A thumb for the In / Out headers: green up, red down (drawn, so the colour is the same on every device)
const THUMB = '<path d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"/>';
function thumb(kind) {
  const span = h('span', {});
  span.innerHTML = `<svg class="thumb ${kind}" viewBox="0 0 24 24" aria-hidden="true">${kind === 'down' ? THUMB.replace('<path ', '<path transform="rotate(180 12 12)" ') : THUMB}</svg>`;
  return span;
}

// Icons for the From lineup column. Drawn (not emoji) so they look the same on every device; each carries its meaning
// as a hover title and a screen-reader label, and the table has a key line above it.
const FROM_LINEUP = {
  in: { text: 'set in', title: 'A leader set this player in' },
  out: { text: 'set out', title: 'A leader set this player out, but they are in the war' },
  suggested: { text: 'suggested', title: 'Suggested by the rules' },
  added: { text: 'added', title: 'Not suggested: added after the plan' },
};
function fromIcon(kind) {
  const info = FROM_LINEUP[kind];
  const box = h('span', { class: `fl fl-${kind}`, role: 'img', title: info.title, 'aria-label': info.text });
  if (kind === 'in' || kind === 'out') box.append(thumb(kind === 'in' ? 'up' : 'down'));
  else {
    const path = kind === 'added' ? 'M12 5v14M5 12h14' : 'M5 12.5l4.5 4.5L19 7.5'; // a plus, a check
    box.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  }
  return box;
}

// The In checkbox: ticked = in this lineup. A leader unticks to take a player out (to Next in line, not the Out list) and
// ticks a Next in line player to add them. Everyone else sees it, greyed.
function lineupBox(p, inLineup) {
  return h('input', {
    type: 'checkbox', checked: inLineup, title: p.pinned ? 'Set in: use the thumbs to change' : inLineup ? 'In the lineup' : 'Not in the lineup',
    'aria-label': `${p.name} in the lineup`, disabled: !lineupView.canEdit || lineupView.busy || p.pinned, // set in is the thumbs' call
    on: { change: () => setPicked(p.tag, !inLineup) },
  });
}

// The game has no "last online": Active is the last change we saw in numbers that only move when someone plays
const ACTIVE_TIP = 'The game has no last online: this is the last time their donations, builder trophies, XP, attack wins, war attacks or raid attacks changed. Nd+ ago (4d+, 5d+, …) means no change since we started watching, so at least that long';
// The key under the tables, for leaders (the column is theirs only)
function showActivityNote(id) {
  const el = $(id);
  el.hidden = !iAmLeader(lineupView.members);
  const plus = lineupView.members.some((m) => activityIsMinimum(lastActive(lineupView.activity, m.tag))); // "Nd+ ago" only needs a key while someone shows it
  el.replaceChildren(...(el.hidden ? [] : [h('b', {}, 'Last activity: '), 'donations, XP, regular or builder battles, war or raid attacks.', ...(plus ? [' ', h('b', {}, 'Nd+ ago: '), 'none seen since we started watching, so at least N days.'] : [])]));
}

// The reason's parts ("Fill-in · skipped last war · heroes 45%"), each in its own span: one line each on a phone, a " · " line on a wide screen
function whyParts(reason) {
  return String(reason ?? '').split(' · ').flatMap((part, i) => [i ? h('span', { class: 'why-sep' }, ' · ') : null, h('span', { class: 'why-part' }, part)]);
}

function lineupTable(rows, { withPosition = false, inLineup = false } = {}) {
  const showActive = iAmLeader(lineupView.members);
  const head = h('tr', {},
    withPosition ? h('th', { class: 'num' }, '#') : null,
    h('th', { class: 'sticky-col' }, 'Player'),
    h('th', { class: 'num hide-sm', title: 'Average stars per attack in the last wars' }, 'Avg ★'),
    h('th', { class: 'form-col' }, `Last ${FORM_WARS}`),
    h('th', { class: 'num spot', title: 'Survey: gets a spot or no spot.' }, 'Spot'),
    h('th', { class: 'in-col', title: 'In this lineup. Leaders tick to add, untick to remove.' }, 'In'),
    h('th', { class: 'why-col' }, 'Why'),
    showActive ? h('th', { class: 'active-col', title: ACTIVE_TIP }, 'Last activity') : null, // leaders only
    lineupView.canEdit ? h('th', { class: 'hide-sm marked-by' }, 'Marked by') : null); // who marked is for leaders only
  const body = rows.map((p) => h('tr', { class: p.out ? 'marked-out' : '' },
    withPosition ? h('td', { class: 'num dim' }, p.position) : null,
    nameCell(p.name, p.townHallLevel, p.tag),
    h('td', { class: 'num hide-sm' }, p.stat?.used ? p.stat.avgStars.toFixed(1) : '—'),
    h('td', { class: 'form-col' }, formDots(p.tag)),
    h('td', { class: 'num spot' }, surveyButtons(p)),
    h('td', { class: 'in-col' }, lineupBox(p, inLineup)),
    h('td', { class: 'why' }, whyParts(p.reason)),
    showActive ? activeCell(p.tag) : null,
    lineupView.canEdit ? markedByCell(lineupView.pinned.get(p.tag) ?? lineupView.added.get(p.tag) ?? lineupView.dropped.get(p.tag) ?? lineupView.out.get(p.tag)) : null));
  // Marked out come last: a divider row above them, like "Resting this round" on the league plan
  const firstOut = rows.findIndex((p) => p.out);
  if (firstOut >= 0) body.splice(firstOut, 0, h('tr', { class: 'sep' }, h('td', { colspan: head.children.length }, 'Set out')));
  return [h('thead', {}, head), h('tbody', {}, body)];
}

function renderLineup() {
  // Out = marked out on the shared list (the in-game war switch is only shown, see lineup.js). Leavers drop off.
  // Marked-out players are never picked: they are listed last in next in line, under a divider.
  const available = lineupView.members.filter((m) => !lineupView.out.has(m.tag));

  const build = () => buildLineup({
    inactive: lineupView.inactive, pinned: new Set(lineupView.pinned.keys()), added: new Set(lineupView.added.keys()), dropped: new Set(lineupView.dropped.keys()), out: new Set(lineupView.out.keys()), members: lineupView.members, wars: lineupView.wars, teamSize: lineupView.teamSize, roster: lineupView.roster,
    rotateAfter: lineupView.rotate ? ROTATE_AFTER : 0,
  });
  let result = build();
  // Follow the suggested war size until someone picks a size by hand
  if (!lineupView.sizeManual && available.length && result.suggestedSize !== lineupView.teamSize) {
    lineupView.teamSize = result.suggestedSize;
    $('lineup-size').value = String(result.suggestedSize);
    result = build();
  }
  const { lineup, bench, windowWars, rotated, ready, waiting, suggestedSize } = result;
  renderSizeHint(ready, suggestedSize, lineup.length, waiting);
  const notes = [
    !lineupView.members.length ? 'No members yet' : windowWars ? `Based on the last ${windowWars} war${windowWars === 1 ? '' : 's'}` : 'Ranked by town hall and heroes until wars finish',
    lineup.length < lineupView.teamSize ? `only ${available.length - bench.filter((p) => p.held).length} available` : '',
    lineupView.pinned.size ? h('span', {}, `${lineupView.pinned.size} set in`, lineupView.pinned.size > lineupView.teamSize ? h('span', { class: 'nudge-text' }, ', more than the war size') : lineupView.pinned.size >= 0.8 * lineupView.teamSize ? h('span', { class: 'nudge-text' }, ', almost the whole war') : null) : '',
    rotated ? `${rotated} resting` : '',
  ].filter(Boolean);
  $('lineup-note').replaceChildren(...notes.flatMap((n, i) => (i ? [' · ', n] : [n])));

  showActivityNote('lineup-activity-note');
  for (const id of ['lineup-table', 'bench-table']) $(id).classList.toggle('no-leader-cols', !iAmLeader(lineupView.members)); // members: the columns spread out (style.css)
  $('lineup-table').replaceChildren(...lineupTable(lineup, { withPosition: true, inLineup: true }));
  $('bench-title').hidden = !bench.length;
  $('bench-table').parentElement.hidden = !bench.length;
  $('bench-table').replaceChildren(...lineupTable(bench.map((p, i) => ({ ...p, position: lineup.length + i + 1 })), { withPosition: true })); // numbered on from the lineup, marked out too

  $('lineup-legend').hidden = !lineupView.canEdit; // only leaders see the boxes
  $('out-clear').hidden = !lineupView.canEdit || !lineupView.out.size;
  $('out-clear').disabled = lineupView.busy;
  // Back to the rules' pick: only when a leader has ticked, unticked or picked a size (set ins and set outs stay)
  $('reset-suggested').hidden = !lineupView.canEdit || !(lineupView.added.size || lineupView.dropped.size || lineupView.sizeManual);
  $('reset-suggested').disabled = lineupView.busy;
  $('in-clear').hidden = !lineupView.canEdit || !lineupView.pinned.size;
  $('in-clear').disabled = lineupView.busy;

  const help = $('out-help');
  if (lineupView.error) {
    help.className = 'out-help error';
    if (lineupView.offline) help.replaceChildren(cloudOffIcon(), lineupView.error);
    else help.textContent = lineupView.error;
  } else {
    help.className = 'muted out-help';
    help.textContent = !CONFIG.availabilityUrl ? ''
      : lineupView.canEdit ? (lineupView.busy ? 'Saving…' : localCopy ? 'Local copy: changes stay in this tab, not on the live site' : '')
        : lineupView.out.size ? 'Only leaders can edit' : '';
  }
}

/** Town hall balance of two sets of town hall levels (Active war tab and CWL plan). */
function renderMatchup(box, ours, theirs) {
  const m = thMatchup(ours, theirs);
  if (!m) { box.hidden = true; return; }
  const higher = m.diff > 0;
  const verdict = m.band === 'even' ? 'Evenly matched'
    : `${higher ? 'We are' : 'They are'} ${m.band === 'slight' ? 'a bit' : 'clearly'} higher`;
  const at = m.band === 'even' ? 50 : 50 - Math.max(-2, Math.min(2, m.diff)) * 25; // even: on the line, like the wording; marker: left = us higher, right = them higher (Us comes first, like the cards)
  box.hidden = false;
  box.replaceChildren(
    h('div', { class: 'matchup-head' }, h('b', {}, 'Town halls'), h('span', {}, verdict)),
    h('div', { class: 'matchup-track', role: 'img', 'aria-label': verdict },
      h('span', { class: 'matchup-mid' }), h('span', { class: `matchup-dot ${m.band}`, style: `left:${at}%` })),
    h('div', { class: 'matchup-ends' }, h('span', {}, `Us ${m.us.toFixed(1)}`), h('span', {}, `Them ${m.them.toFixed(1)}`)));
}

function renderSizeHint(ready, suggested, inLineup, waiting) {
  const box = $('size-hint-main');
  if (!lineupView.members.length) { box.replaceChildren(); return; }
  // "20 vs 20 · 20 ready"; "Suggested" only when the size picked is not the suggested one
  const differs = lineupView.teamSize !== suggested;
  // The same card as the CWL lock notice: a gold edge only when something needs a look (another size is suggested, or nearly everyone is set in)
  $('size-hint').classList.toggle('attn', differs || lineupView.pinned.size >= 0.8 * lineupView.teamSize);
  const parts = [h('span', {}, h('b', {}, differs ? `Suggested: ${suggested} vs ${suggested}` : `${suggested} vs ${suggested}`), ` · ${ready} ready${ready < suggested ? `, ${suggested - ready} fill-in${suggested - ready === 1 ? '' : 's'}` : ''}`)];
  if (differs) {
    parts.push(h('button', { class: 'btn small', type: 'button', on: { click: () => {
      lineupView.sizeManual = false;
      renderLineup();
    } } }, `Use ${suggested}`));
  }
  // Ticks can leave the lineup off a war size: warn. Otherwise ready players beyond the size are expected: a plain note.
  if (inLineup % 5) parts.push(h('span', { class: 'warn-text' }, `${inLineup} in the lineup: remove ${inLineup % 5} or add ${5 - inLineup % 5} for a valid war size`));
  else if (waiting > 0) parts.push(h('span', { class: 'muted' }, `${waiting} more ready in next in line`));
  box.replaceChildren(...parts);
}

function setupLineup(wars, members, roster, activity) {
  lineupView.wars = wars;
  lineupView.members = members;
  lineupView.roster = roster;
  lineupView.activity = activity; // last active, for the Last activity column (lineup tables and CWL sign-up)
  lineupView.inactive = new Set(checkInList({ members, wars, roster, activity }).list.map((p) => p.tag));
  lineupView.myTag = CONFIG.gate === 'tag' ? (localStorage.getItem(STORE_KEY) ?? '') : '';
  const me = members.find((m) => m.tag === lineupView.myTag);
  lineupView.canEdit = !!CONFIG.availabilityUrl && !!me
    && (EDIT_ROLES.has(me.role) || (CONFIG.extraEditors ?? []).includes(me.tag));
  localStorage.removeItem('wt-out'); // the old per-device list is no longer used

  const sizes = [...SIZES];
  const latest = wars[0]?.teamSize;
  if (latest && !sizes.includes(latest)) sizes.push(latest);
  lineupView.teamSize = latest ?? 25;
  const rotate = $('lineup-rotate');
  rotate.checked = lineupView.rotate;
  rotate.addEventListener('change', () => {
    lineupView.rotate = rotate.checked;
    localStorage.setItem('wt-rotate', rotate.checked ? 'on' : 'off');
    renderLineup();
  });
  const select = $('lineup-size');
  for (const n of sizes.sort((a, b) => a - b)) {
    select.append(h('option', { value: n, selected: n === lineupView.teamSize }, `${n} vs ${n}`));
  }
  select.addEventListener('change', () => { lineupView.teamSize = Number(select.value); lineupView.sizeManual = true; renderLineup(); });
  $('out-clear').addEventListener('click', () => {
    if (confirm('Clear all opt-outs for everyone?')) changeOut('/availability/clear', {});
  });
  // Reset to suggested: clears every tick and untick (shared, so for every leader) and the size picked on this device.
  // Set ins and set outs are who is available, not edits to the suggestion: they stay.
  $('reset-suggested').addEventListener('click', async () => {
    const ticks = lineupView.added.size || lineupView.dropped.size;
    if (ticks && !confirm('Reset the lineup? This clears every tick and untick for everyone. Set ins and set outs stay.')) return;
    lineupView.sizeManual = false;
    if (lineupView.added.size) await changeOut('/availability/clear', { kind: 'add' });
    if (lineupView.dropped.size) await changeOut('/availability/clear', { kind: 'drop' });
    renderLineup();
  });
  $('in-clear').addEventListener('click', () => {
    if (confirm('Clear all opt-ins for everyone?')) changeOut('/availability/clear', { kind: 'in' });
  });
  // Pick up other leaders' changes whenever the Lineup tab is opened
  addEventListener('hashchange', () => { if (location.hash === '#lineup') loadSharedOut(); });
  renderLineup();
  loadSharedOut();
}

// ---------- Clan War League ----------
// Two parts. Sign-up: leaders tick who wants to be in the league roster (shared through the Worker, like the Out
// list). Season: progress per player from the saved league data (data/cwl/), with the stars still needed.
let cwlReady = false; // renderCwl needs the player list, so marks changes before setupCwl must not call it
const cwlView = { filter: 'all', signupSort: { key: 'th', dir: 'desc' }, resultsSort: { key: 'stars', dir: 'desc' }, performance: new Map(), warStats: new Map(), latest: null, season: null, seasons: [], picked: null, signed: new Map(), error: '', offline: false, busy: false };

const fmtSeason = (id) => new Date(`${id.slice(0, 7)}-01T12:00:00`) /* 2027-01 or 2027-01-01 */.toLocaleDateString([], { month: 'long', year: 'numeric' });

// Local trying only: on localhost, made-up league data (scripts/make-cwl-sample.mjs) is used when there is no real
// league data yet. ?sample forces it, ?sample=off turns it off. Never active on the live site.
const onLocalhost = ['localhost', '127.0.0.1'].includes(location.hostname);
const sampleParam = new URLSearchParams(location.search).get('sample');
async function useSample() {
  if (!onLocalhost || sampleParam === 'off') return false;
  if (sampleParam !== null) return true;
  try { return !((await getJson('data/cwl/index.json')).seasons ?? []).length; } catch { return true; }
}

async function loadCwlSeason(id) {
  try {
    if (await useSample()) {
      // the season in progress, and a finished one for the season picker
      cwlView.seasons = ['2027-01', '2026-12'];
      const file = (sid) => (sid === '2027-01' ? 'test/fixtures/cwl-sample.json' : `test/fixtures/cwl-sample-${sid}.json`);
      cwlView.picked = cwlView.seasons.includes(id) ? id : '2027-01';
      cwlView.latest = await getJson(file('2027-01'));
      cwlView.season = cwlView.picked === '2027-01' ? cwlView.latest : await getJson(file(cwlView.picked));
      renderCwl();
      return;
    }
    if (!cwlView.seasons.length) cwlView.seasons = (await getJson('data/cwl/index.json')).seasons ?? [];
    const newest = cwlView.seasons[0] ?? null;
    cwlView.picked = cwlView.seasons.includes(id) ? id : newest;
    cwlView.latest = newest ? await getJson(`data/cwl/${newest}.json`) : null; // the Plan tab always uses the newest season
    cwlView.season = cwlView.picked === newest ? cwlView.latest : await getJson(`data/cwl/${cwlView.picked}.json`); // the Results tab, as picked
  } catch {
    cwlView.latest = null;
    cwlView.season = null; // no league yet
  }
  renderCwl();
}

async function loadCwlSignups() {
  if (!CONFIG.availabilityUrl) return;
  try {
    cwlView.signed = new Map(((await availabilityApi('/cwl')).cwl ?? []).map((o) => [o.tag, o]));
    cwlView.error = '';
  } catch (e) {
    setCwlError(e, 'Could not load the sign-up list.');
  }
  renderCwl();
}

function setCwlError(e, text) {
  cwlView.offline = e instanceof TypeError; // a failed fetch (no connection) is a TypeError
  cwlView.error = cwlView.offline ? 'No internet' : `${text} ${e.message}`;
}

async function changeCwl(path, body) {
  if (!lineupView.canEdit || cwlView.busy) return;
  cwlView.busy = true;
  renderCwl();
  try {
    cwlView.signed = new Map(((await availabilityApi(path, { actor: lineupView.myTag, ...body })).cwl ?? []).map((o) => [o.tag, o]));
    cwlView.error = '';
  } catch (e) {
    setCwlError(e, 'Not saved.');
  }
  cwlView.busy = false;
  renderCwl();
}

// A table header that sorts: click to sort by `key`, again to flip. The arrow shows the current sort.
function sortHead(label, key, sort, { cls = '', dir = 'desc', tip = '' } = {}) {
  return h('th', {
    class: `sortable ${cls}`, title: tip ? `${tip}. Click to sort` : 'Click to sort',
    on: { click: () => { sort.dir = sort.key === key ? (sort.dir === 'desc' ? 'asc' : 'desc') : dir; sort.key = key; renderCwl(); } },
  }, label + (sort.key === key ? (sort.dir === 'desc' ? ' ▾' : ' ▴') : ''));
}

// Rows by a value; rows without one always go last. Equal rows keep their order (the sort is stable).
function sortByValue(rows, value, dir) {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x == null || y == null) return (x == null) - (y == null);
    return sign * (typeof x === 'string' ? x.localeCompare(y) : x - y);
  });
}

// Regular war numbers for one player: attacks used out of available, average stars and destruction
function warStatCells(st) {
  if (!st?.used) return [h('td', { class: 'num dim' }, st?.available ? `0/${st.available}` : '—'), h('td', { class: 'num dim' }, '—'), h('td', { class: 'num dim hide-sm' }, '—')];
  return [
    h('td', { class: 'num' }, `${st.used}/${st.available}`),
    h('td', { class: 'num' }, st.avgStars.toFixed(1)),
    h('td', { class: 'num hide-sm' }, pct(st.avgDestruction, 1)),
  ];
}

// One round's attack in the same form as the war table: stars and percent, or why there is none
// One round's attack in the same form as the war table: stars and percent, or why there is none
function roundCell(r) {
  if (!r) return h('td', { class: 'dim' }, '—'); // not in that round's lineup
  if (!r.attack) return h('td', { class: r.ended ? 'missed' : 'dim' }, r.ended ? 'not used' : 'waiting');
  return h('td', {}, ...attackBody(r.attack.stars, r.attack.stars, r.attack.destructionPercentage));
}

/** The Active tab in CWL mode: the round being fought, laid out like a regular war (one attack each). */
function renderCwlActive(now) {
  $('cwlactive-empty').hidden = !!now;
  $('cwlactive-wrap').hidden = !now;
  if (!now) {
    $('cwlactive-title').textContent = 'No round running';
    $('cwlactive-summary').replaceChildren();
    $('cwlactive-matchup').hidden = true;
    $('cwlactive-empty').replaceChildren(h('a', { href: '#cwl' }, 'See the round plan'));
    return;
  }
  // No From lineup for the league: its In ticks last one round, so the round plan already shows who was picked
  renderWar({ ...now, plan: null, clan: { ...now.clan, members: now.clan.members.map((m, i) => ({ ...m, mapPosition: m.mapPosition ?? i + 1 })) }, teamSize: now.teamSize ?? now.clan.members.length, attacksPerMember: 1, opponent: { ...now.opponent, members: [] } }, 'cwlactive');
  $('cwlactive-title').prepend(`Round ${now.round} `);
  renderMatchup($('cwlactive-matchup'), now.clan.members.map((m) => m.townhallLevel), now.opponent?.townhalls ?? []);
}

function renderCwl() {
  // Strongest first: town hall, then how far the heroes are levelled (the same order the war Lineup uses), then name
  const members = [...playerView.members].sort((a, b) => (b.townHallLevel ?? 0) - (a.townHallLevel ?? 0)
    || heroRatio(b.heroes) - heroRatio(a.heroes) || a.name.localeCompare(b.name));
  const stars = CONFIG.cwlFullStars;

  // ----- Plan: who plays and rests next round, beside each player's season numbers.
  // From the in-game roster once the league exists, else from the sign-ups.
  const signedUp = members.filter((m) => cwlView.signed.has(m.tag)).map((m) => ({ tag: m.tag, name: m.name, townHallLevel: m.townHallLevel }));
  // The league plan has its own In ticks, apart from the war Lineup's: ticked in plays, unticked rests, nobody else moves
  const { added, dropped } = cwlRoundMarks();
  const plan = planRound(cwlView.latest, signedUp, {
    fullStars: CONFIG.cwlFullStars, pinned: new Set(added.keys()), away: new Set(dropped.keys()), performance: cwlView.performance,
    heroes: new Map(members.map((m) => [m.tag, heroRatio(m.heroes)])),
  });
  $('cwl-picks-clear').hidden = !lineupView.canEdit || !(added.size || dropped.size);
  $('cwl-picks-clear').disabled = lineupView.busy;
  $('cwl-heading').textContent = plan ? `Round ${plan.round} plan` : 'Round plan';
  // The round being fought right now (the next round's preparation runs during its battle day)
  const now = cwlView.latest?.rounds?.find((r) => r.state === 'inWar') ?? null;
  renderCwlActive(now);
  $('cwl-table-wrap').hidden = !plan;
  // Town halls of the planned lineup against this round's opponent (known once the round is scheduled)
  const roundWar = plan && cwlView.latest?.rounds?.find((r) => r.round === plan.round);
  // Who we face, like "vs ..." on a regular war (known once the round is scheduled)
  $('cwl-opponent').hidden = !roundWar?.opponent?.name;
  $('cwl-opponent').replaceChildren(...(roundWar?.opponent?.name ? ['vs ', badgeImg(roundWar.opponent.badge, 'md'), roundWar.opponent.name].filter(Boolean) : []));
  renderMatchup($('cwl-matchup'), (plan?.lineup ?? []).map((p) => p.townHallLevel), roundWar?.opponent?.townhalls ?? []);
  $('cwl-how').hidden = !plan;
  if (plan) {
    const inLeague = !!cwlView.latest; // before the league exists there are no season numbers yet
    const prev = inLeague && plan.round > 1 ? plan.round - 1 : 0; // last round's attack beside the plan
    const endedRounds = inLeague ? (cwlView.latest.rounds ?? []).filter((r) => r.state === 'warEnded').map((r) => r.round).sort((a, b) => a - b) : [];
    const cols = 2 + (inLeague ? 3 : 0) + (endedRounds.length ? 1 : 0) + (prev ? 1 : 0) + 2;
    // One dot per finished round, oldest left: attacked, missed, or not in that round's lineup (same dots as the Stats tab)
    const record = (p) => h('td', {}, h('span', { class: 'form', role: 'img', 'aria-label': 'Attack record by round' },
      endedRounds.map((n) => {
        const r = p.byRound?.[n];
        const st = !r ? 'out' : r.attack ? 'full' : 'none';
        return h('span', { class: `dot ${st}`, title: `Round ${n}: ${{ full: 'attacked', none: 'did not attack', out: 'not in the lineup' }[st]}` });
      })));
    // Two cards, like the Active tab: when the round starts (the deadline to change the lineup) and how full the lineup is
    const startsAt = now ? now.endTime : roundWar?.startTime;
    const over = plan.lineup.length - CWL_ROUND_SIZE;
    const spots = over > 0 ? `untick ${over}` : over < 0 ? (plan.bench.length ? `tick ${-over} more` : 'spots filled') : `${plan.bench.length} rest`;
    $('cwl-cards').replaceChildren(
      ...(startsAt ? [stat('Starts', fmtShort(startsAt), now ? `when Round ${now.round} ends` : 'battle day')] : []),
      stat('Lineup', `${plan.lineup.length} / ${CWL_ROUND_SIZE}`, spots));
    $('cwl-note').textContent = [
      plan.source === 'signup' ? 'From the sign-ups' : '', // the league roster is the normal case, so only the exception is said
      plan.outOfReach ? `${plan.outOfReach} can't reach ${stars} stars any more` : '',
    ].filter(Boolean).join(' · ');
    const row = (p, next, number) => {
      const name = nameCell(p.name, p.townHallLevel, p.tag);
      if (p.tags?.length) name.append(h('div', { class: 'chips' }, p.tags.map((t) => h('span', { class: 'chip' }, t))));
      return h('tr', { class: next === 'Rests' ? 'rest' : '' },
        h('td', { class: 'num dim' }, number ?? ''), // numbered for the players who play
        name,
        h('td', { class: 'form-col' }, formDots(p.tag)), // regular wars
        inLeague ? h('td', { class: 'num' }, p.stars) : null,
        inLeague ? h('td', { class: 'num hide-sm' }, p.avgDestruction != null ? pct(p.avgDestruction, 1) : '—') : null,
        inLeague ? h('td', { class: `num ${p.done ? 'done' : ''}` }, p.done ? '✓' : p.left) : null,
        endedRounds.length ? record(p) : null,
        prev ? roundCell(p.byRound?.[prev]) : null,
        h('td', { class: 'mark in-col' }, cwlBox(p, next === 'Plays', added.get(p.tag), dropped.get(p.tag)))); // everyone sees it; only leaders can change it
    };
    $('cwl-table').replaceChildren(
      h('thead', {}, h('tr', {},
        h('th', { class: 'num' }, '#'),
        h('th', { class: 'sticky-col' }, 'Player'),
        h('th', { class: 'form-col', title: 'Regular wars' }, `Last ${FORM_WARS}`),
        inLeague ? h('th', { class: 'num' }, 'Stars') : null,
        inLeague ? h('th', { class: 'num hide-sm' }, 'Avg %') : null,
        inLeague ? h('th', { class: 'num' }, `To ${stars}`) : null,
        endedRounds.length ? h('th', {}, 'Record') : null,
        prev ? h('th', {}, `Round ${prev}`) : null,
        h('th', { class: 'in-col', title: 'Plays this round. Leaders tick to put a player in, untick to rest them.' }, 'In'))),
      h('tbody', {},
        plan.lineup.map((p, i) => row(p, 'Plays', i + 1)),
        plan.bench.length ? h('tr', { class: 'sep' }, h('td', { colspan: cols }, 'Resting this round')) : null,
        plan.bench.map((p) => row(p, 'Rests'))));
  } else {
    $('cwl-cards').replaceChildren();
    $('cwl-note').textContent = cwlView.latest ? 'Season finished. See Results.' : 'No league yet. Tick players in Sign-up.';
  }

  // ----- Results: every round's attack as stars and percent, like the war table; any saved season
  const progress = cwlView.season ? cwlProgress(cwlView.season, stars) : null;
  const picker = $('cwl-season-select');
  picker.hidden = cwlView.seasons.length < 2;
  if (picker.options.length !== cwlView.seasons.length) picker.replaceChildren(...cwlView.seasons.map((id) => h('option', { value: id }, fmtSeason(id))));
  picker.value = cwlView.picked ?? '';
  $('cwl-results-wrap').hidden = !progress;
  if (progress) {
    $('cwl-results-note').textContent = [
      progress.finished ? 'Season finished' : progress.current ? `Round ${progress.current.round} of ${progress.roundsTotal}` : `${progress.roundsDone} of ${progress.roundsTotal} rounds done`,
      `${progress.rows.filter((r) => r.done).length} of ${progress.rows.length} reached ${stars} stars`,
    ].filter(Boolean).join(' · ');
    const oppOf = (n) => (cwlView.season?.rounds ?? []).find((r) => r.round === n)?.opponent ?? null;
    const rs = cwlView.resultsSort;
    const resultValue = { name: (p) => p.name, th: (p) => p.townHallLevel, stars: (p) => p.stars, avg: (p) => p.avgDestruction, left: (p) => p.left }[rs.key];
    const resultRows = sortByValue(progress.rows, resultValue, rs.dir);
    $('cwl-results-table').replaceChildren(
      h('thead', {}, h('tr', {},
        h('th', { class: 'num' }, '#'),
        sortHead('Player', 'name', rs, { cls: 'sticky-col', dir: 'asc' }),
        sortHead('TH', 'th', rs, { cls: 'num hide-sm' }),
        sortHead('Stars', 'stars', rs, { cls: 'num' }),
        sortHead('Avg %', 'avg', rs, { cls: 'num hide-sm' }),
        sortHead(`To ${stars}`, 'left', rs, { cls: 'num', dir: 'asc' }),
        ...progress.roundList.map((n) => h('th', {}, `Round ${n}`, h('div', { class: 'th-sub', title: oppOf(n)?.name ?? '' }, badgeImg(oppOf(n)?.badge, 'sm'), oppOf(n)?.name ?? ''))))),
      h('tbody', {}, resultRows.map((p, i) => h('tr', {},
        h('td', { class: 'num dim' }, i + 1), // the place in the current sort
        nameCell(p.name, p.townHallLevel, p.tag),
        h('td', { class: 'num hide-sm' }, `TH${p.townHallLevel}`),
        h('td', { class: 'num' }, p.stars),
        h('td', { class: 'num hide-sm' }, p.avgDestruction != null ? pct(p.avgDestruction, 1) : '—'),
        h('td', { class: `num ${p.done ? 'done' : ''}` }, p.done ? '✓' : p.left),
        ...progress.roundList.map((n) => roundCell(p.byRound?.[n]))))));
  } else {
    $('cwl-results-note').textContent = 'No league results yet.';
  }

  // Sign-up
  const signed = members.filter((m) => cwlView.signed.has(m.tag)).length;
  // While a league is running the roster comes from the game, so a tick here changes nothing: the list is shown but locked.
  // A season that is not this month's is old data, not a running league.
  const league = cwlView.latest;
  const leaguePlay = league ? cwlProgress(league, stars) : null;
  const running = !!leaguePlay && !leaguePlay.finished && league.season >= new Date().toISOString().slice(0, 7);
  $('cwl-count').textContent = !CONFIG.availabilityUrl ? '' : running ? `${signed} of 30 signed up` : `${signed} of 30 signed up for the next league`;
  // A card, not a line of helper text, so it is noticed
  $('cwl-lock').hidden = !running;
  if (running) {
    $('cwl-lock').replaceChildren(
      h('b', {}, 'League in progress · sign-up closed'),
      h('div', { class: 'hint-sub' }, `${fmtSeason(league.season)}, round ${leaguePlay.current?.round ?? leaguePlay.roundsDone + 1} of ${leaguePlay.roundsTotal}. The roster now comes from the game.`));
  }
  $('cwl-clear').hidden = !lineupView.canEdit || !signed;
  $('cwl-clear').disabled = cwlView.busy;
  let spot = 0;
  const ss = cwlView.signupSort;
  const warOf = (m) => cwlView.warStats.get(m.tag);
  const isSigned = (m) => cwlView.signed.has(m.tag);
  const signupFilters = [
    { key: 'all', label: 'All', test: () => true },
    { key: 'in', label: 'Signed up', test: isSigned },
    { key: 'out', label: 'Not signed up', test: (m) => !isSigned(m) },
    ...PLAYER_FILTERS.filter((f) => f.key !== 'all').map((f) => ({ key: f.key, label: f.label, test: (m) => warOf(m) && f.test(warOf(m)) })),
  ];
  filterChips($('cwl-filters'), signupFilters, cwlView.filter, (key) => { cwlView.filter = key; renderCwl(); });
  const shown = members.filter((signupFilters.find((f) => f.key === cwlView.filter) ?? signupFilters[0]).test);
  const signupValue = {
    name: (m) => m.name,
    in: (m) => (cwlView.signed.has(m.tag) ? 1 : 0),
    attacks: (m) => (warOf(m)?.available ? warOf(m).used / warOf(m).available + warOf(m).used / 1000 : null),
    stars: (m) => (warOf(m)?.used ? warOf(m).avgStars : null),
    avg: (m) => (warOf(m)?.used ? warOf(m).avgDestruction : null),
    th: (m) => m.townHallLevel ?? 0,
    active: (m) => { const a = lastActive(lineupView.activity, m.tag); return a ? Date.parse(a.at ?? a.watchingSince) : null; }, // oldest first = quietest first
  }[ss.key];
  const showActive = iAmLeader(members); // leaders only, like the lineup tables
  showActivityNote('cwl-activity-note');
  $('cwl-signup').replaceChildren(
    h('thead', {}, h('tr', {},
      h('th', { class: 'num' }, '#'),
      sortHead('Player', 'name', ss, { cls: 'sticky-col', dir: 'asc' }),
      sortHead('In', 'in', ss, { cls: 'num' }),
      h('th', { class: 'form-col' }, `Last ${FORM_WARS}`),
      sortHead('Attacks', 'attacks', ss, { cls: 'num' }), // regular war stats, to help decide who to sign up
      sortHead('Avg ★', 'stars', ss, { cls: 'num' }),
      sortHead('Avg %', 'avg', ss, { cls: 'num hide-sm' }),
      sortHead('TH', 'th', ss, { cls: 'num hide-sm' }),
      showActive ? sortHead('Last activity', 'active', ss, { cls: 'active-col', dir: 'asc', tip: ACTIVE_TIP }) : null,
      lineupView.canEdit ? h('th', { class: 'hide-sm marked-by' }, 'Marked by') : null)), // who ticked is for leaders only
    h('tbody', {}, sortByValue(shown, signupValue, ss.dir).map((m) => h('tr', {},
      h('td', { class: 'num dim' }, cwlView.signed.has(m.tag) ? ++spot : ''), // counts the signed-up players: 1 to 30
      nameCell(m.name, m.townHallLevel, m.tag),
      h('td', { class: 'num' }, h('input', {
        type: 'checkbox', checked: cwlView.signed.has(m.tag), 'aria-label': `CWL sign-up: ${m.name}`,
        disabled: !lineupView.canEdit || cwlView.busy || running, title: running ? 'Sign-up is closed while a league is running' : '',
        on: { change: (e) => changeCwl('/cwl', { target: m.tag, in: e.target.checked }) },
      })),
      h('td', { class: 'form-col' }, formDots(m.tag)),
      ...warStatCells(warOf(m)),
      h('td', { class: 'num hide-sm' }, `TH${m.townHallLevel}`),
      showActive ? activeCell(m.tag) : null,
      lineupView.canEdit ? markedByCell(cwlView.signed.get(m.tag)) : null))));

  const help = $('cwl-help');
  if (cwlView.error) {
    help.className = 'out-help error';
    if (cwlView.offline) help.replaceChildren(cloudOffIcon(), cwlView.error);
    else help.textContent = cwlView.error;
  } else {
    help.className = 'muted out-help';
    help.textContent = !CONFIG.availabilityUrl ? '' : lineupView.canEdit ? (cwlView.busy ? 'Saving…' : localCopy ? 'Local copy: changes stay in this tab, not on the live site' : '') : 'Only leaders can edit';
  }
}

function setupCwl() {
  $('cwl-picks-clear').addEventListener('click', async () => {
    if (!confirm('Clear all ticks and unticks on the round plan for everyone?')) return;
    await changeOut('/cwl/picks/clear', { kind: 'add' }, 'cwl');
    await changeOut('/cwl/picks/clear', { kind: 'drop' }, 'cwl');
  });
  $('cwl-clear').addEventListener('click', () => {
    if (confirm('Clear the whole CWL sign-up list for everyone?')) changeCwl('/cwl/clear', {});
  });
  $('cwl-season-select').addEventListener('change', (e) => loadCwlSeason(e.target.value));
  // Pick up other leaders' changes whenever the CWL tab is opened
  addEventListener('hashchange', () => { if (['#cwlactive', '#cwl', '#results', '#signup'].includes(location.hash)) { loadCwlSignups(); loadCwlSeason(cwlView.picked); loadSharedOut(); } });
  cwlReady = true;
  renderCwl();
  loadCwlSignups();
  loadCwlSeason();
}

// ---------- Tabs ----------
const TABS = ['current', 'past', 'lineup', 'stats', 'cwlactive', 'cwl', 'results', 'signup'];
// Two modes keep the tab row short: War (the regular war pages) and CWL (the league pages).
const CWL_TABS = new Set(['cwlactive', 'cwl', 'results', 'signup']);
const modeOf = (tab) => (CWL_TABS.has(tab) ? 'cwl' : 'war');
const lastTabIn = { war: 'current', cwl: 'cwl' };

function showTab(name) {
  const playerTag = name.startsWith('player/') ? `#${decodeURIComponent(name.slice(7)).toUpperCase()}` : null;
  $('panel-player').hidden = !playerTag;
  if (playerTag) {
    for (const t of TABS) {
      $(`panel-${t}`).hidden = true;
      $(`tab-${t}`).setAttribute('aria-selected', 'false');
      $(`tab-${t}`).classList.remove('active');
    }
    renderPlayer(playerTag);
    scrollTo(0, 0);
    return;
  }
  if (!TABS.includes(name)) name = 'current';
  playerView.lastTab = name;
  const mode = modeOf(name);
  lastTabIn[mode] = name;
  for (const m of ['war', 'cwl']) {
    $(`mode-${m}`).classList.toggle('active', m === mode);
    $(`mode-${m}`).setAttribute('aria-pressed', String(m === mode));
  }
  for (const t of TABS) {
    const on = t === name;
    $(`panel-${t}`).hidden = !on;
    const btn = $(`tab-${t}`);
    btn.hidden = modeOf(t) !== mode;
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
    btn.classList.toggle('active', on);
  }
}

let tabsReady = false;
function setupTabs() {
  if (tabsReady) return showTab(location.hash.slice(1));
  tabsReady = true;
  for (const t of TABS) {
    $(`tab-${t}`).addEventListener('click', () => { location.hash = t; });
  }
  for (const m of ['war', 'cwl']) {
    $(`mode-${m}`).addEventListener('click', () => { location.hash = lastTabIn[m]; });
  }
  addEventListener('hashchange', () => showTab(location.hash.slice(1)));
  showTab(location.hash.slice(1));
}

// ---------- Refresh now (leaders only) ----------
// Asks the Worker to start the fetch workflow, then watches GitHub's public run list and reloads once it is done.
// The Worker allows one refresh per 5 minutes for the whole clan; this device also counts down its own.
const REFRESH_AT = 'wt-refresh-at';
const REFRESH_GAP = 5 * 60000;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForRun(since) {
  const url = `https://api.github.com/repos/${CONFIG.repo}/actions/workflows/fetch.yml/runs?event=workflow_dispatch&per_page=5`;
  for (let i = 0; i < 24; i++) { // up to about 4 minutes
    await sleepMs(10000);
    try {
      const { workflow_runs: runs = [] } = await (await fetch(url, { cache: 'no-store' })).json();
      const run = runs.find((r) => Date.parse(r.created_at) >= since - 30000);
      if (run?.status === 'completed') return run.conclusion;
    } catch {}
  }
  return 'timeout';
}

function setupRefresh(members) {
  const me = members.find((m) => m.tag === localStorage.getItem(STORE_KEY));
  if (!CONFIG.availabilityUrl || !me || !(EDIT_ROLES.has(me.role) || (CONFIG.extraEditors ?? []).includes(me.tag))) return;
  const buttons = [...document.querySelectorAll('.refresh-btn')]; // the header's, and the one in the "War ended" note
  $('refresh-wrap').hidden = false;
  const spin = () => buttons.forEach((b) => { b.setAttribute('aria-label', 'Refreshing'); b.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }, '↻')); });
  const show = (text) => buttons.forEach((b) => { b.removeAttribute('aria-label'); b.textContent = text; });
  const disable = (off) => buttons.forEach((b) => { b.disabled = off; });
  let timer = null;
  const cooldown = () => {
    clearInterval(timer);
    const tick = () => {
      const left = Number(localStorage.getItem(REFRESH_AT) || 0) + REFRESH_GAP - Date.now();
      disable(left > 0);
      show(left > 0 ? `Refresh in ${Math.ceil(left / 60000)}m` : 'Refresh');
      if (left <= 0) clearInterval(timer);
    };
    tick();
    timer = setInterval(tick, 15000);
  };
  cooldown();
  const refresh = async () => {
    clearInterval(timer);
    disable(true);
    spin();
    const since = Date.now();
    try {
      await workerApi('/refresh', { actor: localStorage.getItem(STORE_KEY) }); // asks for the API token when it is needed
      localStorage.setItem(REFRESH_AT, String(since));
      const result = await waitForRun(since);
      if (result !== 'success') throw new Error(result === 'timeout' ? 'Still running' : 'Refresh failed');
      await sleepMs(45000); // the site redeploys after the data commit
      location.reload();
    } catch (e) {
      show(String(e.message ?? e));
      setTimeout(cooldown, 5000);
    }
  };
  buttons.forEach((b) => b.addEventListener('click', refresh));
}

// ---------- Inactive members (leaders only) ----------
function setupCheckIn(wars, members, roster, activity) {
  const isLeader = iAmLeader(members);
  $('checkin').hidden = !isLeader;
  if (!isLeader) return;

  const { list, noData } = checkInList({ members, wars, roster, activity });
  $('checkin-title').textContent = noData && !list.length ? 'Inactive' : `Inactive (${list.length})`; // no count until the season data is in

  $('checkin-wrap').hidden = !list.length;
  $('checkin-table').replaceChildren(
    h('thead', {}, h('tr', {}, h('th', { class: 'sticky-col' }, 'Player'), h('th', {}, 'Why'), h('th', { title: ACTIVE_TIP }, 'Last activity'))),
    h('tbody', {}, list.map((p) => h('tr', {},
      nameCell(p.name, p.townHallLevel, p.tag),
      h('td', { class: 'why' }, p.reasons.join(', ')),
      h('td', { class: 'dim' }, lastActiveText(p.seen))))));
}

// ---------- Town hall upgrades ----------
// Current members' upgrades since tracking started, newest first, from the town hall history the fetch keeps.
function setupUpgrades(members, roster) {
  const list = thUpgrades(roster, members);
  $('upgrades').hidden = !CONFIG.showUpgrades || !list.length;
  $('upgrades-table').replaceChildren(
    h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '#'), h('th', { class: 'sticky-col' }, 'Player'), h('th', {}, 'Town hall'), h('th', { title: 'When a check first saw the new level' }, 'Date'))),
    h('tbody', {}, list.map((u, i) => h('tr', {},
      h('td', { class: 'num dim' }, i + 1),
      nameCell(u.name, null, u.tag),
      h('td', {}, h('span', { class: 'th-step' }, thIcon(u.from), `TH${u.from}`, h('span', { class: 'dim' }, '→'), thIcon(u.to), h('b', {}, `TH${u.to}`))),
      h('td', { class: 'dim' }, fmtDay(u.at))))));
}

// ---------- Loading placeholders ----------
// Gray shimmering shapes where the cards and tables will be, until the data arrives.
// Each render replaces them, so nothing needs removing by hand.
const skelLine = (w) => h('span', { class: 'skel', style: `width:${w}` });
const skelCards = (n) => Array.from({ length: n }, () => h('div', { class: 'stat skel-card', 'aria-hidden': 'true' },
  skelLine('55%'), skelLine('35%'), skelLine('70%')));
function skelTable(cols, rows = 8) {
  const widths = ['70%', '45%', '60%', '35%', '50%'];
  return [
    h('thead', {}, h('tr', {}, Array.from({ length: cols }, (_, c) => h('th', {}, skelLine(c ? '60%' : '80%'))))),
    h('tbody', {}, Array.from({ length: rows }, (_, r) => h('tr', {},
      Array.from({ length: cols }, (_, c) => h('td', {}, c === 0
        ? h('span', { class: 'who' }, h('span', { class: 'skel skel-dot' }), skelLine(widths[r % widths.length]))
        : skelLine(widths[(r + c) % widths.length])))))),
  ];
}
function showSkeletons() {
  $('current-summary').replaceChildren(...skelCards(4));
  for (const [id, cols] of [['current-table', 4], ['results-table', 5], ['lineup-table', 4], ['players-table', 5]]) {
    $(id).replaceChildren(...skelTable(cols));
    $(id).setAttribute('aria-busy', 'true');
  }
}
function clearSkeletons() {
  for (const el of document.querySelectorAll('[aria-busy="true"]')) el.removeAttribute('aria-busy');
}

// ---------- Boot ----------
function setupCurrent(wars, members) {
  // A war is active until its end time. One that ended without a final check is not active either.
  const active = wars.find((w) => !isEnded(w) && (!w.endTime || Date.parse(w.endTime) > Date.now()));
  if (active) {
    $('current-empty').hidden = true;
    $('current-wrap').hidden = false;
    renderWar(active, 'current');
    renderMatchup($('matchup'), active.clan.members.map((p) => p.townhallLevel), active.opponent.members.map((o) => o.townhallLevel));
    return;
  }
  $('current-title').textContent = 'No war running';
  $('current-summary').replaceChildren();
  $('current-wrap').hidden = true;
  $('matchup').hidden = true;
  $('current-empty').hidden = false;
  if (needsFinalCheck(wars) && CONFIG.availabilityUrl && iAmLeader(members)) { // setupRefresh runs this button too
    $('current-empty').replaceChildren(h('span', { class: 'missed' }, 'War ended. ',
      h('button', { type: 'button', class: 'linkbtn refresh-btn' }, 'Refresh'), ' before starting a new war.'));
    return;
  }
  $('current-empty').replaceChildren(
    wars.length ? h('a', { href: '#past' }, 'See the last war') : 'No wars yet');
}

const RESULTS_SHOWN = 3; // rows in the Results table; the record beside the title and the dropdown below cover every war
function renderResults(past, pick) {
  const rec = warRecord(past);
  $('results-title').textContent = past.length > RESULTS_SHOWN ? `Last ${RESULTS_SHOWN} wars` : 'Results';
  $('record').textContent = `${past.length} ${past.length === 1 ? 'war' : 'wars'} · ${rec.win}W · ${rec.loss}L · ${rec.draw}D`;
  const rows = past.slice(0, RESULTS_SHOWN).map((w) => {
    return h('tr', { class: 'pick', 'data-war': w.id, on: { click: () => pick(w.id) } }, // the button is for the keyboard; its click reaches the row
      h('td', { class: 'sticky-col' }, h('button', { type: 'button', class: 'linkbtn', title: 'Show this war below' }, fmtWarDay(w.startTime))),
      h('td', { class: 'opp' }, badgeImg(w.opponentBadge), w.opponentName),
      h('td', {}, resultBadge(summaryResult(w))),
      h('td', { class: 'num' }, `${w.clanStars}–${w.opponentStars} ★`),
      h('td', { class: 'num' },
        h('span', { class: 'bar' }, h('span', { style: `width:${w.attacksAvailable ? roundPct((w.attacksUsed / w.attacksAvailable) * 100) : 0}%` })),
        `${w.attacksUsed}/${w.attacksAvailable}`));
  });
  $('results-table').replaceChildren(
    h('thead', {}, h('tr', {}, h('th', { class: 'sticky-col' }, 'War'), h('th', {}, 'Opponent'), h('th', {}, 'Result'),
      h('th', { class: 'num' }, 'Stars'), h('th', { class: 'num' }, 'Attacks'))),
    h('tbody', {}, rows));
}

// `summaries` is every war (data/index.json); `wars` only the ones already loaded. An older war is fetched when picked.
function setupPast(wars, summaries) {
  const past = summaries.filter(isEnded);
  const select = $('past-select');
  if (!past.length) {
    select.hidden = true;
    $('record').hidden = true;
    $('results-wrap').hidden = true;
    $('results-table').replaceChildren(); // drop the loading placeholders
    $('details-head').hidden = true;
    $('past-wrap').hidden = true;
    $('past-empty').hidden = false;
    $('past-empty').textContent = 'No finished wars yet';
    return;
  }
  const group = h('optgroup', { label: `All wars (${past.length})` }); // a heading in the open list: the table above has only the last few
  select.append(group);
  for (const w of past) {
    group.append(h('option', { value: w.id }, `${fmtWarDay(w.startTime)} · ${RESULT_LABEL[summaryResult(w)]} · ${w.opponentName}`));
  }
  const loaded = new Map(wars.map((w) => [w.id, w]));
  const show = async (id) => {
    select.value = id;
    for (const row of $('results-table').querySelectorAll('tr.pick')) { // an older war has no row here, so none is marked
      row.classList.toggle('shown', row.dataset.war === id);
      row.querySelector('button').setAttribute('aria-pressed', String(row.dataset.war === id));
    }
    if (!loaded.has(id)) {
      const w = past.find((x) => x.id === id);
      warTitle('past', w.opponentName, w.opponentBadge, resultBadge(summaryResult(w))); // not the previous war's title while this one loads
      $('past-summary').replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
      $('past-table').replaceChildren();
      try {
        loaded.set(id, await getJson(`data/wars/${id}.json`));
      } catch (e) {
        if (select.value === id) $('past-summary').replaceChildren(h('p', { class: 'error' }, 'Could not load this war.'));
        return;
      }
    }
    if (select.value === id) renderWar(loaded.get(id), 'past'); // skip if another war was picked meanwhile
  };
  select.addEventListener('change', () => show(select.value));
  renderResults(past, (id) => { show(id); $('details-head').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  show(past[0].id);
}

// Signed out: a "Sign in" link next to the update time at the top. Signed in: a footer line with
// "Signed in as …" and a Sign out button, so a shared phone or a typo'd tag can be cleared.
function setupSession(members) {
  if (CONFIG.gate === 'off') return;
  const saved = localStorage.getItem(STORE_KEY);
  if (!saved) {
    if (CONFIG.gate !== 'tag') return;
    $('signin-wrap').hidden = false;
    $('sign-in').addEventListener('click', signIn);
    return;
  }
  const me = CONFIG.gate === 'tag' ? members.find((m) => m.tag === saved) : null;
  $('session-who').textContent = me ? `Signed in as ${me.name}` : 'Signed in';
  $('session').hidden = false;
  $('signed-in').hidden = false;
  $('sign-out').addEventListener('click', async () => {
    await stopReminders().catch(() => {}); // reminders belong to the signed-in player
    localStorage.removeItem(STORE_KEY);
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(REMIND_KEY);
    location.replace(location.pathname); // back to the open page, without the tab in the address
  });
}

// ---------- War reminders (push notifications) ----------
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function remindersMsg(text, isError = false) {
  $('reminders-msg').textContent = text;
  $('reminders-msg').className = isError ? 'session error' : 'session';
  $('reminders-msg').hidden = !text;
}

async function currentPushSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function stopReminders() {
  const sub = await currentPushSub();
  if (!sub) return;
  await fetch(`${CONFIG.availabilityUrl}/push/unsubscribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }),
  }).catch(() => {});
  await sub.unsubscribe();
}

// Accounts this device gets reminders for: the signed-in one, plus any other accounts of the same player
const REMIND_KEY = 'wt-remind-tags';
const MAX_REMIND_TAGS = 5;
function remindTags() {
  const saved = JSON.parse(localStorage.getItem(REMIND_KEY) || '[]');
  const me = localStorage.getItem(STORE_KEY);
  return [...new Set([me, ...saved].filter(Boolean))];
}

async function sendRemindTags(sub, tags) {
  const res = await fetch(`${CONFIG.availabilityUrl}/push/subscribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tags, subscription: sub.toJSON() }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.message || `The server answered ${res.status}.`);
  }
}

async function startReminders() {
  if (Notification.permission === 'denied') {
    throw new Error('Notifications are blocked for this site. Allow them in your phone or browser settings, then try again.');
  }
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications were not allowed.');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: CONFIG.vapidPublicKey });
  try {
    await sendRemindTags(sub, remindTags());
  } catch (e) {
    await sub.unsubscribe().catch(() => {});
    throw e;
  }
}

function renderRemindAccounts(members, on) {
  const box = $('remind-accounts');
  box.hidden = !on || $('remind-accounts-toggle').getAttribute('aria-expanded') !== 'true';
  $('remind-accounts-wrap').hidden = !on;
  const tags = remindTags();
  $('remind-accounts-toggle').textContent = `Accounts (${tags.length})`;
  const me = localStorage.getItem(STORE_KEY);
  const nameOf = (t) => members.find((m) => m.tag === t)?.name ?? t;
  $('remind-list').replaceChildren(...tags.map((t) => h('span', { class: 'chip' }, nameOf(t),
    t === me ? h('span', { class: 'dim' }, ' (signed in)') : h('button', {
      type: 'button', class: 'chip-x', 'aria-label': `Stop reminders for ${nameOf(t)}`,
      on: { click: () => changeRemindTags(members, tags.filter((x) => x !== t)) },
    }, '×'))));
  $('remind-add').hidden = tags.length >= MAX_REMIND_TAGS;
}

async function changeRemindTags(members, tags) {
  const before = remindTags();
  localStorage.setItem(REMIND_KEY, JSON.stringify(tags.filter((t) => t !== localStorage.getItem(STORE_KEY))));
  try {
    const sub = await currentPushSub();
    if (sub) await sendRemindTags(sub, remindTags());
    remindersMsg('Saved.');
  } catch (e) {
    localStorage.setItem(REMIND_KEY, JSON.stringify(before.filter((t) => t !== localStorage.getItem(STORE_KEY))));
    remindersMsg(String(e.message ?? e), true);
  }
  renderRemindAccounts(members, true);
}

async function setupReminders(members = []) {
  if (!CONFIG.vapidPublicKey || !CONFIG.availabilityUrl || CONFIG.gate !== 'tag' || !localStorage.getItem(STORE_KEY)) return;
  const button = $('reminders');
  const show = (label) => { button.textContent = label; $('reminders-wrap').hidden = false; };

  if (!pushSupported() || (isIOS() && !isStandalone())) {
    // iPhone Safari only allows notifications for the installed app
    if (isIOS() && !isStandalone()) {
      show('War reminders');
      button.addEventListener('click', () => { $('ios-install').hidden = false; $('ios-install-push').hidden = false; });
    }
    return;
  }
  let on = !!(await currentPushSub().catch(() => null));
  show(on ? 'War reminders on ✓ (turn off)' : 'Turn on war reminders');
  renderRemindAccounts(members, on);
  $('remind-accounts-toggle').addEventListener('click', () => {
    const t = $('remind-accounts-toggle');
    t.setAttribute('aria-expanded', String(t.getAttribute('aria-expanded') !== 'true'));
    renderRemindAccounts(members, on);
  });
  $('remind-add').addEventListener('submit', (e) => {
    e.preventDefault();
    const tag = normalizeTag($('remind-tag').value);
    if (!tag) return remindersMsg('That does not look like a player tag.', true);
    if (!members.some((m) => m.tag === tag)) return remindersMsg(`${tag} is not in the clan.`, true);
    $('remind-tag').value = '';
    changeRemindTags(members, [...remindTags(), tag]);
  });
  button.addEventListener('click', async () => {
    button.disabled = true;
    remindersMsg(on ? 'Turning off…' : 'Turning on…');
    try {
      if (on) { await stopReminders(); on = false; remindersMsg('War reminders are off.'); }
      else { await startReminders(); on = true; remindersMsg('War reminders are on. A test notification is on its way.'); }
    } catch (e) {
      remindersMsg(String(e.message ?? e), true);
    }
    button.textContent = on ? 'War reminders on ✓ (turn off)' : 'Turn on war reminders';
    button.disabled = false;
    renderRemindAccounts(members, on);
  });
}

// ---------- App install (PWA) ----------
function setupInstall() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (isStandalone()) return; // already installed
  const show = () => { $('install-wrap').hidden = false; $('session').hidden = false; };
  // Android / desktop Chrome: the browser hands us an install prompt to use from our own button
  let prompt = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e; show(); });
  addEventListener('appinstalled', () => { $('install-wrap').hidden = true; });
  // iPhone / iPad Safari has no prompt: show how to do it by hand
  if (isIOS()) show();
  $('install').addEventListener('click', async () => {
    if (prompt) { prompt.prompt(); await prompt.userChoice; prompt = null; $('install-wrap').hidden = true; }
    else $('ios-install').hidden = false;
  });
  $('ios-install-close').addEventListener('click', () => { $('ios-install').hidden = true; });
}

// ---------- Fresh on return ----------
// An installed app is paused, not closed, when you switch away, and comes back showing the old page.
// Back after 10 minutes or more: reload, so the data and the app are current. Not while something is being typed.
const STALE_AFTER = 10 * 60 * 1000;
const SCROLL_KEY = 'wt-scroll';
function setupFreshOnReturn() {
  let hiddenAt = null;
  const typing = () => document.activeElement?.matches('input, textarea, select, [contenteditable]');
  const check = () => {
    if (hiddenAt === null || Date.now() - hiddenAt < STALE_AFTER || typing()) return; // typing: try again next return
    hiddenAt = null;
    sessionStorage.setItem(SCROLL_KEY, String(scrollY));
    location.reload();
  };
  const leave = () => { hiddenAt ??= Date.now(); };
  addEventListener('visibilitychange', () => (document.hidden ? leave() : check()));
  addEventListener('pagehide', leave);
  addEventListener('pageshow', (e) => { if (e.persisted) check(); }); // iOS can restore the page from its back-forward cache
}

/** After a return reload: scroll back to where they were, once the page has its content again. */
function restoreScroll() {
  const y = Number(sessionStorage.getItem(SCROLL_KEY));
  sessionStorage.removeItem(SCROLL_KEY);
  if (y) scrollTo(0, y);
}

async function main() {
  setupInstall();
  setupFreshOnReturn();
  // Show the page with loading placeholders right away, unless a passphrase has to be entered first
  const early = CONFIG.gate !== 'passphrase' || !!localStorage.getItem(STORE_KEY);
  if (early) { $('app').hidden = false; setupTabs(); showSkeletons(); }
  if (!(await unlocked())) return;
  if (!early || $('app').hidden) { $('app').hidden = false; setupTabs(); showSkeletons(); }
  showUpdated();
  try {
    const { wars, summaries, rollup, members, roster, activity } = await loadAll();
    Object.assign(playerView, { wars, members, roster, activity, rollup, loaded: true });
    if (CONFIG.gate === 'tag' && members.length && !isClanMember(localStorage.getItem(STORE_KEY) ?? '', members)) {
      localStorage.removeItem(STORE_KEY); // left the clan (or a bad tag): signed out until they sign in again
      localStorage.removeItem(REMIND_KEY);
    }
    preloadThIcons(members, wars);
    setupCurrent(wars, members);
    const ours = wars.find((w) => w.clan?.badge)?.clan.badge; // newest saved war that has the badge
    if (ours) $('our-badge').replaceChildren(badgeImg(ours, 'lg'));
    if (wars[0]?.clan?.name) $('clan-name').textContent = wars[0].clan.name; // the in-game name, as it is now
    setupPast(wars, summaries);
    setupLineup(wars, members, roster, activity);
    setupCwl();
    setupCheckIn(wars, members, roster, activity);
    setupUpgrades(members, roster);
    setupRefresh(members);
    setupSession(members);
    setupReminders(members);

    const heroPcts = new Map(members.map((m) => [m.tag, heroRatio(m.heroes)]));
    const withHeroes = (stats) => withNewMembers(stats, members).map((r) => ({ ...r, heroPct: heroPcts.get(r.tag) ?? 0 })); // heroPct breaks town hall ties when sorting
    view.stats = withHeroes(statsFromWars(recentWars(wars, FORM_WARS))); // the Stats table: recent wars only, so old misses drop off
    view.allStats = withHeroes(statsFromWars(wars, rollup)); // every war: player pages and the league plan
    $('players-title').textContent = `Last ${FORM_WARS} wars`;
    // Regular-war performance (0..1) backs the CWL plan until a player has CWL attacks of their own
    cwlView.performance = new Map(view.allStats.filter((r) => r.used).map((r) => [r.tag, 0.5 * (r.avgStars / 3) + 0.5 * (r.avgDestruction / 100)]));
    cwlView.warStats = new Map(view.allStats.map((r) => [r.tag, r])); // shown beside each player on the Sign-up tab
    renderCwl();
    view.formWars = recentWars(wars, FORM_WARS);
    view.currentTags = new Set(members.map((m) => m.tag));
    $('show-former').addEventListener('change', (e) => { view.showFormer = e.target.checked; renderPlayers(); });
    renderPlayers();
    clearSkeletons();
    if (location.hash.startsWith('#player/')) showTab(location.hash.slice(1)); // opened from a link: draw now the data is here
    restoreScroll();
  } catch (e) {
    for (const id of ['current-summary', 'current-table', 'results-table', 'lineup-table', 'players-table']) $(id).replaceChildren();
    clearSkeletons();
    $('current-title').textContent = 'Could not load data';
    $('players-note').textContent = String(e.message);
  }
}
main();
