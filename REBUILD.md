# Hitbox rebuild guide

Last updated 1 Jan 2027. Kept in step with the Docs doc "Hitbox rebuild guide".

**For an AI rebuilding Hitbox:** this tab is the setup (accounts, services, secrets, restore). Everything the app does, how it looks and the rules it follows is in App specification. If the repo survives, deploy its code and use this tab; if the code is lost, rebuild from the specification first. This guide is updated with every change to Hitbox.

## What Hitbox is made of

Hitbox is five parts. All the code lives in one GitHub repo, so rebuilding is mostly creating accounts and pasting secrets; the code comes back from the repo.

| Part | What it does | Where it lives | Free plan? |
| --- | --- | --- | --- |
| Web app | The whole app: games, calendar, stats, Discover, friends | `index.html` + `sw.js` in repo `hitboxlog/hitboxlog.github.io`, served by GitHub Pages at hitboxlog.github.io | Yes |
| Database and sign-in | Your games, sessions, settings, friends; Google sign-in | Firebase project `hitbox-f91bd` (Firestore + Authentication) | Yes (Spark) |
| Poster service | Search, posters, release dates, game pages, news, trailers, time to beat | Cloudflare Worker `hitbox-art`, code in `worker/hitbox-art-worker.js` | Yes |
| PS5 and PC service | Asks Sony what your PS5 is playing every minute; receives PC sessions; friends’ tracking | Cloudflare Worker `hitbox-psn` + a KV store, code in `worker/hitbox-psn-worker.js` | Yes |
| PC tracker | Notices which game is in front on your Windows PC and sends sessions | `tracker/hitbox-tracker.ps1` on your PC, installs to `%LOCALAPPDATA%\HitboxTracker` | Free |

Your log itself (games, sessions, notes) is in Firestore, not in the repo. Keep a backup file of it (see the backup section) so a lost Firebase project can be refilled.

## Before you start

You need five free accounts and about an hour. Nothing here costs money.

- [ ] **GitHub** account, plus the organisation `hitboxlog` (it owns the repo and the address hitboxlog.github.io).
- [ ] **Google** account for Firebase and for signing in to Hitbox.
- [ ] **Cloudflare** account (the two workers run there; your account subdomain is `maximn93.workers.dev`).
- [ ] **Twitch developer** app at dev.twitch.tv (IGDB, the games database, signs in through Twitch).
- [ ] **SteamGridDB** account for its API key (extra poster art).
- [ ] A **PlayStation** account signed in at playstation.com (for the PS5 cookie), and your Windows PC for the tracker.
- [ ] Your latest **Hitbox backup file** (`.json`), if you are restoring your log.

Keep secret values (keys, tokens, the Sony code) only in Cloudflare and in Hitbox’s own settings. Never paste them in a chat.

## Step 1: GitHub repo and Pages

The repo holds every file Hitbox needs. If it still exists, skip to step 2.

1. Create the free organisation `hitboxlog` at github.com/account/organizations/new (any free name works; the app’s address becomes `<name>.github.io`).
2. In it, create a **public** repo named exactly `hitboxlog.github.io`.
3. Put the files back: push them from a copy (a `git bundle`, a zip of the repo, or any clone), or ask Claude to do it once the Claude GitHub App can see the repo.
4. Repo Settings > Pages: Source “GitHub Actions”. The site goes live a few minutes after a push to `main`, once the tests pass. To publish without a new push: Actions > Tests > the newest run on `main` > Re-run all jobs. (With “Deploy from a branch”, `main`, `/ (root)`, the site still works, but a failed test doesn’t stop a broken change from going live.)
5. Give Claude access: install the Claude GitHub App on the organisation (github.com/apps/claude/installations/select\_target) and choose this repo.

What must be in the repo: `index.html`, `sw.js`, `manifest.webmanifest`, the icons and `favicon-32.png`, `paper-light.png`, `paper-dark.png`, `firestore.rules.txt`, the `worker/` folder (both workers) the `tracker/` folder (`hitbox-tracker.ps1` and `version.txt`), the `tests/` folder and `.github/workflows/tests.yml` (it tests and publishes the site).

If the Tests run fails in its `tests` job, the site keeps its last good version: fix the change and push again. If only `publish` fails, it is usually GitHub’s own server error: re-run the failed jobs.

## Step 2: Firebase project

Firebase holds your log and handles Google sign-in. The current project is `hitbox-f91bd`; if it still exists, skip this step.

1. console.firebase.google.com > Add project (any name). Analytics can stay off. The free Spark plan is enough.
2. Build > Authentication > Get started > Sign-in method > **Google** > Enable > Save.
3. Authentication > Settings > Authorized domains > add `hitboxlog.github.io`.
4. Build > Firestore Database > Create database, production mode, location `me-west1` (Tel Aviv; it can’t be changed later).
5. Firestore > Rules: paste the whole of `firestore.rules.txt` from the repo and Publish. These rules keep your log yours, and let friends read only your public summary and leave reactions.
6. Project settings (gear) > General > Your apps > Web app (`</>`), no Hosting. Copy the `firebaseConfig` block.
7. A **new** project means a new `firebaseConfig`: it has to replace the one in `index.html` (search for `firebaseConfig`). Ask Claude to swap it; the config is safe to paste in chat, the rules are what protect the data.

The app keeps a copy of your log on each device and syncs only changes, so normal use stays far inside the free limits.

## Step 3: Poster service (hitbox-art)

