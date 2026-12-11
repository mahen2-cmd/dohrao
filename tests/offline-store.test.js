import test from 'node:test';
import assert from 'node:assert/strict';

import { Rating } from '../js/fsrs.js';
import * as store from '../js/store.js';
import { useBackend, memoryBackend, readCopy, writeCopy, lastUser, setLastUser, getItem, setItem, setOpenTimeout } from '../js/localcopy.js';
import { dayKey } from '../js/progress.js';

const T0 = new Date(2026, 0, 1, 9, 0, 0).getTime();
const ANA = { id: 'u1', name: 'Ana', role: 'user' };

const json = (status, body, headers = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const view = () => ({
  version: 1,
  decks: [{ id: 'd1', name: 'Words' }],
  cards: [
    { id: 'c1', deckId: 'd1', front: 'um', back: 'one', created: T0 },
    { id: 'c2', deckId: 'd1', front: 'dois', back: 'two', created: T0 + 1 },
  ],
  daily: {},
  log: {},
  time: {},
  settings: {},
  savedAt: 0,
});

/** A browser storage kept in memory. */
class MemoryStorage {
  #items = new Map();
  getItem(key) { return this.#items.has(key) ? this.#items.get(key) : null; }
  setItem(key, value) { this.#items.set(key, String(value)); }
  removeItem(key) { this.#items.delete(key); }
  keys() { return [...this.#items.keys()]; }
}

/** A browser storage that is full: every write is refused. */
class FullStorage extends MemoryStorage {
  setItem() { throw new DOMException('full', 'QuotaExceededError'); }
}

const realFetch = globalThis.fetch;
const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let storage;
test.beforeEach(() => {
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  useBackend(memoryBackend());
  store.setCopyDelay(0);
});
test.afterEach(() => {
  store.setCheckTimeout(8000);
});
test.after(() => {
  globalThis.fetch = realFetch;
  if (realStorage) Object.defineProperty(globalThis, 'localStorage', realStorage);
  else delete globalThis.localStorage;
});

/**
 * Stand in for the server: `answer(url, options)` gives each response, and `api/me` answers as
 * user `me` (signed out when null). Records every request, with its parsed body and headers.
 */
function serve(answer, { me = 'u1' } = {}) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method ?? 'GET', headers: options.headers ?? {}, body: options.body && JSON.parse(options.body) });
    if (url === 'api/me') return me ? json(200, { user: { ...ANA, id: me } }) : json(401, { error: 'signed-out' });
    return answer(url, options);
  };
  return calls;
}

const offline = () => serve(() => { throw new TypeError('network down'); });
const syncs = (calls) => calls.filter((c) => c.url === 'api/sync');
const states = (calls) => calls.filter((c) => c.url === 'api/state');
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/** Put a copy of `data` on the device for Ana, as an earlier visit would have. */
async function keepCopy(data = view(), fingerprint = 'fp0') {
  await writeCopy('u1', { data, fingerprint, voice: 'Google', user: ANA });
  await setLastUser(ANA);
}

const unsentEdit = (front) => JSON.stringify({ cards: [{ ...view().cards[0], front }], savedAt: T0 });

test('load opens from the copy without waiting for the server', async () => {
  await keepCopy();
  store.setCheckTimeout(30);
  const calls = serve(() => new Promise(() => {}));
  assert.deepEqual(await store.load(), { signedIn: true, user: ANA, fromCopy: true });
  assert.equal(store.cardsIn('d1').length, 2);
  assert.equal(store.storageInfo().voice, 'Google');
  assert.equal(store.storageInfo().available, true);
  assert.equal(states(calls).length, 1);
  assert.equal(states(calls)[0].headers['If-None-Match'], '"fp0"');
  assert.ok(!calls.some((c) => c.url === 'api/me'));
  assert.equal(store.storageInfo().offline, false);
  await settle(60);
  assert.equal(store.storageInfo().offline, true);
});

test('a 304 keeps the copy and sends pending changes', async () => {
  await keepCopy();
  storage.setItem('recall.pending.u1', unsentEdit('offline edit'));
  const calls = serve((url, options) => {
    if (url === 'api/state') {
      assert.equal(options.headers['If-None-Match'], '"fp0"');
      return new Response(null, { status: 304, headers: { ETag: '"fp0"', 'X-Tts-Engine': 'Google' } });
    }
    return json(200, { rejected: [], fingerprint: 'fp1' });
  });
  await store.load();
  assert.equal(store.card('c1').front, 'offline edit');
  await store.checkServer();
  assert.equal(store.storageInfo().offline, false);
  const [sent] = syncs(calls);
  assert.deepEqual(sent.body.cards.map((c) => `${c.id}:${c.front}`), ['c1:offline edit']);
  assert.equal(sent.body.base, 'fp0');
  assert.equal(store.card('c2').front, 'dois');
  // Kept until the copy holding the sent edit is written.
  await settle();
  assert.equal(storage.getItem('recall.pending.u1'), null);
});

test('a 200 replaces the copy, keeps pending changes over it and stores the new fingerprint', async () => {
  await keepCopy();
  storage.setItem('recall.pending.u1', unsentEdit('offline edit'));
  const newer = view();
  newer.cards[1].front = 'DOIS';
  newer.cards.push({ id: 'c3', deckId: 'd1', front: 'três', back: 'three', created: T0 + 2 });
  let held;
  const calls = serve(async (url) => {
    if (url === 'api/state') return json(200, newer, { ETag: 'W/"fp1-gzip"', 'X-Tts-Engine': 'Google' });
    // The sync waits, so the copy can be looked at as the check left it.
    await new Promise((resolve) => (held = resolve));
    return json(200, { rejected: [] });
  });
  let notified = 0;
  store.onStorageChange(() => notified++);
  await store.load();
  const checked = store.checkServer();
  await settle();
  assert.equal(store.card('c1').front, 'offline edit');
  assert.equal(store.card('c2').front, 'DOIS');
  assert.ok(store.card('c3'));
  assert.ok(notified >= 1);
  const copy = await readCopy('u1');
  assert.equal(copy.fingerprint, 'fp1');
  // The copy is what the server holds: the unsent edit is not in it.
  assert.equal(copy.data.cards.find((c) => c.id === 'c1').front, 'um');
  assert.equal(copy.data.cards.find((c) => c.id === 'c2').front, 'DOIS');
  assert.equal(syncs(calls).length, 1);
  held();
  await checked;
});

test('sync sends base and keeps the returned fingerprint; without one the fingerprint is dropped', async () => {
  let fingerprint = 'fp1';
  const calls = serve((url) => {
    if (url === 'api/state') return json(200, view(), { ETag: '"fp0"' });
    return json(200, fingerprint ? { rejected: [], fingerprint } : { rejected: [] });
  });
  assert.deepEqual(await store.load(), { signedIn: true });
  store.answerCard('c1', Rating.Good, T0);
  await store.flush();
  assert.equal(syncs(calls)[0].body.base, 'fp0');
  await settle();
  // The copy is what the server now holds, and so is its savedAt.
  const copy = await readCopy('u1');
  assert.equal(copy.fingerprint, 'fp1');
  assert.equal(copy.data.cards.find((c) => c.id === 'c1').reps, 1);
  assert.equal(copy.data.savedAt, syncs(calls)[0].body.savedAt);
  assert.equal(copy.data.reviews, undefined);

  fingerprint = null;
  store.answerCard('c2', Rating.Good, T0);
  await store.flush();
  assert.equal(syncs(calls)[1].body.base, 'fp1');
  await settle();
  assert.equal((await readCopy('u1')).fingerprint, null);
  await store.checkServer();
  assert.equal(states(calls).at(-1).headers['If-None-Match'], undefined);
});

test('a 401 in the background check shows signed out and keeps pending changes for the next log-in', async () => {
  await keepCopy();
  storage.setItem('recall.pending.u1', unsentEdit('offline edit'));
  const calls = serve(() => json(401, { error: 'signed-out' }));
  await store.load();
  await store.checkServer();
  assert.equal(store.storageInfo().signedOut, true);
  assert.equal(JSON.parse(storage.getItem('recall.pending.u1')).unsent.cards[0].front, 'offline edit');
  assert.equal(syncs(calls).length, 0);
  // Opening the app again goes to the log-in page, not to this copy.
  assert.equal(await lastUser(), null);
});

test('a 200 for someone else signs out rather than mixing two people', async () => {
  await keepCopy();
  storage.setItem('recall.pending.u1', unsentEdit('offline edit'));
  const calls = serve((url) => (url === 'api/state' ? json(200, view(), { ETag: '"fpB"' }) : json(200, { rejected: [] })), { me: 'u2' });
  await store.load();
  await store.checkServer();
  assert.equal(store.storageInfo().signedOut, true);
  assert.equal(syncs(calls).length, 0);
  assert.ok(storage.getItem('recall.pending.u1'));
});

test('a stalled api/me in the background check times out, marks offline, and a later check works', async () => {
  await keepCopy();
  store.setCheckTimeout(30);
  let stall = true;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, headers: options.headers ?? {} });
    if (url === 'api/me') return stall ? new Promise(() => {}) : json(200, { user: ANA });
    return json(200, { ...view(), cards: [...view().cards, { id: 'c3', deckId: 'd1', front: 'três', back: 'three', created: T0 + 2 }] }, { ETag: '"fp1"' });
  };
  await store.load();
  await settle(80);
  assert.equal(store.storageInfo().offline, true);
  assert.equal(store.card('c3'), undefined);

  stall = false;
  await store.checkServer();
  assert.equal(store.storageInfo().offline, false);
  assert.ok(store.card('c3'));
  assert.equal((await readCopy('u1')).fingerprint, 'fp1');
});

