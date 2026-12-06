# Practice mode: design

Date: 2026-12-06. Status: approved.

## Why

Once today's due cards are done, a deck has nothing more to offer until the next cards come up. Learners still want to go over cards that aren't due yet, most often before an exam or right after covering a chapter. Practice mode lets them do that without touching the schedule. Answering cards early would spend tomorrow's reviews today and weaken the spacing, so practice leaves scheduling alone.

## Goals

- A learner can go through a deck's studied cards at any time, as often as they like.
- Practice never changes any card's scheduling, the review log, the answer counts or the daily count.
- Time spent practising counts as study time.

## Non-goals

- Studying ahead with answers that count toward FSRS. This was considered (option 1) and left out.
- Filters for the hardest or recently missed cards (option 3). These may come later.
- Keeping a practice round across a reload or across devices.

## Anti-goals

- Practice must not quiet a reminder or make the home page say "done" while cards are still due.
- Practice must not skew retention, forecast or answer statistics.

## Approaches considered

1. **Study ahead:** pull in the cards due over the next few days and answer them for real, with FSRS saving the answers. This spends future reviews early and only helps keep pace.
2. **Practice mode (chosen):** answers aren't saved and the schedule doesn't change. It's safe for anyone, including learners on shared read-only decks, and it fits exam prep.
3. **Filtered sets** (hardest, recently wrong, one topic): this is an add-on to 1 or 2. The topic part comes for free here, because practice follows the deck's existing topic choice. The others are deferred.

## What the learner gets

**Entry points**

- A **Practice** button on the deck page, next to Study. It shows on wide screens and in the phone dock.
- A **Practice** button on the study screen's "All caught up" / "done for today" state.

The button shows only when the deck has at least one card to practise. The route is `#/practice/<deckId>`.

**Which cards**

- Every card in the deck that isn't new (it has been studied at least once) and isn't in the reserve.
- It follows the deck's current topic choice (`deck.studyFilter`), the same filter the study screen uses.

**The round**

- The round's cards are fixed when it starts, in shuffled order.
- Each card shows its question, then its answer after **Show answer** (Space, or a tap on a phone, as in study).
- After the answer there are two buttons:
  - **Missed it**: key `1`, or a swipe left on a phone.
  - **Got it**: Space, Enter or `3`, or a swipe right on a phone.
- A missed card goes back into the round, placed a few cards later (3 cards on, or at the end if fewer remain). The round ends once every card has been answered "Got it" once.
- At the top are the deck name (with the topic label when filtered), a "Practice" label, and progress as cards got out of the total.
- When the round ends, the screen shows "N of M right first time". It offers **Practice again** (a new shuffled round) and **Back to deck**.
- Leaving the screen ends the round. Coming back starts a fresh one.
- Speaking sides aloud, Urdu sides and maths render exactly as in study, using the same `sideFace` and `speakButton`.
- Edit and Delete tools work as in study, for editable decks. A card deleted mid-round is skipped.
- There's no undo. Nothing is saved, so there's nothing to take back.

**What it records**

- Active study time, measured by the same clock and the same rules as in study. It's added to `time[day][deckId]` through a new store function, so it syncs like any other study time.
- Nothing else. There's no review entry and no `daily` or `log` count, and the card fields don't change.

**Who**

Anyone who has the deck, including read-only shared decks.

## Build notes

- Put the round logic in a pure module, `js/practice.js`, so it can be unit tested: start (shuffle), the current card, answering got or missed (requeue), finishing, and the right-first-time count.
- Add `practiceCards(deck, cards)`, the pool selection, either to that module or next to `queueOf`.
- `isStudying` treats the `practice` view as studying, so the clock runs.
- The practice screen lives in `js/app.js` and reuses the study screen's pieces. It mustn't call `answerCard`.

## Left to the builder

- Exact styling, within the existing study screen styles.
- The requeue gap, if 3 feels wrong once it's in use.