This worker sits between Hitbox and the games databases, so your keys never live in the app. Without it there’s no search, posters, Discover, news, trailers or time to beat.

1. Twitch: dev.twitch.tv > Your Console > Register Your Application (OAuth redirect `http://localhost`, category Application Integration). Copy the **Client ID** and make a **New Secret**.
2. SteamGridDB: steamgriddb.com > Preferences > API > copy the key.
3. Cloudflare > Workers and Pages > Create > Worker, name it **`hitbox-art`**. Deploy, then Edit code: paste all of `worker/hitbox-art-worker.js` and Deploy.
4. Worker > Settings > Variables and Secrets, add:

| Name | Type | Value |
| --- | --- | --- |
| `TWITCH_CLIENT_ID` | Secret | Twitch Client ID |
| `TWITCH_CLIENT_SECRET` | Secret | Twitch secret |
| `SGDB_KEY` | Secret | SteamGridDB key |
| `CF_TOKEN` | Secret | Cloudflare API token from the “Edit Cloudflare Workers” template (for self-update) |
| `CF_ACCOUNT` | Text | Your Cloudflare account ID (for self-update) |

5. Check it: open `https://hitbox-art.maximn93.workers.dev/version` in a browser; it answers with the version number.

With `CF_TOKEN` and `CF_ACCOUNT` set, the worker updates itself from the repo whenever the app needs a newer version, so you never paste code again. The app’s built-in address is `https://hitbox-art.maximn93.workers.dev`; a worker under a different Cloudflare account needs that address changed in `index.html` (`ART_DEFAULT`) or typed in Settings > Advanced.

Time to beat comes from HowLongToBeat (an unofficial route that can break if their site changes), with IGDB as the fallback.

## Step 4: PS5 and PC service (hitbox-psn)

This worker asks Sony what your PS5 is playing every minute and keeps the sessions; the PC tracker sends its sessions here too. Friends you approve get their own separate space in it.

1. Cloudflare > Workers and Pages > Create > Worker, name it **`hitbox-psn`**. Paste all of `worker/hitbox-psn-worker.js` and Deploy.
2. Cloudflare > Storage > KV > Create namespace (any name). Worker > Settings > Bindings > Add > KV namespace, variable name **`PSN`**.
3. Worker > Settings > Triggers > Cron Triggers > add `* * * * *` (every minute).
4. Worker > Settings > Variables and Secrets, add:

| Name | Type | Value |
| --- | --- | --- |
| `KEY` | Secret | Any long random text; you type the same text into Hitbox |
| `CF_TOKEN` | Secret | Cloudflare API token from the “Edit Cloudflare Workers” template (for self-update) |
| `CF_ACCOUNT` | Text | Your Cloudflare account ID (for self-update) |

5. The Sony sign-in goes in through Hitbox, once the app knows the service’s address and `KEY`: Settings > Automatic tracking > Connect PlayStation. Sign in at playstation.com, open `https://ca.account.sony.com/api/v1/ssocookie` in the same browser, copy the whole page and paste it there. It lasts about two months; Hitbox warns 10 days before it ends and you renew it the same way.

The KV store holds the sessions until Hitbox collects them (kept 120 days). It writes only when something changes, so it stays in the free plan.

With `CF_TOKEN` and `CF_ACCOUNT` set, this worker also updates itself from the repo: when you open Hitbox with your `KEY` and the app needs a newer version, it asks the worker to update. Only the code is replaced; the `PSN` store, the secrets and the cron stay. Settings > Advanced > PS5 and PC tracking shows whether it’s up to date. A worker with another name than `hitbox-psn` also needs the text variable `SCRIPT_NAME`. Versions from before 2026.12.25.1 can’t update themselves, so paste the file once.

## Step 5: Windows PC tracker

The tracker notices which game is in front, counts only active play, and sends each session to the PS5 and PC service. After setup it updates itself from the repo every 10 minutes.

1. Easiest: in Hitbox, Settings > Automatic tracking > **Download PC setup**. It gives a ready `.cmd` file with your service address and key filled in; run it.
2. Or by hand: download `tracker/hitbox-tracker.ps1` to Downloads and run in PowerShell:

```
cd $HOME\Downloads; powershell -NoProfile -ExecutionPolicy Bypass -File .\hitbox-tracker.ps1 -Setup
```

It asks for the service address (`https://hitbox-psn.maximn93.workers.dev`) and your `KEY`; press Enter at a question to keep what it already has. 3. Check it: a tray icon appears (red dot = counting, red ring = waiting, grey = paused). Right-click > Settings shows the version.

| Where | What |
| --- | --- |
| `%LOCALAPPDATA%\HitboxTracker` | Installed tracker, its settings and `log.txt` |
| Start menu “Hitbox tracker” | Reopens it after Quit; it also starts with Windows |
| Tray > Settings > Water reminder | Water break timing and the on-game card |

## Step 6: Connect the app and bring your log back

Open hitboxlog.github.io, sign in with Google, then connect the services and restore.

1. **Poster service:** works on its own (the address is built in). Settings > Advanced shows its version; it should match the app.
2. **PS5 and PC service:** Settings > Automatic tracking: enter `https://hitbox-psn.maximn93.workers.dev` and your `KEY`. New sessions arrive within a few minutes of play.
3. **Restore your log:** Settings > Your data > **Restore a backup** and pick your latest `.json` backup. Games, sessions and notes come back and sync to every device you sign in on.
4. **Friends:** they keep their own accounts. If the Firebase project was new, each friend adds you again with your friend code, and friends who had tracking ask again (you approve in Settings).
5. **Each device:** open Hitbox once and sign in; the phone keeps working offline after that.

