// Hitbox art relay: a tiny Cloudflare Worker between Hitbox and IGDB / SteamGridDB.
// Your keys live here as Worker secrets, never in the app. Only hitboxlog.github.io may use it.
//
// Secrets to add in Cloudflare (Settings -> Variables and Secrets, type "Secret"):
//   TWITCH_CLIENT_ID      from dev.twitch.tv -> your application
//   TWITCH_CLIENT_SECRET  from the same page ("New Secret")
//   SGDB_KEY              from steamgriddb.com -> Preferences -> API
// For self-updating (optional, then you never paste code again):
//   CF_TOKEN    Secret: a Cloudflare API token made from the "Edit Cloudflare Workers" template
//   CF_ACCOUNT  Text: your Cloudflare account ID
// Every change to this file must bump WORKER_VERSION (and ART_WANT in index.html).
const WORKER_VERSION = "2027.1.2.5";
const CODE_URL = "https://hitboxlog.github.io/worker/hitbox-art-worker.js";
//
// Routes (all GET):
//   /search?q=hades            games matching a name, with box art
//   /games?ids=113112,228525   games by IGDB id (up to 500)
//   /art?id=113112&steam=1145360&name=Hades   every poster option for one game
//   /discover?from=2026-12-01&to=2027-03-31&plat=ps5,pc&genre=12&theme=19&sort=date|rating|hype&min=75&offset=0
//                              games by release date and filters (Discover tab)
//   /game?id=113112             everything for one game's page: art, screenshots, trailers, similar games, release dates, links
//   /news?steam=1145360,292030  gaming headlines (IGN, GameSpot, PC Gamer, Eurogamer) plus official Steam news for your games
//   /ttb?ids=113112,228525     time to beat (hours: rushed, normal, everything) for up to 500 games
//   /trailers                  trailers of games that aren't out yet: the big YouTube channels, then IGDB's videos, newest first
//   /vdates?ids=KdKa-Pw_rzM,U38-9iHDxKo   the day each YouTube video came out, up to 20 (IGDB doesn't know)
//   /img?u=<poster url>         a poster passed through with CORS (share picture, smooth posters)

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
/* Discover: IGDB ids for the filters the app offers */
const PLAT = { pc: 6, ps5: 167, ps4: 48, switch: 130, switch2: 508, xsx: 169, xone: 49, ios: 39, android: 34, mac: 14 };
const DFIELDS = "fields name,slug,first_release_date,cover.image_id,platforms.abbreviation,genres.name,themes.name,total_rating,total_rating_count,hypes,summary,external_games.category,external_games.external_game_source,external_games.uid,version_parent;";
const ids = (s, max) => String(s || "").split(",").filter(x => /^\d+$/.test(x)).slice(0, max || 20);
function dshape(g) {
  const o = shape(g);
  o.genres = (g.genres || []).map(x => x.name).slice(0, 3);
  o.themes = (g.themes || []).map(x => x.name).slice(0, 3);
  o.rating = g.total_rating ? Math.round(g.total_rating) : null; o.votes = g.total_rating_count || 0;
  o.hype = g.hypes || 0; o.summary = String(g.summary || "").slice(0, 400);
  o.platforms = (g.platforms || []).map(p => p.abbreviation).filter(Boolean).slice(0, 6).join(", ");
  return o;
}
async function discover(url, env) {
  const q = url.searchParams, w = ["version_parent = null", "cover != null"];
  const day = s => (/^\d{4}-\d{2}-\d{2}$/.test(s || "") ? Math.floor(Date.parse(s + "T00:00:00Z") / 1000) : null);
  const from = day(q.get("from")), to = day(q.get("to"));
  if (from != null) w.push("first_release_date >= " + from);
  if (to != null) w.push("first_release_date < " + (to + 86400));
  const plats = String(q.get("plat") || "").split(",").map(x => PLAT[x]).filter(Boolean);
  if (plats.length) w.push("platforms = (" + plats.join(",") + ")");
  const gen = ids(q.get("genre")), th = ids(q.get("theme"));
  if (gen.length) w.push("genres = (" + gen.join(",") + ")");
  if (th.length) w.push("themes = (" + th.join(",") + ")");
  const min = Number(q.get("min")) || 0;
  if (min) w.push("total_rating >= " + Math.min(100, min) + " & total_rating_count >= 5");
  const sort = q.get("sort") || "date";
  if (sort === "hype") w.push("hypes > 0");
  const order = sort === "rating" ? "sort total_rating desc;" : sort === "hype" ? "sort hypes desc;" : sort === "new" ? "sort first_release_date desc;" : "sort first_release_date asc;";
  if (sort === "date" || sort === "new") w.push("first_release_date != null");
  const off = Math.max(0, Math.min(450, Number(q.get("offset")) || 0));
  const rows = await igdb(env, "games", DFIELDS + " where " + w.join(" & ") + "; " + order + " limit 30; offset " + off + ";");
  return { results: rows.map(dshape), more: rows.length === 30 };
}
/* Trailers tab: upcoming games that have videos. The big YouTube trailer channels come first (a trailer is there the day it's out), matched to
   IGDB games by name; then the 100 most followed games and the newest videos in IGDB, which people add by hand, so often late. */
