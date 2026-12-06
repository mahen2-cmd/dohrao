# Folder Totals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each folder heading on the home page shows a second line: its shown decks' total cards, cards on reserve, and cards tomorrow.

**Architecture:** A pure module `js/home.js` sums the per-deck `store.counts` rows and builds the line's text. `folderSection` in `js/app.js` renders it under the folder name.

**Tech Stack:** Vanilla ES modules, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-06-folder-totals-design.md`

## Global Constraints

- Copy matches deck rows: `1,240 cards · 412 on reserve · 35 tomorrow`, with numbers in `toLocaleString()` and a singular `card` for 1.
- Zero parts are left out. If there are no cards, there is no line.
- Shown decks only. Nothing is stored or synced.

## Review Focus

1. **Folder with no decks, or only empty decks:** no second line, and the "empty" label is unchanged. Tested in Task 1 (`totalsLine` returns `''`).
2. **Exactly 1 card:** it reads "1 card". Tested in Task 1.
3. **Large numbers:** they get thousands separators. Tested in Task 1.
4. **Phone width:** the line shows, and the heading doesn't overflow. Checked in Task 2 with a headless browser at phone width.
5. **Hidden deck inside a folder:** it isn't counted. `folderSection` only receives shown rows; checked in Task 2.

---

### Task 1: `js/home.js`, folder totals and their line

**Files:** Create `js/home.js`, `tests/home.test.js`

**Interfaces:**
- Produces:
  - `folderTotals(counts: Array<{cards:number, reserve:number, tomorrow:{total:number}}>) -> {cards, reserve, tomorrow}`
  - `totalsLine({cards, reserve, tomorrow}) -> string`

- [ ] Write tests:
  - `folderTotals` sums: `[{cards:3,reserve:1,tomorrow:{total:2}},{cards:4,reserve:0,tomorrow:{total:5}}]` gives `{cards:7,reserve:1,tomorrow:7}`, and `[]` gives all zeros.
  - `totalsLine({cards:1240,reserve:412,tomorrow:35})` gives `'1,240 cards · 412 on reserve · 35 tomorrow'`.
  - `{cards:1,reserve:0,tomorrow:0}` gives `'1 card'`.
  - `{cards:0,reserve:0,tomorrow:0}` gives `''`.
- [ ] Run `node --test tests/home.test.js`. Expect it to FAIL because the module is missing.
- [ ] Implement both functions. Use `toLocaleString('en-US')`-free formatting the way app.js's `plural` does (`n.toLocaleString()`), and pin the tests with `toLocaleString()` too, so they pass in any locale.
- [ ] Run the tests and expect PASS, then commit.

### Task 2: render the line in `folderSection`

**Files:** Modify `js/app.js` (`folderSection`, ~2140) and `css/styles.css` (`.folder-name` block, ~677; phone rules, ~3747)

**Interfaces:** Consumes `folderTotals` and `totalsLine` from Task 1.

- [ ] In `folderSection`, wrap the name in `span.folder-title`, a flex column with `flex: 1; min-width: 0`. It holds `span.folder-name` (keep the current label) and, when `totalsLine` is non-empty, `span.deck-meta.folder-meta`. Move the `flex:1/min-width:0` from `.folder-name` to `.folder-title`.
- [ ] Run `npm test` and expect all tests to pass.
- [ ] Headless check: at desktop width and at 390px, a folder with decks shows the line under its name; an empty folder shows none; the pills, menu and phone due dot stay in place.
- [ ] Commit.
