import test from 'node:test';
import assert from 'node:assert/strict';

import { overlay } from '../js/overlay.js';

const fresh = () => ({
  decks: [{ id: 'd1', name: 'One' }, { id: 'd2', name: 'Two' }],
  cards: [{ id: 'c1', deckId: 'd1' }, { id: 'c2', deckId: 'd2' }],
  daily: {},
  log: {},
  time: {},
  settings: {},
  reviews: [],
  reviewsUndone: [],
});

test('overlay puts and deletes decks and cards', () => {
  const state = fresh();
  overlay(state, { decks: [{ id: 'd1', name: 'Uno' }, { id: 'd3', name: 'Three' }], cards: [{ id: 'c3', deckId: 'd3' }] });
  assert.deepEqual(state.decks.map((d) => d.name), ['Uno', 'Two', 'Three']);
  assert.deepEqual(state.cards.map((c) => c.id), ['c1', 'c2', 'c3']);

  overlay(state, { deletedDecks: ['d1'], deletedCards: ['c2'] });
  assert.deepEqual(state.decks.map((d) => d.id), ['d2', 'd3']);
  assert.deepEqual(state.cards.map((c) => c.id), ['c3']);

  overlay(state, { deletedDecks: ['d2'], decks: [{ id: 'd3', name: 'Skipped' }] }, new Set(['d2', 'd3']));
  assert.deepEqual(state.decks.map((d) => d.name), ['Two', 'Three']);
});

test('overlay merges counts keeping the larger', () => {
  const state = fresh();
  state.daily = { '2026-01-01': 5 };
  overlay(state, { daily: { '2026-01-01': 3 } });
  assert.equal(state.daily['2026-01-01'], 5);
  overlay(state, { daily: { '2026-01-01': 7 }, settings: { newPerDay: 9 } });
  assert.equal(state.daily['2026-01-01'], 7);
  assert.deepEqual(state.settings, { newPerDay: 9 });
});

test('overlay ignores reviews on a state without a review list', () => {
  const state = { decks: [], cards: [], daily: {}, log: {}, time: {} };
  overlay(state, { reviews: [{ id: 'r1' }], deletedReviews: ['r2'] });
  assert.equal(state.reviews, undefined);
  assert.equal(state.reviewsUndone, undefined);
});
