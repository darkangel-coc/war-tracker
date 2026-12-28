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
//  0e. Players who joined (or came back) less than NEW_MEMBER_HOURS ago are held back: they may still be in a war with
//     their last clan, which the API does not show. Not picked, not counted ready, listed in next in line. A leader
//     can still set them in or tick them in.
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
//     (HIT_WEIGHT). Hits on a base an earlier attack had already 3-starred are not judged (nothing left to win).
//     Players with no hits to judge count as an average hitter (NEUTRAL_HIT).
//  3a. Shaky players (tier 2) are only fill-ins: among them, the ones who used attacks in their latest war come
//     first (more attacks first). One who used none in their latest war comes last of them: picked only when
//     nobody else is left to fill the war size.
//  3b. Rotation (casual daily wars): a picked player who played the last ROTATE_AFTER+ wars in a row rests,
//     if a reliable/fine/new player is waiting on the bench. Longest streak rests first; ties rest the
//     weaker player first, so the war stays as strong as possible.
//  3c. War size caps the lineup: the size picked by hand, or with none picked the suggested size, the largest standard
//      size (SIZES) that the "ready" players fill, or nearly fill: up to FILL_IN_MAX short, the rest are fill-ins (3a). Ready players beyond it wait in next in line. A leader's ticks come on
//      top: ticking a player in adds them, unticking one removes them, and nobody else moves to make the size.
//     Ready = reliable, fine, or new/returning and active (shaky and inactive players are not counted).
//  4. The picked players are listed strongest first, which is the suggested map order.
//  5. Everyone else is "next in line", in the same order.

import { statsFromWars, isEnded, newStarsByOrder, roundPct } from './stats.js?v=902f6644';
import { joinInfo, fmtDay } from './players.js?v=902f6644';

export const WINDOW = 6; // the Stats table and its dots use it too, so both pages judge a player on the same wars
export const NEW_MEMBER_HOURS = 48; // a war is about 47 hours with its preparation day
export const RELIABLE_AT = 0.8;
export const FINE_AT = 0.5;
const TIER = { reliable: 0, fine: 1, limited: 1, new: 1, absent: 1, shaky: 2, inactive: 3 };
const LITTLE_HISTORY = new Set(['new', 'absent', 'limited']);
export const ROTATE_AFTER = 3;
export const SIZES = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50];

export const FILL_IN_MAX = 2;

