# Practice Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a learner go through a deck's already-studied cards at any time, as practice that never changes the schedule, while their active time still counts as study time.

**Architecture:** A pure module, `js/practice.js`, holds the round logic: which cards to use, shuffling, putting missed cards back and finishing. `js/store.js` gains one function that records study time without an answer. `js/app.js` gets a `#/practice/<deckId>` screen built from the study screen's pieces, plus entry buttons. Nothing calls `answerCard` from practice.

**Tech Stack:** Plain ES modules with no build step, `node --test` and `node:assert/strict`.

**Spec:** `docs/superpowers/specs/2026-12-06-practice-mode-design.md`

## Global Constraints

- Practice must never call `store.answerCard`. It must not touch `state.reviews`, `state.daily`, `state.log` or any card's scheduling fields.
- Practice pool: cards in the deck with `state !== State.New`, not `reserved`, and passing `inFilter(card, resolveFilter(deck, deck.studyFilter), deck)`.
- A missed card is put back `REQUEUE_GAP = 3` cards later, or at the end if fewer remain. The round ends once every card has been got once.
- Keys:
  - Show answer: Space or Enter.
  - **Got it**: Space, Enter or `3`.
  - **Missed it**: `1`.
  - Home: `H`. Speak again: `R`. Edit: `E` (editable decks only).
- Phone: tap to reveal. Swipe right for **Got it**, swipe left for **Missed it**. There are no vertical swipes.
- Copy, exactly:
  - Button labels "Practice", "Show answer", "Missed it", "Got it", "Practice again", "Back to deck".
  - End heading "Practice done".
  - End line "`N` of `M` right first time".
  - Empty state "Nothing to practise yet" with "Study some cards first, then come back to practise them."
- Study time from practice goes into `time[dayKey(now)][deckId]` in whole seconds. Each addition is capped at `MAX_ACTIVE`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A card deleted, moved to the reserve, or edited out of the filter mid-round.** The round skips it and goes on, and the total drops by one. Task 1 tests `dropCard`; Task 3 calls it when the current card is gone.
2. **A deck whose topic filter leaves no studied cards.** The practice screen shows the empty state, not a blank screen or a crash. Task 1 tests the empty pool; Task 3 renders it.
3. **Leaving mid-round and returning, or switching decks.** A fresh round starts, and the old one's cards don't leak in. Task 3 keys the round on the deck id and clears it when the view isn't `practice`.
4. **Study time on practice.** The clock runs on the practice view and stops elsewhere. Task 2 tests `isStudying({view:'practice'})`.
5. **A read-only shared deck.** Practice works and offers no edit or delete tools. Task 3 uses `store.editable(deck.id)` exactly as study does.

---

### Task 1: Round logic in `js/practice.js`

**Files:**
- Create: `js/practice.js`
- Test: `tests/practice.test.js`

**Interfaces:**
- Consumes:
  - `State` from `js/fsrs.js`.
  - `inFilter` and `resolveFilter` from `js/topics.js`.
- Produces:
  - `export const REQUEUE_GAP = 3`
  - `export function practiceCards(deck, cards)`: the pool, as card objects, in their given order.
  - `export function startRound(ids, random = Math.random)`: returns `{ queue: string[], total: number, got: number, firstTime: number, missed: Set<string> }`. The queue is a Fisher–Yates shuffle of `ids` using `random`.
  - `export const currentId = (round) => round.queue[0] ?? null`
  - `export function answer(round, gotIt)`: mutates the round. It takes the first id off the queue.
    - If `gotIt`: `got++`, and also `firstTime++` when the id isn't in `missed`.
    - Otherwise: add the id to `missed` and insert it at index `Math.min(REQUEUE_GAP, queue.length)`.
  - `export function dropCard(round, id)`: removes every occurrence of `id` from the queue and decrements `total`. If the card was already got, it does nothing.
  - `export const isDone = (round) => round.queue.length === 0`

- [ ] **Step 1: Write the failing tests** in `tests/practice.test.js`, using `store.reset()`, `store.createDeck`, `store.addCard` and `store.answerCard` to make real cards, as `tests/queue.test.js` does.

