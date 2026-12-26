# Portuguese knowledge graph

A map of Portuguese skills from beginner to advanced (CEFR levels A1 to C1) and
what each one needs first. It covers European and Brazilian Portuguese and says
in a skill's description where they differ.

Open `index.html` in a browser. Add `#` and a skill id to open on that skill,
for example `index.html#subj-future-uses`.

There is no textbook behind it: the skills, their level and their
prerequisites are a judgement, written in `source/`. Each level has strands
(sounds, nouns, pronouns, verbs, sentences, words, communication).

| File | What it is |
| --- | --- |
| `source/*.txt` | The skills, one per line: `id | level | name | prerequisite ids | description`. |
| `build.cjs` | Reads the source, checks it, keeps only direct prerequisites, writes the two files below. |
| `check.cjs` | Independent check: no loops, no broken links, and no skill needs one from a higher level. |
| `graph.json` | The data. |
| `graph-data.js` | The same data wrapped so the page works when opened from disk. |
| `index.html` | The viewer. |

```
node portuguese-graph/build.cjs
node portuguese-graph/check.cjs
```
