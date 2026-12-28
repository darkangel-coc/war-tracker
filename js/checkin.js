// "Check in with": members who look inactive, for leaders and co-leaders to talk to (or decide about).
// Pure functions (no DOM), so the rules are easy to read and test.
//
// A member is listed when ALL of these hold:
//  - they have been in the clan at least MIN_DAYS_IN_CLAN days (members from before tracking started count),
//  - the season is at least MIN_SEASON_DAYS old (attacks and donations reset each season, so early on
//    everyone looks inactive). Before that, not-seen is enough on its own: it does not reset with the season,
//  - they have not used a war attack in a war that started in the last INACTIVE_DAYS days (that is clearly
//    playing, whatever the season numbers say),
//  - and they show at least MIN_SIGNS of these signs:
//      no-attacks   0 multiplayer attacks this season (ignored while most of the clan shows 0: the numbers
//                   can't be trusted then, same rule as the lineup's activityUsable)
//      no-donations 0 troops donated this season
//      missed-wars  used none of their attacks in their last MISSED_WARS+ finished wars in a row
//      not-seen     no activity seen for INACTIVE_DAYS+ days (see "last active" in scripts/fetch.mjs: donations,
//                   builder battles, XP and attacks; the game's own "last online" is not in the API)
// Unknown values (not fetched yet) never count against anyone.
// There is no "last online" in the API, so attacks and donations stand in for it.

import { isEnded } from './stats.js?v=09c40c3b';
import { activityUsable } from './lineup.js?v=09c40c3b';
import { joinInfo } from './players.js?v=09c40c3b';

export const MIN_DAYS_IN_CLAN = 14;
export const MIN_SEASON_DAYS = 7;
export const MIN_SIGNS = 2;
export const MISSED_WARS = 2;
export const INACTIVE_DAYS = 7;
const DAY = 24 * 3600 * 1000;

/** Last Monday of a month at 05:00 UTC: when a Clash of Clans season ends and the next one starts. */
export function seasonEnd(year, month) {
  const last = new Date(Date.UTC(year, month + 1, 0, 5));
  last.setUTCDate(last.getUTCDate() - ((last.getUTCDay() + 6) % 7));
  return last;
}

/** Start of the season `now` falls in. */
export function seasonStart(now = new Date()) {
  const d = new Date(now);
  let y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (d < seasonEnd(y, m)) { m -= 1; if (m < 0) { m = 11; y -= 1; } }
  return seasonEnd(y, m);
}

/**
 * Last activity we saw: { at, watchingSince } or null when there is no data. `at` is null when nothing changed
 * since we started watching.
 */
export function lastActive(activity, tag) {
  const p = activity?.players?.[tag];
  return p ? { at: p.lastActive ?? null, watchingSince: p.watchingSince } : null;
}

/** Days since the player was last seen active (or since watching began, if never seen). */
export function idleDays(info, now = new Date()) {
  if (!info) return null;
  return Math.floor((now - Date.parse(info.at ?? info.watchingSince)) / DAY);
}

/** True when lastActiveText shows "Nd+ ago": no change seen since we started watching, for a day or more. */
export function activityIsMinimum(info, now = new Date()) {
  return !!info && !info.at && now - Date.parse(info.watchingSince) >= DAY;
}

/** "2h ago", "5d ago"; or "Nd+ ago" when nothing changed since we started watching N days ago (at least that long: we can't see further back). */
export function lastActiveText(info, now = new Date()) {
  if (!info) return '—';
  if (!info.at) { const days = Math.floor((now - Date.parse(info.watchingSince)) / DAY); return days >= 1 ? `${days}d+ ago` : '—'; } // under a day of watching: nothing to say yet
  const ms = now - Date.parse(info.at);
  const hours = Math.floor(ms / 3600000);
  if (hours < 1) return 'just now';
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(ms / DAY)}d ago`;
}

/** Finished wars in a row (newest first) the player was in and used none of their attacks. */
export function missedWarStreak(endedNewestFirst, tag) {
  let n = 0;
  for (const w of endedNewestFirst) {
    const m = w.clan.members.find((x) => x.tag === tag);
    if (!m) continue; // not in that war: doesn't break or extend the streak
    if (m.attacks.length > 0) break;
    n += 1;
  }
  return n;
}

/** Used at least one attack in a war that started in the last INACTIVE_DAYS days (any state, so a war in progress counts). */
export function attackedInWar(wars, tag, now = new Date()) {
  return wars.some((w) => w.startTime && now - Date.parse(w.startTime) < INACTIVE_DAYS * DAY
    && w.clan.members.some((m) => m.tag === tag && m.attacks.length > 0));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Returns { list, seasonDay, tooEarly, noData }. Each listed member has { tag, name, role, signs, reasons, since }.
 */
export function checkInList({ members, wars, roster, activity = null, now = new Date() }) {
  const start = seasonStart(now);
  const seasonDay = Math.floor((now - start) / DAY) + 1;
  const tooEarly = seasonDay <= MIN_SEASON_DAYS;
  const noData = !members.some((m) => typeof m.attackWins === 'number');
  const attacksUsable = activityUsable(members);
  const ended = wars.filter(isEnded).sort((a, b) => b.id.localeCompare(a.id));
  const list = [];

  for (const m of members) {
    const join = joinInfo(roster, m.tag);
    const since = join?.since ?? null; // null: in the clan since before tracking started
    if (since && now - Date.parse(since) < MIN_DAYS_IN_CLAN * DAY) continue;
    if (attackedInWar(wars, m.tag, now)) continue;

    const signs = [];
    const reasons = [];
    if (!tooEarly && attacksUsable && m.attackWins === 0) { signs.push('no-attacks'); reasons.push('0 attacks'); }
    if (!tooEarly && m.donations === 0) { signs.push('no-donations'); reasons.push('0 donations'); }
    const missed = missedWarStreak(ended, m.tag);
    if (missed >= MISSED_WARS) { signs.push('missed-wars'); reasons.push(`missed ${plural(missed, 'war')}`); }
    const seen = lastActive(activity, m.tag);
    const idle = idleDays(seen, now);
    if (idle != null && idle >= INACTIVE_DAYS) {
      signs.push('not-seen');
      reasons.push(`idle ${idle} days`);
    }
    // Early in the season the season signs can't count, so being idle is enough (else idle members vanish at every reset)
    if (signs.length < MIN_SIGNS && !(tooEarly && signs.includes('not-seen'))) continue;

    if (m.warPreference === 'out') reasons.push('war off');
    list.push({ tag: m.tag, name: m.name, role: m.role, townHallLevel: m.townHallLevel, signs, reasons, since, seen });
  }
  list.sort((a, b) => b.signs.length - a.signs.length || a.name.localeCompare(b.name));
  return { list, seasonDay, tooEarly, noData, seasonStart: start };
}
