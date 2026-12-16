// Lineup suggestions. Pure functions (no DOM), so the rules are easy to read and test.
//
// Rules, in order:
//  0. Players who switched war off in game (warPreference "out") are left out (the page lists them separately),
//     like players marked out on the shared list.
//  1. Players with 2+ of the recent wars (last WINDOW finished wars) are grouped by attack reliability:
//       tier 0  reliable  used >= 80% of attacks
//       tier 1  fine      50%-80%
//       tier 2  shaky     used under 50% of attacks
//  2. Players with little or no history here (new, returning, sat out, or no wars saved yet) are judged on
//     in-game signals instead:
//       tier 1  active this season (multiplayer attacks > 0), or activity unknown
//       tier 3  not active this season
//     Activity is ignored while most of the clan shows 0 (a new season just started).
//  3. The roster is filled from tier 0 first, then 1, 2, 3. Inside a tier, better hitters come first (hit score,
//     in half-star steps), then the stronger player: town hall, hero levels (as % of max), war stars.
//     Hit score = average NEW stars (stars an earlier attack had already taken on that base don't count, as in
//     the game), where a hit on a stronger base counts more and a hit on a weaker base less
//     (HIT_WEIGHT). Players with no hits to judge count as an average hitter (NEUTRAL_HIT).
//  3b. Rotation (casual daily wars): a picked player who played the last ROTATE_AFTER+ wars in a row rests,
//     if a reliable/fine/new player is waiting on the bench. Longest streak rests first; ties rest the
//     weaker player first, so the war stays as strong as possible.
//  3c. War size: the suggested size is the largest standard size (SIZES) that the "ready" players fill.
//     Ready = reliable, fine, or new/returning and active (shaky and inactive players are not counted).
//  4. The picked players are listed strongest first, which is the suggested map order.
//  5. Everyone else is "next in line", in the same order.

import { statsFromWars, isEnded, newStarsByOrder } from './stats.js?v=73b3a2ff';
import { joinInfo, fmtDay } from './players.js?v=73b3a2ff';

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
  if (stat.wars < 2) return 'limited';
  if (stat.reliability >= RELIABLE_AT) return 'reliable';
  if (stat.reliability >= FINE_AT) return 'fine';
  return 'shaky';
}

const byStrength = (a, b) =>
  b.townHallLevel - a.townHallLevel || b.heroPct - a.heroPct || b.warStars - a.warStars || a.name.localeCompare(b.name);
const hitBand = (p) => Math.round((p.hit.score ?? NEUTRAL_HIT) * 2) / 2;
const byPick = (a, b) => a.tier - b.tier || hitBand(b) - hitBand(a) || byStrength(a, b);

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function strengthText(p) {
  return `TH${p.townHallLevel}` + (p.heroPct ? `, heroes ${Math.round(p.heroPct * 100)}% of max` : '');
}

function usedText(p) {
  return `${p.stat.used}/${p.stat.available} attacks used in ${plural(p.stat.wars, 'war')}` + hitText(p);
}

function hitText(p) {
  const h = p.hit;
  if (!h?.hits) return '';
  const where = h.down === 0 ? 'all on equal or stronger bases'
    : h.up === 0 ? 'all on weaker bases'
    : `${h.up} of ${h.hits} on equal or stronger bases`;
  return `, hit score ${h.score.toFixed(1)}★ (${where})`;
}

function historyText(p, windowWars) {
  const j = p.join;
  if (j?.kind === 'new') return `New member (joined ${fmtDay(j.since)})`;
  if (j?.kind === 'returning') return `Returning member (back since ${fmtDay(j.since)})`;
  if (p.stat?.wars === 1) return `Only 1 war tracked so far (${p.stat.used}/${p.stat.available} attacks used)`;
  if (!windowWars) return 'No war history yet';
  return `Not in the last ${plural(windowWars, 'war')}`;
}

function signalsText(p) {
  const parts = [];
  if (p.active === true) parts.push(`active this season (${plural(p.attackWins, 'attack')})`);
  if (p.warStars) parts.push(`${p.warStars.toLocaleString('en-US')} war stars`);
  return parts.join(', ');
}

/** One friendly sentence per player: why they are in, or why they are next in line. */
export function explain(p, windowWars, picked) {
  const strength = strengthText(p);
  if (p.rested) return `Resting: played the last ${plural(p.streak, 'war')} in a row, so someone waiting gets a turn. ${strength}.`;
  if (p.rotatedIn) return `Rotated in for a rested player. ${explain({ ...p, rotatedIn: false }, windowWars, true)}`;
  if (LITTLE_HISTORY.has(p.status) || p.status === 'inactive') {
    const head = historyText(p, windowWars);
    if (p.status === 'inactive') {
      return `${head}, and not active this season (0 attacks), so placed last. ${strength}.`;
    }
    const signals = signalsText(p);
    return `${head}${signals ? `: ${signals}` : ''}. ${picked ? '' : 'Just behind the picks. '}${strength}.`;
  }
  switch (p.status) {
    case 'reliable':
      return picked
        ? `Reliable: ${usedText(p)}. ${strength}.`
        : `Reliable: ${usedText(p)}. Just behind the picks. ${strength}.`;
    case 'fine':
      return picked
        ? `${usedText(p)}. ${strength}.`
        : `${usedText(p)}. Just behind the picks. ${strength}.`;
    default: // shaky
      return picked
        ? `Fills a spot: ${usedText(p)}. ${strength}.`
        : `${usedText(p)}, so placed after the more active players. ${strength}.`;
  }
}

export function buildLineup({ members, wars, teamSize, window = WINDOW, roster = null, rotateAfter = ROTATE_AFTER }) {
  const ended = wars.filter(isEnded).sort((a, b) => b.id.localeCompare(a.id));
  const recent = ended.slice(0, window);
  const stats = new Map(statsFromWars(recent).map((s) => [s.tag, s]));
  const useActivity = activityUsable(members);

  const players = members.map((m) => {
    const stat = stats.get(m.tag) ?? null;
    let status = classify(stat, recent.length);
    const active = useActivity && typeof m.attackWins === 'number' ? m.attackWins > 0 : null;
    if (LITTLE_HISTORY.has(status) && active === false) status = 'inactive';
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
      hit: hitStats(recent, m.tag),
      streak: playStreak(ended, m.tag),
      status,
      tier: TIER[status],
      stat,
    };
  });

  const ranked = [...players].sort(byPick);
  const size = Math.max(0, Math.min(teamSize, players.length));
  let picks = ranked.slice(0, size);
  let rest = ranked.slice(size);

  let rested = [];
  if (rotateAfter > 0) {
    const waiting = rest.filter((p) => p.tier <= 1);
    const tired = picks.filter((p) => p.streak >= rotateAfter)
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

  const lineup = picks.sort(byStrength).map((p, i) => ({ ...p, position: i + 1, reason: explain(p, recent.length, true) }));
  const bench = [...rested, ...rest].map((p) => ({ ...p, reason: explain(p, recent.length, false) }));
  const ready = players.filter((p) => p.tier <= 1).length;
  return { lineup, bench, windowWars: recent.length, teamSize: size, rotated: rested.length, ready, suggestedSize: suggestSize(ready) };
}
