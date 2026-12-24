/* Install a versioned, internally consistent offline app. */
const CACHE = 'snowgauge-app-v15';
const VERSION = '2026-12-24a';
const FILES = ['./', './index.html', './usb.html', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './apple-touch-icon.png', './favicon.png', './logo_dark.png',
  ...['app', 'records', 'usb', 'smp', 'cbor'].map(name => './' + name + '.js?v=' + VERSION)];
self.addEventListener('install', e => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(FILES.map(f => new Request(new URL(f, self.location), {cache: 'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('snowgauge-app-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  // Keep HTML, transport and decoder from one release together.
  e.respondWith(caches.open(CACHE).then(async c => (await c.match(e.request, {ignoreSearch: e.request.mode === 'navigate'})) || fetch(e.request)));
});
