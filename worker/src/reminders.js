// Which war reminders are due. Pure function, no network, so the rules are easy to read and test.
//
//  start   Battle day has begun (sent only within the first 2 hours, so a late setup does not
//          announce a battle that started a day ago).
//  ending  The war ends within about 3.5 hours and the player still has attacks left.
//
// Each reminder is sent once per war, per player, per kind: `sent` holds the "kind:tag" keys already sent.
// Players marked "out" on the Lineup tab get no reminders.

const HOUR = 3600 * 1000;
export const START_WINDOW = 2 * HOUR;
export const ENDING_WINDOW = 3.5 * HOUR;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function planReminders({ war, sent = new Set(), out = new Set(), now = Date.now() }) {
  if (!war || war.state !== 'inWar') return [];
  const start = Date.parse(war.startTime);
  const end = Date.parse(war.endTime);
  const per = war.attacksPerMember ?? 2;
  const vs = war.opponent?.name ? ` vs ${war.opponent.name}` : '';
  const hoursLeft = Math.max(1, Math.round((end - now) / HOUR));
  const due = [];

  for (const m of war.clan?.members ?? []) {
    if (out.has(m.tag)) continue;
    const left = per - (m.attacks?.length ?? 0);
    if (left <= 0) continue;

    if (now >= start && now - start <= START_WINDOW && !sent.has(`start:${m.tag}`)) {
      due.push({
        tag: m.tag, name: m.name, kind: 'start',
        title: 'Battle day has started',
        body: `You're in the war${vs}. ${plural(left, 'attack')} to use, about ${hoursLeft} hours left.`,
      });
    }
    if (end > now && end - now <= ENDING_WINDOW && !sent.has(`ending:${m.tag}`)) {
      due.push({
        tag: m.tag, name: m.name, kind: 'ending',
        title: `War ends in about ${plural(hoursLeft, 'hour')}`,
        body: `You still have ${plural(left, 'attack')}${vs}.`,
      });
    }
  }
  return due;
}

// ---------- "War ended" notice for leaders ----------
// Sent once per war to leaders and co-leaders (and EXTRA_EDITORS) so someone starts the next search.
// Only while that war is still the latest one (if the next war already started, there is nothing to do),
// and only within ENDED_WINDOW of the end.
export const ENDED_WINDOW = 6 * HOUR;

function result(war) {
  const a = war.clan?.stars ?? 0, b = war.opponent?.stars ?? 0;
  if (a !== b) return a > b ? 'Won' : 'Lost';
  const x = war.clan?.destructionPercentage ?? 0, y = war.opponent?.destructionPercentage ?? 0;
  return x === y ? 'Draw' : x > y ? 'Won' : 'Lost';
}

/** Who missed attacks, most missed first: "Missed: A (2), B (1)." Long lists are cut after MISSED_SHOWN names. */
export const MISSED_SHOWN = 8;
export function missedText(war) {
  const per = war.attacksPerMember ?? 2;
  const missed = (war.clan?.members ?? [])
    .map((m) => ({ name: m.name, n: per - (m.attacks?.length ?? 0) }))
    .filter((m) => m.n > 0)
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  if (!missed.length) return 'Everyone used all their attacks.';
  const shown = missed.slice(0, MISSED_SHOWN).map((m) => `${m.name} (${m.n})`).join(', ');
  const more = missed.length > MISSED_SHOWN ? ` and ${missed.length - MISSED_SHOWN} more` : '';
  return `Missed: ${shown}${more}.`;
}

export function planWarEnded({ war, latestId, leaders = [], sent = new Set(), now = Date.now() }) {
  if (!war || war.state !== 'warEnded' || war.id !== latestId) return [];
  const end = Date.parse(war.endTime);
  if (!(now >= end && now - end <= ENDED_WINDOW)) return [];
  const vs = war.opponent?.name ? ` vs ${war.opponent.name}` : '';
  const title = `War${vs} ended: ${result(war)} ${war.clan?.stars ?? 0}–${war.opponent?.stars ?? 0}`;
  const body = `${missedText(war)} Time to start the next war search.`;
  return leaders
    .filter((tag) => !sent.has(`ended:${tag}`))
    .map((tag) => ({ tag, kind: 'ended', title, body }));
}