test('logging out deletes this user\'s copy', async () => {
  serve((url) => (url === 'api/state' ? json(200, view(), { ETag: '"fp0"' }) : url === 'api/logout' ? new Response(null, { status: 204 }) : json(200, { rejected: [], fingerprint: 'fp1' })));
  store.setCopyDelay(20);
  await store.load();
  assert.ok(await readCopy('u1'));
  assert.equal((await lastUser()).id, 'u1');
  store.answerCard('c1', Rating.Good, T0);
  await store.logOut();
  await settle(40);
  assert.equal(await readCopy('u1'), null);
  assert.equal(await lastUser(), null);
});

test('waiting counts unsent answers', async () => {
  let online = false;
  serve((url) => {
    if (url === 'api/state') return json(200, view());
    if (!online) throw new TypeError('network down');
    return json(200, { rejected: [] });
  });
  await store.load();
  assert.equal(store.storageInfo().waiting, 0);
  const told = [];
  store.onStorageChange(() => told.push(store.storageInfo().waiting));
  store.answerCard('c1', Rating.Good, T0);
  store.answerCard('c2', Rating.Good, T0);
  await settle();
  assert.equal(store.storageInfo().offline, true);
  assert.equal(store.storageInfo().waiting, 2);
  store.updateDeck('d1', { newPerDay: 5 });
  assert.equal(store.storageInfo().waiting, 3);
  await settle();
  assert.equal(told.at(-1), 3);
  online = true;
  await store.flush();
  await settle();
  assert.equal(store.storageInfo().waiting, 0);
  assert.equal(store.storageInfo().offline, false);
  assert.equal(told.at(-1), 0);
});

