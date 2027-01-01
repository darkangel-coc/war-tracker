# war-tracker

Casual war tracker for the Dark Angel clan. Shows who attacked in each war, whether both attacks were used, results, player stats over the last 6 wars, and a suggested lineup with reasons.

Live site: https://darkangel-coc.github.io/war-tracker/

This material is unofficial and is not endorsed by Supercell. For more information see Supercell's Fan Content Policy: [www.supercell.com/fan-content-policy](https://www.supercell.com/fan-content-policy).

## How it works

1. A GitHub Action (`.github/workflows/fetch.yml`) fetches the data. Two timers start it:
   - **Cloudflare Worker** (`worker/`), the main timer, at :05 and :35 every hour. It calls GitHub's "run workflow" API with a fine-grained token (this repo only, Actions: read and write) stored as the Worker secret `GITHUB_TOKEN`.
   - **GitHub's own schedule** at :35, as a backup. GitHub runs schedules on a best-effort basis: some runs come late or not at all.
   It can also be run by hand from the Actions tab.
2. It runs `scripts/fetch.mjs`, which reads the clan's current war and member list from the official Clash of Clans API and saves JSON under `data/`.
   - If a fetch already ran in the last 20 minutes, the run stops before calling the API (so several timers can trigger it without extra calls). Tick **force** on the Run workflow button to fetch anyway.
   - Player profiles (heroes, war switch, season attacks and donations) are refreshed on every fetch: about 45 API calls, twice an hour, at most 8 a second.
3. If the data changed, the Action commits it. GitHub Pages then serves the static site (`index.html`, `css/`, `js/`) which reads those JSON files.

The API only exposes the current war, so history exists only from the first saved war. The run every 30 minutes is what captures each war's final attacks before the next war replaces it. If a war has ended but its final result is not saved yet, leaders see "Refresh before starting a new war" on the Active tab (preview it locally with `?war=unsaved`).

There is no server to look after and no build step.

## Tech stack

| Part | Used | Why |
|---|---|---|
| Page | Plain HTML, CSS and JavaScript modules, no framework | A few tables and tabs don't need one. Nothing to build or keep updated, and it loads fast on phones |
| Hosting | GitHub Pages | Free, and goes live on every push. The code, data and site stay in one repo |
| Data store | JSON files in the repo | War data is small and changes at most a few times an hour. Git keeps the full history, with no database to run |
| Data fetch | GitHub Actions with Node.js | Free for public repos, keeps the API key secret, and can commit the new data itself |
| Game data | Clash of Clans API through the RoyaleAPI proxy | It is the official source. Its keys are locked to an IP address and GitHub's runners change theirs, so the proxy gives one fixed address |
| Timer and small API | Cloudflare Worker | GitHub's own schedule is not reliable enough. The Worker also does what a static page can't: save leaders' marks, check sign-ins, start a refresh, send reminders |
| Shared marks and devices | Cloudflare Workers KV | A few small lists that must save right away, without a commit and a site deploy |
| Reminders | Web Push, with our own encryption code (`worker/src/push.js`) | Works on Android, desktop and installed iPhone apps with no app store and no paid service |
| Phone app | PWA (manifest and service worker) | Installs from the browser, opens offline, and iPhones need it for reminders |
| Tests | Node's built-in test runner | No packages to install |
| Visitor counts | Cloudflare Web Analytics | Free, anonymous, no cookies |
| Heading font | Lilita One from Google Fonts | Close to the look of the game, free to use |

The project has no npm dependencies. `wrangler`, Cloudflare's deploy tool, is run with `npx`.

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

Players opted out on the Lineup tab get none. The reminder timer runs at :25 each hour, after the :05 data
fetch is live. Code: `worker/src/push.js` (Web Push encryption and VAPID), `worker/src/reminders.js` (rules),
`sw.js` (shows the notification). Devices are stored in KV (`sub:` keys); expired ones are removed.

Keys: the private push key is the Worker secret `VAPID_PRIVATE_JWK`; its public half is `vapidPublicKey` in
`js/config.js`. If you ever replace the key pair, everyone has to turn reminders on again.

## Active and Past

**Active** shows the war in preparation or on battle day. **Past** lists the last 3 results; the badge beside the title is the record over every saved war, and the dropdown opens any of them.

## Lineup

The site suggests who to put in the next war. The rules are at the top of `js/lineup.js`, with a short version under **How it picks** on the tab. In short:

- Players are judged on the last 6 finished wars (`WINDOW`): reliable at 80%+ of attacks used, fine at 50-80%, shaky under 50%.
- Players who joined or came back less than 2 days ago (`NEW_MEMBER_HOURS`) are held back: they may still be in a war with their last clan, and the API does not show that. A leader can still put them in.
- The war size is the biggest one the ready players fill.