const TGAME = ["name", "slug", "first_release_date", "cover.image_id", "hypes", "platforms.abbreviation", "videos.id", "videos.video_id", "videos.name"];
/* uploads playlists: "VLUU" + the channel id without its "UC". pages: 100 videos each (GameTrailers posts about 10 a day, so two) */
const YT_CHANNELS = [
  { name: "GameTrailers", list: "VLUUJx5KP-pCUmL9eZUv-mIcNw", pages: 2 },
  { name: "PlayStation", list: "VLUU-2Y8dQb0S6DtpxNgAKoJKA", pages: 1 },
  { name: "Xbox", list: "VLUUjBp_7RuDBUYbd1LegWEJ8g", pages: 1 },
  { name: "Nintendo", list: "VLUUGIY_O-8vW4rfX98KlMkvRg", pages: 1 }
];
const YT_ITEM = "lockupViewModel(contentId,metadata.lockupMetadataViewModel(title.content,metadata.contentMetadataViewModel.metadataRows.metadataParts.text.content))";
/* "3 days ago" -> days. Weeks and months are only roughly known: take the middle */
function agoDays(s) {
  const m = String(s).match(/(\d+) (second|minute|hour|day|week|month|year)s? ago/);
  return m ? Math.round({ second: 0, minute: 0, hour: m[1] / 24, day: +m[1], week: m[1] * 7 + 3, month: m[1] * 30 + 15, year: m[1] * 365 }[m[2]]) : null;
}
async function ytUploads(ch) {
  const out = []; let next = null;
  for (let n = 0; n < ch.pages; n++) {
    const d = JSON.parse(await ytAsk("browse", next ? { continuation: next } : { browseId: ch.list }, next ? "onResponseReceivedActions.appendContinuationItemsAction.continuationItems." + YT_ITEM :
      "contents.twoColumnBrowseResultsRenderer.tabs.tabRenderer.content.sectionListRenderer.contents.itemSectionRenderer.contents(" + YT_ITEM + ",continuationItemViewModel.continuationCommand.innertubeCommand.continuationCommand.token)"));
    next = null;
    (function walk(o) { /* wherever YouTube puts them */
      if (!o || typeof o !== "object") return;
      if (o.lockupViewModel) {
        const l = o.lockupViewModel, m = (l.metadata || {}).lockupMetadataViewModel || {}, texts = [];
        JSON.stringify(m.metadata || {}, (k, v) => { if (k === "content") texts.push(v); return v; });
        const days = texts.map(agoDays).find(x => x != null);
        if (l.contentId && m.title && days != null) out.push({ id: l.contentId, title: String(m.title.content || ""), days });
        return;
      }
      if (typeof o.token === "string") { next = o.token; return; }
      Object.values(o).forEach(walk);
    })(d);
    if (!next) break;
  }
  return out;
}
/* a name the way IGDB writes its slugs: "Gungrave G.O.R.E" -> gungrave-gore */
const slugOf = s => s.replace(/[™®©]/g, "").normalize("NFKD").replace(/[\u0300-\u036f'’‘ʻ`.,]/g, "").toLowerCase().replace(/&/g, " and ").replace(/\//g, " slash ").replace(/\+/g, " plus ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const YT_CUT = /\s+[-–—]+\s*|:\s+|\s+(?=(?:official|release|launch|reveal|announce\w*|gameplay|story|teaser|trailer|demo|pre-?order|wishlist|xbox|nintendo|early access|version)\b)/gi;
/* the game names a video title can hold, longest first: "Ace Combat 8: Wing of Theve - Demo Trailer | PS5 Games" */
function ytNames(title) {
  const out = [];
  title.split(/\s*\|\s*/).slice(0, 2).forEach(seg => {
    if (/^(ps\s?(\d|vr)|playstation|xbox|nintendo|the game awards|trailer$)/i.test(seg)) return; /* not a game */
    const cuts = [...seg.matchAll(YT_CUT)].map(m => m.index).slice(0, 6).concat(seg.length).sort((a, b) => b - a);
    cuts.forEach(c => {
      const s = slugOf(seg.slice(0, c)); if (s.length < 3) return;
      const own = [s]; if (/&/.test(seg.slice(0, c))) own.push(slugOf(seg.slice(0, c).replace(/&/g, " ")));
      own.forEach(x => { if (!out.some(o => o.slug === x)) out.push({ slug: x, rest: seg.slice(c) + " | " + title.split(/\s*\|\s*/).filter(y => y !== seg).join(" | ") }); });
    });
  });
  return out;
}
/* what's left of the title: "Demo Trailer" */
function ytLabel(rest, title) {
  const p = rest.split(/\s*\|\s*|\s+[-–—]+\s+|^\s*[-–—:]+\s*/).map(x => x.trim()).find(x => /trailer|teaser|reveal|gameplay/i.test(x)) || "";
  return p.replace(/^official\s+/i, "").slice(0, 60) || (/teaser/i.test(title) ? "Teaser" : "Trailer");
}
/* a number for a YouTube video, far above IGDB's own video ids, the same one every time */
const ytVid = id => { let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return 1e10 + h; };
async function ytTrailers(env, now, notes, known) {
  const lists = await Promise.all(YT_CHANNELS.map(c => ytUploads(c).catch(e => { notes.push(c.name + ": " + e.message); return []; })));
  const vids = lists.flat().filter(v => v.days <= 45 && /trailer|teaser|reveal|official.*gameplay/i.test(v.title) && !/#|\bmovie\b/i.test(v.title)).map(v => ({ ...v, names: ytNames(v.title) })).sort((a, b) => a.days - b.days);
  const want = new Set();
  vids.forEach(v => v.names.forEach(n => { want.add(n.slug); if (n.slug.split("-").length < 3) { want.add(n.slug + "--1"); want.add(n.slug + "--2"); } })); /* short names are often shared: babel, babel--1 */
  const all = [...want].slice(0, 2000), by = {};
  const add = g => { const k = String(g.slug || "").replace(/--\d+$/, ""), l = by[k] = by[k] || []; if (!l.some(x => x.id === g.id)) l.push(g); };
  known.forEach(add); /* a followed game can be exodus--5 */
  for (let i = 0; i < all.length; i += 500)
    (await igdb(env, "games", 'fields slug,first_release_date,hypes,cover; where slug = ("' + all.slice(i, i + 500).join('","') + '"); limit 500;')).forEach(add);
  const found = {};
  vids.forEach(v => {
    const n = v.names.find(x => by[x.slug]); if (!n) return;
    /* the longest name that is a game decides: a trailer for something already out is left out, not given to a shorter name */
    const g = by[n.slug].filter(x => !x.first_release_date || x.first_release_date > now).sort((a, b) => (b.hypes || 0) - (a.hypes || 0) || !!b.first_release_date - !!a.first_release_date || b.id - a.id)[0];
    if (!g || (!g.cover && !n.slug.includes("-"))) return; /* a one-word name without even a cover is usually something else: Jumanji, the film */
    const list = found[g.id] = found[g.id] || [], name = ytLabel(n.rest, v.title), key = slugOf(name);
    if (list.some(x => x.id === v.id || (slugOf(x.name) === key && Math.abs(x.days - v.days) < 6))) return; /* the same trailer on another channel */
    list.push({ vid: ytVid(v.id), id: v.id, name, days: v.days, near: new Date(Date.now() - v.days * 864e5).toISOString().slice(0, 10) });
  });
  notes.push("YouTube: " + vids.length + " trailers, " + Object.keys(found).length + " upcoming games");
  return found;
}
async function trailers(env) {
  const now = Math.floor(Date.now() / 1000), soon = p => "(" + p + "first_release_date > " + now + " | " + p + "first_release_date = null)", notes = [];
  const miss = what => e => { notes.push(what + ": " + e.message); return []; };
  const popular = await igdb(env, "games", "fields " + TGAME.join(",") + "; where version_parent = null & videos != null & hypes >= 3 & " + soon("") + "; sort hypes desc; limit 100;");
  const fresh = await igdb(env, "game_videos", "fields " + TGAME.map(f => "game." + f).join(",") + "; where game.version_parent = null & game.hypes >= 3 & " + soon("game.") + "; sort id desc; limit 200;").catch(miss("IGDB videos"));
  const by = {}, add = g => { if (g && g.id) by[g.id] = g; };
  popular.forEach(add); fresh.forEach(v => add(v.game));
  let yt = {};
  try {
    yt = await ytTrailers(env, now, notes, Object.values(by));
    const more = Object.keys(yt).filter(id => !by[id]).slice(0, 500);
    if (more.length) (await igdb(env, "games", "fields " + TGAME.join(",") + "; where id = (" + more.join(",") + "); limit 500;")).forEach(add);
  } catch (e) { miss("YouTube")(e); } /* IGDB's own list still shows */
  const out = Object.values(by).map(g => {
    const y = (yt[g.id] || []).sort((a, b) => a.days - b.days).map(({ days, ...v }) => v);
    const v = (g.videos || []).filter(x => /^[\w-]{6,}$/.test(x.video_id || "") && !y.some(z => z.id === x.video_id)).sort((a, b) => b.id - a.id).map(x => ({ vid: x.id, id: x.video_id, name: x.name || "Trailer" }));
    return { id: g.id, name: g.name, released: g.first_release_date ? new Date(g.first_release_date * 1000).toISOString().slice(0, 10) : "", cover: img(g.cover && g.cover.image_id, "cover_big"), hype: g.hypes || 0, platforms: (g.platforms || []).map(p => p.abbreviation).filter(Boolean).slice(0, 5).join(", "), videos: y.concat(v).slice(0, 6) };
  }).filter(g => g.videos.length).sort((a, b) => (b.videos[0].near || "").localeCompare(a.videos[0].near || "") || b.videos[0].vid - a.videos[0].vid);
  /* exact days: the newest from YouTube, and the newest only IGDB has (an old video added late mustn't pass for new). Kept to 16: Cloudflare allows 50 calls a request */
  const near = out.filter(g => g.videos[0].near).slice(0, 6), late = out.filter(g => !g.videos[0].near).slice(0, 10);
  await Promise.all(near.concat(late).map(async g => { try { g.videos[0].date = await videoDate(g.videos[0].id); } catch (e) {} }));
  return { results: out, dated: true, notes };
}
/* The day a video came out, straight from YouTube (IGDB has no dates for videos). No key needed: these are the calls YouTube's own site makes,
   and the field mask keeps each answer under 200 bytes. "player" leaves some videos out, "next" (the text under the video) has those.
   Two calls a video at most, so 20 videos stay under Cloudflare's 50 calls a request. */
async function ytAsk(what, ask, mask) {
  const r = await fetch("https://www.youtube.com/youtubei/v1/" + what + "?prettyPrint=false", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Goog-FieldMask": mask },
    body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: "2.20250101.00.00", hl: "en", gl: "US" } }, ...ask })
  });
  const t = await r.text();
  if (!r.ok) throw new Error("YouTube error " + r.status);
  return t;
}
async function videoDate(id) {
  const a = await ytAsk("player", { videoId: id }, "microformat.playerMicroformatRenderer(publishDate,uploadDate)").catch(() => "");
  const m = a.match(/"publishDate":"(\d{4}-\d{2}-\d{2})/) || a.match(/"uploadDate":"(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const b = await ytAsk("next", { videoId: id }, "contents.twoColumnWatchNextResults.results.results.contents.videoPrimaryInfoRenderer.dateText");
  const d = b.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}), (\d{4})/); /* "Premiered Dec 16, 2026" */
  return d ? d[3] + "-" + String("JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(d[1]) / 3 + 1).padStart(2, "0") + "-" + d[2].padStart(2, "0") : "";
}
/* "" = YouTube has no date for it (removed or private); a video left out = YouTube didn't answer, ask again later */
async function videoDates(url) {
  const ids = [...new Set((url.searchParams.get("ids") || "").split(","))].filter(x => /^[\w-]{6,20}$/.test(x)).slice(0, 20), dates = {};
  await Promise.all(ids.map(async id => { try { dates[id] = await videoDate(id); } catch (e) {} }));
  return { dates };
}
/* One game's page in Discover */
const GFIELDS = "fields name,summary,storyline,first_release_date,cover.image_id,artworks.image_id,screenshots.image_id,videos.video_id,videos.name," +
  "genres.name,themes.name,platforms.abbreviation,total_rating,total_rating_count,hypes,game_modes.name," +
  "similar_games.name,similar_games.cover.image_id,similar_games.first_release_date,similar_games.total_rating," +
  "involved_companies.company.name,involved_companies.developer,involved_companies.publisher," +
  "release_dates.date,release_dates.human,release_dates.platform.abbreviation,release_dates.platform.name," +
  "websites.url,websites.category,websites.type,external_games.category,external_games.external_game_source,external_games.uid,version_parent;";
