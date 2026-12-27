# Brazilian jiu-jitsu knowledge graph

A map of Brazilian jiu-jitsu, in the gi and without it: positions, techniques,
the defense or escape for each, the transitions and chains between them, and
what each one needs first. It stands alone: no skill here rests on a skill of
another graph, and it is not part of the combined map in `knowledge-graph/`.

Open `index.html` in a browser. Add `#` and a skill id to open on that skill,
for example `index.html#triangle-to-omoplata`.

## How it is organised

There is no book behind it. The ten areas are Fundamentals, Submissions,
Standing, Closed guard, Half guard, Open guards, Guard passing, Pins and
escapes, Back and turtle, and Leg locks. The organisation and many of the
terms come from the publicly known systems of John Danaher, Gordon Ryan, Mikey
Musumeci, Lachlan Giles and Craig Jones. Every name and description is written
from scratch; nothing is copied from an instructional.

Each skill has, besides the fields every graph has:

- `section`: where it applies, `Gi`, `No-gi` or `Gi and no-gi`.
- `kind`: `concept`, `movement`, `grip`, `position`, `technique`, `defense` or `transition`.
- `targets`, on a defense or a transition: the skills it defends against, or the
  skills it joins. Each is a prerequisite, so the turning escape from the armbar
  needs the armbar, and triangle to omoplata needs both the triangle and the omoplata.
- `instructors`, on some skills: the teacher or teachers whose public material
  the skill is most associated with. This is a judgement, not a claim that they
  invented it.

A prerequisite is a real learning dependency: a position before the attacks
from it, a movement before the escapes that use it, an attack before its
defenses and before any chain through it.

## Files

| File | What it is |
| --- | --- |
| `source/*.txt` | The skills, one per line: `id | gi, nogi or both | name | prerequisite ids | description | kind | instructors`. A defense is written `defense: <ids>` and a transition `transition: <ids>`; the skills named there need not be repeated among the prerequisites. |
| `build.cjs` | Reads the source, checks it, keeps only direct prerequisites, writes the two files below. |
| `check.cjs` | Independent check: no loops, no broken links, no duplicate ids or names, every defense requires what it defends, every transition requires everything it joins, and no skill rests on one that is only for the other attire. |
| `graph.json` | The data. |
| `graph-data.js` | The same data wrapped so the page works when opened from disk. Generated. |
| `index.html` | The viewer. |

```
node bjj-graph/build.cjs
node bjj-graph/check.cjs
```

Because the build drops a link that a longer chain already implies, a
transition's direct prerequisites are often the versions of its two techniques
from the position it happens in (triangle to omoplata needs the triangle from
closed guard and the omoplata from closed guard, which need the triangle and
the omoplata). `targets` always names the techniques themselves.