Leaders and co-leaders can change it. Everyone sees the same marks, which the Worker keeps in Cloudflare KV (`AVAIL`):

| Control | What it does | Lasts |
|---|---|---|
| **Spot**, thumbs up (opt-in) | Picked first, whatever their record | This war only |
| **Spot**, thumbs down (opt-out) | Never picked, and gets no reminders | Until a leader clears it |
| **In** checkbox | Tick adds a player on top of the suggestion, untick removes one | This war only |

"This war only" means the page ignores marks set before the latest war started (`livePins` in `js/lineup.js`), because its roster is then locked in the game. The Worker also drops them after 3 days (`IN_TTL_DAYS`). **Clear opt-ins** and **Clear opt-outs** remove those marks for everyone, and **Reset lineup** goes back to the suggested lineup.

In the code, the thumbs are the `in` and `out` marks and the checkbox is `add` and `drop`.

## Stats

The table covers the last 6 finished wars, the same ones the lineup uses, so an old miss drops off after 6 newer wars. The attacks count is plain at 80%+ used, yellow at 50-80% and red under 50%. A player's own page has their totals from every saved war.

Leaders also get an **Inactive** list below the table. Its rules are in `js/checkin.js`.

## Sign-in and leader tools

Anyone can read the page. Signing in with a clan player tag opens player pages and war reminders. Leaders and co-leaders also confirm with the API token from the game (Settings, More Settings, API Token). The Worker checks it with Supercell, never stores it, and gives the browser a session for 180 days. Every edit and refresh needs that session, because tags are public. This needs the Worker secrets `COC_API_KEY` and `SESSION_SECRET`; without them nobody can edit.

Leaders can edit the lineup and the league lists, use **Refresh** (once every 5 minutes for the whole clan), and see the Inactive list and last activity. Tags in `EXTRA_EDITORS` (`worker/wrangler.toml`, mirrored in `extraEditors` in `js/config.js`) get the same tools.

## Clan War League

A **War | CWL** switch above the tabs keeps the tab row short. War shows Active, Past, Lineup and Stats. CWL shows Active, Plan, Results and Sign-up.

### Sign-up

Leaders and co-leaders tick who wants to be in the league roster. Each player's last 6 wars show as dots, and their regular war numbers sit beside the name (attacks used, average stars and destruction) to help decide. Tap a column header to sort (again to flip); the default is town hall, then heroes.

The list is shared and kept by the Worker (`/cwl`, key `cwl` in KV). It is separate from the war marks, and entries expire after 30 days.

### Plan

Once the clan is in a league, the fetch saves the season. One table shows each player's last 6 regular wars as dots, their rounds, stars and stars still needed, plus a Plays/Rests column from the round plan. Leaders also get an In checkbox there: tick to play someone this round, untick to rest them. Only that player moves, so the Lineup card says how many to tick or untick to get back to 15. These ticks last one round and are kept apart from the Lineup tab's marks.

The plan suggests who to field next, 15 of the roster (or of the sign-ups before the league exists):

1. Players who must play every remaining round to reach the target.
2. Everyone else, by a blend of urgency and performance (stars and destruction per attack, backed by regular war stats until they have CWL attacks).

Both lists are in map order: town hall, then hero levels. Players already in that round's lineup in the game follow the game's own order. This does not change who is picked.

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
- `data/roster.json` when each player joined and left, and their town hall upgrades (the API has no join date, so we record it)
- `data/activity.json` when each member was last seen active, worked out from numbers that only change when someone plays
- `data/meta.json` when the data last changed
- `data/cwl/<season>.json` a Clan War League season (league group, registered roster, our war each round with every player's attack), and `data/cwl/index.json` listing the seasons. Written by the same fetch while the clan is in a league (the API answers 404 otherwise, which is fine).

**Why:** the page used to download every war file on each visit, which would not scale (about 17 KB and one request per war).
Now it loads `index.json`, `rollup.json` and only the newest 30 finished wars plus any war still running. The Past wars list
comes from the index, and an older war's details are fetched when someone picks it. Player pages and the league plan
add the rollup to the newest wars, so all-time totals are exact. Only the player profile's Wars table is limited to the newest 30. If `rollup.json`
is missing, the page loads every war as before.

Visits are counted with Cloudflare Web Analytics (anonymous, no cookies), viewable in the Cloudflare dashboard under Web Analytics.

All of this is public: anyone can fetch the JSON files, including what the page only shows to leaders.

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

On localhost, lineup edits stay in the tab and never reach the live lists, but **Refresh** starts a real fetch. Add `?war=prep`, `battle`, `end` or `unsaved` to see the page in each war state.

Pushing to `main` updates the site. Changes in `worker/` also need `npx wrangler deploy` in that folder.

Enable the hook once per clone: `git config core.hooksPath .githooks`.

Settings (clan tag, gate mode) are in `js/config.js`. The look is in `css/theme.css`.
