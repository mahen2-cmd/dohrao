import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mergeAnkiResults } from '../js/ankibatch.js';

const deck = (ankiId, name, cardIds) => ({ ankiId, name, settings: {}, custom: [], cards: cardIds.map((id) => ({ ankiId: id, front: `f${id}` })) });
const file = (name, decks, extra = {}) => ({ file: name, data: { decks, suspended: 0, blank: 0, sound: false, missingImages: 0, ...extra } });

test('two files with their own decks give both decks and summed counts', () => {
  const merged = mergeAnkiResults([
    file('a.apkg', [deck(1, 'A', [11, 12])], { suspended: 1, missingImages: 2 }),
    file('b.apkg', [deck(2, 'B', [21])], { suspended: 3, blank: 1 }),
  ]);
  assert.deepEqual(merged.decks.map((d) => d.name), ['A', 'B']);
  assert.equal(merged.suspended, 4);
  assert.equal(merged.blank, 1);
  assert.equal(merged.missingImages, 2);
  assert.equal(merged.repeated, 0);
  assert.deepEqual(merged.failed, []);
});

test('the same deck in two files becomes one deck with both sets of cards', () => {
  const merged = mergeAnkiResults([file('a.apkg', [deck(1, 'A', [11])]), file('b.apkg', [deck(1, 'A', [12])])]);
  assert.equal(merged.decks.length, 1);
  assert.deepEqual(merged.decks[0].cards.map((c) => c.ankiId), [11, 12]);
});

test('a card in two files is kept once, from the first file', () => {
  const merged = mergeAnkiResults([file('a.apkg', [deck(1, 'A', [11, 12])]), file('b.apkg', [deck(2, 'B', [12, 21])])]);
  assert.deepEqual(merged.decks.map((d) => d.cards.map((c) => c.ankiId)), [[11, 12], [21]]);
  assert.equal(merged.repeated, 1);
});

test('a file that failed is listed and adds nothing; sound shows if any file had it', () => {
  const merged = mergeAnkiResults([
    { file: 'bad.apkg', error: 'This file has no Anki collection in it.' },
    file('a.apkg', [deck(1, 'A', [11])], { sound: true }),
  ]);
  assert.deepEqual(merged.failed, [{ file: 'bad.apkg', error: 'This file has no Anki collection in it.' }]);
  assert.equal(merged.decks.length, 1);
  assert.equal(merged.sound, true);
});

test('a deck in a later file whose cards were all met already comes out empty', () => {
  const merged = mergeAnkiResults([file('a.apkg', [deck(1, 'A', [11])]), file('b.apkg', [deck(2, 'B', [11])])]);
  assert.deepEqual(merged.decks.map((d) => [d.name, d.cards.length]), [['A', 1], ['B', 0]]);
  assert.equal(merged.repeated, 1);
});
