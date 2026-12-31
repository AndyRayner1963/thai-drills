// Service worker.  Three kinds of file:
//   the app itself   cached as one versioned set (version.js); a new version installs quietly and is
//                    used from the next launch
//   audio            cached the first time each sentence is fetched, and kept across versions, so a
//                    sentence is downloaded once
//   the sentence list  fetched fresh when there is a connection, from the cache when there is none
// Requests to other sites (api.github.com) are not touched.

importScripts('version.js');
const VERSION = self.DRILLS_VERSION;
const APP = `drills-app-${VERSION}`;
const AUDIO = 'drills-audio';
const DATA = 'drills-data';
const FILES = [
  './',
  'index.html',
  'app.css',
  'version.js',
  'manifest.webmanifest',
  'js/app.js',
  'js/schedule.js',
  'js/store.js',
  'js/github.js',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(APP).then(cache => cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('drills-app-') && k !== APP).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  event.respondWith((async () => {
    if (path.includes('/audio/')) {
      const cache = await caches.open(AUDIO);
      const hit = await cache.match(req.url);
      if (hit) return hit;
      const res = await fetch(req.url);
      if (res.ok && res.status === 200) cache.put(req.url, res.clone());
      return res;
    }
    if (path.includes('/data/')) {
      const cache = await caches.open(DATA);
      try {
        const res = await fetch(req.url, { cache: 'no-cache' });
        if (res.ok) cache.put(req.url, res.clone());
        return res;
      } catch (e) {
        const hit = await cache.match(req.url);
        if (hit) return hit;
        throw e;
      }
    }
    const cache = await caches.open(APP);
    if (req.mode === 'navigate') {
      const page = await cache.match('index.html');
      if (page) return page;
    }
    const hit = await cache.match(req, { ignoreSearch: true });
    return hit || fetch(req);
  })());
});
