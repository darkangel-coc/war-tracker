// Site settings. Nothing here is secret: the JSON under data/ is public.
// gate: 'tag'        = page is open to read; signing in with a player tag from data/members.json is for
//                      war reminders and the leader tools
//       'passphrase' = whole page locked behind a shared passphrase, set with: node scripts/set-passphrase.mjs "your phrase"
//       'off'        = no sign-in at all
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
  // Clan War League: stars over the season for a player's full league medal share. Sites disagree or are unofficial;
  // check the in-game league screen. Used only for the "stars left" column.
  cwlFullStars: 8,
  // Upgrades list (town hall upgrades) at the bottom of Stats. The hourly fetch records the history either way.
  showUpgrades: false,
};
