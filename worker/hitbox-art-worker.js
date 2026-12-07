// Hitbox art relay: a tiny Cloudflare Worker between Hitbox and IGDB / SteamGridDB.
// Your keys live here as Worker secrets, never in the app. Only hitboxlog.github.io may use it.
//
// Secrets to add in Cloudflare (Settings -> Variables and Secrets, type "Secret"):
//   TWITCH_CLIENT_ID      from dev.twitch.tv -> your application
//   TWITCH_CLIENT_SECRET  from the same page ("New Secret")
//   SGDB_KEY              from steamgriddb.com -> Preferences -> API
//
// Routes (all GET):
//   /search?q=hades            games matching a name, with box art
//   /games?ids=113112,228525   games by IGDB id (up to 500)
//   /art?id=113112&steam=1145360&name=Hades   every poster option for one game

const ORIGINS = ["https://hitboxlog.github.io", "http://localhost:8790"];
let tok = "", tokExp = 0;

async function twitchToken(env) {
  if (tok && Date.now() < tokExp - 60000) return tok;
  const u = "https://id.twitch.tv/oauth2/token?client_id=" + encodeURIComponent(env.TWITCH_CLIENT_ID) +
    "&client_secret=" + encodeURIComponent(env.TWITCH_CLIENT_SECRET) + "&grant_type=client_credentials";
  const r = await fetch(u, { method: "POST" });
  const j = await r.json();
  if (!j.access_token) throw new Error("Twitch refused the keys. Check TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.");
  tok = j.access_token; tokExp = Date.now() + j.expires_in * 1000;
  return tok;
}

async function igdb(env, endpoint, body) {
  const t = await twitchToken(env);
  const r = await fetch("https://api.igdb.com/v4/" + endpoint, {
    method: "POST",
    headers: { "Client-ID": env.TWITCH_CLIENT_ID, "Authorization": "Bearer " + t, "Content-Type": "text/plain" },
    body
  });
  if (r.status === 401) { tok = ""; throw new Error("IGDB said the token is invalid. Try again."); }
  if (!r.ok) throw new Error("IGDB error " + r.status);
  return r.json();
}

async function sgdb(env, path) {
  if (!env.SGDB_KEY) return { data: [] };
  const r = await fetch("https://www.steamgriddb.com/api/v2/" + path, { headers: { Authorization: "Bearer " + env.SGDB_KEY } });
  if (!r.ok) return { data: [] };
  return r.json();
}

const img = (id, size) => (id ? "https://images.igdb.com/igdb/image/upload/t_" + size + "/" + id + ".jpg" : "");
const FIELDS = "fields name,slug,first_release_date,cover.image_id,platforms.abbreviation,external_games.category,external_games.external_game_source,external_games.uid,version_parent;";

function steamOf(g) {
  const ex = (g.external_games || []).find(e => e.category === 1 || e.external_game_source === 1);
  return ex && /^\d+$/.test(String(ex.uid)) ? String(ex.uid) : "";
}
function shape(g) {
  return {
    id: g.id, name: g.name, slug: g.slug || "",
    year: g.first_release_date ? String(new Date(g.first_release_date * 1000).getUTCFullYear()) : "",
    released: g.first_release_date ? new Date(g.first_release_date * 1000).toISOString().slice(0, 10) : "",
    cover: img(g.cover && g.cover.image_id, "cover_big_2x"),
    platforms: (g.platforms || []).map(p => p.abbreviation).filter(Boolean).slice(0, 4).join(", "),
    steam: steamOf(g), edition: !!g.version_parent
  };
}
const clean = s => String(s || "").replace(/["\\;]/g, " ").trim().slice(0, 80);

async function handle(url, env) {
  const p = url.pathname.replace(/\/+$/, "");
  if (p === "/search") {
    const q = clean(url.searchParams.get("q"));
    if (!q) return { results: [] };
    const rows = await igdb(env, "games", 'search "' + q + '"; ' + FIELDS + " limit 15;");
    return { results: rows.map(shape) };
  }
  if (p === "/games") {
    const ids = (url.searchParams.get("ids") || "").split(",").filter(x => /^\d+$/.test(x)).slice(0, 500);
    if (!ids.length) return { results: [] };
    const rows = await igdb(env, "games", "where id = (" + ids.join(",") + "); " + FIELDS + " limit 500;");
    return { results: rows.map(shape) };
  }
  if (p === "/art") {
    const id = url.searchParams.get("id"), name = clean(url.searchParams.get("name"));
    let steam = (url.searchParams.get("steam") || "").replace(/\D/g, "");
    const out = { cover: "", artworks: [], screenshots: [], grids: [] };
    if (/^\d+$/.test(id || "")) {
      const rows = await igdb(env, "games", "where id = " + id + "; fields name,cover.image_id,artworks.image_id,screenshots.image_id,external_games.category,external_games.external_game_source,external_games.uid; limit 1;");
      const g = rows[0];
      if (g) {
        out.cover = img(g.cover && g.cover.image_id, "cover_big_2x");
        out.artworks = (g.artworks || []).slice(0, 12).map(a => img(a.image_id, "1080p"));
        out.screenshots = (g.screenshots || []).slice(0, 12).map(a => img(a.image_id, "screenshot_huge"));
        steam = steam || steamOf(g);
      }
    }
    // SteamGridDB: tall 2:3 posters, by Steam app when we know it, else by name
    let grids = [];
    if (steam) grids = (await sgdb(env, "grids/steam/" + steam + "?dimensions=600x900,342x482,660x930")).data || [];
    if (!grids.length && name) {
      const found = (await sgdb(env, "search/autocomplete/" + encodeURIComponent(name))).data || [];
      if (found[0]) grids = (await sgdb(env, "grids/game/" + found[0].id + "?dimensions=600x900,342x482,660x930")).data || [];
    }
    out.grids = grids.filter(x => !x.nsfw && !x.humor).slice(0, 24).map(x => ({ url: x.url, thumb: x.thumb || x.url, style: x.style || "" }));
    return out;
  }
  if (p === "" || p === "/") return { ok: true, service: "hitbox-art" };
  throw Object.assign(new Error("Unknown route"), { status: 404 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), origin = request.headers.get("Origin") || "";
    const allow = ORIGINS.includes(origin) ? origin : ORIGINS[0];
    const cors = { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Methods": "GET, OPTIONS", "Vary": "Origin" };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (origin && !ORIGINS.includes(origin)) return new Response(JSON.stringify({ error: "Not allowed" }), { status: 403, headers: { ...cors, "Content-Type": "application/json" } });
    if (url.pathname.replace(/\/+$/, "") === "/img") {
      /* posters for Hitbox's share picture: a canvas can only use images served with CORS, so they come through here */
      let u; try { u = new URL(url.searchParams.get("u") || ""); } catch (e) { u = null; }
      if (!u || u.protocol !== "https:" || !/(^|\.)(igdb\.com|steamstatic\.com|steamgriddb\.com|rawg\.io|akamaihd\.net)$/.test(u.hostname)) return new Response("Not allowed", { status: 400, headers: cors });
      const r = await fetch(u.toString(), { cf: { cacheEverything: true, cacheTtl: 604800 } });
      const type = r.headers.get("Content-Type") || "";
      if (!r.ok || !/^image\//.test(type)) return new Response("Not found", { status: 404, headers: cors });
      return new Response(r.body, { headers: { ...cors, "Content-Type": type, "Cache-Control": "public, max-age=604800" } });
    }
    try {
      const body = await handle(url, env);
      return new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" } });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message || "Failed" }), { status: e.status || 502, headers: { ...cors, "Content-Type": "application/json" } });
    }
  }
};
