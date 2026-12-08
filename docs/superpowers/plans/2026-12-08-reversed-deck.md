# Reversed Deck Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the copy script make a reversed flip deck (Portuguese front, English back) from Português A1.

**Architecture:** Rename `scripts/make-writing-deck.js` to `scripts/copy-deck.js`. `makeWritingDeck` becomes `copyDeck(db, { ownerUsername, sourceName, name, writing = false, reversed = false, now, dryRun })`. Reversing swaps each card's `front`/`back` and the deck's `frontLang`/`backLang`.

**Tech Stack:** Node, `node:sqlite` via `server/db.js`, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-08-reversed-deck-design.md`

## Global Constraints

- The CLI requires at least one of `--writing`, `--reversed`. The default name suffix is ` – Writing`, ` – Reversed`, or ` – Reversed writing` when both are given.
- `writing: true` is set only with `--writing`.
- Everything else about the copy is unchanged from the writing-deck script.

## Review Focus

- A reversed copy reads each side in its own language. `portugueseSide(card, deck)` on a copied card returns `'front'`. Tested in Task 1.
- Urdu stays tied to the Portuguese: `needsUrdu` is false for the copied cards, so the server never queues a translation. Tested in Task 1.
- Running the old command line (`make-writing-deck.js`) now fails, which is fine because it was a one-off. The README is updated.

---

### Task 1: `copyDeck` with `reversed`

**Files:**
- Rename: `scripts/make-writing-deck.js` → `scripts/copy-deck.js`; `tests/make-writing-deck.test.js` → `tests/copy-deck.test.js`
- Modify: `README.md` (writing-deck paragraph; new "Reversed decks" note)

**Interfaces:**
- Produces: `copyDeck(db, { ownerUsername, sourceName, name, writing = false, reversed = false, now = Date.now(), dryRun = false }): { deckId: string | null, cards: number }`
- CLI: `node scripts/copy-deck.js --data <dir> --username <owner> --deck "<name>" [--writing] [--reversed] [--name "<new>"] [--dry-run]`

- [ ] **Step 1: Write the failing tests.** Rename the test file and update existing calls to `copyDeck(..., { writing: true })` and the CLI to `scripts/copy-deck.js --writing`. Then add:
  - "a reversed copy swaps each card's sides and the deck's languages". With `reversed: true`, the deck has `frontLang: 'pt-PT'`, `backLang: 'en-US'` and no `writing` key. Each copied card's `front` equals its source's `back` and vice versa. `portugueseSide(card, deck)` is `'front'`. `needsUrdu(card, deck)` is false for the card with Urdu.
  - "the CLI needs --writing or --reversed". Exit status 2, and nothing is written.
  - "the CLI names a reversed copy". `--reversed --dry-run` prints `Would copy 3 cards into "Português A1 – Reversed"`.
- [ ] **Step 2: Run them to see them fail.** Run `node --test tests/copy-deck.test.js`. Expected: FAIL, because the module isn't found.
- [ ] **Step 3: Implement.** `git mv` the script, rename the function, add the `reversed` and `writing` handling and the CLI flags, and update the header comment.
- [ ] **Step 4: Run the whole suite.** Run `npm test`. Expected: all PASS.
- [ ] **Step 5: Update the README and commit.** Change the script name in the writing-deck paragraph. Add a short "Reversed decks" paragraph that says to set Auto-play to Front.

### Task 2: Ship (needs the user's go-ahead for the copy)

- [ ] Deploy with `bash deploy/deploy.sh root@62.238.121.206`.
- [ ] Dry run on production: `sudo -u recall node scripts/copy-deck.js --data /var/lib/recall --username mahen --deck "Português A1" --reversed --dry-run`. Expect 477.
- [ ] After the user says yes, run it for real and check the new deck in the database: 477 cards, swapped languages, everything in the reserve.
