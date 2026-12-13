// Searchkeep service worker: makes the dashboard installable and keeps Vite's hashed bundles
// (/assets/*, never changed once built) in a cache so an installed app starts fast.
//
// Everything else goes straight to the network, untouched: pages, /api/*, /mcp, /setup and
// Cloudflare Access (/cdn-cgi/*). Data is never cached here, so the dashboard never shows stale
// numbers, and an expired Access session still redirects to the login page as before.
const CACHE = 'searchkeep-assets-v1';
const MAX_ENTRIES = 120;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('searchkeep-') && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/assets/')) return;
  event.respondWith(fromCache(req, event));
});

async function fromCache(req, event) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // Only real bundles: not a redirect to Access, not the HTML fallback for an unknown path.
  const type = res.headers.get('content-type') ?? '';
  if (res.status === 200 && res.type === 'basic' && !res.redirected && !type.startsWith('text/html')) {
    event.waitUntil(cache.put(req, res.clone()).then(() => trim(cache)));
  }
  return res;
}

/** Drops the oldest bundles so files from old deploys do not pile up. */
async function trim(cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) await cache.delete(key);
}
