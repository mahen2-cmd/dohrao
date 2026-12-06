// Several Anki files read in one go: each file's `api/anki` result, merged into one import.

/**
 * Merge the results of reading several Anki files, in the order they were chosen. Each result
 * is `{ file, data }` or, for a file that could not be read, `{ file, error }`. Decks with the
 * same Anki id become one; a card already met in an earlier file is dropped and counted in
 * `repeated`, so a card in two files is imported once.
 */
export function mergeAnkiResults(results) {
  const merged = { decks: [], suspended: 0, blank: 0, sound: false, missingImages: 0, repeated: 0, failed: [] };
  const deckById = new Map();
  const seen = new Set();
  for (const { file, data, error } of results) {
    if (!data) {
      merged.failed.push({ file, error });
      continue;
    }
    merged.suspended += data.suspended ?? 0;
    merged.blank += data.blank ?? 0;
    merged.missingImages += data.missingImages ?? 0;
    merged.sound ||= Boolean(data.sound);
    for (const deck of data.decks) {
      const cards = deck.cards.filter((card) => {
        if (card.ankiId === undefined || !seen.has(card.ankiId)) return true;
        merged.repeated++;
        return false;
      });
      for (const card of cards) if (card.ankiId !== undefined) seen.add(card.ankiId);
      const existing = deckById.get(deck.ankiId);
      if (existing) existing.cards.push(...cards);
      else {
        const copy = { ...deck, cards };
        deckById.set(deck.ankiId, copy);
        merged.decks.push(copy);
      }
    }
  }
  return merged;
}
