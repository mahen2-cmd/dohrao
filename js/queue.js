// Today's study queue and the count of cards waiting, as pure functions of the data.
// The home page and the server's reminders both use them, so they always agree.

import { State } from './fsrs.js';
import { inFilter, resolveFilter } from './topics.js';

/** New cards a deck introduces each day unless it says otherwise. */
export const DEFAULT_NEW_PER_DAY = 20;

/**
 * A card's place in its deck's reserve: the lowest comes first. A card never moved has no `order`
 * and stands by its age. A card pulled in keeps its place, to go back to.
 */
export const reservePlace = (c) => c.order ?? c.created ?? 0;

/** Sorts reserve cards into the order they are pulled in. */
export const byReserveOrder = (a, b) => reservePlace(a) - reservePlace(b) || a.created - b.created;

const isLearning = (c) => c.state === State.Learning || c.state === State.Relearning;

/**
 * The cards to study today in one deck. `today` and `tomorrow` are the starts of this study day and
 * the next. The new-card allowance is the deck's, whatever the `filter` (a study filter, see
 * `resolveFilter`): the filter picks which cards fill it, and none means all of them.
 */
export function queueOf(deck, cards, today, tomorrow, filter) {
  const set = resolveFilter(deck, filter);
  const all = cards.filter((c) => !c.reserved);
  const introduced = all.filter((c) => c.introduced >= today).length;
  const allowance = Math.max(0, (deck.newPerDay ?? DEFAULT_NEW_PER_DAY) - introduced);
  return {
    allowance,
    learning: all.filter((c) => isLearning(c) && inFilter(c, set, deck)).sort((a, b) => a.due - b.due),
    // Review cards are scheduled in whole days, so anything due today counts.
    review: all
      .filter((c) => c.state === State.Review && c.due < tomorrow && inFilter(c, set, deck))
      .sort((a, b) => a.due - b.due),
    fresh: all
      .filter((c) => c.state === State.New && inFilter(c, set, deck))
      .sort((a, b) => (a.pulled ?? a.created) - (b.pulled ?? b.created))
      .slice(0, allowance),
  };
}

/**
 * How many cards are waiting today across a view's decks, hidden decks left out.
 * `view` is `{ decks, cards }`, as the store exports it.
 */
export function dueTotal(view, today, tomorrow) {
  const cards = new Map(view.decks.map((d) => [d.id, []]));
  for (const c of view.cards) cards.get(c.deckId)?.push(c);
  let total = 0;
  for (const deck of view.decks) {
    if (deck.hidden === true) continue;
    const q = queueOf(deck, cards.get(deck.id), today, tomorrow);
    total += q.fresh.length + q.learning.length + q.review.length;
  }
  return total;
}

/**
 * About how many minutes `due` cards will take, from the 30 study days ending `todayKey`: the
 * active seconds studied there per answer given. Null when there is no such time or no answers.
 * `view` is `{ daily, time }`.
 */
export function minutesFor(due, view, todayKey) {
  const first = new Date(`${todayKey}T12:00:00Z`);
  first.setUTCDate(first.getUTCDate() - 29);
  const from = first.toISOString().slice(0, 10);
  const inRange = (key) => key >= from && key <= todayKey;
  let answers = 0;
  let seconds = 0;
  for (const [key, n] of Object.entries(view.daily ?? {})) if (inRange(key)) answers += n;
  for (const [key, decks] of Object.entries(view.time ?? {})) {
    if (inRange(key)) for (const s of Object.values(decks)) seconds += s;
  }
  if (!answers || !seconds) return null;
  return Math.max(1, Math.ceil((due * seconds) / answers / 60));
}
