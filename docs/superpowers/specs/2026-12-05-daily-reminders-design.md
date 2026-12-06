# Daily reminders: design

Date: 2026-12-05. Status: approved. Reviewed by a builder check; the per-device switch and the notification language were settled after it.

## Why

People who have been given decks often don't study. A small, friendly nudge at the right moment brings them back. The aim is to bring back people who've drifted, gently: a reminder that tells them how small today's job is, not a warning about a broken streak.

## What the learner gets

- **First nudge** at the time they choose, by default **19:00 in their own time zone**:
  title "Dohrao", body "12 cards waiting · about 4 min".
- **Follow-up**, 2½ hours after the first nudge, only if they still have not answered a card that day:
  "Still 12 cards waiting. Even 5 helps."
  The follow-up is on by default and can be switched off on its own.
- **No notification** when nothing is due, or once they have answered at least one card that day (by the 4am rollover, in their zone). The follow-up is held back by the same rule.
- Tapping a notification opens the app's home page (focusing an open Dohrao window if there is one).
- The follow-up replaces the first nudge in the notification tray rather than stacking beside it (same notification `tag`).
- A person with several devices (phone and laptop) gets the nudge on each device that has reminders switched on.

### What counts as "due"

The same total the home page headline shows: for every deck that is not hidden, today's learning cards, review cards due today (overdue included) and the new cards left in today's allowance. Reserve cards are not counted. When the total is 0, nothing is sent.

### "About N min"

Their average active seconds per answered card over the last 30 days, from the study time records (`time`) and answer counts (`daily`), times the due count, rounded up to whole minutes (at least 1). With no study time recorded, the "· about N min" part is left out.

## Turning it on

A browser only lets a site ask for notification permission from a tap, so reminders are opt-in.

- **Offer card on the home page**, shown after the person finishes a review session (the "done for today" state), not before or during. It has two buttons: "Not now" and "Remind me".

  ```
  ┌───────────────────────────────────────────┐
  │ Want a nudge when cards are waiting?      │
  │ One reminder at 7:00 pm, and one more     │
  │ later if you haven't studied.             │
  │              [Not now]   [Remind me]      │
  └───────────────────────────────────────────┘
  ```

  "Remind me" asks the browser for permission and subscribes this device. If the person has no schedule yet it is created with the defaults; if they already chose a time on another device, that schedule is kept and the card shows their real time instead of 7:00 pm. "Not now" hides the card for good on that device (kept in `localStorage`). The card is not shown when reminders are already on for this device, when the browser has no Push API support, or when permission was already denied.
- **iPhone/iPad not added to the home screen:** iOS gives Push only to web apps opened from the home screen. On iOS Safari outside standalone mode the card says instead: "To get reminders on iPhone, tap Share, then Add to Home Screen, and open Dohrao from there." It has a single "Got it" button that hides it for good.
- **Permission denied** in the browser: the settings section says so and how to undo it in the browser's site settings. The app does not ask again.

## Settings

A **Reminders** section reachable from the account menu (next to How it works), as its own small screen or dialog:

- Reminders on this device: on / off. This is per device only (builder-check call, mine): on subscribes this device, off removes its subscription. Other devices are not affected.
- Time: a time picker, default 19:00.
- "Remind me again later if I haven't studied": on / off, default on.
- Language of the reminders: English, اردو (Urdu script) or Roman Urdu. Per person, shared across devices. It starts as the How it works page's starting language does (`initialHelpLang` in `js/help.js`): the Urdu writing of the first deck whose front shows Urdu, else English. Only the notification text changes; the settings screen itself stays in English like the rest of the app.
- "Send a test" button: sends "Reminders are working" to this device straight away.
- A note on this device's state: on, off, blocked by the browser, or not available here (with the iPhone hint where it applies).

The time and follow-up choice are per person and shared across their devices; the screen says so ("Applies to all your devices"). A person "has reminders on" exactly when they have at least one subscription.

## For the admin

The admin's Progress page (`peopleProgress` in `server/admin.js` and its screen) gets a **Reminders** column: "On" when the person has at least one subscription, otherwise "Off". Nothing else about their reminders is shown.

