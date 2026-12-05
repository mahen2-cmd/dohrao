# Daily Reminders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A daily push notification at each person's chosen local time saying how many cards are waiting, plus an optional follow-up 2½ hours later, sent only when cards are due and they haven't studied, in English, Urdu or Roman Urdu.

**Architecture:** The browser subscribes to Web Push through a push-only service worker (`sw.js`) and sends its subscription, time zone, time, follow-up choice and language to the server. A once-a-minute timer in `server.js` finds people at a reminder moment, computes their due total from `buildView` with a counting function shared with the home page, evaluated in their own zone, and sends an encrypted push signed with VAPID keys kept in the data folder.

**Tech Stack:** Plain browser JavaScript (ES modules, no build), Node ≥ 22.15 with built-in `node:sqlite`, `node:crypto`, global `fetch`, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-05-daily-reminders-design.md`

## Global Constraints

- No new npm packages. Push encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292, ES256 JWT) use `node:crypto`.
- Default reminder time 19:00 local (`minute` 1140); follow-up 150 minutes after the first nudge; on by default.
- Never more than two notifications a day per person; none when the due total is 0; none once `daily[todayKey] > 0`.
- A moment more than 60 minutes late is marked handled without sending.
- Days roll over at 4am in the person's own zone (`ROLLOVER_HOUR` in `js/fsrs.js`); a reminder time before 4am belongs to the previous study day.
- Due total = the home page's: sum of `counts(deck).total` over decks that are not hidden; reserve excluded.
- Notification title is "Dohrao" in every language; notification `tag` is `'reminder'`; tapping opens or focuses `./`.
- Languages: `'en'`, `'ur'`, `'ur-Latn'` (the `HELP_LANGS` codes in `js/help.js`). Default from `initialHelpLang(undefined, decks)`.
- The on/off switch is per device; `minute`, `followup`, `tz`, `lang` are per person. A person "has reminders on" exactly when they have ≥ 1 subscription.
- VAPID keys in `<dataDir>/vapid.json`, file mode 0o600; subject `RECALL_ORIGIN`, or `https://localhost` when unset. No email address anywhere.
- App screens (offer card, iOS hint, settings) stay in English; only notification text is translated. Urdu-script text is written offline and listed as unreviewed.
- Copy style: plain, short English sentences (`PRODUCT.md`), Anki's vocabulary, the existing look (`DESIGN.md`).

## Review Focus

1. **A person far from the server's zone** (Asia/Karachi on a UTC server): the nudge must arrive at their 19:00 and count reviews due by *their* 4am. Pinned in Task 1 and Task 5.
2. **Daylight-saving change days** (Europe/Lisbon, 2026-03-29 and 2026-10-25): the nudge still fires once at 19:00 local, not twice or never. Pinned in Task 1 and Task 3.
3. **Server restart or a slow tick**: a moment is sent at most once (handled-markers written before or atomically with sending), and never more than 60 minutes late. Pinned in Task 5.
4. **A shared phone**: after logout, or after a different person subscribes the same endpoint, the previous person gets nothing on it. Pinned in Task 6.
5. **Expired subscriptions** (push service answers 404/410): removed, and the person shows "Off" on the admin page once none are left. Pinned in Task 5.

---

### Task 1: Clock in a person's time zone

**Files:**
- Create: `server/zone.js`
- Test: `tests/zone.test.js`

**Interfaces:**
- Produces: `validZone(tz: string): boolean` and `zonedClock(now: number, tz: string): { dayKey: string, dayStart: number, nextDay: number, minute: number, date: string }`, where `dayKey` is the study day ('2026-12-05', 4am rollover), `dayStart`/`nextDay` are epoch ms of that study day's 4am and the next 4am local, `minute` is minutes after local midnight (0–1439) and `date` is the local calendar date ('2026-12-05'). Also `atLocal(date: string, minute: number, tz: string): number` giving epoch ms of a local wall time.

