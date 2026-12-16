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
};
