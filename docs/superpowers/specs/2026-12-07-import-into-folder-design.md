# Import into a folder — design

**Date:** 2026-12-07 · **Size:** small change · **Status:** approved approach (A)

## Why

The user imports whole books as one Anki file per chapter (14 for Peterson's *Decision Theory*). Today those decks arrive loose on the home page. Filing them means making a folder and then picking and moving 14 decks, and they land in whatever order the import produced (Ch. 10–14 can sit between Ch. 1 and Ch. 2). The user wants one import to end with one folder holding the book, in reading order.

This is for the user's own home page only. Folders are personal (kept in each person's settings). Shared grouping for the people the admin gives decks to is a later, separate piece of work.

## Goals

- The Import from Anki dialog lets you choose the folder the imported decks go into: No folder, one of your folders, or a new folder named in the dialog.
- With several new decks, it defaults to a new folder named after what the deck names share ("Decision Theory: Ch. 1 …" and "Decision Theory: Ch. 2 …" give "Decision Theory").
- Decks are filed in natural name order (Ch. 2 before Ch. 10), after any decks already in that folder.

## Non-goals and anti-goals

- No folders that travel with shared or admin-given decks (later work).
- No automatic folders without the user seeing and confirming the choice in the dialog.
- The import must never move a deck the user already has. A file that only adds cards to an existing deck leaves that deck where it is.
- No change to the server or the sync format. Folders and deck `folder` prefs already sync.

## Approaches considered

- **A. A folder choice in the import dialog (picked).** One choice, made while you're looking at the decks. Easy to skip, and reuses the existing folder model.
- B. Automatic folders for imports with a shared name prefix. Rejected: surprising, and awkward to undo.
- C. A "Put in a folder" action on the toast after importing. Rejected: easy to miss, and it disappears.

## Behaviour

- **The control.** A "Folder" `<select>` in the import dialog, shown when the import will create at least one new deck. Its options:
  - No folder
  - the user's folders, in order
  - New folder…
- **New folder.** Choosing New folder… shows a name text field below the select, inline rather than a second modal, `maxLength` 80. An empty name blocks the Import button, which works like the folder dialog's required name.
- **Default choice.**
  - One new deck: No folder.
  - Several new decks: New folder, with the name prefilled from the longest common prefix of the new decks' names, cut back to the last separator (`:`, ` — `, ` – `, ` - `) and trimmed.
  - No usable prefix (shorter than 2 characters after trimming): No folder.
- **Folder limit.** When the user already has `MAX_FOLDERS`, New folder… is left out of the list.
- **On import.** If a new folder was chosen, it is created first. Only the decks this import created are then filed into the chosen folder with `moveDecks`, in natural order by name (`localeCompare` with `numeric: true`). The success toast mentions the folder, e.g. "Imported 966 cards from Anki into Decision Theory".
- **Store change.** `importAnkiDecks` must report which decks it created, as opposed to topped up. For example it could take a `created` Set the way it takes `touched`.

## Left to the builder

- Exact wording and layout, matching the dialog's existing `field` and `check` styles.
- Where the prefix and natural-order helpers live. A small pure module with tests is preferred, like `ankibatch.js` and `home.js`.
- Tests: the prefix helper, natural ordering, `importAnkiDecks` reporting created decks, and only created decks being filed.
