// The page, its script and its styles come from one build and are stored together, so the app opens from the phone
// at once, also without a signal, and an old script never meets a new page. A new build is loaded in the background
// and opens at the next start.
const BUILD = { id: 'dev', files: [] }; // `npm run build` fills this in, see vite.config.js
const PREFIX = 'livetrans-';
const CACHE = PREFIX + BUILD.id;
const PAGES = { '/': '/', '/index.html': '/', '/caption': '/caption.html', '/caption.html': '/caption.html' };

const isAsset = (path) => path.startsWith('/assets/'); // the names hold a hash, so the content never changes

/** Stores all files or none. */
async function store() {
  const cache = await caches.open(CACHE);
  await cache.addAll(BUILD.files.map((file) => (isAsset(file) ? file : new Request(file, { cache: 'reload' }))));
}

async function dropOldBuilds() {
  const others = (await caches.keys()).filter((key) => key !== CACHE);
  // The newest old build stays until the next one: a page that is opening right now can still ask for its files.
  await Promise.all(others.slice(0, -1).map((key) => caches.delete(key)));
}

async function fromBuild(event, path) {
  const hit = await (await caches.open(CACHE)).match(path);
  if (hit) return hit;
  event.waitUntil(store().catch(() => {})); // the browser removed the files
  return fetch(event.request);
}

/** Files outside the list, for example a flag. They are stored when they are used. */
async function asset(event) {
  const hit = await caches.match(event.request);
  if (hit) return hit;
  const response = await fetch(event.request);
  if (response.ok) {
    const copy = response.clone();
    event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {}));
  }
  return response;
}

self.addEventListener('install', (event) => {
  // When a file is lost, the install fails. The old worker then keeps its complete files, and the browser tries again later.
  event.waitUntil(store().then(() => self.skipWaiting(), async (err) => {
    // A repaired worker can carry the same files as the running one. Their storage stays.
    if (!await (await caches.open(CACHE)).match('/')) await caches.delete(CACHE);
    throw err;
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(dropOldBuilds().then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // A shortcut opens the stored page with a query, for example /?view=guide.
  const path = request.mode === 'navigate' ? PAGES[url.pathname] : url.pathname;
  if (BUILD.files.includes(path)) event.respondWith(fromBuild(event, path));
  else if (path && isAsset(path)) event.respondWith(asset(event));
});
