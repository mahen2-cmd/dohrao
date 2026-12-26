// What the desktop deck page decides without a page: how wide the tabbed layout reaches, which
// reserve cards Pull in would take, and which ticked cards each column acts on.

import { pickRange } from './home.js';
import { inTab } from './phone.js';

// Up to this width the deck page shows the phone's Reserve / Cards / Topics tabs; wider, the
// reserve and the cards being studied sit side by side.
export const TABBED_DECK_QUERY = '(max-width: 1099px)';

const DEFAULT_AMOUNT = 10;

/** How many cards to pull in: a whole number from 1 to what is available, or 0 when nothing is. */
export function clampAmount(value, available) {
  if (available <= 0) return 0;
  const n = Number.isFinite(value) ? Math.round(value) : Math.min(available, DEFAULT_AMOUNT);
  return Math.min(available, Math.max(1, n));
}

/**
 * Each card's place in the queue Pull in takes from (1 first), and the ids of the next `n`.
 * A search shows some of the queue: its rows keep these places, so the numbers never lie.
 */
export function pullPreview(queue, n) {
  const place = new Map(queue.map((card, i) => [card.id, i + 1]));
  const next = new Set(queue.slice(0, clampAmount(n, queue.length)).map((card) => card.id));
  return { place, next };
}

/** "Pull all 1,465", or "Pull all 212 from Verbs" when a topic is chosen. */
export function pullAllLabel(count, topicName) {
  return `Pull all ${count.toLocaleString()}${topicName ? ` from ${topicName}` : ''}`;
}

/** The ticked ids among `cards` that belong to a list's view: 'reserve' or 'cards'. */
export function ownTicks(selected, cards, view) {
  return cards.filter((card) => selected.has(card.id) && inTab(card, view)).map((card) => card.id);
}

/** Tick or untick one card, in place. Returns the anchor a Shift-click after it starts from. */
export function tickOne(selected, id, on = !selected.has(id)) {
  if (on) selected.add(id);
  else selected.delete(id);
  return { id, added: [] };
}

/**
 * A Shift-click on card `id`, as in a file manager: tick, in place, every card from the anchor to
 * it in `order` (the ids on screen). The next Shift-click starts from the same anchor and replaces
 * this range, so it can shrink too; cards ticked before the range stay ticked. With no anchor on
 * screen, only `id` is ticked and becomes it. Returns the anchor: `{ id, added }`, `added` being
 * the ids this range ticked.
 */
export function tickRange(selected, order, anchor, id) {
  if (!anchor || !order.includes(anchor.id)) return tickOne(selected, id, true);
  for (const other of anchor.added) selected.delete(other);
  const added = pickRange(order, anchor.id, id).filter((other) => !selected.has(other));
  for (const other of added) selected.add(other);
  return { id: anchor.id, added };
}

/**
 * Untick, in place, the cards a list no longer shows: those in its view that are not among
 * `shown`, and any that no longer exist. Ticks in another list's view are left alone.
 */
export function pruneTicks(selected, shown, view, cardOf) {
  const kept = new Set(shown.map((card) => card.id));
  for (const id of [...selected]) {
    const card = cardOf(id);
    if (!card || ((view === 'all' || inTab(card, view)) && !kept.has(id))) selected.delete(id);
  }
}
