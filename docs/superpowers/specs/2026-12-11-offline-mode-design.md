# Offline mode: design

Date: 2026-12-11

## Why

Dohrao must keep working on a phone with no connection, for the owner and for the other people who use it. The owner named four situations:

- **Commute:** signal comes and goes for minutes at a time.
- **Flights:** no signal for hours.
- **Power cuts:** no Wi-Fi at home for hours.
- **Saving mobile data:** using as little data as possible when there is a signal.

The owner uses an iPhone; other people use Android. Both must work.

## Today

- `sw.js` only shows reminder pushes. It has no fetch handler, so nothing is cached, and the page cannot load with no connection.
- Every launch calls `store.load()` (`js/store.js:236`), which downloads the whole collection from `api/state`. If that fails, the app shows "Can't reach Dohrao" (`js/app.js:6131`) and stops. `store.refresh()` downloads the whole collection again each time the page comes back into view.
- Changes not yet sent (answers, edits, review-log entries) are kept in `localStorage` under `recall.pending.<userId>` and sent when the server can be reached. The collection itself is not kept on the phone.
- Pictures load from `api/media/<name>` as each card shows. Read-aloud audio loads from `api/tts?text=…&lang=…` as each side plays. When the server reports no voice (`X-Tts-Engine` empty), the app uses the browser's `speechSynthesis`.
- Caddy compresses responses (`encode zstd gzip`). Static files already have ETags.
- Sessions last 180 days.

## Goals

1. **The app opens with no connection.** On a phone that has opened Dohrao online at least once since this ships, it opens straight to the signed-in home page with no signal, from what the phone keeps.
2. **Studying works fully offline.** Due cards, new cards, Practice, the writing deck, undo, card edits and deck settings all work offline. Changes are kept on the phone and sent when the server can be reached again, as pending changes are now.
3. **Pictures always work offline.** Every picture the person's cards use is kept on the phone, downloaded once in the background.
4. **Audio works offline for chosen decks.** Each deck has a "Download audio for offline" action. Audio already played is kept as well. With no saved clip and no connection, the phone's own voice reads the side, so nothing is silent.
5. **Opening the app uses almost no data when nothing has changed.** The phone asks the server whether its copy is still current and gets a short "unchanged" reply. A full download happens only when something changed somewhere else.
6. **Works on iPhone and Android.** On iPhone, Safari can delete a site's stored data after about seven days of not being used, unless the site is added to the Home Screen. The app suggests adding it, as the reminders hint already does.
7. **The person can see the state.** A small, quiet indicator says when the app is offline and how many changes are waiting to sync.

## Non-goals

- Anki import, adding pictures to cards, AI topic sorting, the admin pages, sign-up, log-in and changing reminders all still need a connection. Offline, these say plainly that they need a connection; they do not fail silently.
- Statistics features that ask the server (`api/first-answers` for the studying pile chart, the admin forecast) may show "needs a connection" offline.
- No change to how two devices' changes are merged. Pending changes and the per-item sync stay as they are.
- No native app.

## Anti-goals

- **Losing an answer.** An answer given offline must never be lost, even if the app is closed, the phone restarts, or a new version of the app arrives meanwhile.
- **A stale copy without anyone knowing.** The phone's copy must never silently drift from the server's. When in doubt, the phone downloads the whole collection again.
- **Getting stuck on an old version.** After a deploy, phones must pick up the new app on their next launch with a connection, and never run a mix of old and new files.
- **A spinner while the signal is weak.** On a weak commute signal the app must not hang waiting for the server. It opens from the phone's copy, and the server check runs in the background.
- **Downloading audio nobody asked for.** Audio is the heavy part, so it is only downloaded per deck when asked, or as clips are played.

## Approaches considered

How the phone catches up after reconnecting:

- **A. A fingerprint check (chosen).** The server works out a short fingerprint of a person's collection. The phone keeps the fingerprint of its copy and sends it with `api/state`. If the fingerprint matches, the server replies "unchanged" (304, no body). If not, it sends the whole collection, compressed, as now. After a sync that the server accepts, the server replies with the new fingerprint, so the phone's own answers do not cause a download.
  - Opening uses almost no data when nothing changed elsewhere.
  - When something did change (study on the laptop, or the admin edited a deck), the whole collection downloads once.
  - It is a small server change and hard to get wrong.
