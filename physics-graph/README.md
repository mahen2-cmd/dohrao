# Physics knowledge graph

A map of every skill in *University Physics with Modern Physics* (Young and Freedman, 13th edition) and what each one needs first. It stands alone: nothing in the Dohrao app loads it.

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
| `check.cjs` | Checks `graph.json` on its own: no loops, no broken links, only direct prerequisites, every chapter present. |
| `calculus-links.txt`, `probability-links.txt`, `electrodynamics-links.txt` | Which skills in the calculus, probability and electrodynamics graphs cover a skill here in more detail. The page links to them; the build and check fail if one does not exist. |
| `index.html` | The viewer. |

## Change the graph

Edit a line in `source/` (`id | section | name | prerequisite ids | description`), then:

```
node build.cjs
node check.cjs
```

Skill names and descriptions are written from scratch; only chapter and section numbers refer to the book.
