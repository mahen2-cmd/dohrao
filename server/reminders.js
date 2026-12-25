// Each person's daily reminder settings and push subscriptions, and the minute tick that
// decides who gets a nudge and sends it.
import { buildView } from './sync.js';
import { atLocal, validZone, zonedClock } from './zone.js';
import { dueTotal, minutesFor } from '../js/queue.js';
import { LATE_LIMIT, REMINDER_LANGS, momentsFor, reminderText } from '../js/reminders.js';

const MAX_ENDPOINT = 1000;

const badRequest = () => new Error('bad-request');

/** A person's reminder settings, or null when they never set any. */
export function reminderSettings(db, userId) {
  const r = db.prepare('SELECT minute, followup, tz, lang FROM reminders WHERE user_id = ?').get(userId);
  return r ? { minute: r.minute, followup: r.followup === 1, tz: r.tz, lang: r.lang } : null;
}

/**
 * Saves a person's reminder settings. Throws 'bad-request' for a minute outside 0-1439, a
 * non-boolean follow-up, an unknown time zone or language. The marks of what was already
 * handled today are kept, so a new time cannot bring a third notification in one day.
 */
export function saveReminderSettings(db, userId, { minute, followup, tz, lang } = {}) {
  if (!Number.isInteger(minute) || minute < 0 || minute > 1439) throw badRequest();
  if (typeof followup !== 'boolean' || !validZone(tz) || !REMINDER_LANGS.includes(lang)) throw badRequest();
  db.prepare(`INSERT INTO reminders (user_id, minute, followup, tz, lang) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET minute = excluded.minute, followup = excluded.followup,
      tz = excluded.tz, lang = excluded.lang`)
    .run(userId, minute, followup ? 1 : 0, tz, lang);
}

/**
 * Adds or refreshes a browser's push subscription for a person. An endpoint stored under
 * someone else (a shared device) moves to this person. Throws 'bad-request' unless the
 * endpoint is an https URL of at most 1000 characters and both keys are given.
 */
export function addSubscription(db, userId, sub, now) {
  const endpoint = sub?.endpoint;
  const { p256dh, auth } = sub?.keys ?? {};
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT || !URL.canParse(endpoint)) throw badRequest();
  if (new URL(endpoint).protocol !== 'https:') throw badRequest();
  if (typeof p256dh !== 'string' || !p256dh || typeof auth !== 'string' || !auth) throw badRequest();
  db.prepare(`INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`)
    .run(endpoint, userId, p256dh, auth, now);
}

/** Removes one of a person's subscriptions; someone else's is left alone. */
export function removeSubscription(db, userId, endpoint) {
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint);
}

/** One of a person's subscriptions as { endpoint, p256dh, auth }, or undefined. */
export function subscription(db, userId, endpoint) {
  return db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
    .get(userId, endpoint);
}

/** Whether a person has this subscription, or any subscription when no endpoint is given. */
export function subscribed(db, userId, endpoint) {
  const row = endpoint === undefined
    ? db.prepare('SELECT 1 FROM push_subscriptions WHERE user_id = ? LIMIT 1').get(userId)
    : db.prepare('SELECT 1 FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').get(userId, endpoint);
  return row !== undefined;
}

/** Whether a person gets reminders: at least one device is subscribed. */
export function remindersOn(db, userId) {
  return subscribed(db, userId);
}

// The column that marks each kind of moment as handled for a study day.
const MARK = { first: 'first_sent', followup: 'followup_sent' };

/** The study day `now` is in and the one before it, oldest first, as { key, start, end }. */
function studyDays(now, tz) {
  const today = zonedClock(now, tz);
  const before = zonedClock(today.dayStart - 1, tz);
  return [
    { key: before.dayKey, start: before.dayStart, end: today.dayStart },
    { key: today.dayKey, start: today.dayStart, end: today.nextDay },
  ];
}

/**
 * Picks the one reminder moment that is due for a person now and not yet handled, or null.
 * A mark on a later day counts as handled too, so a change of zone never sends a day twice.
 */
function dueMoment(r, now) {
  for (const day of studyDays(now, r.tz)) {
    const moments = momentsFor({ minute: r.minute, followup: r.followup === 1 }, day.key,
      (date, minute) => atLocal(date, minute, r.tz), day.end);
    for (const m of moments) {
      const mark = r[MARK[m.kind]];
      if (m.at <= now && !(mark && mark >= day.key)) return { ...m, day };
    }
  }
  return null;
}

/** Sends one payload to each subscription, dropping the expired ones. Whether any got it. */
async function sendAll(db, userId, payload, send, now) {
  const subs = db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? ORDER BY rowid')
    .all(userId);
  let pushed = false;
  for (const { endpoint, p256dh, auth } of subs) {
    let status;
    try {
      status = await send({ endpoint, p256dh, auth }, payload);
    } catch (err) {
      console.error(`reminder push failed for ${userId}:`, err);
      continue;
    }
    if (status >= 200 && status < 300) {
      pushed = true;
      db.prepare('UPDATE push_subscriptions SET last_ok = ? WHERE endpoint = ?').run(now, endpoint);
    } else if (status === 404 || status === 410) {
      db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
    } else {
      console.error(`reminder push for ${userId} answered ${status}`);
    }
  }
  return pushed;
}

/** Handles each of one person's reminder moments that is due at `now`. */
async function remind(db, userId, now, send) {
  for (;;) {
    // Read fresh: an earlier tick still sending may have handled this person meanwhile.
    const r = db.prepare('SELECT * FROM reminders WHERE user_id = ?').get(userId);
    const m = r && dueMoment(r, now);
    if (!m) return;
    await handle(db, r, m, now, send);
  }
}

/** Marks one moment handled, then sends it if it is on time and still useful. */
async function handle(db, r, m, now, send) {
  const userId = r.user_id;
  // Marked before sending, so a crash or a slow push can never send it twice.
  db.prepare(`UPDATE reminders SET ${MARK[m.kind]} = ? WHERE user_id = ?`).run(m.day.key, userId);
  if (now - m.at >= LATE_LIMIT * 60000) return;
  if (m.kind === 'followup' && r.first_pushed !== m.day.key) return;
  // Cards on reserve are never due.
  const view = buildView(db, userId, now, { studied: true });
  if (view.daily[m.day.key] > 0) return;
  const due = dueTotal(view, m.day.start, m.day.end);
  if (due === 0) return;
  const text = reminderText(r.lang, m.kind, { due, minutes: minutesFor(due, view, m.day.key) });
  const pushed = await sendAll(db, userId, { ...text, tag: 'reminder', url: './' }, send, now);
  if (pushed && m.kind === 'first') {
    db.prepare('UPDATE reminders SET first_pushed = ? WHERE user_id = ?').run(m.day.key, userId);
  }
}

/**
 * Runs once a minute: sends each person with reminders set and a subscribed device the
 * nudge that is due for them now, if any. `send(sub, payload)` pushes one message and
 * returns the push service's status. One person's failure never stops the others.
 */
export async function tick(db, now, send) {
  const people = db.prepare(`SELECT user_id FROM reminders r
    WHERE EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = r.user_id)`).all();
  for (const { user_id: userId } of people) {
    try {
      await remind(db, userId, now, send);
    } catch (err) {
      console.error(`reminder tick failed for ${userId}:`, err);
    }
  }
}