If the database says it refused access, the Firestore rules from step 2 are missing: paste and publish them.

## Backups and handing over to Claude

Two copies make a full rebuild possible: your log and the code. Take both once a month, or before a big change.

- [ ] **Your log:** Hitbox > Settings > Your data > **Download backup**. Keep the `.json` somewhere outside Hitbox (Google Drive, email it to yourself). Export Games and Sessions as CSV too if you want spreadsheets.
- [ ] **The code:** ask Claude for a backup zip of the repo (site files, rules, workers, tracker, plus a `git bundle` with the full history).
- [ ] **Secret values:** keep `KEY` in your password manager. The Twitch and SteamGridDB keys can always be made again.

To carry on in a new Claude chat: work inside the **Hitbox** project, so Claude reads this guide and `claude/hitbox-setup.md`, and has the Hitbox dev skill (code map, rules, tests, deploy). Say what you want in a sentence; Claude attaches the repo and works from there. Design changes come as numbered options first, as before.

## Quick reference

Names and addresses as they stand today. Secret values are never written here, only their names.

| Item | Value |
| --- | --- |
| App | https://hitboxlog.github.io |
| Repo | `hitboxlog/hitboxlog.github.io`, branch `main`; `tests.yml` publishes the repo root to Pages after the tests pass (Pages source: GitHub Actions) |
| Firebase project | `hitbox-f91bd` (Google sign-in, Firestore in production mode) |
| Poster service | `hitbox-art` at https://hitbox-art.maximn93.workers.dev, version 2027.1.2.5 |
| Poster service secrets | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `SGDB_KEY`, `CF_TOKEN`; text `CF_ACCOUNT` |
| PS5 and PC service | `hitbox-psn` at https://hitbox-psn.maximn93.workers.dev, version 2026.12.25.5 |
| PS5 and PC service setup | KV binding `PSN`, cron `* * * * *`, secrets `KEY` and `CF_TOKEN` (an older `NPSSO` secret is only a fallback); text `CF_ACCOUNT` |
| PC tracker | version 2026.12.18.5, installs to `%LOCALAPPDATA%\HitboxTracker` |
| Rules file | `firestore.rules.txt` in the repo |
| Version rule | A poster service change bumps `WORKER_VERSION` and the app’s `ART_WANT`; a PS5 and PC service change bumps its `WORKER_VERSION` and the app’s `PSN_WANT`; a tracker change bumps `$TrackerVersion` and `tracker/version.txt` |

# App specification

This tab describes Hitbox completely enough for an AI to rebuild it from nothing, even if the repo is gone. Read the whole tab first, then build in this order: shell and look, data and sync, Games, the other tabs, the two workers, the PC tracker. Where this tab and the user disagree, the user wins.

## How it’s built

One file, `index.html`: HTML, CSS and plain JavaScript, no framework and no build step. GitHub Pages serves it from the repo root.

- **Offline:** after one visit online, Hitbox opens and works without internet: every tab of your own log, logging, editing, adding a game by name. `manifest.webmanifest` makes it installable (icons 180, 192, 512 px).
  - `sw.js` (bump its `VERSION` when it changes) keeps the page and its files (network first, the saved copy when there’s no answer or none within 4 seconds), the fonts and Firebase library, one copy of each of your games’ posters (`hitbox-mine`, used for any size when the network fails), the last 400 pictures seen and the last 150 game pages and Discover lists opened. The page sends it the list (`keepOffline`: on start, when games change, when back online; no posters ahead with data saver on).
  - Offline the sync light is grey, or orange with changes waiting, and a toast says so once. Background lookups and PS5/PC checks wait, without warnings or marking games as tried. The `online` event then syncs, pulls sessions, and looks up games added offline.
  - Changes made before Firebase is attached wait in `hb-pend`; after that Firestore’s own queue holds them. `cloudReady` checks that Firestore’s on-device copy is complete before attaching: if it’s short, Hitbox stays on the local log until the account answers, so an empty copy never replaces it.
  - Needs internet: first sign-in, signing out, search, new Discover lists, videos, fresh friends’ news, PS5/PC sessions.
