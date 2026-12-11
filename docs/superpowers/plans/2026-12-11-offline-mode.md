# Offline Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dohrao opens and works fully on a phone with no connection, and uses almost no data when nothing changed elsewhere.

**Architecture:** The service worker keeps a versioned copy of the app's files, plus pictures and played audio. The store keeps the person's collection in IndexedDB and opens from it at once. A content fingerprint (ETag) on `api/state` turns most server checks into a 304. A sync that carries the phone's `base` fingerprint gets the new fingerprint back, but only when the server proves the phone's copy now equals its own.

**Tech Stack:** Plain browser JavaScript (ES modules, no build step), service worker, IndexedDB, Cache API; Node 22 server with built-in SQLite; tests with `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-11-offline-mode-design.md`

## Global Constraints

- No build step and no new npm dependencies.
- The app stays plain HTML, CSS and JavaScript; copy follows `DESIGN.md` and the existing app's plain wording.
- Old app versions must keep working: new request fields are optional and nothing an older app sends is refused. Write this rule into `README.md`.
- An answer given offline is never lost: the existing pending-changes path stays the source of truth until the server takes the changes.
- When in doubt the phone drops its fingerprint, which forces a full download. It never keeps a fingerprint it cannot prove.
- The background server check times out after **8 seconds**.
- While offline, the app retries every **60 seconds** and on the `online` event.
- Pictures and audio download **4 at a time**.
- New audio clips are made one at a time, at most one every **3 seconds** per user, and these requests don't count against the 120/minute `api/tts` limit.
- **Plan change from the spec, section 2:** pending changes stay in `localStorage`, because its writes are synchronous and survive the page being closed at once. They fall back to IndexedDB only when `localStorage` refuses the write (quota). The full copy of the collection goes in IndexedDB. Task 4 updates the spec to say so.

## Review Focus

1. **The phone's copy differs from the server's after a sync** (server-side cleaning, refused ids, given decks, Urdu switches). The server must withhold the fingerprint, so the next check is a full download. Task 2 tests it.
2. **The app is closed straight after an offline answer, then opened offline.** The answer must still be there and must sync later. Task 4 tests it.
3. **The session ends (401) while the phone holds unsent answers.** The app must show the log-in page, keep the pending changes for that user, and send them after the next log-in. Task 4 tests it.
4. **A deploy lands while a phone is mid-study offline.** The phone must never load a mix of old and new files, and must never reload during study. Task 7 tests the cache switch; Task 9 tests the safe-moment rule.
5. **The voice service refuses during an audio download** (429 or 5xx). The download must pause and say so, and pressing it again must skip clips already saved. Task 8 tests it.

---

## File Structure

| File | Responsibility |
|---|---|
| `js/overlay.js` (new) | `overlay(state, changes, skip)`: lays changes over a state. Shared by the store and the server. |
| `server/fingerprint.js` (new) | `fingerprintOf(view, engine)`: the content hash. |
| `server.js` (modify) | ETag/304 on `api/state`; `base` on `api/sync`; `GET api/app-files`; `download=1` on `api/tts`. |
| `tts.js` (modify) | `saved(text, lang)`: whether a clip already exists. |
| `js/localcopy.js` (new) | IndexedDB key-value wrapper with a memory backend for tests. |
| `js/store.js` (modify) | Open from the copy, check in the background, send `base`, keep the fingerprint, track offline state. |
| `js/speech-parts.js` (new) | `sideSpeech`, `speaksSide` and `deckClips`, moved out of `app.js` so they can be tested. |
| `js/offline-media.js` (new) | `mediaNames(cards)` and `prefetch(urls, opts)`. |
| `js/audio-download.js` (new) | Per-deck audio download loop and status. |
| `sw.js` (modify) | Fetch handler: app-file cache by version, media and TTS caches. |
| `js/app.js` (modify) | Startup, offline chip, "needs a connection" messages, audio UI, iPhone hint, safe-moment update. |
| `README.md`, spec (modify) | The old-clients rule; the plan change. |

---

### Task 1: Shared overlay

**Files:**
- Create: `js/overlay.js`
- Modify: `js/store.js:175-201` (`applyLocal` calls `overlay`)
- Test: `tests/overlay.test.js`