test('pending changes go to the device copy store when browser storage is full', async () => {
  const full = new FullStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: full, configurable: true, writable: true });
  let online = false;
  const calls = serve((url) => {
    if (url === 'api/state') return json(200, view());
    if (!online) throw new TypeError('network down');
    return json(200, { rejected: [] });
  });
  await store.load();
  store.answerCard('c1', Rating.Good, T0);
  await settle();
  assert.deepEqual(full.keys(), []);
  const kept = await getItem('pending:u1');
  assert.deepEqual(kept.unsent.cards.map((c) => c.id), ['c1']);

  // Read back from there on the next load, and sent.
  online = true;
  await store.load();
  assert.equal(store.card('c1').reps, 1);
  await store.flush();
  assert.deepEqual(syncs(calls).at(-1).body.cards.map((c) => c.id), ['c1']);
  await settle();
  assert.equal(await getItem('pending:u1'), null);
});

test('answers the server took stay kept until the copy holding them is written', async () => {
  await keepCopy();
  const calls = serve((url) => (url === 'api/state' ? new Response(null, { status: 304, headers: { ETag: '"fp0"' } }) : json(200, { rejected: [], fingerprint: 'fp1' })));
  store.setCopyDelay(60_000);
  await store.load();
  await store.checkServer();
  store.answerCard('c1', Rating.Good, T0);
  await store.flush();
  assert.equal(syncs(calls).length, 1);
  assert.equal(store.storageInfo().waiting, 0);
  // The copy is not written yet, so the answer stays kept apart from it.
  assert.ok(!(await readCopy('u1')).data.cards.find((c) => c.id === 'c1').reps);
  assert.ok(storage.getItem('recall.pending.u1'));

  // The page is closed before the copy is written, and opened again with no signal.
  offline();
  const reopened = await import('../js/store.js?synced');
  reopened.setCopyDelay(0);
  reopened.setCheckTimeout(30);
  await reopened.load();
  assert.equal(reopened.card('c1').reps, 1);
  assert.equal(reopened.recentDays(1, T0)[0].n, 1);
  assert.equal(reopened.nextCard('d1', T0 + 60_000)?.id, 'c2');
  await settle(60);

  // Once the copy catches up, the kept changes go and nothing is counted twice.
  await store.writeCopySoonest();
  assert.equal(storage.getItem('recall.pending.u1'), null);
  assert.equal((await readCopy('u1')).data.cards.find((c) => c.id === 'c1').reps, 1);
  const again = await import('../js/store.js?caught-up');
  again.setCheckTimeout(30);
  await again.load();
  assert.equal(again.card('c1').reps, 1);
  assert.equal(again.recentDays(1, T0)[0].n, 1);
  assert.equal(again.reviewLog().length, 0);
  await settle(60);
});

