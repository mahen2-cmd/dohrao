# Import into a Folder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the Import from Anki dialog file the decks it creates into a chosen or new folder, in natural chapter order.

**Architecture:** A small pure module (`js/importfolder.js`) suggests a folder name and orders decks naturally. `store.importAnkiDecks` reports which decks it created, and a new `store.newAnkiDecks` says which incoming decks would be created. `openAnkiDialog` in `js/app.js` adds a Folder select plus an inline name field, and on submit creates the folder if needed and calls the existing `store.moveDecks`.

**Tech Stack:** Vanilla ES modules, `node --test`, the `h()` DOM helper in `js/app.js`.

**Spec:** `docs/superpowers/specs/2026-12-07-import-into-folder-design.md`

## Global Constraints

- Client-only. No change to the server or the sync format.
- Only decks this import creates are filed. A deck that only gets cards added stays where it is.
- Natural order: `localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })`.
- Separators for the name prefix: `:`, ` — `, ` – `, ` - `. A prefix shorter than 2 characters after trimming means no suggestion.
- Folder names: `maxLength` 80. When `store.folders().length >= store.MAX_FOLDERS`, don't offer New folder….
- Defaults: one new deck gives No folder. Several new decks with a usable prefix give New folder with that name. Several with no usable prefix give No folder.

## Review Focus

- A file that mixes new decks and decks you already have: only the new ones are filed. Tested in Task 2.
- Deck names with no shared prefix ("Biology", "Chemistry"): no suggestion, and the default is No folder. Tested in Task 1.
- A shared prefix that runs into the middle of a word ("Decision Theory: Ch. 1" / "Decision Theory: Ch. 12" share "Decision Theory: Ch. 1"): it is cut back to the separator, giving "Decision Theory". Tested in Task 1.
- Chapter numbers past 9 (Ch. 2, Ch. 10, Ch. 11): filed in numeric order. Tested in Task 1.
- New folder chosen with the name cleared: Import is disabled and nothing is created. Checked by hand in Task 3.

---

### Task 1: Name suggestion and natural order

**Files:**
- Create: `js/importfolder.js`
- Test: `tests/importfolder.test.js`

**Interfaces:**
- Produces: `suggestFolderName(names: string[]) -> string` (`''` when there is no suggestion); `naturalOrder(decks: {name}[]) -> {name}[]` (a new array, sorted).

- [ ] **Step 1: Write the failing tests**

```js
test('suggests the shared part of the deck names, cut at a separator', () => {
  assert.equal(suggestFolderName(['Decision Theory: Ch. 1 Introduction', 'Decision Theory: Ch. 12 Game Theory II', 'Decision Theory: Ch. 2 The Decision Matrix']), 'Decision Theory');
  assert.equal(suggestFolderName(['Physics — Waves', 'Physics — Optics']), 'Physics');
  assert.equal(suggestFolderName(['Stewart - 9.1', 'Stewart - 9.2']), 'Stewart');
});
test('no suggestion without a shared prefix, a separator, or with a single name', () => {
  assert.equal(suggestFolderName(['Biology', 'Chemistry']), '');
  assert.equal(suggestFolderName(['Deck 1', 'Deck 2']), '');   // no separator
  assert.equal(suggestFolderName(['A: x', 'A: y']), '');       // shorter than 2 characters
  assert.equal(suggestFolderName(['Only: one']), '');
  assert.equal(suggestFolderName([]), '');
});
test('orders decks by name with numbers read as numbers', () => {
  const names = ['Ch. 10 x', 'Ch. 2 y', 'Ch. 1 z', 'ch. 11 w'].map((name) => ({ name }));
  assert.deepEqual(naturalOrder(names).map((d) => d.name), ['Ch. 1 z', 'Ch. 2 y', 'Ch. 10 x', 'ch. 11 w']);
});
```

Rule for `suggestFolderName`: with fewer than 2 names, return `''`. Otherwise take the longest common prefix and cut it just before the last occurrence of any separator in it. Trim it, and return it if it is at least 2 characters long, else `''`. With no separator in the prefix, return `''`.

- [ ] **Step 2: Run it and see it fail.** `node --test tests/importfolder.test.js` fails because the module can't be found.
- [ ] **Step 3: Implement both functions in `js/importfolder.js`.** Give the file a header comment like the one in `js/ankibatch.js`.
- [ ] **Step 4: Run it and see it pass.** `node --test tests/importfolder.test.js` passes.
- [ ] **Step 5: Commit.** `git add js/importfolder.js tests/importfolder.test.js && git commit -m "Suggest a folder name for imported decks and order them naturally"`

### Task 2: Store reports new and created decks