**Interfaces:**
- Produces: `overlay(state, changes, skip = new Set()) -> void`. It mutates `state` in place, with exactly today's `applyLocal` semantics: decks and cards are put or deleted, `daily`/`log`/`time` are merged with `mergeCounts`, `settings` is replaced, and reviews are appended. If `state.reviews` or `state.reviewsUndone` is missing, the reviews are skipped, because the server view has none.

- [ ] **Step 1: Write the failing tests.** In `tests/overlay.test.js`:
  - `overlay puts and deletes decks and cards`: deleting a deck drops its cards, and `skip` ids are left alone.
  - `overlay merges counts keeping the larger`: `{ '2026-01-01': 3 }` over `{ '2026-01-01': 5 }` gives 5.
  - `overlay ignores reviews on a state without a review list`.
- [ ] **Step 2: Run `node --test tests/overlay.test.js`.** Expect FAIL (module not found).
- [ ] **Step 3: Implement `js/overlay.js`.** Move the body of `applyLocal` into it, then make `applyLocal(changes, skip)` call `overlay(state, changes, skip)`.
- [ ] **Step 4: Run `node --test`.** Expect all tests PASS, including the existing `sync-client` tests.
- [ ] **Step 5: Commit.** `git commit -m "Move laying changes over a state into its own module"`

### Task 2: Fingerprint on the server

**Files:**
- Create: `server/fingerprint.js`
- Modify: `server.js` (`state()` at :344, `sync()` at :330)
- Test: `tests/fingerprint.test.js` (use the `start`/`call` helpers pattern from `tests/http.test.js`)

**Interfaces:**
- Consumes: `overlay` (Task 1), `buildView(db, userId, now)`, `etagMatches(header, etag)`.
- Produces:
  - `fingerprintOf(view, engine) -> string`: SHA-256 of `JSON.stringify(view) + '\n' + engine`, the first 16 bytes, base64url.
  - `api/state`: sends `ETag: "<fp>"` and `X-Tts-Engine` on both 200 and 304. It answers `If-None-Match` with 304 and no body.
  - `api/sync`: the body may have `base: string`. The result is `{ rejected, fingerprint? }`.

Sync algorithm. It runs only when `typeof changes.base === 'string'`; `base` is removed from the changes before validation:
```
v0 = buildView(db, user.id, now); fp0 = fingerprintOf(v0, engine)
result = applyChanges(db, user.id, changes, now)
if (fp0 === base && result.rejected.length === 0) {
  expected = structuredClone(v0); overlay(expected, changes)
  v1 = buildView(db, user.id, now)
  if (fingerprintOf(expected, engine) === fingerprintOf(v1, engine)) result.fingerprint = fingerprintOf(v1, engine)
}
```
For `expected` and `v1` to hash the same, the order of decks and cards must match. Compare after sorting decks and cards by id inside `fingerprintOf`; do that for every view, so the ETag is order-independent too.

- [ ] **Step 1: Write the failing tests:**
  - `api/state sends an ETag and answers a matching If-None-Match with 304`: check the status is 304, the body is empty, and `x-tts-engine` is `Fake`. Also accept the weak `W/"<fp>-gzip"` form.
  - `the ETag changes when another device changes the collection`: call `applyChanges` directly, then a 200 with a different ETag.
  - `a sync from a current copy returns the new fingerprint, equal to the next api/state ETag`: cover each of these in a loop of change sets: an answer (card progress), a card edit, a new card, a deleted card, a new deck, deck settings, `hidden: true`, and `daily`/`log`/`time` counts.
  - `a sync whose base is stale returns no fingerprint`.
  - `a sync with refused ids returns no fingerprint`.
  - `a sync to a given deck returns a fingerprint that matches the next api/state`, with a deck assigned by the admin and the Urdu switch set. If it can't match, the test asserts `fingerprint` is absent instead, and the plan's guarantee still holds.
  - `a sync without base behaves as before`: the result has no `fingerprint`.
