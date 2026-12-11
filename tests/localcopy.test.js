import test from 'node:test';
import assert from 'node:assert/strict';

import {
  useBackend, memoryBackend, readCopy, writeCopy, deleteCopy, lastUser, setLastUser, getItem, setItem, removeItem,
} from '../js/localcopy.js';

const copyFor = (id) => ({
  data: { decks: [], cards: [], daily: {}, log: [], time: {}, settings: {}, savedAt: 1 },
  fingerprint: 'fp-' + id,
  voice: null,
  user: { id, name: 'User ' + id, role: 'student' },
});

test('a copy written is read back', async () => {
  useBackend(memoryBackend());
  await writeCopy(1, copyFor(1));
  assert.deepEqual(await readCopy(1), copyFor(1));
});

test('copies are kept per user', async () => {
  useBackend(memoryBackend());
  await writeCopy(1, copyFor(1));
  await writeCopy(2, copyFor(2));
  assert.equal((await readCopy(1)).user.id, 1);
  assert.equal((await readCopy(2)).user.id, 2);
  assert.equal(await readCopy(3), null);
});

test('deleteCopy removes only that user', async () => {
  useBackend(memoryBackend());
  await writeCopy(1, copyFor(1));
  await writeCopy(2, copyFor(2));
  await deleteCopy(1);
  assert.equal(await readCopy(1), null);
  assert.equal((await readCopy(2)).user.id, 2);
});

test('lastUser round-trips and clears with null', async () => {
  useBackend(memoryBackend());
  assert.equal(await lastUser(), null);
  await setLastUser({ id: 1, name: 'A', role: 'admin' });
  assert.deepEqual(await lastUser(), { id: 1, name: 'A', role: 'admin' });
  await setLastUser(null);
  assert.equal(await lastUser(), null);
});

test('generic items round-trip and remove', async () => {
  useBackend(memoryBackend());
  await setItem('pending:1', [{ a: 1 }]);
  assert.deepEqual(await getItem('pending:1'), [{ a: 1 }]);
  await removeItem('pending:1');
  assert.equal(await getItem('pending:1'), null);
});

test('with no backend and no indexedDB it falls back to memory and round-trips', async () => {
  assert.equal(globalThis.indexedDB, undefined);
  useBackend(null);
  await writeCopy(7, copyFor(7));
  assert.deepEqual(await readCopy(7), copyFor(7));
});

test('a backend that throws makes reads resolve to null', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const broken = { get: async () => { throw new Error('refused'); }, set: async () => { throw new Error('refused'); }, remove: async () => { throw new Error('refused'); } };
  useBackend(broken);
  assert.equal(await readCopy(1), null);
  assert.equal(await lastUser(), null);
  assert.equal(await getItem('x'), null);
  await writeCopy(1, copyFor(1));
  await deleteCopy(1);
  await setLastUser(null);
  await setItem('x', 1);
  await removeItem('x');
  assert.equal(warn.mock.callCount(), 1);
});