- **B. Send only what changed.** Every table gets a changed-at stamp and a record of deletions, and the phone asks for changes since its last sync. It uses the least data when switching between devices often, but means reworking how `buildView` puts together own decks, given decks, Urdu switches and per-person settings. A missed case would leave a card silently out of date.
- **C. Open from the phone's copy, refresh in full in the background.** It is the simplest to build, but saves no data, which goes against one of the four reasons.

The owner chose A: nearly all of the data saving for a small part of B's risk. A can grow into B later if full downloads prove to be a real cost.

## Design

### 1. The app's files: service worker

`sw.js` gains a fetch handler and keeps the existing push and notification handlers.

- **A versioned cache of the app's files.** The cache holds `index.html` (served for `./`), `js/`, `css/`, `vendor/` (KaTeX, MathLive, fonts), `icons/` and `manifest.webmanifest`.
  - The list comes from a new `GET api/app-files` endpoint that lists them along with a version: a hash of the files' names, sizes and modification times.
  - The worker downloads every file into a new cache named after that version, then switches to it all at once. A phone never runs a mix of versions.
- **Cache first for the app's files.** On launch, the app's files come from the cache straight away, with or without a signal.
  - In the background, the worker checks `api/app-files`. When the version has changed, it downloads the new set, and the new version is used on the next launch.
  - With an unchanged version, this check is one small request.
  - **Switching to a new version (Claude's call, after the builder check).** Once a new version has downloaded, the app switches to it on its own, but only at a safe moment: on the home page, with no dialog open, nothing being typed and no save on its way. It never reloads during study or while an answer is being typed. This matters on iPhone, where a Home Screen app is usually resumed rather than relaunched, so "next launch" could be days away.
- **Sync and data requests go to the network.** `api/sync`, `api/state`, `api/me` and the other `api/` calls always go to the network; the store handles what to do when they fail.
- **`api/media/<name>`: cache first.** Pictures never change under the same name, so once kept they are never fetched again.
- **`api/tts`: cache first, kept in their own cache.** A played clip is stored. Clips from a deck with "keep audio" off (`save=0`) are not stored.
- **The browser checks for a new `sw.js` on each launch with a connection.** That is the browser's normal update check. The new worker takes over on the next launch.
- `deploy/deploy.sh` needs no build step, because the version comes from the files themselves.

### 2. The collection on the phone: IndexedDB

- **The whole state is kept in IndexedDB.** It is kept under the user's id: the state as last loaded or saved, its fingerprint, the voice engine name, and the signed-in user (id, name, role). IndexedDB is used because `localStorage` is limited to about 5 MB, and the collection with its review log can be larger.
- **Pending changes stay in `localStorage` (changed in the plan).** They stay under `recall.pending.<userId>`, because `localStorage` writes are synchronous and so survive the page being closed at once, where an IndexedDB write still in its transaction may be lost. Only when `localStorage` refuses the write (full) do they go to IndexedDB under `pending:<userId>`; loading reads `localStorage` first and IndexedDB after it, and once `localStorage` takes them again the IndexedDB entry is removed. Pending changes are small next to the collection, so the 5 MB limit is rarely reached.
- **Kept changes come in two kinds (added after the final review).** The value under `recall.pending.<userId>` is `{ unsent, taken, fingerprint }`. `unsent` is what the server has not taken: laid over the state and sent. `taken` is what the server took that the phone's copy lacks yet (the copy is written about a second after a sync): on opening from the copy it is laid over the copy and its snapshot alike, with `fingerprint`, and never sent, so a later change from another device is never put back. Whenever the state comes from the server (a load without a copy, a 200, a reload after refused changes) `taken` is dropped. When the phone refuses to store the copy (IndexedDB full), the copy is deleted and `taken` dropped, so the next open loads from the server rather than `taken` growing with each sync; opening offline works again once a copy is written. A value in the older form (a plain set of changes) is read as `unsent`. When `localStorage` refuses, its older value is removed only once IndexedDB holds the newer one.
- **The copy holds only what the server holds.** It is built from what the server last sent or took, never from changes not yet sent, which are kept apart as above. On opening, the copy is taken as the server's state and the pending changes are laid over it.
- **Saving the copy.** The copy is written after each load from the server and, a second after the last save the server took, once a run of answers is done (at once if the page is closing). Writes are atomic: one transaction per save.
- **Logging out removes this user's copy.** As now, the change is refused while unsent changes remain (`Error('unsaved')`).

### 3. Starting up

`store.load()` becomes:

1. Read the phone's copy for the last signed-in user. If there is one, lay the pending changes over it and draw the app at once. The person is treated as signed in.
2. In the background, ask the server: `api/state` with `If-None-Match: <fingerprint>`, and `api/me`.
   - **304:** the copy is current. Send any pending changes.
   - **200:** take the new collection, lay the pending changes over it as now, and redraw.
   - **401:** the session ended. Show the log-in page, keeping this user's pending changes for their next log-in, as `logOut` does now.
   - **No connection or a timeout:** stay on the phone's copy and mark the app offline. Try again later (see 5).
3. With no copy on the phone, the app behaves as now: it waits for the server, and shows "Can't reach Dohrao" when it cannot be reached. That only happens before the first successful load.

The background check uses a short timeout, about 8 seconds, so a weak signal never holds anything up.

### 4. The fingerprint on the server

- **The fingerprint** is a hash (SHA-256, cut to 16 bytes, base64url) of the JSON that `buildView` returns for the user, plus the voice engine name. It is sent as the `ETag` of `api/state`, which answers `If-None-Match` with 304.
  - The engine name stays in the `X-Tts-Engine` header on both 200 and 304.
  - Caddy may change the ETag to a weak `W/"…-gzip"` form. The existing `etagMatches` already accepts both.
- **`api/sync` takes an optional `base`:** the fingerprint the phone's copy had before these changes.
  - The server works out the fingerprint before applying the changes. If it equals `base`, the phone's copy was current, and the server returns the fingerprint after applying them as `fingerprint` in the sync result.
  - If it does not equal `base`, the result has no fingerprint. The phone then clears its stored fingerprint, so its next check downloads the whole collection.
- **The phone's copy must equal the server's.** After a sync that returns a fingerprint, the phone's copy must equal what `buildView` would now return, or the fingerprint is wrong.
  - A test covers this across the change types (answers, card edits, deck settings, new and deleted cards and decks, hidden decks, the review log).
  - Where the server changes what it was sent (refused changes, fields it fills in), the sync result says so, and the phone drops its fingerprint and downloads again. The existing refused-changes reload already covers part of this.
- **Cost:** working out the fingerprint means building the view and hashing it, about a few MB of JSON for the largest user. This is done once per `api/state` request, and twice per sync that carries `base`. If that proves slow on the 2-core server, the fingerprint can be cached per user and cleared whenever anything that user can see changes. That cache is an optimisation for later, not part of this work.
  - Measured (2026-12-11, dev laptop, one user with 20,000 cards, 7 MB of JSON): `buildView` about 150 ms plus `fingerprintOf` about 70 ms, about 230 ms in all, over the 150 ms mark. A sync with `base` builds the view twice and fingerprints three times, so roughly 450 ms. The largest real account is under 10,000 cards, about half that; the 2-core server will be slower than the laptop. If it is felt, the per-user cache above is the next step.

### 5. Syncing while open

- **Sending changes is unchanged:** diffs go to `api/sync`, with retries. The only addition is `base` and taking the returned fingerprint.
- **`store.refresh()`, which runs on visibility change and focus, uses the same fingerprint check.** It usually costs a 304.
- **Going back online.** On the `online` event, and every 60 seconds while marked offline, the app retries: it sends the pending changes, then checks the fingerprint.
- **Calls that need the server say so when offline.** `api/first-answers`, import, media upload, the admin pages, reminders settings and AI sorting show "This needs a connection" instead of a generic error.

### 6. Pictures

- **After each load or refresh,** the app collects every `api/media/<name>` name used by the person's cards and fetches the ones not yet in the cache, a few at a time, in the background.
- **A picture that fails** is tried again on the next pass.
- **A deck deleted or taken away** leaves its pictures in the cache. Pictures are small, and a cleanup pass can remove names no card uses.

### 7. Audio

- **The voice engine name is kept with the phone's copy,** so the app knows offline whether this server makes audio.
- **"Download audio for offline", per deck, on the deck page** (in the deck's settings menu or next to the auto-play setting). The owner settled these:
  - **Which cards:** every card in the deck, the reserve included, because the reserve is what comes up next offline.
  - **Which sides:** only the side or sides the deck's auto-play reads (`speak`: front, back or both), with the same text and language rules the app uses to play them (reversed cards take the other side's language). The other side, played with the speaker button offline, uses the phone's own voice.
  - **Clips the server already has** download straight away, a few at a time.
  - **Clips the server has not made yet are made slowly.** The download asks for them one at a time, a few seconds apart, marked as a download, and these requests do not count against the 120-per-minute `api/tts` limit. The server needs a way to tell the two kinds apart (for example a `HEAD`-style "already made?" check, or a `download=1` flag that serves saved clips at once and paces the making of new ones).
  - **If the voice service refuses or fails** several times in a row, the download pauses and says so. Pressing "Download audio" again carries on from where it stopped, because saved clips are skipped.
  - **The download shows a progress line** and can be cancelled.
  - It shows the result: how many clips were saved, and how many failed.
  - A deck with "keep audio" off (`saveAudio: false`) or auto-play "none" offers no download.
- **Playing a side looks in the audio cache first.**
  - If the clip isn't there and the app is offline, the side is read with the browser's `speechSynthesis` in the deck's language. If no voice for that language exists, the side shows a short "Audio not downloaded" note instead of an error toast.
- **A per-deck line shows the download status,** for example "Audio saved for offline: 412 of 430 sides". New cards added later are not downloaded automatically; the line shows that they are missing.
- **"Remove offline audio"** clears that deck's clips.

### 8. iPhone: Add to Home Screen

- **On iPhone in Safari, not opened from the Home Screen,** the home page shows a card: "To use Dohrao offline on iPhone, tap Share, then Add to Home Screen, and open Dohrao from there." It can be dismissed, like the existing reminders hint.
  - The two iPhone hints are merged into one card that names both reasons (offline and reminders).
- **A note for people already signed in:** a Home Screen app on iPhone keeps its own storage, separate from Safari's, so the person logs in once more there. The hint says so.
- **The app asks for persistent storage** (`navigator.storage.persist()`) after the first successful load, which helps on Android.

### 9. The offline indicator

- **A small line in the top bar while offline or with unsent changes,** for example "Offline: 23 answers waiting to sync", or "Offline" with nothing waiting. It disappears when everything is sent. The existing "saving failed" state is folded into this, not shown twice.
- **No toast on each answer.** The indicator is quiet.

## Constraints

- No build step and no new npm dependencies. The app stays plain HTML, CSS and JavaScript.
- Service workers need HTTPS, which the live server already has through Caddy.
- `node --test` covers the server parts (fingerprint, 304, sync `base`) and the store's pure logic (startup order, pending moves, copy equality). The service worker and IndexedDB code are kept thin so the logic around them can be tested without a browser.
- **Old app versions must keep working (Claude's call, after the builder check).** A phone that was offline for a week sends its pending changes from the old app once it reconnects. So the server must accept `api/sync` and `api/state` from older versions of the app, as it already does: new fields are optional and nothing old is refused. This becomes a standing rule for future server changes, and it goes in `README.md`. An app without the fingerprint never gets a 304, and an old app ignores `fingerprint` in the sync result.

## Left to the builder

- The exact look and wording of the offline indicator and the audio download line, in the style of the existing app (`DESIGN.md`).
- Where "Download audio for offline" sits on the deck page.
- The IndexedDB schema and the small wrapper around it.
- How many pictures and clips download at once (suggested: 4).
- Whether `api/app-files` hashes file contents or names, sizes and modification times, as long as a deploy always changes the version.
