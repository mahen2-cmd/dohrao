# Nested folders

## Intent

Folders today are one level deep. The owner wants to group folders inside folders, to any depth: for example Physics › Mechanics › chapter decks, next to Physics › Waves. Like folders today, this is personal: only the owner's own home page changes.

## Goals

- Make a folder inside a folder, and move a folder into another folder or back out to the top level.
- Every folder, at every level, opens and closes on its own. Which ones are open is remembered, as today.
- A folder heading's due pills, its phone due dot and its "cards · on reserve · tomorrow" line add up every deck nested under it.
- Works on desktop and phone, in light and dark, in the existing calm style (`DESIGN.md`, `PRODUCT.md`).

## Non-goals

- No change to Start review. It is one button over every shown deck, so it already counts everything.
- No reordering of folders. They keep the order they were made in, within their parent.
- Select mode (Ctrl/⌘-click, the Select button) still picks only decks. Folders move one at a time.
- No change for people a deck was given to, nothing on the Admin screen, no server change.

## Anti-goals

- Deleting a folder must never delete or hide a deck or a folder inside it.
- A folder must never end up inside itself, whatever happens on two devices.
- Deep trees must not squeeze names off a phone screen.

## Approaches

- **A. A `parent` field on each folder in the existing settings list (picked).** `folders: [{ id, name, parent? }]`, flat, in creation order. No server change. Older copies of the app (offline mode keeps them around for a while) still read the list. They show every folder flat at the top level, keep `parent` when renaming, and lose nothing.
- **B. A nested tree in settings (`children` arrays).** Dropped: older copies would not see nested folders at all, so their decks would appear loose there. It also makes every edit a tree rewrite.
- **C. A folder path on each deck (`Physics/Mechanics`).** Dropped: renaming or moving a folder would have to rewrite every deck below it. It also brings back the shared-name problem the first folder design avoided.

## Design

### Data (`js/store.js`)

- A folder may have `parent`: the id of another folder. Absent means top level.
- **Reading is forgiving.** A `parent` that names a missing folder, or that would make a loop, counts as top level. A deck whose `folder` names a missing folder counts as loose, as today. So orphans left by an older copy's delete, or by two devices, still show.
- `createFolder(name, parentId = null)` adds the folder at the end of the list. The 50-folder cap stays, and the 16 KB settings cap leaves plenty of room.
- `moveFolder(id, parentId)` (null = top level) refuses a move into the folder itself or anything inside it. The folder goes to the end of its new parent's folders, because the list order is the display order among siblings.
- `deleteFolder(id)` moves the folder's contents **up one level**. Its subfolders get the deleted folder's parent. Its decks get that parent as their folder, or become loose. Moved decks go to the end of their new group, after the decks already there, keeping their own order. It returns how many decks and folders moved, for the toast.
- `homeGroups` returns a tree. Each node is `{ folder, folders: [child nodes], decks }`, top-level nodes first, then `loose`, `hidden` and `shown` as today. Hidden decks still go only under Hidden.
- `moveDecks` and `setDeckFolder` work for a folder at any depth.

### Home page (`js/app.js`, `css`)

- `folderSection` renders itself recursively. Inside an open folder come its subfolders first, then its decks.
- **Indent:** each level steps in by the same amount a folder's decks are indented today (22px on desktop, 16px on a phone). After level 4 the indent stops growing.
- **Label:** "Name · 2 folders · 3 decks". The deck count includes every nested deck, and the folders part appears only when there are subfolders. A folder with neither still reads "Name · empty".
- **Totals:** the due pills, the phone dot and the totals line are summed over every shown deck in the subtree (`folderTotals` over the subtree's counts).
- **Folder ⋯ menu:** New folder inside…, Move to…, Rename folder, Delete folder.
  - *Move to…* offers your folders as an indented tree plus "Top level". It leaves out the folder itself and everything inside it, and marks where the folder is now.
  - *Delete* confirms with "Its decks and folders move up to ‘Physics’" (or "back to your list" for a top-level folder), and the toast says the same.
- **Desktop drag and drop:** a folder heading can be dragged onto another folder's heading to move it there, or onto the loose list to move it to the top level. A folder can't be dropped on itself or anything inside it, and those headings don't light up. Deck drag and drop works onto a folder at any depth.
- **Phones:** everything goes through the ⋯ menu. No drag.

### Folder lists elsewhere

The Folder setting in Deck settings, Select mode's *Move to folder*, and *Import into a folder* all list folders in tree order, indented by depth. *New folder…* in those lists still makes a top-level folder.

### Unchanged

- Start review, today's figures, Upcoming, Statistics, Hidden.
- Server: settings are stored whole, and the deck `folder` pref is already only checked to be a short string. `giveTo` already drops `folder`.
- Offline mode: folder changes are settings changes and queue like the rest. When two devices both change folders, the last one to sync wins the folder list, as today. The forgiving read covers a deck whose folder vanished.

## Testing

- Store tests: tree building, orphan and loop parents read as top level, create inside, move (refusing self and descendants), delete moving contents up one level, `moveDecks` into a nested folder.
- Home helpers: subtree totals and the label wording.
- Browser: a throwaway copy of the data, on desktop and phone widths, light and dark. Nest three levels, move a folder in and out, open and close each level, delete a middle folder, and drag on desktop.

## Builder's calls

- Whether *Move to…* is a small dialog or a menu. Pick whichever fits the existing dialogs and phone menus best.
- How the indented tree shows in a `<select>` (for example leading non-breaking spaces).
- How the open state, Ctrl/⌘-click range picking (page order) and the empty-folder hint carry over to nested folders, kept consistent with today's behaviour.

Settled while writing this up (calls, not the owner's):
- Folder counts, like the totals, count shown decks only. Hidden decks stay out.
- Subfolders that move up after a delete keep their place in the flat list, so they sit among their new siblings by creation order.
- The delete toast counts the folder's direct decks and subfolders. Anything deeper stays inside its subfolder.
- Two folders naming each other as parent (only reachable through bad data) both read as top level.
