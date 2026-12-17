/* Hitbox offline support.
   The app shell is cached so it opens without signal; your log itself is kept offline by Firebase. */
const VERSION = "hitbox-v7";
const SHELL = `${VERSION}-shell`, ASSETS = `${VERSION}-assets`, COVERS = `${VERSION}-covers`;
const CORE = ["./", "./index.html", "./manifest.webmanifest", "./icon-180.png", "./icon-192.png", "./icon-512.png", "./favicon-32.png", "./paper-light.png", "./paper-dark.png"];
const MAX_COVERS = 400;

self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => Promise.all(CORE.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => !k.startsWith(VERSION)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function trim(name, max) {
  const c = await caches.open(name), keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

async function networkFirst(req) {
  const c = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res && res.ok) c.put(req.mode === "navigate" ? "./index.html" : req, res.clone());
    return res;
  } catch (e) {
    return (await c.match(req, { ignoreSearch: true })) || (await c.match("./index.html")) || Response.error();
  }
}

async function cacheFirst(req, name, max) {
  const c = await caches.open(name), hit = await c.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === "opaque")) { await c.put(req, res.clone()); if (max) trim(name, max); }
    return res;
  } catch (e) { return Response.error(); }
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // The page and its own files: try the network so updates arrive, fall back to the cache offline
  if (url.origin === self.location.origin) { e.respondWith(networkFirst(req)); return; }
  // Fonts and the Firebase library never change for a given URL
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com" ||
      (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/"))) { e.respondWith(cacheFirst(req, ASSETS)); return; }
  // Covers: keep the most recent ones for offline browsing
  if (url.hostname === "media.rawg.io" || url.hostname.endsWith(".steamstatic.com") || url.hostname === "images.igdb.com" || url.hostname.endsWith("steamgriddb.com")) { e.respondWith(cacheFirst(req, COVERS, MAX_COVERS)); return; }
  // Everything else (Firebase sync, RAWG search) goes straight to the network
});