- [ ] **Step 1: Write the failing tests** in `tests/zone.test.js`:
  - `validZone('Asia/Karachi')`, `validZone('Europe/Lisbon')` are true; `validZone('Mars/Base')`, `validZone('')`, a 65-character string and non-strings are false.
  - `zonedClock(Date.UTC(2026, 11, 5, 14, 0), 'Asia/Karachi')` → `minute` 1140, `dayKey` '2026-12-05', `dayStart === Date.UTC(2026, 11, 4, 23, 0)`, `nextDay === Date.UTC(2026, 11, 5, 23, 0)`.
  - At `Date.UTC(2026, 11, 5, 21, 30)` in Asia/Karachi (02:30 local on the 6th): `date` '2026-12-06', `dayKey` '2026-12-05'.
  - Europe/Lisbon on 2026-03-29 (spring forward): `nextDay - dayStart === 23 * 3600e3`; on 2026-10-25: `25 * 3600e3`.
  - `atLocal('2026-03-29', 1140, 'Europe/Lisbon') === Date.UTC(2026, 2, 29, 18, 0)`.
- [ ] **Step 2: Run** `node --test tests/zone.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `server/zone.js`.** `validZone` constructs `Intl.DateTimeFormat('en-US', { timeZone })` in a try. Local fields come from `formatToParts` with `hourCycle: 'h23'`. `atLocal` guesses UTC-as-local, then corrects twice by the zone's offset at the guess (this handles DST). The rollover hour is imported as 4 (export `ROLLOVER_HOUR` from `js/fsrs.js` if it isn't already).
- [ ] **Step 4: Run** `node --test tests/zone.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `git add server/zone.js tests/zone.test.js js/fsrs.js && git commit -m "Tell the time and study day in a person's own time zone"`

### Task 2: One due count for the home page and the server

**Files:**
- Create: `js/queue.js`
- Modify: `js/store.js:1055-1100` (`queue` becomes a wrapper; `counts` and `todayPanel` in `js/app.js` are unchanged)
- Test: `tests/queue.test.js`

**Interfaces:**
- Consumes: `resolveFilter`, `inFilter` from `js/topics.js`; `State` from `js/fsrs.js`; `isHidden` semantics (`deck.hidden === true`).
- Produces:
  - `queueOf(deck, cards, today: number, tomorrow: number, filter?)`: `{ allowance, learning, review, fresh }`, exactly today's `queue` body with `dayStart(now)`/`nextDayAt(now)` passed in as `today`/`tomorrow` and `cardsIn(deckId)` as `cards`.
  - `dueTotal(view: { decks, cards }, today: number, tomorrow: number): number`, the sum of `fresh + learning + review` lengths over decks that are not hidden.
  - `minutesFor(due: number, view: { daily, time }, todayKey: string): number | null`, using the 30 study days ending `todayKey`. It returns `Math.max(1, Math.ceil(due * seconds / answers / 60))`, where `seconds` is the sum of `time[day][deck]` and `answers` the sum of `daily[day]`. It returns null when either sum is 0.

- [ ] **Step 1: Write the failing tests** in `tests/queue.test.js`:
  - `'the shared count matches the home page'`: build a deck with `store.reset()`/`createDeck`/`addCard`, answer some cards with `answerCard`, hide a second deck with `setHidden`, put cards on the reserve. Then assert `dueTotal(JSON.parse(store.exportData()), dayStart(now), nextDayAt(now))` equals the sum of `store.counts(d.id, now).total` over decks where `!store.isHidden(d)`. Cover the new-card allowance partly used today.
  - `'reserve and hidden decks do not count'`: a view with only reserve cards and a hidden deck with due reviews gives 0.
  - `minutesFor(12, { daily: { '2026-12-04': 30 }, time: { '2026-12-04': { d: 600 } } }, '2026-12-05') === 4` (20 s per card × 12 = 240 s).
  - `minutesFor(1, sameData, '2026-12-05') === 1`; `minutesFor(5, { daily: {}, time: {} }, '2026-12-05') === null`; days older than 30 are ignored.
