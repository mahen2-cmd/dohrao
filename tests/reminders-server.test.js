import test from 'node:test';
import assert from 'node:assert/strict';

import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';
import { applyChanges } from '../server/sync.js';
import { atLocal, zonedClock } from '../server/zone.js';
import { newSchedule, State } from '../js/fsrs.js';
import {
  reminderSettings, saveReminderSettings, addSubscription, removeSubscription, subscribed, remindersOn, tick,
} from '../server/reminders.js';

const KHI = 'Asia/Karachi';
const DAY = '2026-12-05';
const MIN = 60_000;
const at = (hh, mm, date = DAY, tz = KHI) => atLocal(date, hh * 60 + mm, tz);
const SETUP = at(9, 0);

const deckOf = (id) => ({
  id, name: 'Spanish', created: SETUP, frontLang: 'es', backLang: 'en', saveAudio: false,
  scheduler: 'fsrs', newPerDay: 20, retention: 0.9,
});
// A review card that fell due long ago, so it counts on every day the tests look at.
const dueCard = (id, deckId) => ({
  id, deckId, front: `front ${id}`, back: `back ${id}`, created: SETUP, updated: SETUP,
  ...newSchedule(SETUP), state: State.Review, due: Date.UTC(2026, 0, 1), stability: 10, reps: 3,
});

const subOf = (endpoint) => ({ endpoint, keys: { p256dh: 'BPkey', auth: 'authkey' } });

/** One person with `due` review cards waiting, reminders set, and one subscription. */
async function person(db, username, { due = 12, minute = 1140, followup = true, tz = KHI, lang = 'en' } = {}) {
  const u = await createUser(db, { username, name: username, password: `password-${username}` }, SETUP);
  const deck = `d-${username}`;
  const cards = Array.from({ length: due }, (_, i) => dueCard(`${username}-c${i}`, deck));
  assert.deepEqual(applyChanges(db, u.id, { decks: [deckOf(deck)], cards }, SETUP), { rejected: [] });
  saveReminderSettings(db, u.id, { minute, followup, tz, lang });
  addSubscription(db, u.id, subOf(`https://push.example/${username}`), SETUP);
  return u;
}

/** A fake `send` that records each call and answers with `status` (a number or a function). */
function recorder(status = 201) {
  const calls = [];
  const send = async (sub, payload) => {
    calls.push({ sub, payload });
    return typeof status === 'function' ? status(sub, payload) : status;
  };
  return { calls, send };
}

/** Silences console.error for the length of `fn` and returns what was logged. */
async function quietly(fn) {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return logged;
}

test('sends the first nudge at the chosen local time', async () => {
  const db = openDb(':memory:');
  await person(db, 'ana');
  const { calls, send } = recorder();
  await tick(db, at(18, 59), send);
  assert.equal(calls.length, 0);
  await tick(db, at(19, 0), send);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].sub, { endpoint: 'https://push.example/ana', p256dh: 'BPkey', auth: 'authkey' });
  assert.deepEqual(calls[0].payload, { title: 'Dohrao', body: '12 cards waiting', tag: 'reminder', url: './' });
  await tick(db, at(19, 1), send);
  assert.equal(calls.length, 1);
});

test('the first nudge says about how long the cards take', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  // 10 answers in 600 seconds a few days ago: a minute a card, so 12 minutes.
  applyChanges(db, ana.id, { daily: { '2026-12-02': 10 }, time: { '2026-12-02': { 'd-ana': 600 } } }, SETUP);
  const { calls, send } = recorder();
  await tick(db, at(19, 0), send);
  assert.equal(calls[0].payload.body, '12 cards waiting · about 12 min');
});

test('the follow-up comes 150 minutes later, only if they have not studied', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  const bilal = await person(db, 'bilal');
  await person(db, 'chen', { followup: false });
  const { calls, send } = recorder();
  for (let t = at(18, 0); t <= at(23, 59); t += MIN) {
    if (t === at(20, 0)) applyChanges(db, bilal.id, { daily: { [DAY]: 1 } }, t);
    await tick(db, t, send);
  }
  const sent = (u) => calls.filter((c) => c.sub.endpoint === `https://push.example/${u}`);
  assert.equal(sent('ana').length, 2);
  assert.equal(sent('ana')[1].payload.body, 'Still 12 cards waiting. Even 5 helps.');
  assert.equal(sent('bilal').length, 1);
  assert.equal(sent('chen').length, 1);
  const row = (u) => db.prepare('SELECT first_sent, followup_sent FROM reminders WHERE user_id = ?').get(u.id);
  assert.deepEqual({ ...row(ana) }, { first_sent: DAY, followup_sent: DAY });
  assert.deepEqual({ ...row(bilal) }, { first_sent: DAY, followup_sent: DAY }); // handled, not sent
});

