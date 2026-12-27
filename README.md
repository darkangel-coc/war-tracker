# war-tracker

Casual war tracker for the Dark Angel clan. Shows who attacked in each war, whether both attacks were used, the last 6 wars, results, and a suggested lineup with reasons.

Live site: https://darkangel-coc.github.io/war-tracker/

This material is unofficial and is not endorsed by Supercell. For more information see Supercell's Fan Content Policy: [www.supercell.com/fan-content-policy](https://www.supercell.com/fan-content-policy).

## How it works

1. A GitHub Action (`.github/workflows/fetch.yml`) fetches the data. Two timers start it:
   - **Cloudflare Worker** (`worker/`), the main timer, at :05 and :35 every hour. It calls GitHub's "run workflow" API with a fine-grained token (this repo only, Actions: read and write) stored as the Worker secret `GITHUB_TOKEN`.
   - **GitHub's own schedule** at :35, as a backup. GitHub runs schedules on a best-effort basis and they had not started on this repo yet when the Worker was added.
   It can also be run by hand from the Actions tab.
2. It runs `scripts/fetch.mjs`, which reads the clan's current war and member list from the official Clash of Clans API and saves JSON under `data/`.
   - If a fetch already ran in the last 20 minutes, the run stops before calling the API (so several timers can trigger it without extra calls). Tick **force** on the Run workflow button to fetch anyway.
   - Player profiles (heroes, war switch, season attacks and donations) are refreshed on every fetch: about 45 API calls, twice an hour, at most 8 a second.
3. If the data changed, the Action commits it. GitHub Pages then serves the static site (`index.html`, `css/`, `js/`) which reads those JSON files.

The API only exposes the current war, so history exists only from the first saved war. The run every 30 minutes is what captures each war's final attacks before the next war replaces it. If a war has ended but its final result is not saved yet, leaders see "Refresh before starting a new war" on the Active tab (preview it locally with `?war=unsaved`).

There is no server and no build step.

## Images

