# Nested Folders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Folders inside folders, to any depth, on the owner's home page.

**Architecture:** Each folder in the synced settings list `folders` gets an optional `parent` (another folder's id). `js/store.js` reads the flat list forgivingly into a tree and `homeGroups` returns that tree. `js/app.js` draws folder sections recursively, and folder menus, pickers and drag and drop learn about parents. No server change.

**Tech Stack:** Plain ES modules, no build step, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-11-nested-folders-design.md`

## Global Constraints

- Folder entry: `{ id, name, parent? }`. Top level means no `parent` key, so don't write `parent: null`.
- `MAX_FOLDERS = 50` and the 80-character names stay.
- An unknown parent or a loop reads as top level. A deck whose folder is unknown reads as loose.
- Inside a folder: subfolders first, then decks. Siblings keep the list's order.
- Indent per level: 22px on desktop and 16px on a phone. It stops growing after depth 4.
- Label: `Name · 2 folders · 3 decks`. The folders part appears only when there are subfolders, and decks count every shown deck in the subtree. With neither it reads `Name · empty`, and with folders but no decks it reads `Name · 2 folders`.
- Deleting a folder moves its direct decks and subfolders up to its parent, or to the top level / loose.
- Start review, today's figures, Hidden and the server are unchanged.

## Review Focus

- **A folder dragged or moved into its own descendant.** It must be refused, and those headings must not light up as drop targets. → Task 1 test `moveFolder refuses itself and its descendants`.
- **A deck filed in a nested folder whose ancestor is closed.** Its folder's open state is kept, but Shift-click range picking must skip it, because it isn't on screen. → Task 3 `pageOrder` step.
- **A list made by an older copy.** For example, a child whose parent was deleted there. It must show at the top level, never vanish. → Task 1 test `an orphaned or looping parent reads as top level`.
- **Deleting a middle folder whose decks have homeOrder.** They must land at the end of the parent's decks, not jump into its middle. → Task 1 test `deleteFolder moves contents up one level`.
- **A hidden deck deep in a tree.** It must not be counted in any ancestor's totals or label. → Task 2 test.

---

### Task 1: The folder tree in the store

**Files:**
- Modify: `js/store.js` (folders section, about lines 897-1015)
- Test: `tests/store.test.js` (folder tests, about lines 828-990)

**Interfaces:**
- Produces:
  - `folderParent(id: string): string | null`: the effective parent. It is null for top level, an unknown parent, or a loop.
  - `folderTree(): Array<{ folder, depth: number }>`: every folder in display order (depth first, siblings in list order), with depth 0 for the top level.
  - `folderInside(id: string): Set<string>`: the folder's id plus every descendant's.
  - `createFolder(name, parentId = null)`: an unknown parentId means top level.
  - `moveFolder(id, parentId: string | null): boolean`: false when refused (itself, a descendant, or an unknown id).
  - `deleteFolder(id): { decks: number, folders: number }`: the direct decks and subfolders moved up.
  - `homeGroups(list).folders`: top-level nodes, each `{ folder, folders: Node[], decks: Deck[] }`. `loose`, `hidden` and `shown` are unchanged.
  - `folderNode(groups, id): Node | null`: finds a node anywhere in the tree.

- [ ] **Step 1: Write the failing tests** in `tests/store.test.js`, after the existing folder tests:
  - `folders can be made inside folders and read as a tree`:
    - Build P, then C1 = `createFolder('C1', P.id)`, G = `createFolder('G', C1.id)`, and a top-level Q.
    - `folderTree()` maps to `[[P,0],[C1,1],[G,2],[Q,0]]` (ids).
    - `folders()` entry for P has no `parent` key, and C1's `parent === P.id`.
    - Put deck a in G and deck b in P. `homeGroups().folders[0]` is P with `.decks` = [b] and `.folders[0].folders[0].decks` = [a]. `folderNode(groups, G.id).decks` = [a].
  - `an orphaned or looping parent reads as top level`:
    - Set `folders` to `[{id:'x',name:'X',parent:'gone'}, {id:'y',name:'Y',parent:'z'}, {id:'z',name:'Z',parent:'y'}]`.
    - `folderParent` is null for all three, and `folderTree()` has all three at depth 0.
  - `moveFolder refuses itself and its descendants`:
    - With P › C1 › G: `moveFolder(P.id, G.id)` and `moveFolder(P.id, P.id)` both return false and leave the list unchanged.
    - `moveFolder(G.id, null)` returns true, and G now has no `parent` key and sits last in the list.
    - `moveFolder(Q.id, C1.id)` puts Q after G among C1's children (`folderTree` order).
  - `deleteFolder moves contents up one level`:
    - P › C1 › {G, deck a, deck b (with homeOrder 0 and 1)}, and P also holds deck c (homeOrder 0).
    - `deleteFolder(C1.id)` returns `{ decks: 2, folders: 1 }`.
    - G's parent is P, a and b have folder P and no homeOrder, and the P node's decks are [c, a, b].
    - Deleting the top-level P then leaves G at the top level and a, b, c loose. Every deck still exists and none is hidden.
  - `moveDecks files decks in a nested folder`: `moveDecks([a.id], G.id)` makes `folderOf(a) === G.id`, and the G node's decks include a.
  - Update the existing test `folders can be created, renamed and deleted…` so that it expects `deleteFolder` to return `{ decks: 2, folders: 0 }`.

- [ ] **Step 2: Run the tests and check that they fail**
  - Run: `node --test tests/store.test.js`
  - Expected: the new tests FAIL (`store.folderTree is not a function`, and so on).

- [ ] **Step 3: Implement the interfaces above in `js/store.js`**
  - Update the section comment ("one level deep" becomes "nested, each with an optional parent").
  - `folderParent`: walk up the parents with a visited set. Any missing parent, or a revisit, means null for the starting folder.
  - `createFolder` adds `parent` only when parentId names an existing folder.
  - `moveFolder` removes the entry and appends it with the new `parent`, deleting the key for the top level.
  - `deleteFolder`: take `up = folderParent(id)`. For direct child folders (`folderParent(f.id) === id`) set the parent to `up` (or delete it). For decks with `folderOf(d) === id` set the folder to `up` (or delete it) and delete `homeOrder`. Then remove the entry.
  - `homeGroups` builds nodes recursively from `folderParent`.
  - `moveDecks` finds the group with `folderNode`.

- [ ] **Step 4: Run all the tests and check that they pass**
  - Run: `npm test`
  - Expected: all pass, including the old folder tests (top-level nodes still have `.folder` and `.decks`).

- [ ] **Step 5: Commit** `js/store.js` and `tests/store.test.js`: "Let folders sit inside folders in the store".

### Task 2: Subtree totals and the label

**Files:**
- Modify: `js/home.js`
- Test: `tests/home.test.js`

**Interfaces:**
- Consumes: Task 1's node shape.
- Produces:
  - `subtreeDecks(node): Deck[]`: the node's decks, then its subfolders' decks, recursively, in page order.
  - `folderLabel(name: string, folders: number, decks: number): string`: worded as in Global Constraints. Use the `plural` wording "1 deck" / "2 decks" and "1 folder" / "2 folders".

- [ ] **Step 1: Write the failing tests** in `tests/home.test.js`:
  - `subtreeDecks takes decks at every depth`: a hand-built node P with decks [b] and child C with decks [a] gives [b, a].
  - `folderLabel words folders and decks`:
    - `('Physics',2,3)` gives `'Physics · 2 folders · 3 decks'`.
    - `('Waves',0,1)` gives `'Waves · 1 deck'`.
    - `('Box',1,0)` gives `'Box · 1 folder'`.
    - `('Empty',0,0)` gives `'Empty · empty'`.
  - Hidden decks never appear in a node (Task 1 `homeGroups` puts them under hidden), so `subtreeDecks` over `homeGroups` with a hidden deck in a grandchild leaves it out. Add this with the store as in Task 1.

- [ ] **Step 2: Run** `node --test tests/home.test.js`. Expected: FAIL (the functions are not exported).

- [ ] **Step 3: Implement both functions in `js/home.js`.** It has no `plural` import, so word it inline.

- [ ] **Step 4: Run** `npm test`. Expected: PASS.

- [ ] **Step 5: Commit** `js/home.js` and `tests/home.test.js`: "Add nested folder totals and wording".

### Task 3: Nested folders on the home page

**Files:**
- Modify: `js/app.js`:
  - `folderSection`, about line 2427
  - `renderHome`, about line 2512
  - `pageOrder`, about line 2240
  - `removeFolder`, about line 2211
  - `deckDropTarget`, about line 2280
  - the drag state near `draggedDecks`
- Modify: the CSS file that holds `.deck-folder` (desktop rules about line 658, phone rules about line 3791)

**Interfaces:**
- Consumes: Task 1 (`homeGroups` tree, `folderInside`, `moveFolder`, `createFolder(name, parentId)`, `deleteFolder` return, `folderTree`) and Task 2 (`subtreeDecks`, `folderLabel`).

There is no unit-test harness for `app.js`; it is checked in the browser in Task 5.

- [ ] **Step 1: Make `folderSection(node, rowOf, open, depth)` recursive.**
  - `rows = subtreeDecks(node).map(rowOf)` feeds the pills, the phone dot and `folderTotals`.
  - The label is `folderLabel(name, node.folders.length, rows.length)`.
  - Inside the `<details>`: the child sections first (depth + 1), then a `ul.deck-list` of `node.decks`, or the empty hint when the node has neither.
  - Set `style="--depth: min(depth,4)"` or a `depth-N` class on the wrap.
- [ ] **Step 2: CSS.** Nested `.deck-folder-wrap` inside a folder gets the same left step as `.deck-folder > .deck-list` (22px desktop, 16px phone).
  - The step is relative to the parent, so cap it: wraps deeper than depth 4 get `margin-left: 0`.
  - Keep the phone ruled-row look. A nested wrap must not add a second top border.
- [ ] **Step 3: `pageOrder(onScreen)`** walks the tree depth first: a node's subfolders, then its decks, then loose decks. With `onScreen`, it skips a node, and so everything under it, when the node isn't open.
- [ ] **Step 4: Update the folder ⋯ menu.** The items are New folder inside…, Move to…, Rename folder and Delete folder.
  - *New folder inside…*: `openFolderDialog({ parentId, onsave })`. `openFolderDialog` passes `parentId` on to `createFolder`. Open the parent too (`keepFolderOpen(parent, true)`) so the new folder shows.
  - *Move to…*: a narrow `modal` titled `Move “Name”`, using the same `modal` helper as `openFolderDialog`.
    - It lists "Top level" then `folderTree()` entries as buttons indented by depth.
    - It leaves out `folderInside(id)` and disables the current parent (marked "here").
    - Clicking calls `moveFolder`, toasts `Moved “Name” to Target` (or `to the top level`), and renders.
- [ ] **Step 5: `removeFolder`.**
  - The confirm message is "The folder goes. Its decks and folders move up to “Parent”." For a top-level folder it ends "…back to your list."
  - The toast echoes it with the counts from `deleteFolder`, for example: `Deleted “C1”. 2 decks and 1 folder moved to “P”.`
  - Leave out any zero part. With nothing inside it reads just `Deleted “C1”.`
- [ ] **Step 6: Desktop drag for folders.**
  - The folder `<summary>` is `draggable` when not on a phone. Dragging sets a `draggedFolder` id.
  - A folder summary accepts a dragged folder only if the target isn't in `folderInside(draggedFolder)` and isn't the current parent. The loose list accepts one only if it isn't already top level. Dropping calls `moveFolder`.
  - Deck drops keep working. A summary takes decks or a folder, whichever is being dragged.
  - Clear `.drop-target` on dragend.
- [ ] **Step 7: Run** `npm test`. Expected: PASS.
- [ ] **Step 8: Commit** `js/app.js` and the CSS: "Show nested folders on the home page and move folders".

### Task 4: Indented folder pickers

**Files:**
- Modify: `js/app.js`:
  - Deck settings `folderOptions`, about line 781
  - import `folderChoice`, about line 1813
  - `pickBar` move menu, about line 2488

**Interfaces:**
- Consumes: `folderTree()`.

- [ ] **Step 1: Use one helper for the indent.** Add `const indented = ({ folder, depth }) => '   '.repeat(depth) + folder.name;` near `openFolders`. In the two `<select>`s, map `store.folderTree()` through it in place of `store.folders()`.
- [ ] **Step 2: Indent the pick bar.** Its menu items use `folderTree()`, with `style: padding-inline-start` of `12 + 14*min(depth,4)` px instead of the spaces.
- [ ] **Step 3: Run** `npm test`. Expected: PASS.
- [ ] **Step 4: Commit**: "List folders as a tree wherever one is picked".

### Task 5: Check in the browser and finish

- [ ] **Step 1: Make a throwaway copy of the data.**
  - Copy `data/recall.json` to the scratchpad.
  - Run `node scripts/migrate-json.js --data <copy> --username admin --name Test` with `RECALL_ADMIN_PASSWORD` set.
  - Add a `.claude/launch.json` entry running `node server.js` with `RECALL_DATA=<copy>` and `PORT=5180`. Start it with `preview_start`.
- [ ] **Step 2: Desktop, light and dark.**
  - Build P › Mechanics › {two decks} and P › Waves, with a third level inside Mechanics.
  - Open and close each level, and check that the totals roll up.
  - Move a folder with Move to… and with drag, and confirm that a descendant is refused.
  - Delete a middle folder and check the toast. Shift-click a range across open folders.
- [ ] **Step 3: Phone (375px), light and dark.** Check the indent, the dots and labels, that a deep (6-level) tree doesn't squeeze, and the ⋯ menu flows.
- [ ] **Step 4: Run** `npm test`. Expected: all pass. Commit any fixes, and commit the spec and plan.