/** The server answering checks with a 304 for `fp`, and syncs with `next` as the new fingerprint. */
const unchangedSince = (fp, next) => (url) =>
  url === 'api/state' ? new Response(null, { status: 304, headers: { ETag: `"${fp}"` } }) : json(200, { rejected: [], fingerprint: next });

test('a reopen from an older copy lays what the server took over it and sends only what it did not take', async () => {
  await keepCopy();
  const a = await import('../js/store.js?split');
  a.setCopyDelay(60_000);
  let calls = serve(unchangedSince('fp0', 'fp1'));
  await a.load();
  await a.checkServer();
  a.answerCard('c1', Rating.Good, T0);
  await a.flush();
  assert.equal(syncs(calls).length, 1);
  // The next answer's sync never comes back, and the page is closed before the copy is written.
  globalThis.fetch = () => new Promise(() => {});
  a.answerCard('c2', Rating.Good, T0 + 1000);
  const kept = JSON.parse(storage.getItem('recall.pending.u1'));
  assert.deepEqual(kept.taken.cards.map((c) => c.id), ['c1']);
  assert.equal(kept.taken.reviews, undefined);
  assert.deepEqual(kept.unsent.cards.map((c) => c.id), ['c2']);
  assert.deepEqual(kept.unsent.reviews.map((r) => r.cardId), ['c2']);
  assert.equal(kept.fingerprint, 'fp1');

  // Opened again with no signal: both answers show, each counted once.
  offline();
  const reopened = await import('../js/store.js?split-reopen');
  reopened.setCopyDelay(60_000);
  reopened.setCheckTimeout(30);
  assert.equal((await reopened.load()).fromCopy, true);
  assert.equal(reopened.card('c1').reps, 1);
  assert.equal(reopened.card('c2').reps, 1);
  assert.equal(reopened.recentDays(1, T0)[0].n, 2);
  assert.equal(reopened.reviewLog().length, 1);
  await settle(60);
  assert.equal(reopened.storageInfo().waiting, 1);

  // Back online: the copy with what was taken is the server's fp1, and only the unsent answer goes.
  calls = serve(unchangedSince('fp1', 'fp2'));
  await reopened.checkServer();
  assert.equal(states(calls)[0].headers['If-None-Match'], '"fp1"');
  assert.equal(syncs(calls).length, 1);
  assert.deepEqual(syncs(calls)[0].body.cards.map((c) => c.id), ['c2']);
  assert.deepEqual(syncs(calls)[0].body.reviews.map((r) => r.cardId), ['c2']);
  assert.equal(syncs(calls)[0].body.daily[dayKey(T0)], 2);
  assert.equal(reopened.recentDays(1, T0)[0].n, 2);
  await reopened.writeCopySoonest();
  assert.equal(storage.getItem('recall.pending.u1'), null);
});

