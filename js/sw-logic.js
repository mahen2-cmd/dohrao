// The service worker's decisions, kept apart from its event handlers so tests can run them.
// A classic script: sw.js loads it with importScripts, so it assigns self.swLogic, no modules.

(function () {
  var MEDIA_CACHE = 'media-v1';
  var TTS_CACHE = 'tts-v1';
  var META_CACHE = 'meta-v1';
  var APP_PREFIX = 'app-';
  var APP_DIRS = ['js/', 'css/', 'vendor/', 'icons/'];

  /**
   * What a request is: 'app' (the app's own files, kept per version), 'media' (pictures, never
   * changed under a name), 'tts' (played audio a deck lets us keep) or 'network' (everything else,
   * including audio downloaded for offline, which the page itself puts in the tts cache).
   */
  function kindOf(url, scope) {
    if (!inScope(url, scope)) return 'network';
    var base = new URL(scope);
    var path = url.pathname.slice(base.pathname.length);
    if (path === '' || path === 'index.html' || path === 'manifest.webmanifest') return 'app';
    if (APP_DIRS.some(function (dir) { return path.startsWith(dir); })) return 'app';
    if (path.startsWith('api/media/') && path.length > 'api/media/'.length) return 'media';
    // A download for offline (download=1) is stored by the page under the played address.
    if (path === 'api/tts' && url.searchParams.get('save') !== '0' && !url.searchParams.has('download')) return 'tts';
    return 'network';
  }

  /** Whether `url` is the app's own: same origin, under the worker's scope. */
  function inScope(url, scope) {
    var base = new URL(scope);
    return url.origin === base.origin && url.pathname.startsWith(base.pathname);
  }

  var CHECK_EVERY = 10 * 60 * 1000;

  /**
   * Whether to look for a new version now: on each launch, else when CHECK_EVERY has passed since
   * `last`. Any request of the app's counts, so a Home Screen app resumed without a launch still looks.
   */
  function checkDue(launch, now, last) {
    return launch || now - last >= CHECK_EVERY;
  }

  /**
   * Cache first, for files that never change under the same address: the kept answer, else the
   * network's, kept when whole. A cache that refuses is passed over, so the file still comes from
   * the network. deps: { caches, fetch, request, cacheName, waitUntil }.
   */
  async function cacheFirst(deps) {
    var cache = null;
    try {
      cache = await deps.caches.open(deps.cacheName);
      var hit = await cache.match(deps.request, { ignoreVary: true });
      if (hit) return hit;
    } catch (e) {
      cache = null;
    }
    var response = await deps.fetch(deps.request);
    // Only a whole answer: a partial (206) one cannot be stored, and errors must be asked again.
    if (cache && response.status === 200) {
      try {
        deps.waitUntil(cache.put(deps.request, response.clone()).catch(function () {}));
      } catch (e) {
        // Not kept this time; the answer still goes back.
      }
    }
    return response;
  }

  function appCacheName(version) {
    return APP_PREFIX + version;
  }

  /** The app caches to delete: every `app-*` cache not in `keep` (a name or a list of names). */
  function pickStale(cacheNames, keep) {
    var kept = Array.isArray(keep) ? keep : [keep];
    return cacheNames.filter(function (name) {
      return name.startsWith(APP_PREFIX) && kept.indexOf(name) === -1;
    });
  }

  /** The key for the worker's own entries (`__complete`, `__current`) inside a cache. */
  function marker(scope, name) {
    return new URL(name, scope).href;
  }

  /** The version in use, or null before the first complete download. */
  async function currentVersion(caches, scope) {
    var meta = await caches.open(META_CACHE);
    var stored = await meta.match(marker(scope, '__current'));
    return stored ? stored.text() : null;
  }

  /**
   * Bring the app's files up to date. Fetches the list; when its version is not cached in full,
   * downloads every file into `app-<version>` and marks it `__complete` last; then makes it current
   * and deletes app caches that neither it nor an open page (`inUse` versions) needs.
   * Any failed request throws before the version becomes current, so the one in use is untouched
   * and the next call tries again. Resolves to { version, changed }.
   */
  async function updateApp(deps) {
    var caches = deps.caches;
    var fetch = deps.fetch;
    var scope = deps.scope;
    var listed = await fetch(new URL('api/app-files', scope).href, { cache: 'no-store' });
    if (!listed.ok) throw new Error('app-files ' + listed.status);
    var list = await listed.json();
    var version = list.version;
    var name = appCacheName(version);
    var cache = await caches.open(name);
    if (!(await cache.match(marker(scope, '__complete')))) {
      for (var i = 0; i < list.files.length; i += 1) {
        var url = new URL(encodeURI(list.files[i]), scope).href;
        // Revalidate, so a file the browser kept from an older version is not stored under this one.
        var response = await fetch(url, { cache: 'no-cache' });
        if (!response.ok) throw new Error(url + ' ' + response.status);
        await cache.put(url, response);
      }
      // A deploy while the files came down could have mixed old and new ones under this name.
      var again = await fetch(new URL('api/app-files', scope).href, { cache: 'no-store' });
      if (!again.ok) throw new Error('app-files ' + again.status);
      var after = (await again.json()).version;
      if (after !== version) throw new Error('version changed during download: ' + version + ' -> ' + after);
      await cache.put(marker(scope, '__complete'), new Response(version));
    }
    var changed = (await currentVersion(caches, scope)) !== version;
    if (changed) await (await caches.open(META_CACHE)).put(marker(scope, '__current'), new Response(version));
    var keep = [name];
    var inUse = deps.inUse ? await deps.inUse() : [];
    inUse.forEach(function (used) { if (used) keep.push(appCacheName(used)); });
    var stale = pickStale(await caches.keys(), keep);
    for (var j = 0; j < stale.length; j += 1) await caches.delete(stale[j]);
    return { version: version, changed: changed };
  }

  self.swLogic = {
    MEDIA_CACHE: MEDIA_CACHE,
    TTS_CACHE: TTS_CACHE,
    META_CACHE: META_CACHE,
    CHECK_EVERY: CHECK_EVERY,
    kindOf: kindOf,
    inScope: inScope,
    checkDue: checkDue,
    cacheFirst: cacheFirst,
    appCacheName: appCacheName,
    pickStale: pickStale,
    marker: marker,
    currentVersion: currentVersion,
    updateApp: updateApp,
  };
})();
