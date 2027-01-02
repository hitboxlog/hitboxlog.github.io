import { test, expect, game, session, played } from "./helpers.mjs";

/* The clock stands at Tuesday 15 December 2026, 12:00 (see NOW in helpers.mjs) */
const TODAY = "2026-12-15", YESTERDAY = "2026-12-14";
const STATUSES = ["playing", "infinite", "paused", "backlog", "wishlist", "finished", "dropped"];
/* "7.5 h", "7.5h", "1.8 hours" */
const DECIMAL_HOURS = /\d[.,]\d+\s*(h|hrs?|hours?)\b/i;

const LOG = {
  games: [
    game("Alpha", "playing", { startedAt: "2026-12-01", igdbId: 11, steamId: "1" }),
    game("Bravo", "infinite", { startedAt: "2026-10-01" }),
    game("Charlie", "paused", { startedAt: "2026-11-01" }),
    game("Delta", "backlog", { order: 1000 }),
    game("Echo", "wishlist", { released: "2026-12-20" }),
    game("Foxtrot", "finished", { startedAt: "2026-11-20", finishedAt: "2026-12-05" }),
    game("Golf", "dropped", { startedAt: "2026-11-02" })
  ],
  sessions: [
    session("s1", "Alpha", TODAY, 108, { start: "09:00" }),
    session("s2", "Alpha", YESTERDAY, 95),
    session("s3", "Bravo", TODAY, 45, { src: "ps5", start: "11:00" }),
    session("s4", "Charlie", "2026-11-03", 150, { src: "pc", start: "20:15" }),
    session("s5", "Foxtrot", "2026-12-05", 397),
    session("s6", "Golf", "2026-11-02", 20, { src: "playcounter", start: "18:00" }),
    session("s7", "Bravo", "2026-10-09", 0, { noTime: true })
  ]
};
const TABS = [
  { name: "Games", go: hb => hb.tab("library"), view: "#view-library", shows: "Alpha" },
  { name: "Calendar", go: hb => hb.tab("cal"), view: "#view-cal", shows: "December 2026" },
  { name: "Ribbons", go: async hb => { await hb.tab("cal"); await hb.page.locator('#view-cal [data-calsw="ribbons"]').click(); }, view: "#view-ribbons", shows: "Alpha" },
  { name: "Friends", go: hb => hb.tab("friends"), view: "#view-friends", shows: "Friends" },
  { name: "Stats", go: hb => hb.tab("stats"), view: "#view-stats", shows: "Most played" },
  { name: "Discover, Find games", go: hb => hb.tab("discover"), view: "#view-discover", shows: "Mock Quest" },
  { name: "Discover, News", go: async hb => { await hb.tab("discover"); await hb.page.locator('[data-dt="news"]').click(); }, view: "#view-discover", shows: "Mock Quest gets a date" },
  { name: "Discover, Trailers", go: async hb => { await hb.tab("discover"); await hb.page.locator('[data-dt="trl"]').click(); }, view: "#view-discover", shows: "Mock Quest" },
  { name: "Settings", go: hb => hb.page.locator("#setBtn").click(), view: "#view-settings", shows: "Automatic tracking" }
];

test.describe("Every tab opens without page errors", () => {
  for (const t of TABS) test(t.name, async ({ hb, page }) => {
    await hb.open(LOG);
    await t.go(hb);
    await expect(page.locator(t.view)).toBeVisible();
    await expect(page.locator(t.view)).toContainText(t.shows);
    await expect(page.locator("main .view:visible, body > .view:visible")).toHaveCount(1);
    await hb.settle();
    await page.reload(); /* and again as the tab Hitbox starts on */
    await expect(page.locator(t.view)).toContainText(t.shows);
    await hb.settle();
  });

  test("Games: every status chip", async ({ hb, page }) => {
    await hb.open(LOG);
    for (const [i, st] of STATUSES.entries()) {
      await page.locator(`#libChips [data-f="${st}"]`).click();
      await expect(page.locator("#libList")).toContainText(LOG.games[i].name);
    }
  });

  test("Stats: every period", async ({ hb, page }) => {
    await hb.open(LOG);
    await hb.tab("stats");
    for (const m of ["week", "month", "year", "all"]) {
      await page.locator(`#stMode [data-sm="${m}"]`).click();
      await expect(page.locator("#stBody")).toContainText("Alpha");
    }
  });

  test("A game's sheet, Mine and Info", async ({ hb, page }) => {
    await hb.open(LOG);
    await page.locator('#libList .tilebtn[data-game="Alpha"]').click();
    await expect(page.locator("#dlgGame .msess")).toContainText("1h 48m");
    await page.locator('#dlgGame [data-gtab="info"]').click();
    await expect(page.locator("#gInfo")).toContainText("Mock Quest");
  });

  test("An empty log gets the welcome", async ({ hb, page }) => {
    await hb.open({ storage: { "hb-welcomed": "", "hb-psn": { url: "", key: "" } } });
    await hb.settle();
    await expect(page.locator("#dlgWelcome")).toBeVisible();
  });
});