test('the follow-up at the right minute and not a minute before', async () => {
  const db = openDb(':memory:');
  await person(db, 'ana');
  const { calls, send } = recorder();
  await tick(db, at(19, 0), send);
  await tick(db, at(21, 29), send);
  assert.equal(calls.length, 1);
  await tick(db, at(21, 30), send);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].payload.body, 'Still 12 cards waiting. Even 5 helps.');
});

test('no follow-up on a day the first nudge was not pushed', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  await person(db, 'bilal', { minute: 1200 });
  // Ana's first nudge is skipped as too late; Bilal's push fails with a 500.
  const { calls, send } = recorder((sub) => (sub.endpoint.endsWith('bilal') ? 500 : 201));
  await quietly(async () => {
    await tick(db, at(20, 1), send);
    for (let t = at(20, 2); t <= at(23, 59); t += MIN) await tick(db, t, send);
  });
  assert.equal(calls.filter((c) => c.sub.endpoint.endsWith('ana')).length, 0);
  assert.equal(calls.filter((c) => c.sub.endpoint.endsWith('bilal')).length, 1);
  const row = db.prepare('SELECT first_sent, first_pushed, followup_sent FROM reminders WHERE user_id = ?').get(ana.id);
  assert.equal(row.first_sent, DAY);
  assert.notEqual(row.first_pushed, DAY);
});

test('nothing due, nothing sent', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana', { due: 0 });
  const { calls, send } = recorder();
  for (let t = at(18, 59); t <= at(23, 0); t += MIN) await tick(db, t, send);
  assert.equal(calls.length, 0);
  assert.equal(db.prepare('SELECT first_sent FROM reminders WHERE user_id = ?').get(ana.id).first_sent, DAY);
});

test('late by more than an hour is skipped', async () => {
  const db = openDb(':memory:');
  await person(db, 'ana', { followup: false });
  const { calls, send } = recorder();
  await tick(db, at(20, 1), send);
  await tick(db, at(20, 2), send);
  assert.equal(calls.length, 0);
});

test('late by less than an hour still sends', async () => {
  const db = openDb(':memory:');
  await person(db, 'ana');
  const { calls, send } = recorder();
  await tick(db, at(19, 59), send);
  assert.equal(calls.length, 1);
});

test('a reminder before 4am belongs to the previous study day', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana', { minute: 60 });
  // Studied on the calendar day of the tick: that is a different study day, so it is still sent.
  applyChanges(db, ana.id, { daily: { '2026-12-06': 3 } }, at(1, 0, '2026-12-06'));
  const { calls, send } = recorder();
  await tick(db, at(0, 59, '2026-12-06'), send);
  assert.equal(calls.length, 0);
  await tick(db, at(1, 0, '2026-12-06'), send);
  assert.equal(calls.length, 1);
  assert.equal(db.prepare('SELECT first_sent FROM reminders WHERE user_id = ?').get(ana.id).first_sent, DAY);
});

test('a reminder before 4am is not sent when the study day has answers', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana', { minute: 60 });
  applyChanges(db, ana.id, { daily: { [DAY]: 3 } }, at(20, 0));
  const { calls, send } = recorder();
  await tick(db, at(1, 0, '2026-12-06'), send);
  assert.equal(calls.length, 0);
});

test('a person far from the server gets theirs at their own time', async () => {
  const db = openDb(':memory:');
  await person(db, 'ana', { tz: 'America/Los_Angeles' });
  const { calls, send } = recorder();
  await tick(db, at(18, 59, DAY, 'America/Los_Angeles'), send);
  assert.equal(calls.length, 0);
  await tick(db, at(19, 0, DAY, 'America/Los_Angeles'), send);
  assert.equal(calls.length, 1);
});

test('Lisbon DST day sends exactly once', async () => {
  const tz = 'Europe/Lisbon';
  for (const minute of [90, 1140]) {
    for (const [from, to] of [['2026-03-28', '2026-03-30'], ['2026-10-24', '2026-10-26']]) {
      const db = openDb(':memory:');
      await person(db, 'ana', { tz, minute, followup: false });
      const { calls, send } = recorder();
      const days = [];
      for (let t = atLocal(from, 240, tz); t < atLocal(to, 240, tz); t += MIN) {
        const before = calls.length;
        await tick(db, t, send);
        if (calls.length > before) days.push(zonedClock(t, tz).dayKey);
      }
      assert.deepEqual(days, [from, addDay(from)], `minute ${minute} from ${from}`);
    }
  }
});

