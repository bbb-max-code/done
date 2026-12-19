// Done Service Worker: nur die App-Dateien offline verfügbar machen (stale-while-revalidate).
// Alles andere – fremde Domains (GitHub-API), andere Pfade, Query-Varianten – geht unverändert ans Netz.
const CACHE = 'done-v3';
const FILES = ['./index.html', './app.js', './app.css', './manifest.webmanifest', './icon-180.png', './icon-512.png'];
const ASSETS = new Set(FILES.map(f => new URL(f, self.location).href));
const INDEX = new URL('./index.html', self.location).href;
const ROOT = new URL('./', self.location).href;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function swr(e, key, req) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(key);
  // no-cache: beim Server nachfragen (ETag), statt bis zu 10 Minuten eine alte HTTP-Cache-Kopie zu nehmen
  const fresh = fetch(typeof req === 'string' ? req : req.url, { cache: 'no-cache' }).then(res => {
    if (res.ok && !res.redirected && res.type === 'basic') cache.put(key, res.clone());
    return res;
  }).catch(() => null);
  if (cached) { e.waitUntil(fresh); return cached; }
  return (await fresh) || Response.error();
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  url.hash = '';
  if (req.mode === 'navigate') {
    // Nur Navigationen auf die App selbst (mit oder ohne Query) bekommen die gecachte index.html.
    const path = url.origin + url.pathname;
    if (path === ROOT || path === INDEX) e.respondWith(swr(e, INDEX, INDEX));
    return;
  }
  if (url.search === '' && ASSETS.has(url.href)) e.respondWith(swr(e, url.href, req));
});