```js
test('the pool is studied, unreserved cards in the study filter', () => {
  // A deck with: one new card, two cards answered once (Learning/Review), one reserved card that was answered,
  // and topics: set deck.studyFilter to one topic holding one of the answered cards.
  // practiceCards without a filter -> the two answered cards; with the filter -> only that one.
  // Note: also assert a deck with only new cards gives [].
});

test('a round shuffles with the given random and keeps every id', () => {
  const round = startRound(['a', 'b', 'c', 'd'], () => 0);
  assert.equal(round.total, 4);
  assert.deepEqual([...round.queue].sort(), ['a', 'b', 'c', 'd']);
  assert.equal(currentId(round), round.queue[0]);
});

test('getting every card first time finishes the round', () => {
  const round = startRound(['a', 'b'], () => 0.5);
  answer(round, true); answer(round, true);
  assert.equal(isDone(round), true);
  assert.equal(round.got, 2);
  assert.equal(round.firstTime, 2);
});

test('a missed card comes back three cards later, or last', () => {
  const round = { queue: ['a', 'b', 'c', 'd', 'e'], total: 5, got: 0, firstTime: 0, missed: new Set() };
  answer(round, false);
  assert.deepEqual(round.queue, ['b', 'c', 'd', 'a', 'e']);
  const short = { queue: ['a', 'b'], total: 2, got: 0, firstTime: 0, missed: new Set() };
  answer(short, false);
  assert.deepEqual(short.queue, ['b', 'a']);
  const alone = { queue: ['a'], total: 1, got: 0, firstTime: 0, missed: new Set() };
  answer(alone, false);
  assert.deepEqual(alone.queue, ['a']);
  answer(alone, true);
  assert.equal(alone.firstTime, 0);
  assert.equal(alone.got, 1);
  assert.equal(isDone(alone), true);
});

test('dropping a card removes it and shrinks the total', () => {
  const round = { queue: ['a', 'b', 'c'], total: 3, got: 0, firstTime: 0, missed: new Set() };
  dropCard(round, 'b');
  assert.deepEqual(round.queue, ['a', 'c']);
  assert.equal(round.total, 2);
  dropCard(round, 'zzz'); // got already, or never there
  assert.equal(round.total, 2);
});

test('an empty round is done at once', () => {
  assert.equal(isDone(startRound([])), true);
});
```

Write the first test's body in full, following its comment. Topics are set up through the store, as in `tests/topics.test.js`.

- [ ] **Step 2: Run the tests and confirm they fail.** Run `node --test tests/practice.test.js`. Expected: FAIL, because the module can't be found.

- [ ] **Step 3: Implement `js/practice.js`** to the interfaces above. Add a short comment at the top of the file saying that practice never schedules.

- [ ] **Step 4: Run the tests and confirm they pass.** Run `node --test tests/practice.test.js`, then `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** with the message "Add the practice round logic".

---

### Task 2: Study time without an answer, and the clock on the practice view

**Files:**
- Modify: `js/store.js`, near `answerCard`.
- Modify: `js/studytime.js:81`.
- Test: `tests/store.test.js`, `tests/studytime.test.js`

**Interfaces:**
- Produces:
  - `export function addStudyTime(deckId, ms, now = Date.now())`. It adds `Math.round(Math.min(Math.max(0, ms), MAX_ACTIVE) / 1000)` seconds to `state.time[dayKey(now)][deckId]` and calls `save()`. It does nothing when the result is 0.
  - `isStudying` returns true for `view === 'study' || view === 'practice'`, under the existing conditions.

- [ ] **Step 1: Write the failing tests.**
  - In `tests/store.test.js`, add `test('practice time counts as study time and nothing else')`:
    - Set up a deck and a card, then call `store.addStudyTime(deck.id, 12_400, T)`.
    - `store.stats(T).studiedToday === 12`.
    - `store.stats(T)` streak fields are unchanged from before the call (no answer was logged).
    - The card's `state`, `due` and `reps` are unchanged.
    - `store.addStudyTime(deck.id, 400, T)` leaves `studiedToday` at 12.
    - `store.addStudyTime(deck.id, 10 * 3_600_000, T)` adds exactly 3600.
  - In `tests/studytime.test.js`, in the existing `isStudying` test, add `assert.equal(isStudying({ ...at, view: 'practice' }), true);`.

- [ ] **Step 2: Run the tests and confirm they fail.** Run `node --test tests/store.test.js tests/studytime.test.js`. Expected: FAIL, because `addStudyTime` isn't a function and the practice view returns false.

- [ ] **Step 3: Implement both changes.**

- [ ] **Step 4: Run the tests and confirm they pass.** Run `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** with the message "Count practice time as study time".

---

### Task 3: The practice screen and its entry points

**Files:**
- Modify: `js/app.js`:
  - the import block;
  - `route`/`render`, around lines 5220–5262;
  - the keydown handler, around line 5266;
  - the deck page buttons, around lines 3081–3083;
  - `deckDock`, around line 3382;
  - the study screen's done state, around lines 3655–3680.
- Modify: `css/styles.css`, only if needed (two-button ratings layout).