- [ ] **Step 2: Run** `node --test tests/queue.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `js/queue.js`**, and make `store.queue(deckId, now, filter)` a wrapper: `queueOf(deck(deckId), cardsIn(deckId), dayStart(now), nextDayAt(now), filter)`. Keep `counts` and every other caller unchanged.
- [ ] **Step 4: Run** `npm test`. Expected: all PASS, including the existing `store.test.js` counts tests.
- [ ] **Step 5: Commit** `git add js/queue.js js/store.js tests/queue.test.js && git commit -m "Count today's cards with one function the server can use too"`

### Task 3: Reminder wording and moments

**Files:**
- Create: `js/reminders.js`
- Test: `tests/reminders.test.js`

**Interfaces:**
- Consumes: `HELP_LANGS` from `js/help.js`; `atLocal` and `zonedClock` from `server/zone.js` are *not* imported here (this module is shared with the browser). Moments take the local helpers as a parameter.
- Produces:
  - `REMINDER_LANGS = ['en', 'ur', 'ur-Latn']`, `DEFAULT_MINUTE = 1140`, `FOLLOWUP_AFTER = 150`, `LATE_LIMIT = 60` (minutes).
  - `reminderText(lang, kind: 'first' | 'followup' | 'test', { due, minutes }): { title: 'Dohrao', body: string }`.
  - `momentsFor({ minute, followup }, dayKey: string, atLocal: (date, minute) => number, dayEnd: number): Array<{ kind: 'first' | 'followup', at: number }>`. For `minute >= 240` the first moment is on `dayKey`'s date; for `minute < 240` it is on the next calendar date. The follow-up is the first `at` + 150 min, and is left out when that is `>= dayEnd`.

- [ ] **Step 1: Write the failing tests** in `tests/reminders.test.js`:
  - English, exact copy: `reminderText('en', 'first', { due: 12, minutes: 4 }).body === '12 cards waiting · about 4 min'`; with `minutes: null` → `'12 cards waiting'`; `due: 1` → `'1 card waiting · about 1 min'`; follow-up `'Still 12 cards waiting. Even 5 helps.'`; with `due: 3` the follow-up is `'Still 3 cards waiting.'` (don't suggest more than are due); test `'Reminders are working.'`.
  - Roman Urdu: `'12 cards baqi hain · taqreeban 4 min'`, `'Abhi bhi 12 cards baqi hain. 5 bhi kaafi hain.'`, `'Reminders kaam kar rahe hain.'`, singular `'1 card baqi hai'`.
  - Every language has all three kinds, a non-empty body with the due number in it, and title `'Dohrao'`. An unknown `lang` falls back to `'en'`.
  - `momentsFor` with an injected `atLocal` stub: minute 1140, follow-up on → two moments 150 min apart; follow-up off → one; minute 60 → first moment on the next date; minute 180 with `dayEnd` 30 min after it → no follow-up.
- [ ] **Step 2: Run** `node --test tests/reminders.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement `js/reminders.js`.** Write the Urdu-script strings as natural Urdu with the same meaning, with digits as the How it works page writes them. Add a comment at the top that the Urdu is unreviewed.
- [ ] **Step 4: Run** `node --test tests/reminders.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `git add js/reminders.js tests/reminders.test.js && git commit -m "Write the reminder texts in three languages and work out when they fall"`

### Task 4: Web Push encryption and VAPID

**Files:**
- Create: `server/push.js`
- Test: `tests/push.test.js`

**Interfaces:**
- Produces:
  - `loadVapid(dataDir): { publicKey: string /* base64url, 65-byte uncompressed P-256 point */, privateKey: KeyObject }`. It creates `vapid.json` (mode 0o600) holding the JWK on first call and reads it afterwards.
  - `encrypt(payload: Buffer, { p256dh, auth }: base64url strings, { salt?, localKeys? } = {}): Buffer`, the full aes128gcm body (header with salt, rs 4096, keyid = local public key, then one record with the 0x02 padding delimiter).
  - `vapidAuth(endpoint: string, vapid, subject: string, now: number): string`, the `Authorization` header value `vapid t=<jwt>, k=<publicKey>`. JWT claims: `aud` = endpoint origin, `exp` = now/1000 + 12 h, `sub` = subject. ES256 with `dsaEncoding: 'ieee-p1363'`.
  - `sendPush(sub: { endpoint, p256dh, auth }, payload: object, { vapid, subject, now, fetch = globalThis.fetch }): Promise<number>`, the push service's status. It POSTs with headers `TTL: 43200`, `Urgency: normal`, `Content-Encoding: aes128gcm`, `Content-Type: application/octet-stream`, and the payload as JSON.

- [ ] **Step 1: Write the failing tests** in `tests/push.test.js`:
  - `'encrypts RFC 8291 Appendix A exactly'`: copy the RFC's example values verbatim (plaintext "When I grow up, I want to be a watermelon", receiver public key and auth secret, sender key pair, salt) and assert the output equals the RFC's encrypted body byte for byte.
  - `'the VAPID token verifies with the public key'`: decode the JWT, verify the signature with `crypto.verify('sha256', …, { key: publicKeyFromRaw, dsaEncoding: 'ieee-p1363' }, sig)`, and check `aud === 'https://fcm.googleapis.com'` for an FCM endpoint, plus `exp` and `sub`.
  - `'keys are made once and kept'`: two `loadVapid` calls on a temp dir give the same `publicKey`, and `(await stat(file)).mode & 0o777 === 0o600`.
  - `'sendPush posts the encrypted body'`: with a fake `fetch`, check method, headers and returned status.
- [ ] **Step 2: Run** `node --test tests/push.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement `server/push.js`** with `createECDH('prime256v1')`, `hkdfSync('sha256', …)`, `createCipheriv('aes-128-gcm', …)` and `sign`, following RFC 8291 §3.3–3.4 and RFC 8188 §2.
- [ ] **Step 4: Run** `node --test tests/push.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `git add server/push.js tests/push.test.js && git commit -m "Encrypt and sign Web Push messages with Node's crypto"`

### Task 5: Saving reminders and the minute tick

**Files:**
- Modify: `server/db.js` (two tables, as the spec's Data section, but the `reminders` table has no `enabled` column: `user_id, minute, followup, tz, lang, first_sent, followup_sent`)
- Create: `server/reminders.js`
- Test: `tests/reminders-server.test.js`

**Interfaces:**
- Consumes: `buildView` (`server/sync.js`), `zonedClock`/`atLocal`/`validZone` (Task 1), `dueTotal`/`minutesFor` (Task 2), `momentsFor`/`reminderText`/`LATE_LIMIT`/`REMINDER_LANGS` (Task 3).
- Produces:
  - `reminderSettings(db, userId): { minute, followup, tz, lang } | null`
  - `saveReminderSettings(db, userId, { minute, followup, tz, lang }): void`. It throws `Error('bad-request')` unless `minute` is an integer from 0 to 1439, `followup` is a boolean, `validZone(tz)` holds and `lang` is in `REMINDER_LANGS`. Saving never clears `first_sent`/`followup_sent`, so changing the time can't produce a third notification in one day.
  - `addSubscription(db, userId, { endpoint, keys: { p256dh, auth } }, now)`: upsert by endpoint, moving it to `userId`. Refuses (`bad-request`) a non-`https:` endpoint, or one over 1000 characters or with missing keys.
  - `removeSubscription(db, userId, endpoint)`, `subscribed(db, userId, endpoint?): boolean`, and `remindersOn(db, userId): boolean` (≥ 1 subscription).
  - `async tick(db, now, send: (sub, payload) => Promise<number>)`. For each person with settings and ≥ 1 subscription, take their moments for the study day before and the current one. For each moment with `at <= now` that isn't marked handled: mark it handled (`first_sent`/`followup_sent` = that day key) first, then send to each of the person's subscriptions only when `now - at < LATE_LIMIT` min, `daily[dayKey]` is 0, and `dueTotal > 0` (and, for a follow-up, `first_sent` equals that day). Payload: `{ ...reminderText(lang, kind, { due, minutes }), tag: 'reminder', url: './' }`. A 404/410 status removes that subscription; other failures are logged with `console.error` and not retried. `buildView` runs only for people who have a moment to send.

- [ ] **Step 1: Write the failing tests** in `tests/reminders-server.test.js` (temp db via `openDb`, users via `createUser`, cards via `applyChanges` as in `tests/sync.test.js`, and a recording fake `send`):
  - `'sends the first nudge at the chosen local time'`: Asia/Karachi, minute 1140, 12 due reviews. A tick at 18:59 local sends nothing; a tick at 19:00 sends once, with body `'12 cards waiting'` (no study time); a second tick at 19:01 sends nothing.
  - `'the follow-up comes 150 minutes later, only if they have not studied'`: no answers → sent at 21:30; with `daily[today] = 1` (via `applyChanges`) → not sent and marked handled; follow-up off → never.
  - `'nothing due, nothing sent'`.
  - `'late by more than an hour is skipped'`: first tick at 20:01 local → no send, and a tick at 20:02 still sends nothing.
  - `'a reminder before 4am belongs to the previous study day'`: minute 60, tick at 01:00 local on the next calendar date → sent, using the previous day's `daily` key.
  - `'Lisbon DST day sends exactly once'`: ticks every minute through 2026-03-29 and 2026-10-25 → one first nudge each day.
  - `'an expired subscription is removed'`: `send` returns 410 → subscription gone, `remindersOn` false. A 500 → kept, logged, not resent that day.
  - `'a subscription moves to whoever subscribed last'`: Ana then Bilal add the same endpoint → only Bilal's moments send to it.
  - Settings validation: minute 1440, `-1`, `1.5`, an unknown zone and `lang: 'fr'` all throw `bad-request`.
- [ ] **Step 2: Run** `node --test tests/reminders-server.test.js`. Expected: FAIL.
- [ ] **Step 3: Add the tables to `server/db.js`**, following its `CREATE TABLE IF NOT EXISTS` pattern, so existing databases gain them on open.
- [ ] **Step 4: Implement `server/reminders.js`.** Counting uses `zonedClock(now, tz)` for `dayStart`/`nextDay`, `dueTotal(view, dayStart, nextDay)`, and `minutesFor(due, view, dayKey)`.
- [ ] **Step 5: Run** `npm test`. Expected: all PASS (including `tests/db.test.js`).
- [ ] **Step 6: Commit** `git add server/db.js server/reminders.js tests/reminders-server.test.js && git commit -m "Keep reminder settings and subscriptions, and send due nudges each minute"`

### Task 6: Endpoints, timer, logout and the admin flag

**Files:**
- Modify: `server.js` (routes in `api()` near line 493, timer next to the backup timer at line 294 and cleared on `close`, `staticFile` allow-list at line 192, logout at line 489, new `createRecallServer` option `pushSend`)
- Modify: `server/admin.js` (`progressOf` row gets `reminders: remindersOn(db, user.id)`)
- Test: `tests/http.test.js`, `tests/admin.test.js`

**Interfaces:**
- Consumes: Task 4 and Task 5 exports.
- Produces (all JSON, signed in, bodies read with `readJson(req, MAX_FORM)`, `bad-request` → 400):
  - `GET /api/reminders?endpoint=<url>` → `{ settings: {…} | null, publicKey, subscribed: boolean }`
  - `PUT /api/reminders` `{ minute, followup, tz, lang, subscription? }` → `{ settings, subscribed }`
  - `DELETE /api/reminders/device` `{ endpoint }` → 204
  - `POST /api/reminders/test` `{ endpoint }` → 204 after sending `reminderText(lang, 'test')` to that subscription; 404 `not-subscribed` when the endpoint isn't this user's. Rate-limited with a `createLimiter({ max: 10, windowMs: HOUR })` keyed by user.
  - `POST /api/logout` accepts an optional `{ endpoint }` and removes that subscription before ending the session.
  - `createRecallServer({ …, pushSend })`: tests inject a fake. By default it is `(sub, payload) => sendPush(sub, payload, { vapid, subject: origin ?? 'https://localhost', now: Date.now() })`, with `vapid = loadVapid(dataDir)`. The tick runs `setInterval(() => tick(db, Date.now(), pushSend).catch(console.error), 60_000).unref()`.
  - `GET /sw.js` served from the root with `no-cache` (add `'sw.js'` beside `index.html` in the allow-list).
  - The admin progress rows have `reminders: boolean`.

- [ ] **Step 1: Write the failing tests** in `tests/http.test.js`, using its `start`/`call` helpers:
  - GET with no settings → `settings: null`, a 87-character base64url `publicKey`, `subscribed: false`.
  - PUT with a subscription → `subscribed: true`; GET with that endpoint → true.
  - PUT with `tz: 'Nowhere/Land'` → 400.
  - DELETE device → GET says false.
  - POST test → the fake `pushSend` got one call with body `'Reminders are working.'`. An unknown endpoint → 404.
  - Logout with `{ endpoint }` removes the subscription (check with `subscribed(db, …)`).
  - Signed out → 401 on each route.
  - `GET /sw.js` → 200, `text/javascript`, `cache-control: no-cache`.
  - In `tests/admin.test.js`: `peopleProgress` rows carry `reminders` true or false.
- [ ] **Step 2: Run** `node --test tests/http.test.js tests/admin.test.js`. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement the routes, timer, logout change, static allow-list and admin flag.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `git add server.js server/admin.js tests/http.test.js tests/admin.test.js && git commit -m "Serve reminder settings, send a test, and nudge on a timer"`

### Task 7: Service worker and browser push glue

**Files:**
- Create: `sw.js` (site root), `js/push.js`
- Modify: `js/api.js`
- Test: `tests/push-client.test.js`

**Interfaces:**
- Produces:
  - `sw.js`: on `push`, `event.waitUntil(self.registration.showNotification(title, { body, tag: 'reminder', renotify: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url } }))`. On `notificationclick`, close it, then focus an existing client whose URL is inside the scope, or `clients.openWindow('./')`. It has no `fetch` listener.
  - `js/push.js`:
    - `pushState({ nav = navigator, win = window } = {}): 'ready' | 'ios-install' | 'unsupported' | 'denied'`. It is `'ios-install'` when the user agent is an iPhone/iPad (including iPadOS reporting as Mac with touch), the app isn't standalone (`matchMedia('(display-mode: standalone)')` false and `nav.standalone !== true`), and `PushManager` is missing. It is `'denied'` when `Notification.permission === 'denied'`.
    - `registerWorker(): Promise<ServiceWorkerRegistration | null>`
    - `subscribe(publicKey: string): Promise<PushSubscriptionJSON>`, which calls `Notification.requestPermission()` (from the tap) and `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`.
    - `currentEndpoint(): Promise<string | null>` and `unsubscribe(): Promise<void>`.
  - `js/api.js`: `reminders = { get(endpoint), save(body), removeDevice(endpoint), test(endpoint) }`. `logOut(endpoint?)` sends `{ endpoint }` when given.

- [ ] **Step 1: Write the failing tests** in `tests/push-client.test.js`, for `pushState` only, with fake `nav`/`win`:
  - Android Chrome with `PushManager` → `'ready'`.
  - iPhone Safari, not standalone, no `PushManager` → `'ios-install'`.
  - iPhone standalone with `PushManager` → `'ready'`.
  - Desktop Firefox with permission denied → `'denied'`.
  - An old browser without `serviceWorker` → `'unsupported'`.
- [ ] **Step 2: Run** `node --test tests/push-client.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement `sw.js`, `js/push.js` and the `api.js` additions.** Call `registerWorker()` once at app start in `js/app.js`, only when `'serviceWorker' in navigator`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `git add sw.js js/push.js js/api.js js/app.js tests/push-client.test.js && git commit -m "Add a push-only service worker and the browser side of subscribing"`

