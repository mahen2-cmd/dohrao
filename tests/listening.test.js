import test from 'node:test';
import assert from 'node:assert/strict';

import { deckClips, heardOnly, speaksSide } from '../js/speech-parts.js';
import { createUser } from '../server/auth.js';
import { openDb } from '../server/db.js';
import { applyChanges, buildView } from '../server/sync.js';

const deck = { id: 'd1', frontLang: 'pt-PT', backLang: 'en-US', speak: 'front', listening: true };
const card = { id: 'c1', deckId: 'd1', front: 'Olá.', back: 'Hello' };

test('a listening deck hides a front that can be read aloud, and no other', () => {
  assert.equal(heardOnly(card, deck), true);
  assert.equal(heardOnly(card, { ...deck, listening: undefined }), false);
  // Nothing to hear, or the English on the front: the front is shown.
  assert.equal(heardOnly({ ...card, front: '[image:a.png]' }, deck), false);
  assert.equal(heardOnly({ ...card, reversed: true }, deck), false);
});

test('its front is read whatever auto-play is set to, and its back only when asked', () => {
  for (const speak of ['none', 'back', 'front', 'both']) assert.equal(speaksSide(card, { ...deck, speak }, 'front'), true, speak);
  assert.equal(speaksSide(card, { ...deck, speak: 'none' }, 'back'), false);
  assert.equal(speaksSide(card, { ...deck, speak: 'both' }, 'back'), true);
  assert.deepEqual(deckClips({ ...deck, speak: 'none' }, [card]), [{ text: 'Olá.', lang: 'pt-PT' }]);
});

test('a listening deck reaches the people it is given to, and only its owner changes that', async () => {
  const now = 1_700_000_000_000;
  const db = openDb(':memory:');
  const ana = await createUser(db, { username: 'ana', name: 'Ana', password: 'password-ana' }, now);
  const ben = await createUser(db, { username: 'ben', name: 'Ben', password: 'password-ben' }, now);
  applyChanges(db, ana.id, { decks: [{ id: 'd1', name: 'Listening', created: now, listening: true }] }, now);
  db.prepare('INSERT INTO assignments (deck_id, user_id, active, assigned) VALUES (?, ?, 1, ?)').run('d1', ben.id, now);
  const given = buildView(db, ben.id, now).decks[0];
  assert.equal(given.listening, true);
  applyChanges(db, ben.id, { decks: [{ ...given, listening: false }] }, now);
  assert.equal(buildView(db, ben.id, now).decks[0].listening, true);
});
