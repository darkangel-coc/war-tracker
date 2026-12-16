import { CONFIG } from './config.js?v=d4f20b5c';
import { hashPassphrase } from './hash.js?v=d4f20b5c';
import { isClanMember, normalizeTag } from './gate.js?v=d4f20b5c';
import { statsFromWars, sortStats, starsText, isEnded } from './stats.js?v=d4f20b5c';
import { buildLineup, WINDOW } from './lineup.js?v=d4f20b5c';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'wt-unlocked';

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

const pct = (n) => `${Math.round(n)}%`;
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const fmtShort = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
const STATE_LABEL = { preparation: 'Preparation', inWar: 'Battle day', warEnded: 'Ended' };

// ---------- Soft gate (player tag or shared passphrase) ----------
async function currentMembers() {
  return (await getJson('data/members.json')).members;
}

async function unlocked() {
  const mode = CONFIG.gate;
  if (mode === 'off' || (mode === 'passphrase' && !CONFIG.passphraseHash)) return true;

  // Remembered visitor: re-check, so someone who left the clan is locked out once members.json updates.
  const saved = localStorage.getItem(STORE_KEY);
  if (saved) {
    try {
      if (mode === 'passphrase' ? saved === CONFIG.passphraseHash : isClanMember(saved, await currentMembers())) return true;
    } catch {}
    localStorage.removeItem(STORE_KEY);
  }

  $('gate-hint').textContent = mode === 'tag'
    ? 'Enter your Clash of Clans player tag (like #ABC123) to continue. Clan members only.'
    : 'Enter the clan passphrase to continue.';
  $('gate-input').type = mode === 'tag' ? 'text' : 'password';
  $('gate-input').placeholder = mode === 'tag' ? '#PLAYERTAG' : '';
  $('gate').hidden = false;
  // Focus the box on desktop only: on a phone it would open the keyboard and push the card around
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) $('gate-input').focus();

  return new Promise((resolve) => {
    $('gate-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const value = $('gate-input').value;
      let ok = false, stored = '';
      try {
        if (mode === 'tag') {
          ok = isClanMember(value, await currentMembers());
          stored = normalizeTag(value);
        } else {
          stored = await hashPassphrase(value, CONFIG.passphraseSalt);
          ok = stored === CONFIG.passphraseHash;
        }
      } catch {
        $('gate-error').textContent = 'Could not check right now. Try again.';
        $('gate-error').hidden = false;
        return;
      }
      if (ok) {
        localStorage.setItem(STORE_KEY, stored);
        $('gate').hidden = true;
        resolve(true);
      } else {
        $('gate-error').textContent = mode === 'tag'
          ? 'That tag is not in the clan. Check it and try again.'
          : 'That is not the passphrase.';
        $('gate-error').hidden = false;
        $('gate-input').select();
      }
    });
  });
}

