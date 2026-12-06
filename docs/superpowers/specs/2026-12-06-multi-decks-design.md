# Several decks at once: multi-file Anki import, and picking decks to file

## Why
The user builds decks a chapter per file (14 University Physics files on 2026-12-06). Importing them means 14 trips through the Anki dialog, and filing them means 14 separate drags or Deck settings visits. They want both done in one go.

## 1. Importing several Anki files
- The Import from Anki file chooser accepts several `.apkg`/`.colpkg` files (`multiple`).
- The files are sent to `api/anki` **one after another**: the server reads one package at a time for everyone and answers 429 when busy. A 429 is retried after its `Retry-After` (default 10 s), up to 6 times.
- While reading, a toast-like status reads "Reading 3 of 14…" (for one file, no status beyond today's).
- A file that fails (not a package, too large, still busy after the retries) doesn't stop the batch. The preview lists it: "physics-ch3.apkg could not be read: <reason>". If every file fails, the error is shown as today.
- **One combined preview**, the same dialog as today:
  - its deck table lists every deck from every file;
  - the counts (suspended, blank, missing images) are summed, and the audio note shows if any file had audio;
  - the reserve checkbox and the Import button cover everything.
  - The message line names the file for one file, and says "14 files" for several.
- **Cards repeated across the batch** (the same Anki card id in two files) are imported once: the first file in the order chosen wins. The preview says "N cards appear in more than one file and will be imported once."
- **Decks repeated across the batch** (the same Anki deck id): their cards merge into one deck entry.

## 2. Picking several decks on the home page
- **The picked set** is a set of deck ids on the home page, shared by the two ways of picking.
  - Only shown decks can be picked: loose ones and those in folders. Hidden decks can't.
  - The set is cleared by leaving the home page, by moving the decks, or by Clear or Escape.
- **Ctrl/⌘-click (computer)** on a deck row toggles it in the set instead of opening the deck. Shift-click adds every shown deck between the last toggled deck and this one, in the order they appear on the page. Without a modifier, a click opens the deck as today, unless Select mode is on.
- **Select mode:** a "Select" button sits beside New deck (wide screens) and in the phone ⋯/+ menu.
  - It turns on a tick box at the start of every deck row.
  - In Select mode, a click or tap anywhere on a row toggles it, and the row's own buttons (Study, settings, hide, delete) are hidden.
  - Picking with Ctrl/⌘ also turns Select mode on, so the ticks show what's picked.
- **The bar.** While Select mode is on, a bar sticks to the top of the deck list (the phone's Start review button already fills the bottom): "3 decks picked", a "Move to folder" menu and "Done". With nothing picked it says "Pick decks to move".
  - The menu holds every folder, "No folder" (taking them out) and "New folder…", which asks for a name, then files them.
  - Done (or Escape) leaves Select mode and clears the picks.
- **Dragging (computer)**
  - Dragging a picked deck drags all the picked decks. Dropping them on a folder heading or the loose list files them all.
  - Dropping on a row places them all just above or below that row, in their page order.
  - Dragging an unpicked deck moves only it, as today.
- **Order.** Moved decks keep their relative page order and go to the end of the target group (or at the drop row). They are taken out of their old groups.
- **Afterwards:** a toast says "Moved 3 decks to Textbooks" (or "out of their folders"), Select mode ends and the picks clear.

## Non-goals
- No bulk hide, delete or study for picked decks (only moving).
- No picking on the hidden section.
- No changes to how one Anki file imports beyond the shared dialog.

## Anti-goals
- A plain click must still open a deck.
- Phone rows must not get harder to use outside Select mode.
- Repeated cards across files must never be imported twice.

## Approaches
- **Picking:** the user chose both Ctrl/⌘-click and a Select mode with tick boxes, feeding one picked set (other options were one of them alone).
- **Import:** files go one after another to the existing endpoint, and the client merges them. A new multi-file server endpoint was rejected: the server already serialises imports, and its 100 MB per-request cap would bite a batch.

## Builder's calls
- The pure logic goes in tested modules:
  - merging several `api/anki` results (`js/ankibatch.js`);
  - range picking (`js/home.js`);
  - moving decks as a block (`store.moveDecks`).
- The status line during reading reuses the toast style but stays until the reading ends.
