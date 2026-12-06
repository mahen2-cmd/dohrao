import test from 'node:test';
import assert from 'node:assert/strict';

import { DAY, Rating, State, dayStart, nextDayAt } from '../js/fsrs.js';
import { dueTotal, minutesFor } from '../js/queue.js';
import * as store from '../js/store.js';

const T0 = new Date(2026, 0, 1, 9, 0, 0).getTime();

test('the shared count matches the home page', () => {
  store.reset();
  const a = store.createDeck({ name: 'A', newPerDay: 3 });
  const b = store.createDeck({ name: 'B', newPerDay: 5 });
  const hidden = store.createDeck({ name: 'Hidden', newPerDay: 5 });
  for (let i = 0; i < 8; i++) store.addCard(a.id, `a${i}`, 'x', T0);
  for (let i = 0; i < 4; i++) store.addCard(b.id, `b${i}`, 'x', T0);
  for (let i = 0; i < 3; i++) store.addCard(hidden.id, `h${i}`, 'x', T0);
  for (let i = 0; i < 4; i++) store.addCard(a.id, `r${i}`, 'x', T0, { reserved: true });
  // Use part of A's new-card allowance on day one, then come back a few days later.
  const [first, second] = store.cardsIn(a.id);
  store.answerCard(first.id, Rating.Good, T0);
  store.answerCard(second.id, Rating.Again, T0);
  store.setHidden(hidden.id, true);

  for (const now of [T0, T0 + 3 * DAY]) {
    const sum = store
      .decks()
      .filter((d) => !store.isHidden(d))
      .reduce((n, d) => n + store.counts(d.id, now).total, 0);
    assert.ok(sum > 0);
    assert.equal(dueTotal(JSON.parse(store.exportData()), dayStart(now), nextDayAt(now)), sum);
  }
});

test('reserve and hidden decks do not count', () => {
  const now = T0;
  const today = dayStart(now);
  const view = {
    decks: [
      { id: 'r', name: 'Reserve', newPerDay: 10 },
      { id: 'h', name: 'Hidden', newPerDay: 10, hidden: true },
    ],
    cards: [
      { id: 1, deckId: 'r', state: State.New, reserved: true, created: 1 },
      { id: 2, deckId: 'r', state: State.Review, reserved: true, due: today - DAY },
      { id: 3, deckId: 'h', state: State.Review, due: today - DAY },
      { id: 4, deckId: 'h', state: State.New, created: 1 },
    ],
  };
  assert.equal(dueTotal(view, today, nextDayAt(now)), 0);
});

test('a deck with no newPerDay gets the default allowance of 20 new cards', () => {
  const now = new Date(2026, 0, 1, 9).getTime();
  const cards = (n) => Array.from({ length: n }, (_, i) => ({ id: i, deckId: 'g', state: State.New, created: i }));
  const view = (n) => ({ decks: [{ id: 'g', name: 'Given' }], cards: cards(n) });
  assert.equal(dueTotal(view(3), dayStart(now), nextDayAt(now)), 3);
  assert.equal(dueTotal(view(30), dayStart(now), nextDayAt(now)), 20);
});

test('minutesFor estimates from the last 30 study days', () => {
  const same = { daily: { '2026-12-04': 30 }, time: { '2026-12-04': { d: 600 } } };
  assert.equal(minutesFor(12, same, '2026-12-05'), 4);
  assert.equal(minutesFor(1, same, '2026-12-05'), 1);
  assert.equal(minutesFor(5, { daily: {}, time: {} }, '2026-12-05'), null);
  // The window is today and the 29 days before it.
  const old = { daily: { '2026-11-05': 30 }, time: { '2026-11-05': { d: 600 } } };
  assert.equal(minutesFor(12, old, '2026-12-05'), null);
  const edge = { daily: { '2026-11-06': 30 }, time: { '2026-11-06': { d: 600 } } };
  assert.equal(minutesFor(12, edge, '2026-12-05'), 4);
});
