# UI polish: five small fixes

The owner asked for the interface to be made better with nothing in particular wrong. A pass over
home, the deck page and the study screen, on desktop and phone, found five things; the owner chose
all five. None changes how the app works.

1. **Bullets line up on a card.** Runs of lines starting with "•" are set in a block of their own,
   still centred on the screen but starting from one left edge, with a hanging indent so a wrapped
   line carries on under its words. Only on the study and practice faces; the card list is as it
   was. Bullets inside maths are left alone (`bulletRuns` in `js/content.js`).
2. **The deck page uses tabs up to 1099px** (was 899px). At a laptop half-screen of about 1024px
   the two columns left each card two or three words. Wider, the reserve takes a third of the page,
   from 320px up to 380px.
3. **A long card fades at its scroll edges** instead of being cut through a line or the speaker
   button above the interval ruler. The fade lies within the card's padding, so a card that fits is
   untouched.
4. **Zero counts step back** (New / Learning / Due at 0 are faded), so the count with cards is read
   first.
5. **Long deck names wrap on a phone** to a second line before they are cut.

Approaches: these are the smallest change for each; the alternatives (a real list markup in the
card format, a separate breakpoint per screen, hiding zero counts) would change the card format or
lose the aligned columns, so they were not taken.
