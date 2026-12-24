const CACHE_NAME = 'jp-study-v11';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css?v=11',
  './app.js?v=11',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './data/audio_manifest.js?v=11',
  './data/lesson1.js',
  './data/lesson2.js',
  './data/lesson3.js',
  './data/lesson4.js',
  './data/lesson5.js',
  './data/lesson6.js',
  './data/lesson7.js',
  './data/lesson8.js',
  './data/lesson9.js',
  './data/lesson10.js',
  './data/lesson11.js',
  './data/lesson12.js',
  './data/lesson13.js',
  './data/lesson14.js',
  './data/lesson15.js',
  './data/lesson16.js',
  './data/lesson17.js',
  './data/lesson18.js',
  './data/lesson19.js',
  './data/lesson20.js',
  './data/lesson21.js',
  './data/lesson22.js',
  './data/lesson23.js',
  './data/lesson24.js',
  './data/units.js',
  './data/kosoado.js',
  './data/categories.js?v=11'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(CORE_ASSETS.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Audio files are content-hashed: Cache-First for instant offline playback
  if (url.pathname.includes('/audio/')) {
    event.respondWith(
      caches.match(event.request).then(cached => {
        if (cached) return cached;
        return fetch(event.request).then(resp => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
          }
          return resp;
        });
      })
    );
    return;
  }

  // App code & lesson data: Network-First (bypassing GitHub Pages 10-min HTTP cache), offline fallback to cache
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then(resp => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return resp;
      })
      .catch(() => caches.match(event.request))
  );
});
