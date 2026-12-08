# Writing Deck Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deck marked `writing` asks for the Portuguese to be typed. A right answer offers Hard, Good and Easy; a wrong one offers only Again. A one-off script makes "Português A1 – Writing" from Português A1.

**Architecture:** A pure module `js/typing.js` holds the answer check, the mistake diff and the rating rules, all unit-tested. `writing` becomes a shared deck field (owner's, read-only to recipients). `renderStudy` and the study key handler in `js/app.js` show a typing box on writing decks. `scripts/make-writing-deck.js` copies a deck in the database, in the style of `scripts/assign-topics.js`.

**Tech Stack:** Vanilla ES modules, `node --test`, the `h()` DOM helper in `js/app.js`, `node:sqlite` through `server/db.js`.

**Spec:** `docs/superpowers/specs/2026-12-08-writing-deck-design.md`

## Global Constraints

- Not a per-person setting: nothing in the UI sets or clears `writing`; only the script does.
- No change to the scheduler. Typing only limits which ratings are allowed.
- Right → ratings 2, 3, 4 (Hard, Good, Easy); Space/Enter = Good; 1 does nothing. Wrong (or empty) → rating 1 (Again) only; Space, Enter and 1 answer Again.
- Correct means (option A): only the text before "Show more", markup removed (`speechText`); bracketed text dropped; lower-case; punctuation `. , ! ? ¡ ¿ ; : " ' « »` and dashes removed; spaces collapsed and trimmed. Accents and articles count. Backs with " / " accept any one option or the whole thing.
- Accent buttons, in this order: á à â ã ç é ê í ó ô õ ú.
- A card whose Portuguese side has an image or maths, or is empty after normalising, studies as a normal card (Show answer, all four buttons).
- Practice mode is unchanged on writing decks.
- Deck name made by the script: `Português A1 – Writing` (en dash). Copy `frontLang`, `backLang`, `saveAudio`, `urdu`, `groups`, `topics`; not tombstones, `ankiId` or `topicsAt`.
- App and server deploy together; the script runs on production only after a backup and with the user's go-ahead.
- UI copy follows PRODUCT.md: plain, short sentences.

## Review Focus

- A back with a full stop and capital ("Olá.") typed as "ola" fails on the accent, and as "olá" passes. Tested in Task 1.
- A recipient's device trying to set `writing: false` on a given deck is refused, and their prefs still save. Tested in Task 2.
- Undo after answering a writing card goes back to an empty typing box, not to the revealed back with all four buttons. Checked by hand in Task 3.
- Typing Space or digits in the box must type into it, not rate or reveal the card. Checked by hand in Task 3.
- Running the script twice doesn't make a second copy. Tested in Task 4.

---

### Task 1: The answer check (`js/typing.js`)

**Files:**
- Create: `js/typing.js`
- Test: `tests/typing.test.js`

**Interfaces:**
- Consumes: `speechText`, `splitMore`, `hasRichContent` from `js/content.js`; `portugueseSide` from `js/urdu.js`.
- Produces:
  - `ACCENTS: string[]`, the 12 letters in the order above.
  - `normaliseAnswer(text: string): string`
  - `expectedAnswer(card, deck): { shown: string, options: string[] } | null`. `shown` is the back's text before "Show more" (for the diff). `options` holds the normalised whole answer plus each normalised " / " option, without duplicates. Null when the Portuguese side has rich content or normalises to ''.
  - `checkAnswer(typed: string, expected): boolean`
  - `diffAnswer(typed: string, expected): Array<{ text: string, ok: boolean }>`. The typed text in runs, compared against whichever option is closest. A run is `ok: false` where it differs.
  - `allowedRatings(correct: boolean | null): number[]`. Null (not a typed card) gives `[1,2,3,4]`, true gives `[2,3,4]`, false gives `[1]`.
  - `isWritingDeck(deck): boolean`, true only for `deck.writing === true`.

- [ ] **Step 1: Write the failing tests** in `tests/typing.test.js`. Use `deck = { frontLang: 'en-GB', backLang: 'pt-PT' }` and cards `{ front, back }`:
  - `normaliseAnswer('  A Casa é NOVA. ')` → `'a casa é nova'`. `normaliseAnswer('«Olá!» — tudo bem?')` → `'olá tudo bem'`.
  - `expectedAnswer({ back: 'a bica (Lisbon word)' }, deck).options` deep-equals `['a bica']`.
  - `expectedAnswer({ back: 'interessado / interessada' }, deck).options` deep-equals `['interessado / interessada', 'interessado', 'interessada']`. (Normalising keeps "/", so the whole thing stays one option.)
  - `expectedAnswer({ back: 'o ano\nShow more\nnotes' }, deck).shown` → `'o ano'`.
  - `expectedAnswer({ back: '[image:0123456789abcdef0123456789abcdef.png]' }, deck)` → null. `expectedAnswer({ back: '\\( x^2 \\)' }, deck)` → null. `expectedAnswer({ back: '...' }, deck)` → null.
  - A reversed card (`reversed: true`) takes its answer from `front`.
  - `checkAnswer`, with E = `expectedAnswer({ back: 'Olá.' }, deck)`: `'olá'` → true, `'OLÁ'` → true, `'ola'` → false, `''` → false.
  - `checkAnswer`, with E = `expectedAnswer({ back: 'o ano' }, deck)`: `'ano'` → false, `'o anó'` → false, `' o  ano '` → true.
  - `checkAnswer`, with E = `expectedAnswer({ back: 'interessado / interessada' }, deck)`: `'interessada'` → true.
  - `diffAnswer('o anó', E for 'o ano')`: joining the texts gives back `'o anó'`, and exactly one run is not ok, with text `'ó'`.
  - `diffAnswer('', E)` → `[]`.
  - `allowedRatings(null)` → `[1,2,3,4]`; `allowedRatings(true)` → `[2,3,4]`; `allowedRatings(false)` → `[1]`.
  - `isWritingDeck({ writing: true })` → true; `isWritingDeck({})` and `isWritingDeck({ writing: 'yes' })` → false.

- [ ] **Step 2: Run them to see them fail.** Run `node --test tests/typing.test.js`. Expected: FAIL, because the module isn't found.

- [ ] **Step 3: Implement `js/typing.js`.**
  - Brackets: drop `\([^)]*\)` before removing punctuation.
  - Punctuation class: `[.,!?¡¿;:"'«»\-–—]`.
  - Diff: compare the lower-cased typed text with the normalised option nearest by edit distance, using a character-level LCS. Characters of `typed` outside the LCS are `ok: false`. Merge neighbouring characters with the same `ok` into runs.
  - Keep each function under about 20 lines, with a one-line doc comment, like `js/urdu.js`.

- [ ] **Step 4: Run them to see them pass.** Run `node --test tests/typing.test.js`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add js/typing.js tests/typing.test.js
git commit -m "Add the typed-answer check for writing decks"
```

### Task 2: `writing` is a shared deck field

**Files:**
- Modify: `server/fields.js:4` (`DECK_SHARED`), `js/store.js:460` (`SHARED_DECK_KEYS`)
- Test: `tests/sync.test.js`, `tests/store.test.js`

**Interfaces:**
- Produces: `deck.writing` on the owner's deck and on given decks in `buildView`. `store.updateDeck(id, { writing })` throws `read-only deck` on a given deck.

- [ ] **Step 1: Write the failing tests.**
  - `tests/sync.test.js`, test "a writing deck reaches the people it is given to and only its owner changes it". The owner saves a deck with `writing: true`. It's assigned to a second user. That user's `buildView` deck has `writing === true`. The second user then saves the deck with `writing: false` and a personal pref (`newPerDay: 5`). Afterwards the owner's stored deck data still has `writing: true`, and the second user's prefs have `newPerDay: 5`. Follow the set-up of the existing given-deck tests in that file.
  - `tests/store.test.js`: on a deck loaded as `assigned: true`, `store.updateDeck(id, { writing: false })` throws `/read-only/`.

- [ ] **Step 2: Run them to see them fail.** Run `node --test tests/sync.test.js tests/store.test.js`. Expected: the new tests FAIL, because `writing` is stored as a personal pref today.

- [ ] **Step 3: Add `'writing'` to the end of both lists.** Keep the two lists identical. The comment in `js/store.js` already says they mirror each other.

- [ ] **Step 4: Run all the tests.** Run `npm test`. Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add server/fields.js js/store.js tests/sync.test.js tests/store.test.js
git commit -m "Share a deck's writing mark with the people it is given to"
```

### Task 3: Typing on the study screen

**Files:**
- Modify: `js/app.js` (`renderStudy` ~3852, `rate` ~3748, `reveal` ~3741, `undoAnswer` ~3761, `currentStudyCard` ~3684, `attachSwipe` ~3778, the study `keydown` handler ~5730, the deck settings dialog ~770)
- Modify: `css/styles.css` (near `.answer-bar`, ~line 1645)
- Modify: `README.md` (`## Studying`, `### Keyboard shortcuts`, `### Deck settings`)

**Interfaces:**
- Consumes: everything Task 1 produces; `deck.writing` from Task 2.
- Session gains `typed: string` (what's in the box, kept across renders) and `correct: boolean | null`. Both reset to `''` and `null` wherever `session.revealed` is reset to false for a new card (`currentStudyCard`).

- [ ] **Step 1: Wire up the state.**
  - In `renderStudy`, compute `const expected = isWritingDeck(deck) ? expectedAnswer(card, deck) : null`. A card is typed when `expected` is not null.
  - Add `check()`. It sets `session.correct = checkAnswer(session.typed, expected)` and then calls `reveal()`.
  - `rate(rating)` returns early unless `allowedRatings(session.correct).includes(rating)`.
  - `undoAnswer` on a typed card sets `revealed: false`, `typed: ''` and `correct: null`, so the box comes back empty.

- [ ] **Step 2: Draw the unrevealed typed card.** The card face shows the front as now. Under it, inside `.flashcard`:
  - An `<input class="typed-answer" lang="pt" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Your answer">`. Its value is `session.typed`, and `oninput` stores it. Enter calls `check()`; this is the input's own keydown, since the global handler ignores inputs. Autofocus it after render unless `isPhone()`.
  - Below the input, a `.accents` row of `ACCENTS` buttons. Each button has `type="button"` and `tabindex="-1"`. On `pointerdown`, call `preventDefault` so focus stays in the box. On click, insert the letter at the selection, update `session.typed` and restore the caret.
  - In the answer bar, a primary `Check` button (with `<kbd>Enter</kbd>`) replaces "Show answer". Leave out the phone "Tap anywhere" hint. Don't attach the tap-to-reveal listener on typed cards.

- [ ] **Step 3: Draw the revealed typed card.**
  - **Right:** above the back, `.typed-result.right` with the check icon and the typed text.
  - **Wrong:** `.typed-result.wrong` with `diffAnswer` runs, the not-ok runs in `<mark>`. Empty input shows "No answer".
  - The back face shows as now (with its speaker and read-aloud).
  - Ratings: render only the `RATINGS` entries in `allowedRatings(session.correct)`, keeping the existing button markup and `intervalRuler`.
  - Pass `allowedRatings(session.correct)` to `attachSwipe`. A swipe that classifies to a rating outside it springs back and shows no stamp.

- [ ] **Step 4: Keyboard.** In the study `keydown` handler:
  - Space, Enter and digits typed in `.typed-answer` already fall through to the input, because of the existing `input` early return.
  - After reveal, Space/Enter calls `rate(session.correct === false ? Rating.Again : Rating.Good)`.
  - Digit keys go through `rate`, which now ignores ratings that aren't allowed.
  - `E` (edit) and `R` (replay) work unchanged.

- [ ] **Step 5: Settings line.** In the deck settings dialog, when `deck?.writing`, add `h('small', { class: 'field-note' }, 'Writing deck: every card is typed.')` next to the Scheduling note. It's text only, with no control.

- [ ] **Step 6: CSS.**
  - `.typed-answer` is a full-width input in the card's type size. Use the existing field styling tokens, and make sure it reads well in dark and light.
  - `.accents` is a wrapping row of small quiet buttons.
  - `.typed-result.right` uses the Good colour and `.typed-result.wrong mark` the Again colour, reusing the rating colour variables.
  - At phone width the box and the accent row sit above the on-screen keyboard. Check that the Check button stays reachable.

- [ ] **Step 7: README.**
  - Under `## Studying`, a short "Writing decks" paragraph giving the rules from the spec's "What counts as correct".
  - Under `### Keyboard shortcuts`: Enter checks.
  - Under `### Deck settings`: the settings line.

- [ ] **Step 8: Check it by hand.** Run `npm start`. On a local deck with `writing: true` (set it once through the dev console with `store.updateDeck`, which is fine on your own deck), check each of these:
  - "Olá." typed as `ola` shows the ó marked and only Again; as `olá` it shows Hard, Good and Easy.
  - Space and `1` typed in the box go into the box.
  - Undo returns to an empty box.
  - A card with an image back shows Show answer and four buttons.
  - Phone width (devtools): the accent buttons keep the keyboard focus, a swipe left on a right answer springs back, and nothing reveals on a tap.
  - Both themes.

  Then run `npm test`. Expected: all PASS.

- [ ] **Step 9: Commit**

```bash
git add js/app.js css/styles.css README.md
git commit -m "Type the answer on writing decks"
```

### Task 4: The copy script

**Files:**
- Create: `scripts/make-writing-deck.js`
- Modify: `scripts/assign-topics.js` (`backupBefore` gains a label)
- Test: `tests/make-writing-deck.test.js`, `tests/assign-topics.test.js` (still passes)

**Interfaces:**
- Consumes: `openDb` from `server/db.js`; `findDeck` and `backupBefore` from `scripts/assign-topics.js`; `CARD_CONTENT` from `server/fields.js`; `newSchedule` from `js/fsrs.js`.
- Changes: `backupBefore(db, dataDir, date = new Date(), label = 'topics')` writes `recall-before-${label}-YYYY-MM-DD.db`. Existing callers are unchanged.
- Produces: `makeWritingDeck(db, { ownerUsername, sourceName, name, now = Date.now() }): { deckId: string, cards: number }`. The CLI is `node scripts/make-writing-deck.js --data <dir> --username <admin> --deck "Português A1" [--name "Português A1 – Writing"] [--dry-run]`. It backs up first with the label `writing-deck` (not on a dry run) and prints the new deck id and card count.

- [ ] **Step 1: Write the failing tests.** Set up an admin, a source deck and three cards the way `tests/assign-topics.test.js` does. Give the source deck `frontLang`, `backLang`, `urdu: true`, `groups`, `topics`, `topicsAt`, `deletedTopicIds` and `ankiId`. Give the cards topics and Urdu fields, plus progress rows for the admin and one other user. Then check:
  - "copies the deck's content as a writing deck". The new deck row has the same owner, `name: 'Português A1 – Writing'`, `writing: true` and the copied fields. It has no `deletedTopicIds`, `ankiId` or `topicsAt`.
  - "copies every card's content under new ids". Three new cards are in the new deck, with ids unlike the source's. Each card's data equals the source's card data picked to `CARD_CONTENT` keys, except `ankiId`, which is dropped. `created` is unchanged.
  - "puts the owner's copies in the reserve in the original order". The owner has progress rows on the new cards with `reserved: true`, `state` New and `order` 0, 1, 2 by `created`. No other user has rows on them, and there are no `assignments` rows.
  - "leaves the source untouched". The source deck, cards and progress rows are byte-for-byte the same as before.
  - "refuses a second copy". Calling it again with the same name throws `/already exists/`.
  - "dry run writes nothing". This goes through the CLI with `--dry-run` via `spawnSync`, as the assign-topics test does.

- [ ] **Step 2: Run them to see them fail.** Run `node --test tests/make-writing-deck.test.js`. Expected: FAIL, because the module isn't found.

- [ ] **Step 3: Implement `scripts/make-writing-deck.js`.**
  - Do it all in one transaction (`db.exec('BEGIN')` / `COMMIT` / `ROLLBACK`, as in assign-topics).
  - Fresh ids come from `randomUUID()`.
  - The deck row's `data` gets `{ name, created: now, writing: true, ...copied }`.
  - Read cards with `ORDER BY rowid` and insert them in that order.
  - Owner progress is `{ ...newSchedule(card.created), reserved: true, order: i }`.
  - Add the `label` parameter to `backupBefore`.

- [ ] **Step 4: Run all the tests.** Run `npm test`. Expected: all PASS, including `tests/assign-topics.test.js`.

- [ ] **Step 5: Commit**

```bash
git add scripts/make-writing-deck.js scripts/assign-topics.js tests/make-writing-deck.test.js
git commit -m "Add a script that makes a writing copy of a deck"
```

### Task 5: Ship it (needs the user's go-ahead)

- [ ] **Step 1:** Ask the user before deploying. Then run `bash deploy/deploy.sh root@62.238.121.206` (see the production-server memory for paths and the key).
- [ ] **Step 2:** Ask the user before running the script on production. Run it once with `--dry-run` and show the user the card count (expected 477). Then run it for real; the script makes the backup itself.
- [ ] **Step 3:** Open the app as the admin. Check that "Português A1 – Writing" shows 477 cards in the reserve, with topics and Urdu, and that a pulled card asks for typing. Then tell the user it's ready to give from the Admin screen.
