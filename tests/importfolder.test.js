import { test } from 'node:test';
import assert from 'node:assert/strict';

import { naturalOrder, suggestFolderName } from '../js/importfolder.js';

test('suggests the shared part of the deck names, cut at a separator', () => {
  assert.equal(suggestFolderName(['Decision Theory: Ch. 1 Introduction', 'Decision Theory: Ch. 12 Game Theory II', 'Decision Theory: Ch. 2 The Decision Matrix']), 'Decision Theory');
  assert.equal(suggestFolderName(['Physics — Waves', 'Physics — Optics']), 'Physics');
  assert.equal(suggestFolderName(['Stewart - 9.1', 'Stewart - 9.2']), 'Stewart');
});

test('Anki subdeck names, joined with ::, leave no stray colon', () => {
  assert.equal(suggestFolderName(['Languages::Portuguese', 'Languages::Spanish']), 'Languages');
  assert.equal(suggestFolderName(['Bio::Cell::A', 'Bio::Cell::B']), 'Bio::Cell');
});

test('no suggestion without a shared prefix, a separator, or with a single name', () => {
  assert.equal(suggestFolderName(['Biology', 'Chemistry']), '');
  assert.equal(suggestFolderName(['Deck 1', 'Deck 2']), '');
  assert.equal(suggestFolderName(['A: x', 'A: y']), '');
  assert.equal(suggestFolderName(['Only: one']), '');
  assert.equal(suggestFolderName([]), '');
});

test('orders decks by name with numbers read as numbers', () => {
  const names = ['Ch. 10 x', 'Ch. 2 y', 'Ch. 1 z', 'ch. 11 w'].map((name) => ({ name }));
  assert.deepEqual(naturalOrder(names).map((d) => d.name), ['Ch. 1 z', 'Ch. 2 y', 'Ch. 10 x', 'ch. 11 w']);
});