test('what the server took is not resent over a newer change from another device', async () => {
  await keepCopy();
  const a = await import('../js/store.js?revert');
  a.setCopyDelay(60_000);
  let calls = serve(unchangedSince('fp0', 'fp1'));
  await a.load();
  await a.checkServer();
  a.answerCard('c1', Rating.Good, T0);
  await a.flush();
  assert.equal(syncs(calls).length, 1);
  const answered = a.card('c1');

  // The page is closed before the copy is written. Later another device changes c1.
  const fromB = view();
  fromB.cards[0] = { ...answered, front: 'changed on B', reps: 2 };
  calls = serve((url) => (url === 'api/state' ? json(200, fromB, { ETag: '"fp2"' }) : json(200, { rejected: [], fingerprint: 'fp3' })));
  const reopened = await import('../js/store.js?revert-reopen');
  reopened.setCopyDelay(0);
  await reopened.load();
  await reopened.checkServer();
  assert.equal(syncs(calls).length, 0);
  assert.equal(reopened.card('c1').front, 'changed on B');
  assert.equal(reopened.card('c1').reps, 2);
  await settle();
  assert.equal(storage.getItem('recall.pending.u1'), null);
  assert.equal((await readCopy('u1')).data.cards.find((c) => c.id === 'c1').front, 'changed on B');
});

test('a copy the device refuses to store is deleted, keeps nothing taken, and the next open loads from the server', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const backend = memoryBackend();
  useBackend(backend);
  const a = await import('../js/store.js?copy-refused');
  a.setCopyDelay(0);
  let calls = serve((url) => (url === 'api/state' ? json(200, view(), { ETag: '"fp0"' }) : json(200, { rejected: [], fingerprint: 'fp1' })));
  await a.load();
  assert.ok(await readCopy('u1'));
  useBackend({ ...backend, set: async () => { throw new DOMException('full', 'QuotaExceededError'); } });
  a.answerCard('c1', Rating.Good, T0);
  await a.flush();
  await settle();
  assert.equal(syncs(calls).length, 1);
  assert.equal(storage.getItem('recall.pending.u1'), null);
  assert.equal(await readCopy('u1'), null);
  const took = a.card('c1');

  // Later answers keep only what is unsent, however many syncs the copy misses.
  globalThis.fetch = () => new Promise(() => {});
  a.answerCard('c2', Rating.Good, T0 + 1000);
  await settle();
  const kept = JSON.parse(storage.getItem('recall.pending.u1'));
  assert.equal(kept.taken, null);
  assert.deepEqual(kept.unsent.cards.map((c) => c.id), ['c2']);

  // The next open has no copy, so it loads from the server and sends the unsent answer.
  useBackend(backend);
  calls = serve((url) => (url === 'api/state' ? json(200, { ...view(), cards: [took, view().cards[1]] }, { ETag: '"fp1"' }) : json(200, { rejected: [], fingerprint: 'fp2' })));
  const reopened = await import('../js/store.js?copy-refused-reopen');
  assert.deepEqual(await reopened.load(), { signedIn: true });
  assert.ok(calls.some((c) => c.url === 'api/me'));
  await settle();
  assert.deepEqual(syncs(calls).map((c) => c.body.cards.map((x) => x.id)), [['c2']]);
});

