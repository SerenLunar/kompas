const CACHE_NAME = 'kompas-v2.2.0';
const ASSETS = [
  './',
  './index.html',
  './dil.css?v=2.2.0',
  './styles.css?v=2.2.0',
  './app.js?v=2.2.0',
  './manifest.json',
  './zencir.svg',
  './ulduz.svg',
  './qu.png',
  './fonts/eb-garamond-italic-latin.woff2',
  './fonts/eb-garamond-italic-latin-ext.woff2',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const requests = ASSETS.map((url) => new Request(url, { cache: 'reload' }));
      await Promise.all(
        requests.map(async (req) => {
          const res = await fetch(req);
          if (res && res.ok) {
            await cache.put(req, res);
          }
        })
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    event.respondWith(
      fetch(request).catch(() => caches.match(request))
    );
    return;
  }

  event.respondWith(
    fetch(new Request(request, { cache: 'no-cache' }))
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then((exact) => exact || caches.match(request, { ignoreSearch: true }))
      )
  );
});
