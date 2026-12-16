// Site settings. The gate is a soft gate only: the JSON under data/ stays public.
// gate: 'tag'        = visitor enters a player tag that is in data/members.json
//       'passphrase' = shared passphrase, set with: node scripts/set-passphrase.mjs "your phrase"
//       'off'        = no gate
export const CONFIG = {
  clanName: 'Dark Angel',
  clanTag: '#2J9R2R2PP',
  gate: 'tag',
  repo: 'darkangel-coc/war-tracker',
  passphraseSalt: 'dark-angel-war-tracker',
  passphraseHash: '',
  // Shared "out" list on the Lineup tab, served by the Worker in worker/. Empty = feature off.
  availabilityUrl: 'https://war-tracker-timer.portiq.workers.dev',
  // Web Push public key for war reminders (the private half is the Worker secret VAPID_PRIVATE_JWK).
  // Reminders use the same Worker as availabilityUrl. Empty = reminders off.
  vapidPublicKey: 'BAvkof_MBTWpIviYN7T6RWcNxidxBhu8yiy7A2lrSqfNoOHL0OC0Us5otnxYGri5sFEUHS06gPycghpP60MzGjY',
  // Tags allowed to edit the out list besides leaders and co-leaders. Keep in step with EXTRA_EDITORS
  // in worker/wrangler.toml (the Worker is what actually enforces it).
  extraEditors: [],
};
