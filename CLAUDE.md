# Hitbox: notes for Claude

Hitbox is the user's game log. Three parts and their tests live in this repo (branch `main`, published to GitHub Pages from root after the tests pass, live at https://hitboxlog.github.io):

- `index.html`: the whole web app (HTML + CSS + vanilla JS, no build step) plus `sw.js`, `manifest.webmanifest`, icons, `paper-light.png` / `paper-dark.png`. Firebase project `hitbox-f91bd` (Google sign-in, Firestore; rules in `firestore.rules.txt`, the user pastes them into Firebase).
- `worker/`: Cloudflare Workers. `hitbox-art-worker.js` (IGDB, SteamGridDB, HowLongToBeat, news, trailers; updates itself from this repo) and `hitbox-psn-worker.js` (PS5 presence via the unofficial PSN API + PC sessions; KV binding `PSN`, secret `KEY`, the Sony code pasted in Hitbox and kept in KV with the old `NPSSO` secret as fallback, cron every minute; updates itself from this repo once `CF_TOKEN` and `CF_ACCOUNT` are set).
- `tracker/hitbox-tracker.ps1` + `tracker/version.txt`: the Windows PC tracker (PowerShell 5.1).
- `tests/`: the saved test suite. `.github/workflows/tests.yml` runs it on every push and pull request, and publishes `main` only if it passes.

