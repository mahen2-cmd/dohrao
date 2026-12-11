import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// js/sw-logic.js is a classic script for the service worker, so load it the way importScripts would.
const context = { self: {}, URL, Response, Promise, encodeURI };
vm.createContext(context);
vm.runInContext(readFileSync(new URL('../js/sw-logic.js', import.meta.url), 'utf8'), context);
const { kindOf, appCacheName, pickStale, updateApp, inScope, checkDue, cacheFirst, CHECK_EVERY, MEDIA_CACHE, TTS_CACHE, META_CACHE } = context.self.swLogic;

const SCOPE = 'https://dohrao.example/';
const kind = (path, scope = SCOPE) => kindOf(new URL(path, scope), scope);

test('the scope root, index.html and the manifest are the app', () => {
  assert.equal(kind(''), 'app');
  assert.equal(kind('index.html'), 'app');
  assert.equal(kind('manifest.webmanifest'), 'app');
});

test('files under js, css, vendor and icons are the app', () => {
  assert.equal(kind('js/app.js'), 'app');
  assert.equal(kind('css/styles.css'), 'app');
  assert.equal(kind('vendor/katex/fonts/KaTeX_Main-Regular.woff2'), 'app');
  assert.equal(kind('icons/icon-192.png'), 'app');
});

test('pictures are media', () => {
  assert.equal(kind('api/media/abc123.png'), 'media');
});

test('audio is tts unless the deck says not to keep it', () => {
  assert.equal(kind('api/tts?text=ol%C3%A1&lang=pt-PT'), 'tts');
  assert.equal(kind('api/tts?text=ol%C3%A1&lang=pt-PT&save=0'), 'network');
});

test('a download goes to the network; the page keeps it under the played address', () => {
  assert.equal(kind('api/tts?text=ol%C3%A1&lang=pt-PT&download=1'), 'network');
});

test('every other api call and unknown paths go to the network', () => {
  assert.equal(kind('api/sync'), 'network');
  assert.equal(kind('api/state'), 'network');
  assert.equal(kind('api/app-files'), 'network');
  assert.equal(kind('api/media'), 'network');
  assert.equal(kind('sw.js'), 'network');
  assert.equal(kind('data/recall.db'), 'network');
  assert.equal(kind('jsx/app.js'), 'network');
});

test('another origin is always the network', () => {
  assert.equal(kindOf(new URL('https://cdn.example/js/app.js'), SCOPE), 'network');
  assert.equal(kindOf(new URL('https://cdn.example/api/media/a.png'), SCOPE), 'network');
});

test('a scope below the root is honoured', () => {
  const scope = 'https://host.example/recall/';
  assert.equal(kind('', scope), 'app');
  assert.equal(kind('js/app.js', scope), 'app');
  assert.equal(kindOf(new URL('https://host.example/js/app.js'), scope), 'network');
});

test('cache names', () => {
  assert.equal(appCacheName('abc123'), 'app-abc123');
  assert.equal(MEDIA_CACHE, 'media-v1');
  assert.equal(TTS_CACHE, 'tts-v1');
  assert.equal(META_CACHE, 'meta-v1');
});

test('pickStale deletes only other app caches', () => {
  const names = ['app-old', 'app-new', 'media-v1', 'tts-v1', 'meta-v1', 'app-older'];
  assert.deepEqual([...pickStale(names, 'app-new')], ['app-old', 'app-older']);
  assert.deepEqual([...pickStale(names, ['app-new', 'app-old'])], ['app-older']);
  assert.deepEqual([...pickStale(['media-v1'], 'app-x')], []);
});