- **Firebase:** the compat SDKs (app, auth, firestore) loaded from gstatic only after first paint. Google sign-in. Firestore with offline persistence.
- **Local first:** every list lives in localStorage and renders instantly; Firestore syncs in the background. Write helpers `put`, `putMany`, `delMany` save locally first, then to the cloud.
- **Cheap sync:** listeners read only the local cache; a delta query `where("syncAt", ">", lastSeen)` fetches changes, every write stamps `syncAt` with server time, and deletions are listed in `users/{uid}/meta/sync.dels` so other devices remove them. A full resync runs at most daily.
- **Fonts:** Bungee for headings (`--display`), Oswald for everything else (`--f`).
- **Tests:** in `tests/`, run with `cd tests && npm ci && npm test` (Node 22, Python 3 and Playwright’s Chromium). GitHub Actions (`.github/workflows/tests.yml`) runs them on every push and pull request. On a push to `main` its `publish` job then puts the site live, only if every test passed. Until the Pages source is set to “GitHub Actions” (step 1), that job is skipped and GitHub publishes `main` by itself, tests or not. The app, both workers’ self-update and the PC tracker all read from the live site, so a failed test holds all of them back. Runs on a branch go one at a time, so an older push never publishes over a newer one.
  - **Without a browser** (`static.test.mjs`): `node --check` on every script block in `index.html`, `sw.js` and both workers; each worker’s `WORKER_VERSION` = the app’s `ART_WANT` or `PSN_WANT`; `$TrackerVersion` = `tracker/version.txt`. `art.test.mjs` runs the poster service’s `/vdates` with a pretend YouTube.
  - **In the browser** (`app.spec.mjs`, `helpers.mjs`): served on port 8790 with service workers blocked, a fixed clock, `hb-games` and `hb-sessions` seeded in localStorage, both services mocked and every other outside request refused. Every tab opens with no page errors; time shows as hours and minutes; deleted sessions stay gone; automatic sessions never change a game’s status; dropping sets no date by itself.
  - **Offline** (`offline.spec.mjs`, service worker on): opens with no network and with one that never answers, posters and fonts included; offline changes stay and go up later; a missing Firebase copy never empties the log.
  - **Known bugs** (`knownBug`) are written down as tests that fail once the bug is fixed, so they get turned into normal checks. Today there are none.

## Look and feel

Theme “Desert dusk”, light and dark (toggle in the top bar, remembered in `hb-theme`, follows the system at first).

| Token | Light | Dark |
| --- | --- | --- |
| Page `--bg` | #f2e2cc | #2b1d29 |
| Card `--card` / `--card2` | #f9eddc / #ead2b3 | #362533 / #432f3e |
| Ink `--ink` / muted | #4a2c1d / #8a6450 | #f2dcc8 / #b89a8e |
| Accent `--acc` (text on it `--acc-ink`) | #b8572f (#fbf1e3) | #f0a27a (#2b1d29) |
| Sunset `--h1` `--h2` `--h3` | #e8c9a0 #d9a072 #c0764a | #4a2c38 #6e3d44 #a9614f |

Status colours, used everywhere a status shows (chips, calendar, ribbons, tags):

| Status | Light | Dark |
| --- | --- | --- |
| Playing | #8c2238 maroon | #e0889c |
| Started (start day) | #2f6db5 blue | #7eaaf0 |
| Infinite | #7a4fb0 purple | #b997ee |
| Paused | #d9661f orange | #f89a5a |
| Up next | #16857c teal | #5ccdc1 |
| Wishlist | #c39a17 yellow | #ecd067 |
| Finished | #3d8f3e green | #88d281 |
| Dropped | #6f6a64 slate | #aaa39c |

- **Background:** grainy paper (two tileable PNGs, `paper-light.png` and `paper-dark.png`, 384 px) on a fixed layer behind everything, plus a very faint diagonal iridescent sheen. On every tab except Games, a strong, gradual sunset gradient fills the whole screen: sand at the top through page colour to terracotta at the bottom (dark: plum to dusk). On Games the paper is plain and the only gradient is the game glow.
- **Game glow (Games tab):** a heavily blurred, scaled-up copy of one poster behind the top of the page, faded downward. Which poster depends on the chip: Home and Playing = most played in the last 14 days; Up next = the #1 game; Wishlist = soonest release; Finished/Dropped = most recent; Paused/Infinite = most played lately.
- **Page titles** are “stickers”: Bungee in cream with an ink outline and a hard terracotta shadow.
- **Top bar:** logo, sync light, + (add game), theme toggle, gear (Settings). Bottom bar: Games, Calendar, Friends, Stats, Discover. The current tab is accent coloured with a soft pill behind its icon.
- **Accent use:** selected switches, chips and sort buttons are filled with the accent; the status chips keep their own colours.
- **Holo cards** (Games home): each card is plain inside with a still holo gradient around its edge (Playing: rainbow pink, yellow, mint, blue, violet; Coming out: silver; released: gold). Posters on cards carry faint CRT scanlines. No moving lines or shimmer on cards. Cards in a row are all the same height; names take up to two lines.
- **Posters:** 2:3, rounded. Long-press (phone, 480 ms) or right-click (PC) opens the poster menu. No ⋯ button on posters. Hover on regular PC screens is a small lift only; phones tilt posters slightly with the device.
- **Holiday shows** (`festFor`, `festJewish`, `hebDate`, `festTick`, `festPlay`, `fireworks`, `festScenes`): on a holiday the app fades to a full-screen night scene (`.festov`, paper grain over a dusk gradient, dunes) for about 10 seconds, with the holiday’s name as a page-title sticker (Bungee, cream, ink outline, terracotta shadow) inside the logo’s corners. Everything is pixel art on a canvas, laid out on a 390 × 760 middle and filled out to the edges on wide screens.
  - **New Year** (31 December and 1 January, again at midnight if Hitbox is open): fireworks with square sparks in the dark theme’s status colours, each burst framed by the logo’s corners and dot.
  - **Jewish holidays**, by the browser’s own Hebrew calendar, from 18:00 the evening before until 18:00: Rosh Hashanah (1 and 2 Tishri; honey, apples, pomegranates), Sukkot (15 Tishri; sukkah), Hanukkah (each night from 25 Kislev; a menorah with that night’s candles), Tu BiShvat (15 Shevat; almond tree), Purim (14 Adar, or Adar II in a leap year; confetti, masks, hamantaschen), Passover (15 Nisan; frogs and matzah), Independence Day (5 Iyar, moved like in Israel: Friday and Saturday to Thursday, Monday to Tuesday; blue and white fireworks), Lag BaOmer (18 Iyar; bonfire), Shavuot (6 Sivan; wheat, milk, cheesecake). Nothing on Yom Kippur or memorial days, on purpose.
  - **Universal:** Valentine’s Day (14 February; hearts, “Player 2 found”), Halloween (31 October; bats and pumpkins), Christmas (25 December; snow and a tree).
  - Each show plays once per device (`hb-fest` keeps the last ten ids). Two on one day: the second waits for the next opening. A tap or Esc closes it. It waits while a window is open or you’re typing, and never plays by itself with reduced motion. Settings > Look and feel: an on/off tick for this device (`hb-festoff`) and a list to watch any show.
