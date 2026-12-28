# Jiu-jitsu instructional flowcharts

One flowchart for each technique course by John Danaher and Gordon Ryan sold on
BJJ Fanatics (the list was checked against the store in December 2026). A chart
shows the system a course teaches as a flow: where you start, what the opponent
may do, what you do about it, and where each line ends.

Open `index.html` in a browser and pick a course. Add `#` and a course id to
open on that course (`index.html#ets-leglocks`), or a step's id to open on that
step (`index.html#ets-leglocks.grip-heel`).

## What the charts are, and are not

The courses are paid products. Each chart is our own summary, written from the
course's published chapter list and from general knowledge of jiu-jitsu. None
was written from watching a course, nothing is copied from one, and a chart may
arrange or explain things differently from the course it is named after. The
page says so on every chart, and links to the course's page at the store.

Left out, because they do not teach a system that can be drawn as a flow:
Gordon Ryan's match analyses (My Evolution Your Revolution), his strength and
mindset courses, Danaher's free solo drills, and bundles of other courses.

## How a chart is built

A chart has stages (the phases of the system) and steps. A step is one of:

- `start`: a position or situation the flow begins from.
- `position`: a position or grip reached on the way, from which choices are made.
- `decision`: what the opponent does, written "If they ...".
- `technique`: what you do.
- `finish`: where a line ends: a submission, a score, a pass, an escape.
- `concept`: a principle the steps after it rest on.

An arrow joins a step to what can follow it. A chart never runs in a circle:
where the flow returns to an earlier step (a recovery that puts you back in the
position), the step says so with `back:` and the page shows it as a dotted link.
A step may point to the skills of the jiu-jitsu knowledge graph (`../bjj-graph`)
that teach it.

To the app this is one more knowledge graph: its series are the areas, its
courses the chapters, and a step's `prerequisites` are the steps that lead to
it, so the Knowledge graphs page lists it and its search finds the steps.

## Files

| File | What it is |
| --- | --- |
| `source/<teacher>/NN-<course id>.txt` | One course: its facts, then its steps, one per line: `id | kind | name | from | description | extras`. The format is described at the top of `build.cjs`. |
| `build.cjs` | Reads the source, checks every chart, writes the two files below. |
| `check.cjs` | Independent check of `graph.json`. |
| `graph.json` | The data. |
| `graph-data.js` | The same data wrapped so the page works when opened from disk. Generated. |
| `index.html` | The viewer. |

```
node bjj-flowcharts/build.cjs
node bjj-flowcharts/check.cjs
node bjj-flowcharts/build.cjs --check bjj-flowcharts/source/danaher/01-ets-leglocks.txt
```