- Clan badges: loaded from the official API (`badgeUrls`, Supercell's image host), stored per war as `badge`.
- Town hall icons: `assets/th/th1.webp` … `th19.webp`, 96 px, trimmed and shrunk but otherwise unmodified.
  TH1–17 come from the Supercell Fan Kit (fankit.supercell.com). TH18 and TH19 were not in the Fan Kit yet and
  came from another site: replace them with the Fan Kit versions once Supercell adds them. A level with no
  image falls back to a gold "TH20"-style tag.
- Background tile: from store.supercell.com (see `css/theme.css` to switch to our own pattern).

## Install as an app

The site is a PWA: `manifest.webmanifest`, icons in `icons/`, and `sw.js` (service worker). Members install it
from the **Install app** link in the footer (Android/desktop Chrome), or in iPhone Safari with Share → Add to
Home Screen. The service worker loads everything from the network first and only falls back to the saved copy
when offline, so the data is never staler than the live site.

## War reminders (push notifications)

Members turn them on from the footer (**Turn on war reminders**). On iPhone this only works in the installed
app (iOS 16.4 or newer). The Worker sends, once per war per player:

- **Battle day has started**, within the first 2 hours, if they still have attacks.
- **War ends in about 3 hours**, if they still have attacks.
- **War ended: Won/Lost X–Y. Missed: A (2), B (1). Time to start the next war search.**, to leaders and
  co-leaders only (once per device), within 6 hours of the end, and only if the next war hasn't started yet.

Each device gets reminders for the signed-in player. Players with more than one account can add up to 5 of
their accounts under **Accounts** in the footer; each account then gets its own reminder, starting with its
name. Signing out turns reminders off and forgets the extra accounts.

Players marked out on the Lineup tab get none. The reminder timer runs at :25 each hour, after the :05 data
fetch is live. Code: `worker/src/push.js` (Web Push encryption and VAPID), `worker/src/reminders.js` (rules),
`sw.js` (shows the notification). Devices are stored in KV (`sub:` keys); expired ones are removed.

Keys: the private push key is the Worker secret `VAPID_PRIVATE_JWK`; its public half is `vapidPublicKey` in
`js/config.js`. If you ever replace the key pair, everyone has to turn reminders on again.

## Shared "out" list

On the Lineup tab, leaders and co-leaders tick **Out** for players who can't play. The list is shared: the
Worker in `worker/` keeps it in Cloudflare KV (`AVAIL`), so everyone sees the same marks. A mark stays until
someone ticks the player back in. Players who leave the clan drop off the list by themselves.

Leaders can also tick **In** for players they picked in the game. Those players go to the top of the suggested
lineup and are never rested; the site fills the other spots as usual. A player is either In or Out. In marks are
shared the same way, and belong to one war: the page ignores any mark set before the latest war started (`livePins` in `js/lineup.js`), because once a war starts its roster is locked in the game. Marks set after that are for the next war. The Worker also drops them after 3 days (`IN_TTL_DAYS`).
**Clear set in** removes them all. The Worker must be redeployed (`npx wrangler deploy` in `worker/`) for In marks
to save; until then the In box shows an error and everything else works.

Who can edit: whoever signed in with a leader or co-leader tag, plus any tags in `EXTRA_EDITORS`
(`worker/wrangler.toml`, mirrored in `extraEditors` in `js/config.js`). This is a lax check, since tags are
public. A real check through the in-game API token can be added later where `authorize` is in the Worker.

## Clan War League

A **War | CWL** switch above the tabs keeps the tab row short. War shows Active, Past, Lineup and Stats. CWL shows **Sign-up**, **Plan** and **Results**.

### Sign-up

Leaders and co-leaders tick who wants to be in the league roster. Each player's regular war numbers sit beside the name (attacks used, average stars and destruction) to help decide. Tap a column header to sort (again to flip); the default is town hall, then heroes.

The list is shared and kept by the Worker (`/cwl`, key `cwl` in KV). It is separate from the war In and Out marks, and entries expire after 30 days. The Worker must be redeployed (`npx wrangler deploy` in `worker/`) for it to save.

### Plan

Once the clan is in a league, the fetch saves the season. One table shows each player's rounds, stars and stars still needed, plus a Plays/Rests column from the round plan. Leaders also get In and Out boxes there (the same marks as the Lineup tab: In is picked first, Out never plays).

The plan suggests who to field next, 15 of the roster (or of the sign-ups before the league exists):

1. Players marked In.
2. Players who must play every remaining round to reach the target.
3. Everyone else, by a blend of urgency and performance (stars and destruction per attack, backed by regular war stats until they have CWL attacks).

Rules are in `planRound` in `js/cwl.js`. It is advice only; the lineup is set in the game.

### Results

Every round's attack as stars and percent, like the war table. Sort by player, town hall, stars, average destruction or stars still needed. With more than one saved season, a **Season** picker opens older ones (the round plan only shows for the newest).

### Notes

- The star target is `cwlFullStars` in `js/config.js` (8). That number comes from unofficial sites, so check it on the in-game league screen.
- The league API calls (`/currentwar/leaguegroup`, `/clanwarleagues/wars/{tag}`) were written from the API docs and tests with made-up responses, not a real league. Expect to fix small differences on the first real season.

## Data

- `data/wars/<start-time>.json` one file per war. They are never deleted: the repo is the archive.
- `data/index.json` one small row per war (date, opponent, stars, destruction, attacks used), rebuilt on every run
- `data/rollup.json` per-player totals for every finished war except the newest 30 (`KEEP_WARS` in `scripts/fetch.mjs`), rebuilt on every run
- `data/members.json` current members with town hall and hero levels
- `data/cwl/<season>.json` a Clan War League season (league group, registered roster, our war each round with every player's attack), and `data/cwl/index.json` listing the seasons. Written by the same fetch while the clan is in a league (the API answers 404 otherwise, which is fine).

**Why:** the page used to download every war file on each visit, which would not scale (about 17 KB and one request per war).
Now it loads `index.json`, `rollup.json` and only the newest 30 finished wars plus any war still running. The Past wars list
comes from the index, and an older war's details are fetched when someone picks it. The Stats table covers the last 6 wars (`WINDOW` in `js/lineup.js`, shared with the lineup); player pages and the league plan add the rollup to the newest wars, so all-time totals are exact. Only the player profile's Wars table is limited to the newest 30. If `rollup.json`
is missing, the page loads every war as before.

Visits are counted with Cloudflare Web Analytics (anonymous, no cookies), viewable in the Cloudflare dashboard under Web Analytics.

All of this is public. The page is open to read. Signing in with a player tag is only needed for war reminders and the leader tools (Lineup edits, Refresh, Inactive list), and it is a soft check: the JSON files can be fetched by anyone.

## Keeping it running

- **API key.** The Action reads the repo secret `COC_API_KEY`. Keys are created at developer.clashofclans.com and are locked to an IP address. The Action calls the API through the RoyaleAPI proxy, so the key must allow the proxy's IP, `45.79.218.79`. To replace the key: create a new one with that IP, then `gh secret set COC_API_KEY --repo darkangel-coc/war-tracker` and paste it when prompted.
- **Worker token.** The GitHub token expires (1 year at most). Before it does, create a new one with the same settings and run `npx wrangler secret put GITHUB_TOKEN` in `worker/`, then paste the token at the prompt. To redeploy the Worker after changing it: `npx wrangler deploy` in `worker/`.
- **If data stops updating,** open the Actions tab. A red run usually means the key or the proxy IP changed, or the clan's war log was set to private. GitHub also pauses scheduled workflows after 60 days with no repo activity, in which case re-enable it there.
- **Wars not saved.** A war is only saved if a run happens while it is current. If no run happened between a war ending and the next one starting, the war is marked ended from the last check (the site says so, and attacks made after that check are missing). The history cannot be backfilled.

## Working on it

```
npm test            # unit tests (Node 20+, no dependencies)
python3 -m http.server 8000   # preview at http://localhost:8000
npm run stamp       # cache-busting stamps (a commit hook does this for you)
```

Enable the hook once per clone: `git config core.hooksPath .githooks`.

Settings (clan tag, gate mode) are in `js/config.js`. The look is in `css/theme.css`. The lineup rules are in `js/lineup.js` and are explained on the Lineup tab.