test.describe("Time is shown as hours and minutes", () => {
  test("The formatter", async ({ hb, page }) => {
    await hb.open();
    const out = await page.evaluate(() => [0, 45, 60, 90, 108, 6005].map(m => [fmtMins(m), fmtHours(m)]));
    expect(out).toEqual(["0m", "45m", "1h", "1h 30m", "1h 48m", "100h 5m"].map(x => [x, x]));
  });

  test("A day on the calendar", async ({ hb, page }) => {
    await hb.open(LOG);
    await hb.openDay(TODAY);
    await expect(page.locator('#dayList [data-sess="s1"] .num')).toHaveText("1h 48m");
    await expect(page.locator("#dayTot")).toHaveText("2h 33m");
    await expect(page.locator(`#calGrid [data-d="${TODAY}"] .hrs`)).toHaveText("2h 33m");
  });

  test("No decimal hours on any tab or game sheet", async ({ hb, page }) => {
    await hb.open(LOG);
    for (const t of TABS) {
      await t.go(hb);
      await expect(page.locator(t.view)).toContainText(t.shows);
      expect(await page.locator(t.view).innerText(), t.name).not.toMatch(DECIMAL_HOURS);
    }
    await hb.tab("stats");
    for (const m of ["week", "month", "year", "all"]) {
      await page.locator(`#stMode [data-sm="${m}"]`).click();
      expect(await page.locator("#stBody").innerText(), "Stats, " + m).not.toMatch(DECIMAL_HOURS);
    }
    for (const g of LOG.games) {
      await page.evaluate(id => openGame(id), g.id);
      await expect(page.locator("#gTitle")).toHaveText(g.name);
      expect(await page.locator("#gBody").innerText(), g.name).not.toMatch(DECIMAL_HOURS);
      await page.locator("#dlgGame [data-close]:visible").first().click();
    }
  });

  test("Time to beat: the bar and the Up next queue", async ({ hb, page }) => {
    const ttb = (h, n, c) => ({ h, n, c, count: 9, src: "hltb", at: Date.parse(TODAY), v: 4 });
    await hb.open({
      games: [game("Alpha", "playing", { igdbId: 11 }), game("Foxtrot", "finished", { igdbId: 12 }), game("Delta", "backlog", { igdbId: 13, order: 1000 })],
      sessions: [session("s1", "Alpha", TODAY, 458), session("s2", "Foxtrot", YESTERDAY, 397)],
      storage: { "hb-ttb": { 11: ttb(12, 15, 30.4), 12: ttb(4, 5, 9), 13: ttb(5.5, 7.5, 9) } }
    });
    const bar = page.locator("#gBody .ttb"), sheet = async id => { await page.evaluate(x => openGame(x), id); await page.locator('[data-gtab="mine"]').click(); };
    await sheet("Alpha");
    await expect(bar.locator(".ttbt")).toContainText("7h 38m played");
    await expect(bar.locator(".ttbt")).toContainText("7h 30m left to usual");
    await expect(bar).toContainText("30h");
    expect(await bar.innerText()).not.toMatch(DECIMAL_HOURS);
    await sheet("Foxtrot");
    await expect(bar.locator(".ttbt")).toContainText("You took 6h 37m");
    await expect(bar.locator(".ttbt")).toContainText("1h 30m longer than usual");
    await page.locator("#dlgGame [data-close]:visible").first().click();
    await page.locator('#libChips [data-f="backlog"]').click();
    await expect(page.locator("#libList")).toContainText("~7h 30m");
    await expect(page.locator("#libList .ttbq")).toContainText("7h 30m to go");
    expect(await page.locator("#libList").innerText()).not.toMatch(DECIMAL_HOURS);
  });

  test("Wrapped", async ({ hb, page }) => {
    await hb.open(LOG);
    await hb.tab("stats");
    await page.locator('#stMode [data-sm="year"]').click();
    await page.locator("#stWrap").click();
    await expect(page.locator("#wSl .wsl").first().locator(".wnum")).toHaveText("13h 35m"); /* after counting up */
    const text = await page.locator("#wSl").evaluate(el => [...el.querySelectorAll(".wsl")].map(s => s.textContent).join("\n"));
    expect(text).toContain("3h 23m"); /* Alpha */
    expect(text).not.toMatch(DECIMAL_HOURS);
  });
});

