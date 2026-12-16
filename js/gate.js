// Pure helpers for the player-tag gate (no DOM).

/** "#rjvyjygy", "rjvyjygy", " #RJVYJYGY " -> "#RJVYJYGY". Letter O is typed for zero often, tags never contain O. */
export function normalizeTag(input) {
  const t = String(input ?? '').trim().toUpperCase().replace(/^#/, '').replace(/O/g, '0');
  return t ? `#${t}` : '';
}

export function isClanMember(input, members) {
  const tag = normalizeTag(input);
  return !!tag && members.some((m) => m.tag === tag);
}