/** Largest war size the ready players can nearly fill (up to FILL_IN_MAX short, the rest are fill-ins); never below the smallest size. */
export function suggestSize(ready, sizes = SIZES) {
  const sorted = [...sizes].sort((a, b) => a - b);
  return sorted.filter((n) => n - FILL_IN_MAX <= ready).pop() ?? sorted[0];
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

/** Orders of our attacks made on a base an earlier attack had already 3-starred (a late attacker cannot add stars there). */
function wipedBeforeOrder(war) {
  const attacks = war.clan.members.flatMap((m) => m.attacks).sort((a, b) => a.order - b.order);
  const best = new Map();
  const wiped = new Set();
  for (const a of attacks) {
    const before = best.get(a.defenderTag) ?? 0;
    if (before >= 3) wiped.add(a.order);
    best.set(a.defenderTag, Math.max(before, a.stars));
  }
  return wiped;
}

/** Hit quality over the given wars: new stars weighted by how strong the target was. */
export function hitStats(wars, tag) {
  let score = 0, n = 0, up = 0, down = 0;
  for (const w of wars) {
    const me = w.clan.members.find((m) => m.tag === tag);
    if (!me) continue;
    const ths = new Map((w.opponent?.members ?? []).map((o) => [o.tag, o.townhallLevel]));
    const fresh = newStarsByOrder(w);
    const wiped = wipedBeforeOrder(w);
    for (const a of me.attacks) {
      const th = ths.get(a.defenderTag);
      if (!th || !me.townhallLevel) continue;
      if (wiped.has(a.order)) continue; // the base was already 3-starred: nothing to win, so it says nothing about the hit
      const diff = th - me.townhallLevel;
      score += (fresh.get(a.order) ?? a.stars) * hitWeight(diff);
      n += 1;
      if (diff >= 0) up += 1; else down += 1;
    }
  }
  return { hits: n, score: n ? score / n : null, up, down };
}

/** Attacks the player used in the latest finished war they were in (null if none of the given wars had them). */
export function lastWarAttacks(endedNewestFirst, tag) {
  for (const w of endedNewestFirst) {
    const me = w.clan.members.find((m) => m.tag === tag);
    if (me) return me.attacks.length;
  }
  return null;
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
const byPick = (a, b) => a.tier - b.tier || (a.tier === 2 ? (b.lastUsed ?? 0) - (a.lastUsed ?? 0) : 0) || hitBand(b) - hitBand(a) || byStrength(a, b);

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

/** Joined or came back less than NEW_MEMBER_HOURS ago. The join time is when a fetch first saw them. */
export const justJoined = (join, now) => (join?.kind === 'new' || join?.kind === 'returning')
  && now - Date.parse(join.since) < NEW_MEMBER_HOURS * 3600000;

/** Short parts joined by " · ": why they are in, or why they are next in line. Starts with a capital, like the other lines. */
export function explain(p, windowWars, picked) {
  const parts = [...new Set(explainParts(p, windowWars, picked).split(' · '))]; // a part twice (rotated in repeats "war off") shows once
  while (parts.length > MAX_REASON_PARTS) { // too many for the narrow Why column: drop the least useful part (the last of the lowest weight)
    const weights = parts.map(partWeight);
    parts.splice(weights.lastIndexOf(Math.min(...weights)), 1);
  }
  return capitalize(parts.join(' · '));
}

export const MAX_REASON_PARTS = 2;
// How much a part of the reason matters: heroes least, then season activity, then the hit score; the rest (the status, set in, skipped, war off) stay, the last of them goes when two are still too many
const partWeight = (t) => (/^heroes /.test(t) ? 1 : /^(active|inactive)/.test(t) ? 2 : /^hit /i.test(t) ? 3 : 5);

function explainParts(p, windowWars, picked) {
  // Heroes only when there is no hit score: then town hall and heroes decide the order; with one, they only break ties
  const strength = p.hit?.hits ? '' : strengthText(p);
  const join = (...parts) => [...parts, p.warOff ? 'war off' : ''].filter(Boolean).join(' · ');
  if (p.out) return join('Set out', strength);
  if (p.pinned) return join(picked ? 'Set in' : 'Set in, no room', strength);
  if (p.dropped) return join('Removed', strength);
  if (p.added) return join(picked ? 'Added' : 'Added, no room', strength);
  if (p.held) return join(historyText(p, windowWars), 'may be in a war');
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
    // In the lineup a shaky player is a fill-in (picked only to reach the war size); on the bench they stay "Shaky"
    default: return join(picked ? 'Fill-in' : 'Shaky', p.lastUsed === 0 ? 'skipped last war' : '', hitText(p), strength);
  }
}

export function buildLineup({ members, wars, teamSize, window = WINDOW, roster = null, rotateAfter = ROTATE_AFTER, inactive = new Set(), pinned = new Set(), added = new Set(), dropped = new Set(), out = new Set(), now = Date.now() }) {
  const ended = wars.filter(isEnded).sort((a, b) => b.id.localeCompare(a.id));
  const recent = ended.slice(0, window);
  const stats = new Map(statsFromWars(recent).map((s) => [s.tag, s]));
  const useActivity = activityUsable(members);

  const players = members.map((m) => {
    const stat = stats.get(m.tag) ?? null;
    const joined = joinInfo(roster, m.tag);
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
      join: joined,
      held: justJoined(joined, now) && !pinned.has(m.tag), // too new to pick, unless a leader sets them in or ticks them
      warOff: isOptedOut(m),
      hit: hitStats(recent, m.tag),
      streak: playStreak(ended, m.tag),
      lastUsed: lastWarAttacks(recent, m.tag),
      status,
      added: added.has(m.tag) && !pinned.has(m.tag),
      dropped: dropped.has(m.tag) && !pinned.has(m.tag), // unticked by a leader: never picked (a set-in still wins)
      tier: TIER[status],
      stat,
      pinned: pinned.has(m.tag),
    };
  });

  // The rules' pick, as if no leader had ticked or unticked anyone: players set in first, whatever their tier, then the
  // usual order, up to the war size (picked by hand, or the suggested size). Ready players beyond it wait in next in line.
  // Marked out by a leader: never picked and not counted ready; listed last in next in line (a tick in clears the mark)
  const outPlayers = players.filter((p) => out.has(p.tag)).map((p) => ({ ...p, out: true }))
    .sort((a, b) => b.townHallLevel - a.townHallLevel || a.name.localeCompare(b.name));
  const held = players.filter((p) => p.held && !out.has(p.tag)).sort(byPick);
  const natural = players.filter((p) => !p.held && !out.has(p.tag)).sort((a, b) => b.pinned - a.pinned || byPick(a, b));
  const readyCount = natural.filter((p) => p.tier <= 1 || p.pinned).length; // the rules' count: ticks never move the suggested size
  const size = Math.max(0, Math.min(teamSize, natural.length));
  // A leader's ticks then change the count: a player ticked in joins on top, one unticked leaves and nobody fills the spot
  let picks = [...natural.slice(0, size).filter((p) => !p.dropped), ...[...natural.slice(size), ...held].filter((p) => p.added)];
  const pickedTags = new Set(picks.map((p) => p.tag));
  let rest = [...[...natural, ...held].filter((p) => !pickedTags.has(p.tag) && !p.dropped), ...[...natural, ...held].filter((p) => p.dropped)];
  let rested = [];
  if (rotateAfter > 0) {
    const waiting = rest.filter((p) => p.tier <= 1 && !p.dropped && !p.held);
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
  const bench = [...rested, ...rest, ...outPlayers].map((p) => ({ ...p, reason: explain(p, recent.length, false) }));
  const ready = readyCount;
  const waiting = bench.filter((p) => p.tier <= 1 && !p.dropped && !p.out && !p.held).length; // ready, left out only by the size
  return { lineup, bench, windowWars: recent.length, teamSize: size, rotated: rested.length, ready, waiting, suggestedSize: suggestSize(ready) };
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