function addDay(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

test('changing the time cannot bring a third notification in one day', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  const { calls, send } = recorder();
  for (let t = at(19, 0); t <= at(21, 30); t += MIN) await tick(db, t, send);
  assert.equal(calls.length, 2);
  saveReminderSettings(db, ana.id, { minute: 22 * 60, followup: true, tz: KHI, lang: 'en' });
  for (let t = at(21, 31); t <= at(23, 59); t += MIN) await tick(db, t, send);
  assert.equal(calls.length, 2);
});

test('moving to a zone behind does not resend the day', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana', { followup: false });
  const { calls, send } = recorder();
  await tick(db, at(19, 0), send);
  // Fly to London: it is 14:00 there on the same study day, then 19:00 London comes.
  saveReminderSettings(db, ana.id, { minute: 1140, followup: false, tz: 'Europe/London', lang: 'en' });
  for (let t = at(19, 1); t <= at(23, 59) + 2 * 60 * MIN; t += MIN) await tick(db, t, send);
  assert.equal(calls.length, 1);
});

test('the reminder is in the chosen language', async () => {
  const db = openDb(':memory:');
  await person(db, 'ana', { lang: 'ur-Latn' });
  const { calls, send } = recorder();
  await tick(db, at(19, 0), send);
  assert.equal(calls[0].payload.body, '12 cards baqi hain');
});

test('an expired subscription is removed', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  const { calls, send } = recorder(410);
  await tick(db, at(19, 0), send);
  assert.equal(calls.length, 1);
  assert.equal(subscribed(db, ana.id, 'https://push.example/ana'), false);
  assert.equal(remindersOn(db, ana.id), false);
});

test('a 404 removes the subscription too', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  await tick(db, at(19, 0), recorder(404).send);
  assert.equal(remindersOn(db, ana.id), false);
});

test('a failed push is kept, logged and not resent that day', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  const { calls, send } = recorder(500);
  const logged = await quietly(async () => {
    for (let t = at(19, 0); t <= at(23, 59); t += MIN) await tick(db, t, send);
  });
  assert.equal(calls.length, 1);
  assert.equal(logged.length, 1);
  assert.equal(remindersOn(db, ana.id), true);
});

test('a send that throws is logged and does not stop the others', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  await person(db, 'bilal');
  addSubscription(db, ana.id, subOf('https://push.example/ana-phone'), SETUP);
  const { calls, send } = recorder((sub) => {
    if (sub.endpoint === 'https://push.example/ana') throw new Error('network down');
    return 201;
  });
  const logged = await quietly(() => tick(db, at(19, 0), send));
  assert.equal(logged.length, 1);
  assert.deepEqual(calls.map((c) => c.sub.endpoint).sort(),
    ['https://push.example/ana', 'https://push.example/ana-phone', 'https://push.example/bilal']);
  assert.equal(remindersOn(db, ana.id), true);
  // The phone got it, so Ana's follow-up still comes; nothing is resent in between.
  await quietly(async () => {
    for (let t = at(19, 1); t <= at(21, 30); t += MIN) await tick(db, t, send);
  });
  assert.equal(calls.length, 3 + 2 + 1);
});

test("one person's broken settings do not stop the tick for others", async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  await person(db, 'bilal');
  db.prepare("UPDATE reminders SET tz = 'Not/AZone' WHERE user_id = ?").run(ana.id);
  const { calls, send } = recorder();
  const logged = await quietly(() => tick(db, at(19, 0), send));
  assert.equal(logged.length, 1);
  assert.deepEqual(calls.map((c) => c.sub.endpoint), ['https://push.example/bilal']);
});

test('the handled mark is written before sending', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  let seen;
  const send = async () => {
    seen = db.prepare('SELECT first_sent FROM reminders WHERE user_id = ?').get(ana.id).first_sent;
    return 201;
  };
  await tick(db, at(19, 0), send);
  assert.equal(seen, DAY);
});

test('two ticks running at once send once', async () => {
  const db = openDb(':memory:');
  await person(db, 'ana');
  await person(db, 'bilal');
  const { calls, send } = recorder();
  const slow = async (sub, payload) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return send(sub, payload);
  };
  await Promise.all([tick(db, at(19, 0), slow), tick(db, at(19, 1), slow)]);
  assert.equal(calls.length, 2);
});

test('a person with no subscription is left alone', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  removeSubscription(db, ana.id, 'https://push.example/ana');
  const { calls, send } = recorder();
  await tick(db, at(19, 0), send);
  assert.equal(calls.length, 0);
  assert.equal(db.prepare('SELECT first_sent FROM reminders WHERE user_id = ?').get(ana.id).first_sent, null);
});

