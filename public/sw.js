// Minimal offline support: pages are network-first, static assets are cache-first.
const CACHE = "taskututtor-v1";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Never cache the account API: its answers change with every sync.
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/api/")) return;

  const put = (res) => {
    if (res.ok) {
      const copy = res.clone(); // now: once the page has read the answer it can't be copied any more
      caches.open(CACHE).then((c) => c.put(req, copy));
    }
    return res;
  };

  if (req.mode === "navigate") {
    event.respondWith(
      // Ask the server every time: hosts let pages be reused for minutes, which hides a new release.
      fetch(req, { cache: "no-cache" })
        .then(put)
        .catch(() => caches.match(req).then((hit) => hit || caches.match("./"))),
    );
  } else {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then(put)));
  }
});