test.describe("Deleted sessions stay gone", () => {
  const ps5 = played("a1", "Alpha", "2026-12-14T18:00:00Z", 62), pc = played("a2", "Alpha", "2026-12-14T21:00:00Z", 40, "PC");
  const alpha = () => [game("Alpha", "playing", { startedAt: "2026-12-01" })];

  test("One logged by hand, after a reload", async ({ hb, page }) => {
    await hb.open(LOG);
    await hb.deleteSession(TODAY, "s1");
    await page.reload();
    await hb.settle();
    expect((await hb.sessions()).map(s => s.id)).toEqual(["s2", "s3", "s4", "s5", "s6", "s7"]);
  });

  for (const [name, row] of [["PS5", ps5], ["PC", pc]])
    test(`A ${name} one the service sends again`, async ({ hb, page }) => {
      await hb.open({ games: alpha() });
      hb.service.sessions = [row];
      await hb.pull();
      const [s] = await hb.sessions();
      expect(s).toMatchObject({ gameId: "Alpha", src: name.toLowerCase(), mins: Math.round(row.secs / 60) });
      await hb.deleteSession(YESTERDAY, s.id);
      await hb.pull();
      expect(await hb.sessions()).toEqual([]);
      await page.reload();
      await hb.pull();
      expect(await hb.sessions()).toEqual([]);
    });

  test("One logged by hand that took its clock time from the PS5", async ({ hb }) => {
    await hb.open({ games: alpha(), sessions: [session("mine", "Alpha", YESTERDAY, 60)] });
    hb.service.sessions = [ps5];
    await hb.pull();
    expect(await hb.sessions()).toMatchObject([{ id: "mine", mins: 60, start: "18:00", pc: [expect.any(String)] }]);
    await hb.deleteSession(YESTERDAY, "mine");
    await hb.pull();
    expect(await hb.sessions()).toEqual([]);
  });

  test("A PS5 one replaced by your own", async ({ hb, page }) => {
    await hb.open({ games: alpha() });
    hb.service.sessions = [ps5];
    await hb.pull();
    await hb.openDay(YESTERDAY);
    await page.locator("#dayLog").click();
    await page.locator("#lgH").fill("3");
    await page.locator("#lgM").fill("0");
    await page.locator("#lgSave").click();
    await page.locator('#lgClash [data-clash="replace"]').click();
    await expect(page.locator("#dlgLog")).toBeHidden();
    await hb.pull();
    expect(await hb.sessions()).toMatchObject([{ src: "manual", mins: 180 }]);
  });

  test("The PS5 sessions of a removed game, when the game is added again", async ({ hb, page }) => {
    await hb.open({ games: alpha() });
    hb.service.sessions = [ps5];
    await hb.pull();
    expect(await hb.sessions()).toHaveLength(1);
    await hb.removeGame("Alpha");
    await page.evaluate(() => { addGame({ name: "Alpha" }, "playing"); });
    await hb.pull();
    expect(await hb.sessions()).toEqual([]);
  });

  test("A removed game's hand-logged session that took its clock time from the PS5", async ({ hb, page }) => {
    await hb.open({ games: alpha(), sessions: [session("mine", "Alpha", YESTERDAY, 60)] });
    hb.service.sessions = [ps5];
    await hb.pull();
    expect(await hb.sessions()).toMatchObject([{ id: "mine", start: "18:00" }]);
    await hb.removeGame("Alpha");
    expect(await hb.sessions()).toEqual([]);
    await page.evaluate(() => { addGame({ name: "Alpha" }, "playing"); });
    await hb.pull();
    expect(await hb.sessions()).toEqual([]);
  });

  test("One deleted on another device", async ({ hb, page }) => {
    await hb.open({ games: alpha() });
    hb.service.sessions = [ps5];
    /* the account's settings list the deleted ids; stand in for Firestore, which these tests don't load */
    await page.evaluate(row => {
      const ids = psnRows([row]).map(r => r.id);
      cloud = { settings: { get: () => { cloud = null; return Promise.resolve({ exists: true, data: () => ({ psnGone: ids }) }); } } };
    }, ps5);
    await hb.pull();
    expect(await hb.sessions()).toEqual([]);
    expect((await hb.saved("hb-psn")).gone).toHaveLength(1);
  });
});

test.describe("Automatic sessions", () => {
  test("Never change a game's status or dates", async ({ hb }) => {
    const games = STATUSES.map(st => game(st, st, st === "finished" ? { finishedAt: "2026-12-01" } : {}));
    await hb.open({ games });
    hb.service.sessions = STATUSES.flatMap((st, i) => [
      played("p" + i, st, "2026-12-14T18:00:00Z", 62), played("c" + i, st, "2026-12-13T18:00:00Z", 62, "PC")]);
    await hb.pull();
    expect(await hb.sessions()).toHaveLength(STATUSES.length * 2);
    const pick = g => ({ id: g.id, status: g.status, startedAt: g.startedAt, finishedAt: g.finishedAt });
    expect((await hb.games()).map(pick)).toEqual(games.map(pick));
  });

  test("Never block another one on the same day", async ({ hb }) => {
    await hb.open({ games: [game("Alpha", "playing")] });
    hb.service.sessions = [played("a1", "Alpha", "2026-12-14T09:00:00Z", 30)];
    await hb.pull();
    hb.service.sessions.push(played("a2", "Alpha", "2026-12-14T15:00:00Z", 90), played("a3", "Alpha", "2026-12-14T20:00:00Z", 45, "PC"));
    await hb.pull();
    expect((await hb.sessions()).map(s => s.mins).sort((a, b) => a - b)).toEqual([30, 45, 90]);
  });

  test("Leave a day you logged by hand as it is", async ({ hb }) => {
    await hb.open({ games: [game("Alpha", "playing")], sessions: [session("mine", "Alpha", YESTERDAY, 180)] });
    hb.service.sessions = [played("a1", "Alpha", "2026-12-14T18:00:00Z", 30)];
    await hb.pull();
    expect(await hb.sessions()).toMatchObject([{ id: "mine", mins: 180 }]);
  });

  test("But a hand-logged session does start a waiting game", async ({ hb, page }) => {
    await hb.open({ games: [game("Delta", "backlog")] });
    await hb.openDay(YESTERDAY);
    await page.locator("#dayLog").click();
    await page.locator("#lgSave").click();
    await expect.poll(() => hb.status("Delta")).toBe("playing");
    expect((await hb.games())[0].startedAt).toBe(YESTERDAY);
  });
});