## Goals, non-goals, anti-goals

Goals: a daily nudge and one follow-up that fire at the person's local time with the correct due count; opt-in; work on Android, desktop browsers, and iOS 16.4+ home-screen apps.

Non-goals (left out for now): an app icon badge with the count; adapting the time to when the person usually studies; streak messages; nudges about the reserve; offline loading of the app (the service worker only handles push for now); translating the rest of the app's screens.

Anti-goals: nagging. Never more than two notifications a day, never when nothing is due, never after they have studied, never a prompt that comes back after "Not now", and no guilt-based wording.

## Approaches considered

1. **Server-side Web Push (chosen).** The server keeps each device's push subscription, runs a timer, computes the due count from the person's data, and sends the push. Works with the app closed; counts are exact; matches the person's own schedule and time zone.
2. **Count in the browser, schedule on the server.** The app reports its due count on each sync and the server pushes that number later. Simpler server, but the number goes stale (reviews come due at the rollover after the last sync), and it shows wrong counts to exactly the people this is for: those who haven't opened the app.
3. **Local notifications from the device only.** Browsers have no way to schedule a notification for later without a server push (Notification Triggers was abandoned), so this doesn't work with the app closed. Rejected.

Within approach 1, the technical calls (mine, not discussed with the owner):

- **Web Push encryption and VAPID signing are written with `node:crypto`** (RFC 8291 aes128gcm content encoding, RFC 8292 VAPID with an ES256 JWT) rather than adding the `web-push` package. It is about 150 lines, the project keeps its dependency list short, and RFC 8291's worked example gives a test vector to check it against. If this proves fragile, switching to `web-push` is a contained change.
- **The timer runs inside the server process** with `setInterval` every minute, `.unref()`'d, the same pattern as the hourly backup in `server.js`, rather than a systemd timer.
- **Reminder data lives in new tables**, not in the synced `settings` blob, because that blob is whole-object, last-writer-wins and owned by the browser, while the server must read the schedule and the subscriptions are per device.

## Data

New tables in `server/db.js`:

```
push_subscriptions(
  endpoint TEXT PRIMARY KEY,         -- the push service URL; unique per browser install
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  created INTEGER NOT NULL, last_ok INTEGER
)
reminders(
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  minute INTEGER NOT NULL,                             -- minutes after local midnight, 0-1439
  followup INTEGER NOT NULL, tz TEXT NOT NULL,          -- IANA zone, e.g. 'Asia/Karachi'
  lang TEXT NOT NULL,                                   -- 'en', 'ur' or 'ur-Latn', as HELP_LANGS
  first_sent TEXT, followup_sent TEXT                   -- day keys already handled, '2026-12-05'
)
```

A subscription whose endpoint is already stored under another user (a shared device after a different person logs in) moves to the new user. Logging out removes that device's subscription, so a shared phone stops getting the previous person's reminders.

**Time zone.** The browser sends `Intl.DateTimeFormat().resolvedOptions().timeZone` when reminders are switched on or changed, and on each app start while reminders are on, so travel is picked up. The server validates it with `Intl` and refuses unknown zones.

**VAPID keys** are generated on first start and stored in the data folder (`<RECALL_DATA>/vapid.json`, mode 600), so they survive deploys. The database backup does not include them, but `deploy/pull-backups.sh` pulls the file down with the rest. The public key is served to the app; the subject is `RECALL_ORIGIN` (no email address is used).

## Server

Endpoints (signed-in only, JSON, small body limit like the other forms):

- `GET /api/reminders`: the person's settings, the VAPID public key, and whether this device's endpoint (passed as a query value) is subscribed.
- `PUT /api/reminders`: `{ minute, followup, tz, lang, subscription? }`. Saves the person's schedule and adds or refreshes this device's subscription.
- `DELETE /api/reminders/device`: `{ endpoint }`. Removes this device's subscription.
- `POST /api/reminders/test`: sends the test notification to this device.

**The minute tick.** Every minute, for each `reminders` row whose person has at least one subscription:

