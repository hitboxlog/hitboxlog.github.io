/* Hitbox PS5 + PC service ("hitbox-psn").
   PC: the Windows tracker (tracker/hitbox-tracker.ps1) posts finished PC sessions to /push; Hitbox keeps a
   "not a game" list at /pcconfig that the tracker reads.
   Every minute (cron) it asks Sony what your PS5/PS4 is playing. When a game appears a session starts;
   when it disappears the session ends and is kept. Hitbox reads the finished sessions from /sessions.

   Cloudflare setup (dashboard):
   - KV namespace bound as PSN
   - Secret: KEY (any long random text; paste the same text into Hitbox)
   - The Sony sign-in (the page https://ca.account.sony.com/api/v1/ssocookie while signed in at playstation.com) is
     pasted in Hitbox and kept in the PSN store. The older NPSSO secret still works as a fallback.
   - Cron trigger: * * * * *
   For self-updating (optional, then you never paste code again):
   - CF_TOKEN   Secret: a Cloudflare API token made from the "Edit Cloudflare Workers" template
   - CF_ACCOUNT Text: your Cloudflare account ID
   - SCRIPT_NAME Text, only if this Worker isn't called hitbox-psn
   Every change to this file must bump WORKER_VERSION (and PSN_WANT in index.html).
   Friends: they ask in Hitbox (/request) and you approve them in your Settings (/spaces); each gets their own space
   and key. Their sessions, PC list and (if they connect it) PlayStation sign-in are kept apart from yours under "s:<id>:".
   Writes to KV only when something changes (start, end, a 5-minute "still playing" mark, a token refresh),
   so it stays inside the free plan. */

const SERVICE = "hitbox-psn";
const WORKER_VERSION = "2026.12.25.5";
const CODE_URL = "https://hitboxlog.github.io/worker/hitbox-psn-worker.js";
const ORIGINS = ["https://hitboxlog.github.io", "http://localhost:8790"];
const CLIENT_ID = "09515159-7237-4370-9b40-3806e67c0891";
const BASIC_AUTH = "Basic MDk1MTUxNTktNzIzNy00MzcwLTliNDAtMzgwNmU2N2MwODkxOnVjUGprYTV0bnRCMktxc1A=";
const SCOPE = "psn:mobile.v2.core psn:clientapp";
const REDIRECT_URI = "com.scee.psxandroid.scecompcall://redirect";
const AUTHORIZE_URL = "https://ca.account.sony.com/api/authz/v3/oauth/authorize";
const TOKEN_URL = "https://ca.account.sony.com/api/authz/v3/oauth/token";
const ACCOUNT_URL = "https://dms.api.playstation.com/api/v1/devices/accounts/me";
const PRESENCE_URL = "https://m.np.playstation.com/api/userProfile/v2/internal/users";
const KEEP_DAYS = 120, MAX_SESSIONS = 1500, MARK_MS = 5 * 60e3, MIN_SECS = 120;

/* every person has a space: you (the KEY in Cloudflare) use the plain keys, invited friends "s:<id>:..." */
async function getJ(c, k, d) { const v = await c.env.PSN.get(c.p + k, "json"); return v == null ? d : v; }
function putJ(c, k, v) { return c.env.PSN.put(c.p + k, JSON.stringify(v)); }
function delK(c, k) { return c.env.PSN.delete(c.p + k); }

