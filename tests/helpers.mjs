/* Opens Hitbox in a sealed browser: a fixed clock, a seeded log, and no request leaves the machine.
   Every test also fails on any page error (uncaught error or rejected promise). */
import { test as base, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

export { expect };
export const NOW = "2026-12-15T12:00:00Z";
export const PSN = "https://psn.test";
const ART = "https://hitbox-art.maximn93.workers.dev";
const versionOf = file => readFileSync(new URL("../worker/" + file, import.meta.url), "utf8").match(/^const WORKER_VERSION = "([\d.]+)"/m)[1];
const ART_VERSION = versionOf("hitbox-art-worker.js"), PSN_VERSION = versionOf("hitbox-psn-worker.js");

export const game = (id, status, more) => ({ id, name: id, status, addedAt: 1, igdbTried: 1, ...more });
export const session = (id, gameId, date, mins, more) => ({ id, gameId, date, mins, src: "manual", createdAt: 1, ...more });
/* a finished session as the hitbox-psn service sends it */
export const played = (id, title, start, mins, platform = "PS5") => ({
  id, title, platform, start, end: new Date(Date.parse(start) + mins * 60e3).toISOString(), secs: mins * 60,
  ...(platform === "PC" ? { exe: title.replace(/\W/g, "") + ".exe" } : { npTitleId: "T-" + title })
});

/* answers in the same shape as worker/hitbox-art-worker.js */
function artAnswer(url, over) {
  const card = { id: 901, name: "Mock Quest", year: 2027, released: "2027-02-03", cover: "", platforms: "PC, PS5", genres: ["RPG"], themes: [], rating: 88, votes: 40, hype: 12, summary: "A mock.", steam: "" };
  const routes = {
    "/version": { version: ART_VERSION, selfUpdate: true },
    "/ttb": { times: {}, wait: 0 },
    "/discover": { results: [card], more: false },
    "/search": { results: [card] },
    "/games": { results: [] },
    "/news": { results: [{ source: "IGN", title: "Mock Quest gets a date", url: "https://news.test/1", date: Date.parse(NOW) - 36e5, img: "", summary: "News." }], at: Date.parse(NOW) },
    "/trailers": { results: [{ ...card, videos: [{ vid: 5, id: "abcdefghijk", name: "Trailer" }] }] },
    "/vdates": { dates: { abcdefghijk: "2026-12-12" } },
    "/art": { cover: "", artworks: [], screenshots: [], grids: [] },
    "/game": { ...card, banner: "", screenshots: [], videos: [], similar: [], releases: [], companies: [], links: [] },
    ...over
  };
  return routes[url.pathname];
}

export const test = base.extend({
  /* open({ games, sessions, storage, art }) → hb, with hb.service holding what the PS5/PC service answers */
  hb: async ({ page, context }, use) => {
    const errors = [], unknown = [], service = { sessions: [], now: null, pcNow: null }, sony = { pasted: [], error: "", answer: { ok: true, connected: true } };
    let artOver = {};
    page.on("pageerror", e => errors.push(String(e.stack || e)));
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.hostname === "localhost") return route.continue();
      const json = body => route.fulfill({ json: body, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
      if (url.origin === ART && url.pathname !== "/img") {
        const a = artAnswer(url, artOver);
        if (!a) unknown.push(url.href);
        return a ? json(a) : route.abort();
      }
      if (url.origin === PSN) {
        if (url.pathname === "/sessions") return json({ ...service, owner: true });
        if (url.pathname === "/pcconfig") return json({ ignore: [] });
        if (url.pathname === "/spaces") return json({ requests: [], spaces: [] });
        if (url.pathname === "/version") return json({ version: PSN_VERSION, selfUpdate: true });
        /* what Sony says to a pasted code: hb.sony.answer, or an error to refuse it */
        if (url.pathname === "/npsso") {
          if (route.request().method() === "POST") sony.pasted.push(route.request().postDataJSON().npsso);
          return route.fulfill({ status: sony.error ? 400 : 200, json: sony.error ? { error: sony.error } : sony.answer, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
        }
        unknown.push(url.href);
      }
      return route.abort(); /* fonts, Firebase, pictures: Hitbox has to work without them */
    });

    const hb = {
      page, service, sony,
      async open({ games = [], sessions = [], storage = {}, art = {}, now = NOW } = {}) {
        artOver = art;
        await page.clock.install({ time: new Date(now) });
        const seed = { "hb-games": games, "hb-sessions": sessions, "hb-psn": { url: PSN, key: "test" }, "hb-welcomed": 1, ...storage };
        /* only once, so a reload keeps what the app saved */
        await page.addInitScript(s => {
          if (sessionStorage.getItem("test-seeded")) return;
          sessionStorage.setItem("test-seeded", "1");
          for (const k in s) localStorage.setItem(k, typeof s[k] === "string" ? s[k] : JSON.stringify(s[k]));
        }, seed);
        await page.goto("/index.html");
      },
      /* run the timers the app starts on load (welcome, version check, time to beat, first PS5/PC pull) */
      async settle() { await page.clock.runFor(10_000); await page.waitForLoadState("networkidle"); },
      tab: name => page.locator(`.tabs [data-tab="${name}"]`).click(),
      saved: key => page.evaluate(k => JSON.parse(localStorage.getItem(k) || "null"), key),
      games: () => hb.saved("hb-games"),
      sessions: () => hb.saved("hb-sessions"),
      status: async id => (await hb.games()).find(g => g.id === id)?.status,
      /* Settings > Get sessions now */
      async pull() {
        await page.locator("#setBtn").click();
        const sec = page.locator("#secTrack");
        if (!(await sec.evaluate(d => d.open))) await sec.locator("summary").first().click();
        const answered = page.waitForResponse(r => r.url().startsWith(PSN + "/sessions"));
        await page.locator("#psnNow").click();
        await answered;
        await expect.poll(() => page.evaluate(() => psnState.busy)).toBe(false);
        expect(await page.evaluate(() => psnState.err)).toBe("");
      },
      async openDay(date) {
        await hb.tab("cal");
        await page.locator(`#calGrid [data-d="${date}"]`).click();
      },
      async deleteSession(date, id) {
        await hb.openDay(date);
        await page.locator(`#dayList [data-sess="${id}"] .num`).click();
        await page.locator("#lgDel").click();
        await expect(page.locator("#dlgLog")).toBeHidden();
      },
      async menu(name) {
        await hb.tab("library");
        await page.locator(`#libList .tilebtn[data-game="${name}"]`).first().click({ button: "right" });
        await expect(page.locator("#dlgAct")).toBeVisible();
      },
      async removeGame(id) {
        await hb.menu(id);
        await page.locator("#acRm").click();
        await page.locator("#acRm").click();
        await expect.poll(() => hb.status(id)).toBeUndefined();
      }
    };
    await use(hb);
    expect(errors, "page errors").toEqual([]);
    expect(unknown, "service routes without a mock").toEqual([]);
  }
});

/* A rule the app breaks today. Passes while the bug is there and fails once it's fixed:
   then replace knownBug("…", check) with a plain check. */
export async function knownBug(what, check) {
  test.info().annotations.push({ type: "known bug", description: what });
  let broken = false;
  try { await check(); } catch { broken = true; }
  if (!broken) throw new Error(`Fixed, so turn this into a normal check: ${what}`);
}
