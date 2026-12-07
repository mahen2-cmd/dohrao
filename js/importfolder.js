// Filing the decks an Anki import creates into a folder: a name to suggest for a new folder,
// and the order the decks go in.

// What ends a book's name in a deck's name: "Decision Theory: Ch. 1", "Physics — Waves", "Book::Ch. 1".
const SEPARATORS = [':', ' — ', ' – ', ' - '];

/**
 * The name the decks share before their last common separator, to offer as a new folder's
 * name: "Decision Theory" for "Decision Theory: Ch. 1 …" and "Decision Theory: Ch. 2 …".
 * '' when there are fewer than two names or they share nothing worth naming.
 */
export function suggestFolderName(names) {
  if (names.length < 2) return '';
  let prefix = names[0];
  for (const name of names.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < name.length && prefix[i] === name[i]) i++;
    prefix = prefix.slice(0, i);
  }
  const cut = Math.max(...SEPARATORS.map((s) => prefix.lastIndexOf(s)));
  if (cut < 0) return '';
  // Anki joins subdecks with '::', so the cut can leave a colon behind: "Languages:".
  const name = prefix.slice(0, cut).replace(/[\s:–—-]+$/, '');
  return name.length >= 2 ? name : '';
}

/** The decks sorted by name, with numbers read as numbers (Ch. 2 before Ch. 10). A new array. */
export const naturalOrder = (decks) =>
  [...decks].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