- **Help:** a ? button on every tab opens a short explanation of that tab. A welcome dialog with the real logo and three steps shows once for new users (no games yet).
- Time is always hours and minutes (“1h 48m”), never decimal hours. Sentence case everywhere.

## Games tab

The home of the app: your library by status. Header: title, game count, ?, a search box and a platform filter (PC, PS5, PS4, Switch and others; a game can have several).

- **Chips (even 4×2 grid):** Home, Playing, Infinite, Up next, Paused, Wishlist, Finished, Dropped, each in its status colour with a count. The chosen chip is remembered.
- **Backup reminder:** a banner under the chips, in the same style as the PS5 warnings, once the chosen time has passed since the last backup (or since the oldest game was added, if none is noted). The time is picked in Settings > Your data > “Remind me to back up”: 1 week, 2 weeks (default), 1 month, 3 months or Never. Download saves the backup and clears it; Later hides it for 7 days. Both dates sync, newest wins; the chosen time syncs too.
- **Home:**
  - **Playing** as holo trading cards: poster, name, and one line: “4H · PLAYED 16 DAYS AGO” or “NOT PLAYED YET” (no progress bar).
  - **Recently finished:** a small note beside Playing, only games with a finish date.
  - **Coming out:** wishlist games with a release date ahead (or out in the last two weeks), soonest first, as sealed booster packs: silver edge, crimped top and bottom, a dotted tear line, a 10-block pixel bar that fills as the release gets close (yellow), and the date or countdown (“in 12 days”, year only when that’s all IGDB knows). Release dates of YYYY-12-31 are year-only and show as “Out 2027”.
  - A pack whose game is out glows gold and says “OUT TODAY · OPEN”: tapping it opens the release pack (below) instead of the game.
  - Games that have gone quiet (Playing but not played for 14 days) are grouped with “Still playing?” Pause / Keep.
- **Lists:** each status chip shows its list with sort buttons (tap again to reverse, remembered per list): e.g. release date, time played, last played, date added, started, finished, dropped, length.
- **Line under each poster** fits the status: Up next = usual length “\~30h”; Finished = “Finished Mar 2026”; Dropped = “Dropped Nov 2026”; Paused/Infinite = hours · played … ago; Wishlist = date, countdown or “Out now”. A list sorted by release date shows the date. The release year is never filler.
- **Up next:** a numbered queue you reorder by dragging the handle (smooth: fixed slots, auto-scroll near edges, no tilt while dragging) or with arrow keys. Above it: total hours left and “At your pace (Xh a week) that’s about N weeks/months”. Pace = play in the last 8 weeks divided by the number of those weeks with anything logged.
- **Poster menu** (long-press / right-click): Log session, Details, Choose poster, status buttons, and Remove game (tap twice; it says how many sessions go with it).
- **Adding a game:** the + button opens search (IGDB); picking a result opens its game page first, with add buttons: Playing, Up next, Finished (asks the date), Wishlist, More (Paused, Infinite, Dropped). Unreleased games: Wishlist and Up next only. A typed name with no match asks “What is it for?”. Duplicates (same IGDB id, or same name and year) open the existing game.
- **Games added by name only** (from the PS5, the PC tracker, or typed) look themselves up on IGDB straight away: strip ™ ® © and “PS4 & PS5” / “PS5 Version” endings, search, take an exact name match (or a close prefix match), fill IGDB id, poster, year, release date, Steam id. A poster the user picked is never replaced. At start, games added in the last 30 days that never matched are tried once.

## A game’s sheet (your log of one game)

Opens from any of your posters. Banner art reaches the top edge, the × sits in a dark frosted circle, and a poster-colour wash sits behind the page. A **Mine | Info** switch (tap or swipe): Playing games open on Mine, others on Info.

- **Mine:**
  - A status-tinted card: “LAST 30 DAYS” label, status chip menu, and a 30-day strip of days played (“N days played”).
  - Time-to-beat bar for every status, with markers for Story, Usual and 100%; finished games say “You took 6h 37m · 1h 30m longer than usual”. Your own time is exact; the usual lengths and what’s left are estimates: whole hours from 10h, half hours below (“7h 30m”). A small “Times from IGDB” note only when the times aren’t from HowLongToBeat. Big hours show only when there’s no bar.
  - Log session button. Sections: Progress, Dates (Started, plus Finished only for finished/dropped; each date box has a small × to clear it), Sessions (tap a row to edit), Notes.
  - Fold “Platforms, PC names, poster”: Played on, PC names (aliases), Edit total time, Choose poster, Remove game.
