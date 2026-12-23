/**
 * Service worker: lo que convierte la pagina en una app que abre sin red.
 *
 * Instalada en la pantalla de inicio de un iPad, la app tiene que arrancar
 * aunque no haya cobertura: quien estudia piano no siempre esta al lado del
 * router, y una pantalla en blanco al abrir el icono la descalifica como app.
 *
 * Estrategia, por tipo de peticion:
 *
 *   - Navegaciones: red primero, cache despues. Asi una version nueva se ve en
 *     cuanto se publica, y sin red se abre la ultima que funciono. Lo contrario
 *     -- cache primero -- dejaria al usuario con una version vieja sin saberlo.
 *   - Recursos con huella en el nombre (los `assets/*-HASH.js` de Vite): cache
 *     primero. Su nombre cambia con el contenido, asi que lo cacheado nunca
 *     esta obsoleto y no tiene sentido ir a la red.
 *   - Todo lo demas (iconos, manifiesto): cache primero con relleno.
 *
 * No se cachea nada del servicio de transcripcion: son peticiones POST con
 * audio y respuestas de un solo uso.
 */

const VERSION = "v1";
const CACHE = `anything-piano-${VERSION}`;

// El ambito del service worker es la carpeta donde esta, asi que las rutas
// relativas funcionan igual en la raiz de un dominio que en /piano/ de
// GitHub Pages, sin tener que inyectar la base en tiempo de compilacion.
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // `reload` evita que el propio cache HTTP del navegador sirva una copia
      // vieja justo en el momento de precachear, que es como se acaba con una
      // app instalada que se quedo en una version de hace semanas.
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put("./index.html", copy));
          return response;
        })
        .catch(() => caches.match("./index.html").then((hit) => hit ?? Response.error())),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) return hit;
      return fetch(request).then((response) => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});
