# Jiu-jitsu instructional flowcharts

One flowchart for each technique course by John Danaher and Gordon Ryan sold on
BJJ Fanatics (the list was checked against the store in December 2026). A chart
shows the system a course teaches as a flow: where you start, what the opponent
may do, what you do about it, and where each line ends.

The first chart, "The whole game", is a map of all of them: how the positions
lead into one another from the feet to the finish and back out of trouble. Each
of its boxes lists the course charts that teach it (`charts:` in its source,
`source/all/00-whole-game.txt`), and every course is on it somewhere; the build
fails if one is not.

The page opens on "The whole game in full": every chart on one canvas. The map is
its skeleton, in one band for each part of the game, and under each band's map sit
the charts of the courses that start there. `source/all/joins/<course id>.txt`
says where a course joins the map, one join to a line: `<map box> > <step>` leads
into the course (every start needs one), `<step> > <map box>` leads back out. The
build writes them to `joins` in `graph.json`; the course charts themselves are
not changed.

Open `index.html` in a browser and pick a course. Add `#` and a course id to
open on that course (`index.html#ets-leglocks`), or a step's id to open on that
step (`index.html#ets-leglocks.grip-heel`).

## What the charts are, and are not

The courses are paid products. Each chart is our own summary of a course, and
says on its page which of two ways it was written:

- **From the videos** (72 charts). The BJJ AI app holds a library of the
  courses' videos and a summary of every chapter of each, made by machine from
  the spoken words. These charts follow those summaries, so they follow what the
  course teaches, and most steps name the moment that teaches them (`at:`,
  below). A summary can be wrong in a detail, and so can a chart.
- **From the store's chapter list** (17 charts, the courses the library does not
  have). Written from the published list of chapter titles and general knowledge
  of jiu-jitsu; a chart may arrange or explain things differently from its course.

Nothing is copied from a course, and every chart links to the course's page at
the store.

On its own this page does not show the moments, because it has no videos. The
BJJ AI app shows the same page inside its Flowcharts section (its
`scripts/course_charts.py` copies `index.html` and `graph-data.js` there), and
in it a step has a "Watch it" list that plays the video from that moment.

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
that teach it (`see:`), and name up to three moments of the course's videos
(`at: 3@12:34` is 12 minutes 34 seconds into the third video the library has
of that course).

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