- [ ] **Step 2: Run `node --test tests/fingerprint.test.js`.** Expect FAIL.
- [ ] **Step 3: Implement `server/fingerprint.js` and the two route changes.** Work out the engine name once per request with `voice.engine().catch(() => '')`.
- [ ] **Step 4: Check the cost.** In a scratch script, build a user with 20,000 cards and time `buildView` + `fingerprintOf`. Record the number in the commit message. If it is over 150 ms, add a note to the spec's "Cost" section; caching is a follow-up and is not built here.
- [ ] **Step 5: Run `node --test`.** Expect all PASS.
- [ ] **Step 6: Commit.** `git commit -m "Fingerprint a person's collection so an unchanged one is not sent again"`

### Task 3: The phone's copy (IndexedDB wrapper)

**Files:**
- Create: `js/localcopy.js`
- Test: `tests/localcopy.test.js`

**Interfaces:**
- Produces:
  - `useBackend(backend)` for tests, plus a `memoryBackend()` export.
  - `async readCopy(userId) -> Copy | null`
  - `async writeCopy(userId, copy: Copy) -> void`
  - `async deleteCopy(userId) -> void`
  - `async lastUser() -> { id, name, role } | null`
  - `async setLastUser(user | null) -> void`
  - `Copy = { data, fingerprint: string | null, voice: string | null, user: { id, name, role } }`, where `data` is the server-shaped state (`decks`, `cards`, `daily`, `log`, `time`, `settings`, `savedAt`).
  - The IndexedDB backend uses database `dohrao`, version 1, object store `kv`, with keys `copy:<userId>` and `lastUser`. Each write is one transaction. Every call resolves to `null`/`undefined` and never throws when IndexedDB is missing or refuses (private mode); it logs once.

- [ ] **Step 1: Write the failing tests** against `memoryBackend()`:
  - `a copy written is read back`.
  - `copies are kept per user`.
  - `deleteCopy removes only that user`.
  - `lastUser round-trips and clears with null`.
  - `a backend that throws makes reads resolve to null`.
- [ ] **Step 2: Run `node --test tests/localcopy.test.js`.** Expect FAIL.
- [ ] **Step 3: Implement `js/localcopy.js`.** The browser backend promisifies `indexedDB.open` and `get`/`put`/`delete` on `kv`. Use the memory backend when `globalThis.indexedDB` is undefined.
- [ ] **Step 4: Run it.** Expect PASS.
- [ ] **Step 5: Commit.** `git commit -m "Keep a copy of the collection on the device"`

### Task 4: The store opens offline and keeps the fingerprint

**Files:**
- Modify: `js/store.js` (`load`, `refresh`, `fetchState`, `send`, `logOut`, `storageInfo`, the pending helpers)
- Modify: `docs/superpowers/specs/2026-12-11-offline-mode-design.md` §2 (the plan change in Global Constraints)
- Test: `tests/offline-store.test.js`. Reuse the `serve`/`MemoryStorage` helpers from `tests/sync-client.test.js`, and call `useBackend(memoryBackend())` in `beforeEach`.

**Interfaces:**
- Consumes: Task 1 `overlay`; Task 3 `readCopy`/`writeCopy`/`deleteCopy`/`lastUser`/`setLastUser`; server `ETag`/304 and sync `fingerprint` (Task 2).
- Produces:
  - `load() -> { signedIn: boolean, user?: {id,name,role}, fromCopy?: boolean }`. `api.me()` is no longer needed at startup when a copy opens; `app.js` takes `user` from here.
  - `storageInfo()` adds `offline: boolean` and `waiting: number`. `waiting` is the number of answers (review entries) plus other changed items not yet taken by the server, counted from `unsent()`.
  - `checkServer() -> Promise<void>`: runs the background check, and is used by `refresh()`, the `online` event and the 60-second timer.
  - `onStorageChange` keeps its signature. It also fires when `offline` or `waiting` changes.

Behaviour:
1. **`load()` with a copy for `lastUser()`:**
   - Take `copy.data` as the server state, so `snapshot` comes from it, and `copy.voice` as `server.voice`.
   - Lay the pending changes over it and set `server.available = true`.
   - Return `{ signedIn: true, user: copy.user, fromCopy: true }` straight away, then start `checkServer()` without awaiting it.
