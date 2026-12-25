/* The PS5 and PC service with a pretend Sony and a pretend store: connecting and renewing PlayStation. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const code = readFileSync(new URL("../worker/hitbox-psn-worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))).default;
const OLD = "o".repeat(64), NEW = "n".repeat(64), BAD = "b".repeat(64), DAY = 864e5;

/* good: the codes Sony accepts; refresh: whether it still renews the sign-in in use */
function setup({ good = [NEW], refresh = true, store = {}, env = {}, presence = 200 } = {}) {
  const kv = new Map(Object.entries(store).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const sony = { good, refresh, presence, used: [] };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = async (u, o = {}) => {
    const url = new URL(u);
    if (url.pathname.endsWith("/oauth/authorize")) {
      const n = o.headers.cookie.replace("npsso=", ""); sony.used.push(n);
      return new Response(null, { status: 302, headers: { location: sony.good.includes(n) ? "app://redirect?code=c-" + n[0] : "https://sony.test/login" } });
    }
    if (url.pathname.endsWith("/oauth/token")) {
      if (o.body.get("grant_type") === "refresh_token") return sony.refresh ? reply({ access_token: "A2", expires_in: 3600, refresh_token: o.body.get("refresh_token") }) : reply({}, 400);
      return reply({ access_token: "A", expires_in: 3600, refresh_token: "R-" + o.body.get("code"), refresh_token_expires_in: 10 * 86400 });
    }
    if (url.pathname.endsWith("/accounts/me")) return reply({ accountId: "42" });
    if (url.pathname.endsWith("/basicPresences")) return reply({ basicPresence: {} }, sony.presence);
    throw new Error("unexpected request: " + url);
  };
  const e = { KEY: "mine", ...env, PSN: {
    get: async (k, type) => { const v = kv.get(k) ?? null; return v && type === "json" ? JSON.parse(v) : v; },
    put: async (k, v) => void kv.set(k, v), delete: async k => void kv.delete(k) } };
  return {
    kv, sony, json: k => JSON.parse(kv.get(k) || "null"),
    async call(path, body, key = "mine") {
      const r = await worker.fetch(new Request("https://psn.test" + path, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + key }, body: body && JSON.stringify(body) }), e);
      return { status: r.status, ...(await r.json()) };
    },
    async minute() { const wait = []; await worker.scheduled({}, e, { waitUntil: p => wait.push(p) }); await Promise.all(wait); }
  };
}
const inUse = (ends = Date.now() + 5 * DAY, accessEnds = Date.now() + 36e5) => ({ access: "A0", accessEnds, refresh: "R0", refreshEnds: ends, accountId: "42" });