/* ---------- Sony sign-in ---------- */
async function tokenRequest(pairs) {
  const body = new URLSearchParams(Object.assign({}, pairs, { scope: SCOPE, token_format: "jwt" }));
  const r = await fetch(TOKEN_URL, { method: "POST", headers: { authorization: BASIC_AUTH, "content-type": "application/x-www-form-urlencoded" }, body });
  if (!r.ok) throw new Error("token " + r.status);
  const j = await r.json(); if (!j.access_token) throw new Error("token empty");
  return j;
}
async function codeFromNpsso(npsso) {
  const u = new URL(AUTHORIZE_URL);
  Object.entries({ access_type: "offline", client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: "code", scope: SCOPE }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { redirect: "manual", headers: { cookie: "npsso=" + npsso } });
  const loc = r.headers.get("location") || "";
  const m = loc.match(/[?&]code=([^&]+)/);
  if (!m) throw new Error("npsso refused (" + r.status + ")");
  return decodeURIComponent(m[1]);
}
async function withTokens(j, auth) {
  const now = Date.now();
  auth.access = j.access_token; auth.accessEnds = now + (Number(j.expires_in) || 3600) * 1000 - 60e3;
  const lasts = Number(j.refresh_token_expires_in) || 0;
  /* the same sign-in without a new end date keeps its old one, or Hitbox would warn too late */
  if (j.refresh_token && (lasts || j.refresh_token !== auth.refresh)) auth.refreshEnds = now + (lasts || 5184000) * 1000 - 3600e3;
  if (j.refresh_token) auth.refresh = j.refresh_token;
  if (!auth.accountId) {
    const a = await fetch(ACCOUNT_URL, { headers: { authorization: "Bearer " + auth.access } });
    if (a.ok) { const x = await a.json(); if (x.accountId) auth.accountId = String(x.accountId); }
  }
  auth.error = ""; return auth;
}
async function saveTokens(c, j, auth) { await withTokens(j, auth); await putJ(c, "auth", auth); return auth; }
async function tokensFromNpsso(npsso) {
  return withTokens(await tokenRequest({ code: await codeFromNpsso(npsso), grant_type: "authorization_code", redirect_uri: REDIRECT_URI }), { npssoUsed: Date.now() });
}
/* When you need to paste a new code. The refresh token is no guide: Sony gives it a short life (about 10 days) that
   starts again at each refresh. What runs out is the pasted code, about 60 days after signing in at playstation.com;
   Sony's page says how long it has left. npssoEnds 0 = unknown (running on the older secret), so go by the token. */
const CODE_MS = 60 * 864e5;
function signInEnds(auth) { return ("npssoEnds" in auth ? auth.npssoEnds : auth.npssoUsed ? auth.npssoUsed + CODE_MS : 0) || auth.refreshEnds || 0; }
async function signIn(c, force) {
  let auth = await getJ(c, "auth", {});
  const now = Date.now();
  if (!force && auth.access && auth.accessEnds > now && auth.accountId) return auth;
  if (auth.refresh && auth.refreshEnds > now) {
    try { return await saveTokens(c, await tokenRequest({ refresh_token: auth.refresh, grant_type: "refresh_token" }), auth); } catch (e) { /* fall back to the sign-in cookie */ }
  }
  if (!c.npsso) throw new Error("PlayStation not connected");
  let err;
  const was = auth;
  for (const n of new Set([c.npsso, c.npssoAlt].filter(Boolean))) {
    try {
      auth = await tokensFromNpsso(n);
      /* signing in again with the same code doesn't make it any younger */
      if (n !== c.npsso) auth.npssoEnds = 0; else if (was.npssoUsed) { auth.npssoUsed = was.npssoUsed; auth.npssoEnds = signInEnds(was); }
      await putJ(c, "auth", auth); return auth;
    } catch (e) { err = err || e; }
  }
  throw err;
}
/* a newly pasted code: Sony has to accept it before it replaces the sign-in that's in use */
async function connect(c, npsso, left) {
  const auth = await tokensFromNpsso(npsso);
  if (!auth.accountId) throw new Error("no account");
  auth.npssoEnds = auth.npssoUsed + (left > 0 && left < 400 * 86400 ? left * 1000 : CODE_MS);
  const was = npsso === c.npsso ? await getJ(c, "auth", {}) : {};
  if (was.npssoUsed) auth.npssoEnds = Math.min(auth.npssoEnds, signInEnds(was));
  const r = await askPresence(auth); if (!r.ok) throw new Error("presence " + r.status);
  await c.env.PSN.put(c.p + "npsso", npsso); await putJ(c, "auth", auth); await delK(c, "status"); return auth;
}
function askPresence(auth) {
  const u = new URL(PRESENCE_URL + "/" + auth.accountId + "/basicPresences");
  u.searchParams.set("type", "primary"); u.searchParams.set("platforms", "PS4,PS5,MOBILE_APP,PSPC"); u.searchParams.set("withOwnGameTitleInfo", "true");
  return fetch(u, { headers: { authorization: "Bearer " + auth.access } });
}
async function presence(c) {
  let auth = await signIn(c, false), r = await askPresence(auth);
  if (r.status === 401 || r.status === 403) { auth = await signIn(c, true); r = await askPresence(auth); }
  if (!r.ok) throw new Error("presence " + r.status);
  const p = ((await r.json()) || {}).basicPresence || {};
  const plat = String((p.primaryPlatformInfo || {}).platform || "").toUpperCase();
  const online = String((p.primaryPlatformInfo || {}).onlineStatus || "") === "online";
  const g = (p.gameTitleInfoList || [])[0];
  if (!online || !g || (plat !== "PS5" && plat !== "PS4")) return null;
  return { title: String(g.titleName || "").trim(), npTitleId: String(g.npTitleId || ""), platform: plat, icon: g.conceptIconUrl || "" };
}

