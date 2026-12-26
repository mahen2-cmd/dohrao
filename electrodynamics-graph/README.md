# Electrodynamics knowledge graph

A map of every skill in *Introduction to Electrodynamics* (David J. Griffiths, 5th edition) and what each one needs first. It stands alone: nothing in the Dohrao app loads it.

## Open it

Double-click `index.html`. It needs no internet and no server.

- Click a skill (or search, or browse by chapter) to light up everything it depends on, numbered in the order to learn it.
- **Show only this path** hides the rest of the map.
- **Copy path** puts the ordered list on the clipboard.
- Drag to move, scroll or pinch to zoom, `/` to search, `Esc` to clear.
- A link such as `index.html#gauss-sphere` opens straight on that skill.

## Files

| File | What it is |
| --- | --- |
| `graph.json` | The graph: units, chapters and skills. Each skill has `id`, `name`, `unit`, `chapter`, `section`, `description`, `prerequisites`. |
| `graph-data.js` | The same data wrapped so the page can load it from disk. Generated. |
| `source/*.txt` | Where the skills are written, one per line. Edit these. |
| `build.cjs` | Turns `source/` into `graph.json` and `graph-data.js`. Stops if there is a loop or an unknown id, and drops any link a longer chain already implies. |
| `check.cjs` | Checks `graph.json` on its own: no loops, no broken links, only direct prerequisites, every chapter present, every subsection of the book covered. |
| `calculus-links.txt`, `physics-links.txt` | Which skills in the calculus and physics graphs teach the mathematics, or the first-course version, of a skill here. The page links to them; the build and check fail if one does not exist. |
| `index.html` | The viewer. |

## How it is organised

- **Foundations** (30 skills) are what the book assumes: calculus, and a first course in mechanics, electricity and magnetism, waves and relativity. Each points to the calculus or physics graph, which teaches it.
- **Chapters 1 to 12** follow the book. A skill's `section` is the book's subsection number (for example `2.3.4`); sections 7.4 and 8.3 have no subsections, so skills there carry the section number.
- Many book skills also point to their first-course counterpart in the physics graph (for example Gauss's law, Faraday's law, time dilation).

## Change the graph

Edit a line in `source/` (`id | section | name | prerequisite ids | description`), then:

```
node build.cjs
node check.cjs
```

Build the calculus and physics graphs first if their skills have changed, since the pointers are checked against them.

Skill names and descriptions are written from scratch; only chapter, section and subsection numbers refer to the book.