### Task 8: Offer card, Reminders screen, admin column

**Files:**
- Modify: `js/app.js` (`todayPanel` at ~1819, `accountMenu` at 1753, `logOut` at 1737, `route`/`render` at 4927, `progressSection` at 4743, app start-up), `js/store.js` (`logOut(endpoint?)` passes it to `api.logOut`), `css/styles.css`

**Interfaces:**
- Consumes: `js/push.js`, `api.reminders`, `initialHelpLang` from `js/help.js`, `DEFAULT_MINUTE`, `REMINDER_LANGS` and `reminderText` from `js/reminders.js`.
- Produces: route `#/reminders` (view `'reminders'`) rendered by `renderReminders()`. `localStorage` keys `'dohrao.reminderOffer'` (`'dismissed'`) and `'dohrao.iosHint'` (`'dismissed'`).

- [ ] **Step 1: Offer card.** In `renderHome`, below `todayPanel`, when `due === 0 && reviewedToday > 0`, the device isn't subscribed (`currentEndpoint()` checked against the server once per page load and cached), and the matching `localStorage` key isn't `'dismissed'`:
  - `pushState()` `'ready'`: the card from the spec. The title is "Want a nudge when cards are waiting?". The line is "One reminder at {time}, and one more later if you haven't studied.", where `{time}` is the person's saved `minute`, else 7:00 pm, formatted with `toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })`. The buttons are "Not now" and "Remind me". "Remind me" calls `subscribe(publicKey)`, then `api.reminders.save({ minute, followup, tz, lang, subscription })` with the existing settings, or the defaults and `lang = initialHelpLang(undefined, store.decks())`. It then toasts "Reminders are on." On a refused permission it toasts "Notifications are blocked for this site in the browser's settings."
  - `pushState()` `'ios-install'`: "To get reminders on iPhone, tap Share, then Add to Home Screen, and open Dohrao from there." with one "Got it" button.
  - `'unsupported'` and `'denied'`: no card.
