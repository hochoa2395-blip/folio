// Service worker de la app web (0.4.27, fase 0). Guarda la app para abrirla sin conexión.
// Primero la red (así cada versión nueva se ve al momento) y, sin conexión, la copia guardada.
// Nunca toca las llamadas a Venice ni a otros sitios.
const CACHE = "folio-web-0.4.27-1";
const SHELL = [
  "./",
  "./app.js",
  "./app.css",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "../engine/core.js",
  "../engine/memory.js",
  "../engine/memory-prompt.js",
  "../engine/urls.js",
  "../engine/editorial.js",
  "../engine/network.js",
  "../engine/service.js",
];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request,
    url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const fresh = await fetch(req);
        // La página recibida desde «Compartir» lleva el capítulo en la dirección: no se guarda.
        if (fresh.ok && !url.search) cache.put(req, fresh.clone());
        return fresh;
      } catch {
        return (await cache.match(req, { ignoreSearch: req.mode === "navigate" })) || Response.error();
      }
    })(),
  );
});
