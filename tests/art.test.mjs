/* The poster service's trailer dates, with a pretend YouTube. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const code = readFileSync(new URL("../worker/hitbox-art-worker.js", import.meta.url), "utf8");
const { default: worker } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));

async function ask(ids, youtube) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, o) => {
    const what = url.match(/^https:\/\/www\.youtube\.com\/youtubei\/v1\/(\w+)/)[1], id = JSON.parse(o.body).videoId;
    calls.push(what + " " + id);
    const a = youtube(what, id);
    return a == null ? new Response("no", { status: 429 }) : new Response(JSON.stringify(a));
  };
  try {
    const r = await worker.fetch(new Request("https://art.test/vdates?ids=" + ids), {});
    return { calls, status: r.status, ...(await r.json()) };
  } finally { globalThis.fetch = real; }
}
const player = d => ({ microformat: { playerMicroformatRenderer: { publishDate: d } } });
const next = t => ({ contents: [{ videoPrimaryInfoRenderer: { dateText: { simpleText: t } } }] });

test("/vdates: the publish day, from the player", async () => {
  const r = await ask("KdKa-Pw_rzM", () => player("2026-12-16T13:00:07-08:00"));
  assert.deepEqual(r.dates, { "KdKa-Pw_rzM": "2026-12-16" });
  assert.equal(r.calls.length, 1);
});
test("/vdates: the text under the video when the player has no date", async () => {
  const r = await ask("aaaaaaaaaaa,bbbbbbbbbbb", (w, id) => w === "player" ? {} : next(id[0] === "a" ? "Premiered Dec 6, 2026" : "May 30, 2025"));
  assert.deepEqual(r.dates, { aaaaaaaaaaa: "2026-12-06", bbbbbbbbbbb: "2025-05-30" });
});
test("/vdates: no date is empty, no answer is left out to ask again", async () => {
  const r = await ask("aaaaaaaaaaa,bbbbbbbbbbb", (w, id) => id[0] === "a" ? {} : null);
  assert.equal(r.status, 200);
  assert.deepEqual(r.dates, { aaaaaaaaaaa: "" });
});
test("/vdates: bad ids are dropped and 20 videos stay under 50 calls", async () => {
  const many = Array.from({ length: 30 }, (_, i) => "video_id_" + i).join(",");
  const r = await ask("x,a%22b%22cdefgh," + many, () => ({}));
  assert.equal(Object.keys(r.dates).length, 20);
  assert.ok(r.calls.length <= 40);
});

/* a pretend Twitch, IGDB and YouTube. uploads: [channel's playlist, title, when, video id] */
async function trailers({ uploads = [], games = [], popular = [], fresh = [], down = "" }) {
  const real = globalThis.fetch, asked = []; let calls = 0;
  globalThis.fetch = async (url, o) => {
    const u = String(url), ok = a => new Response(JSON.stringify(a)); calls++;
    if (down && u.includes(down)) return new Response("no", { status: 500 });
    if (u.includes("id.twitch.tv")) return ok({ access_token: "t", expires_in: 9999 });
    if (u.endsWith("/v4/game_videos")) return ok(fresh.map(g => ({ id: g.videos[0].id, game: g })));
    if (u.endsWith("/v4/games")) {
      if (/slug = \(/.test(o.body)) { const w = [...o.body.matchAll(/"([^"]+)"/g)].map(m => m[1]); asked.push(...w); return ok(games.filter(g => w.includes(g.slug))); }
      if (/where id = \(/.test(o.body)) { const w = o.body.match(/id = \(([\d,]+)/)[1].split(",").map(Number); return ok(games.filter(g => w.includes(g.id))); }
      return ok(popular);
    }
    if (u.includes("/browse")) {
      const b = JSON.parse(o.body), page2 = !!b.continuation;
      const items = uploads.filter(x => page2 ? x[0] === "page2" : x[0] === b.browseId).map(([, title, when, id]) => ({ lockupViewModel: { contentId: id, metadata: { lockupMetadataViewModel: { title: { content: title }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: "9K views" } }, { text: { content: when } }] }] } } } } } }));
      if (!page2) items.push({ continuationItemViewModel: { continuationCommand: { innertubeCommand: { continuationCommand: { token: "more" } } } } });
      return ok({ contents: items });
    }
    return ok(player("2026-12-30T09:00:00-08:00"));
  };
  try { const r = await (await worker.fetch(new Request("https://art.test/trailers"), {})).json(); return { ...r, calls, asked }; }
  finally { globalThis.fetch = real; }
}
const GT = "VLUUJx5KP-pCUmL9eZUv-mIcNw", PS = "VLUU-2Y8dQb0S6DtpxNgAKoJKA", later = 4102444800;
const G = (id, slug, x = {}) => ({ id, slug, name: slug, first_release_date: later, ...x });

