# Knowledge graph (combined)

One map holding the skills of the five subject graphs beside this folder
(`calculus-graph`, `probability-graph`, `physics-graph`, `electrodynamics-graph`,
`robotics-graph`), so a skill's
prerequisite path runs across subjects in a single view.

Open `index.html` in a browser. Add `#` and a skill id to open on that skill,
for example `index.html#phys-gauss-law`. Ids are the subject's own ids with a
prefix: `calc-`, `prob-`, `phys-`, `ed-`, `rob-`.

## How the subjects are joined

Nothing is written by hand here. `build.cjs` rebuilds each subject from its own
`source/` files and joins them using the pointers the subjects already hold to
each other (their `<graph>-links.txt` files):

| | When | What happens |
| --- | --- | --- |
| Merged | Two skills point at each other: the same topic taught in two books. | They become one skill, filed under the later subject, that needs everything either needed. |
| Replaced | A foundation skill (a subject's own summary of what it assumes) points to skills in an earlier subject. | It is removed. Whatever needed it now needs those skills instead. |
| Related | Any other pointer. | The two skills are listed beside each other; neither is needed for the other. |

Subjects are ordered calculus, probability, physics, electrodynamics, robotics; a subject
may lean on the ones before it. Electrodynamics teaches much of physics'
electromagnetism again at a higher level, so a pair of skills there that point
at each other is listed as related rather than merged: merging would make the
first course wait for the advanced one. Robotics only leans on the others: its
foundation skills are replaced by the calculus, physics and matrix skills they
stand for, and nothing in the other subjects points back at it. Its linear
algebra beyond multiplying and inverting matrices has no other subject to come
from, so those foundation skills stay. To change how two subjects join, edit the links file in the
subject folder and rebuild.

## Files

| File | What it is |
| --- | --- |
| `build.cjs` | Rebuilds the subjects, joins them, checks for loops, keeps only direct prerequisites, writes the two files below. `--no-rebuild` skips rebuilding the subjects. |
| `check.cjs` | Independent check: no loops, no broken links, only direct prerequisites, and every skill of every subject is kept, merged or replaced with nothing it needed lost. |
| `graph.json` | The combined data. `merged` and `replaced` list what the join did. |
| `graph-data.js` | The same data wrapped so the page works when opened from disk. |
| `index.html` | The viewer: the subject viewer plus subject grouping and a subject filter. |

```
node knowledge-graph/build.cjs
node knowledge-graph/check.cjs
```
