// Turns on "cross-origin isolation" for this site (GitHub Pages can't send the headers itself).
// That lets Medusa's voice model use every CPU core instead of one, so she speaks without pauses.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  if (new URL(req.url).origin !== self.location.origin) return; // cross-origin: untouched
  e.respondWith(
    fetch(req).then((res) => {
      if (!res || res.status === 0 || res.type === "opaqueredirect") return res;
      const headers = new Headers(res.headers);
      headers.set("Cross-Origin-Opener-Policy", "same-origin");
      headers.set("Cross-Origin-Embedder-Policy", "credentialless");
      headers.set("Cross-Origin-Resource-Policy", "cross-origin");
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }),
  );
});
