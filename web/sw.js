/* BloodyDocs service worker — offline app shell + runtime cache for CDN libs. */
const VERSION = 'bloodydocs-v3';
const SHELL_CACHE = `${VERSION}-shell`;
const RUNTIME_CACHE = `${VERSION}-runtime`;

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './styles/tokens.css',
  './styles/app.css',
  './js/app.js',
  './js/tools-registry.js',
  './js/engine-client.js',
  './js/blood-bridge.js',
  './js/worker.js',
  './js/pdf-fallback-engine.js',
  './js/pdf-preview.js',
  './js/preview-ui.js',
  './js/canvas-stage.js',
  './js/workflows.js',
  './js/new-tools.js',
  './js/zip-writer.js',
  './wasm/bloodydocs.wasm',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

const WARM_URLS = [
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs',
  'https://cdn.jsdelivr.net/npm/@cantoo/pdf-lib/+esm',
];

async function warmRuntimeCache() {
  try {
    const cache = await caches.open(RUNTIME_CACHE);
    await Promise.allSettled(
      WARM_URLS.map(async (u) => {
        if (await cache.match(u)) return;
        const res = await fetch(u, { mode: 'cors' });
        if (res) await cache.put(u, res);
      })
    );
  } catch {
    /* warm-up is best-effort */
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
      .then(() => warmRuntimeCache())
  );
});

function isCrossOrigin(url) {
  return new URL(url).origin !== self.location.origin;
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (res && (res.ok || res.type === 'opaque')) {
    const cache = await caches.open(RUNTIME_CACHE);
    cache.put(request, res.clone());
  }
  return res;
}

async function networkFirst(request) {
  try {
    const res = await fetch(request);
    if (res && res.ok) {
      const cache = await caches.open(SHELL_CACHE);
      cache.put(request, res.clone());
    }
    return res;
  } catch {
    const cached = await caches.match(request);
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await caches.match('./index.html');
      if (shell) return shell;
    }
    throw new Error('offline');
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Navigations: network-first with cached shell fallback → app works offline.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }

  // Cross-origin (PDF.js CDN, Google Fonts): stale-while-revalidate runtime cache.
  if (isCrossOrigin(request.url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(RUNTIME_CACHE);
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((res) => {
            if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone());
            return res;
          })
          .catch(() => null);
        return cached || (await network) || Response.error();
      })()
    );
    return;
  }

  // Same-origin static assets: cache-first.
  if (url.pathname.includes('/icons/') || /\.(css|js|svg|png|wasm|webmanifest)$/.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  event.respondWith(networkFirst(request));
});
