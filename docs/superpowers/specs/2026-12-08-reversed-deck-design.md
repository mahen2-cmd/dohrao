# Reversed deck — design

**Date:** 2026-12-08 · **Size:** small change · **Status:** approved

## Why

Português A1 asks for the Portuguese (English front). The user wants a separate deck with the Portuguese on the front and the English on the back, to recognise Portuguese when reading or hearing it. It is a normal flip deck, not typed.

## Goals, non-goals

- A one-off copy of Português A1, "Português A1 – Reversed", with front and back swapped and studied by flipping.
- Not typed (English meanings vary too much to mark). No in-app copy button. No change to Português A1 or anyone's progress.

## Approaches considered

- **Extend the copy script (picked):** reuses the tested copy, backup, reserve order and Urdu handling used on production today.
- An in-app copy button: more work for a one-off.
- "Add reversed copies": puts the reversed cards into Português A1 itself, for everyone it is given to.

## Behaviour

- `scripts/make-writing-deck.js` becomes `scripts/copy-deck.js`, with `--writing` and/or `--reversed`. At least one is required. The default name is "<deck> – Writing" or "<deck> – Reversed" (both: "<deck> – Reversed writing").
- `--reversed`: each card's `front` and `back` swap, and the deck's `frontLang` and `backLang` swap, so each side is still read in its own language and `portugueseSide` still finds the Portuguese. A card's own `reversed` flag is kept as it is.
- Without `--writing` the copy has no `writing` mark.
- Everything else as in the writing-deck design: content fields only, fresh ids, `created` kept, the owner's copies in the reserve in creation order, topics and Urdu copied, a backup first, a dry pass before it, and a refusal to overwrite an existing name.
- Auto-play is a personal setting (default: back). The README tells people to set it to Front on the reversed deck to hear the Portuguese as each card appears.

## Rollout

Deploy, dry run on production (expect 477 cards), then the real copy run as `sudo -u recall`, only after the user's go-ahead.
