// Builds graph.json (and graph-data.js, the same data wrapped so the page can
// load it when opened straight from disk) from the plain-text files in source/.
//
//   node bjj-flowcharts/build.cjs                     build everything
//   node bjj-flowcharts/build.cjs --check <file>...   only check these source files, write nothing
//
// One file per course, in source/<teacher>/NN-<course id>.txt. A file starts with
//
//   @course   the course's title, as the store has it
//   @teacher  danaher or ryan (all for the map of the whole game, which is no one course: it has
//             no @year or @url, and its @basis is map)
//   @series   one of the series below
//   @attire   gi, nogi or both
//   @year, @volumes, @url   facts about the course
//   @basis    videos (written from chapter-by-chapter summaries of the course's own videos, so
//             most steps name the moment of the video that teaches them), outline (written from
//             the store's published chapter list and general knowledge of the subject) or general
//             (no chapter list was published; written from the title and general knowledge only).
//   @summary  one or two sentences, in our own words, on what the system is
//
// and then the chart, a stage at a time, in the order the flow runs:
//
//   @stage <id> | <name>
//   id | kind | name | from | description | extras
//
// kind is  start      a position or situation the flow begins from
//          position   a position or grip reached on the way, from which choices are made
//          decision   what the opponent does, written "If they ..."
//          technique  what you do
//          finish     where a line ends: a submission, a score, a pass, an escape, a safer position
//          concept    a principle the steps after it rest on
// from is the ids of the steps that lead here, each already written above in the same file, so a
// chart never runs in a circle. A start has none. extras, optional, is any of
//   back: <ids>   steps of this chart the flow returns to from here (a loop, shown as a link)
//   see: <ids>    skills of the jiu-jitsu knowledge graph (../bjj-graph) that teach this step
//   at: <moments> where the course's videos teach this step, most useful first, at most three,
//                 each <video>@<time>: 3@12:34 is 12 minutes 34 seconds into the third video
//   charts: <ids> in the map of the whole game, the course charts that teach this step
// separated by a semicolon. A file with a header and no steps is a course not written yet.
'use strict';
const fs = require('fs');
const path = require('path');

const dir = __dirname;
const srcDir = path.join(dir, 'source');

const TEACHERS = { all: 'All courses', danaher: 'John Danaher', ryan: 'Gordon Ryan' };
const SERIES = [
  { id: 'whole-game', name: 'The whole game', teacher: 'all' },
  { id: 'enter-the-system', name: 'Enter The System', teacher: 'danaher' },
  { id: 'go-further-faster', name: 'Go Further Faster', teacher: 'danaher' },
  { id: 'feet-to-floor', name: 'Feet To Floor', teacher: 'danaher' },
  { id: 'new-wave', name: 'New Wave Jiu Jitsu', teacher: 'danaher' },
  { id: 'standing2ground', name: 'Standing2Ground', teacher: 'danaher' },
  { id: 'ageless', name: 'Ageless Jiu Jitsu', teacher: 'danaher' },
  { id: 'fastest-way', name: 'The Fastest Way', teacher: 'danaher' },
  { id: 'master-the-move', name: 'Master The Move', teacher: 'danaher' },
  { id: 'sa-passing', name: 'Systematically Attacking: guard passing', teacher: 'ryan' },
  { id: 'sa-guard', name: 'Systematically Attacking: from guard', teacher: 'ryan' },
  { id: 'sa-top', name: 'Systematically Attacking: pins, turtle and back', teacher: 'ryan' },
  { id: 'sa-submissions', name: 'Systematically Attacking: submissions', teacher: 'ryan' },
  { id: 'sa-scrimmage', name: 'Systematically Attacking The Scrimmage', teacher: 'ryan' },
  { id: 'defense', name: 'They Shall Not Pass and The Pillars of Defense', teacher: 'ryan' },
];
const ATTIRE = { gi: 'Gi', nogi: 'No-gi', both: 'Gi and no-gi' };
const KINDS = ['start', 'position', 'decision', 'technique', 'finish', 'concept'];
const BASIS = ['videos', 'outline', 'general', 'map'];
const MIN_TIMED = 0.6; // of a chart written from the videos, the share of steps that name a moment
const HEADER = ['course', 'teacher', 'series', 'attire', 'year', 'volumes', 'url', 'basis', 'summary'];
const MIN_STEPS = 28, MAX_STEPS = 80, MAX_NAME = 58, MAX_DESCRIPTION = 320;
const list = text => (text ? text.split(',').map(s => s.trim()).filter(Boolean) : []);

const bjj = JSON.parse(fs.readFileSync(path.join(dir, '..', 'bjj-graph', 'graph.json'), 'utf8'));
const bjjById = new Map(bjj.nodes.map(n => [n.id, n]));

