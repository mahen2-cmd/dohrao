# Robotics knowledge graph

A map of every skill in *Modern Robotics: Mechanics, Planning, and Control* (Kevin M. Lynch and Frank C. Park, Cambridge University Press, first edition, 2017) and what each one needs first. It stands alone: nothing in the Dohrao app loads it. The combined map in `knowledge-graph/` includes it as its fifth subject.

## Open it

Double-click `index.html`. It needs no internet and no server.

- Click a skill (or search, or browse by chapter) to light up everything it depends on, numbered in the order to learn it.
- **Show only this path** hides the rest of the map.
- **Copy path** puts the ordered list on the clipboard.
- Drag to move, scroll or pinch to zoom, `/` to search, `Esc` to clear.
- A link such as `index.html#poe-space` opens straight on that skill.

## Files

| File | What it is |
| --- | --- |
| `graph.json` | The graph: units, chapters and skills. Each skill has `id`, `name`, `unit`, `chapter`, `section`, `description`, `prerequisites`. |
| `graph-data.js` | The same data wrapped so the page can load it from disk. Generated. |
| `source/*.txt` | Where the skills are written, one per line. Edit these. |
| `build.cjs` | Turns `source/` into `graph.json` and `graph-data.js`. Stops if there is a loop or an unknown id, and drops any link a longer chain already implies. |
| `check.cjs` | Checks `graph.json` on its own: no loops, no broken links, only direct prerequisites, every chapter and appendix present, every section of the book covered. |
| `calculus-links.txt`, `physics-links.txt`, `probability-links.txt` | Which skills in the calculus, physics and probability graphs teach the mathematics, or the first-course version, of a skill here. The page links to them; the build and check fail if one does not exist. |
| `index.html` | The viewer. |

## How it is organised

- **Foundations** (50 skills) are what the book assumes: algebra and vectors, linear algebra, calculus, differential equations, first-year mechanics, a little about motors, and a little computing. Most point to the calculus or physics graph, which teaches them. Linear algebra has no graph of its own yet, so those skills stand alone here.
- **Chapters 1 to 13** follow the book. A skill's `section` is the book's section number (for example `3.2`). The book's contents pages list sections only, so that is the level the check enforces. Each chapter's Summary, Software, Notes and References, and Exercises sections teach no new skill and are left out. Chapter 1 (Preview) has no sections.
- **Appendices A to D** are filed under their letter. Some are prerequisites of chapter skills: roll-pitch-yaw angles for reading a URDF file, Euler angles for the wrist in inverse kinematics, Lagrange multipliers for constrained dynamics.
- Some book skills also point to their first-course counterpart in the physics graph (for example torque, friction, moment of inertia, the damped oscillator).

## Change the graph

Edit a line in `source/` (`id | section | name | prerequisite ids | description`), then:

```
node build.cjs
node check.cjs
```

Build the calculus, physics and probability graphs first if their skills have changed, since the pointers are checked against them. Then run `node knowledge-graph/build.cjs` and `node knowledge-graph/check.cjs`, because the combined map is built from this one.

In the combined map a foundation skill that points into another graph is removed and replaced by the skills it points to, so everything that needed it then needs all of those. Point a foundation skill only at skills it really requires; put looser connections on a chapter skill, where they are only listed as related.

Skill names and descriptions are written from scratch; only chapter, section and appendix numbers refer to the book.