- **Info:** the same game page as Discover (below), plus a big rating ring on the right of the header with a word: Masterpiece 95+, Great 85+, Good 75+, Mixed 65+, Weak below. Genres in small caps under the header. A hype flame only for unreleased games. Time to beat as three plain boxes.
- **Logging a session:** date, start time or “no time”, length, note. A hand-logged session on a day that already has an automatic one asks: replace or keep both.

## Holo packs

- **Finishing a game:** after the “when did you finish” question, a full-screen pack drops in and wiggles. Swipe across its top or tap: the top tears off, the pack falls away, and the game’s card spins out with light rays behind. Rarity from hours played (no ratings): under 5h Common (plain edge), 5–20h Rare (silver), 20–50h Holo (rainbow), 50h+ Mega rare (gold, sparkles, golden glow). The card tilts with finger or mouse. Button: Nice. Dropping a game opens no pack.
- **Release day:** tapping a released game’s gold pack on Home opens a gold pack the same way; after the card appears: Up next, Start playing, Not now.
- Reduced-motion setting: the card appears without animations.

## Calendar, Ribbons and Friends

- **Calendar** (switch to Ribbons with icons beside the title, remembered): a month grid; each day shows up to 3 posters by time played (4+ = 2 and “+N”). Day colours follow each game’s status now; the day a game started is blue. Tapping a day lists its sessions as cards (tap a card to edit). Month line counts games played, started, finished, dropped. Phones show a short month name.
- **Ribbons:** one horizontal ribbon per game over time, coloured by status; dropped ends with a grey cross, finished with a green check; a line cools to dots a week after the last play.
- **Start dates:** setting a game to Playing sets its start date (or the first session’s date). Moving it back to Up next or Wishlist clears it, and the calendar, ribbons, stats and feed ignore start dates on Up next and Wishlist games.
- **Friends tab:** friend codes, requests inbox, a feed of what friends played, finished and started, friend profiles, reactions (four emoji) and comment threads on activity, an “On your activity” list, a dot on the tab for new things. Each user publishes a public summary (`users/{uid}/meta/public`), sharing on by default with “Stop sharing”. Game pages show which friends have the game.

## Stats, Discover and Settings

- **Stats:** Week / Month / Year / All time with arrows. Hours, games, breakdown for the period, records (biggest day, most games in a day, fastest and longest finish), a “When you play” heat map (weekday × hour), finished games of the period. Two even buttons under the numbers: **Share** (a picture made on a canvas, posters through the `/img` proxy) and, in Year, **▶ Wrapped** (story slides of your year, ending with a poster-wall share picture).
- **Discover** has three switches:
  - **Find games:** a search box (typing hides everything else, the box never redraws so the keyboard stays open), wishlist alerts (out within 7 days, got a date, delayed, moved earlier), “Out this week” row, then filters as one row of pills that wrap onto more lines (no sideways scrolling): When ▾ (Coming soon, This month, Out lately, This year, Next year, Any time, Pick dates), Platform ▾ (several, Done to close), Genre ▾, Theme ▾, Rating ▾, Sort ▾ (Release date, Most anticipated, Top rated). A pill turns accent when it narrows the list. Results update in place with old cards faded. Cards: poster, name, date, a small rating ring with its word or a hype flame for unreleased games, add buttons; your own games get a status-tinted card with a drawn mark and “See your log ›”.
  - **News:** a search box and chips (All, My games, one per game); a magazine layout (lead story with a big image, then rows grouped Today / Yesterday / This week / Earlier). Sources: IGN, GameSpot, PC Gamer, Eurogamer RSS and official Steam news per game.
  - **Trailers:** unreleased games with videos, mainly from YouTube’s big trailer channels (GameTrailers, PlayStation, Xbox, Nintendo of America) so they show the day they’re out, plus IGDB’s own videos (the 100 most followed games and those behind its newest videos), one big card per game: latest YouTube video (thumbnail until tapped, plays inline from youtube-nocookie), the game’s poster overlapping the video’s bottom-left corner (tucks below while playing), name (opens the game page) with your status tag, “Game out **\<date>** in 7 weeks” (date bold in the accent colour; only the year with “no exact date yet” when that’s all IGDB knows; “No release date yet”), platforms, then “Trailer released \<date> · 3 days ago” for the video shown (changes with the chip picked; hidden when unknown; days only up to 30), chips for its other videos. Text always starts below the video. Trailer dates come from `/vdates`, asked only for what’s on screen and filled in place, and are kept for good in `hb-vdate`. The game page shows “Released \<date>” on each trailer too. Sort: Newest (by the real YouTube day; a rough day from YouTube’s “2 weeks ago” until the exact one is known; an IGDB one without a date sorts with those added around the same time), Popular, Soonest; filters New and My games. “New” tag for a week after a video first appears, until watched, never for a video over two weeks old. Refreshed every 3 hours, also while the tab stays open. A line with a clock above the list says “Updated 11:32 · 2 new trailers (or nothing new) · next at 14:32”; a spinner and “Checking for new trailers… Last updated 5h ago” while it checks; “Couldn’t check” with Try again if it fails (the old list stays). “New” there counts games whose latest video this device hasn’t listed before. A playing video is never cut off: the fresh list waits behind “Updated list ready. Show it”.
  - **Game page** (from any card): banner, poster, pills, add buttons or “In your games · \<status> · See your log ›” (opens the Mine side), about and story, trailers, screenshots with a full-screen viewer, news, similar games (with back arrow), release info per platform, developer and publisher, store links.