/** One source file as a course and its steps, with what is wrong with it. */
function readCourse(file) {
  const rel = path.relative(srcDir, file).replace(/\\/g, '/');
  const id = path.basename(file, '.txt').replace(/^\d+-/, '');
  const errors = [], head = {}, stages = [], steps = [], byLocal = new Map();
  const err = (line, text) => errors.push(`${rel}${line ? ':' + line : ''}: ${text}`);
  let stage = null;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim(), at = i + 1;
    if (!line || line.startsWith('#')) return;
    if (line.startsWith('@stage ')) {
      const [sid, name] = line.slice(7).split('|').map(s => s.trim());
      if (!sid || !name) return err(at, '@stage needs an id and a name');
      if (stages.some(s => s.id === sid)) err(at, `stage "${sid}" appears twice`);
      stages.push(stage = { id: sid, name });
      return;
    }
    if (line.startsWith('@')) {
      const [, key, value] = /^@(\S+)\s*(.*)$/.exec(line);
      if (!HEADER.includes(key)) return err(at, `unknown line @${key}`);
      head[key] = value.trim();
      return;
    }
    const parts = line.split('|').map(s => s.trim());
    if (parts.length !== 5 && parts.length !== 6) return err(at, `expected 5 or 6 fields, found ${parts.length}`);
    const [local, kind, name, fromText, description, extraText] = parts;
    if (!stage) return err(at, 'a step before the first @stage');
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(local)) err(at, `"${local}" is not a lower-case id with hyphens`);
    if (byLocal.has(local)) err(at, `id "${local}" appears twice`);
    if (!KINDS.includes(kind)) err(at, `unknown kind "${kind}"`);
    if (!name || !description) err(at, `empty name or description in "${local}"`);
    if (name.length > MAX_NAME) err(at, `name of "${local}" is ${name.length} characters, over ${MAX_NAME}`);
    if (description.length > MAX_DESCRIPTION) err(at, `description of "${local}" is ${description.length} characters, over ${MAX_DESCRIPTION}`);
    if (kind === 'decision' && !/^(If|When|They) /.test(name)) err(at, `decision "${local}" should be named "If they ..."`);
    const from = list(fromText);
    for (const f of from) if (!byLocal.has(f)) err(at, `"${local}" comes from "${f}", which is not written above it`);
    if (kind === 'start' && from.length) err(at, `start "${local}" must not come from anything`);
    if (kind !== 'start' && kind !== 'concept' && !from.length) err(at, `"${local}" comes from nothing; only a start or a concept may`);
    const step = { local, kind, name, from: [...new Set(from)], description, stage: stage.id, back: [], see: [], charts: [], video: [], line: at };
    for (const extra of (extraText || '').split(';').map(s => s.trim()).filter(Boolean)) {
      const m = /^(back|see|at|charts):\s*(.*)$/.exec(extra);
      if (!m) { err(at, `"${extra}" is none of back:, see:, at: and charts:`); continue; }
      if (m[1] !== 'at') { step[m[1]] = list(m[2]); continue; }
      for (const moment of list(m[2])) {
        const t = /^(\d+)@(?:(\d+):)?(\d+):(\d\d)$/.exec(moment);
        if (!t || +t[1] < 1) { err(at, `"${moment}" is not a moment like 3@12:34`); continue; }
        step.video.push({ v: +t[1], t: (+t[2] || 0) * 3600 + +t[3] * 60 + +t[4] });
      }
      if (step.video.length > 3) err(at, `"${local}" names ${step.video.length} moments; at most 3`);
    }
    for (const s of step.see) if (!bjjById.has(s)) err(at, `"${local}" points to "${s}", which the jiu-jitsu knowledge graph does not have`);
    byLocal.set(local, step);
    steps.push(step);
  });

  for (const key of ['course', 'teacher', 'series', 'attire', ...(head.teacher === 'all' ? [] : ['year', 'url'])]) if (!head[key]) err(0, `@${key} is missing`);
  if ((head.teacher === 'all') !== (head.basis === 'map') && steps.length) err(0, 'the map of the whole game, and only it, has @teacher all and @basis map');
  if (head.teacher && !TEACHERS[head.teacher]) err(0, `unknown teacher "${head.teacher}"`);
  const series = SERIES.find(s => s.id === head.series);
  if (head.series && !series) err(0, `unknown series "${head.series}"`);
  if (series && series.teacher !== head.teacher) err(0, `series "${head.series}" is not ${head.teacher}'s`);
  if (head.attire && !ATTIRE[head.attire]) err(0, `"${head.attire}" is not gi, nogi or both`);
  const course = { id, file: rel, head, stages, steps, errors };
  if (!steps.length) return course; // not written yet

  if (!BASIS.includes(head.basis)) err(0, '@basis must be videos, outline, general or map');
  const timed = steps.filter(s => s.video.length).length;
  if (head.basis === 'videos' && timed < steps.length * MIN_TIMED) err(0, `only ${timed} of ${steps.length} steps name a moment of the videos (at:); a chart written from the videos needs ${Math.ceil(steps.length * MIN_TIMED)}`);
  if (!head.summary) err(0, '@summary is missing');
  else if (head.summary.length > 420) err(0, `@summary is ${head.summary.length} characters, over 420`);
  if (steps.length < MIN_STEPS || steps.length > MAX_STEPS) err(0, `${steps.length} steps; a chart has ${MIN_STEPS} to ${MAX_STEPS}`);
  if (stages.length < 3 || stages.length > 8) err(0, `${stages.length} stages; a chart has 3 to 8`);
  const next = new Map(steps.map(s => [s.local, 0]));
  for (const s of steps) for (const f of s.from) next.set(f, (next.get(f) || 0) + 1);
  const names = new Map();
  for (const s of steps) {
    if (names.has(s.name.toLowerCase())) err(s.line, `"${s.local}" has the same name as "${names.get(s.name.toLowerCase())}"`);
    names.set(s.name.toLowerCase(), s.local);
    for (const b of s.back) {
      if (!byLocal.has(b)) err(s.line, `"${s.local}" goes back to "${b}", which is not in this chart`);
      else if (b === s.local) err(s.line, `"${s.local}" goes back to itself`);
    }
    const follows = next.get(s.local);
    if (s.kind === 'finish' && follows) err(s.line, `finish "${s.local}" has steps after it; make it a position, or use back:`);
    if (s.kind !== 'finish' && !follows && !s.back.length) err(s.line, `"${s.local}" leads nowhere; only a finish may end a line`);
    if (s.kind === 'decision' && follows + s.back.length < 1) err(s.line, `decision "${s.local}" has no answer`);
  }
  for (const st of stages) if (!steps.some(s => s.stage === st.id)) err(0, `stage "${st.id}" has no steps`);
  if (!steps.some(s => s.kind === 'start')) err(0, 'no start');
  if (steps.filter(s => s.kind === 'finish').length < 3) err(0, 'fewer than 3 finishes');
  if (steps.filter(s => s.kind === 'decision').length < 5) err(0, 'fewer than 5 decisions: a flowchart branches on what the opponent does');
  return course;
}

