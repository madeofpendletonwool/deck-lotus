/**
 * Offline cache for the life counter. Registered by components/lifeCounter.js with scope /table,
 * so it only ever controls the counter's page, never the rest of the app.
 *
 * Network first, cache as the fallback: online you always get the current build, offline the
 * last one that loaded. API calls are never cached (the counter queues game logs itself).
 */
const CACHE = 'dl-table-v3';
const SHELL = '/table';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(SHELL, { cache: 'no-store' });
      if (res.ok) {
        await cache.put(SHELL, res.clone());
        // The page's own scripts and styles, so a reload works offline from the first visit
        const html = await res.text();
        const urls = [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css|woff2?|png|ico))"/g)].map((m) => m[1]);
        // and the fonts and icons the stylesheets point at (the counter's own font among them)
        for (const css of urls.filter((u) => u.endsWith('.css'))) {
          try {
            const text = await (await fetch(css)).text();
            for (const m of text.matchAll(/url\(["']?(\/[^"')]+\.(?:woff2?|svg|png))["']?\)/g)) urls.push(m[1]);
          } catch {
            // Offline mid-install: the next visit fills the cache
          }
        }
        await Promise.all([...new Set(urls)].map((u) => cache.add(u).catch(() => {})));
      }
    } catch {
      // Offline while installing: the next visit fills the cache
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('dl-table-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

const cacheable = (url) => {
  if (url.origin === self.location.origin) return !url.pathname.startsWith('/api/');
  // Icon font and card art from the CDNs the page uses
  return /(^|\.)jsdelivr\.net$|(^|\.)scryfall\.(io|com)$/.test(url.hostname);
};

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!cacheable(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') cache.put(req.mode === 'navigate' ? SHELL : req, res.clone()).catch(() => {});
      return res;
    } catch (error) {
      const hit = await cache.match(req.mode === 'navigate' ? SHELL : req, { ignoreSearch: req.mode === 'navigate' });
      if (hit) return hit;
      throw error;
    }
  })());
});
