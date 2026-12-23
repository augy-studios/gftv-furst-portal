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

const VERSION = '2026-12-23.3';
const PREFIX = 'gftv-furst-';
const CACHE = PREFIX + VERSION;
const DATA_CACHE = 'furst-data-v1';
const FLAGS_CACHE = 'furst-flags-v1';

const PRECACHE = [
  '/',
  '/privacy',
  '/about',
  '/css/liquid-glass.css',
  '/style.css',
  '/css/app.css',
  '/css/alerts.css',
  '/css/tour.css',
  '/css/home.css',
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
  '/js/glass.js',
  '/js/glass-blobs.js',
  '/js/glass-page.js',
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
  '/js/push-errors.js',
  '/js/blob-image.js',
  '/js/suggest.js',
  '/js/privacy.js',
  '/js/about.js',
  '/js/linked-text.js',
  '/js/tour.js',
  '/js/app.js',
  '/js/list.js',
  '/js/pages.js',
  '/js/calendar.js',
  '/js/detail.js',
  '/js/spotlight.js',
  '/js/photos.js',
  '/js/section-links.js',
  // HelloSmile in the home hero and the empty states.
  '/images/hellosmile-256.webp',
  '/images/hellosmile-512.webp',
  // The home photo strip, so it is whole offline (about 570 KB in all).
  '/images/cons/infurnity-2023.webp',
  '/images/cons/beastages-2024.webp',
  '/images/cons/thaitails-2024.webp',
  '/images/cons/qfc-2024.webp',
  '/images/cons/furum-2024-panel.webp',
  '/images/cons/furum-2024-group.webp',
  '/images/cons/mff-2024.webp',
  '/images/cons/furry-tea-party-2025.webp',
  '/images/cons/furfesta-2025.webp',
  '/images/cons/infurnity-2025.webp',
  '/images/cons/furry-tea-party-2026.webp',
  '/images/meets/pizza-by-the-bay.webp',
  '/images/meets/ndp-fireworks.webp',
  '/images/meets/going-in-circles.webp',
  '/images/meets/plush-friends.webp',
  '/images/meets/hellosmile-team-id.webp',
];

// Downloads a file for the precache. A redirected response cannot be served to a navigation, so store a clean copy.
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
    caches.keys().then((cacheNames) =>
      Promise.all(
        cacheNames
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
  let payload = {};
  try {
    if (event.data) {
      payload = event.data.json();
    }
  } catch {
    payload = {};
  }

  let title = 'GFTV FURST';
  if (typeof payload.title === 'string' && payload.title) {
    title = payload.title;
  }

  // Only same-origin paths ever reach the notification: an icon must be one
  // of our own files, and the link must stay on this site.
  let iconPath = '/GFC-192.png';
  if (typeof payload.icon === 'string' && payload.icon.startsWith('/') && !payload.icon.startsWith('//')) {
    iconPath = payload.icon;
  }

  let bodyText = '';
  if (typeof payload.body === 'string') {
    bodyText = payload.body;
  }
  let linkPath = '/';
  if (typeof payload.url === 'string') {
    linkPath = payload.url;
  }

  const notificationOptions = {
    body: bodyText,
    icon: iconPath,
    badge: '/GFC-192.png',
    data: { url: linkPath },
  };
  if (typeof payload.tag === 'string' && payload.tag) {
    notificationOptions.tag = payload.tag;
    notificationOptions.renotify = true;
  }
  event.waitUntil(self.registration.showNotification(title, notificationOptions));
});

// The link stored in a notification, resolved against this site. Anything on
// another origin, or unparseable, becomes the home page.
function notificationTarget(notification) {
  let target = new URL('/', self.location.origin);
  try {
    let linkPath = '/';
    if (notification.data && notification.data.url) {
      linkPath = notification.data.url;
    }
    const wanted = new URL(linkPath, self.location.origin);
    if (wanted.origin === self.location.origin) {
      target = wanted;
    }
  } catch {
    /* a bad link opens the home page */
  }
  return target;
}

// Tapping one opens the site: the open window if there is one, otherwise a new one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = notificationTarget(event.notification);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const openWindow = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (!openWindow) {
        return self.clients.openWindow(target.href);
      }
      // Navigate the open window to the link as well as focusing it, so a
      // tap on a digest lands on #week even if the site was already open.
      if ('navigate' in openWindow) {
        return openWindow.navigate(target.href).then(
          (movedWindow) => focusWindow(movedWindow, openWindow),
          () => openWindow.focus()
        );
      }
      return openWindow.focus();
    })
  );
});

// Focuses the window navigate() returned, or the original one when navigate
// returned nothing (a window we may not control).
function focusWindow(movedWindow, originalWindow) {
  if (movedWindow) {
    return movedWindow.focus();
  }
  return originalWindow.focus();
}

// /privacy, /privacy/ and /privacy.html are the same page, so they all
// reduce to the same key.
function pageKey(url) {
  let path = url.pathname.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
  if (path.length > 1) {
    path = path.replace(/\/$/, '');
  }
  return path;
}

// The answer for an API call made while offline: a 503 with a small JSON body
// the page can recognise.
function offlineJson() {
  return new Response(JSON.stringify({ ok: false, error: 'offline' }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  });
}

// A copy of a saved answer with a header telling the page it is old data
// served because the network could not be reached.
function markAsSaved(savedResponse) {
  const headers = new Headers(savedResponse.headers);
  headers.set('X-Furst-Cache', 'offline');
  return new Response(savedResponse.body, {
    status: savedResponse.status,
    statusText: savedResponse.statusText,
    headers,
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
    const savedResponse = await cache.match(request.url);
    if (savedResponse) {
      return markAsSaved(savedResponse);
    }
    return offlineJson();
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
      caches.match(request).then(async (cachedFlag) => {
        if (cachedFlag) {
          return cachedFlag;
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
    const pageName = pageKey(url);
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE);
        // /con/:id is the home page with a con open, so any path that is not
        // /privacy or /about falls back to the home page.
        let fallbackPage = '/';
        if (pageName === '/privacy' || pageName === '/about') {
          fallbackPage = pageName;
        }
        const cachedPage = await cache.match(fallbackPage);
        if (cachedPage) {
          return cachedPage;
        }
        return Response.error();
      })
    );
    return;
  }

  // Everything else on this origin: cache first, then network, keeping a copy
  // of anything new so it is there next time.
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cachedResponse = await cache.match(request, { ignoreSearch: true });
      if (cachedResponse) {
        return cachedResponse;
      }
      const response = await fetch(request);
      if (response.ok && !response.redirected) {
        cache.put(request, response.clone());
      }
      return response;
    })
  );
});
