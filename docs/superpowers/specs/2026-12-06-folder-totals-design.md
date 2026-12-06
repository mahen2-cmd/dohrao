# Folder totals on the home page

## Why
Folders group decks, but a folder heading only shows its name, how many decks it holds and the due pills. To see how many cards a folder holds, how many wait on reserve, or how many come tomorrow, the user has to add up its deck rows (and on a phone the deck rows don't show the reserve at all).

## What
Each folder heading gets a second line under its name, the same small muted text as a deck row's meta line:

```
▸ Textbooks · 7 decks                              [12] [30] [85]
  1,240 cards · 412 on reserve · 35 tomorrow
```

- The figures are sums over the folder's shown decks (hidden decks sit in their own section and don't count, matching the due pills).
- Parts that are zero are left out, as on deck rows: no "0 on reserve", no "0 tomorrow". A folder with no cards (or no decks) has no second line.
- The line shows on phones too, reserve included.

## Goals / non-goals
- Goal: the three figures at a glance on every folder heading, on any screen.
- Non-goal: totals for the loose list or for hidden decks; any change to deck rows.
- Anti-goal: anything stored or synced; the figures come from the counts the home page already computes.

## Approaches
1. **Sum the per-deck counts the home page already has (chosen).** `renderHome` already computes `store.counts(deck.id)` for every shown deck, with `cards`, `reserve` and `tomorrow.total`. The folder adds them up. No new data, no server change.
2. A store-level `folderCounts(folderId)`: recomputes counts the page already has; no gain.
3. A folder summary page: far more than three numbers need.

## Builder's calls
- The summing and the line's text go in a small pure module with tests; `folderSection` renders it.
- The name and meta stack in one column inside the summary; the pills and phone due dot stay where they are.
