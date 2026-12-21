// Keeps a copy of the app's own files so it opens without a network.
// Network first: a new version shows the next time the app is opened with a connection.
// Requests to other hosts (SL, Trafiklab, Google) are never touched.

const CACHE = 'shell-v19';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'motion.css',
  'app.js',
  'src/geo.js',
  'src/stops.js',
  'src/store.js',
  'src/map.js',
  'src/heading.js',
  'src/places.js',
  'src/time.js',
  'src/lines.js',
  'src/icons.js',
  'src/gtfs-rt.js',
  'src/vehicles.js',
  'src/shapes.js',
  'src/metro-net.js',
  'src/track.js',
  'src/trouble.js',
  'src/countdown.js',
  'src/backup.js',
  'src/connections.js',
  'src/nearby.js',
  'fonts/instrument-sans-latin-400-normal.woff2',
  'fonts/instrument-sans-latin-500-normal.woff2',
  'fonts/instrument-sans-latin-600-normal.woff2',
  'fonts/jetbrains-mono-latin-400-normal.woff2',
  'fonts/jetbrains-mono-latin-500-normal.woff2',
  'src/providers/trafiklab.js',
  'src/providers/sl.js',
  'src/providers/sl-data.js',
  'manifest.webmanifest',
  'icons/icon-180.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(request, { cache: 'no-cache' })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))),
  );
});
