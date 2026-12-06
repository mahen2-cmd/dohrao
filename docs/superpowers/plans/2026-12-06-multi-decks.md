# Multi-Deck Import and Picking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import several Anki files in one dialog, and pick several home-page decks (Ctrl/⌘-click or Select mode) to move into a folder by menu or drag.

**Architecture:**
- Pure logic lives in small tested modules:
  - `js/ankibatch.js` merges per-file `api/anki` results;
  - `js/home.js` holds range picking;
  - `store.moveDecks` files a block of decks.
- `js/app.js` wires the UI: `pickAnkiFile` / `openAnkiDialog` for the import, and `renderHome` / `deckRow` / drag for picking.

**Tech Stack:** Vanilla ES modules, `node --test`, headless Chrome via Playwright for the visual check.

**Spec:** `docs/superpowers/specs/2026-12-06-multi-decks-design.md`

## Global Constraints
- A plain click on a deck row opens the deck unless Select mode is on.
- Cards repeated across files are imported once; the first file wins.
- Files go to `api/anki` one at a time. A 429 is retried after `Retry-After` (default 10 s), up to 6 tries.
- Copy:
  - status: "Reading 3 of 14…";
  - bar: "3 decks picked" / "Pick decks to move";
  - buttons: "Move to folder", "Done";
  - toast: "Moved 3 decks to Textbooks" / "Moved 3 decks out of their folders";
  - repeat note: "N cards appear in more than one file and will be imported once."

## Review Focus
1. **One file chosen:** the dialog reads exactly as today, naming the file, with no status line. Task 2 keeps the single-file message path.
2. **Every file failing:** the reason toasts as today and no empty dialog opens. Task 2 handles it.
3. **Ctrl/⌘-click on a row's Study button or menu:** buttons keep working, and only the row body picks. Task 4 puts the handler on `.deck-main`.
4. **Picking, then a deck is deleted or hidden elsewhere (sync):** stale ids are ignored. `moveDecks` skips ids that are no longer decks (Task 3 test).
5. **Dragging a picked deck onto its own folder:** nothing breaks, and the order within the folder updates. Task 4 uses `moveDecks` with `at`.

---

### Task 1: `js/ankibatch.js`, merging several files' results
**Files:** Create `js/ankibatch.js`, `tests/ankibatch.test.js`

**Interfaces:** Produces `mergeAnkiResults(results: Array<{file: string, data?: {decks, suspended, blank, sound, missingImages}, error?: string}>) -> {decks, suspended, blank, sound, missingImages, repeated: number, failed: Array<{file, error}>}`.
- Decks with the same `ankiId` merge, in first-seen order. Their cards concatenate, minus card `ankiId`s already seen in this batch.
- `repeated` counts the dropped cards.
- `suspended`, `blank` and `missingImages` are summed; `sound` is the OR across files.

- [ ] Tests:
  - two files with distinct decks → both decks, counts summed;
  - the same deck `ankiId` in two files → one deck with both card sets;
  - the same card `ankiId` in two files → kept once, `repeated` = 1;
  - an error entry → listed in `failed` and contributing nothing;
  - `sound` is true if any file has it.
- [ ] Run and expect FAIL. Implement. Run and expect PASS. Commit.

### Task 2: the multi-file import UI
**Files:** Modify `js/app.js` (`pickAnkiFile` ~1609, `openAnkiDialog` ~1629)

**Interfaces:** Consumes `mergeAnkiResults`.

- [ ] Rewrite `pickAnkiFile`:
  - Set `multiple: true`.
  - For each file in order, POST it to `api/anki`. On 429, wait `Retry-After` seconds (default 10), up to 6 tries.
  - Collect `{file, data}` or `{file, error}`.
  - With more than one file, show a persistent status element (class `toast`): "Reading i of n…". Remove it when done.
  - If every file failed, toast the first error and stop. Otherwise call `openAnkiDialog(label, merged)`, where `label` is the file name for one file and `"${n} files"` for more.
- [ ] `openAnkiDialog` takes the merged result and adds notes: one per failed file ("X could not be read: reason") and the repeated-cards note.
- [ ] Run `npm test` (all pass). Commit.

### Task 3: `store.moveDecks` and range picking
**Files:** Modify `js/store.js` (near `setDeckFolder` ~558), `js/home.js`; tests in `tests/store.test.js` and `tests/home.test.js`

**Interfaces:**
- Produces `store.moveDecks(ids: string[], folderId: string|null, at?: {id: string, after: boolean}) -> number`:
  - files each existing, shown deck in `folderId`;
  - then reorders the target group so the moved decks sit, in the order given, at the end, or just before/after `at.id`;
  - ignores ids that aren't decks;
  - returns how many decks it moved.
- Produces `pickRange(order: string[], anchor: string|null, id: string) -> string[]`: the ids from `anchor` to `id` inclusive, in page order. With no anchor (or one not in `order`), it returns `[id]`.

- [ ] Tests for `moveDecks`:
  - three decks moved into a folder come last in the given order, and the group's order is `homeOrder` 0..n;
  - with `at`, they're placed after the row;
  - unknown ids are skipped;
  - moving to null takes them out of their folders.
- [ ] Tests for `pickRange`: forward, backward, missing anchor.
- [ ] Run and expect FAIL. Implement. Run and expect PASS. Commit.

### Task 4: Select mode, Ctrl/⌘-click, the bar, and dragging several decks
**Files:** Modify `js/app.js` (`deckRow` ~2054, `deckDropTarget` / `dropDeck` ~2008, `renderHome` ~2179, the keydown handler, the render view reset) and `css/styles.css`

**Interfaces:** Consumes `store.moveDecks` and `pickRange`.

- [ ] Add module state:
  - `picking = { on: false, ids: new Set(), anchor: null }`;
  - `render()` resets it when the view isn't home.
- [ ] Rows:
  - In Select mode, the row gets a `span.deck-pick` tick box (`role="checkbox"`, `aria-checked`), and a picked row gets class `picked`. Clicking anywhere on the row toggles it and prevents navigation.
  - `.deck-actions` and the phone due link are hidden in Select mode (CSS on `.picking`).
  - Outside Select mode, Ctrl/⌘-click on `.deck-main` turns Select mode on and toggles; Shift-click uses `pickRange` over the page order of shown decks (folders first, then loose).
- [ ] Header: a "Select" button (`wide-only`) and a "Select decks" item in the phone menu.
- [ ] Bar: `div.pick-bar`, sticky at the bottom, showing the count text, a `menu()` "Move to folder" (folders, "No folder", "New folder…" via `openFolderDialog({ onsave })`) and a "Done" button.
- [ ] Escape leaves Select mode, and only when no dialog is open.
- [ ] Drag: when the dragged deck is picked, every picked deck goes.
  - `draggedDeck` becomes `draggedDecks: string[]`.
  - `accepts()` is true unless every dragged deck is already in that group without a row target.
  - `dropDeck` calls `store.moveDecks(draggedDecks, folderId, at)`.
  - A multi-deck drop toasts the count.
- [ ] Moving from the menu calls `moveDecks(ids, folderId)`, then toasts, ends Select mode and renders.
- [ ] `npm test` passes. Headless check (desktop and 390px):
  - Ctrl-click picks two decks and the bar shows "2 decks picked";
  - Move to folder files them;
  - Select mode on a phone shows ticks and hides Study;
  - a plain click still opens a deck when not selecting.
- [ ] Commit.
