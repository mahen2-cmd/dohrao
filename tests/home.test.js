import { test } from 'node:test';
import assert from 'node:assert/strict';

import { folderLabel, folderTotals, subtreeDecks, totalsLine } from '../js/home.js';
import * as store from '../js/store.js';

test('a folder adds up its decks’ cards, reserve and tomorrow', () => {
  const rows = [
    { cards: 3, reserve: 1, tomorrow: { total: 2 } },
    { cards: 4, reserve: 0, tomorrow: { total: 5 } },
  ];
  assert.deepEqual(folderTotals(rows), { cards: 7, reserve: 1, tomorrow: 7 });
  assert.deepEqual(folderTotals([]), { cards: 0, reserve: 0, tomorrow: 0 });
});

test('the totals line reads like a deck row and leaves out zeros', () => {
  const n = (x) => x.toLocaleString();
  assert.equal(totalsLine({ cards: 1240, reserve: 412, tomorrow: 35 }), `${n(1240)} cards · 412 on reserve · 35 tomorrow`);
  assert.equal(totalsLine({ cards: 1, reserve: 0, tomorrow: 0 }), '1 card');
  assert.equal(totalsLine({ cards: 5, reserve: 0, tomorrow: 1 }), '5 cards · 1 tomorrow');
  assert.equal(totalsLine({ cards: 0, reserve: 0, tomorrow: 0 }), '');
});

test('a shift-pick takes every deck between the last pick and this one, in page order', async () => {
  const { pickRange } = await import('../js/home.js');
  const order = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(pickRange(order, 'b', 'd'), ['b', 'c', 'd']);
  assert.deepEqual(pickRange(order, 'd', 'b'), ['b', 'c', 'd']);
  assert.deepEqual(pickRange(order, null, 'c'), ['c']);
  assert.deepEqual(pickRange(order, 'gone', 'c'), ['c']);
});

test('subtreeDecks takes decks at every depth, a folder’s own first', () => {
  const node = { folder: { id: 'p' }, decks: ['b'], folders: [{ folder: { id: 'c' }, decks: ['a'], folders: [{ folder: { id: 'g' }, decks: ['d'], folders: [] }] }] };
  assert.deepEqual(subtreeDecks(node), ['b', 'a', 'd']);
});

test('a hidden deck deep in a folder is left out of its ancestors', () => {
  store.reset();
  const a = store.createDeck({ name: 'A' });
  const b = store.createDeck({ name: 'B' });
  const p = store.createFolder('P');
  const c = store.createFolder('C', p.id);
  store.setDeckFolder(a.id, c.id);
  store.setDeckFolder(b.id, c.id);
  store.setHidden(b.id, true);
  const [node] = store.homeGroups(store.decks()).folders;
  assert.deepEqual(subtreeDecks(node).map((d) => d.id), [a.id]);
});

test('folderLabel words folders and decks', () => {
  assert.equal(folderLabel('Physics', 2, 3), 'Physics · 2 folders · 3 decks');
  assert.equal(folderLabel('Waves', 0, 1), 'Waves · 1 deck');
  assert.equal(folderLabel('Box', 1, 0), 'Box · 1 folder');
  assert.equal(folderLabel('Empty', 0, 0), 'Empty · empty');
  assert.equal(folderLabel('Big', 1, 1200), 'Big · 1 folder · 1,200 decks');
});
