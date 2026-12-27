// Service worker: app shell works offline; map assets are cache-first so saved areas
// keep working without a connection.
const MAP_CACHE = 'tabi-map-v1';
const SHELL = [
  '/', '/index.html', '/app.css', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png',
  '/js/main.js', '/js/store.js', '/js/ui.js', '/js/map.js', '/js/cluster-motion.js', '/js/presshold.js', '/js/itinerary.js', '/js/settings.js',
  '/js/place.js', '/js/add.js', '/js/parsers.js', '/js/location.js', '/js/offline.js',
  '/js/sheetdrag.js',
  '/js/navbar.js',
  '/js/zoomlock.js', '/js/photozoom.js',
  '/changelog.json', '/js/changelog.js', '/js/whatsnew.js',
  '/js/devview.js',
  '/js/memarker.js',
  '/js/legs.js', '/js/leaveby.js',
  '/js/money.js', '/js/groups.js', '/js/tour.js', '/js/receipt.js', '/js/ocr.js', '/js/friends.js',
  '/js/notifications.js', '/js/photo.js', '/js/fx.js', '/js/owntracks.js', '/js/account.js', '/js/tooltip.js', '/js/notifpage.js', '/js/reactions.js', '/js/push.js', '/js/emoji.js', '/js/photos.js', '/js/stays.js', '/js/chat.js', '/js/android.js', '/js/basemap.js',
  '/js/ready.js', '/js/readycheck.js',
  '/js/weather.js', '/js/nearby.js', '/js/hours.js', '/js/polls.js', '/js/backstack.js', '/js/nearby-kinds.js', '/js/meetups.js', '/js/meetup-text.js',
  '/js/games.js', '/js/games/connect4.js', '/js/games/pool.js', '/js/games/pool-shots.js', '/js/games/pool-shots2.js', '/js/poolview.js', '/js/poolballs.js', '/js/poolcheck.js', '/js/games/temari.js', '/js/temariview.js', '/js/games/golf.js', '/js/golfview.js', '/js/games/battleship.js', '/js/battleshipview.js',
  '/vendor/maplibre-gl/maplibre-gl.mjs', '/vendor/maplibre-gl/maplibre-gl.css',
  '/vendor/maplibre-gl/maplibre-gl-worker.mjs',
  '/vendor/fflate/browser.js',
];

// ---------- the saved app, one cache per version (2.7.0) ----------
// Opening Tabi used to ask the server about every one of these files, each time: seconds on a slow
// connection. Now the page itself still comes from the server, and says which version it is; if that
// version is saved here in full, everything else comes straight from the phone.
//
// Files say which version they belong to (X-Tabi-Build), and only go into that version's cache, so two
// versions never mix, even while an update is going out or a backup server is a version behind. A version
// that isn't complete yet is loaded from the server as before, and saved in the background.
const PREFIX = 'tabi-shell-';
const META = `${PREFIX}meta`;            // remembers which version the open page is (this worker is often restarted)
const DONE = '/__saved';                  // in a version's cache once all of SHELL is there
const HTML_WAIT_MS = 3500;                // a page this slow to arrive: open the saved one instead
const cacheOf = (build) => PREFIX + build;
const buildOf = (res) => res.headers.get('X-Tabi-Build') || '';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The phone's storage can fail or never answer (iOS does both after an app has slept a long time). That must
// never stop Tabi opening: every use of it on the way to a page or a file gets a moment at most, and after one
// failure this worker goes straight to the server. (2.7.0 waited for storage every time: TA-82.)
const STORE_WAIT_MS = 1500;
let storeOk = true;
async function fromStore(work, otherwise, { ms = STORE_WAIT_MS, last = false } = {}) {
  if (!storeOk && !last) return otherwise;
  const late = Symbol('late');
  try {
    const r = await Promise.race([work(), wait(ms).then(() => late)]);
    if (r !== late) return r;
  } catch { /* storage failed */ }
  storeOk = false;
  return otherwise;
}

let serving; // the version of the page opened last
async function servingBuild() {
  if (serving === undefined) serving = await (await (await caches.open(META)).match('/build'))?.text() || '';
  return serving;
}
// Known at once, for the files the page is about to ask for; written down on the side
function setServing(build) {
  if (serving === build) return Promise.resolve();
  serving = build;
  return caches.open(META).then((c) => c.put('/build', new Response(build)));
}
const complete = new Set();
async function isComplete(build) {
  if (!build) return false;
  if (complete.has(build)) return true;
  if (!(await caches.has(cacheOf(build)))) return false;
  const done = await (await caches.open(cacheOf(build))).match(DONE);
  if (!done || await done.text() !== SHELL.join()) return false; // none, or saved by a worker with another list
  complete.add(build);
  return true;
}

// Save a version in full. One missing or slow file leaves it incomplete, and the next visit tries again.
const saving = new Map();
function save(build) {
  if (!saving.has(build)) saving.set(build, saveNow(build).catch(() => false).finally(() => saving.delete(build)));
  return saving.get(build);
}
async function saveNow(build) {
  if (await isComplete(build)) return true;
  const c = await caches.open(cacheOf(build));
  const ok = await Promise.all(SHELL.map(async (u) => {
    if (await c.match(u)) return true;
    try {
      const r = await fetch(u, { cache: 'no-cache', signal: AbortSignal.timeout(20000) });
      if (!r.ok || buildOf(r) !== build) return false;
      await c.put(u, r);
      return true;
    } catch { return false; }
  }));
  if (!ok.every(Boolean)) return false;
  await c.put(DONE, new Response(SHELL.join()));
  for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== META && k !== cacheOf(build)) { await caches.delete(k); complete.delete(k.slice(PREFIX.length)); }
  return true;
}