// ---------- Data ----------
async function getJson(path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

async function loadAll() {
  const [index, membersFile] = await Promise.all([
    getJson('data/index.json'),
    getJson('data/members.json').catch(() => ({ members: [] })),
  ]);
  const wars = await Promise.all(index.wars.map((w) => getJson(`data/wars/${w.id}.json`)));
  return { wars: wars.sort((a, b) => b.id.localeCompare(a.id)), members: membersFile.members };
}

/** When the data last changed, from the repo's latest commit touching data/. Best effort. */
async function showUpdated() {
  try {
    const res = await fetch(`https://api.github.com/repos/${CONFIG.repo}/commits?path=data&per_page=1`);
    const [commit] = await res.json();
    $('updated').textContent = `Data last changed ${fmtDate(commit.commit.committer.date)}`;
  } catch {
    $('updated').textContent = '';
  }
}

// ---------- War view ----------
function stat(label, value, sub) {
  return h('div', { class: 'stat' },
    h('div', { class: 'label' }, label),
    h('div', { class: 'value' }, value),
    sub ? h('div', { class: 'sub' }, sub) : null);
}

function renderWar(war, p) {
  const ended = isEnded(war);
  const used = war.clan.members.reduce((n, m) => n + m.attacks.length, 0);
  const avail = war.clan.members.length * war.attacksPerMember;
  const live = war.state === 'inWar';

  $(`${p}-title`).replaceChildren(`vs ${war.opponent.name} `, h('span', { class: `badge ${live ? 'live' : ''}` }, STATE_LABEL[war.state] ?? war.state));

  $(`${p}-summary`).replaceChildren(
    stat('Us', `${war.clan.stars} ★`, `${pct(war.clan.destructionPercentage)} destruction`),
    stat('Them', `${war.opponent.stars} ★`, `${pct(war.opponent.destructionPercentage)} destruction`),
    stat('Attacks used', `${used} / ${avail}`, ended ? (avail - used ? `${avail - used} unused` : 'everyone used all attacks') : 'war not finished'),
    stat(ended ? 'Ended' : 'Ends', fmtShort(war.endTime), `${war.teamSize} vs ${war.teamSize}`),
  );

  const oppPos = new Map(war.opponent.members.map((m) => [m.tag, m.mapPosition]));
  const cols = Array.from({ length: war.attacksPerMember }, (_, i) => `Attack ${i + 1}`);
  const rows = [...war.clan.members].sort((a, b) => a.mapPosition - b.mapPosition).map((m) => {
    const attacks = [...m.attacks].sort((a, b) => a.order - b.order);
    const cells = cols.map((_, i) => {
      const a = attacks[i];
      if (!a) return h('td', { class: ended ? 'missed' : 'dim' }, ended ? 'not used' : 'waiting');
      return h('td', {},
        h('span', { class: 'stars' }, starsText(a.stars)), ' ', h('span', { class: 'atk-pct' }, pct(a.destructionPercentage)), ' ',
        h('span', { class: 'dim hide-sm' }, `on #${oppPos.get(a.defenderTag) ?? '?'}`));
    });
    return h('tr', {},
      h('td', { class: 'num dim hide-sm' }, m.mapPosition),
      h('td', { class: 'sticky-col' }, m.name),
      h('td', { class: 'num hide-sm' }, `TH${m.townhallLevel}`),
      ...cells,
      h('td', { class: 'num' }, `${attacks.length}/${war.attacksPerMember}`));
  });

  $(`${p}-table`).replaceChildren(
    h('thead', {}, h('tr', {},
      h('th', { class: 'num hide-sm' }, '#'), h('th', { class: 'sticky-col' }, 'Player'), h('th', { class: 'num hide-sm' }, 'TH'),
      ...cols.map((c) => h('th', {}, c)), h('th', { class: 'num' }, 'Used'))),
    h('tbody', {}, rows));
}

// ---------- Players view ----------
const PLAYER_COLS = [
  { key: 'name', label: 'Player', sortDir: 'asc', cls: 'sticky-col' },
  { key: 'townhallLevel', label: 'TH', num: true, cls: 'hide-sm' },
  { key: 'wars', label: 'Wars', num: true },
  { key: 'reliability', label: 'Attacks used', num: true },
  { key: 'missed', label: 'Missed', num: true },
  { key: 'avgStars', label: 'Avg ★', num: true },
  { key: 'avgDestruction', label: 'Avg %', num: true, cls: 'hide-sm' },
  { key: 'threeStarRate', label: '3★ rate', num: true, cls: 'hide-sm' },
];

const view = { sortKey: 'reliability', sortDir: 'desc', showFormer: false, stats: [], currentTags: new Set(), endedCount: 0 };

function renderPlayers() {
  let rows = view.stats;
  if (!view.showFormer && view.currentTags.size) rows = rows.filter((r) => view.currentTags.has(r.tag));
  rows = sortStats(rows, view.sortKey, view.sortDir);

  $('players-note').textContent = view.endedCount
    ? `Based on ${view.endedCount} finished war${view.endedCount === 1 ? '' : 's'}. History starts from the first saved war.`
    : 'No finished wars saved yet. Stats appear once a war has ended.';

  const head = h('tr', {}, PLAYER_COLS.map((c) => h('th', {
    class: `sortable ${c.num ? 'num' : ''} ${c.cls ?? ''}`,
    title: 'Click to sort',
    on: { click: () => {
      view.sortDir = view.sortKey === c.key ? (view.sortDir === 'desc' ? 'asc' : 'desc') : (c.sortDir ?? 'desc');
      view.sortKey = c.key;
      renderPlayers();
    } },
  }, c.label + (view.sortKey === c.key ? (view.sortDir === 'desc' ? ' ▾' : ' ▴') : ''))));

  const body = rows.map((r) => h('tr', {},
    h('td', { class: 'sticky-col' }, r.name),
    h('td', { class: 'num hide-sm' }, `TH${r.townhallLevel}`),
    h('td', { class: 'num' }, `${r.wars}/${r.totalWars}`),
    h('td', { class: 'num' },
      h('span', { class: 'bar' }, h('span', { style: `width:${Math.round(r.reliability * 100)}%` })),
      `${r.used}/${r.available}`),
    h('td', { class: `num ${r.missed ? 'missed' : 'dim'}` }, r.missed),
    h('td', { class: 'num' }, r.avgStars.toFixed(2)),
    h('td', { class: 'num hide-sm' }, pct(r.avgDestruction)),
    h('td', { class: 'num hide-sm' }, pct(r.threeStarRate * 100))));

  $('players-table').replaceChildren(h('thead', {}, head), h('tbody', {}, body));
  if (!rows.length) $('players-table').append(h('caption', { class: 'empty' }, 'Nothing to show yet.'));
}

// ---------- Lineup view ----------
const lineupView = { wars: [], members: [], teamSize: 25 };

function lineupTable(rows, withPosition) {
  const head = h('tr', {},
    withPosition ? h('th', { class: 'num' }, '#') : null,
    h('th', { class: 'sticky-col' }, 'Player'),
    h('th', { class: 'num hide-sm' }, 'TH'),
    h('th', { class: 'why-col' }, 'Why'));
  const body = rows.map((p) => h('tr', {},
    withPosition ? h('td', { class: 'num dim' }, p.position) : null,
    h('td', { class: 'sticky-col' }, p.name),
    h('td', { class: 'num hide-sm' }, `TH${p.townHallLevel}`),
    h('td', { class: 'why' }, p.reason)));
  return [h('thead', {}, head), h('tbody', {}, body)];
}

function renderLineup() {
  const { lineup, bench, windowWars, teamSize } = buildLineup({
    members: lineupView.members, wars: lineupView.wars, teamSize: lineupView.teamSize,
  });
  $('lineup-note').textContent = !lineupView.members.length
    ? 'No member list saved yet.'
    : windowWars
      ? `Suggested ${lineup.length} of ${lineupView.members.length} members, based on the last ${windowWars} finished war${windowWars === 1 ? '' : 's'} (up to ${WINDOW}).`
      : `No finished wars saved yet, so this ranks by town hall and hero levels only. Suggested ${lineup.length} of ${lineupView.members.length} members.`;
  $('lineup-table').replaceChildren(...lineupTable(lineup, true));
  $('bench-title').hidden = !bench.length;
  $('bench-table').parentElement.hidden = !bench.length;
  $('bench-table').replaceChildren(...lineupTable(bench, false));
}

function setupLineup(wars, members) {
  lineupView.wars = wars;
  lineupView.members = members;
  const sizes = Array.from({ length: 10 }, (_, i) => (i + 1) * 5);
  const latest = wars[0]?.teamSize;
  if (latest && !sizes.includes(latest)) sizes.push(latest);
  lineupView.teamSize = latest ?? 25;
  const select = $('lineup-size');
  for (const n of sizes.sort((a, b) => a - b)) {
    select.append(h('option', { value: n, selected: n === lineupView.teamSize }, `${n} vs ${n}`));
  }
  select.addEventListener('change', () => { lineupView.teamSize = Number(select.value); renderLineup(); });
  renderLineup();
}

// ---------- Tabs ----------
const TABS = ['current', 'past', 'lineup', 'stats'];

function showTab(name) {
  if (!TABS.includes(name)) name = 'current';
  for (const t of TABS) {
    const on = t === name;
    $(`panel-${t}`).hidden = !on;
    const btn = $(`tab-${t}`);
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
    btn.classList.toggle('active', on);
  }
}

function setupTabs() {
  for (const t of TABS) {
    $(`tab-${t}`).addEventListener('click', () => { location.hash = t; });
  }
  addEventListener('hashchange', () => showTab(location.hash.slice(1)));
  showTab(location.hash.slice(1));
}

// ---------- Boot ----------
function setupCurrent(wars) {
  const active = wars.find((w) => !isEnded(w));
  if (active) {
    $('current-empty').hidden = true;
    $('current-wrap').hidden = false;
    renderWar(active, 'current');
    return;
  }
  $('current-title').textContent = 'No war running';
  $('current-summary').replaceChildren();
  $('current-wrap').hidden = true;
  $('current-empty').hidden = false;
  $('current-empty').replaceChildren(
    wars.length ? 'The last war has ended. ' : 'No wars saved yet. ',
    wars.length ? h('a', { href: '#past' }, 'See it under Past wars') : null);
}

function setupPast(wars) {
  const past = wars.filter(isEnded);
  const select = $('past-select');
  if (!past.length) {
    select.hidden = true;
    $('past-wrap').hidden = true;
    $('past-empty').hidden = false;
    $('past-empty').textContent = 'No finished wars saved yet. They appear here once a war ends.';
    return;
  }
  for (const w of past) {
    select.append(h('option', { value: w.id }, `${fmtDate(w.startTime)} vs ${w.opponent.name}`));
  }
  select.addEventListener('change', () => renderWar(past.find((w) => w.id === select.value), 'past'));
  renderWar(past[0], 'past');
}

async function main() {
  if (!(await unlocked())) return;
  $('app').hidden = false;
  setupTabs();
  showUpdated();
  try {
    const { wars, members } = await loadAll();
    setupCurrent(wars);
    setupPast(wars);
    setupLineup(wars, members);

    view.stats = statsFromWars(wars);
    view.endedCount = wars.filter(isEnded).length;
    view.currentTags = new Set(members.map((m) => m.tag));
    $('show-former').addEventListener('change', (e) => { view.showFormer = e.target.checked; renderPlayers(); });
    renderPlayers();
  } catch (e) {
    $('current-title').textContent = 'Could not load data';
    $('players-note').textContent = String(e.message);
  }
}
main();