test('changes kept by an older app, a plain set of changes, are read as unsent', async () => {
  await setItem('pending:u1', { cards: [{ ...view().cards[0], front: 'kept by an older app' }], savedAt: T0 });
  const calls = serve((url) => (url === 'api/state' ? json(200, view(), { ETag: '"fp0"' }) : json(200, { rejected: [], fingerprint: 'fp1' })));
  await store.load();
  assert.equal(store.card('c1').front, 'kept by an older app');
  await settle();
  assert.deepEqual(syncs(calls)[0].body.cards.map((c) => `${c.id}:${c.front}`), ['c1:kept by an older app']);
});

test('when browser storage refuses, its older kept changes stay until IndexedDB has the newer ones', async () => {
  const backend = memoryBackend();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  useBackend({ ...backend, set: async (key, value) => { if (key.startsWith('pending:')) await gate; return backend.set(key, value); } });
  const a = await import('../js/store.js?refused-storage');
  a.setCopyDelay(0);
  serve((url) => (url === 'api/state' ? json(200, view(), { ETag: '"fp0"' }) : new Promise(() => {})));
  await a.load();
  a.answerCard('c1', Rating.Good, T0);
  const older = storage.getItem('recall.pending.u1');
  assert.deepEqual(JSON.parse(older).unsent.cards.map((c) => c.id), ['c1']);

  storage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  a.answerCard('c2', Rating.Good, T0 + 1000);
  await settle();
  assert.equal(storage.getItem('recall.pending.u1'), older);
  release();
  await settle();
  assert.equal(storage.getItem('recall.pending.u1'), null);
  assert.deepEqual((await backend.get('pending:u1')).unsent.cards.map((c) => c.id).sort(), ['c1', 'c2']);
});

test('a device store that never opens loads from the server instead of waiting', async (t) => {
  t.mock.method(console, 'warn', () => {});
  globalThis.indexedDB = { open: () => ({}) };
  t.after(() => { delete globalThis.indexedDB; setOpenTimeout(3000); });
  setOpenTimeout(30);
  useBackend(null);
  serve((url) => (url === 'api/state' ? json(200, view(), { ETag: '"fp0"' }) : json(200, { rejected: [] })));
  const started = Date.now();
  assert.deepEqual(await store.load(), { signedIn: true });
  assert.ok(Date.now() - started < 1000);
  assert.equal(store.cardsIn('d1').length, 2);
});

// Last: the first store is left with a retry timer, which must not reach a later test.
test('an answer given offline survives closing and reopening', async () => {
  await keepCopy();
  offline();
  await store.load();
  store.answerCard('c1', Rating.Good, T0);
  await store.checkServer();
  await settle();
  assert.equal(store.storageInfo().offline, true);

  // Close the app and open it again, still offline.
  const reopened = await import('../js/store.js?reopen');
  reopened.setCopyDelay(0);
  const opened = await reopened.load();
  assert.equal(opened.fromCopy, true);
  assert.equal(reopened.card('c1').reps, 1);
  assert.equal(reopened.reviewLog().length, 1);
  await settle();
  assert.equal(reopened.storageInfo().offline, true);
  assert.equal(reopened.storageInfo().waiting, 1);

  // Once the server can be reached, one sync carries the answer.
  const calls = serve((url) => (url === 'api/state' ? new Response(null, { status: 304, headers: { ETag: '"fp0"' } }) : json(200, { rejected: [], fingerprint: 'fp1' })));
  await reopened.checkServer();
  assert.equal(syncs(calls).length, 1);
  assert.deepEqual(syncs(calls)[0].body.reviews.map((r) => r.cardId), ['c1']);
  assert.equal(reopened.storageInfo().waiting, 0);
});
