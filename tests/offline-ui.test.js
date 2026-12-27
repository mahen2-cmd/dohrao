import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEEDS_CONNECTION, chipText, isNetworkError } from '../js/offline.js';

test('online and saved', () => {
  assert.deepEqual(chipText({ ok: true, offline: false, waiting: 0 }), { text: 'Saved', kind: 'ok' });
});

test('offline with changes waiting', () => {
  assert.equal(chipText({ ok: true, offline: true, waiting: 1 }).text, 'Offline: 1 change waiting to sync');
  assert.equal(chipText({ ok: true, offline: true, waiting: 2 }).text, 'Offline: 2 changes waiting to sync');
  assert.equal(chipText({ ok: true, offline: true, waiting: 1 }).kind, 'offline');
});

test('offline with nothing waiting', () => {
  assert.deepEqual(chipText({ ok: true, offline: true, waiting: 0 }), { text: 'Offline', kind: 'offline' });
});

test('online but not saved', () => {
  assert.deepEqual(chipText({ ok: false, offline: false, waiting: 3 }), { text: 'Not saved, retrying', kind: 'error' });
});

test('needs-a-connection wording', () => {
  assert.equal(NEEDS_CONNECTION, 'This needs a connection.');
});

test('isNetworkError', () => {
  assert.equal(isNetworkError(new TypeError('Failed to fetch')), true);
  assert.equal(isNetworkError(new DOMException('x', 'AbortError')), true);
  assert.equal(isNetworkError(new DOMException('x', 'TimeoutError')), true);
  assert.equal(isNetworkError(new Error('Server said no')), false);
  assert.equal(isNetworkError(null), false);
});

import { RETRY_AFTER, shouldRetryFirstAnswers } from '../js/offline.js';

test('first answers: asked once, never offline, retried after a network failure', () => {
  assert.equal(shouldRetryFirstAnswers({ offline: false, failedOffline: false, asked: false }), true);
  assert.equal(shouldRetryFirstAnswers({ offline: false, failedOffline: false, asked: true }), false);
  assert.equal(shouldRetryFirstAnswers({ offline: true, failedOffline: false, asked: false }), false);
  assert.equal(shouldRetryFirstAnswers({ offline: true, failedOffline: true, asked: true, sinceFailure: 1e9 }), false);
  // Failed while the store said online: tries again, but not in a tight loop.
  assert.equal(shouldRetryFirstAnswers({ offline: false, failedOffline: true, asked: true, sinceFailure: 100 }), false);
  assert.equal(shouldRetryFirstAnswers({ offline: false, failedOffline: true, asked: true, sinceFailure: RETRY_AFTER }), true);
});

test('safeToReload is true only on the home page with nothing open, typed or sending', async () => {
  const { safeToReload } = await import('../js/offline.js');
  const idle = { view: '', dialogOpen: false, focused: { tagName: 'BODY', isContentEditable: false }, sending: false };
  assert.equal(safeToReload(idle), true);
  assert.equal(safeToReload({ ...idle, focused: null }), true);
  assert.equal(safeToReload({ ...idle, focused: { tagName: 'BUTTON', isContentEditable: false } }), true);
  for (const view of ['study', 'practice', 'deck', 'reminders', 'help']) assert.equal(safeToReload({ ...idle, view }), false, view);
  assert.equal(safeToReload({ ...idle, dialogOpen: true }), false);
  // A half-typed login, search or name on the home page would be lost.
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'input']) assert.equal(safeToReload({ ...idle, focused: { tagName, isContentEditable: false } }), false, tagName);
  assert.equal(safeToReload({ ...idle, focused: { tagName: 'DIV', isContentEditable: true } }), false);
  assert.equal(safeToReload({ ...idle, sending: true }), false);
});

test('the iPhone hint names offline and reminders', async () => {
  const { IOS_HINT } = await import('../js/offline.js');
  assert.equal(IOS_HINT, "To use Dohrao offline and get reminders on iPhone, tap Share, then Add to Home Screen, and open Dohrao from there. You'll log in once more there.");
});

test('a reload waits for the copy to be written, but no longer than its limit', async () => {
  const { reloadAfter } = await import('../js/offline.js');
  let reloaded = 0;
  const reload = () => reloaded++;
  // A write that never finishes does not hold the reload back for good.
  const started = Date.now();
  assert.equal(await reloadAfter(new Promise(() => {}), { safe: () => true, reload, ms: 30 }), true);
  assert.ok(Date.now() - started < 1000);
  assert.equal(reloaded, 1);
  // A write that fails still lets it reload.
  assert.equal(await reloadAfter(Promise.reject(new Error('full')), { safe: () => true, reload, ms: 30 }), true);
  assert.equal(reloaded, 2);
  // A write that is done reloads at once.
  let order = [];
  await reloadAfter(Promise.resolve().then(() => order.push('written')), { safe: () => true, reload: () => order.push('reload'), ms: 1000 });
  assert.deepEqual(order, ['written', 'reload']);
});

test('a reload no longer safe once the copy is written is left for the next safe moment', async () => {
  const { reloadAfter } = await import('../js/offline.js');
  let safe = true;
  let reloaded = 0;
  let finish;
  const written = new Promise((resolve) => (finish = resolve));
  const waiting = reloadAfter(written, { safe: () => safe, reload: () => reloaded++, ms: 1000 });
  // Meanwhile a field is focused, or a dialog opened.
  safe = false;
  finish();
  assert.equal(await waiting, false);
  assert.equal(reloaded, 0);
});

const quiet = { hidden: false, dialogOpen: false, menuOpen: false, typing: false, held: false, answering: false };

test('looking for changes made elsewhere waits while it could interrupt someone', async () => {
  const { mayCheck } = await import('../js/offline.js');
  assert.equal(mayCheck(quiet), true);
  for (const busy of Object.keys(quiet)) assert.equal(mayCheck({ ...quiet, [busy]: true }), false, busy);
});

test('the server is looked at every so often, but only when it may be', async (t) => {
  const { CHECK_EVERY, keepChecking } = await import('../js/offline.js');
  assert.equal(CHECK_EVERY, 10_000);
  t.mock.timers.enable({ apis: ['setInterval'] });
  let checks = 0;
  let may = true;
  const look = keepChecking({ may: () => may, check: () => checks++ });
  assert.equal(checks, 0);
  t.mock.timers.tick(CHECK_EVERY);
  assert.equal(checks, 1);
  t.mock.timers.tick(CHECK_EVERY * 2);
  assert.equal(checks, 3);
  may = false;
  t.mock.timers.tick(CHECK_EVERY * 5);
  look();
  assert.equal(checks, 3);
  // Coming back to the window looks at once, without waiting for the next turn.
  may = true;
  look();
  assert.equal(checks, 4);
});

test('a card on screen counts as answered elsewhere once its schedule has moved', async () => {
  const { movedElsewhere } = await import('../js/offline.js');
  const card = { id: 'c1', front: 'um', reps: 2, due: 100, state: 2 };
  assert.equal(movedElsewhere(card, { ...card, front: 'uma' }), false);
  assert.equal(movedElsewhere(card, { ...card, reps: 3, due: 900 }), true);
  assert.equal(movedElsewhere(card, { ...card, due: 900 }), true);
  assert.equal(movedElsewhere(null, card), false);
  assert.equal(movedElsewhere(card, null), false);
});