function sourceFiles() {
  return Object.keys(TEACHERS).flatMap(t => {
    const d = path.join(srcDir, t);
    return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.txt')).sort().map(f => path.join(d, f)) : [];
  });
}

function fail(errors) {
  console.error(errors.join('\n'));
  console.error(`\n${errors.length} problem${errors.length === 1 ? '' : 's'}`);
  process.exit(1);
}

if (process.argv[2] === '--check') {
  const courses = process.argv.slice(3).map(f => readCourse(path.resolve(f)));
  const errors = courses.flatMap(c => (c.steps.length ? c.errors : [...c.errors, `${c.file}: no steps yet`]));
  if (errors.length) fail(errors);
  for (const c of courses) console.log(`ok  ${c.file}: ${c.steps.length} steps in ${c.stages.length} stages`);
  return;
}

const all = sourceFiles().map(readCourse);
const errors = all.flatMap(c => c.errors);
const ids = new Set();
for (const c of all) { if (ids.has(c.id)) errors.push(`${c.file}: course id "${c.id}" is used twice`); ids.add(c.id); }
// The map points at course charts: each has to exist, and every course has to be on the map.
for (const c of all.filter(c => c.head.basis === 'map')) {
  const named = new Set();
  for (const s of c.steps) for (const id of s.charts) { named.add(id); if (!ids.has(id) || id === c.id) errors.push(`${c.file}:${s.line}: "${s.local}" points to the chart "${id}", which does not exist`); }
  for (const o of all) if (o !== c && o.steps.length && !named.has(o.id)) errors.push(`${c.file}: the course "${o.id}" is nowhere on the map`);
}
if (errors.length) fail(errors);
const written = all.filter(c => c.steps.length);
const pending = all.filter(c => !c.steps.length);

