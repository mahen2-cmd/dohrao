// What the home page works out without a page: a folder's totals over its decks.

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
