/* Hitbox offline support.
   The app itself, its fonts, the Firebase library and the posters of your own games are kept on the device, so it opens
   and works without internet. Your log is in localStorage and in Firebase's own on-device copy, never here. */
const VERSION = "hitbox-v8";
const SHELL = `${VERSION}-shell`;
/* these don't belong to one version, so an update never makes you download them again */
const ASSETS = "hitbox-assets", COVERS = "hitbox-covers", MINE = "hitbox-mine", INFO = "hitbox-info";
const KEEP = [SHELL, ASSETS, COVERS, MINE, INFO];
const CORE = ["./manifest.webmanifest", "./icon-180.png", "./icon-192.png", "./icon-512.png", "./favicon-32.png", "./paper-light.png", "./paper-dark.png"];
const MAX_COVERS = 400, MAX_INFO = 150, SLOW_MS = 4000;

self.addEventListener("install", e => {
  const fresh = u => new Request(u, { cache: "reload" });
  /* without the page itself this version is no use offline: let the install fail and keep the previous one */
  e.waitUntil(caches.open(SHELL).then(c => c.add(fresh("./index.html"))
    .then(() => Promise.all(CORE.map(u => c.add(fresh(u)).catch(() => {}))))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("hitbox-") && !KEEP.includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/* a full disk must never cost you the answer itself */
async function save(name, key, res, max) {
  try {
    const c = await caches.open(name); await c.put(key, res);
    if (max) { const keys = await c.keys(); for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]); }
  } catch (e) {}
}
const find = async (name, key) => (await caches.open(name)).match(key, { ignoreVary: true });

/* Hitbox's own files: the network first so updates arrive, the saved copy when there's no answer or a very slow one */
async function ownFile(e) {
  const req = e.request, path = new URL(req.url).pathname, root = new URL("./", self.location).pathname;
  const page = req.mode === "navigate" && (path === root || path === root + "index.html");
  const key = page ? new URL("./index.html", self.location).href : req;
  const c = await caches.open(SHELL), old = await c.match(key, { ignoreSearch: true, ignoreVary: true });
  const net = fetch(req).then(res => { if (res.ok && (page || req.mode !== "navigate")) e.waitUntil(save(SHELL, key, res.clone())); return res; });
  if (!old) return net.catch(async () => (req.mode === "navigate" && await c.match("./index.html")) || Response.error());
  e.waitUntil(net.catch(() => {}));
  return Promise.race([
    net.then(res => res.status >= 500 ? old : res, () => old),
    new Promise(done => setTimeout(() => done(old), SLOW_MS))
  ]);
}

async function cacheFirst(e, name, max) {
  const hit = await find(name, e.request); if (hit) return hit;
  const res = await fetch(e.request);
  if (res.ok || res.type === "opaque") e.waitUntil(save(name, e.request, res.clone(), max));
  return res;
}

/* One copy of each of your posters is kept, whatever size a screen asks for */
function posterKey(u) {
  return u.replace(/(images\.igdb\.com\/.*)\/t_[a-z0-9_]+\//, "$1/t_any/").replace(/library_600x900(_2x)?\.jpg/, "library_600x900.jpg").replace("/media/resize/420/-/", "/media/");
}
async function picture(e, keep) {
  try { return await (keep ? cacheFirst(e, COVERS, MAX_COVERS) : fetch(e.request)); }
  catch (err) { return (await find(MINE, posterKey(e.request.url))) || Response.error(); }
}

/* game pages and lists you opened before */
async function info(e) {
  const u = new URL(e.request.url); u.searchParams.delete("t");
  try { const res = await fetch(e.request); if (res.ok) e.waitUntil(save(INFO, u.href, res.clone(), MAX_INFO)); return res; }
  catch (err) { return (await find(INFO, u.href)) || Response.error(); }
}

/* The page sends what it needs offline: { keep: { assets: [css and scripts], posters: [your games' covers] } } */
async function get(u) { /* readable when the host allows it; otherwise a sealed copy, which pictures and scripts can still use */
  try { return await fetch(u, { mode: "cors", credentials: "omit" }); } catch (e) { return fetch(u, { mode: "no-cors", credentials: "omit" }); }
}
async function keepAsset(u) {
  let res = await find(ASSETS, u);
  if (!res) { res = await get(u); if (!res.ok && res.type !== "opaque") return; await save(ASSETS, u, res.clone()); }
  if (new URL(u).hostname !== "fonts.googleapis.com" || res.type === "opaque") return;
  const files = [...(await res.text()).matchAll(/url\((https:[^)]+)\)/g)].map(m => m[1]);
  for (const f of files) if (!(await find(ASSETS, f))) await keepAsset(f).catch(() => {});
}
let keeping = false, next = null;
async function keep(want) {
  if (keeping) { next = want; return; }
  keeping = true;
  try {
    for (const u of want.assets || []) await keepAsset(u).catch(() => {});
    const c = await caches.open(MINE), have = new Set((await c.keys()).map(r => r.url)), list = new Map();
    for (const u of want.posters || []) list.set(posterKey(u), u);
    for (const k of have) if (!list.has(k)) await c.delete(k);
    const todo = want.save ? [] : [...list].filter(([k]) => !have.has(k));
    let fails = 0;
    await Promise.all([1, 2, 3].map(async () => {
      for (let x; fails < 5 && (x = todo.shift());) {
        try { const res = await get(x[1]); if (res.ok || res.type === "opaque") await c.put(x[0], res); fails = 0; } catch (e) { fails++; }
      }
    }));
  } catch (e) {} finally { keeping = false; }
  if (next) { const n = next; next = null; return keep(n); }
}
self.addEventListener("message", e => { if (e.data && e.data.keep) e.waitUntil(keep(e.data.keep)); });

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url), host = url.hostname;
  if (url.origin === self.location.origin) { e.respondWith(ownFile(e)); return; }
  // Fonts and the Firebase library never change for a given URL
  if (host === "fonts.googleapis.com" || host === "fonts.gstatic.com" || (host === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/"))) { e.respondWith(cacheFirst(e, ASSETS)); return; }
  // Pictures: the last ones you saw, and always your own games' posters
  if (host === "media.rawg.io" || host.endsWith(".steamstatic.com") || host === "images.igdb.com" || host.endsWith("steamgriddb.com")) { e.respondWith(picture(e, true)); return; }
  if (req.destination === "image") { e.respondWith(picture(e, false)); return; }
  if (host.endsWith(".workers.dev") && /^\/(game|discover)$/.test(url.pathname)) { e.respondWith(info(e)); return; }
  // Everything else (Firebase sync, search, PS5/PC service) goes straight to the network
});