/* ---------- The minute tick ---------- */
async function closeSession(c, cur, endMs) {
  const secs = Math.round((endMs - cur.start) / 1000);
  if (secs < MIN_SECS) return;
  const list = await getJ(c, "sessions", []);
  list.push({ id: "ps" + cur.start + "-" + (cur.npTitleId || cur.title), title: cur.title, npTitleId: cur.npTitleId, platform: cur.platform, start: new Date(cur.start).toISOString(), end: new Date(endMs).toISOString(), secs });
  const cut = Date.now() - KEEP_DAYS * 864e5;
  await putJ(c, "sessions", list.filter((s) => Date.parse(s.end) > cut).slice(-MAX_SESSIONS));
}
async function tick(c) {
  const now = Date.now();
  let seen;
  try { seen = await presence(c); }
  catch (e) {
    const st = await getJ(c, "status", {});
    if (st.error !== String(e.message)) await putJ(c, "status", { error: String(e.message), at: now });
    return;
  }
  const st = await getJ(c, "status", {}); if (st.error) await putJ(c, "status", { ok: now });
  const cur = await getJ(c, "current", null);
  const same = cur && seen && (cur.npTitleId ? cur.npTitleId === seen.npTitleId : cur.title === seen.title);
  if (same) { if (now - cur.last >= MARK_MS) { cur.last = now; await putJ(c, "current", cur); } return; }
  if (cur) {
    /* if the last check that saw it was long ago (service paused, Sony errors), end it there instead of now */
    const end = now - cur.last > MARK_MS + 2 * 60e3 ? cur.last + 60e3 : now;
    await closeSession(c, cur, end);
  }
  if (seen) await putJ(c, "current", Object.assign({}, seen, { start: now, last: now }));
  else if (cur) await delK(c, "current");
}

/* ---------- What Hitbox reads ---------- */
function cors(req) {
  const o = req.headers.get("origin") || "";
  return ORIGINS.includes(o) ? { "access-control-allow-origin": o, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS", vary: "origin" } : {};
}
function json(req, body, status) { return new Response(JSON.stringify(body), { status: status || 200, headers: Object.assign({ "content-type": "application/json", "cache-control": "no-store" }, cors(req)) }); }

function rnd(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, "0")).join(""); }
async function body(req) { try { return await req.json(); } catch (e) { return null; } }
const ROOT = (env) => ({ env, p: "" });
/* yours: the code pasted in Hitbox first, then the older NPSSO secret (if either still works, tracking goes on) */
async function ownerSpace(env) {
  const npssoAlt = env.NPSSO || "";
  return { env, p: "", sp: "", owner: true, npsso: (await env.PSN.get("npsso")) || npssoAlt, npssoAlt };
}
/* which space a key belongs to: the KEY secret is you; friends' keys are looked up */
async function spaceFor(env, key) {
  if (!key) return null;
  if (env.KEY && key === env.KEY) return ownerSpace(env);
  const m = await env.PSN.get("key:" + key, "json");
  if (!m || !m.sp) return null;
  const c = { env, p: "s:" + m.sp + ":", sp: m.sp, owner: false };
  c.npsso = (await env.PSN.get(c.p + "npsso")) || "";
  return c;
}
async function removeSpace(env, sp) {
  const list = await getJ(ROOT(env), "spaces", []), me = list.find((x) => x.sp === sp);
  if (me && me.key) await env.PSN.delete("key:" + me.key);
  const c = { env, p: "s:" + sp + ":" };
  await Promise.all(["sessions", "current", "status", "auth", "npsso", "pcnow", "pcconfig"].map((k) => delK(c, k)));
  await putJ(ROOT(env), "spaces", list.filter((x) => x.sp !== sp));
  const ps = await getJ(ROOT(env), "ps5spaces", []); if (ps.includes(sp)) await putJ(ROOT(env), "ps5spaces", ps.filter((x) => x !== sp));
}

