import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRecallServer } from '../server.js';
import { openDb } from '../server/db.js';
import { createUser, createInvite } from '../server/auth.js';
import { applyChanges, buildView } from '../server/sync.js';
import { assignDeck, setUrduSwitch } from '../server/admin.js';
import { fingerprintOf } from '../server/fingerprint.js';
import { overlay } from '../js/overlay.js';
import { dayKey } from '../js/progress.js';
import { DAY } from '../js/fsrs.js';

const NOW = Date.now();
const fakeTts = { speak: async () => ({ body: Buffer.from('x'), type: 'audio/mpeg' }), engine: async () => 'Fake' };

/** A server on a free port with a temp data folder, an admin and an invite. */
async function start(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-fp-'));
  const db = openDb(join(dataDir, 'recall.db'));
  const admin = await createUser(db, { username: 'admin', name: 'Admin', password: 'admin-password', role: 'admin' }, NOW);
  const invite = createInvite(db, { uses: 5 }, NOW);
  const server = createRecallServer({ dataDir, tts: fakeTts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { port: server.address().port, db, admin, invite };
}

/** One request; resolves `{ status, headers, json, text, cookie }`. */
function call(port, method, path, { body, cookie, headers = {} } = {}) {
  const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path: `/${path}`,
      headers: {
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        const set = res.headers['set-cookie']?.[0];
        resolve({ status: res.statusCode, headers: res.headers, json, text, cookie: set?.split(';')[0] });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

const signUp = (port, invite, username = 'ben') =>
  call(port, 'POST', 'api/signup', { body: { code: invite, username, name: 'Ben', password: 'ben-password' } });

const deck = { id: 'd1', name: 'Spanish', created: NOW, frontLang: 'es', backLang: 'en', saveAudio: false };
const card = { id: 'c1', deckId: 'd1', front: 'hola', back: 'hello', created: NOW, updated: NOW };
const etagOf = (res) => res.headers.etag?.replace(/^"|"$/g, '');

/** Ben, signed up with one deck and card, and his copy of the collection with its fingerprint. */
async function ben(t) {
  const s = await start(t);
  const user = await signUp(s.port, s.invite);
  await call(s.port, 'POST', 'api/sync', { cookie: user.cookie, body: { decks: [deck], cards: [card], savedAt: NOW } });
  const res = await call(s.port, 'GET', 'api/state', { cookie: user.cookie });
  return { ...s, cookie: user.cookie, userId: user.json.user.id, copy: res.json, fp: etagOf(res) };
}

test('api/state sends an ETag and answers a matching If-None-Match with 304', async (t) => {
  const { port, cookie, fp } = await ben(t);
  assert.match(fp, /^[A-Za-z0-9_-]{22}$/);
  for (const tag of [`"${fp}"`, `W/"${fp}-gzip"`]) {
    const res = await call(port, 'GET', 'api/state', { cookie, headers: { 'If-None-Match': tag } });
    assert.equal(res.status, 304, tag);
    assert.equal(res.text, '');
    assert.equal(res.headers['x-tts-engine'], 'Fake');
    assert.equal(etagOf(res), fp);
  }
  const other = await call(port, 'GET', 'api/state', { cookie, headers: { 'If-None-Match': '"nope"' } });
  assert.equal(other.status, 200);
  assert.equal(other.headers['x-tts-engine'], 'Fake');
  assert.equal(other.json.cards.length, 1);
});

test('the ETag changes when another device changes the collection', async (t) => {
  const { port, db, cookie, userId, fp } = await ben(t);
  applyChanges(db, userId, { cards: [{ ...card, back: 'hi' }] }, NOW);
  const res = await call(port, 'GET', 'api/state', { cookie, headers: { 'If-None-Match': `"${fp}"` } });
  assert.equal(res.status, 200);
  assert.notEqual(etagOf(res), fp);
  assert.equal(res.json.cards[0].back, 'hi');
});

test('the fingerprint does not depend on the order of decks and cards, nor change the view', () => {
  const view = { version: 1, decks: [{ id: 'b' }, { id: 'a' }], cards: [{ id: 'y' }, { id: 'x' }], daily: {}, log: {}, time: {}, settings: {}, savedAt: 0 };
  const turned = { ...view, decks: [...view.decks].reverse(), cards: [...view.cards].reverse() };
  assert.equal(fingerprintOf(view, 'E'), fingerprintOf(turned, 'E'));
  assert.notEqual(fingerprintOf(view, 'E'), fingerprintOf(view, 'F'));
  const fields = { ...view, decks: [{ id: 'b', name: 'B', folder: 'f' }, { id: 'a' }] };
  const fieldsTurned = { ...view, decks: [{ folder: 'f', id: 'b', name: 'B' }, { id: 'a' }] };
  assert.equal(fingerprintOf(fields, 'E'), fingerprintOf(fieldsTurned, 'E'));
  assert.notEqual(fingerprintOf(fields, 'E'), fingerprintOf(view, 'E'));
  assert.deepEqual(view.decks.map((d) => d.id), ['b', 'a']);
});

test('a sync from a current copy returns the new fingerprint, equal to the next api/state ETag', async (t) => {
  const b = await ben(t);
  const { port, cookie, copy } = b;
  let fp = b.fp;
  const today = dayKey(NOW);
  const c1 = () => copy.cards.find((c) => c.id === 'c1');
  const d1 = () => copy.decks.find((d) => d.id === 'd1');
  const sets = {
    answer: () => ({ cards: [{ ...c1(), state: 2, due: NOW + DAY, reps: 1, lastReview: NOW, stability: 3, difficulty: 5 }] }),
    edit: () => ({ cards: [{ ...c1(), back: 'hi there', updated: NOW + 1 }] }),
    'new card': () => ({ cards: [{ id: 'c2', deckId: 'd1', front: 'adiós', back: 'bye', created: NOW, updated: NOW, state: 0, due: NOW, reps: 0, lapses: 0 }] }),
    'deleted card': () => ({ deletedCards: ['c2'] }),
    'new deck': () => ({ decks: [{ id: 'd2', name: 'French', created: NOW, frontLang: 'fr', backLang: 'en', saveAudio: false }] }),
    'card in the new deck': () => ({ cards: [{ id: 'c3', deckId: 'd2', front: 'oui', back: 'yes', created: NOW, updated: NOW }] }),
    'deleted deck': () => ({ deletedDecks: ['d2'] }),
    'deck settings':() => ({ decks: [{ ...d1(), saveAudio: true, urduScript: 'roman', folder: 'f1' }] }),
    hidden: () => ({ decks: [{ ...d1(), hidden: true }] }),
    counts: () => ({ daily: { [today]: 3 }, log: { [today]: { d1: [1, 2, 0, 0] } }, time: { [today]: { d1: 30 } } }),
  };
  let i = 0;
  for (const [name, make] of Object.entries(sets)) {
    const changes = { ...make(), savedAt: NOW + ++i };
    const res = await call(port, 'POST', 'api/sync', { cookie, body: { ...changes, base: fp } });
    assert.equal(res.status, 200, name);
    assert.deepEqual(res.json.rejected, [], name);
    assert.equal(typeof res.json.fingerprint, 'string', name);
    overlay(copy, changes);
    copy.savedAt = changes.savedAt;
    fp = res.json.fingerprint;
    const fresh = await call(port, 'GET', 'api/state', { cookie });
    assert.equal(etagOf(fresh), fp, name);
    assert.equal(fingerprintOf(copy, 'Fake'), fp, `${name}: the phone's copy equals the server's`);
    const again = await call(port, 'GET', 'api/state', { cookie, headers: { 'If-None-Match': `"${fp}"` } });
    assert.equal(again.status, 304, name);
  }
});

test('a sync whose base is stale returns no fingerprint', async (t) => {
  const { port, db, cookie, userId, copy, fp } = await ben(t);
  applyChanges(db, userId, { cards: [{ ...card, back: 'from the laptop' }] }, NOW);
  const changes = { cards: [{ ...copy.cards[0], reps: 1 }], savedAt: NOW + 1, base: fp };
  const res = await call(port, 'POST', 'api/sync', { cookie, body: changes });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.rejected, []);
  assert.equal('fingerprint' in res.json, false);
});

test('a sync with refused ids returns no fingerprint', async (t) => {
  const { port, cookie, fp } = await ben(t);
  const stray = { id: 'cx', deckId: 'nowhere', front: 'a', back: 'b', created: NOW, updated: NOW };
  const res = await call(port, 'POST', 'api/sync', { cookie, body: { cards: [stray], savedAt: NOW + 1, base: fp } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.rejected, ['cx']);
  assert.equal('fingerprint' in res.json, false);
});

test('a sync the server fills in returns no fingerprint', async (t) => {
  const { port, cookie, copy, fp } = await ben(t);
  // The server stamps when the fronts were chosen, so the phone's copy lacks frontShowsAt.
  const res = await call(port, 'POST', 'api/sync', { cookie, body: { decks: [{ ...copy.decks[0], frontShows: 'ur' }], savedAt: NOW + 1, base: fp } });
  assert.deepEqual(res.json.rejected, []);
  assert.equal('fingerprint' in res.json, false);
});

test('a sync to a given deck returns a fingerprint that matches the next api/state', async (t) => {
  const { port, db, invite, admin } = await start(t);
  const user = await signUp(port, invite);
  const userId = user.json.user.id;
  const ptDeck = { id: 'g1', name: 'Portuguese', created: NOW, frontLang: 'en-US', backLang: 'pt-PT', urdu: true };
  const ptCards = [1, 2].map((n) => ({ id: `g${n}c`, deckId: 'g1', front: `one ${n}`, back: `um ${n}`, created: NOW + n, updated: NOW, urdu: `ur ${n}` }));
  applyChanges(db, admin.id, { decks: [ptDeck], cards: ptCards }, NOW);
  assignDeck(db, { ownerId: admin.id, deckId: 'g1', userIds: [userId] }, NOW);
  setUrduSwitch(db, { ownerId: admin.id, deckId: 'g1', userId, on: true }, NOW);
  const first = await call(port, 'GET', 'api/state', { cookie: user.cookie });
  const copy = first.json;
  assert.equal(copy.decks[0].urduSwitch, 'ur');
  const answered = { ...copy.cards[0], state: 2, due: NOW + DAY, reps: 1, lastReview: NOW, reserved: false };
  const changes = { cards: [answered], decks: [{ ...copy.decks[0], folder: 'f1' }], savedAt: NOW + 1 };
  const res = await call(port, 'POST', 'api/sync', { cookie: user.cookie, body: { ...changes, base: etagOf(first) } });
  assert.deepEqual(res.json.rejected, []);
  const fresh = await call(port, 'GET', 'api/state', { cookie: user.cookie });
  assert.equal(res.json.fingerprint, etagOf(fresh));
  overlay(copy, changes);
  copy.savedAt = changes.savedAt;
  assert.equal(fingerprintOf(copy, 'Fake'), etagOf(fresh));
});

test('a sync without base behaves as before', async (t) => {
  const { port, cookie, copy } = await ben(t);
  const res = await call(port, 'POST', 'api/sync', { cookie, body: { cards: [{ ...copy.cards[0], reps: 1 }], savedAt: NOW + 1 } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { rejected: [] });
  const odd = await call(port, 'POST', 'api/sync', { cookie, body: { savedAt: NOW + 2, base: 42 } });
  assert.deepEqual(odd.json, { rejected: [] });
});

test('the view the server fingerprints is the one api/state sends', async (t) => {
  const { port, db, cookie, userId } = await ben(t);
  const res = await call(port, 'GET', 'api/state', { cookie });
  assert.equal(etagOf(res), fingerprintOf(buildView(db, userId, NOW), 'Fake'));
});