test("The owner renews by pasting Sony's whole page", async () => {
  const s = setup({ store: { auth: inUse(), status: { error: "npsso refused (302)" } }, env: { NPSSO: OLD } });
  const r = await s.call("/npsso", { npsso: `{"npsso":"${NEW}"}` });
  assert.equal(r.status, 200);
  assert.ok(Date.parse(r.refreshEnds) > Date.now() + 59 * DAY);
  assert.equal(s.kv.get("npsso"), NEW);
  const after = await s.call("/sessions");
  assert.deepEqual([after.error, after.ps5, after.refreshEnds], ["", true, r.refreshEnds]);
  assert.ok(!JSON.stringify([r, after]).includes(NEW), "the code is never sent back");
});
test("It says when the code is the one already in use", async () => {
  const s = setup({ good: [OLD, NEW], store: { auth: inUse() }, env: { NPSSO: OLD } });
  assert.equal((await s.call("/npsso", { npsso: OLD })).same, true);
  assert.equal((await s.call("/npsso", { npsso: NEW })).same, false);
  assert.equal((await s.call("/npsso", { npsso: NEW })).same, true);
  assert.ok(Date.now() - Date.parse((await s.call("/sessions")).renewedAt) < 60e3);
});
test("A refused code leaves the working sign-in alone", async () => {
  for (const o of [{ paste: BAD }, { paste: "hello" }, { paste: "" }, { paste: NEW, presence: 500 }]) {
    const auth = inUse(), s = setup({ store: { auth, npsso: OLD }, presence: o.presence });
    assert.equal((await s.call("/npsso", { npsso: o.paste })).status, 400);
    assert.deepEqual(s.json("auth"), auth);
    assert.equal(s.kv.get("npsso"), OLD);
  }
});
test("Tracking works from the pasted code alone, and falls back to the NPSSO secret", async () => {
  const a = setup({ store: { npsso: NEW } }); await a.minute();
  assert.equal(a.json("auth").accountId, "42");
  const b = setup({ good: [OLD], store: { npsso: BAD }, env: { NPSSO: OLD } }); await b.minute();
  assert.deepEqual(b.sony.used, [BAD, OLD]);
  assert.equal(b.json("status"), null);
  const c = setup({ good: [], store: { npsso: BAD } }); await c.minute();
  assert.match(c.json("status").error, /npsso refused/);
  const d = setup(); await d.minute();
  assert.equal(d.kv.size, 0);
});
test("The end date is the pasted code's, not the 10 days Sony gives each refresh token", async () => {
  const days = r => Math.round((Date.parse(r.refreshEnds) - Date.now()) / DAY);
  const s = setup({ store: { auth: inUse(), npsso: OLD } });
  /* Sony's page says how long the code has left; without that, 60 days */
  assert.equal(days(await s.call("/npsso", { npsso: `{"npsso":"${NEW}","expires_in":${50 * 86400}}` })), 50);
  /* the same code again doesn't get younger, whatever comes with it */
  assert.equal(days(await s.call("/npsso", { npsso: NEW })), 50);
  /* an hourly refresh, or signing in again with it, leaves the date alone */
  for (const refresh of [true, false]) {
    s.sony.refresh = refresh; s.kv.set("auth", JSON.stringify({ ...s.json("auth"), accessEnds: 1 })); await s.minute();
    assert.equal(days(await s.call("/sessions")), 50);
  }
  /* a sign-in from before the service kept the date: 60 days from when the code was accepted */
  const b = setup({ store: { auth: { ...inUse(), npssoUsed: Date.now() - 5 * DAY }, npsso: OLD } });
  assert.equal(days(await b.call("/sessions")), 55);
  /* running on the older secret because the pasted code died: go by the token, so Hitbox warns */
  const c = setup({ good: [OLD], refresh: false, store: { auth: { ...inUse(), accessEnds: 1, npssoUsed: Date.now() - 5 * DAY }, npsso: BAD }, env: { NPSSO: OLD } });
  await c.minute();
  assert.equal(days(await c.call("/sessions")), 10);
});
test("A friend connects and disconnects without touching the owner's sign-in", async () => {
  const auth = inUse(), s = setup({ store: { auth, npsso: OLD, "key:pal": { sp: "p1" } } });
  assert.equal((await s.call("/npsso", { npsso: NEW }, "pal")).connected, true);
  assert.equal(s.kv.get("s:p1:npsso"), NEW);
  assert.deepEqual(s.json("ps5spaces"), ["p1"]);
  assert.equal((await s.call("/npsso", { npsso: "" }, "pal")).connected, false);
  assert.equal(s.kv.get("s:p1:npsso"), undefined);
  assert.deepEqual(s.json("ps5spaces"), []);
  assert.deepEqual([s.json("auth"), s.kv.get("npsso")], [auth, OLD]);
});
test("The file passes the installed copy's own update check", () => {
  const must = code.match(/^const MUST_HAVE = (\[.*\]);$/m)[1], mark = code.match(/^const END_MARK = "(.*)";$/m)[1];
  assert.ok(new Function("return " + must)().every(re => re.test(code)) && code.trimEnd().endsWith(mark));
});
