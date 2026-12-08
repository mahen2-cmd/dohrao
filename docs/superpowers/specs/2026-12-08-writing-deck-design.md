# Writing deck — design

**Date:** 2026-12-08 · **Size:** small change · **Status:** approved (approach A)

## Why

The admin has given Português A1 (477 cards, English front, Portuguese back) to friends and family. Flipping a card never tests spelling or accents (ã, ç, é). The admin wants a separate writing deck, "Português A1 – Writing", where every card shows the English and the learner types the Portuguese, and the app marks it right or wrong.

## Goals

- A deck can be a **writing deck**. On it, every card's study screen asks for a typed answer before the back shows.
- Right answer: Hard, Good and Easy are offered. Wrong answer: only Again.
- A one-off copy of Português A1 becomes that writing deck, owned by the admin and given through the existing Admin screen.

## Non-goals and anti-goals

- Not a per-person setting. People can't turn typing on or off. A deck is a writing deck or it isn't.
- No change to Português A1 or anyone's progress on it.
- No "I was right anyway" override. Wrong means Again (the user's decision). Bad cards get fixed in the card.
- No typing in Practice mode this time. A writing deck's Practice still flips.
- No in-app "make a writing copy" button and no linked decks (approaches B and C).
- No change to the scheduler. The check only limits which rating buttons show.

## Approaches considered

- **A. One-off server copy (picked).** A script copies Português A1's cards, topics and Urdu into a new admin-owned deck marked `writing`. It's the least code. The cost: the two decks are separate copies, so a typo fixed in one has to be fixed in the other.
- B. A "Make a writing copy" button for any deck. Rejected for now: more UI and copy logic. It's a small step from A if A2 needs one.
- C. A linked writing deck sharing the original's cards with a separate schedule per direction. Rejected: progress, statistics and the reserve all assume a card lives in one deck.

## Behaviour

**The deck mark.** A new shared deck field, `writing: true`, added to `DECK_SHARED` (`server/fields.js`) and `SHARED_DECK_KEYS` (`js/store.js`). Only the owner's copy holds it, so everyone given the deck sees it. Nothing in the UI sets it; the script does. The deck settings dialog shows a plain line, "Writing deck: every card is typed" (builder's call on placement).

**Study screen on a writing deck** (`renderStudy`, `js/app.js`):

- Front as now (English, or Urdu / both per the existing "Front shows").
- Below it: a text box (autofocused on desktop, no autocorrect, autocapitalise or spellcheck) and a row of accent buttons: á à â ã ç é ê í ó ô õ ú. A button inserts at the cursor and keeps focus in the box.
- Enter or a "Check" button checks the answer. An empty box counts as wrong ("I don't know").
- **Right:** a green mark, the back revealed as now, then Hard, Good and Easy. Space or Enter answers Good. Keys 2, 3 and 4 work; 1 does nothing.
- **Wrong:** your answer with the wrong parts marked, the correct back under it, and one button: Again (Space, Enter or 1).
- Read-aloud of the back happens on reveal, as now. Undo works as now and brings the card back to the typing box.
- On a phone the swipe-to-rate gestures follow the same limits. A tap on the card doesn't reveal it; only Check does.

**What counts as correct (option A).** Compare the typed text against the Portuguese back after normalising both:

- Use only the back's text before any "Show more" line, with markup removed (`speechText`).
- Drop text in brackets, like "(Lisbon word)".
- Lower-case, remove punctuation (. , ! ? ¡ ¿ ; : " ' « » and dashes), collapse spaces, trim.
- Accents and articles count: "o ano" is right, "ano" and "o anó" are wrong.
- When the back holds options split by " / ", any one option is right, as is typing the whole thing.

This lives as a pure function (say `js/typing.js`) with unit tests, alongside the diff used to mark mistakes (a character-level diff is enough).

**Cards it can't check.** If the Portuguese side has an image or maths, or is empty after normalising, that card shows "Show answer" and all four buttons as on any deck.

**The copy script** (`scripts/make-writing-deck.js`, run once on the server):

- Takes the source deck id and the new name, "Português A1 – Writing".
- Creates a new deck owned by the source's owner, with `writing: true`. It copies `frontLang`, `backLang`, `saveAudio`, `urdu`, `groups` and `topics`, but not tombstones or `ankiId`.
- Copies every card's content fields (`CARD_CONTENT`) under fresh ids, keeping `created` so the reserve order matches the original's.
- The owner's own progress on the copy starts with every card in the reserve, in that order, matching what people who are given the deck already get (`cardsFor`).
- It writes nothing for any other user and doesn't give the deck to anyone. The admin gives it on the Admin screen, choosing English or Urdu fronts per person as today.
- It refuses to run twice for the same source and name, and prints the new deck id.

## Rollout

App and server deploy together (the new shared field must pass sync on both). The script runs on the production server after a backup, and only with the user's go-ahead at that moment.

## Left to the builder

The exact look of the box, the mark and the diff (following DESIGN.md's "Night minimal"), where the writing-deck line sits in settings, and tests for the matching function and the script.
