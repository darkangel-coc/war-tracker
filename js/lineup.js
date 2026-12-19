// Lineup suggestions. Pure functions (no DOM), so the rules are easy to read and test.
//
// Rules, in order:
//  0. Players marked out on the shared list are left out. The in-game war switch is NOT used to leave anyone
//     out (players often leave it off or forget it); a switched-off player is ranked as usual with "war off".
//  0b. Players marked "In" (`pinned`) are picked first and listed first, whatever their record, and are never
//     rested by rotation. Marks only count if set after the latest war started (see livePins). If more are marked than the war size, the strongest of them fill it. They count as ready.
//  0c. Players a leader added by hand (the tick) are picked right after the set-in ones, count as ready and are never rested,
//     but are listed by strength like everyone else. Same expiry as the In marks.
//  0d. Players a leader unticked (dropped) are never picked and do not count as ready; they wait in Next in line
//     (not on the Out list). A set-in wins over it. Same expiry as the In marks.
//  1. Players with 2+ of the recent wars (last WINDOW finished wars) are grouped by attack reliability:
//       tier 0  reliable  used >= 80% of attacks
//       tier 1  fine      50%-80%
//       tier 2  shaky     used under 50% of attacks
//     One finished war is too little to judge a player, except one who used none of their attacks in it:
//     that counts as shaky.
//  2. Players with little or no history here (new, returning, sat out, or no wars saved yet) are judged on
//     in-game signals instead:
//       tier 1  active this season (multiplayer attacks > 0), or activity unknown
//       tier 3  not active this season
//     Activity is ignored while most of the clan shows 0 (a new season just started).
//     Members on the Inactive list (checkin.js, passed in as `inactive`) count as not active too, so the lineup and
//     that list agree. This only applies to players with little history; a proven war record still wins.
//  3. The roster is filled from tier 0 first, then 1, 2, 3. Inside a tier, better hitters come first (hit score,
//     in half-star steps), then the stronger player: town hall, hero levels (as % of max), war stars.
//     Hit score = average NEW stars (stars an earlier attack had already taken on that base don't count, as in
//     the game), where a hit on a stronger base counts more and a hit on a weaker base less
//     (HIT_WEIGHT). Players with no hits to judge count as an average hitter (NEUTRAL_HIT).
//  3b. Rotation (casual daily wars): a picked player who played the last ROTATE_AFTER+ wars in a row rests,
//     if a reliable/fine/new player is waiting on the bench. Longest streak rests first; ties rest the
//     weaker player first, so the war stays as strong as possible.
//  3c. War size (the size picked by hand caps the lineup; with none picked nobody ready is cut: the lineup is all ready players, 5 to 50, and the page warns if that is not a multiple of 5): the suggested size is the largest standard size (SIZES) that the "ready" players fill.
//     Ready = reliable, fine, or new/returning and active (shaky and inactive players are not counted).
//  4. The picked players are listed strongest first, which is the suggested map order.
//  5. Everyone else is "next in line", in the same order.

import { statsFromWars, isEnded, newStarsByOrder, roundPct } from './stats.js?v=815b23c4';
import { joinInfo, fmtDay } from './players.js?v=815b23c4';

export const WINDOW = 8;
export const RELIABLE_AT = 0.8;
export const FINE_AT = 0.5;
const TIER = { reliable: 0, fine: 1, limited: 1, new: 1, absent: 1, shaky: 2, inactive: 3 };
const LITTLE_HISTORY = new Set(['new', 'absent', 'limited']);
export const ROTATE_AFTER = 3;
export const SIZES = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50];

/** Largest war size the ready players can fill; never below the smallest size. */
export function suggestSize(ready, sizes = SIZES) {
  const sorted = [...sizes].sort((a, b) => a - b);
  return sorted.filter((n) => n <= ready).pop() ?? sorted[0];
}
export const NEUTRAL_HIT = 2;
/** Weight of a hit by target town hall minus own town hall. */
export function hitWeight(diff) {
  if (diff >= 1) return 1.25;
  if (diff === 0) return 1;
  if (diff === -1) return 0.75;
  return 0.5;
}

/**
 * "In" marks belong to one war: they are for the roster you are building before a war starts. Once a new war
 * starts (its preparation begins, the roster is locked in the game) they have done their job, so only marks set
 * after the latest war started still count. `marks` is the Worker's in list ({ tag, at, ... }); returns the ones
 * that still count.
 */
export function livePins(marks, wars) {
  const starts = wars.map((w) => Date.parse(w.preparationStartTime ?? w.startTime)).filter(Number.isFinite);
  const lastStart = starts.length ? Math.max(...starts) : -Infinity;
  return (marks ?? []).filter((m) => !m.at || Date.parse(m.at) > lastStart);
}

