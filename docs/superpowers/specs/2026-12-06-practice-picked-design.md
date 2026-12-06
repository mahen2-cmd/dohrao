# Practise hand-picked cards

## Why
Practice today covers every studied card in the deck's chosen topics. The user wants to practise only the cards they choose (say, the ten they keep missing).

## Design
- **Starting:** on the deck page, when cards are ticked, the bar of bulk actions gains **Practise these**.
  - Any ticked card counts, including new and reserve cards, because practice schedules nothing.
  - It works in decks shared by the admin too, as practising changes no card.
- **The round:** it opens the usual practice screen with just those cards, shuffled. Missed cards come back, and nothing is scheduled, as in Practice today.
- **While the round runs:**
  - the deck's topic filter and the reserve don't take cards out of it;
  - a card that is deleted or moved to another deck does leave it.
- **Again:** "Practise again" repeats the same picked cards.
- **Ending:** leaving the practice page ends the round. The deck's Practice button then works as before.
- **Ticks:** they stay on the deck page after the round, so the same cards can be practised again from there.

## Approaches
- **Hand-picking from the existing card ticks.** Chosen, as it reuses selection the deck page already has.
- **A "recently missed" shortcut.** Offered as an alternative; not built now.

## Builder's calls
- The rule for which cards stay in a round is pure and tested, in `js/practice.js`.