test("/trailers: a less followed game with a fresh IGDB video joins the popular ones, with its date", async () => {
  const g = (id, vid) => G(id, "g" + id, { videos: [{ id: vid, video_id: "video_id_" + vid, name: "T" }] });
  const set = { popular: [g(1, 10)], fresh: [g(2, 20), g(1, 10)] }, r = await trailers(set);
  assert.deepEqual(r.results.map(x => x.id), [2, 1]);
  assert.equal(r.results[0].videos[0].date, "2026-12-30");
  assert.deepEqual((await trailers({ ...set, down: "game_videos" })).results.map(x => x.id), [1]);
  assert.deepEqual((await trailers({ ...set, down: "youtube" })).results.map(x => x.id), [2, 1]);
});
test("/trailers: YouTube titles find their upcoming game", async () => {
  const r = await trailers({
    games: [G(1, "ace-combat-8-wing-of-theve"), G(2, "star-wars-knights-of-the-old-republic-remake"), G(3, "gungrave-gore"), G(4, "ratchet-clank-two"), G(5, "babel", { first_release_date: 1 }), G(6, "babel--1", { cover: 1, hypes: 2 }), G(9, "babel--2", { cover: 1 }), G(10, "jumanji"), G(7, "tainted-grail-a-king-foretold"), G(8, "midgardr", { cover: 1 })],
    uploads: [
      [PS, "Ace Combat 8: Wing of Theve - Demo Trailer | PS5 Games", "2 weeks ago", "video_aaaa1"],
      [PS, "STAR WARS: Knights of the Old Republic Remake™ – Announcement Trailer – Nintendo Switch 2", "10 days ago", "video_aaaa2"],
      [PS, "Gungrave G.O.R.E - Release Date Trailer | PS5 Games", "1 day ago", "video_aaaa3"],
      [PS, "Official Story Trailer | Ratchet & Clank Two", "5 hours ago", "video_aaaa4"],
      [PS, "Jumanji: Open World - Final Trailer | PlayStation", "2 weeks ago", "video_aaaa6"],
      [GT, "Babel - Official Gameplay Teaser Trailer", "2 days ago", "video_aaaa5"],
      [GT, "Tainted Grail A King Foretold Announcement Trailer", "3 days ago", "video_aaaa7"],
      ["page2", "Midgardr - Official Release Date Trailer", "9 days ago", "video_aaaa8"]
    ]
  });
  assert.deepEqual(Object.fromEntries(r.results.map(g => [g.id, g.videos[0].name])), { 1: "Demo Trailer", 2: "Announcement Trailer", 3: "Release Date Trailer", 4: "Story Trailer", 6: "Gameplay Teaser Trailer", 7: "Announcement Trailer", 8: "Release Date Trailer" });
  assert.equal(r.results[0].id, 4);
  assert.ok(r.results.every(g => g.videos[0].vid > 1e10 && g.videos[0].near));
});
test("/trailers: a shared name goes to the followed game, whatever number IGDB gave it", async () => {
  const big = G(2, "exodus--5", { cover: 1, hypes: 171, videos: [{ id: 5, video_id: "video_cccc2", name: "T" }] });
  const r = await trailers({ popular: [big], games: [G(1, "exodus", { cover: 1 }), big], uploads: [[PS, "Exodus - Cinematic Trailer | PS5 Games", "1 day ago", "video_cccc1"]] });
  assert.deepEqual(r.results.map(g => [g.id, g.videos.length]), [[2, 2]]);
});
test("/trailers: games already out, clips and repeats stay away", async () => {
  const r = await trailers({
    games: [G(1, "fortnite", { first_release_date: 1 }), G(2, "fortnite-doomsday-show", { first_release_date: 1 }), G(3, "armatus", { cover: 1, videos: [{ id: 5, video_id: "video_bbbb3", name: "T" }] })],
    uploads: [[PS, "Fortnite - Winterfest Trailer | PS5 Games", "1 day ago", "video_bbbb1"], [PS, "Armatus gameplay clip #PS5 trailer", "1 day ago", "video_bbbb2"],
      [PS, "Armatus - Launch Trailer | PS5 Games", "3 days ago", "video_bbbb3"], [GT, "Armatus - Official Launch Trailer", "2 days ago", "video_bbbb4"]]
  });
  assert.deepEqual(r.results.map(g => [g.id, g.videos.map(v => v.id)]), [[3, ["video_bbbb4", "video_bbbb3"]]]);
});
test("/trailers: a full day stays under Cloudflare's 50 calls", async () => {
  const many = Array.from({ length: 100 }, (_, i) => i), name = i => "Some Long Game Name " + i;
  const r = await trailers({
    games: many.map(i => G(i + 1, slugOf(name(i)))), uploads: [GT, PS, "page2"].flatMap((c, k) => many.map(i => [c, name(i) + ": Part - Official Trailer " + k + " | PS5 Games", i % 20 + 1 + " days ago", "video_" + k + "_" + i])),
    fresh: many.slice(0, 30).map(i => G(900 + i, "x" + i, { videos: [{ id: i + 1, video_id: "igdb_vid_" + i, name: "T" }] }))
  });
  assert.ok(r.results.length >= 100 && r.calls < 50, r.calls + " calls");
});
function slugOf(s) { return s.toLowerCase().replace(/ /g, "-"); }
