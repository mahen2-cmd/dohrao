// Practice: going over cards that are not due, as often as someone likes. A practice round never
// schedules anything; it only decides which card comes next. These are pure functions of the data.

import { State } from './fsrs.js';
import { inFilter, resolveFilter } from './topics.js';

/** How many cards later a missed card comes back in the round. */
export const REQUEUE_GAP = 3;

/** The cards a deck can practise: studied at least once, not in the reserve, in its study filter. */
export function practiceCards(deck, cards) {
  const set = resolveFilter(deck, deck.studyFilter);
  return cards.filter((c) => !c.reserved && c.state !== State.New && inFilter(c, set, deck));
}

/** A new round over `ids`, shuffled. `got` counts cards answered right; `firstTime`, those never missed. */
export function startRound(ids, random = Math.random) {
  const queue = [...ids];
  for (let i = queue.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }
  return { queue, total: queue.length, got: 0, firstTime: 0, missed: new Set() };
}

export const currentId = (round) => round.queue[0] ?? null;

/** Answer the current card: right, it leaves the round; missed, it comes back a few cards later. */
export function answer(round, gotIt) {
  const id = round.queue.shift();
  if (id == null) return;
  if (gotIt) {
    round.got++;
    if (!round.missed.has(id)) round.firstTime++;
  } else {
    round.missed.add(id);
    round.queue.splice(Math.min(REQUEUE_GAP, round.queue.length), 0, id);
  }
}

/** Take a card out of the round (deleted, say), so the total no longer counts it. */
export function dropCard(round, id) {
  if (!round.queue.includes(id)) return;
  round.queue = round.queue.filter((x) => x !== id);
  round.total--;
}

export const isDone = (round) => round.queue.length === 0;

/**
 * Whether a card still belongs in a practice round: still in the deck and, for a whole-deck
 * round, not on the reserve and in the deck's study filter. A round of hand-picked cards keeps
 * any card of the deck, as it was chosen card by card.
 */
export function staysInRound(card, deck, picked) {
  if (!card || card.deckId !== deck.id) return false;
  return picked || (!card.reserved && inFilter(card, resolveFilter(deck, deck.studyFilter), deck));
}