**`REBUILD.md` is the full rebuild guide and app specification.** Read it before big changes. It must always let an AI rebuild Hitbox from scratch, so after every shipped change or new feature, update the matching part of `REBUILD.md` in the same commit (removed features move to "Decided against"; bump versions in "Quick reference"). The same text lives in the Docs doc "Hitbox rebuild guide" (https://claude.ai/artifact/WLdKjQE71eQ9nD4K73ybv5): update it too when you can reach it.

## Working rules

- Never read whole files: `grep -n` for a function name, read about 30 lines around it. `index.html` is over 500 KB.
- Never ask for or handle the user's secrets (`KEY`, `NPSSO`, Cloudflare tokens). They type them into Cloudflare or Hitbox themselves.
- Design or layout changes: show numbered options first (mockups), wait for a pick. Small explicit fixes: just do them.
- Replies: short and plain. What changed as a short list, then anything the user must do (reload, reinstall the tracker, paste a worker). The user is on an Android phone, a Windows gaming PC and a work Mac.

## Rules the user has set (keep them)

- Time always as hours and minutes ("1h 48m"), never decimal hours.
- Only hand-logged or file-imported sessions count as "yours" on a day; automatic sessions (src ps5/pc/playcounter) never block another one and never change a game's status.
- Deleted sessions must never come back, on any device. Anything that deletes a session or game must forget the service ids behind it (`psnIdsOf`, `psnForget`).
- Dropped games get no automatic date: ask when, "I don't know" allowed. Recently finished only shows games with a finish date.
- Status colours: started blue, finished green, infinite purple, wishlist yellow, playing maroon, paused orange, Up next teal, dropped slate. Palette "Desert dusk".
- No personal ratings (notes only). Pack rarity comes from hours played.
- Release dates under posters only where they matter (Wishlist, Coming out, release-date sort).
- The PC tracker must be automatic: the user doesn't add games one by one.

## Code map (grep these names in index.html)

- Storage: localStorage `hb-games`, `hb-sessions`, `hb-psn`, `hb-settings`, `hb-sort`, `hb-plat`, `hb-filt`, `hb-disc`, `hb-trl`, `hb-ttb`. Write helpers `put` / `putMany` / `delMany`; `lsGet` / `lsSet`.
- Cloud sync: `listenCol` (cache-only listener), `serverSync` (delta `where("syncAt",">",hi)`), `fullSync`, `watchSyncDoc` (meta/sync dels), `stamp`.
- Games tab: `renderLibrary`, `shelfHTML`, `shelfSub`, `tileHTML`, `tileSub`, `SORTS`, `soonHTML` / `soonCardOpts` (Coming out packs), `playCardOpts`, `ambFor` / `ambSet` (game glow), `openMenu` (poster menu), `removeGame`, `addGame`, `autoMatch` / `cleanSvcName` (IGDB lookup for games added by name), Up next drag (`blKeep`, `saveBacklogOrder`), `ttbQueueHTML` (pace).
- Game sheet: `openGame`, `dgStatsHTML`, `ttbBarHTML`, `ttbInfoHTML`, `bigRingHTML`, `rateWord`, `askEnd` (`#dlgDrop`), `setStatus`, `startOf`.
- Holo packs: `packOpen`, `packRarity`, `holoCardHTML`, `packAfterEnd`; CSS scoped under `.pkov`.
- Holiday shows: `festFor` / `festJewish` / `hebDate` (which day), `festTick` (when), `festPlay` (`.festov`), `fireworks` (New Year), `festScenes` (the other 12); localStorage `hb-fest`, `hb-festoff`.
- Calendar `renderCal` / `renderDay`, Ribbons `renderRibbons`, Stats `renderStats`, Wrapped `wrapOpen`.
- Discover: `renderDiscover`, `renderFind`, `dPillsHTML` / `dPanelHTML` / `dFiltPaint` (filter pills), `filtUpdate`, `renderNews`, `renderTrailers`, `vDatesFill` / `vDateHTML` (trailer dates, `hb-vdate`), `dgOpen` / `dgPaint` (game page).
- Friends: `fr*` functions, reactions `rx*`. Help `HELP` / `helpOpen`. Settings `renderSettings`, Advanced rows `advPaint` (`.advrow`).
- PS5/PC: `psnPull`, `psnRows`, `pcGroups` / `pcPlan` / `pcCommit`, `psnNoteRemoved`, `psnGoneSync`, `psnVerCheck` / `paintPsnVer` (service version, self-update), `sonyTake` / `sonySoon` / `sonyBox` (Sony sign-in: end date, warning, paste box), `svcBarPaint` (bar on Games).
- Offline: `sw.js` (bump `VERSION` when it changes), `offline` / `netErr` / `offTxt`, `keepOffline` (what sw.js keeps), `cloudReady` / `tryAttach` (never let an empty Firebase copy replace the log), the `online` handler; tests in `tests/offline.spec.mjs`. A new background lookup must skip when `offline()` and not mark games as tried on `netErr`.
- Format: `fmtMins` (`fmtHours` just calls it).

## Versions (always bump together)

- Poster worker: `WORKER_VERSION` in `worker/hitbox-art-worker.js` and `ART_WANT` in `index.html`. Installed workers update themselves via `/selfupdate`.
- PC tracker: `$TrackerVersion` in the .ps1 and `tracker/version.txt`. Installed trackers check every 10 minutes and update themselves. Save the .ps1 with a UTF-8 BOM (`encoding="utf-8-sig"`); PowerShell can't run here, so check `{}` and `()` balance with a Python count.
- PS5 and PC worker: `WORKER_VERSION` in `worker/hitbox-psn-worker.js` and `PSN_WANT` in `index.html`. The app asks it to update via `POST /selfupdate` (owner's KEY only). The installed copy checks the new file against `MUST_HAVE` and `END_MARK`: keep those lines in every version, or it refuses the update and the user must paste by hand.

## Edit, test, deploy

1. Back up the file, patch with a Python `rep(old, new)` that asserts exactly one match.
2. Run the saved tests: `cd tests && npm ci` once, then `npm test`. `npm run test:static` needs no browser: every script block, `sw.js` and both workers parse, the version pairs match, `psn.test.mjs` runs the PS5/PC service with a pretend Sony and store, and `art.test.mjs` the poster service's trailer dates with a pretend YouTube. `npm run test:app` is Playwright: every tab opens without page errors, and the rules above hold. One test: `npx playwright test -g "part of its name"`.
3. A new feature, fix or rule gets a test in `tests/app.spec.mjs`. `tests/helpers.mjs` opens the app with the clock fixed at 15 Dec 2026 12:00, service workers blocked, `hb-games` / `hb-sessions` seeded and every outside request mocked or refused: a new worker route needs a mock there (`artAnswer` for the poster worker, the `PSN` block for the PS5/PC one). `hb.service.sessions` is what the PS5/PC service answers. A bug you find but don't fix yet goes in with `knownBug(...)`: it passes while the bug exists and fails once it's fixed, then make it a normal check. Don't push unless everything passes.
4. Commit and push to `main` once tests pass (ask first for Firestore rules changes or data-model changes to saved data). The `publish` job in `tests.yml` puts the site live a few minutes later, only if every test passed (it needs repo Settings > Pages > Source = "GitHub Actions"; until then GitHub publishes `main` by itself and the job is skipped). The workers and the PC tracker update from the live site, so they wait too. If only `publish` fails, it's usually GitHub's server error: re-run the failed jobs.
5. Update `REBUILD.md` in the same commit.
