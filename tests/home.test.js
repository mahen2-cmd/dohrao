import { test } from 'node:test';
import assert from 'node:assert/strict';

import { folderTotals, totalsLine } from '../js/home.js';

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
