// GFTV FURST service worker.
//
// Precaches the app shell, and never activates a new version on its own: it
// installs, then waits until the page sends "skip-waiting" from the update
// bar. See update-bar-spec.md. `node scripts/check-sw.js` fails if
// skipWaiting() or clients.claim() appears anywhere outside that handler.
//
// Bump VERSION on every deploy that changes anything below or anything in
// PRECACHE. The browser compares this file byte for byte; if nothing here
// changes, nobody is told.
//
// What is cached, and how:
// - The shell (PRECACHE): saved at install, served cache first.
// - /api/furcons: network first, with the last good answer kept in DATA_CACHE
//   so the list still opens offline. That cache is not tied to VERSION, so a
//   deploy does not empty somebody's saved convention list.
// - Country flags (/assets/flags/): saved the first time they are used, in
//   FLAGS_CACHE, also outside VERSION. There are hundreds; only a handful are
//   ever on screen.
// - Every other /api/ route (devices, Telegram link, calendar feed): never
//   cached. Offline they answer 503 JSON so the page can say so.
// - Other origins (Google Analytics): left to the browser.
// - Navigations: network first, so a visitor sees the latest page when online;
//   offline, the cached shell. /con/:id is the home page with a con open, so
//   it falls back to '/'.

const VERSION = '2026-12-20.1';
const PREFIX = 'gftv-furst-';
const CACHE = PREFIX + VERSION;
const DATA_CACHE = 'furst-data-v1';
const FLAGS_CACHE = 'furst-flags-v1';

const PRECACHE = [
  '/',
  '/privacy',
  '/style.css',
  '/css/app.css',
  '/css/alerts.css',
  '/css/tour.css',
  '/manifest.json',
  '/favicon.ico',
  '/gftv-flag.png',
  '/GFC-180.png',
  '/GFC-192.png',
  '/GFC-512.png',
  '/assets/fonts/ProximaNova-Regular.woff2',
  '/assets/i18n/i18n.js',
  '/assets/i18n/locales.js',
  '/assets/i18n/switcher.js',
  '/assets/i18n/boot.js',
  // The locale files are imported statically in locales.js, so they are
  // precached here too. The service worker does not know which locale the
  // person will pick, so it saves them all.
  '/assets/i18n/en.json',
  '/assets/i18n/zh.json',
  '/assets/i18n/ms.json',
  '/assets/i18n/ta.json',
  '/assets/i18n/tl.json',
  '/assets/i18n/id.json',
  // The six language flags, so the picker is complete offline.
  '/assets/flags/gb.svg',
  '/assets/flags/cn.svg',
  '/assets/flags/my.svg',
  '/assets/flags/in.svg',
  '/assets/flags/ph.svg',
  '/assets/flags/id.svg',
  '/js/theme.js',
  '/js/prepaint.js',
  '/js/icons.js',
  '/js/ui.js',
  '/js/official-bar.js',
  '/js/update-bar.js',
  '/js/analytics.js',
  '/js/theme-modal.js',
  '/js/data.js',
  '/js/format.js',
  '/js/follows.js',
  '/js/alerts.js',
  '/js/tour.js',
  '/js/app.js',
  '/js/list.js',
  '/js/calendar.js',
  '/js/detail.js',
];

// A redirected response cannot be served to a navigation, so store a clean copy.
async function fetchForCache(url) {
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`precache ${url}: ${response.status}`);
  }
  if (!response.redirected) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(await response.blob(), { status: 200, headers });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      await Promise.all(PRECACHE.map(async (url) => cache.put(url, await fetchForCache(url))));
    })
  );
  // No skipWaiting() here. The update bar asks for it.
});

self.addEventListener('activate', (event) => {
  // Delete the app shell caches of earlier versions. Only names that start
  // with PREFIX are touched, so the saved convention list and flags stay.
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((cacheName) => cacheName.startsWith(PREFIX) && cacheName !== CACHE)
          .map((cacheName) => caches.delete(cacheName))
      )
    )
  );
  // No clients.claim() here either; see the message handler.
});

self.addEventListener('message', (event) => {
  // The page sends either a plain string or an object with a type. Data that
  // is null or undefined has no type.
  let type;
  if (typeof event.data === 'string') {
    type = event.data;
  } else if (event.data !== null && event.data !== undefined) {
    type = event.data.type;
  }

  // The only place either of these is ever called.
  if (type === 'skip-waiting') {
    event.waitUntil(self.skipWaiting().then(() => self.clients.claim()));
  }
});

// Web push. The payload is JSON: { title, body, url, tag, icon }. A message
// with no usable payload still shows something, since a browser may revoke a
// subscription whose pushes show nothing.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'GFTV FURST';
  // Only same-origin paths ever reach the notification: an icon must be one
  // of our own files, and the link must stay on this site.
  const icon = typeof data.icon === 'string' && data.icon.startsWith('/') && !data.icon.startsWith('//') ? data.icon : '/GFC-192.png';
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon,
    badge: '/GFC-192.png',
    data: { url: typeof data.url === 'string' ? data.url : '/' },
  };
  if (typeof data.tag === 'string' && data.tag) {
    options.tag = data.tag;
    options.renotify = true;
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

// Tapping one opens the site: the open window if there is one, otherwise a new one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target = new URL('/', self.location.origin);
  try {
    const wanted = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
    if (wanted.origin === self.location.origin) {
      target = wanted;
    }
  } catch {
    /* a bad link opens the home page */
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        // Navigate the open window to the link as well as focusing it, so a
        // tap on a digest lands on #week even if the site was already open.
        if ('navigate' in open) {
          return open.navigate(target.href).then((moved) => (moved || open).focus(), () => open.focus());
        }
        return open.focus();
      }
      return self.clients.openWindow(target.href);
    })
  );
});

// /privacy, /privacy/ and /privacy.html are the same page.
function pageKey(url) {
  let path = url.pathname.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
  if (path.length > 1) {
    path = path.replace(/\/$/, '');
  }
  return path;
}

function offlineJson() {
  return new Response(JSON.stringify({ ok: false, error: 'offline' }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  });
}

// The convention list: the network first, remembering each good answer, and
// the saved one when there is no network.
async function furconsNetworkFirst(event, request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      event.waitUntil(cache.put(request.url, response.clone()));
    }
    return response;
  } catch {
    const saved = await cache.match(request.url);
    return saved || offlineJson();
  }
}

// Every GET request. Anything that is not a GET is left to the browser.
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  if (url.pathname === '/api/furcons') {
    event.respondWith(furconsNetworkFirst(event, request));
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request).catch(() => offlineJson()));
    return;
  }

  // Flags: cache first, saved on first use.
  if (url.pathname.startsWith('/assets/flags/')) {
    event.respondWith(
      caches.match(request).then(async (hit) => {
        if (hit) {
          return hit;
        }
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(FLAGS_CACHE);
          event.waitUntil(cache.put(request, response.clone()));
        }
        return response;
      })
    );
    return;
  }

  if (url.pathname === '/sw.js') {
    return;
  }

  if (request.mode === 'navigate') {
    const key = pageKey(url);
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE);
        // /con/:id is the home page with a con open, so any path that is not
        // /privacy falls back to the home page.
        const page = key === '/privacy' ? '/privacy' : '/';
        const cached = await cache.match(page);
        return cached || Response.error();
      })
    );
    return;
  }

  // Everything else on this origin: cache first, then network, keeping a copy
  // of anything new so it is there next time.
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) {
        return cached;
      }
      const response = await fetch(request);
      if (response.ok && !response.redirected) {
        cache.put(request, response.clone());
      }
      return response;
    })
  );
});