/* time to beat from IGDB (players' reports), in hours rounded to the half hour */
/* Time to beat: HowLongToBeat first (far more players report there), IGDB when HowLongToBeat has nothing.
   HowLongToBeat has no official API, so this reads it the way its own site does; when that breaks, IGDB's times are used. */
const HLTB = "https://howlongtobeat.com", HLTB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
let hltbS = null;
async function hltbSetup(ops) {
  if (hltbS && Date.now() - hltbS.at < 30 * 60e3) return hltbS;
  ops.n += 8;
  let path = "/api/s";
  try {
    const home = await (await fetch(HLTB + "/", { headers: { "user-agent": HLTB_UA } })).text();
    const chunks = [...home.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js)"/g)].map(m => m[1]).sort((a, b) => (/_app|pages/.test(b) ? 1 : 0) - (/_app|pages/.test(a) ? 1 : 0)).slice(0, 6);
    for (const c of chunks) {
      const js = await (await fetch(HLTB + c, { headers: { "user-agent": HLTB_UA } })).text();
      const m = js.match(/fetch\s*\(\s*["']\/api\/([a-zA-Z0-9_\/]+)[^"']*["'][^,]{0,80},\s*{[^}]*method:\s*["']POST["']/i);
      if (m) { path = "/api/" + m[1].replace(/\/+$/, ""); break; }
    }
  } catch (e) { /* keep the default path */ }
  const s = { path, at: Date.now(), token: "", key: "", val: "" };
  try {
    const j = await (await fetch(HLTB + path + "/init?t=" + Date.now(), { headers: { "user-agent": HLTB_UA, referer: HLTB + "/" } })).json();
    s.token = j.token || "";
    for (const k of Object.keys(j)) { if (/key/i.test(k)) s.key = j[k]; else if (/val/i.test(k)) s.val = j[k]; }
  } catch (e) {}
  hltbS = s; return s;
}
const normT = (x) => String(x || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[™®©]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
async function hltbFind(name, year, ops) {
  const ck = new Request("https://hltb.cache/" + encodeURIComponent(normT(name) + "|" + (year || "")));
  const cache = caches.default, hit = await cache.match(ck); ops.n++;
  if (hit) return hit.json();
  const S = await hltbSetup(ops); ops.n += 2;
  const body = { searchType: "games", searchTerms: String(name).split(/\s+/).filter(Boolean), searchPage: 1, size: 20,
    searchOptions: { games: { userId: 0, platform: "", sortCategory: "popular", rangeCategory: "main", rangeTime: { min: 0, max: 0 }, gameplay: { perspective: "", flow: "", genre: "", difficulty: "" }, rangeYear: { max: "", min: "" }, modifier: "hide_dlc" },
      users: { sortCategory: "postcount" }, lists: { sortCategory: "follows" }, filter: "", sort: 0, randomizer: 0 }, useCache: true };
  const H = { "content-type": "application/json", accept: "*/*", "user-agent": HLTB_UA, referer: HLTB + "/", origin: HLTB };
  if (S.token) { H["x-auth-token"] = S.token; if (S.key) { H["x-hp-key"] = S.key; H["x-hp-val"] = S.val; body[S.key] = S.val; } }
  const r = await fetch(HLTB + S.path, { method: "POST", headers: H, body: JSON.stringify(body) });
  if (!r.ok) { if (r.status === 403 || r.status === 404) hltbS = null; throw new Error("hltb " + r.status); }
  const list = ((await r.json()) || {}).data || [], want = normT(name);
  /* the same name, and the same year when both are known (a remake is a different game) */
  const yr = (g) => Number(g.release_world) || 0;
  let g = list.find((x) => normT(x.game_name) === want && (!year || !yr(x) || Math.abs(yr(x) - year) <= 1)) || list.find((x) => normT(x.game_name) === want);
  /* an edition ("…: Ultimate Edition", "Deluxe Edition", "Game of the Year") plays like the main game */
  const base = String(name).replace(/\s*[:\-–]?\s*(the\s+)?(ultimate|deluxe|complete|definitive|gold|premium|standard|digital deluxe|collector'?s|special|enhanced|game of the year|goty)(\s+edition)?\s*$/i, "").replace(/\s*[:\-–]\s*[^:\-–]*\bedition\s*$/i, "").trim();
  if (!g && base && normT(base) !== want) {
    const viaBase = await hltbFind(base, year, ops);
    await cache.put(ck, new Response(JSON.stringify(viaBase), { headers: { "content-type": "application/json", "cache-control": "max-age=" + (viaBase ? 7 * 86400 : 2 * 86400) } }));
    return viaBase;
  }
  const h = (v) => (v > 0 ? Math.round(v / 1800) / 2 : 0);
  const out = g && (g.comp_main || g.comp_plus || g.comp_100) ? { h: h(g.comp_main), n: h(g.comp_plus) || h(g.comp_main), c: h(g.comp_100), count: g.comp_all_count || 0, src: "hltb", hid: g.game_id } : null;
  await cache.put(ck, new Response(JSON.stringify(out), { headers: { "content-type": "application/json", "cache-control": "max-age=" + (out ? 7 * 86400 : 2 * 86400) } }));
  return out;
}
async function ttb(env, ids) {
  const [rows, names] = await Promise.all([
    igdb(env, "game_time_to_beats", "fields game_id,hastily,normally,completely,count; where game_id = (" + ids.join(",") + "); limit 500;"),
    igdb(env, "games", "fields name,first_release_date; where id = (" + ids.join(",") + "); limit 500;").catch(() => [])]);
  const h = v => (v > 0 ? Math.round(v / 1800) / 2 : 0), out = {};
  rows.forEach(r => { if (r.game_id && (r.normally || r.hastily || r.completely)) out[r.game_id] = { h: h(r.hastily), n: h(r.normally), c: h(r.completely), count: r.count || 0, src: "igdb" }; });
  /* HowLongToBeat for as many as fit in one call (Cloudflare allows 50 outside requests on the free plan); the rest are marked to ask again */
  const ops = { n: 3 }; let down = false;
  const at = {}; ids.forEach((x, i) => { at[x] = i; }); names.sort((a, b) => (at[a.id] ?? 1e9) - (at[b.id] ?? 1e9)); /* in the order Hitbox asked (your Playing games first) */
  for (const g of names) {
    if (down || ops.n > 42) { out[g.id] = Object.assign({}, out[g.id] || {}, { more: true }); continue; }
    try {
      const yr = g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() : 0;
      const x = await hltbFind(g.name, yr, ops);
      if (x) out[g.id] = x;
    } catch (e) { down = true; out[g.id] = Object.assign({}, out[g.id] || {}, { more: true }); } /* HowLongToBeat isn't answering (or wants us to slow down): ask again later */
  }
  if (down) Object.defineProperty(out, "_wait", { value: 60, enumerable: false });
  return out;
}
async function gamePage(url, env) {
  const id = url.searchParams.get("id");
  if (!/^\d+$/.test(id || "")) throw Object.assign(new Error("Missing id"), { status: 400 });
  const [rows, tt] = await Promise.all([igdb(env, "games", GFIELDS + " where id = " + id + "; limit 1;"), ttb(env, [id]).catch(() => ({}))]);
  const g = rows[0];
  if (!g) throw Object.assign(new Error("Game not found"), { status: 404 });
  const o = dshape(g);
  o.ttb = tt[id] || null;
  o.summary = String(g.summary || ""); o.storyline = String(g.storyline || "").slice(0, 1500);
  o.banner = img(((g.artworks || [])[0] || (g.screenshots || [])[0] || {}).image_id, "1080p");
  o.screenshots = (g.screenshots || []).slice(0, 12).map(s => ({ thumb: img(s.image_id, "screenshot_med"), full: img(s.image_id, "1080p") }));
  o.videos = (g.videos || []).filter(v => /^[\w-]{6,}$/.test(v.video_id || "")).slice(0, 4).map(v => ({ id: v.video_id, name: v.name || "Trailer" }));
  o.modes = (g.game_modes || []).map(m => m.name);
  o.developers = (g.involved_companies || []).filter(c => c.developer && c.company).map(c => c.company.name);
  o.publishers = (g.involved_companies || []).filter(c => c.publisher && c.company).map(c => c.company.name);
  const per = {};
  (g.release_dates || []).forEach(r => { const p = r.platform && (r.platform.abbreviation || r.platform.name); if (!p) return; const d = r.date || 0; if (!per[p] || (d && (!per[p].d || d < per[p].d))) per[p] = { d, human: r.human || "" }; });
  o.releases = Object.keys(per).map(p => ({ platform: p, date: per[p].d ? new Date(per[p].d * 1000).toISOString().slice(0, 10) : "", human: per[p].human })).sort((a, b) => (a.date || "9").localeCompare(b.date || "9"));
  o.links = (g.websites || []).map(w => ({ url: w.url, kind: w.category || w.type || 0 })).filter(w => /^https?:/.test(w.url || "")).slice(0, 20);
  o.similar = (g.similar_games || []).filter(s => s.cover).slice(0, 12).map(s => ({ id: s.id, name: s.name, cover: img(s.cover.image_id, "cover_big"), year: s.first_release_date ? String(new Date(s.first_release_date * 1000).getUTCFullYear()) : "", rating: s.total_rating ? Math.round(s.total_rating) : null }));
  return o;
}
/* News: a few big sites' feeds, read without any library */
const FEEDS = [
  ["IGN", "https://feeds.feedburner.com/ign/games-all"],
  ["GameSpot", "https://www.gamespot.com/feeds/game-news"],
  ["PC Gamer", "https://www.pcgamer.com/rss/"],
  ["Eurogamer", "https://www.eurogamer.net/feed"]
];
const ent = s => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const tag = (x, n) => { const m = x.match(new RegExp("<" + n + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + n + ">", "i")); return m ? ent(m[1]).trim() : ""; };
const text = s => ent(String(s || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
async function feed(name, u) {
  try {
    const r = await fetch(u, { headers: { "User-Agent": "Hitbox news (hitboxlog.github.io)" }, cf: { cacheEverything: true, cacheTtl: 1200 } });
    if (!r.ok) return [];
    const x = await r.text();
    return (x.match(/<item[\s>][\s\S]*?<\/item>/gi) || []).slice(0, 30).map(it => {
      const imgM = it.match(/<media:(?:content|thumbnail)[^>]*url="([^"]+)"/i) || it.match(/<enclosure[^>]*url="([^"]+)"[^>]*type="image/i) || it.match(/<img[^>]*src="([^"]+)"/i);
      const d = Date.parse(tag(it, "pubDate") || tag(it, "dc:date"));
      return { source: name, title: text(tag(it, "title")), url: tag(it, "link") || ((it.match(/<guid[^>]*>([^<]+)</i) || [])[1] || ""),
        date: isNaN(d) ? 0 : d, img: imgM ? ent(imgM[1]) : "", summary: text(tag(it, "description")).slice(0, 280) };
    }).filter(n => n.title && /^https?:/.test(n.url));
  } catch (e) { return []; }
}
async function steamNews(app) {
  try {
    const r = await fetch("https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=" + app + "&count=4&maxlength=280&format=json", { cf: { cacheEverything: true, cacheTtl: 1800 } });
    if (!r.ok) return [];
    const j = await r.json();
    return ((j.appnews && j.appnews.newsitems) || []).filter(n => n.feed_type === 1 || /steam_community_announcements/.test(n.feedname || "")).map(n => ({
      source: "Steam", steam: String(app), title: text(n.title), url: n.url, date: (n.date || 0) * 1000, img: "", summary: text(String(n.contents || "").replace(/\[\/?[a-z0-9*]+(=[^\]]*)?\]/gi, " ")).slice(0, 280), official: true }));
  } catch (e) { return []; }
}
async function news(url) {
  const apps = ids(url.searchParams.get("steam"), 25);
  const lists = await Promise.all(FEEDS.map(f => feed(f[0], f[1])).concat(apps.map(steamNews)));
  const seen = new Set(), all = [];
  lists.flat().sort((a, b) => b.date - a.date).forEach(n => { const k = n.url.split("?")[0]; if (!seen.has(k)) { seen.add(k); all.push(n); } });
  return { results: all.slice(0, 200), at: Date.now() };
}

/* Self-update: fetch this file from Hitbox's GitHub site and, when it's newer, deploy it over itself through the Cloudflare API.
   Only ever installs code from CODE_URL. Secrets and settings are kept. */
let lastUpd = 0;
const verNum = v => String(v || "0").split(".").map(Number);
const newer = (a, b) => { const x = verNum(a), y = verNum(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function selfUpdate(env) {
  if (!env.CF_TOKEN || !env.CF_ACCOUNT) return { updated: false, version: WORKER_VERSION, reason: "not set up" };
  if (Date.now() - lastUpd < 60000) return { updated: false, version: WORKER_VERSION, reason: "checked just now" };
  lastUpd = Date.now();
  const r = await fetch(CODE_URL + "?t=" + Date.now(), { cf: { cacheTtl: 0 } });
  if (!r.ok) return { updated: false, version: WORKER_VERSION, reason: "couldn't fetch the new code" };
  const code = await r.text(), m = code.match(/const WORKER_VERSION = "([\d.]+)"/);
  if (!m || !newer(m[1], WORKER_VERSION)) return { updated: false, version: WORKER_VERSION, latest: m ? m[1] : "" };
  if (!/export default/.test(code) || !/async function handle/.test(code)) return { updated: false, version: WORKER_VERSION, reason: "the new code looks wrong" };
  const name = env.SCRIPT_NAME || "hitbox-art", form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ main_module: "worker.js", compatibility_date: "2024-09-23", keep_bindings: ["secret_text", "plain_text", "kv_namespace", "json"] })], { type: "application/json" }));
  form.append("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js");
  const up = await fetch("https://api.cloudflare.com/client/v4/accounts/" + env.CF_ACCOUNT + "/workers/scripts/" + name, { method: "PUT", headers: { Authorization: "Bearer " + env.CF_TOKEN }, body: form });
  const j = await up.json().catch(() => ({}));
  if (!j.success) return { updated: false, version: WORKER_VERSION, reason: "Cloudflare refused: " + ((j.errors || [])[0] || {}).message };
  return { updated: true, from: WORKER_VERSION, to: m[1] };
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
  if (p === "/ttb") {
    const ids = (url.searchParams.get("ids") || "").split(",").filter(x => /^\d+$/.test(x)).slice(0, 500);
    if (!ids.length) return { times: {} };
    const times = await ttb(env, ids);
    return { times, wait: times._wait || 0 };
  }
  if (p === "/discover") return discover(url, env);
  if (p === "/news") return news(url);
  if (p === "/trailers") return trailers(env);
  if (p === "/vdates") return videoDates(url);
  if (p === "/game") return gamePage(url, env);
  if (p === "/version") return { version: WORKER_VERSION, selfUpdate: !!(env.CF_TOKEN && env.CF_ACCOUNT) };
  if (p === "/selfupdate") return selfUpdate(env);
  if (p === "" || p === "/") return { ok: true, service: "hitbox-art", version: WORKER_VERSION };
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
      const p = url.pathname.replace(/\/+$/, ""), age = p === "/news" ? 900 : p === "/discover" ? 21600 : p === "/trailers" ? 10800 : /^\/(version|selfupdate|ttb|vdates)$/.test(p) ? 0 : p === "/game" ? 21600 : 86400; /* time to beat comes in batches, so never from the browser's cache */ /* news goes stale fast */
      return new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "public, max-age=" + age } });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message || "Failed" }), { status: e.status || 502, headers: { ...cors, "Content-Type": "application/json" } });
    }
  }
};
