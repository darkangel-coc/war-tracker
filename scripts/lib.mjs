// Pure helpers: no network, no filesystem. Easy to test.

/** "20261216T123000.000Z" -> "2026-12-16T12:30:00Z" (null if missing or malformed) */
export function parseCocTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})\.\d+Z$/.exec(s ?? '');
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

/** War id used as the file name, taken from the war start time: "20261216T123000" */
export function warId(raw) {
  return raw?.startTime ? raw.startTime.slice(0, 15) : null;
}

function normalizeMember(m, withAttacks) {
  const base = {
    tag: m.tag,
    name: m.name,
    townhallLevel: m.townhallLevel,
    mapPosition: m.mapPosition,
  };
  if (!withAttacks) return base;
  return {
    ...base,
    attacks: (m.attacks ?? []).map((a) => ({
      defenderTag: a.defenderTag,
      stars: a.stars,
      destructionPercentage: a.destructionPercentage,
      order: a.order,
      duration: a.duration ?? null,
    })),
    opponentAttacks: m.opponentAttacks ?? 0,
    // The best attack the enemy made on this base (null = not attacked). Wars saved before Dec 22 have no `defense` at all.
    defense: m.bestOpponentAttack ? { stars: m.bestOpponentAttack.stars, destructionPercentage: m.bestOpponentAttack.destructionPercentage } : null,
  };
}

function normalizeSide(side, withAttacks) {
  return {
    tag: side.tag,
    name: side.name,
    clanLevel: side.clanLevel ?? null,
    // Official badge image from the API (Supercell's CDN). Only changes if the clan changes its badge.
    badge: side.badgeUrls?.medium ?? side.badgeUrls?.small ?? null,
    stars: side.stars ?? 0,
    destructionPercentage: side.destructionPercentage ?? 0,
    attacks: side.attacks ?? 0,
    members: (side.members ?? []).map((m) => normalizeMember(m, withAttacks)),
  };
}

/**
 * Trim the raw currentwar response to what the dashboard needs.
 * Returns null when there is no war to store (notInWar).
 * Contains no timestamps of our own, so the same war state always gives the same output.
 */
export function normalizeWar(raw) {
  if (!raw || raw.state === 'notInWar' || !raw.startTime) return null;
  return {
    id: warId(raw),
    state: raw.state,
    teamSize: raw.teamSize,
    attacksPerMember: raw.attacksPerMember ?? 2,
    preparationStartTime: parseCocTime(raw.preparationStartTime),
    startTime: parseCocTime(raw.startTime),
    endTime: parseCocTime(raw.endTime),
    clan: normalizeSide(raw.clan, true),
    opponent: normalizeSide(raw.opponent, false),
  };
}

/**
 * One Clan War League war, from our side. The API lists the two clans in no fixed order, so swap if we are
 * listed second. Each player has one attack. The opponent is kept small: no member list, only their town hall levels.
 * Returns null if our clan is not in the war.
 */
export function normalizeCwlWar(raw, ourTag) {
  if (!raw?.clan || !raw.opponent) return null;
  const ours = raw.clan.tag === ourTag ? raw : raw.opponent.tag === ourTag ? { ...raw, clan: raw.opponent, opponent: raw.clan } : null;
  if (!ours) return null;
  const war = normalizeWar({ ...ours, attacksPerMember: 1 });
  if (!war) return null;
  const { tag, name, badge, stars, destructionPercentage } = war.opponent;
  return {
    state: war.state,
    teamSize: war.teamSize,
    startTime: war.startTime,
    endTime: war.endTime,
    clan: war.clan,
    opponent: { tag, name, badge, stars, destructionPercentage, townhalls: war.opponent.members.map((m) => m.townhallLevel) },
  };
}

/** Small summary row per war, for data/index.json (static sites cannot list a folder). */
export function summarizeWar(war) {
  const members = war.clan.members;
  const used = members.reduce((n, m) => n + m.attacks.length, 0);
  return {
    id: war.id,
    state: war.state,
    startTime: war.startTime,
    endTime: war.endTime,
    teamSize: war.teamSize,
    attacksPerMember: war.attacksPerMember,
    opponentName: war.opponent.name,
    clanStars: war.clan.stars,
    opponentStars: war.opponent.stars,
    clanDestruction: war.clan.destructionPercentage,
    opponentDestruction: war.opponent.destructionPercentage,
    opponentBadge: war.opponent.badge ?? null,
    attacksUsed: used,
    attacksAvailable: members.length * war.attacksPerMember,
    ...(war.endedInferred ? { endedInferred: true } : {}),
  };
}

/** Keep only fields that change rarely, so unchanged members do not cause commits. */
export function normalizePlayer(member, player) {
  const heroes = (player?.heroes ?? [])
    .filter((h) => h.village === 'home')
    .map((h) => ({ name: h.name, level: h.level, maxLevel: h.maxLevel }));
  return {
    tag: member.tag,
    name: member.name,
    role: member.role,
    townHallLevel: player?.townHallLevel ?? member.townHallLevel ?? null,
    warStars: player?.warStars ?? null,
    // In-game war toggle ("in" / "out") and this season's activity. Refreshed with the profile (every 6 hours).
    warPreference: player?.warPreference ?? null,
    attackWins: player?.attackWins ?? null,
    donations: player?.donations ?? null,
    donationsReceived: player?.donationsReceived ?? null,
    heroes,
  };
}

/** Stable JSON text, so equality checks and git diffs are meaningful. */
export function toJson(value) {
  return JSON.stringify(value, null, 2) + '\n';
}