2. **`load()` without a copy:** today's behaviour, plus writing the copy and `setLastUser` after it succeeds.
3. **`checkServer()`:**
   - `fetch('api/state', { cache: 'no-store', headers: fingerprint ? { 'If-None-Match': `"${fingerprint}"` } : {}, signal: AbortSignal.timeout(8000) })`.
   - **304:** keep the copy, set `offline = false`, then `flush()`.
   - **200:** `useState(normalize(json))`, lay the pending changes over it, store the new ETag as the fingerprint, write the copy, notify, then `flush()`.
   - **401:** `signOut()`, keeping the pending changes, as `logOut` does.
   - **A network error or timeout:** set `offline = true`, notify, and schedule a retry in 60 s.
4. **`refresh()`** calls `checkServer()` under its existing guards.
5. **`send()`:**
   - Add `base: fingerprint` to the body when there is one.
   - On success, set `fingerprint = result.fingerprint ?? null`. Then write the copy, debounced by 1 s, built from the snapshot: decks and cards parsed from `snapshot`, the counts and settings, and `savedAt`.
   - A network failure sets `offline = true`.
   - `reload()` stores the ETag from its fetch.
6. **`logOut()`:** after the server confirms, call `deleteCopy(userId)` and `setLastUser(null)`.
7. **Pending changes:** stay in `localStorage`. If `setItem` throws, the store writes them to IndexedDB under `pending:<userId>` and reads them from there as well.
8. **Going back online:** `addEventListener('online', checkServer)` wherever `window` exists.

- [ ] **Step 1: Write the failing tests:**
  - `load opens from the copy without waiting for the server`: the fetch for `api/state` never resolves, yet `load()` resolves with `fromCopy: true`, the decks are there, and `storageInfo().offline` turns true after the timeout. Use a timeout override: export `setCheckTimeout(ms)` for tests.
  - `an answer given offline survives closing and reopening`: answer while fetch rejects, reset the store module (re-import with a cache-busting query), load again offline, and the answer is in the state. Once the server is reachable, one `api/sync` carries it.
  - `a 304 keeps the copy and sends pending changes`.
  - `a 200 replaces the copy, keeps pending changes over it and stores the new fingerprint`.
  - `sync sends base and keeps the returned fingerprint; without one the fingerprint is dropped`: the next `api/state` carries no `If-None-Match`.
  - `a 401 in the background check shows signed out and keeps pending changes for the next log-in`.
  - `logging out deletes this user's copy`.
  - `waiting counts unsent answers`.
- [ ] **Step 2: Run `node --test tests/offline-store.test.js`.** Expect FAIL.
- [ ] **Step 3: Implement the behaviour above in `js/store.js`.**
- [ ] **Step 4: Run `node --test`.** Expect all PASS. The existing `sync-client` tests may need `useBackend(memoryBackend())` and must otherwise stay unchanged.
- [ ] **Step 5: Update spec §2** with the localStorage-for-pending decision.
- [ ] **Step 6: Commit.** `git commit -m "Open from the device's copy and check the server in the background"`

### Task 5: App startup, offline chip, needs-a-connection messages

**Files:**
- Modify: `js/app.js`: the boot block at :6117-6134, `storageChip` at :1836, `api.firstAnswers` use at :4493, the Anki import, the media upload at :411, the admin views, reminders settings, and AI sorting.
- Create: `js/offline.js` with the pure helpers below.
- Test: `tests/offline-ui.test.js`