/** A CacheStorage in memory, keyed by URL string. */
function fakeCaches() {
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    const key = (request) => String(request.url ?? request);
    return {
      match: async (request) => store.get(key(request))?.clone(),
      put: async (request, response) => { store.set(key(request), response); },
      keys: async () => [...store.keys()],
    };
  };
  return {
    stores,
    open,
    has: async (name) => stores.has(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
}

/** A fetch answering from `files` (path → body), with `down` paths failing. */
function fakeFetch(version, files, { down = [], offline = false } = {}) {
  const calls = [];
  const fn = async (url) => {
    const path = decodeURI(String(url).slice(SCOPE.length));
    calls.push(path);
    if (offline) throw new TypeError('Failed to fetch');
    if (path === 'api/app-files') return new Response(JSON.stringify({ version, files: Object.keys(files) }));
    if (down.includes(path) || !(path in files)) return new Response('missing', { status: 404 });
    return new Response(files[path]);
  };
  fn.calls = calls;
  return fn;
}

const FILES = { '': '<html>', 'index.html': '<html>', 'js/app.js': 'app', 'js/a b.js': 'spaced' };
const current = async (caches) => (await (await caches.open('meta-v1')).match(`${SCOPE}__current`))?.text();

test('updateApp downloads every file, marks it complete, then makes it current', async () => {
  const caches = fakeCaches();
  const result = await updateApp({ caches, fetch: fakeFetch('v1', FILES), scope: SCOPE });
  assert.deepEqual({ ...result }, { version: 'v1', changed: true });
  const app = caches.stores.get('app-v1');
  assert.ok(app.has(`${SCOPE}__complete`));
  assert.ok(app.has(`${SCOPE}js/a%20b.js`));
  assert.equal(await (await caches.open('app-v1')).match(`${SCOPE}js/app.js`).then((r) => r.text()), 'app');
  assert.equal(await current(caches), 'v1');
});

test('updateApp with the current version complete fetches only the list', async () => {
  const caches = fakeCaches();
  await updateApp({ caches, fetch: fakeFetch('v1', FILES), scope: SCOPE });
  const fetch = fakeFetch('v1', FILES);
  const result = await updateApp({ caches, fetch, scope: SCOPE });
  assert.equal(result.changed, false);
  assert.deepEqual(fetch.calls, ['api/app-files']);
});

test('updateApp asks for the list without the HTTP cache and files revalidated', async () => {
  const caches = fakeCaches();
  const modes = [];
  const inner = fakeFetch('v1', FILES);
  await updateApp({ caches, fetch: (url, init) => { modes.push([String(url).endsWith('api/app-files'), init?.cache]); return inner(url); }, scope: SCOPE });
  assert.ok(modes.every(([list, mode]) => mode === (list ? 'no-store' : 'no-cache')));
  assert.equal(modes.filter(([list]) => list).length, 2);
});

test('a failed download leaves the current cache in use and retries later', async () => {
  const caches = fakeCaches();
  await updateApp({ caches, fetch: fakeFetch('v1', FILES), scope: SCOPE });
  const next = { ...FILES, 'js/app.js': 'app 2' };
  await assert.rejects(updateApp({ caches, fetch: fakeFetch('v2', next, { down: ['js/app.js'] }), scope: SCOPE }));
  assert.equal(await current(caches), 'v1');
  assert.ok(caches.stores.has('app-v1'));
  assert.ok(!caches.stores.get('app-v2')?.has(`${SCOPE}__complete`));

  const result = await updateApp({ caches, fetch: fakeFetch('v2', next), scope: SCOPE });
  assert.equal(result.changed, true);
  assert.equal(await current(caches), 'v2');
  assert.ok(caches.stores.get('app-v2').has(`${SCOPE}__complete`));
});

test('offline, updateApp fails and changes nothing', async () => {
  const caches = fakeCaches();
  await updateApp({ caches, fetch: fakeFetch('v1', FILES), scope: SCOPE });
  await assert.rejects(updateApp({ caches, fetch: fakeFetch('v2', FILES, { offline: true }), scope: SCOPE }));
  assert.equal(await current(caches), 'v1');
  assert.deepEqual(await caches.keys(), ['app-v1', 'meta-v1']);
});

test('updateApp deletes old app caches but keeps the ones open pages use', async () => {
  const caches = fakeCaches();
  await updateApp({ caches, fetch: fakeFetch('v1', FILES), scope: SCOPE });
  await updateApp({ caches, fetch: fakeFetch('v2', FILES), scope: SCOPE, inUse: async () => ['v1'] });
  assert.ok(caches.stores.has('app-v1'));
  await updateApp({ caches, fetch: fakeFetch('v3', FILES), scope: SCOPE, inUse: async () => [] });
  assert.deepEqual((await caches.keys()).filter((name) => name.startsWith('app-')), ['app-v3']);
  await (await caches.open('media-v1')).put(`${SCOPE}api/media/a.png`, new Response('png'));
  await updateApp({ caches, fetch: fakeFetch('v3', FILES), scope: SCOPE, inUse: async () => [] });
  assert.ok(caches.stores.has('media-v1'));
});

test('a complete cache that never became current is made current without downloading again', async () => {
  const caches = fakeCaches();
  await updateApp({ caches, fetch: fakeFetch('v1', FILES), scope: SCOPE });
  await (await caches.open('meta-v1')).put(`${SCOPE}__current`, new Response('v0'));
  const fetch = fakeFetch('v1', FILES);
  const result = await updateApp({ caches, fetch, scope: SCOPE });
  assert.equal(result.changed, true);
  assert.deepEqual(fetch.calls, ['api/app-files']);
  assert.equal(await current(caches), 'v1');
});

test('a deploy during the download is not stored as complete or made current', async () => {
  const caches = fakeCaches();
  await updateApp({ caches, fetch: fakeFetch('v1', FILES), scope: SCOPE });
  // The list says v2, but by the time the files are fetched the server has moved on to v3.
  let lists = 0;
  const v2 = fakeFetch('v2', FILES);
  const v3 = fakeFetch('v3', FILES);
  const midDeploy = (url, init) => {
    if (String(url).endsWith('api/app-files')) lists += 1;
    return (lists > 1 || String(url).endsWith('js/app.js') ? v3 : v2)(url, init);
  };
  await assert.rejects(updateApp({ caches, fetch: midDeploy, scope: SCOPE }));
  assert.equal(await current(caches), 'v1');
  assert.ok(!caches.stores.get('app-v2')?.has(`${SCOPE}__complete`));
});

test('any request of the app\'s is in scope; another origin or a path above it is not', () => {
  assert.equal(inScope(new URL('api/state', SCOPE), SCOPE), true);
  assert.equal(inScope(new URL('api/sync', SCOPE), SCOPE), true);
  assert.equal(inScope(new URL('https://cdn.example/api/state'), SCOPE), false);
  assert.equal(inScope(new URL('https://host.example/api/state'), 'https://host.example/recall/'), false);
});

test('a new version is looked for on each launch, else once in CHECK_EVERY', () => {
  const last = 1_000_000;
  assert.equal(checkDue(true, last + 1, last), true);
  assert.equal(checkDue(false, last + 1, last), false);
  assert.equal(checkDue(false, last + CHECK_EVERY - 1, last), false);
  assert.equal(checkDue(false, last + CHECK_EVERY, last), true);
  // A worker just started has checked never.
  assert.equal(checkDue(false, Date.now(), 0), true);
});

/** A cache store for cacheFirst; `fail` makes open, match or put reject. */
function oneCache({ fail = null, kept = new Map() } = {}) {
  const cache = {
    match: async (request) => { if (fail === 'match') throw new Error('match'); return kept.get(request.url ?? request) ?? undefined; },
    put: async (request, response) => { if (fail === 'put') throw new Error('put'); kept.set(request.url ?? request, response); },
  };
  return { kept, caches: { open: async () => { if (fail === 'open') throw new Error('open'); return cache; } } };
}

function firstDeps(store, status = 200) {
  const fetched = [];
  const waited = [];
  return {
    fetched,
    waited,
    deps: {
      caches: store.caches,
      fetch: async (request) => { fetched.push(request); return new Response('net', { status }); },
      request: 'https://dohrao.example/api/media/a.png',
      cacheName: MEDIA_CACHE,
      waitUntil: (promise) => waited.push(promise),
    },
  };
}

test('cacheFirst answers from the cache, else from the network and keeps a whole answer', async () => {
  const store = oneCache();
  const { deps, fetched, waited } = firstDeps(store);
  assert.equal(await (await cacheFirst(deps)).text(), 'net');
  await Promise.all(waited);
  assert.equal(fetched.length, 1);
  assert.ok(store.kept.has(deps.request));
  assert.equal(await (await cacheFirst(deps)).text(), 'net');
  assert.equal(fetched.length, 1);
});

test('cacheFirst does not keep a partial answer', async () => {
  const store = oneCache();
  const { deps, waited } = firstDeps(store, 206);
  assert.equal((await cacheFirst(deps)).status, 206);
  await Promise.all(waited);
  assert.equal(store.kept.size, 0);
});

test('a cache that refuses still lets the file come from the network', async () => {
  for (const fail of ['open', 'match', 'put']) {
    const store = oneCache({ fail });
    const { deps, fetched, waited } = firstDeps(store);
    const response = await cacheFirst(deps);
    await Promise.all(waited);
    assert.equal(await response.text(), 'net', fail);
    assert.equal(fetched.length, 1, fail);
  }
});
