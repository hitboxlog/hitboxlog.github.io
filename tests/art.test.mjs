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