test('a subscription moves to whoever subscribed last', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana', { minute: 1140 });
  const bilal = await person(db, 'bilal', { minute: 1200 });
  const shared = 'https://push.example/shared';
  addSubscription(db, ana.id, subOf(shared), SETUP);
  addSubscription(db, bilal.id, subOf(shared), SETUP);
  assert.equal(subscribed(db, ana.id, shared), false);
  assert.equal(subscribed(db, bilal.id, shared), true);
  const { calls, send } = recorder();
  await tick(db, at(19, 0), send);
  await tick(db, at(20, 0), send);
  assert.deepEqual(calls.filter((c) => c.sub.endpoint === shared).length, 1);
  assert.equal(calls.find((c) => c.sub.endpoint === shared).payload.body, '12 cards waiting');
  assert.deepEqual(calls.map((c) => c.sub.endpoint),
    ['https://push.example/ana', 'https://push.example/bilal', shared]);
});

test('removing a subscription only touches your own', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  const bilal = await person(db, 'bilal');
  removeSubscription(db, bilal.id, 'https://push.example/ana');
  assert.equal(subscribed(db, ana.id, 'https://push.example/ana'), true);
  removeSubscription(db, ana.id, 'https://push.example/ana');
  assert.equal(subscribed(db, ana.id), false);
});

test('settings round-trip and saving keeps the handled marks', async () => {
  const db = openDb(':memory:');
  const u = await createUser(db, { username: 'ana', name: 'Ana', password: 'password-ana' }, SETUP);
  assert.equal(reminderSettings(db, u.id), null);
  assert.equal(remindersOn(db, u.id), false);
  saveReminderSettings(db, u.id, { minute: 0, followup: false, tz: KHI, lang: 'ur' });
  assert.deepEqual(reminderSettings(db, u.id), { minute: 0, followup: false, tz: KHI, lang: 'ur' });
  db.prepare("UPDATE reminders SET first_sent = ?, followup_sent = ?, first_pushed = ? WHERE user_id = ?").run(DAY, DAY, DAY, u.id);
  saveReminderSettings(db, u.id, { minute: 1439, followup: true, tz: 'Europe/Lisbon', lang: 'en' });
  assert.deepEqual(reminderSettings(db, u.id), { minute: 1439, followup: true, tz: 'Europe/Lisbon', lang: 'en' });
  const row = db.prepare('SELECT first_sent, followup_sent, first_pushed FROM reminders WHERE user_id = ?').get(u.id);
  assert.deepEqual({ ...row }, { first_sent: DAY, followup_sent: DAY, first_pushed: DAY });
});

test('bad settings are refused', async () => {
  const db = openDb(':memory:');
  const u = await createUser(db, { username: 'ana', name: 'Ana', password: 'password-ana' }, SETUP);
  const ok = { minute: 1140, followup: true, tz: KHI, lang: 'en' };
  for (const bad of [
    { minute: 1440 }, { minute: -1 }, { minute: 1.5 }, { minute: '1140' }, { followup: 1 },
    { tz: 'Mars/Olympus' }, { tz: '' }, { lang: 'fr' },
  ]) {
    assert.throws(() => saveReminderSettings(db, u.id, { ...ok, ...bad }), { message: 'bad-request' }, JSON.stringify(bad));
  }
  assert.equal(reminderSettings(db, u.id), null);
});

test('bad subscriptions are refused', async () => {
  const db = openDb(':memory:');
  const u = await createUser(db, { username: 'ana', name: 'Ana', password: 'password-ana' }, SETUP);
  for (const bad of [
    { endpoint: 'http://push.example/x', keys: { p256dh: 'k', auth: 'a' } },
    { endpoint: 'not a url', keys: { p256dh: 'k', auth: 'a' } },
    { endpoint: `https://push.example/${'x'.repeat(1000)}`, keys: { p256dh: 'k', auth: 'a' } },
    { endpoint: 'https://push.example/x', keys: { p256dh: 'k' } },
    { endpoint: 'https://push.example/x', keys: { p256dh: '', auth: 'a' } },
    { endpoint: 'https://push.example/x' },
    null,
  ]) {
    assert.throws(() => addSubscription(db, u.id, bad, SETUP), { message: 'bad-request' }, JSON.stringify(bad));
  }
  assert.equal(remindersOn(db, u.id), false);
});

test('a refreshed subscription keeps one row with the new keys', async () => {
  const db = openDb(':memory:');
  const ana = await person(db, 'ana');
  addSubscription(db, ana.id, { endpoint: 'https://push.example/ana', keys: { p256dh: 'new', auth: 'fresh' } }, SETUP);
  const rows = db.prepare('SELECT p256dh, auth FROM push_subscriptions WHERE user_id = ?').all(ana.id);
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ p256dh: 'new', auth: 'fresh' }]);
});
