// Keeps a copy of the app screen so it opens at once, even while the free server is waking up.
// Shows the saved copy, then refreshes it in the background. Searches always go to the server.
const CACHE = "pakka-v2";
const SHELL = ["/", "/styles.css", "/app.js", "/tracked.js", "/manifest.webmanifest", "/icon-192.png",
  "/fonts/baloo-2-latin-wght-normal.woff2", "/fonts/baloo-2-latin-ext-wght-normal.woff2",
  "/fonts/anek-latin-latin-wght-normal.woff2", "/fonts/anek-latin-latin-ext-wght-normal.woff2"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) =>
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !SHELL.includes(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(url.pathname);
    const fresh = fetch(e.request).then(async (r) => { if (r.ok) await cache.put(url.pathname, r.clone()); return r; });
    if (!saved) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return saved;
  })());
});
