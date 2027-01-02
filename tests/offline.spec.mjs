/* Hitbox without internet: the service worker is on here (app.spec.mjs blocks it), and "offline" cuts the page and the worker off */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { test, expect, game, session } from "./helpers.mjs";

test.use({ serviceWorkers: "allow" });
const TODAY = "2026-12-15";
const PNG = readFileSync(new URL("../favicon-32.png", import.meta.url));
const COVER = "https://images.igdb.com/igdb/image/upload/t_cover_big/abc1.jpg";
const LOG = {
  games: [game("Alpha", "playing", { startedAt: "2026-12-01", igdbId: 11, cover: COVER }), game("Bravo", "finished", { finishedAt: "2026-12-05", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/5/library_600x900_2x.jpg" })],
  sessions: [session("s1", "Alpha", TODAY, 108, { start: "09:00" })]
};
/* stands in for Firebase: signed in, with an on-device copy that is empty, and an account that answers only online */
const FAKE_FIREBASE = `
window.firebase = window.firebase || { apps: [], initializeApp() { this.apps.push(1); } };
if (!firebase.firestore) {
  const never = new Promise(() => {}), stored = () => JSON.parse(localStorage.getItem("fake-account") || "{}");
  const snap = list => ({ size: list.length, metadata: { fromCache: false }, docs: list.map(x => ({ id: x.id, data: () => ({ ...x }), get: () => null, metadata: { hasPendingWrites: false } })), docChanges: () => [1] });
  let local = {};
  const ref = path => ({
    collection: n => ref(path.concat(n)), doc: n => ref(path.concat(n)), limit: () => ref(path), where: () => ({ onSnapshot: () => () => {} }), path,
    set: () => Promise.resolve(), delete: () => Promise.resolve(),
    get(o) {
      const n = path[path.length - 1];
      if (path.length !== 3) return never;
      if (o && o.source === "cache") return Promise.resolve(snap(local[n] || []));
      if (!navigator.onLine) return Promise.reject({ code: "unavailable" });
      local[n] = stored()[n] || []; return Promise.resolve(snap(local[n]));
    },
    onSnapshot(a, b) { const n = path[path.length - 1], cb = typeof a === "function" ? a : b; if (path.length === 3) setTimeout(() => cb(snap(local[n] || []))); return () => {}; }
  });
  firebase.firestore = () => ({ collection: n => ref([n]), enablePersistence: () => Promise.resolve(),
    batch: () => { const w = []; return { set: (r, d) => w.push([r.path, d]), delete() {}, commit() { window.sent = (window.sent || []).concat(w.map(x => x[0].slice(2).join("/"))); return Promise.resolve(); } }; } });
  firebase.firestore.FieldValue = { serverTimestamp: () => 0, arrayUnion: () => 0, arrayRemove: () => 0 };
  firebase.firestore.Timestamp = { fromMillis: () => 0 };
  firebase.auth = () => ({ currentUser: { uid: "me" }, getRedirectResult: () => Promise.resolve(), onAuthStateChanged: f => setTimeout(() => f({ uid: "me", email: "me@example.test" })) });
}`;

/* pictures and fonts answer online; Firebase only when a test wants it */
async function outside(context, firebase) {
  const cors = { "access-control-allow-origin": "*" };
  await context.route(/images\.igdb\.com|steamstatic\.com/, r => r.fulfill({ body: PNG, contentType: "image/png" }));
  await context.route(/fonts\.googleapis\.com/, r => r.fulfill({ body: "@font-face{font-family:Oswald;src:url(https://fonts.gstatic.com/s/o.woff2)}", contentType: "text/css", headers: cors }));
  await context.route(/fonts\.gstatic\.com/, r => r.fulfill({ body: "font", contentType: "font/woff2", headers: cors }));
  if (firebase) await context.route(/www\.gstatic\.com\/firebasejs/, r => r.fulfill({ body: FAKE_FIREBASE, contentType: "text/javascript", headers: cors }));
}
async function goOffline(context) {
  await context.setOffline(true);
  await context.route("**/*", r => r.abort("internetdisconnected"));
}
const kept = (page, name) => page.evaluate(async n => (await (await caches.open(n)).keys()).map(r => r.url), name);

test("Opens, shows every tab and keeps what you log", async ({ hb, page, context }) => {
  await outside(context);
  await hb.open(LOG);
  await hb.settle();
  /* both posters, whatever size was on screen, and the fonts behind the stylesheet */
  await expect.poll(async () => (await kept(page, "hitbox-mine")).length).toBe(2);
  await expect.poll(() => kept(page, "hitbox-assets")).toContain("https://fonts.gstatic.com/s/o.woff2");
  await page.evaluate(() => caches.delete("hitbox-covers"));

  await goOffline(context);
  await page.reload();
  await expect(page.locator("#toast")).toContainText("You're offline");
  await hb.tab("library");
  const poster = page.locator('#libList [data-game="Alpha"] img').first();
  await expect.poll(() => poster.evaluate(i => i.complete && i.naturalWidth)).toBeTruthy();
  await hb.settle();
  for (const t of ["cal", "friends", "stats", "discover", "library"]) { await hb.tab(t); await expect(page.locator("#view-" + t)).toBeVisible(); }
  /* no alarm about the PS5 service or the sync light: nothing is wrong with them */
  await expect(page.locator("#svcBar")).toBeHidden();
  await expect(page.locator("#syncDot")).toHaveAttribute("title", /You're offline/);

  await page.evaluate(() => put("sessions", { id: "off1", gameId: "Alpha", date: "2026-12-14", mins: 65, src: "manual", createdAt: 2 }));
  await page.reload();
  await hb.openDay("2026-12-14");
  await expect(page.locator("#dayList")).toContainText("1h 5m");
});

test("A game added by name offline gets its poster once the internet is back", async ({ hb, page, context }) => {
  await outside(context);
  await hb.open({ ...LOG, art: { "/search": { results: [{ id: 77, name: "Delta", year: 2020, released: "2020-01-01", cover: COVER, platforms: "PC", steam: "" }] } } });
  await hb.settle();
  await context.setOffline(true);
  await page.evaluate(() => put("games", { id: "Delta", name: "Delta", status: "backlog", addedAt: Date.now() }));
  await page.evaluate(() => igdbCovers());
  await page.clock.runFor(12_000);
  const delta = async () => (await hb.games()).find(g => g.id === "Delta");
  expect((await delta()).igdbTried).toBeUndefined();
  await context.setOffline(false);
  await expect.poll(async () => { await page.clock.runFor(3000); return (await delta()).igdbId; }).toBe(77);
});

test("A connection that never answers still opens the app", async ({ page, context }) => {
  await context.route(/^https:/, r => r.abort());
  let hang = false;
  const server = createServer((req, res) => {
    if (hang) return;
    const f = req.url === "/" ? "/index.html" : req.url.split("?")[0], type = { html: "text/html", js: "text/javascript", png: "image/png" }[f.split(".").pop()] || "application/json";
    try { const b = readFileSync(new URL(".." + f, import.meta.url)); res.writeHead(200, { "content-type": type }); res.end(b); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, r));
  try {
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    hang = true;
    await page.reload({ waitUntil: "commit", timeout: 10_000 });
    await expect(page.locator("#view-library")).toBeVisible();
  } finally { server.closeAllConnections(); server.close(); }
});

test("Signed in with Firebase's own copy gone: the log stays, and offline changes go up later", async ({ hb, page, context }) => {
  await outside(context, true);
  await hb.open({ ...LOG, storage: { "hb-owner": "me", "fake-account": LOG } });
  await hb.settle();
  await expect.poll(() => page.evaluate(() => !!cloud)).toBe(true);
  await expect.poll(async () => (await kept(page, "hitbox-assets")).filter(u => u.includes("firebasejs")).length).toBe(3);

  await context.setOffline(true);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!authUser)).toBe(true);
  await hb.settle();
  expect((await hb.games()).length).toBe(2);
  expect((await hb.sessions()).length).toBe(1);
  await page.evaluate(() => put("sessions", { id: "off2", gameId: "Alpha", date: "2026-12-13", mins: 30, src: "manual", createdAt: 2 }));

  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => window.sent || [])).toContain("sessions/off2");
});
