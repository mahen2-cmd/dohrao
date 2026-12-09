import test from 'node:test';
import assert from 'node:assert/strict';

import { pileSeries, pileStart } from '../js/pile.js';

const D = 86_400_000;
const T = new Date(2026, 10, 1, 12).getTime();

test('a card joins the pile when pulled in, else when first answered, else when added', () => {
  assert.equal(pileStart({ id: 'a', created: T, pulled: T + 5 * D }, { a: T + 2 * D }), T + 5 * D);
  assert.equal(pileStart({ id: 'b', created: T }, { b: T + 2 * D }), T + 2 * D);
  assert.equal(pileStart({ id: 'c', created: T }, {}), T);
});

test('the pile at each moment counts the cards that had joined it by then', () => {
  const cards = [
    { id: 'a', created: T, pulled: T + 1 * D },
    { id: 'b', created: T, pulled: T + 3 * D },
    { id: 'c', created: T },                       // added straight into study
    { id: 'r', created: T, reserved: true },       // still on reserve: never counted
  ];
  const ends = [T - D, T + 0.5 * D, T + 2 * D, T + 4 * D];
  assert.deepEqual(pileSeries(cards, {}, ends), [0, 1, 2, 3]);
});

test('first answers fill in for cards pulled before pulls were recorded', () => {
  const cards = [{ id: 'old', created: T - 100 * D }];
  assert.deepEqual(pileSeries(cards, { old: T + 2 * D }, [T, T + 3 * D]), [0, 1]);
});

test('the moments may come in any order', () => {
  const cards = [{ id: 'a', created: T, pulled: T + D }, { id: 'b', created: T, pulled: T + 3 * D }];
  assert.deepEqual(pileSeries(cards, {}, [T + 4 * D, T, T + 2 * D]), [2, 0, 1]);
});