self.addEventListener('install', (e) => {
  const prepare = async () => { // the first visit: save the app now, so it opens offline next time
    const build = buildOf(await fetch('/', { cache: 'no-cache', signal: AbortSignal.timeout(15000) }));
    if (build) { await save(build); if (!(await servingBuild())) await setServing(build); }
  };
  // Offline, or storage that fails or hangs: take over all the same, and save the app on a later visit
  e.waitUntil(Promise.race([prepare().catch(() => {}), wait(25000)]).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

// Anything saved, whichever version: when there's no connection. The last resort, so storage gets longer.
const anySaved = (key) => fromStore(() => caches.match(key, { ignoreVary: true }), undefined, { ms: 6000, last: true });

async function openPage(e, req) {
  let shown = false; // the saved page went out instead: this version stays until the next visit
  const net = fetch(req).then((res) => {
    const build = buildOf(res);
    if (build && !shown) {
      const noted = setServing(build).catch(() => {});
      // Once the page has settled, so saving doesn't compete with it
      e.waitUntil(noted.then(() => isComplete(build)).then((done) => done || wait(4000).then(() => save(build))).catch(() => {}));
    }
    return res;
  });
  e.waitUntil(net.catch(() => {}));
  const saved = async () => {
    const b = await servingBuild();
    return (await isComplete(b)) ? (await caches.open(cacheOf(b))).match('/index.html') : undefined;
  };
  // Too slow: the saved page, which updates itself if the server turns out to have a newer one (main.js)
  const slow = new URL(req.url).pathname === '/' ? wait(HTML_WAIT_MS).then(() => fromStore(saved)) : new Promise(() => {});
  try {
    const first = await Promise.race([net, slow.then((r) => { shown = !!r; return r; })]);
    return first || await net;
  } catch {
    return (await fromStore(saved)) || (await anySaved('/index.html')) || Response.error();
  }
}
async function appFile(e, req, url) {
  const key = url.pathname;
  const hit = url.search ? undefined : await fromStore(async () => {
    const build = await servingBuild();
    return (await isComplete(build)) ? (await caches.open(cacheOf(build))).match(key, { ignoreVary: true }) : undefined;
  });
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (storeOk && res.ok && !url.search && buildOf(res) && buildOf(res) === serving) { const copy = res.clone(); e.waitUntil(caches.open(cacheOf(serving)).then((c) => c.put(key, copy)).catch(() => {})); }
    return res;
  } catch {
    return (await anySaved(key)) || Response.error();
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    // Receipt images and profile photos never change (new ones get new URLs): keep them for offline viewing.
    if (/^\/api\/(attachments\/[\w-]+|avatars\/[a-f0-9]{64}\.\w+|photos\/f\/[a-f0-9]{64}\.\w+|chat\/f\/[a-f0-9]{64}\.\w+|emoji\/[a-f0-9]{64}\.\w+)$/.test(url.pathname)) {
      e.respondWith(caches.open('tabi-receipts').then(async (c) => (await c.match(req)) || fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; })));
      return;
    }
    if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return;
    e.respondWith(req.mode === 'navigate' ? openPage(e, req) : appFile(e, req, url));
    return;
  }

  // GIFs from KLIPY load straight from KLIPY every time: its terms don't allow keeping copies.
  if (/(^|\.)klipy\.com$/.test(url.hostname)) return;
  // Satellite photos (GSI, Japan) also load live: GSI's terms cover live use, not keeping copies.
  if (url.hostname === 'cyberjapandata.gsi.go.jp') return;
  // Other cross-origin requests from the app are map styles, tiles, sprites and fonts: cache first.
  if (url.protocol === 'https:') {
    e.respondWith((async () => {
      const cache = await caches.open(MAP_CACHE);
      const hit = await cache.match(req.url);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok && (res.type === 'cors' || res.type === 'basic')) cache.put(req.url, res.clone());
        return res;
      } catch {
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })());
  }
});

// ---------- Web Push: notifications while Tabi is closed ----------
// The server only pushes when none of your Tabi windows is on screen. Every push must show a
// notification (browsers require it), so even a malformed one shows something.
function parsePush(text) {
  try { return text ? JSON.parse(text) : {}; } catch { return { body: text || '' }; }
}
async function showPush(d) {
    await self.registration.showNotification(d.title || 'Tabi', {
      body: d.body || 'Something changed in your trip.',
      tag: d.tag || undefined, // the same notification updated (a count going up) replaces itself
      icon: '/icons/icon-192.png', badge: '/icons/badge-96.png',
      timestamp: d.ts || Date.now(),
      data: { url: d.url || '/' },
    });
    if (typeof d.unread === 'number' && self.navigator.setAppBadge) {
      try { await (d.unread ? self.navigator.setAppBadge(d.unread) : self.navigator.clearAppBadge()); } catch { /* not supported */ }
    }
}
self.addEventListener('push', (e) => {
  let text = '';
  try { text = e.data ? e.data.text() : ''; } catch { /* unreadable */ }
  e.waitUntil(showPush(parsePush(text)));
});

// Tapping it opens Tabi at what it's about (or focuses Tabi if it's already open).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin);
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (win) {
      try { await win.focus(); } catch { /* some browsers refuse */ }
      win.postMessage({ t: 'open-notif', id: url.searchParams.get('n') });
      return;
    }
    await self.clients.openWindow(url.href);
  })());
});

// Browsers sometimes renew a subscription on their own: tell the server about the new one.
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    try {
      const { publicKey } = await (await fetch('/api/push/key', { credentials: 'same-origin' })).json();
      const sub = e.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      await fetch('/api/push/subscribe', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
    } catch { /* the app re-registers next time it opens */ }
  })());
});
