// WA2Port shell-only Service Worker.
// - Caches ONLY same-origin app shell assets under /wa2port/ (HTML, JS, CSS, WASM, manifest, icons).
// - NEVER caches game archives (*.pak), offline AI packs (*.wa2ai), Range requests, ?start= queries,
//   credentialed requests, or external API calls.
// - Applies updates automatically on next launch (intentionally does NOT call skipWaiting()).

const CACHE_VERSION = '2.0.1';
const CACHE_NAME = `wa2port-shell-v${CACHE_VERSION}`;
const SHELL_EXT_RE = /\.(?:html|js|mjs|css|wasm|json|webmanifest|png|svg|ico|woff2?)$/i;
const NEVER_CACHE_RE = /\.(?:pak|wa2ai|mp4|ogg|wav)$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(['./', './index.html', './manifest.webmanifest']).catch(() => {}),
      ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('wa2port-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      ),
    ),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.headers.has('range') || req.headers.has('authorization')) return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/_wa2_asset_/')) return;
  if (url.searchParams.has('start')) return;
  if (NEVER_CACHE_RE.test(url.pathname)) return;

  const isNav = req.mode === 'navigate';
  const isShellAsset = isNav || SHELL_EXT_RE.test(url.pathname);
  if (!isShellAsset) return;

  if (isNav) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html'))),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res.ok && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      });
    }),
  );
});