export const isOptedOut = (m) => m.warPreference === 'out';

/** Season activity is only meaningful when most of the clan has attacked this season. */
export function activityUsable(members) {
  const known = members.filter((m) => typeof m.attackWins === 'number');
  return known.length > 0 && known.filter((m) => m.attackWins > 0).length >= known.length / 2;
}

export function heroRatio(heroes = []) {
  const max = heroes.reduce((n, h) => n + (h.maxLevel || 0), 0);
  return max ? heroes.reduce((n, h) => n + (h.level || 0), 0) / max : 0;
}

/** Hit quality over the given wars: new stars weighted by how strong the target was. */
export function hitStats(wars, tag) {
  let score = 0, n = 0, up = 0, down = 0;
  for (const w of wars) {
    const me = w.clan.members.find((m) => m.tag === tag);
    if (!me) continue;
    const ths = new Map((w.opponent?.members ?? []).map((o) => [o.tag, o.townhallLevel]));
    const fresh = newStarsByOrder(w);
    for (const a of me.attacks) {
      const th = ths.get(a.defenderTag);
      if (!th || !me.townhallLevel) continue;
      const diff = th - me.townhallLevel;
      score += (fresh.get(a.order) ?? a.stars) * hitWeight(diff);
      n += 1;
      if (diff >= 0) up += 1; else down += 1;
    }
  }
  return { hits: n, score: n ? score / n : null, up, down };
}

/** Wars in a row (newest first, finished wars only) the player was in the war roster. */
export function playStreak(endedNewestFirst, tag) {
  let n = 0;
  for (const w of endedNewestFirst) {
    if (!w.clan.members.some((m) => m.tag === tag)) break;
    n += 1;
  }
  return n;
}

export function classify(stat, windowWars) {
  if (!windowWars) return 'new';
  if (!stat || stat.wars === 0) return 'absent';
  if (stat.wars < 2) return stat.used === 0 ? 'shaky' : 'limited'; // one war is too little to judge, unless they skipped every attack
  if (stat.reliability >= RELIABLE_AT) return 'reliable';
  if (stat.reliability >= FINE_AT) return 'fine';
  return 'shaky';
}

const byStrength = (a, b) =>
  b.townHallLevel - a.townHallLevel || b.heroPct - a.heroPct || b.warStars - a.warStars || a.name.localeCompare(b.name);
const hitBand = (p) => Math.round((p.hit.score ?? NEUTRAL_HIT) * 2) / 2;
const byPick = (a, b) => a.tier - b.tier || hitBand(b) - hitBand(a) || byStrength(a, b);

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The town hall level is not repeated here: the icon beside every name and the TH column already show it
function strengthText(p) {
  return p.heroPct ? `heroes ${roundPct(p.heroPct * 100)}%` : '';
}

// The attacks used and average stars have their own columns on the page, so the reason only adds the hit score
function hitText(p) {
  const h = p.hit;
  if (!h?.hits) return '';
  return `hit ${h.score.toFixed(1)}★` + (h.up === 0 ? ' (weaker bases)' : '');
}

function historyText(p, windowWars) {
  const j = p.join;
  if (j?.kind === 'new') return `New (${fmtDay(j.since)})`;
  if (j?.kind === 'returning') return `Returning (${fmtDay(j.since)})`;
  if (p.stat?.wars === 1) return '1 war';
  if (!windowWars) return ''; // the note above already says no wars have finished
  return `Not in last ${plural(windowWars, 'war')}`;
}

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** Short parts joined by " · ": why they are in, or why they are next in line. Starts with a capital, like the other lines. */
export function explain(p, windowWars, picked) {
  return capitalize(explainParts(p, windowWars, picked));
}

function explainParts(p, windowWars, picked) {
  const strength = strengthText(p);
  const join = (...parts) => [...parts, p.warOff ? 'war off' : ''].filter(Boolean).join(' · ');
  if (p.pinned) return join(picked ? 'Set in' : 'Set in, no room', strength);
  if (p.dropped) return join('Removed', strength);
  if (p.added) return join(picked ? 'Added' : 'Added, no room', strength);
  if (p.rested) return join(`Resting: ${p.streak} wars in a row`, strength);
  if (p.rotatedIn) return join('Rotated in', explainParts({ ...p, rotatedIn: false }, windowWars, true));
  if (LITTLE_HISTORY.has(p.status) || p.status === 'inactive') {
    const head = historyText(p, windowWars);
    if (p.status === 'inactive') return join(head, p.active === false ? 'inactive (0)' : 'inactive', strength);
    return join(head, p.active === true ? `active (${p.attackWins})` : '', strength);
  }
  switch (p.status) {
    case 'reliable': return join('Reliable', hitText(p), strength);
    case 'fine': return join(hitText(p), strength);
    default: return join('Shaky', hitText(p), strength);
  }
}

