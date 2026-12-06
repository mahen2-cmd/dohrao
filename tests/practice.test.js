import test from 'node:test';
import assert from 'node:assert/strict';

import { Rating, State } from '../js/fsrs.js';
import { REQUEUE_GAP, answer, currentId, dropCard, isDone, practiceCards, staysInRound, startRound } from '../js/practice.js';
import * as store from '../js/store.js';

const T0 = new Date(2026, 0, 1, 9, 0, 0).getTime();
const round = (queue) => ({ queue: [...queue], total: queue.length, got: 0, firstTime: 0, missed: new Set() });

test('the pool is studied, unreserved cards in the study filter', () => {
  store.reset();
  const deck = store.createDeck({ name: 'Calc' });
  const fresh = store.addCard(deck.id, 'new', 'x', T0);
  const a = store.addCard(deck.id, 'a', 'x', T0);
  const b = store.addCard(deck.id, 'b', 'x', T0);
  const kept = store.addCard(deck.id, 'kept', 'x', T0);
  for (const c of [a, b, kept]) store.answerCard(c.id, Rating.Good, T0);
  store.updateCard(kept.id, { reserved: true });
  const cards = store.cardsIn(deck.id);
  assert.equal(store.card(fresh.id).state, State.New);

  assert.deepEqual(practiceCards(store.deck(deck.id), cards).map((c) => c.id), [a.id, b.id]);

  // With a topic chosen, only that topic's studied cards.
  const withTopics = { ...store.deck(deck.id), topics: [{ id: 't1', name: 'Limits', groupId: null }], studyFilter: ['t:t1'] };
  const tagged = cards.map((c) => (c.id === b.id ? { ...c, topic: 't1' } : c));
  assert.deepEqual(practiceCards(withTopics, tagged).map((c) => c.id), [b.id]);

  // Only new cards: nothing to practise.
  assert.deepEqual(practiceCards(store.deck(deck.id), [store.card(fresh.id)]), []);
});

test('a round shuffles with the given random and keeps every id', () => {
  const r = startRound(['a', 'b', 'c', 'd'], () => 0);
  assert.equal(r.total, 4);
  assert.deepEqual([...r.queue].sort(), ['a', 'b', 'c', 'd']);
  assert.notDeepEqual(r.queue, ['a', 'b', 'c', 'd']); // random 0 moves the cards
  assert.equal(currentId(r), r.queue[0]);
  assert.equal(r.got, 0);
  assert.equal(r.firstTime, 0);
});

test('the ids given are not changed by shuffling', () => {
  const ids = ['a', 'b', 'c'];
  startRound(ids, () => 0);
  assert.deepEqual(ids, ['a', 'b', 'c']);
});

test('getting every card first time finishes the round', () => {
  const r = startRound(['a', 'b'], () => 0.5);
  answer(r, true);
  answer(r, true);
  assert.equal(isDone(r), true);
  assert.equal(currentId(r), null);
  assert.equal(r.got, 2);
  assert.equal(r.firstTime, 2);
});

test('a missed card comes back three cards later, or last', () => {
  assert.equal(REQUEUE_GAP, 3);
  const r = round(['a', 'b', 'c', 'd', 'e']);
  answer(r, false);
  assert.deepEqual(r.queue, ['b', 'c', 'd', 'a', 'e']);
  const short = round(['a', 'b']);
  answer(short, false);
  assert.deepEqual(short.queue, ['b', 'a']);
  const alone = round(['a']);
  answer(alone, false);
  assert.deepEqual(alone.queue, ['a']);
  answer(alone, true);
  assert.equal(alone.firstTime, 0);
  assert.equal(alone.got, 1);
  assert.equal(isDone(alone), true);
});

test('dropping a card removes it and shrinks the total', () => {
  const r = round(['a', 'b', 'c']);
  dropCard(r, 'b');
  assert.deepEqual(r.queue, ['a', 'c']);
  assert.equal(r.total, 2);
  dropCard(r, 'zzz'); // got already, or never there
  assert.equal(r.total, 2);
});

test('an empty round is done at once', () => {
  assert.equal(isDone(startRound([])), true);
});

test('a card stays in a round while it fits the pool; hand-picked cards ignore the reserve and topics', () => {
  store.reset();
  const deck = store.createDeck({ name: 'Calc' });
  const other = store.createDeck({ name: 'Other' });
  const fresh = store.addCard(deck.id, 'new', 'x', T0);
  const done = store.addCard(deck.id, 'done', 'x', T0);
  store.answerCard(done.id, Rating.Good, T0);
  const kept = store.addCard(deck.id, 'kept', 'x', T0);
  store.answerCard(kept.id, Rating.Good, T0);
  store.updateCard(kept.id, { reserved: true });
  const filtered = { ...store.deck(deck.id), topics: [{ id: 't1', name: 'Limits', groupId: null }], studyFilter: ['t:t1'] };
  const d = store.deck(deck.id);

  // A whole-deck round: studied, unreserved cards in the filter.
  assert.equal(staysInRound(store.card(done.id), d, false), true);
  assert.equal(staysInRound(store.card(kept.id), d, false), false);
  assert.equal(staysInRound(store.card(done.id), filtered, false), false);
  // A hand-picked round keeps any of the deck's cards: new, reserved, outside the filter.
  for (const c of [fresh, done, kept]) assert.equal(staysInRound(store.card(c.id), filtered, true), true);
  // Gone, or moved to another deck: out either way.
  assert.equal(staysInRound(undefined, d, true), false);
  assert.equal(staysInRound({ ...store.card(done.id), deckId: other.id }, d, true), false);
});
