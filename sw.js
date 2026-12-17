// Service worker: makes the site installable and lets it open with weak or no signal.
// Network first for everything, so war data is never staler than the live site. The saved copy is used
// only when the network fails. Only this site's own files are handled (not the Worker, fonts or analytics).
const CACHE = 'wt-v1'; // keep the name: changing it would throw away everyone's saved copy
const BADGE_HOST = 'https://api-assets.clashofclans.com';
const MAX_BADGES = 60; // opponents change every war: keep the newest ones only
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET') return;
  // Clan badges come from Supercell's image host. The file name is a hash of the image, so a saved copy never goes stale.
  if (url.origin === BADGE_HOST && url.pathname.startsWith('/badges/')) return event.respondWith(cacheFirst(req));
  if (url.origin !== self.location.origin) return;
  // Town hall icons never change under the same name: serve the saved copy first so they paint at once.
  event.respondWith(url.pathname.includes('/assets/th/') ? cacheFirst(req) : networkFirst(req, url));
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // An image loaded from another site comes back "opaque": it can be saved but its status can't be read
  if (res.ok || res.type === 'opaque') {
    await cache.put(req, res.clone());
    if (new URL(req.url).origin === BADGE_HOST) await trimBadges(cache);
  }
  return res;
}

async function trimBadges(cache) {
  const badges = (await cache.keys()).filter((r) => r.url.startsWith(`${BADGE_HOST}/badges/`));
  for (const old of badges.slice(0, Math.max(0, badges.length - MAX_BADGES))) await cache.delete(old); // oldest first
}

async function networkFirst(req, url) {
  const cache = await caches.open(CACHE);
  try {
    // Ask the server every time for the page, data and other unversioned files (GitHub Pages would otherwise
    // let the phone reuse its copy for 10 minutes, so the installed app could run an old page). Stamped files
    // (?v=…) never change under the same name, so the normal browser cache is fine for them.
    const res = req.mode === 'navigate'
      ? await fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      : await fetch(req, url.searchParams.has('v') ? {} : { cache: 'no-cache' });
    if (res.ok) {
      await cache.put(req, res.clone());
      if (url.searchParams.has('v')) await dropOldVersions(cache, url);
    }
    return res;
  } catch (err) {
    const hit = await cache.match(req) ?? (req.mode === 'navigate' ? await cache.match('./') : undefined);
    if (hit) return markSaved(hit);
    throw err;
  }
}

// Tell the page this came from the saved copy, so it can show the "Offline" note. (navigator.onLine is not
// reliable in an installed iPhone app, so the page goes by this instead.)
function markSaved(res) {
  const headers = new Headers(res.headers);
  headers.set('X-From-Saved-Copy', '1');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// Stamped files (style.css?v=abc) change name on every deploy: keep only the newest copy of each.
async function dropOldVersions(cache, url) {
  for (const old of await cache.keys()) {
    const u = new URL(old.url);
    if (u.pathname === url.pathname && u.search !== url.search) await cache.delete(old);
  }
}

// ---------- War reminders (Web Push from the Worker) ----------
self.addEventListener('push', (event) => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch {}
  event.waitUntil(self.registration.showNotification(msg.title || 'Dark Angel', {
    body: msg.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: msg.tag, // a newer reminder of the same kind replaces the older one
    data: { url: msg.url || './' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || './';
  event.waitUntil((async () => {
    for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      if ('focus' in c) { await c.focus(); if ('navigate' in c) await c.navigate(url).catch(() => {}); return; }
    }
    await self.clients.openWindow(url);
  })());
});