export function buildLineup({ members, wars, teamSize, window = WINDOW, roster = null, rotateAfter = ROTATE_AFTER, inactive = new Set(), pinned = new Set(), added = new Set(), dropped = new Set(), uncapped = false }) {
  const ended = wars.filter(isEnded).sort((a, b) => b.id.localeCompare(a.id));
  const recent = ended.slice(0, window);
  const stats = new Map(statsFromWars(recent).map((s) => [s.tag, s]));
  const useActivity = activityUsable(members);

  const players = members.map((m) => {
    const stat = stats.get(m.tag) ?? null;
    let status = classify(stat, recent.length);
    const active = useActivity && typeof m.attackWins === 'number' ? m.attackWins > 0 : null;
    if (LITTLE_HISTORY.has(status) && (active === false || inactive.has(m.tag))) status = 'inactive';
    return {
      tag: m.tag,
      name: m.name,
      role: m.role,
      townHallLevel: m.townHallLevel ?? 0,
      heroPct: heroRatio(m.heroes),
      warStars: m.warStars ?? 0,
      attackWins: m.attackWins ?? null,
      active,
      join: joinInfo(roster, m.tag),
      warOff: isOptedOut(m),
      hit: hitStats(recent, m.tag),
      streak: playStreak(ended, m.tag),
      status,
      added: added.has(m.tag) && !pinned.has(m.tag),
      dropped: dropped.has(m.tag) && !pinned.has(m.tag), // unticked by a leader: never picked (a set-in still wins)
      tier: added.has(m.tag) ? Math.min(TIER[status], 1) : TIER[status], // added by hand: counts as ready, whatever the record
      stat,
      pinned: pinned.has(m.tag),
    };
  });

  // Players marked "In" by a leader come first, whatever their tier; the rest follow the usual order
  const ranked = [...players].sort((a, b) => b.pinned - a.pinned || b.added - a.added || byPick(a, b));
  // Uncapped (size not picked by hand): everyone ready is in, even when that is not a multiple of 5; the page warns and the planner adjusts
  const readyCount = players.filter((p) => !p.dropped && (p.tier <= 1 || p.pinned)).length;
  const wanted = uncapped ? Math.min(Math.max(readyCount, SIZES[0]), SIZES[SIZES.length - 1]) : teamSize;
  const size = Math.max(0, Math.min(wanted, players.length));
  const pickable = ranked.filter((p) => !p.dropped);
  let picks = pickable.slice(0, size);
  let rest = [...pickable.slice(size), ...ranked.filter((p) => p.dropped)];

  let rested = [];
  if (rotateAfter > 0) {
    const waiting = rest.filter((p) => p.tier <= 1 && !p.dropped);
    const tired = picks.filter((p) => !p.pinned && !p.added && p.streak >= rotateAfter)
      .sort((a, b) => b.streak - a.streak || byStrength(b, a));
    const swaps = Math.min(waiting.length, tired.length);
    if (swaps) {
      rested = tired.slice(0, swaps).map((p) => ({ ...p, rested: true }));
      const out = new Set(rested.map((p) => p.tag));
      const comingIn = waiting.slice(0, swaps).map((p) => ({ ...p, rotatedIn: true }));
      const inTags = new Set(comingIn.map((p) => p.tag));
      picks = [...picks.filter((p) => !out.has(p.tag)), ...comingIn];
      rest = rest.filter((p) => !inTags.has(p.tag));
    }
  }

  const lineup = picks.sort((a, b) => b.pinned - a.pinned || byStrength(a, b)).map((p, i) => ({ ...p, position: i + 1, reason: explain(p, recent.length, true) }));
  const bench = [...rested, ...rest].map((p) => ({ ...p, reason: explain(p, recent.length, false) }));
  const ready = readyCount;
  return { lineup, bench, windowWars: recent.length, teamSize: size, rotated: rested.length, ready, suggestedSize: suggestSize(ready) };
}

const average = (list) => list.reduce((n, x) => n + x, 0) / list.length;

/**
 * Town hall balance between our lineup and the enemy roster (same number of players: the strongest of each).
 * `diff` is our average minus theirs, so positive means we are higher. `band` is for the wording only.
 */
export function thMatchup(ours, theirs) {
  const n = Math.min(ours.length, theirs.length);
  if (!n) return null;
  const top = (list) => [...list].sort((a, b) => b - a).slice(0, n);
  const us = average(top(ours));
  const them = average(top(theirs));
  const diff = us - them;
  const band = Math.abs(diff) < 0.3 ? 'even' : Math.abs(diff) < 1 ? 'slight' : 'clear';
  return { n, us, them, diff, band };
}