/* ---------- Self-update ----------
   Fetch this file from Hitbox's GitHub site and, when it's newer, deploy it over itself through the Cloudflare API.
   Only you (the KEY) can start it, and it only ever installs code from CODE_URL. The upload replaces the code alone
   (Cloudflare's "content" route), so the PSN store, secrets, compatibility date and cron stay as they are; they are read
   before and after to make sure. */
let lastUpd = 0;
const verNum = (v) => String(v || "0").split(".").map(Number);
const newer = (a, b) => { const x = verNum(a), y = verNum(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
/* What a whole, real copy of this file must have. The installed version judges the next one, so keep these lines in every version. */
const MUST_HAVE = [/^const SERVICE = "hitbox-psn";$/m, /^async function selfUpdate\(/m, /^async function spaceFor\(/m, /^async function tick\(/m, /^export default \{$/m, /^ {2}async scheduled\(/m, /^ {2}async fetch\(/m];
const END_MARK = "/* end of hitbox-psn */";
const looksRight = (code) => code.length > 8000 && code.length < 1e6 && MUST_HAVE.every((re) => re.test(code)) && code.trimEnd().endsWith(END_MARK);
async function cfApi(env, path, init) {
  const r = await fetch("https://api.cloudflare.com/client/v4/accounts/" + env.CF_ACCOUNT.trim() + "/workers/scripts/" + (env.SCRIPT_NAME || SERVICE) + path,
    Object.assign({ signal: AbortSignal.timeout(20000) }, init, { headers: Object.assign({ authorization: "Bearer " + env.CF_TOKEN.trim() }, (init || {}).headers) }));
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.success) throw new Error("Cloudflare refused: " + (((j.errors || [])[0] || {}).message || "error " + r.status));
  return j.result || {};
}
const readBindings = async (env) => ((await cfApi(env, "/settings")).bindings || []).map((b) => b.type + ":" + b.name);
const readCrons = async (env) => ((await cfApi(env, "/schedules")).schedules || []).map((s) => s.cron);
async function selfUpdate(env) {
  const no = (reason, more) => Object.assign({ updated: false, version: WORKER_VERSION, reason }, more);
  if (!env.CF_TOKEN || !env.CF_ACCOUNT) return no("not set up");
  if (Date.now() - lastUpd < 60000) return no("checked just now");
  lastUpd = Date.now();
  let code, to, binds, crons;
  try {
    const r = await fetch(CODE_URL + "?t=" + Date.now(), { redirect: "manual", cf: { cacheTtl: 0 }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return no("couldn't fetch the new code");
    code = await r.text();
  } catch (e) { return no("couldn't fetch the new code"); }
  to = (code.match(/^const WORKER_VERSION = "(\d+(?:\.\d+)+)";$/m) || [])[1];
  if (!to || !looksRight(code)) return no("the new code looks wrong");
  if (!newer(to, WORKER_VERSION)) return no("already the newest", { latest: to });
  try {
    binds = await readBindings(env); crons = await readCrons(env);
    /* the wrong Worker name would put this code over another service */
    if (!binds.includes("kv_namespace:PSN") || !binds.includes("secret_text:KEY")) return no("that Cloudflare Worker doesn't look like this service");
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify({ main_module: "worker.js" })], { type: "application/json" }));
    form.append("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js");
    await cfApi(env, "/content", { method: "PUT", body: form });
  } catch (e) { return no(String(e.message)); }
  /* the new code is in: check that nothing around it changed, and put the cron back if it did */
  const done = { updated: true, from: WORKER_VERSION, to };
  try {
    const now = await readBindings(env), lost = binds.filter((b) => !now.includes(b)).map((b) => b.split(":")[1]);
    if (lost.length) done.warning = "check these in Cloudflare, they went missing: " + lost.join(", ");
    const left = await readCrons(env);
    if (crons.some((x) => !left.includes(x))) await cfApi(env, "/schedules", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify([...new Set(crons.concat(left))].map((cron) => ({ cron }))) });
  } catch (e) { done.warning = [done.warning, "couldn't confirm the settings after the update"].filter(Boolean).join("; "); }
  return done;
}

export default {
  async scheduled(event, env, ctx) {
    /* your PS5, then each friend who connected PlayStation, one after another (at most 15) */
    ctx.waitUntil((async () => {
      const me = await ownerSpace(env); if (me.npsso) await tick(me).catch(() => {});
      const ps = (await getJ(ROOT(env), "ps5spaces", [])).slice(0, 15);
      for (const sp of ps) { const c = { env, p: "s:" + sp + ":" }; c.npsso = (await env.PSN.get(c.p + "npsso")) || ""; if (c.npsso) await tick(c).catch(() => {}); }
    })());
  },
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
    const url = new URL(req.url);
    /* a friend asks for tracking: they get a key straight away, which works once you approve it in Hitbox */
    if (url.pathname === "/request" && req.method === "POST") {
      const b = await body(req), name = String((b && b.name) || "").trim().slice(0, 60) || "Someone";
      const reqs = await getJ(ROOT(env), "requests", []), spaces = await getJ(ROOT(env), "spaces", []);
      if (reqs.length >= 10 || spaces.length >= 25) return json(req, { error: "This tracking service isn't taking new people right now." }, 429);
      const rid = rnd(6), key = rnd(24);
      await env.PSN.put("pend:" + key, JSON.stringify({ rid }), { expirationTtl: 14 * 86400 });
      reqs.push({ rid, key, name, at: Date.now() }); await putJ(ROOT(env), "requests", reqs);
      return json(req, { ok: true, key, pending: true });
    }
    const key = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const c = await spaceFor(env, key);
    if (!c) {
      if (key && (await env.PSN.get("pend:" + key))) return json(req, { error: "Waiting for approval", pending: true }, 403);
      return json(req, { error: "Wrong key" }, 401);
    }
    if (url.pathname === "/version") return json(req, { service: SERVICE, version: WORKER_VERSION, selfUpdate: !!(c.owner && env.CF_TOKEN && env.CF_ACCOUNT) });
    if (url.pathname === "/selfupdate") {
      if (!c.owner) return json(req, { error: "Only the owner can update this service" }, 403);
      if (req.method !== "POST") return json(req, { error: "Use POST" }, 405);
      return json(req, await selfUpdate(env));
    }
    /* yours only: who asked, who's in, approve / decline / remove */
    if (url.pathname === "/spaces") {
      if (!c.owner) return json(req, { error: "Only the owner can see this" }, 403);
      let reqs = await getJ(ROOT(env), "requests", []);
      if (req.method === "POST") {
        const b = (await body(req)) || {};
        if (b.remove) await removeSpace(env, String(b.remove));
        const r = reqs.find((x) => x.rid === b.approve || x.rid === b.decline);
        if (r) {
          await env.PSN.delete("pend:" + r.key);
          if (b.approve) { const sp = rnd(8), list = await getJ(ROOT(env), "spaces", []); await env.PSN.put("key:" + r.key, JSON.stringify({ sp })); list.push({ sp, key: r.key, name: r.name, at: Date.now() }); await putJ(ROOT(env), "spaces", list); }
          reqs = reqs.filter((x) => x !== r); await putJ(ROOT(env), "requests", reqs);
        }
      }
      const ps = await getJ(ROOT(env), "ps5spaces", []), cut = Date.now() - 14 * 864e5;
      return json(req, { requests: reqs.filter((x) => x.at > cut).map((x) => ({ rid: x.rid, name: x.name, at: x.at })), spaces: (await getJ(ROOT(env), "spaces", [])).map((x) => ({ sp: x.sp, name: x.name, at: x.at, ps5: ps.includes(x.sp) })) });
    }
    /* you or a friend connect, renew (or, friends, disconnect) PlayStation; Sony checks the code before it's kept */
    if (url.pathname === "/npsso" && req.method === "POST") {
      const b = await body(req), raw = String((b && b.npsso) || "");
      const ps = c.owner ? [] : await getJ(ROOT(env), "ps5spaces", []);
      if (!raw && !c.owner) {
        await Promise.all(["npsso", "auth", "current", "status"].map((k) => delK(c, k)));
        await putJ(ROOT(env), "ps5spaces", ps.filter((x) => x !== c.sp)); return json(req, { ok: true, connected: false });
      }
      const m = raw.match(/"npsso"\s*:\s*"([A-Za-z0-9]{40,})"/) || raw.match(/^\s*([A-Za-z0-9]{40,})\s*$/);
      if (!m) return json(req, { error: "That doesn't look like the code from Sony's page. Copy the whole page and paste it again." }, 400);
      /* Sony hands out the same code while you stay signed in there, and with it the same end date */
      const same = m[1] === c.npsso || m[1] === c.npssoAlt;
      let auth;
      try { auth = await connect(c, m[1], Number((raw.match(/"expires_in"\s*:\s*(\d+)/) || [])[1])); }
      catch (e) { return json(req, { error: "Sony didn't accept that code (" + String(e.message) + "). Sign in at playstation.com again and copy a fresh one." }, 400); }
      if (!c.owner && !ps.includes(c.sp)) { ps.push(c.sp); await putJ(ROOT(env), "ps5spaces", ps); }
      return json(req, { ok: true, connected: true, same, refreshEnds: new Date(signInEnds(auth)).toISOString() });
    }
    if (url.pathname === "/sessions") {
      const since = Date.parse(url.searchParams.get("since") || "") || 0;
      const [list, cur, st, auth, pcNow] = await Promise.all([getJ(c, "sessions", []), getJ(c, "current", null), getJ(c, "status", {}), getJ(c, "auth", {}), getJ(c, "pcnow", null)]);
      return json(req, {
        sessions: list.filter((s) => Date.parse(s.end) > since),
        now: cur ? { title: cur.title, platform: cur.platform, start: new Date(cur.start).toISOString() } : null,
        pcNow: pcNow && Date.now() - pcNow.at < 20 * 60e3 ? { title: pcNow.title, exe: pcNow.exe, platform: "PC", start: pcNow.start } : null,
        error: st.error || "", signedIn: !!auth.accountId, refreshEnds: signInEnds(auth) ? new Date(signInEnds(auth)).toISOString() : "",
        renewedAt: auth.npssoUsed ? new Date(auth.npssoUsed).toISOString() : "",
        owner: !!c.owner, ps5: !!c.npsso
      });
    }
    if (url.pathname === "/push" && req.method === "POST") {
      /* finished PC sessions from the Windows tracker; ids make re-sends harmless */
      const b = await body(req); if (!b) return json(req, { error: "Bad JSON" }, 400);
      const inc = (Array.isArray(b.sessions) ? b.sessions : []).filter((s) => s && s.id && s.title && Date.parse(s.start) && Date.parse(s.end) && Number(s.secs) > 0).slice(0, 200)
        .map((s) => ({ id: String(s.id).slice(0, 120), title: String(s.title).slice(0, 200), exe: String(s.exe || "").slice(0, 120), platform: "PC", start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString(), secs: Math.round(Number(s.secs)) }));
      if (!inc.length) return json(req, { ok: true, added: 0 });
      const list = await getJ(c, "sessions", []), have = new Set(list.map((s) => s.id)), add = inc.filter((s) => !have.has(s.id) && have.add(s.id));
      if (add.length) { const cut = Date.now() - KEEP_DAYS * 864e5; await putJ(c, "sessions", list.concat(add).filter((s) => Date.parse(s.end) > cut).slice(-MAX_SESSIONS)); }
      return json(req, { ok: true, added: add.length });
    }
    if (url.pathname === "/now" && req.method === "POST") {
      /* the PC tracker says what's running (refreshed every ~10 min while you play), or {} when it stops */
      const b = (await body(req)) || {};
      if (b.title) await putJ(c, "pcnow", { title: String(b.title).slice(0, 200), exe: String(b.exe || "").slice(0, 120), start: new Date(b.start || Date.now()).toISOString(), at: Date.now() });
      else await delK(c, "pcnow");
      return json(req, { ok: true });
    }
    if (url.pathname === "/pcconfig") {
      if (req.method === "POST") {
        const b = await body(req); if (!b) return json(req, { error: "Bad JSON" }, 400);
        const ignore = [...new Set((Array.isArray(b.ignore) ? b.ignore : []).map((x) => String(x).toLowerCase().replace(/\.exe$/, "").trim()).filter(Boolean))].slice(0, 500);
        await putJ(c, "pcconfig", { ignore }); return json(req, { ok: true, ignore });
      }
      return json(req, await getJ(c, "pcconfig", { ignore: [] }));
    }
    if (url.pathname === "/check") {
      try { const p = await presence(c); return json(req, { ok: true, now: p }); }
      catch (e) { return json(req, { ok: false, error: String(e.message) }); }
    }
    return json(req, { error: "Not found" }, 404);
  }
};
/* end of hitbox-psn */
