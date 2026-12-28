// Independent check of graph.json. Run:  node bjj-flowcharts/check.cjs
// Exits with an error if a chart is broken; prints a summary otherwise.
'use strict';
const fs = require('fs');
const path = require('path');
const g = JSON.parse(fs.readFileSync(path.join(__dirname, 'graph.json'), 'utf8'));
const bjj = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'bjj-graph', 'graph.json'), 'utf8'));
const skills = new Set(bjj.nodes.map(n => n.id));

const KINDS = ['start', 'position', 'decision', 'technique', 'finish', 'concept'];
const problems = [];
const byId = new Map();
const units = new Set(g.units.map(u => u.id));
const courses = new Map(g.courses.map(c => [c.id, c]));

if (g.chapters.length !== g.courses.length || g.chapters.some((c, i) => c.id !== g.courses[i].id || c.title !== g.courses[i].title || c.unit !== g.courses[i].unit)) problems.push('chapters and courses do not match');
for (const c of g.courses) {
  for (const f of ['id', 'title', 'teacher', 'unit', 'attire', 'basis', 'summary', ...(c.basis === 'map' ? [] : ['url'])]) if (typeof c[f] !== 'string' || !c[f]) problems.push(`${c.id}: missing ${f}`);
  if (!units.has(c.unit)) problems.push(`${c.id}: unknown series ${c.unit}`);
  if (c.basis !== 'map' && !/^https:\/\/bjjfanatics\.com\/products\/[a-z0-9-]+$/.test(c.url)) problems.push(`${c.id}: odd address ${c.url}`);
  if (!['videos', 'outline', 'general', 'map'].includes(c.basis)) problems.push(`${c.id}: basis is ${c.basis}`);
}
for (const n of g.nodes) {
  for (const f of ['id', 'name', 'unit', 'chapter', 'section', 'stage', 'kind', 'description']) if (typeof n[f] !== 'string' || !n[f]) problems.push(`${n.id}: missing ${f}`);
  if (byId.has(n.id)) problems.push(`duplicate id ${n.id}`);
  byId.set(n.id, n);
  const course = courses.get(n.chapter);
  if (!course) { problems.push(`${n.id}: unknown course ${n.chapter}`); continue; }
  if (!n.id.startsWith(course.id + '.')) problems.push(`${n.id}: id does not begin with its course`);
  if (n.unit !== course.unit) problems.push(`${n.id}: filed under ${n.unit}, its course under ${course.unit}`);
  if (n.section !== course.attire) problems.push(`${n.id}: ${n.section}, its course ${course.attire}`);
  if (!course.stages.some(s => s.id === n.stage)) problems.push(`${n.id}: unknown stage ${n.stage}`);
  if (!KINDS.includes(n.kind)) problems.push(`${n.id}: unknown kind ${n.kind}`);
  for (const r of n.related || []) if (!skills.has(r.id)) problems.push(`${n.id}: the jiu-jitsu graph has no ${r.id}`);
}
const next = new Map(g.nodes.map(n => [n.id, 0]));
for (const n of g.nodes) {
  for (const id of [...n.prerequisites, ...(n.back || [])]) {
    const other = byId.get(id);
    if (!other) problems.push(`${n.id}: unknown step ${id}`);
    else if (other.chapter !== n.chapter) problems.push(`${n.id}: joined to ${id} of another course`);
  }
  for (const p of n.prerequisites) next.set(p, next.get(p) + 1);
}
// No chart runs in a circle: every step can be given a depth.
const depth = new Map();
const depthOf = (n, trail = new Set()) => {
  if (depth.has(n.id)) return depth.get(n.id);
  if (trail.has(n.id)) { problems.push(`${n.id}: the chart runs in a circle`); return 0; }
  trail.add(n.id);
  const d = n.prerequisites.reduce((max, p) => (byId.has(p) ? Math.max(max, depthOf(byId.get(p), trail) + 1) : max), 0);
  trail.delete(n.id); depth.set(n.id, d);
  return d;
};
g.nodes.forEach(n => depthOf(n));
for (const n of g.nodes) {
  if (n.kind === 'start' && n.prerequisites.length) problems.push(`${n.id}: a start that comes from something`);
  if (n.kind !== 'start' && n.kind !== 'concept' && !n.prerequisites.length) problems.push(`${n.id}: comes from nothing`);
  if (n.kind === 'finish' && next.get(n.id)) problems.push(`${n.id}: a finish with steps after it`);
  if (n.kind !== 'finish' && !next.get(n.id) && !(n.back || []).length) problems.push(`${n.id}: leads nowhere`);
}
for (const c of g.courses) {
  const steps = g.nodes.filter(n => n.chapter === c.id);
  const count = kind => steps.filter(n => n.kind === kind).length;
  if (steps.length < 28 || steps.length > 80) problems.push(`${c.id}: ${steps.length} steps`);
  if (!count('start') || count('finish') < 3 || count('decision') < 5) problems.push(`${c.id}: ${count('start')} starts, ${count('decision')} decisions, ${count('finish')} finishes`);
  const timed = steps.filter(n => n.video).length;
  if (c.basis === 'videos' && timed < steps.length * 0.6) problems.push(`${c.id}: written from the videos, but only ${timed} of ${steps.length} steps name a moment`);
  for (const n of steps) for (const m of n.video || []) if (!(m.v >= 1 && Number.isInteger(m.v) && m.t >= 0 && Number.isInteger(m.t))) problems.push(`${n.id}: a moment that is not {v, t}`);
  for (const s of c.stages) if (!steps.some(n => n.stage === s.id)) problems.push(`${c.id}: stage ${s.id} is empty`);
  const names = new Set();
  for (const n of steps) { if (names.has(n.name.toLowerCase())) problems.push(`${n.id}: its name is used twice in the chart`); names.add(n.name.toLowerCase()); }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  process.exit(1);
}
const of = kind => g.nodes.filter(n => n.kind === kind).length;
console.log(`${g.courses.length} courses in ${g.units.length} series, ${g.nodes.length} steps, ${g.nodes.reduce((s, n) => s + n.prerequisites.length, 0)} arrows, ${g.nodes.reduce((s, n) => s + (n.back || []).length, 0)} loops back.`);
console.log(`${of('start')} starts, ${of('position')} positions, ${of('decision')} decisions, ${of('technique')} techniques, ${of('finish')} finishes, ${of('concept')} principles.`);
console.log(`${g.nodes.filter(n => n.related).length} steps point into the jiu-jitsu knowledge graph. ${g.courses.filter(c => c.basis === 'general').length} charts had no chapter list to go by.`);
console.log(`${g.courses.filter(c => c.basis === 'videos').length} charts are written from the course's videos; ${g.nodes.filter(n => n.video).length} steps name the moment that teaches them.`);
for (const t of [...new Set(g.courses.map(c => c.teacher))]) console.log(`${t}: ${g.courses.filter(c => c.teacher === t).length} courses.`);