1. Work out the person's local time and today's day key **in their `tz`**, with the 4am rollover.
2. If local time is at or past `minute` and `first_sent` is not today, it is a first-nudge moment; if `followup` is on, `first_sent` is today, `followup_sent` is not today, and local time is at or past `minute + 150`, it is a follow-up moment. A moment that is more than 60 minutes late (server was down) is marked handled without sending.
3. If they have already answered a card today (`daily[todayKey] > 0`) or the due total is 0, mark it handled without sending.
4. Otherwise send to each subscription, then mark it handled. A push service answer of 404 or 410 deletes that subscription; other failures are logged and not retried that day.

A reminder time between midnight and 4am belongs to the previous study day, as the rollover says; the builder should make sure this works sensibly and is tested.

The due count is computed from `buildView(db, userId)` with a pure function shared by the app and the server (see below), evaluated in the person's zone. Building views is done only for people who are actually at a reminder moment, so the tick costs almost nothing most minutes.

## Shared counting

`counts()` and `queue()` in `js/store.js` read the browser's module state, and `dayStart`/`nextDayAt` in `js/fsrs.js` use the process's local zone. The builder should:

- Extract a pure function (for example `dueToday(view, now, dayStartFn)` in `js/progress.js` or a new shared module) that gives the home-page total from a view, with the home page's own count using it too, so the two cannot drift apart.
- Give it a way to compute the day boundary in a given IANA zone on the server, while the browser keeps using its local zone. The 4am rollover and day keys (`dayKey`) must match what the person's own device computes.

## App

- `sw.js` at the site root (scope `./`): handles `push` (shows the notification, with the app icon and `tag: 'reminder'`) and `notificationclick` (focuses an open window or opens `./`). No `fetch` handler, so it does not change how the app loads.
- The app registers it at start-up (only if `serviceWorker` is supported). `server.js` serves `sw.js` with `Content-Type: text/javascript` and `Cache-Control: no-cache`.
- The offer card on the home page, the Reminders settings screen, the iOS install hint, and the admin column, as described above, in the app's existing look (`DESIGN.md`).
- The How it works page (`js/help.js`) gets a short paragraph on reminders in its three languages; the Urdu copy goes on the list of unreviewed text.

## Testing

- RFC 8291's worked example as a unit test of the encryption, and a check that the VAPID JWT verifies with the public key.
- The tick, with an injected clock and a fake sender: first nudge, follow-up, skipped because studied, skipped because nothing due, late after downtime, a person in a zone far from the server's, the follow-up off, and a time after midnight.
- The shared due count against the existing `counts()` results for the same data, including hidden decks, the reserve and the new-card allowance.
- The endpoints: unknown time zones and bad minutes refused, subscriptions moving between users, logout removing the device.
- Manual: a real Android phone and an iPhone home-screen app, which the owner checks after deploy.

## Deploy

Server and app go out together (`deploy/deploy.sh`). No new packages. Caddy needs no change. The README gets a "Reminders" line under Features and the RUNBOOK a note that `vapid.json` in the data folder must be kept (the daily pull copies it): losing it silently breaks every subscription, and without a copy people would have to switch reminders on again.

## Notification text in three languages

Decided by the owner: each person picks the language of their reminders (see Settings). The strings live in one shared module so the server (which sends them) and the app (which shows the test and previews) agree. English is the source; the Urdu and Roman Urdu are written offline and go on the list of unreviewed Urdu text, like the How it works page. Numbers in the Urdu-script text use the same digits the How it works page uses.

| | First nudge | Follow-up | Test |
|---|---|---|---|
| en | 12 cards waiting · about 4 min | Still 12 cards waiting. Even 5 helps. | Reminders are working. |
| ur | (Urdu script, written offline) | | |
| ur-Latn | 12 cards baqi hain · taqreeban 4 min | Abhi bhi 12 cards baqi hain. 5 bhi kaafi hain. | Reminders kaam kar rahe hain. |

The Roman Urdu above is a first draft. Plurals: "1 card" in each language. The title stays "Dohrao" in all three. The iOS install hint and the offer card are app screens and stay in English.
