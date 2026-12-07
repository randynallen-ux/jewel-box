// Brooke's Jewel Box service worker: works offline from the last copy, and
// shows notifications when Randy sends a suggestion.
const CACHE = 'jewelbox-v1';
const SHELL = [
  './', './index.html', './css/app.css', './manifest.webmanifest',
  './js/app.js', './js/data.js', './js/util.js', './js/push.js', './js/config.js',
  './icons/icon-192.png', './icons/badge-96.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Network first for our own files, so an update shows up on the next open.
// The cached copy is only for when there's no connection.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    try {
      // no-cache: always ask GitHub for a newer copy (a cheap 304 when unchanged).
      const fresh = req.mode === 'navigate'
        ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })
        : new Request(req, { cache: 'no-cache' });
      const res = await fetch(fresh);
      // A shared link arrives as ?title=...&url=...; keep only the plain page in the cache.
      if (res.ok && !new URL(req.url).search) (await caches.open(CACHE)).put(req, res.clone());
      return res;
    } catch {
      return (await caches.match(req, { ignoreSearch: true })) || (await caches.match('./index.html'));
    }
  })());
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { title: "Brooke's Jewel Box", body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(d.title || "Brooke's Jewel Box", {
    body: d.body || '',
    icon: './icons/icon-192.png',
    badge: './icons/badge-96.png',
    tag: d.tag || undefined,
    data: { route: d.route || '' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const route = e.notification.data?.route || '';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === location.origin) {
        await w.focus();
        w.postMessage({ route });
        return;
      }
    }
    await self.clients.openWindow(`./${route ? `#${route}` : ''}`);
  })());
});
