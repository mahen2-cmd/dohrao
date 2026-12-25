// Laying a set of changes over a state, shared by the app and the server.

import { mergeCounts } from './counts.js';

/**
 * Lay changes over `state` in place, leaving out those to the ids in `skip`. Decks and cards are
 * put or deleted (deleting a deck drops its cards), answer counts are merged keeping the larger
 * count, as the server does, and settings are replaced. Reviews are appended too, but only when
 * the state keeps review lists; the server's view of a person has none. A state without a list of
 * cards (the app's store keeps them apart) has its cards left alone.
 */
export function overlay(state, changes, skip = new Set()) {
  const put = (list, items) => {
    const at = new Map(list.map((x, i) => [x.id, i]));
    for (const item of items ?? []) {
      if (skip.has(item.id)) continue;
      if (at.has(item.id)) list[at.get(item.id)] = item;
      else list.push(item);
    }
  };
  const gone = (ids) => new Set((ids ?? []).filter((id) => !skip.has(id)));
  const deletedDecks = gone(changes.deletedDecks);
  const deletedCards = gone(changes.deletedCards);
  state.decks = state.decks.filter((d) => !deletedDecks.has(d.id));
  put(state.decks, changes.decks);
  if (state.cards) {
    state.cards = state.cards.filter((c) => !deletedCards.has(c.id) && !deletedDecks.has(c.deckId));
    put(state.cards, changes.cards);
  }
  if (changes.daily) state.daily = mergeCounts(state.daily, changes.daily);
  if (changes.log) state.log = mergeCounts(state.log, changes.log);
  if (changes.time) state.time = mergeCounts(state.time, changes.time);
  if (changes.settings) state.settings = changes.settings;
  if (!state.reviews || !state.reviewsUndone) return;
  const logged = new Set(state.reviews.map((r) => r.id));
  for (const r of changes.reviews ?? []) if (!logged.has(r.id) && !skip.has(r.id)) state.reviews.push(r);
  for (const id of changes.deletedReviews ?? []) if (!state.reviewsUndone.includes(id)) state.reviewsUndone.push(id);
}