- **Settings** (gear, top right), folded sections: Account (sign out, show the welcome again), Automatic tracking (Download PC setup, the PlayStation sign-in as a folded row (`#sonyRow`, same style as Advanced) with the time left on the Sony code (“10 days left”, orange from 10 days before, “Overdue” when that date has passed, “Expired” once Sony refuses it), and inside it: connect or renew by pasting Sony’s ssocookie page, and until when it lasts, friends’ tracking requests to approve), Look and feel (week start, tilt, time-to-beat on Mine and on Info, holiday shows), Your data (date of the last backup, Download backup, Restore a backup, how long before the backup reminder, CSV exports, imports from Backloggd, PlayCounter and files, cover tools), Advanced, shown only to the owner; others get “Show advanced settings”. Advanced is one folded row per service (`.advrow`: plain name, one-line purpose, a dot with its state from `advPaint()`; tap to open the fields): **PS5 and PC tracking** (service address, key, Save and check, version line, PC tracker setup steps behind Set up), **Posters and search** (poster service address, Save and test, version line), **Backup search (RAWG)** (key, Save, Test). The time left on the Sony code is not repeated here, only on the PlayStation row. States: Up to date, On, Built in, Your own or Key saved (green), Not set or Updating (grey), Update waiting, Out of date, No answer or Needs a look (orange). Each row shows the result of its own buttons.

## Data

Everything is under `users/{uid}/` in Firestore (owner-only), mirrored in localStorage.

| Path | Holds |
| --- | --- |
| `games/{id}` | name, status (playing, infinite, backlog = Up next, paused, wishlist, finished, dropped), order (Up next), igdbId, rawgId, steamId, cover, coverPicked, year, released (YYYY-MM-DD), aliases, platforms, notes, startedAt, finishedAt (also the drop date), extraMins + totalAt (a typed total), igdbTried, addedAt, syncAt, bk (hidden Backloggd data) |
| `sessions/{id}` | gameId, date, start (HH:MM), mins, noTime, src (none = by hand; ps5, pc, playcounter = automatic), note, pc (borrowed service ids), pcAt |
| `meta/settings` | rawgKey, artUrl, weekStart, psnUrl, psnKey, psnGone (service ids of deleted sessions), bkAt (when the last backup was downloaded, ms), bkLater (last “Later” on the backup reminder, ms), bkDays (days before the reminder: 0 never, 7, 14, 30, 90) |
| `meta/sync` | dels (deleted ids for other devices) |
| `meta/public`, `meta/friends`, `inbox/{sender}`, `reacts/{rid}` | friends: public summary, friends list, requests, reactions and comments |
| `codes/{code}` (top level) | friend code → uid |

Main localStorage keys: `hb-games`, `hb-sessions`, `hb-settings`, `hb-psn`, `hb-theme`, `hb-filt` (chip), `hb-sort`, `hb-plat`, `hb-stmode`, `hb-calmode`, `hb-disc` (Discover filters), `hb-news`, `hb-trl` / `hb-trlseen` / `hb-trlsort` (trailers), `hb-vdate` (YouTube video id → release day, or a number = none found, when asked), `hb-ttb` (time-to-beat cache), `hb-welcomed`, `hb-tilt`.

## Poster service API (`hitbox-art`)

Answers only hitboxlog.github.io (and localhost for tests). IGDB is reached with a Twitch app token.

| Route | Returns |
| --- | --- |
| `/search?q=` | games by name: id, name, year, released, cover, platforms, steam |
| `/games?ids=` | the same for up to 500 IGDB ids |
| `/discover?from&to&plat&genre&theme&min&sort&offset` | 30 results + `more` |
| `/game?id=` | full page: banner, screenshots, videos, similar, releases, companies, links, rating, hype |
| `/trailers` | unreleased games with videos. YouTube first: the last 100 uploads of each channel (200 for GameTrailers) through `youtubei/v1/browse` on the uploads playlist, titles with trailer / teaser / reveal, the game name cut out of the title, turned into an IGDB slug and looked up (longest name that is a game wins; of games sharing a name the most followed wins; games already out, and one-word names without a cover, are dropped; the same trailer on two channels counts once; those videos get a made-up `vid` above 1e10 and a rough day `near`). Then IGDB with hypes ≥ 3: the 100 with most hypes, plus the games behind the 200 newest `game_videos`. The newest 16 get their exact `date`; `notes` says what each source gave; at most 50 outside calls; 3h cache |
| `/vdates?ids=` | `{dates: {videoId: "YYYY-MM-DD"}}` for up to 20 YouTube ids. IGDB has no video dates, so it asks YouTube’s own site calls without a key: `youtubei/v1/player` (publishDate), then `next` (dateText) for videos the first leaves out, each with an `X-Goog-FieldMask` so answers stay tiny. `""` = no date, left out = no answer, ask later |
| `/ttb?ids=` | time to beat {h story, n usual, c 100%, count, src} from HowLongToBeat, IGDB as fallback; `more`/`wait` when rate-limited |
| `/news?steam=` | RSS headlines plus Steam news for given app ids |
| `/art`, `/img?u=` | SteamGridDB art; image proxy with CORS for canvas pictures |
| `/version`, `/selfupdate` | its version; fetches its own code from the repo and redeploys through the Cloudflare API |

## PS5 and PC service API (`hitbox-psn`)

