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