test.describe("The Sony sign-in", () => {
  const code = `{"npsso":"${"x".repeat(64)}"}`, bar = page => page.locator("#svcBar");
  const signedIn = (hb, refreshEnds, more) => Object.assign(hb.service, { ps5: true, signedIn: true, error: "", refreshEnds, ...more });

  test("Warns before it runs out, and pasting a new code renews it", async ({ hb, page }) => {
    await hb.open({ games: [game("Alpha", "playing")] });
    signedIn(hb, "2026-12-21T11:00:00Z");
    await hb.settle();
    await expect(bar(page)).toContainText("runs out in 6 days (21 Dec)");
    await bar(page).getByText("Renew now").click();
    hb.sony.error = "Sony didn't accept that code.";
    await page.locator("#trkNp").fill(code);
    await expect(page.locator("#trkMsg")).toHaveText("Not renewed. " + hb.sony.error);
    hb.sony.error = ""; hb.sony.answer.refreshEnds = "2027-02-13T11:00:00Z";
    await page.locator("#trkNp").fill(code);
    await expect(page.locator("#trk")).toContainText("Lasts until 13 Feb");
    await expect(page.locator("#trkNp")).toHaveCount(0);
    expect(hb.sony.pasted).toEqual([code, code]);
    /* an answer from before the renewal doesn't bring the warning back */
    await hb.pull();
    await expect(bar(page)).toBeHidden();
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("x".repeat(64));
  });

  test("Says so when Sony accepts a code but the end date stays", async ({ hb, page }) => {
    await hb.open({ games: [game("Alpha", "playing")] });
    signedIn(hb, "2026-12-21T11:00:00Z", { renewedAt: "2026-10-22T11:00:00Z" });
    await hb.pull();
    await expect(page.locator("#trk")).toContainText("Sony last accepted a code on 22 Oct");
    Object.assign(hb.sony.answer, { same: true, refreshEnds: "2026-12-21T11:00:05Z" });
    await page.locator("#sonyRow > summary").click();
    await page.locator("#trkNp").fill(code);
    await expect(page.locator("#trkMsg")).toContainText("the same code as before, so it still ends on 21 Dec");
    /* it stays through the next check, and the box is ready for another code */
    await hb.pull();
    await expect(page.locator("#trkMsg")).toContainText("Sign out at playstation.com");
    await expect(page.locator("#trk")).toContainText("Sony last accepted a code on 15 Dec");
    Object.assign(hb.sony.answer, { same: false, refreshEnds: "2027-02-13T11:00:00Z" });
    await page.locator("#trkNp").fill(code);
    await expect(page.locator("#trk")).toContainText("Lasts until 13 Feb");
    await expect(page.locator("#trkMsg")).toHaveCount(0);
  });

  test("Says nothing while there is plenty of time, and Later hides the warning for 3 days", async ({ hb, page }) => {
    await hb.open({ games: [game("Alpha", "playing")] });
    signedIn(hb, "2027-01-20T11:00:00Z");
    await hb.settle();
    await expect(bar(page)).toBeHidden();
    await hb.pull();
    await expect(page.locator("#trk")).toContainText("Lasts until 20 Jan");
    signedIn(hb, "2026-12-21T11:00:00Z");
    await hb.pull();
    await hb.tab("library");
    await bar(page).getByText("Later").click();
    await expect(bar(page)).toBeHidden();
    expect((await hb.saved("hb-psn")).renewLater).toBe("2026-12-18");
  });

  test("The PlayStation row shows the time left, and Advanced only the service", async ({ hb, page }) => {
    await hb.open({ games: [game("Alpha", "playing")] });
    const left = async (text, state) => {
      await hb.pull();
      await expect(page.locator("#sonyRow .advst")).toHaveText(text);
      await expect(page.locator("#advPsn")).toHaveText("Up to date");
      await expect(page.locator("#sonyRow .advst")).toHaveAttribute("data-s", state);
    };
    signedIn(hb, "2027-01-20T11:00:00Z");
    await left("36 days left", "ok");
    await expect(page.locator("#trkRenew")).toBeHidden();
    await page.locator("#sonyRow > summary").click();
    await expect(page.locator("#trkRenew")).toBeVisible();
    /* a new answer doesn't fold it again */
    signedIn(hb, "2026-12-16T11:00:00Z");
    await left("1 day left", "warn");
    await expect(page.locator("#trkNp")).toBeVisible();
    signedIn(hb, "2026-12-14T11:00:00Z");
    await left("Overdue", "warn");
    signedIn(hb, "2026-12-14T11:00:00Z", { error: "npsso refused (302)" });
    await hb.pull().catch(() => {}); /* pull() expects no error */
    await expect(page.locator("#sonyRow .advst")).toHaveText("Expired");
    await expect(page.locator("#advPsn")).toHaveText("Needs a look");
  });

  test("Offers the same paste box once it has run out", async ({ hb, page }) => {
    await hb.open({ games: [game("Alpha", "playing")] });
    signedIn(hb, "2026-12-14T11:00:00Z", { error: "npsso refused (302)" });
    await hb.settle();
    await expect(bar(page)).toContainText("PS5 tracking has stopped");
    await bar(page).getByText("Renew now").click();
    await expect(page.locator("#trkNp")).toBeVisible();
    await expect(page.locator("#psnMsg")).not.toContainText("Cloudflare");
  });
});

