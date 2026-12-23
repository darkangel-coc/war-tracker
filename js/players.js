// Pure helpers for one player's history (no DOM), shared by the player page, the lineup and the tests.
import { newStarsByOrder } from './stats.js?v=502afdef';

const DAY = { month: 'short', day: 'numeric' };
export const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-US', DAY);

/**
 * Join / leave info from data/roster.json (recorded by the hourly fetch; the API has no join date).
 *   kind 'new'        joined once, after tracking started
 *   kind 'returning'  left and came back (since = the latest return)
 *   kind 'original'   already a member when tracking started, never left
 *   kind 'former'     not in the clan now
 *   null              no record (roster not saved yet)
 */
export function joinInfo(roster, tag) {
  const p = roster?.players?.[tag];
  if (!p?.stints?.length) return null;
  const last = p.stints.at(-1);
  const leftBefore = p.stints.slice(0, -1).map((s) => s.left).filter(Boolean).at(-1) ?? null;
  if (last.left) return { kind: 'former', left: last.left, stints: p.stints.length };
  if (p.stints.length > 1) return { kind: 'returning', since: last.joined, leftBefore, stints: p.stints.length };
  if (last.joined) return { kind: 'new', since: last.joined, stints: 1 };
  return { kind: 'original', trackingSince: roster.trackingSince, stints: 1 };
}

/** One line for the player page, e.g. "Back since Dec 19 (left Dec 18)". */
export function membershipText(info) {
  if (!info) return '';
  switch (info.kind) {
    case 'new': return `Joined ${fmtDay(info.since)}`;
    case 'returning': return `Back since ${fmtDay(info.since)}` + (info.leftBefore ? ` (left ${fmtDay(info.leftBefore)})` : '');
    case 'former': return `Left the clan ${fmtDay(info.left)}`;
    default: return info.trackingSince ? `Member since before ${fmtDay(info.trackingSince)}` : '';
  }
}

/**
 * Town hall upgrades of current members from data/roster.json, newest first: [{ tag, name, from, to, at }], one per
 * step. `at` is when the hourly check first saw the new level. A level a player already had when tracking started (or
 * when they joined) is their baseline, not an upgrade.
 */
export function thUpgrades(roster, members) {
  const list = [];
  for (const m of members ?? []) {
    const th = roster?.players?.[m.tag]?.th ?? [];
    for (let i = 1; i < th.length; i++) list.push({ tag: m.tag, name: m.name, from: th[i - 1].level, to: th[i].level, at: th[i].at });
  }
  return list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/** Every saved war this player was in, newest first, with their attacks in order and the result. */
export function playerWars(wars, tag) {
  return wars
    .map((w) => {
      const m = w.clan.members.find((x) => x.tag === tag);
      if (!m) return null;
      const pos = new Map(w.opponent.members.map((o) => [o.tag, o.mapPosition]));
      const fresh = newStarsByOrder(w);
      const attacks = [...m.attacks].sort((a, b) => a.order - b.order)
        .map((a) => ({ stars: a.stars, newStars: fresh.get(a.order) ?? a.stars, destruction: a.destructionPercentage, target: pos.get(a.defenderTag) ?? null }));
      return { war: w, mapPosition: m.mapPosition, townhallLevel: m.townhallLevel, attacks };
    })
    .filter(Boolean)
    .sort((a, b) => b.war.id.localeCompare(a.war.id));
}