**Interfaces:**
- Consumes:
  - From Task 1: `practiceCards`, `startRound`, `currentId`, `answer`, `dropCard` and `isDone`.
  - From Task 2: `store.addStudyTime`.
  - Existing helpers: `sideFace`, `speakButton`, `speaksSide`, `speakSideOf`, `prepareSideSpeech`, `stopSpeaking`, `isShortSide`, `markOverflow`, `cardOptions`, `filterLabel`, `resolveFilter`, `isPhone`, `isRevealTap`, `canSwipeFrom`, `classifySwipe`, `clock`, `cardWords`.

- [ ] **Step 1: Practice state.** Add a module-level `practice = { deckId: null, round: null, revealed: false, spoken: null }`. In `render()`, when the view isn't `practice` and `practice.deckId` is set, clear it and call `stopSpeaking()`, as is already done for `session`. The clock already pauses on any view that isn't studying; change the `route().view !== 'study'` check at the top of `render()` so it treats `practice` as studying too. Use `isStudying`'s view list, or a shared `const STUDY_VIEWS = ['study', 'practice']`.

- [ ] **Step 2: Implement `renderPractice(deck)`.**
  - On entry, if `practice.deckId !== deck.id` or there's no round, start one: `startRound(practiceCards(deck, store.cardsIn(deck.id)).map((c) => c.id))`, reset `revealed`, and start the clock on the first card.
  - Each render, while `currentId(round)` names a card that is missing, reserved, or out of the filter, call `dropCard` on it.
  - **Top bar:**
    - Close, linking to `#/deck/<id>`.
    - Home.
    - The title: `deck.name`, plus `· <topic label>` when filtered.
    - A "Practice" status mark.
    - On editable decks, Edit and Delete tools (wide), plus `cardOptions` (phone).
    - Progress as `round.got` of `round.total`, using the same segmented or single bar as study.
  - **Card:** the same `.flashcard` markup as study, with speaking on reveal as study does.
  - **Answer bar before reveal:** "Show answer" with `<kbd>Space</kbd>`.
  - **Answer bar after reveal:** two buttons in `.ratings`:
    - "Missed it": class `rate again`, `<kbd>1</kbd>`.
    - "Got it": class `rate good`, `<kbd>3 · Space</kbd>`.
    - There's no interval ruler.
  - **Phone:** tap to reveal, as in study. After reveal, attach a swipe that calls `classifySwipe` with `verticalAllowed: false`. `Rating.Good` counts as got and `Rating.Again` as missed; anything else springs back. A separate small function is fine; don't change `attachSwipe`'s study behaviour.
  - **On answer:**
    1. Call `store.addStudyTime(deck.id, clock.take(Date.now()))`.
    2. Then `answer(round, gotIt)`.
    3. Then `revealed = false`.
    4. Start the clock on the next card, if there is one.
    5. Then `render()`.
  - **When the round is done:** a `.done` panel with:
    - heading "Practice done";
    - "`firstTime` of `total` right first time";
    - **Practice again** (a fresh shuffled round) and **Back to deck**.
  - **Empty pool:** a `.done` panel with "Nothing to practise yet" and "Study some cards first, then come back to practise them.", plus **Back to deck**.

- [ ] **Step 3: Route and keys.**
  - In `render()`, add `else if (view === 'practice' && deck) renderPractice(deck);`.
  - In the keydown handler, handle `practice` alongside `study` (a separate branch is fine):
    - Space or Enter reveals, or counts as got once revealed.
    - `3` counts as got and `1` as missed, once revealed.
    - `H` goes home.
    - `R` replays as in study.
    - `E` edits on editable decks.
    - There's no Ctrl+Z.

- [ ] **Step 4: Entry points.** Show these when `practiceCards(deck, store.cardsIn(deck.id)).length > 0`:
  - **Deck page (wide):** a `btn wide-only` link "Practice" to `#/practice/<id>`, placed before the Study button.
  - **`deckDock` (phone):** a `btn lg` link "Practice" in `.dock-row`, before Study.
  - **Study screen's done state** (not the empty-deck state): a `btn` link "Practice" next to "Back to decks".

- [ ] **Step 5: Check it in the browser.**
  - Run `npm start`, sign in, and open a deck that has studied cards. Confirm:
    - Practice shows from both entry points.
    - A missed card comes back three cards later.
    - The end screen counts right-first-time correctly.
    - The deck's due counts, stats answers and Upcoming page are unchanged after a round.
    - Today's study time on the stats page has gone up.
  - At a 390px-wide viewport, check the dock button and the left and right swipes.
  - Run `npm test`. Expected: all pass.

- [ ] **Step 6: Commit** with the message "Add practice mode".
