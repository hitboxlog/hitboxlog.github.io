/* Hitbox PS5 + PC service ("hitbox-psn").
   PC: the Windows tracker (tracker/hitbox-tracker.ps1) posts finished PC sessions to /push; Hitbox keeps a
   "not a game" list at /pcconfig that the tracker reads.
   Every minute (cron) it asks Sony what your PS5/PS4 is playing. When a game appears a session starts;
   when it disappears the session ends and is kept. Hitbox reads the finished sessions from /sessions.

   Cloudflare setup (dashboard):
   - KV namespace bound as PSN
   - Secrets: NPSSO (Sony sign-in cookie, from https://ca.account.sony.com/api/v1/ssocookie while signed in
     at playstation.com) and KEY (any long random text; paste the same text into Hitbox)
   - Cron trigger: * * * * *
   Writes to KV only when something changes (start, end, a 5-minute "still playing" mark, a token refresh),
   so it stays inside the free plan. */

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

async function getJ(env, k, d) { const v = await env.PSN.get(k, "json"); return v == null ? d : v; }
function putJ(env, k, v) { return env.PSN.put(k, JSON.stringify(v)); }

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
async function saveTokens(env, j, auth) {
  const now = Date.now();
  auth.access = j.access_token; auth.accessEnds = now + (Number(j.expires_in) || 3600) * 1000 - 60e3;
  if (j.refresh_token) { auth.refresh = j.refresh_token; auth.refreshEnds = now + (Number(j.refresh_token_expires_in) || 5184000) * 1000 - 3600e3; }
  if (!auth.accountId) {
    const a = await fetch(ACCOUNT_URL, { headers: { authorization: "Bearer " + auth.access } });
    if (a.ok) { const x = await a.json(); if (x.accountId) auth.accountId = String(x.accountId); }
  }
  auth.error = ""; await putJ(env, "auth", auth); return auth;
}
async function signIn(env, force) {
  let auth = await getJ(env, "auth", {});
  const now = Date.now();
  if (!force && auth.access && auth.accessEnds > now && auth.accountId) return auth;
  if (auth.refresh && auth.refreshEnds > now) {
    try { return await saveTokens(env, await tokenRequest({ refresh_token: auth.refresh, grant_type: "refresh_token" }), auth); } catch (e) { /* fall back to the sign-in cookie */ }
  }
  if (!env.NPSSO) throw new Error("NPSSO secret missing");
  auth = { npssoUsed: now };
  const code = await codeFromNpsso(env.NPSSO);
  return saveTokens(env, await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: REDIRECT_URI }), auth);
}
async function presence(env) {
  let auth = await signIn(env, false);
  const url = () => { const u = new URL(PRESENCE_URL + "/" + auth.accountId + "/basicPresences"); u.searchParams.set("type", "primary"); u.searchParams.set("platforms", "PS4,PS5,MOBILE_APP,PSPC"); u.searchParams.set("withOwnGameTitleInfo", "true"); return u; };
  let r = await fetch(url(), { headers: { authorization: "Bearer " + auth.access } });
  if (r.status === 401 || r.status === 403) { auth = await signIn(env, true); r = await fetch(url(), { headers: { authorization: "Bearer " + auth.access } }); }
  if (!r.ok) throw new Error("presence " + r.status);
  const p = ((await r.json()) || {}).basicPresence || {};
  const plat = String((p.primaryPlatformInfo || {}).platform || "").toUpperCase();
  const online = String((p.primaryPlatformInfo || {}).onlineStatus || "") === "online";
  const g = (p.gameTitleInfoList || [])[0];
  if (!online || !g || (plat !== "PS5" && plat !== "PS4")) return null;
  return { title: String(g.titleName || "").trim(), npTitleId: String(g.npTitleId || ""), platform: plat, icon: g.conceptIconUrl || "" };
}

/* ---------- The minute tick ---------- */
async function closeSession(env, cur, endMs) {
  const secs = Math.round((endMs - cur.start) / 1000);
  if (secs < MIN_SECS) return;
  const list = await getJ(env, "sessions", []);
  list.push({ id: "ps" + cur.start + "-" + (cur.npTitleId || cur.title), title: cur.title, npTitleId: cur.npTitleId, platform: cur.platform, start: new Date(cur.start).toISOString(), end: new Date(endMs).toISOString(), secs });
  const cut = Date.now() - KEEP_DAYS * 864e5;
  await putJ(env, "sessions", list.filter((s) => Date.parse(s.end) > cut).slice(-MAX_SESSIONS));
}
async function tick(env) {
  const now = Date.now();
  let seen;
  try { seen = await presence(env); }
  catch (e) {
    const st = await getJ(env, "status", {});
    if (st.error !== String(e.message)) await putJ(env, "status", { error: String(e.message), at: now });
    return;
  }
  const st = await getJ(env, "status", {}); if (st.error) await putJ(env, "status", { ok: now });
  const cur = await getJ(env, "current", null);
  const same = cur && seen && (cur.npTitleId ? cur.npTitleId === seen.npTitleId : cur.title === seen.title);
  if (same) { if (now - cur.last >= MARK_MS) { cur.last = now; await putJ(env, "current", cur); } return; }
  if (cur) {
    /* if the last check that saw it was long ago (service paused, Sony errors), end it there instead of now */
    const end = now - cur.last > MARK_MS + 2 * 60e3 ? cur.last + 60e3 : now;
    await closeSession(env, cur, end);
  }
  if (seen) await putJ(env, "current", Object.assign({}, seen, { start: now, last: now }));
  else if (cur) await env.PSN.delete("current");
}