test("Dropping a game asks when and sets no date by itself", async ({ hb, page }) => {
  await hb.open({ games: [game("Alpha", "playing", { startedAt: "2026-12-01" })] });
  await hb.menu("Alpha");
  await page.locator('#acSt [data-st="dropped"]').click();
  await expect(page.locator("#dlgDrop")).toBeVisible();
  await expect(page.locator("#drNone")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#drSave").click();
  await expect.poll(() => hb.status("Alpha")).toBe("dropped");
  expect((await hb.games())[0].finishedAt).toBeUndefined();
});

test.describe("Settings > Advanced", () => {
  const openAdvanced = async page => { await page.locator("#setBtn").click(); await page.locator("#secAdv > summary").click(); };

  test("Folded rows show each service's state", async ({ hb, page }) => {
    await hb.open();
    await hb.settle();
    await openAdvanced(page);
    await expect(page.locator("#advPsn")).toHaveText("Up to date");
    await expect(page.locator("#advArt")).toHaveText("Built in");
    await expect(page.locator("#advRawg")).toHaveText("Not set");
    await expect(page.locator("#psnUrl")).toBeHidden();
    await page.locator("#psnOwn > summary").click();
    await expect(page.locator("#psnUrl")).toHaveValue("https://psn.test");
    await expect(page.locator("#artUrl")).toBeHidden();
    await page.locator("#advRawgRow > summary").click();
    await page.locator("#rawgKey").fill("abc");
    await page.locator("#rawgSave").click();
    await expect(page.locator("#advRawg")).toHaveText("Key saved");
  });

  test("Each button answers inside its own row", async ({ hb, page }) => {
    await hb.open();
    await hb.settle();
    await openAdvanced(page);
    await page.locator("#psnOwn > summary").click();
    await page.locator("#psnSave").click();
    await expect(page.locator("#psnOwnMsg")).toHaveText("Works.");
    await page.locator("#psnUrl").fill("psn.test");
    await page.locator("#psnSave").click();
    await expect(page.locator("#psnOwnMsg")).toHaveText("The address should start with https://");
    await page.locator("#advArtRow > summary").click();
    await page.locator("#artSave").click();
    await expect(page.locator("#artMsg")).toContainText("Works.");
  });

  test("A service with a problem says so on its row", async ({ hb, page }) => {
    await hb.open();
    hb.service.error = "npsso refused";
    await hb.settle();
    await openAdvanced(page);
    await expect(page.locator("#advPsn")).toHaveText("Needs a look");
    await page.locator("#psnOwn > summary").click();
    await expect(page.locator("#psnOwnMsg")).toContainText("Sony sign-in needs renewing");
  });
});

test.describe("Backup reminder", () => {
  const DAY = 864e5, now = Date.parse("2026-12-15T12:00:00Z");
  const log = (bk, addedAt = now - 90 * DAY) => ({ games: [game("Alpha", "playing", { addedAt })], storage: { "hb-settings": { weekStart: 0, ...bk } } });

  test("Shows 2 weeks after the last backup, and downloading clears it", async ({ hb, page }) => {
    await hb.open(log({ bkAt: now - 14 * DAY }));
    await expect(page.locator("#bkBar")).toContainText("14 days since your last backup");
    const file = page.waitForEvent("download");
    await page.locator('[data-bk="down"]').click();
    expect((await file).suggestedFilename()).toBe("hitbox-backup-2026-12-15.json");
    await expect(page.locator("#bkBar")).toBeHidden();
    await page.reload();
    await expect(page.locator("#libList")).toContainText("Alpha");
    await expect(page.locator("#bkBar")).toBeHidden();
    await page.locator("#setBtn").click();
    await page.locator("#secData summary").first().click();
    await expect(page.locator("#bkLast")).toContainText("Last backup");
  });

  test("Later hides it for a week", async ({ hb, page }) => {
    await hb.open(log({ bkAt: now - 31 * DAY }));
    await page.locator('[data-bk="later"]').click();
    await expect(page.locator("#bkBar")).toBeHidden();
    expect(await page.evaluate(d => { settings.bkLater -= 6 * d; return bkDue(); }, DAY)).toBe(false);
    expect(await page.evaluate(d => { settings.bkLater -= d; return bkDue(); }, DAY)).toBe(true);
  });

  test("Stays away after a recent backup, and from a new log", async ({ hb, page }) => {
    await hb.open(log({ bkAt: now - 13 * DAY }));
    await expect(page.locator("#libList")).toContainText("Alpha");
    await expect(page.locator("#bkBar")).toBeHidden();
    expect(await page.evaluate(d => { delete settings.bkAt; games[0].addedAt = Date.now() - 5 * d; return bkDue(); }, DAY)).toBe(false);
    expect(await page.evaluate(d => { games[0].addedAt = Date.now() - 40 * d; return bkDue(); }, DAY)).toBe(true);
  });

  test("The wait is chosen in Settings, and remembered", async ({ hb, page }) => {
    await hb.open(log({ bkAt: now - 20 * DAY }));
    await expect(page.locator("#bkBar")).toBeVisible();
    await page.locator("#setBtn").click();
    await page.locator("#secData summary").first().click();
    await expect(page.locator("#bkEvery")).toHaveValue("14");
    for (const [days, shown] of [["30", false], ["7", true], ["0", false]]) {
      await page.locator("#bkEvery").selectOption(days);
      expect(await page.evaluate(() => bkDue()), days + " days").toBe(shown);
    }
    await page.reload();
    await expect(page.locator("#bkEvery")).toHaveValue("0");
    await expect(page.locator("#bkBar")).toBeHidden();
  });

  test("A backup made on another device counts here", async ({ hb, page }) => {
    await hb.open(log({ bkAt: now - 31 * DAY }));
    await expect(page.locator("#bkBar")).toBeVisible();
    await page.evaluate(d => bkMerge({ bkAt: Date.now() - d }), DAY);
    await expect(page.locator("#bkBar")).toBeHidden();
  });
});

test.describe("Trailers say when they were updated", () => {
  const now = Date.parse("2026-12-15T12:00:00Z"), H = 36e5;
  const quest = (vid, id = 901, name = "Mock Quest") => ({ id, name, released: "2027-02-03", cover: "", platforms: "PS5", hype: 12, videos: [{ vid, id: "abcdefghijk", name: "Trailer" }] });
  const saved = (ago, results = [quest(5)]) => ({ "hb-trl": { at: now - ago, results }, "hb-trlseen": { at: { 5: 0 }, played: [] } });
  const go = async hb => { await hb.tab("discover"); await hb.page.locator('[data-dt="trl"]').click(); };
  /* holds the poster service's answer until let go, or refuses it */
  const hold = async (page, answers) => {
    let free; const wait = new Promise(r => { free = r; });
    await page.route("**/trailers?*", async route => { await wait; const a = answers.shift(); return a ? route.fulfill({ json: { results: a }, headers: { "access-control-allow-origin": "*" } }) : route.abort(); });
    return free;
  };

  test("Checking, then updated with the number of new ones", async ({ hb, page }) => {
    await hb.open({ storage: saved(5 * H) });
    const free = await hold(page, [[quest(5), quest(9, 902, "Fresh Quest")]]);
    await go(hb);
    await expect(page.locator("#tUpd")).toContainText("Checking for new trailers… Last updated 5h ago");
    await expect(page.locator("#dscTrl")).toContainText("Mock Quest");
    free();
    await expect(page.locator("#tUpd")).toHaveText(/^Updated 12:0\d · 1 new trailer · next at 15:0\d$/);
    await expect(page.locator("#dscTrl")).toContainText("Fresh Quest");
  });

  test("Says when there's nothing new", async ({ hb, page }) => {
    await hb.open({ storage: saved(5 * H) });
    await go(hb);
    await expect(page.locator("#tUpd")).toContainText("· nothing new ·");
  });

  test("Left open, it checks again by itself when due", async ({ hb, page }) => {
    await hb.open({ storage: saved(2.99 * H) });
    await go(hb);
    await expect(page.locator("#tUpd")).toContainText("Updated 09:00");
    await page.clock.runFor(3 * 60e3);
    await expect(page.locator("#tUpd")).toContainText("Updated 12:0");
  });

  test("A failed check keeps the list and can be tried again", async ({ hb, page }) => {
    await hb.open({ storage: saved(5 * H) });
    (await hold(page, [null, [quest(5)]]))();
    await go(hb);
    await expect(page.locator("#tUpd")).toContainText("Couldn't check for new trailers. Last updated 5h ago");
    await expect(page.locator("#dscTrl")).toContainText("Mock Quest");
    await page.locator("#tRetry").click();
    await expect(page.locator("#tUpd")).toContainText("Updated 12:0");
  });

  test("A fresh list waits while a video plays", async ({ hb, page }) => {
    await hb.open({ storage: saved(5 * H) });
    await page.route("https://www.youtube-nocookie.com/**", r => r.fulfill({ contentType: "text/html", body: "video" })); /* a refused frame counts as a page error */
    const free = await hold(page, [[quest(5), quest(9, 902, "Fresh Quest")]]);
    await go(hb);
    await page.locator("#dscTrl [data-yt]").first().click();
    free();
    await expect(page.locator("#tUpd")).toContainText("Updated list ready");
    await expect(page.locator("#dscTrl iframe")).toHaveCount(1);
    await page.locator("#tShow").click();
    await expect(page.locator("#dscTrl")).toContainText("Fresh Quest");
    await expect(page.locator("#tUpd")).toContainText("1 new trailer");
  });
});

test.describe("Trailers and games show their release dates", () => {
  const vid = (n, id, name) => ({ vid: n, id, name });
  const game = (over = {}) => ({ id: 901, name: "Mock Quest", released: "2027-02-03", cover: "", platforms: "PS5", hype: 12, videos: [vid(5, "abcdefghijk", "Story Trailer"), vid(4, "older_video", "Teaser")], ...over });
  const go = async hb => { await hb.tab("discover"); await hb.page.locator('[data-dt="trl"]').click(); };
  const art = (results, dates) => ({ "/trailers": { results }, "/vdates": { dates } });

  test("The card says when the game is out and when the trailer was released", async ({ hb, page }) => {
    await hb.open({ art: art([game(), game({ id: 902, released: "2027-12-31", videos: [vid(3, "yearonly_vd", "Trailer")] }), game({ id: 903, released: "", videos: [vid(2, "nodate_game", "Trailer")] })], { abcdefghijk: "2026-12-12", older_video: "2025-06-01", yearonly_vd: "", nodate_game: "2026-12-15" }) });
    await go(hb);
    const c = page.locator(".tcard");
    await expect(c.nth(0).locator(".tout")).toHaveText("Game out 3 Feb 2027 in 7 weeks");
    await expect(c.nth(0).locator(".tvd")).toHaveText("Trailer released 12 Dec 2026 · 3 days ago");
    const box = async s => c.nth(0).locator(s).boundingBox(), video = await box(".tbig"), name = await box(".tname");
    expect(name.y).toBeGreaterThanOrEqual(video.y + video.height); /* the name never sits on the video */
    await expect(c.nth(1).locator(".tout")).toHaveText("Game out 2027 no exact date yet");
    await expect(c.nth(1).locator(".tvd")).toBeHidden();
    await expect(c.nth(2).locator(".tout")).toHaveText("No release date yet");
    await expect(c.nth(2).locator(".tvd")).toHaveText("Trailer released 15 Dec 2026 · today");
  });

  test("Newest goes by the real date, and an old video added late isn't New", async ({ hb, page }) => {
    const g = (id, n, yt, date) => game({ id, name: "Game " + id, videos: [{ ...vid(n, yt, "Trailer"), ...(date ? { date } : {}) }] });
    await hb.open({ storage: { "hb-trlseen": { at: { 1: 0 }, played: [] } }, art: { "/trailers": { dated: true, results: [g(1, 90, "added_late1", "2023-05-01"), g(2, 80, "fresh_vid_1", "2026-12-13"), g(3, 70, "fresh_vid_2", "2026-12-14"), g(4, 60, "undated_vid")] }, "/vdates": { dates: { undated_vid: "2026-12-01" } } } });
    await go(hb);
    await expect(page.locator(".tname")).toHaveText(["Game 3", "Game 2", "Game 4", "Game 1"]);
    await expect(page.locator(".tnew")).toHaveCount(2);
    await expect(page.locator("#tUpd")).toContainText("2 new trailers");
  });

  test("YouTube's rough day sorts a trailer until the exact one is known", async ({ hb, page }) => {
    const g = (id, v) => game({ id, name: "Game " + id, videos: [{ name: "Trailer", ...v }] });
    await hb.open({ storage: { "hb-trlseen": { at: { 1: 0 }, played: [] } }, art: { "/trailers": { dated: true, results: [g(1, { vid: 1e10 + 5, id: "yt_video_01", near: "2026-12-14" }), g(2, { vid: 1e10 + 9, id: "yt_video_02", near: "2026-11-21" }), g(3, { vid: 90, id: "igdb_video1", date: "2026-12-10" }), g(4, { vid: 80, id: "igdb_video2" })] }, "/vdates": { dates: { yt_video_01: "2026-12-13" } } } });
    await go(hb);
    await expect(page.locator(".tname")).toHaveText(["Game 1", "Game 3", "Game 4", "Game 2"]);
    await expect(page.locator(".tnew")).toHaveCount(2);
    await expect(page.locator(".tvd").first()).toHaveText("Trailer released 13 Dec 2026 · 2 days ago");
  });

  test("Picking another video shows that one's date", async ({ hb, page }) => {
    await page.route("https://www.youtube-nocookie.com/**", r => r.fulfill({ contentType: "text/html", body: "video" }));
    await hb.open({ art: art([game()], { abcdefghijk: "2026-12-12", older_video: "2025-06-01" }) });
    await go(hb);
    await page.locator('[data-tpick="1"]').click();
    await expect(page.locator(".tvd")).toHaveText("Trailer released 1 Jun 2025");
    await expect(page.locator("#dscTrl iframe")).toHaveCount(1);
  });

  test("A known date is kept on the device, and a poster service without dates does no harm", async ({ hb, page }) => {
    await hb.open({ storage: { "hb-vdate": { abcdefghijk: "2026-12-14" } }, art: { "/trailers": { results: [game(), game({ id: 902, videos: [vid(3, "unknown_vid", "Trailer")] })] }, "/vdates": { error: "Unknown route" } } });
    await go(hb);
    await expect(page.locator(".tvd").nth(0)).toHaveText("Trailer released 14 Dec 2026 · yesterday");
    await expect(page.locator(".tvd").nth(1)).toBeHidden();
  });

  test("A game's page shows the date on each trailer", async ({ hb, page }) => {
    await hb.open({ art: { "/game": { id: 901, name: "Mock Quest", released: "2027-02-03", cover: "", platforms: "PS5", genres: [], themes: [], summary: "", banner: "", screenshots: [], videos: [{ id: "abcdefghijk", name: "Story Trailer" }], similar: [], releases: [], links: [] } } });
    await go(hb);
    await page.locator(".tname").first().click();
    await expect(page.locator("#dlgDG .dgvid em")).toContainText("Released 12 Dec 2026 · 3 days ago");
  });
});

test.describe("New Year fireworks", () => {
  const ov = page => page.locator(".festov"), EVE = "2026-12-31T20:00:00Z";
  test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "no-preference" }));

  test("Play once on New Year's Eve, end by themselves, and again at midnight", async ({ hb, page }) => {
    await hb.open({ now: "2026-12-31T23:58:00Z" });
    await page.clock.runFor(2000);
    await expect(ov(page)).toHaveAttribute("aria-label", "Fireworks: happy 2027");
    await page.clock.runFor(18_000);
    await expect(ov(page)).toHaveCount(0);
    await page.clock.runFor(60_000);
    await expect(ov(page)).toHaveCount(0);
    await page.clock.runFor(41_000);
    await expect(ov(page)).toHaveAttribute("aria-label", "Fireworks: happy 2027");
  });

  test("A tap closes them and a reload the same day stays quiet", async ({ hb, page }) => {
    await hb.open({ now: EVE });
    await page.clock.runFor(2000);
    await ov(page).click();
    await page.clock.runFor(1000);
    await expect(ov(page)).toHaveCount(0);
    await page.reload();
    await page.clock.runFor(3000);
    await expect(ov(page)).toHaveCount(0);
  });

  test("Stay away on other days, when switched off, and with reduced motion", async ({ hb, page }) => {
    await hb.open();
    await page.clock.runFor(3000);
    await expect(ov(page)).toHaveCount(0);
    await page.evaluate(() => localStorage.setItem("hb-festoff", "1"));
    await page.clock.setSystemTime(new Date(EVE));
    await page.clock.runFor(31_000);
    await expect(ov(page)).toHaveCount(0);
    await page.evaluate(() => localStorage.removeItem("hb-festoff"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.runFor(31_000);
    await expect(ov(page)).toHaveCount(0);
  });

  test("Wait while a window is open", async ({ hb, page }) => {
    await hb.open({ now: EVE });
    await page.locator("#addBtn").click();
    await page.clock.runFor(3000);
    await expect(ov(page)).toHaveCount(0);
    await page.evaluate(() => { document.querySelectorAll("dialog[open]").forEach(d => d.close()); document.activeElement.blur(); });
    await page.clock.runFor(31_000);
    await expect(ov(page)).toHaveCount(1);
  });
});