**Files:**
- Modify: `js/store.js` (`importAnkiDecks`, about line 673; add `newAnkiDecks` after `ankiCardIds`)
- Test: `tests/anki.test.js` (next to the existing import tests, about line 336)

**Interfaces:**
- Produces: `importAnkiDecks(imported, now, { reserved, touched, created })`. `created` is an optional Set that gets the ids of decks this call made. `newAnkiDecks(imported) -> imported[]` returns the incoming decks that have new cards and no editable deck here with their `ankiId`, i.e. the ones an import would create.

- [ ] **Step 1: Write the failing test**

```js
test('an Anki import says which decks it creates, not those it only tops up', async () => {
  store.reset();
  const { decks } = await readAnkiCollection(legacy(), NOW);
  assert.deepEqual(store.newAnkiDecks(decks).map((d) => d.name), ['Languages::Portuguese']);
  const created = new Set();
  store.importAnkiDecks(decks, NOW, { created });
  const [deck] = store.decks();
  assert.deepEqual([...created], [deck.id]);
  // Topping up the same deck creates nothing.
  store.deleteCard(store.cardsIn(deck.id)[0].id);
  assert.deepEqual(store.newAnkiDecks(decks), []);
  const again = new Set();
  assert.equal(store.importAnkiDecks(decks, NOW, { created: again }), 1);
  assert.equal(again.size, 0);
});
```

- [ ] **Step 2: Run it and see it fail.** `node --test tests/anki.test.js` fails because `store.newAnkiDecks` is not a function.
- [ ] **Step 3: Implement.** In `importAnkiDecks`, add `created?.add(d.id)` inside the `if (!d)` branch. `newAnkiDecks` uses the same test as `importAnkiDecks` (`state.decks.find((x) => x.ankiId === ankiId && editable(x.id))`) and the same `ankiCardIds()` filter for whether a deck has new cards.
- [ ] **Step 4: Run it and see it pass.** `node --test` passes in full.
- [ ] **Step 5: Commit.** `git commit -am "Say which decks an Anki import creates"`

### Task 3: Folder choice in the import dialog

**Files:**
- Modify: `js/app.js` (`openAnkiDialog`, about lines 1679–1759; import `suggestFolderName` and `naturalOrder` at the top)
- Modify: `README.md` (the "Importing from Anki" section, about line 252: add one paragraph)

**Interfaces:**
- Consumes: `suggestFolderName` and `naturalOrder` (Task 1); `store.newAnkiDecks` and the `created` option (Task 2); the existing `store.folders`, `store.createFolder`, `store.moveDecks`, `store.MAX_FOLDERS`, `keepFolderOpen(id, true)`.

- [ ] **Step 1: Build the control.** Set `newDecks = store.newAnkiDecks(incoming)` and `suggested = newDecks.length > 1 ? suggestFolderName(newDecks.map((d) => d.name)) : ''`. When `newDecks.length > 0`:
  - Render a `label.field` titled "Folder" with a `<select>`. Its options are No folder (value `''`), each folder, and New folder… (value `'\u0000new'`, the same sentinel the deck settings use), left out at `MAX_FOLDERS`.
  - Render a text input (`maxLength` 80, placeholder `e.g. Textbooks`), shown only while New folder… is selected. It starts filled with `suggested`.
  - Select New folder… by default when `suggested` is set, otherwise No folder.
  - Put the control after the preview table and before the reserve tick box.
  - Disable the Import button while New folder… is selected and the trimmed name is empty. Wire `input` and `change` events to update it.
- [ ] **Step 2: File on submit.** Pass `created` to `importAnkiDecks`. If a folder was chosen and `created.size > 0`:
  1. Create the folder if New folder… was chosen.
  2. Call `store.moveDecks(naturalOrder([...created].map(store.deck)).map((d) => d.id), folderId)`.
  3. Call `keepFolderOpen(folderId, true)`.
  4. Add ` into ${folder.name}` to the toast, before the reserve wording, e.g. "Imported 966 cards from Anki into Decision Theory".
- [ ] **Step 3: Add the README paragraph.** Say that when an import makes new decks you can choose a folder for them, that importing several decks suggests a new folder named after what their names share, that they are filed in chapter order, and that decks you already have are not moved.
- [ ] **Step 4: Run all the tests.** `node --test` passes in full.
- [ ] **Step 5: Check it by hand in the real app.** Run `RECALL_DATA=$(mktemp -d) node server.js` and use headless Chrome to:
  - import all 14 `decks/decision-theory-ch*.apkg` and check that one "Decision Theory" folder appears, with Ch. 1 … Ch. 14 in order;
  - import a single deck and check that the select defaults to No folder;
  - clear the name and check that Import is disabled;
  - check the layout at 390px width.
- [ ] **Step 6: Commit.** `git commit -am "Let an Anki import put its new decks in a folder"`