/* ---------- What Hitbox reads ---------- */
function cors(req) {
  const o = req.headers.get("origin") || "";
  return ORIGINS.includes(o) ? { "access-control-allow-origin": o, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS", vary: "origin" } : {};
}
function json(req, body, status) { return new Response(JSON.stringify(body), { status: status || 200, headers: Object.assign({ "content-type": "application/json", "cache-control": "no-store" }, cors(req)) }); }

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(tick(env)); },
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
    const url = new URL(req.url);
    const key = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!env.KEY || key !== env.KEY) return json(req, { error: "Wrong key" }, 401);
    if (url.pathname === "/sessions") {
      const since = Date.parse(url.searchParams.get("since") || "") || 0;
      const [list, cur, st, auth, pcNow] = await Promise.all([getJ(env, "sessions", []), getJ(env, "current", null), getJ(env, "status", {}), getJ(env, "auth", {}), getJ(env, "pcnow", null)]);
      return json(req, {
        sessions: list.filter((s) => Date.parse(s.end) > since),
        now: cur ? { title: cur.title, platform: cur.platform, start: new Date(cur.start).toISOString() } : null,
        pcNow: pcNow && Date.now() - pcNow.at < 20 * 60e3 ? { title: pcNow.title, exe: pcNow.exe, platform: "PC", start: pcNow.start } : null,
        error: st.error || "", signedIn: !!auth.accountId, refreshEnds: auth.refreshEnds ? new Date(auth.refreshEnds).toISOString() : ""
      });
    }
    if (url.pathname === "/push" && req.method === "POST") {
      /* finished PC sessions from the Windows tracker; ids make re-sends harmless */
      let body; try { body = await req.json(); } catch (e) { return json(req, { error: "Bad JSON" }, 400); }
      const inc = (Array.isArray(body && body.sessions) ? body.sessions : []).filter((s) => s && s.id && s.title && Date.parse(s.start) && Date.parse(s.end) && Number(s.secs) > 0).slice(0, 200)
        .map((s) => ({ id: String(s.id).slice(0, 120), title: String(s.title).slice(0, 200), exe: String(s.exe || "").slice(0, 120), platform: "PC", start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString(), secs: Math.round(Number(s.secs)) }));
      if (!inc.length) return json(req, { ok: true, added: 0 });
      const list = await getJ(env, "sessions", []), have = new Set(list.map((s) => s.id)), add = inc.filter((s) => !have.has(s.id) && have.add(s.id));
      if (add.length) { const cut = Date.now() - KEEP_DAYS * 864e5; await putJ(env, "sessions", list.concat(add).filter((s) => Date.parse(s.end) > cut).slice(-MAX_SESSIONS)); }
      return json(req, { ok: true, added: add.length });
    }
    if (url.pathname === "/now" && req.method === "POST") {
      /* the PC tracker says what's running (refreshed every ~10 min while you play), or {} when it stops */
      let body; try { body = await req.json(); } catch (e) { body = {}; }
      if (body && body.title) await putJ(env, "pcnow", { title: String(body.title).slice(0, 200), exe: String(body.exe || "").slice(0, 120), start: new Date(body.start || Date.now()).toISOString(), at: Date.now() });
      else await env.PSN.delete("pcnow");
      return json(req, { ok: true });
    }
    if (url.pathname === "/pcconfig") {
      if (req.method === "POST") {
        let body; try { body = await req.json(); } catch (e) { return json(req, { error: "Bad JSON" }, 400); }
        const ignore = [...new Set((Array.isArray(body && body.ignore) ? body.ignore : []).map((x) => String(x).toLowerCase().replace(/\.exe$/, "").trim()).filter(Boolean))].slice(0, 500);
        await putJ(env, "pcconfig", { ignore }); return json(req, { ok: true, ignore });
      }
      return json(req, await getJ(env, "pcconfig", { ignore: [] }));
    }
    if (url.pathname === "/check") {
      try { const p = await presence(env); return json(req, { ok: true, now: p }); }
      catch (e) { return json(req, { ok: false, error: String(e.message) }); }
    }
    return json(req, { error: "Not found" }, 404);
  }
};
