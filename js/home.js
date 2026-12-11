// What the home page works out without a page: a folder's totals over its decks, at every depth.

/** Add up the folder's decks' counts (as `store.counts` gives them): all cards, on reserve, and tomorrow. */
export function folderTotals(counts) {
  const totals = { cards: 0, reserve: 0, tomorrow: 0 };
  for (const c of counts) {
    totals.cards += c.cards;
    totals.reserve += c.reserve;
    totals.tomorrow += c.tomorrow.total;
  }
  return totals;
}

/** A folder node's decks (as `store.homeGroups` gives them): its own, then each inner folder's, at every depth. */
export const subtreeDecks = (node) => [...node.decks, ...node.folders.flatMap(subtreeDecks)];

/** The folder's heading: "Physics · 2 folders · 3 decks", leaving out what it has none of. */
export function folderLabel(name, folders, decks) {
  const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const parts = [folders && count(folders, 'folder'), decks && count(decks, 'deck')].filter(Boolean);
  return `${name} · ${parts.length ? parts.join(' · ') : 'empty'}`;
}

/** The folder's line under its name, worded like a deck row's; empty when it holds no cards. */
export function totalsLine({ cards, reserve, tomorrow }) {
  if (!cards) return '';
  return [
    `${cards.toLocaleString()} card${cards === 1 ? '' : 's'}`,
    reserve && `${reserve.toLocaleString()} on reserve`,
    tomorrow && `${tomorrow.toLocaleString()} tomorrow`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The ids from `anchor` to `id` in page order, both included; just `id` when there is no anchor on the page. */
export function pickRange(order, anchor, id) {
  const from = order.indexOf(anchor);
  const to = order.indexOf(id);
  if (from < 0 || to < 0) return [id];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}
