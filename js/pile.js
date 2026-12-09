// The Studying pile over time: how many cards had been taken into study by each moment. Nothing
// records the pile day by day, so it is rebuilt from when each card now in study joined it.
// Cards since deleted or sent back to the reserve have no history left and are not counted.

/** When a card joined the pile: when pulled in from the reserve, else first answered, else added. */
export const pileStart = (card, firstAnswers) => card.pulled ?? firstAnswers[card.id] ?? card.created;

/** For each time in `ends`, how many of `cards` (those not on reserve) had joined the pile by then. */
export function pileSeries(cards, firstAnswers, ends) {
  const starts = cards.filter((c) => !c.reserved).map((c) => pileStart(c, firstAnswers)).sort((a, b) => a - b);
  // How many starts are at or before `end`: a binary search, so `ends` may come in any order.
  const countBy = (end) => {
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= end) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return ends.map(countBy);
}
