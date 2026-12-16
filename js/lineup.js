// Lineup suggestions. Pure functions (no DOM), so the rules are easy to read and test.
//
// Rules, in order:
//  1. Players are grouped into tiers by recent attack reliability (last WINDOW finished wars):
//       tier 0  reliable  used >= 80% of attacks (needs 2+ wars of history)
//       tier 1  fine      50%-80%, or too little history to judge (new, or only 1 war)
//       tier 2  shaky     used under 50% of attacks
//       tier 3  absent    was not in any of the recent war rosters (new member, or sat out)
//  2. The roster is filled from tier 0 first, then 1, 2, 3. Inside a tier the stronger player
//     comes first: town hall, then hero levels (as % of max), then war stars.
//  3. The picked players are listed strongest first, which is the suggested map order.
//  4. Everyone else is "next in line", in the same order.
// With no finished wars yet everyone is tier 1, so it is purely a strength ranking.

import { statsFromWars, isEnded } from './stats.js?v=51130862';

export const WINDOW = 8;
export const RELIABLE_AT = 0.8;
export const FINE_AT = 0.5;
const TIER = { reliable: 0, fine: 1, limited: 1, new: 1, shaky: 2, absent: 3 };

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

/** One friendly sentence per player: why they are in, or why they are next in line. */
export function explain(p, windowWars, picked) {
  const strength = strengthText(p);
  switch (p.status) {
    case 'reliable':
      return picked
        ? `Reliable: ${usedText(p)}. ${strength}.`
        : `Reliable, just behind the picks on strength. ${strength}.`;
    case 'fine':
      return picked
        ? `${usedText(p)}. ${strength}.`
        : `${usedText(p)}. Just behind the picks on strength (${strength}).`;
    case 'limited':
      return `Only ${plural(p.stat.wars, 'war')} tracked so far (${p.stat.used}/${p.stat.available} attacks used). ${strength}.`;
    case 'new':
      return `No war history yet, ranked on strength. ${strength}.`;
    case 'shaky':
      return picked
        ? `Fills a spot: ${usedText(p)}. ${strength}.`
        : `${usedText(p)}, so placed after the more active players. ${strength}.`;
    default:
      return picked
        ? `Fills a spot. Not in the last ${plural(windowWars, 'war')}. ${strength}.`
        : `Not in the last ${plural(windowWars, 'war')} (new, or sat them out). ${strength}.`;
  }
}

export function buildLineup({ members, wars, teamSize, window = WINDOW }) {
  const recent = wars.filter(isEnded).sort((a, b) => b.id.localeCompare(a.id)).slice(0, window);
  const stats = new Map(statsFromWars(recent).map((s) => [s.tag, s]));

  const players = members.map((m) => {
    const stat = stats.get(m.tag) ?? null;
    const status = classify(stat, recent.length);
    return {
      tag: m.tag,
      name: m.name,
      role: m.role,
      townHallLevel: m.townHallLevel ?? 0,
      heroPct: heroRatio(m.heroes),
      warStars: m.warStars ?? 0,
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