// Courses in the order of their series, and inside a series in the order of their files.
const ordered = SERIES.flatMap(s => written.filter(c => c.head.series === s.id));
const units = SERIES.filter(s => ordered.some(c => c.head.series === s.id)).map(s => ({ id: s.id, name: s.name, teacher: TEACHERS[s.teacher] }));
const courses = ordered.map(c => ({
  id: c.id, title: c.head.course, teacher: TEACHERS[c.head.teacher], unit: c.head.series, attire: ATTIRE[c.head.attire],
  ...(c.head.year ? { year: Number(c.head.year) } : {}), ...(c.head.volumes ? { volumes: Number(c.head.volumes) } : {}), ...(c.head.url ? { url: c.head.url } : {}),
  basis: c.head.basis, summary: c.head.summary, stages: c.stages,
}));
const nodes = ordered.flatMap(c => c.steps.map(s => {
  const node = {
    id: `${c.id}.${s.local}`, name: s.name, unit: c.head.series, chapter: c.id, section: ATTIRE[c.head.attire],
    stage: s.stage, kind: s.kind, description: s.description, prerequisites: s.from.map(f => `${c.id}.${f}`),
  };
  if (s.back.length) node.back = s.back.map(b => `${c.id}.${b}`);
  if (s.video.length) node.video = s.video;
  if (s.charts.length) node.charts = s.charts;
  if (s.see.length) node.related = s.see.map(id => ({ graph: 'jiu-jitsu', id, name: bjjById.get(id).name }));
  return node;
}));

// Where each course chart joins the map of the whole game, from source/all/joins/<course id>.txt, one join
// to a line: "<map box> > <step>" is the game leading into the course, "<step> > <map box>" the course
// leading back out. Where a step has the name of a map box, a finish leads out and anything else is led into.
// A finish with the very name of a map box leads out to it without being written down.
const joins = { in: [], out: [] };
{
  const map = written.find(c => c.head.basis === 'map');
  const boxes = new Set(map ? map.steps.map(s => s.local) : []);
  const seen = new Set();
  const add = (list, a, b) => { const k = a + '>' + b; if (!seen.has(k)) { seen.add(k); list.push([a, b]); } };
  for (const c of written) {
    if (c === map || !map) continue;
    const steps = new Map(c.steps.map(s => [s.local, s]));
    const file = path.join(srcDir, 'all', 'joins', c.id + '.txt');
    if (!fs.existsSync(file)) { errors.push(`${c.file}: no joins to the map (source/all/joins/${c.id}.txt)`); continue; }
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim(); if (!line || line.startsWith('#')) return;
      const m = /^(\S+)\s*>\s*(\S+)$/.exec(line);
      if (!m) return errors.push(`joins/${c.id}.txt:${i + 1}: not "a > b"`);
      const [, a, b] = m;
      const into = boxes.has(a) && steps.has(b), out = steps.has(a) && boxes.has(b);
      if (!into && !out) return errors.push(`joins/${c.id}.txt:${i + 1}: needs one map box and one step of the course`);
      if (out && (!into || steps.get(a).kind === 'finish')) add(joins.out, `${c.id}.${a}`, `${map.id}.${b}`);
      else add(joins.in, `${map.id}.${a}`, `${c.id}.${b}`);
    });
    for (const s of c.steps) if (s.kind === 'finish' && boxes.has(s.local)) add(joins.out, `${c.id}.${s.local}`, `${map.id}.${s.local}`);
    const led = new Set(joins.in.map(j => j[1]));
    for (const s of c.steps) if (s.kind === 'start' && !led.has(`${c.id}.${s.local}`)) errors.push(`joins/${c.id}.txt: nothing on the map leads to the start "${s.local}"`);
  }
  if (errors.length) fail(errors);
}

const graph = {
  title: 'Jiu-jitsu instructional flowcharts',
  related: { 'jiu-jitsu': { page: '../bjj-graph/', title: bjj.title } },
  source: 'One flowchart for each technique course by John Danaher and Gordon Ryan sold on BJJ Fanatics, checked against the store in December 2026. Each chart is our own summary of the system a course teaches: the positions, what the opponent may do, the answer to each, and where it ends. Most are written from chapter-by-chapter summaries of the course\u2019s own videos, and their steps name the moment of the video that teaches them; the rest are written from the published chapter lists and general knowledge of jiu-jitsu. Each chart says which. Nothing is copied from the courses, and a chart may differ in detail from what a course shows.',
  units,
  chapters: courses.map(c => ({ id: c.id, title: c.title, unit: c.unit })),
  courses,
  nodes,
  joins,
};
const json = JSON.stringify(graph, null, 1) + '\n';
fs.writeFileSync(path.join(dir, 'graph.json'), json);
fs.writeFileSync(path.join(dir, 'graph-data.js'), '// Generated by build.cjs from source/. Do not edit.\nwindow.KNOWLEDGE_GRAPH = ' + JSON.stringify(graph) + ';\n');
console.log(`${courses.length} courses, ${nodes.length} steps, ${nodes.reduce((s, n) => s + n.prerequisites.length, 0)} links` + (pending.length ? `; ${pending.length} not written yet` : ''));