- [ ] **Step 2: Reminders screen** at `#/reminders`, with `topbar('Reminders')`:
  - A switch "Reminders on this device".
  - A time input (`type="time"`, step 60).
  - A checkbox "Remind me again later if I haven't studied".
  - A language select with the `HELP_LANGS` labels.
  - The note "Time, follow-up and language apply to all your devices."
  - A device state line: "On", "Off", "Blocked by the browser. Allow notifications for this site in the browser's settings.", "Not available in this browser.", or the iPhone hint.
  - A "Send a test" button, enabled only while subscribed.
  - Saving: changes save immediately through `api.reminders.save`, with a toast on failure. Turning the switch off calls `removeDevice(endpoint)`, then `unsubscribe()`.
  - Add `h('a', { href: '#/reminders' }, icon('bell'), 'Reminders')` to `accountMenu` before How it works, with a `bell` icon path added to the icon set.
- [ ] **Step 3: Time zone refresh.** At app start, when signed in and `currentEndpoint()` is subscribed per the server, compare the saved `tz` with `Intl.DateTimeFormat().resolvedOptions().timeZone`. If they differ, re-save the settings with the new `tz`.
- [ ] **Step 4: Logout.** `logOut()` passes `await currentEndpoint()` to the store's logout. After a successful logout it calls `unsubscribe()`.
- [ ] **Step 5: Admin column.** In `progressSection`, add `h('span', { class: 'progress-fact muted' }, p.reminders ? 'reminders on' : 'reminders off')`.
- [ ] **Step 6: Run** `npm test`, then check by hand with `RECALL_DATA=./data node server.js` in Chrome at `http://localhost:5173` (localhost counts as secure):
  - Answer the last due card, and the offer appears.
  - "Remind me" grants permission, and "Send a test" shows the notification.
  - Clicking the notification focuses the tab.
  - The Reminders screen at phone width (DevTools device mode) is usable, in light and dark.
  - The admin Progress page shows "reminders on".