test.describe("Holiday shows", () => {
  const ov = page => page.locator(".festov"), SHOWS = ["rosh", "sukkot", "hanukkah", "tubishvat", "purim", "pesach", "atzmaut", "lagbaomer", "shavuot", "valentine", "halloween", "christmas"];

  test("Each falls on the right day", async ({ hb, page }) => {
    await hb.open();
    const on = list => page.evaluate(l => l.map(([y, m, d, h]) => festFor(new Date(y, m - 1, d, h)).map(x => x.show + (x.show === "hanukkah" ? x.n : "")).join("+")), list);
    /* day, hour: the evening before, the day itself, and nothing once it is over */
    expect(await on([[2027, 1, 22, 17], [2027, 1, 22, 18], [2027, 1, 23, 12], [2027, 1, 23, 18]])).toEqual(["", "tubishvat", "tubishvat", ""]);
    expect(await on([[2027, 3, 23, 12], [2027, 2, 21, 12], [2026, 3, 3, 12], [2027, 4, 22, 12], [2027, 5, 25, 12], [2027, 6, 11, 12]])).toEqual(["purim", "", "purim", "pesach", "lagbaomer", "shavuot"]);
    expect(await on([[2027, 10, 1, 19], [2027, 10, 3, 12], [2027, 10, 11, 12], [2027, 10, 16, 12]])).toEqual(["rosh", "rosh", "", "sukkot"]);
    expect(await on([[2026, 12, 4, 19], [2026, 12, 12, 12], [2026, 12, 12, 19], [2027, 12, 25, 12], [2027, 12, 31, 19]])).toEqual(["hanukkah1", "hanukkah8", "", "hanukkah1+christmas", "hanukkah8+newyear"]);
    /* Independence Day as kept in Israel: 2024 moved from Monday, 2025 from Saturday, 2026 on Wednesday, 2028 from Monday */
    expect(await on([[2024, 5, 14, 12], [2024, 5, 13, 12], [2025, 5, 1, 12], [2025, 5, 3, 12], [2026, 4, 22, 12], [2027, 5, 12, 12], [2028, 5, 2, 12]])).toEqual(["atzmaut", "", "atzmaut", "", "atzmaut", "atzmaut", "atzmaut"]);
    expect(await on([[2027, 2, 14, 12], [2027, 10, 31, 12], [2026, 9, 21, 12]])).toEqual(["valentine", "halloween", ""]);
  });

  test("Every show plays from Settings, on a phone and on a PC, and ends by itself", async ({ hb, page }) => {
    await hb.open();
    for (const size of [{ width: 390, height: 700 }, { width: 1600, height: 900 }]) {
      await page.setViewportSize(size);
      for (const s of SHOWS) {
        await page.evaluate(x => festPlay(x, 8), s);
        await page.clock.runFor(1500);
        await expect(ov(page)).toHaveCount(1);
        await page.evaluate(() => document.querySelector(".festov").click());
        await page.clock.runFor(500);
        await expect(ov(page)).toHaveCount(0);
      }
    }
    await page.locator("#setBtn").click();
    await page.locator("#secCal > summary").click();
    await page.locator("#festPick").selectOption("purim");
    await page.locator("#festTry").click();
    await expect(ov(page)).toHaveAttribute("aria-label", "Purim");
    await page.clock.runFor(11_000);
    await expect(ov(page)).toHaveCount(0);
  });

  test("Two holidays on one day: the second waits for the next opening", async ({ hb, page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await hb.open({ now: "2027-12-25T10:00:00Z" });
    await page.clock.runFor(2000);
    await expect(ov(page)).toHaveAttribute("aria-label", "Hanukkah, night 1");
    await page.clock.runFor(60_000);
    await expect(ov(page)).toHaveCount(0);
    await page.reload();
    await page.clock.runFor(2000);
    await expect(ov(page)).toHaveAttribute("aria-label", "Christmas");
    await page.clock.runFor(12_000);
    await page.reload();
    await page.clock.runFor(3000);
    await expect(ov(page)).toHaveCount(0);
  });
});
