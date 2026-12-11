// The service worker. It keeps the app's files so Dohrao opens with no connection, keeps pictures
// and played audio, and shows reminder pushes.
//
// The app's files live in one cache per version (`app-<version>`), downloaded whole before use.
// Each open page is pinned to the version its page came from, and gets only that version's files
// until it reloads, so a page never runs a mix of old and new files after a deploy.

importScripts('js/sw-logic.js');

const logic = self.swLogic;
const scope = () => self.registration.scope;
const PIN_GRACE = 60 * 1000;

// Which version each page loaded from: client id → { version, at }. Kept in memory and mirrored to
// meta-v1, since the browser stops an idle worker and a restarted one must still know.
let pinsLoaded = null;
function pins() {
  pinsLoaded ??= caches.open(logic.META_CACHE)
    .then((meta) => meta.match(logic.marker(scope(), '__pins')))
    .then((stored) => (stored ? stored.json() : {}))
    .catch(() => ({}))
    .then((entries) => new Map(Object.entries(entries)));
  return pinsLoaded;
}

async function savePins() {
  const map = await pins();
  const meta = await caches.open(logic.META_CACHE);
  await meta.put(logic.marker(scope(), '__pins'), new Response(JSON.stringify(Object.fromEntries(map))));
}

async function pin(clientId, version) {
  if (!clientId || !version) return;
  (await pins()).set(clientId, { version, at: Date.now() });
  await savePins().catch(() => {});
}

/** The version a page is pinned to, or null when the worker never saw it load. */
async function pinned(clientId) {
  return (clientId && (await pins()).get(clientId)?.version) || null;
}

/**
 * The versions open pages still use. Pins of closed pages are dropped, except fresh ones: a page
 * being navigated to is pinned before the browser lists it as open.
 */
async function inUse() {
  const open = new Set((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).map((client) => client.id));
  const map = await pins();
  const now = Date.now();
  for (const [id, entry] of map) if (!open.has(id) && now - entry.at > PIN_GRACE) map.delete(id);
  await savePins().catch(() => {});
  return [...map.values()].map((entry) => entry.version);
}

// One update at a time; a page told of a new version reloads into it at a safe moment.
let updating = null;
let lastCheck = 0;
function update() {
  updating ??= logic.updateApp({ caches, fetch: (url, init) => fetch(url, init), scope: scope(), inUse })
    .then(async (result) => {
      if (!result.changed) return;
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) client.postMessage({ type: 'app-updated', version: result.version });
    })
    .finally(() => { updating = null; });
  return updating;
}

/** Check for a new version without holding up the answer: on each launch, else every 10 minutes. */
function checkSoon(event, launch) {
  if (!logic.checkDue(launch, Date.now(), lastCheck)) return;
  lastCheck = Date.now();
  event.waitUntil(update().catch(() => {}));
}

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
  // Not inside waitUntil: until activate settles, every request from the page would wait on the
  // whole download. Should the browser stop the worker first, the next request starts it again.
  lastCheck = Date.now();
  update().catch(() => {});
});

async function appFile(event) {
  const request = event.request;
  const launch = request.mode === 'navigate';
  checkSoon(event, launch);
  // A launch gets the current version and is pinned to it; anything else gets its page's version.
  const current = await logic.currentVersion(caches, scope()).catch(() => null);
  const version = launch ? current : (await pinned(event.clientId)) ?? current;
  if (version) {
    const key = launch ? new URL('index.html', scope()).href : request;
    const cached = await caches.match(key, { cacheName: logic.appCacheName(version), ignoreSearch: true, ignoreVary: true }).catch(() => null);
    if (cached) {
      if (launch && event.resultingClientId) event.waitUntil(pin(event.resultingClientId, version));
      return cached;
    }
  }
  return fetch(request);
}

/** Cache first, for files that never change under the same address. */
function kept(event, cacheName) {
  return logic.cacheFirst({
    caches,
    fetch: (request) => fetch(request),
    request: event.request,
    cacheName,
    waitUntil: (promise) => event.waitUntil(promise),
  });
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const kind = logic.kindOf(url, scope());
  // A Home Screen app brought back from the background loads no page, so any request of the
  // app's (its check of the server, a picture) is a chance to look for a new version.
  if (kind !== 'app' && logic.inScope(url, scope())) checkSoon(event, false);
  if (kind === 'app') event.respondWith(appFile(event));
  else if (kind === 'media') event.respondWith(kept(event, logic.MEDIA_CACHE));
  else if (kind === 'tts') event.respondWith(kept(event, logic.TTS_CACHE));
  // Anything else goes to the network untouched.
});

self.addEventListener('message', (event) => {
  const data = event.data ?? {};
  const id = event.source?.id;
  if (data.type === 'version?' && event.ports?.[0]) {
    const port = event.ports[0];
    // Without a pin (a browser that does not say which page a launch is for), the current version
    // is what the page was just served; the page's hello then pins it.
    event.waitUntil(pinned(id)
      .then(async (version) => version ?? (await logic.currentVersion(caches, scope())))
      .catch(() => null)
      .then((version) => port.postMessage({ type: 'version', version })));
  } else if (data.type === 'hello' && typeof data.version === 'string') {
    event.waitUntil(pin(id, data.version));
  }
});

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data?.json() ?? {};
  } catch {
    // Not JSON; show the plain default below.
  }
  event.waitUntil(
    self.registration.showNotification(message.title ?? 'Dohrao', {
      body: message.body ?? '',
      tag: 'reminder',
      renotify: true,
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      data: { url: message.url ?? './' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => client.url.startsWith(self.registration.scope));
      if (!open) return self.clients.openWindow('./');
      // Take the open window to the app's home too, where the cards are waiting.
      const home = new URL('./', self.registration.scope).href;
      return (open.navigate ? open.navigate(home).catch(() => open) : Promise.resolve(open)).then((client) => (client ?? open).focus());
    }),
  );
});