Every request carries `Authorization: Bearer <KEY>`. Each person has a space: the owner uses plain KV keys, approved friends use `s:<id>:` keys.

- **Cron, every minute:** with the stored Sony token (from the pasted code, else the `NPSSO` secret), read the account’s presence; a game appearing starts a session, disappearing ends it (sessions under 2 minutes are dropped; a “still playing” mark every 5 minutes). Ticks the owner plus up to 15 friend spaces.
- **Routes:** `/sessions` (finished sessions, plus the game playing now), `/check`, `/push` (the PC tracker sends sessions), `/pcconfig` (the “not a game” list the tracker reads), `/now`, `/request` (a friend asks for tracking), `/spaces` (owner approves or declines), `/npsso` (you or a friend connect or renew PlayStation; Sony must accept the code before it replaces the sign-in in use; answers `refreshEnds` and `same` (it was the code already in use); an empty code disconnects a friend), `/version` (its version, and whether it can update itself), `POST /selfupdate` (owner only).
- **Self-update:** the app compares `/version` with `PSN_WANT` after collecting sessions (at most every 10 minutes, owner only) and calls `/selfupdate` when the service is older. The worker fetches its own file from the site and refuses it unless it has the service name, a newer version, the main functions and the end-of-file mark (so a cut-off file is never installed). It checks through the Cloudflare API that the target Worker has the `PSN` store and `KEY`, then uploads with `PUT …/workers/scripts/hitbox-psn/content`, which replaces the code only. Afterwards it reads the bindings and cron again: a missing cron is put back, a missing binding is reported in Settings. Any failure before the upload leaves the running version alone.
- **Sony sign-in:** the code is kept in the KV store as `npsso` (friends `s:<id>:npsso`) and never sent back or saved in the app. `/sessions` gives `refreshEnds`, when the sign-in ends, and `renewedAt`, when Sony last accepted a code (shown on the card). The end date is the pasted code’s: Sony’s page gives `expires_in` (about 60 days; 60 days is assumed without it). Never use the refresh token’s own expiry: it is only about 10 days and starts again at each refresh. Pasting the code already in use keeps its date, and the card says to sign out at playstation.com, sign in again and copy a new one. A refused code shows “Not renewed” with the reason. From 10 days before, a bar on the Games tab says so with “Renew now” (opens the PlayStation row) and “Later” (3 days, or 1 day once 3 or fewer are left). After it ends the bar says PS5 tracking has stopped, with the same button. For 3 minutes after a renewal the app ignores older answers, because the KV store can lag.
- **In the app:** new sessions are collected after the saved ones load, then every 2 minutes while open. Unknown game names wait under “Add to Hitbox” (add, link to a game, or not a game). Deleted sessions are remembered by service id and never come back on any device.

## PC tracker (Windows)

A PowerShell 5.1 script with a tray icon, saved with a UTF-8 BOM (or non-English text breaks). It must be automatic: the user never adds games one by one.

- **Finding games:** scans Steam library folders, Epic, GOG and publisher folders every 15 minutes. A game counts only while it is the window in front; idle over 5 minutes stops the clock. Launcher games are tracked in any window mode; others can be added from the tray (“Track a game it missed”).
- **Sessions:** id `pc-<utc start>-<exe>`, sent about 10 minutes after closing; on shutdown open sessions are saved and sent at next start.
- **Tray:** icon red dot (counting), red ring (waiting), grey (paused). Menu: status, Open Hitbox, Today and this week, Pause, Settings ▸ (water reminder, folders, version line), Quit. Left-click panel shows today and the week, with “Tracker version” above Open Hitbox.
- **Water break:** every N minutes of play (Off, 15, 20, 30, 45, 60, 90, 120, or any number 5–600 via “Choose your own…”), resets after a 15-minute break. Plays the Windows calendar chime, shows a normal notification, and over windowed or borderless games a small on-top card that never takes focus (created topmost and no-activate; never set the TopMost property, it steals focus); skipped in exclusive fullscreen. The card can be turned off.
- **Sunday recap** notification and an install that starts with Windows (Startup shortcut, hidden VBS launcher, Start menu entry “Hitbox tracker”).
- **Self-update:** every 10 minutes it reads `tracker/version.txt` from the site; when newer, it downloads the script, checks it parses, swaps itself and restarts. Every tracker change bumps `$TrackerVersion` and `version.txt` together.

## Rules the user set

- Time as hours and minutes, never decimals.
- Only hand-logged or file-imported sessions count as “yours” on a day; automatic sessions (PS5, PC, PlayCounter) never block another one and never change a game’s status.
- A hand-logged session moves Up next, Paused or Wishlist games to Playing, with the start date = the first session’s date.
- Deleted sessions never come back, on any device.
- Dropping a game asks when (“I don’t know” allowed) and never sets a date by itself; finishing asks when too. Recently finished lists only games with a finish date.
- No ratings of your own: notes only. Pack rarity comes from hours played.
- A later import never edits anything entered by hand.
- Release dates appear under posters only where they matter (Wishlist, Coming out, release-date sort).
- Design changes are shown as numbered options first; the user picks by number.

## Decided against

A checklist in the welcome; a progress bar on Playing cards; moving lines or shimmer on cards; a holo outline around the page; the corkboard (replaced by the holo cards); the on-game water card stealing focus; news filters (News kept a search and chips only); “More like your favourites” in Discover; motion permission prompts on iPhone; shortening the tracker’s 10-minute send wait.