**Interfaces:**
- Consumes: Task 4 `load()` result and `storageInfo().offline`/`.waiting`.
- Produces:
  - `chipText({ ok, offline, waiting }) -> { text, kind }`:
    - nothing waiting and online → `{ text: 'Saved', kind: 'ok' }`
    - offline with `waiting = n > 0` → `` `Offline: ${n} ${n === 1 ? 'change' : 'changes'} waiting to sync` ``
    - offline with nothing waiting → `'Offline'`
    - online but not ok → `'Not saved, retrying'` (today's text)
  - `NEEDS_CONNECTION = 'This needs a connection.'`
  - `isNetworkError(error) -> boolean`: a `TypeError` from fetch, an `AbortError`, or a `TimeoutError`.

- [ ] **Step 1: Write the failing tests** for `chipText` (the four cases, plus 1 vs 2 changes) and `isNetworkError`.
- [ ] **Step 2: Run `node --test tests/offline-ui.test.js`.** Expect FAIL.
- [ ] **Step 3: Implement `js/offline.js` and wire it in:**
  - At boot, use `user` from `load()`. Call `api.me()` only when `fromCopy` is false.
  - `storageChip` renders `chipText`.
  - Each server-only action catches `isNetworkError` and toasts `NEEDS_CONNECTION`.
  - While `storageInfo().offline`, the studying-pile chart shows `NEEDS_CONNECTION` in place of the chart.
- [ ] **Step 4: Run `node --test`.** Expect PASS. Then do a manual check: `npm start`, load the app, stop the server, and reload. The app opens with the chip showing "Offline". Answer a card: the chip shows "Offline: 1 change waiting to sync". Restart the server: the chip returns to "Saved".
- [ ] **Step 5: Commit.** `git commit -m "Show when Dohrao is offline and what needs a connection"`

### Task 6: `api/app-files`

**Files:**
- Modify: `server.js` (a new route before the auth check, since it is public like the static files)
- Test: `tests/http.test.js`, new tests

**Interfaces:**
- Produces: `GET api/app-files` → `{ version: string, files: string[] }`.
  - `files` are paths relative to the root, without a leading slash: `''` (meaning `./`), `index.html`, `manifest.webmanifest`, and every file under `js/`, `css/`, `vendor/` and `icons/`. `sw.js` is not listed.
  - `version` is the SHA-256 (first 12 hex characters) of the sorted list of `path:size:mtimeMs` for those files. It is computed once at server start and again when a file's mtime is newer than the last computation. It is enough to recompute on each request if that takes under 20 ms.
  - The response sends `Cache-Control: no-cache`.

- [ ] **Step 1: Write the failing tests:**
  - `api/app-files lists the app's files and a version`: it includes `js/app.js` and `vendor/katex/katex.min.js`, and does not include `sw.js` or anything under `data/`.
  - `the version changes when an app file changes`: touch a file in a temporary root. If the root isn't injectable, add a `root` option to `createRecallServer` that defaults to today's `ROOT`.
- [ ] **Step 2: Run the tests.** Expect FAIL.
- [ ] **Step 3: Implement the route.**
- [ ] **Step 4: Run `node --test`.** Expect PASS.
- [ ] **Step 5: Commit.** `git commit -m "List the app's files and their version for the offline cache"`

### Task 7: Service worker caches

**Files:**
- Modify: `sw.js`. Keep the push and notification handlers as they are.
- Create: `js/sw-logic.js` with pure functions. `sw.js` loads it with `importScripts('js/sw-logic.js')`, so it is a classic script that assigns `self.swLogic = {...}`; tests load it with `vm`.
- Test: `tests/sw.test.js`

**Interfaces:**
- Produces:
  - `swLogic.kindOf(url: URL, scope: string) -> 'app' | 'media' | 'tts' | 'network'`. `app` means the scope root, `index.html`, the manifest, or anything under `js/`, `css/`, `vendor/` or `icons/`. `tts` is `api/tts` without `save=0`. Everything else under `api/` is `network`.
  - `swLogic.appCacheName(version) -> 'app-' + version`; also `MEDIA_CACHE = 'media-v1'` and `TTS_CACHE = 'tts-v1'`.
  - `swLogic.pickStale(cacheNames: string[], keep: string) -> string[]`: the `app-*` caches to delete.
  - `sw.js` behaviour:
    - **install:** `skipWaiting()`.
    - **activate:** `clients.claim()`, then run `updateApp()`.
    - **`updateApp()`:**
      1. Fetch `api/app-files` with no-store.
      2. If `app-<version>` already exists and is complete (it holds a marker entry `__complete`), stop.
      3. Otherwise fetch every file into `app-<version>` and add `__complete` last.
      4. Store the version as the current one under the `__current` key in `meta-v1`.
      5. Delete stale app caches, keeping the current one and the one the open page loaded from, if different.
      6. `postMessage({ type: 'app-updated', version })` to all clients.
    - **fetch, `app`:** answer from the cache named in `meta-v1` `__current`, falling back to the network. A navigation (`mode === 'navigate'`) is answered with the cached `index.html`. Also call `updateApp()` at most once every 10 minutes, without blocking the answer.
    - **fetch, `media`/`tts`:** answer from their cache; otherwise fetch, and store the response if it is ok.
    - **fetch, `network`:** pass through to the network.
    - A page loaded from version X keeps getting X's files until it reloads. The page tells the worker its version with `postMessage({ type: 'hello', version })`, and the fetch handler serves that client's version while its cache exists.

- [ ] **Step 1: Write the failing tests** for `kindOf` (each kind, `save=0` → `network`, a different origin → `network`), `appCacheName` and `pickStale`.
- [ ] **Step 2: Run `node --test tests/sw.test.js`.** Expect FAIL.
- [ ] **Step 3: Implement `js/sw-logic.js` and the `sw.js` handlers.** `registerWorker` in `js/push.js` already registers `sw.js` with scope `./`. Make sure it is called for everyone at boot (`js/app.js:6117`), not only for reminders.
- [ ] **Step 4: Run `node --test`.** Expect PASS. Then do a manual check in Chrome:
  - Load the app online, then switch DevTools → Network to Offline and reload. The app opens.
  - Bump a file, restore the network and reload twice: the new version is in use, and `app-*` holds only the current cache.
- [ ] **Step 5: Commit.** `git commit -m "Cache the app, pictures and played audio in the service worker"`

### Task 8: Pictures and audio for offline

**Files:**
- Create: `js/speech-parts.js`, moving `deckSide`, `sideLang`, `sideSpeech`, `hasSpeech` and `speaksSide` from `js/app.js:505-530` unchanged; `app.js` imports them.
- Create: `js/offline-media.js`, `js/audio-download.js`
- Modify: `tts.js` (add `saved`), `server.js` `speech()` at :318, `js/app.js` (`speakPart` at :458, the deck page at `renderDeck` :3074, after loading)
- Test: `tests/offline-media.test.js`, `tests/audio-download.test.js`, `tests/http.test.js` (new tts tests)

**Interfaces:**
- **Server:**
  - `voice.saved(text, lang) -> Promise<boolean>`: true when any engine's folder already holds the clip, using the same hash and folders as `generate`. Add it to `fakeTts` in the tests.
  - `api/tts?…&download=1`:
    - If `saved` is true: serve the clip without touching `limits.tts`.
    - Otherwise: check a new `limits.ttsMake = createLimiter({ max: 1, windowMs: 3000 })` keyed by the user id. Over the limit, answer 429 with `Retry-After: 3`. Under it, make the clip as now.
    - It does not count against `limits.tts` either way.
- **`js/offline-media.js`:**
  - `mediaNames(cards) -> string[]`: the unique `api/media/<name>` URLs found in the `front`/`back`/`urdu` fields, using `parseContent`/`imageToken` from `js/content.js`.
  - `prefetch(urls, { fetch, concurrency = 4 }) -> Promise<{ ok, failed }>`. The worker stores the responses, so `prefetch` only issues the fetches.
- **`js/speech-parts.js`:** `deckClips(deck, cards) -> { text, lang }[]`, unique by `text+lang`. It covers every card in the deck, the reserve included, and only the sides where `speaksSide` is true. It is `[]` when `deck.saveAudio === false` or `deck.speak === 'none'`.
- **`js/audio-download.js`:**
  - `downloadAudio(clips, { fetch, hasClip, onProgress, signal, wait }) -> Promise<{ saved, failed, paused: boolean }>`.
  - It skips clips where `hasClip(url)` is true, and fetches the rest with `download=1`, 4 at a time.
  - On a 429 it waits for `Retry-After` and tries again.
  - After 5 failures in a row (5xx or network), it stops with `paused: true`.
  - `hasClip` checks `caches.open('tts-v1')` for the URL built by the existing `ttsUrl(text, lang)`.
  - `audioStatus(clips, hasClip) -> Promise<{ saved, total }>`.
- **`app.js`:**
  - After `load()` and after each 200 from the server, call `prefetch(mediaNames(store.allCards()))`. Add `allCards()` to the store if it is missing.
  - On the deck page, show the line `Audio saved for offline: ${saved} of ${total} sides`, with the buttons "Download audio for offline" / "Cancel" / "Remove offline audio". While running, the line shows progress. When paused it says "Paused: the voice service is busy. Press Download to carry on."
  - Leave it out for decks where `deckClips` is `[]`.
  - **`speakPart`:** when the fetch fails with `isNetworkError` and `'speechSynthesis' in window`, read with the existing `speechSynthesis` branch. If no voice exists for the language, toast `Audio not downloaded`.

- [ ] **Step 1: Write the failing tests:**
  - `mediaNames finds each picture once across cards`.
  - `deckClips covers reserve cards and only auto-play sides`: a reversed card takes the other side's language, and `speak: 'none'` gives `[]`.
  - `downloadAudio skips saved clips and reports progress`.
  - `downloadAudio waits on 429 and carries on`, with an injected `wait`.
  - `downloadAudio pauses after 5 failures in a row; a second run skips what was saved`.
  - In `http.test.js`: `download=1 serves a saved clip without counting it`, then `download=1 makes at most one new clip every 3 seconds per user`, then `download=1 is not limited by the 120 per minute`.
- [ ] **Step 2: Run `node --test`.** Expect the new tests to FAIL.
- [ ] **Step 3: Implement the server parts, then the three modules, then the app wiring.**
- [ ] **Step 4: Run `node --test`.** Expect PASS. Then do a manual check:
  - Download audio for a small Portuguese deck and go offline. Auto-play plays the saved clip.
  - The other side's speaker button uses the phone voice.
  - A card with a picture shows it offline.
- [ ] **Step 5: Commit.** `git commit -m "Keep pictures and chosen decks' audio for offline"`

### Task 9: iPhone hint, persistent storage, switching versions safely

**Files:**
- Modify: `js/app.js`: the iPhone hint at :5239-5410, boot, and the `message` listener for `app-updated`
- Modify: `js/offline.js` (add `safeToReload`)
- Test: `tests/offline-ui.test.js`

**Interfaces:**
- Produces:
  - `safeToReload({ view, dialogOpen, typing, sending }) -> boolean`: true only when `view === ''` (home), no dialog is open, nothing is being typed and no save is on its way.
  - `IOS_HINT` becomes: `To use Dohrao offline and get reminders on iPhone, tap Share, then Add to Home Screen, and open Dohrao from there. You'll log in once more there.`
  - The hint shows on the home page whenever `pushState() === 'ios-install'` and it hasn't been dismissed, not only after the day's reviews. The reminders hint and the offline hint are this one card.

- [ ] **Step 1: Write the failing tests:**
  - `safeToReload is true only on the home page with nothing open, typed or sending`: a table of the cases.
  - `the iPhone hint names offline and reminders`.
- [ ] **Step 2: Run `node --test tests/offline-ui.test.js`.** Expect FAIL.
- [ ] **Step 3: Implement the changes:**
  - On `app-updated`, set a flag. On each `render()` and visibility change, `location.reload()` once `safeToReload(...)` is true.
  - After the first successful load, call `navigator.storage?.persist?.()` once, guarded by a `localStorage` key `dohrao.persistAsked`.
  - Move the iPhone hint so it is offered regardless of the day's reviews.
- [ ] **Step 4: Run `node --test`.** Expect PASS.
- [ ] **Step 5: Commit.** `git commit -m "Suggest the Home Screen on iPhone and switch to a new version at a safe moment"`

### Task 10: Docs and deploy

**Files:**
- Modify: `README.md`: add a short "Offline" section, and under the server notes the rule "The server must accept requests from older versions of the app: new fields optional, nothing old refused".

- [ ] **Step 1: Write both README additions.**
- [ ] **Step 2: Run `node --test`.** Expect all PASS.
- [ ] **Step 3: Commit.** `git commit -m "Document offline mode and the old-clients rule"`
- [ ] **Step 4: Ask the owner before deploying.** The deploy is `bash deploy/deploy.sh root@62.238.121.206`. After deploying, check on the owner's iPhone:
  - Add Dohrao to the Home Screen and log in.
  - Turn on aeroplane mode, open Dohrao, answer 3 cards and close it.
  - Reopen it still offline: the answers are there.
  - Turn aeroplane mode off: the chip returns to "Saved".
