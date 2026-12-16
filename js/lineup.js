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
//  3. The roster is filled from tier 0 first, then 1, 2, 3. Inside a tier the stronger player comes first:
//     town hall, then hero levels (as % of max), then war stars.
//  4. The picked players are listed strongest first, which is the suggested map order.
//  5. Everyone else is "next in line", in the same order.

import { statsFromWars, isEnded } from './stats.js?v=ed3dfdd8';
import { joinInfo, fmtDay } from './players.js?v=ed3dfdd8';

export const WINDOW = 8;
export const RELIABLE_AT = 0.8;
export const FINE_AT = 0.5;
const TIER = { reliable: 0, fine: 1, limited: 1, new: 1, absent: 1, shaky: 2, inactive: 3 };
const LITTLE_HISTORY = new Set(['new', 'absent', 'limited']);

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

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function strengthText(p) {
  return `TH${p.townHallLevel}` + (p.heroPct ? `, heroes ${Math.round(p.heroPct * 100)}% of max` : '');
}

function usedText(p) {
  return `${p.stat.used}/${p.stat.available} attacks used in ${plural(p.stat.wars, 'war')}`;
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
        : `Reliable, just behind the picks on strength. ${strength}.`;
    case 'fine':
      return picked
        ? `${usedText(p)}. ${strength}.`
        : `${usedText(p)}. Just behind the picks on strength (${strength}).`;
    default: // shaky
      return picked
        ? `Fills a spot: ${usedText(p)}. ${strength}.`
        : `${usedText(p)}, so placed after the more active players. ${strength}.`;
  }
}

export function buildLineup({ members, wars, teamSize, window = WINDOW, roster = null }) {
  const recent = wars.filter(isEnded).sort((a, b) => b.id.localeCompare(a.id)).slice(0, window);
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
      status,
      tier: TIER[status],
      stat,
    };
  });

  const ranked = [...players].sort((a, b) => a.tier - b.tier || byStrength(a, b));
  const size = Math.max(0, Math.min(teamSize, players.length));
  const lineup = ranked.slice(0, size).sort(byStrength).map((p, i) => ({ ...p, position: i + 1, reason: explain(p, recent.length, true) }));
  const bench = ranked.slice(size).map((p) => ({ ...p, reason: explain(p, recent.length, false) }));
  return { lineup, bench, windowWars: recent.length, teamSize: size };
}