- [ ] **Step 7: Commit** `git add js/app.js js/store.js css/styles.css && git commit -m "Offer reminders after a review, and add the Reminders screen"`

### Task 9: How it works, README and runbook

**Files:**
- Modify: `js/help.js` (a `reminders` section in all three languages, after the daily routine section), `tests/help.test.js` (only if a test lists section ids explicitly), `README.md` (a **Reminders** bullet under Features), `deploy/RUNBOOK.md` (back up `vapid.json`; losing it means everyone must switch reminders on again), and the memory note on unreviewed Urdu copy.

- [ ] **Step 1: Write the section.**
  - English text: "Dohrao can remind you when cards are waiting: once at a time you choose, and once more later if you haven't studied. Turn it on from Reminders in the account menu. On an iPhone, add Dohrao to the Home Screen first."
  - Write the Urdu and Roman Urdu with the same meaning, keeping "Reminders" in English as the interface shows it.
- [ ] **Step 2: Run** `node --test tests/help.test.js`. Expected: PASS (same sections in every language, English button names kept).
- [ ] **Step 3: Update `README.md` and `deploy/RUNBOOK.md`.**
- [ ] **Step 4: Commit** `git add js/help.js tests/help.test.js README.md deploy/RUNBOOK.md && git commit -m "Explain reminders on How it works, in the README and the runbook"`
