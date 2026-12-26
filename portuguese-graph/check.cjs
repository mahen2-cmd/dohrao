// Independent check of graph.json. Run:  node portuguese-graph/check.cjs
// Exits with an error if the graph is broken; prints a summary otherwise.
'use strict';
const fs = require('fs');
const path = require('path');
const g = JSON.parse(fs.readFileSync(path.join(__dirname, 'graph.json'), 'utf8'));

// There is no book behind this graph, so there are no sections to cover.
const SECTIONS = {};

const problems = [];
const byId = new Map();
const unitIds = new Set(g.units.map(u => u.id));
const chapterIds = new Set(g.chapters.map(c => c.id));

for (const n of g.nodes) {
  for (const f of ['id', 'name', 'unit', 'chapter', 'section', 'description']) {
    if (typeof n[f] !== 'string' || !n[f]) problems.push(`${n.id}: missing ${f}`);
  }
  if (!Array.isArray(n.prerequisites)) problems.push(`${n.id}: prerequisites is not a list`);
  if (byId.has(n.id)) problems.push(`duplicate id ${n.id}`);
  if (!unitIds.has(n.unit)) problems.push(`${n.id}: unknown unit ${n.unit}`);
  if (!chapterIds.has(n.chapter)) problems.push(`${n.id}: unknown chapter ${n.chapter}`);
  byId.set(n.id, n);
}
const names = new Map();
for (const n of g.nodes) {
  if (names.has(n.name)) problems.push(`two skills share the name "${n.name}": ${names.get(n.name)} and ${n.id}`);
  names.set(n.name, n.id);
  for (const p of n.prerequisites) if (!byId.has(p)) problems.push(`${n.id}: unknown prerequisite ${p}`);
}

// Acyclic? Depth-first search with three colours; reports the loop if found.
const state = new Map();
const stack = [];
function visit(id) {
  if (state.get(id) === 2) return;
  if (state.get(id) === 1) { problems.push('cycle: ' + stack.slice(stack.indexOf(id)).concat(id).join(' -> ')); return; }
  state.set(id, 1); stack.push(id);
  for (const p of byId.get(id).prerequisites) if (byId.has(p)) visit(p);
  stack.pop(); state.set(id, 2);
}
for (const n of g.nodes) visit(n.id);

if (!problems.some(p => p.startsWith('cycle'))) {
  // Only direct prerequisites? (no link that a longer chain already implies)
  const anc = new Map();
  const ancestors = id => {
    if (anc.has(id)) return anc.get(id);
    const s = new Set();
    for (const p of byId.get(id).prerequisites) { s.add(p); for (const a of ancestors(p)) s.add(a); }
    anc.set(id, s); return s;
  };
  for (const n of g.nodes) for (const p of n.prerequisites) {
    if (n.prerequisites.some(q => q !== p && ancestors(q).has(p))) problems.push(`${n.id}: link to ${p} is redundant`);
  }
  // A skill should never depend on something taught much later... a few
  // forward references, so this is reported as information only.
  var depth = new Map();
  var d = id => { if (depth.has(id)) return depth.get(id); const v = 1 + Math.max(-1, ...byId.get(id).prerequisites.map(d)); depth.set(id, v); return v; };
  g.nodes.forEach(n => d(n.id));
  var ancCount = g.nodes.map(n => [ancestors(n.id).size, n.id]).sort((a, b) => b[0] - a[0]);
}

// Pointers into the other knowledge graphs: every one must name a skill that exists there, by its current name.
const pointing = g.nodes.filter(n => n.related !== undefined);
const others = new Map();
const otherGraph = key => {
  if (!others.has(key)) {
    const file = path.join(__dirname, '..', `${key}-graph`, 'graph.json');
    others.set(key, fs.existsSync(file) ? new Map(JSON.parse(fs.readFileSync(file, 'utf8')).nodes.map(n => [n.id, n])) : null);
    if (!others.get(key)) problems.push(`skills point into the ${key} graph, but ${key}-graph/graph.json is missing`);
  }
  return others.get(key);
};
let pointers = 0;
for (const n of pointing) {
  if (!Array.isArray(n.related) || !n.related.length) { problems.push(`${n.id}: related is not a non-empty list`); continue; }
  for (const r of n.related) {
    pointers++;
    if (!g.related || !g.related[r.graph]) { problems.push(`${n.id}: points into "${r.graph}", which the graph does not describe`); continue; }
    const other = otherGraph(r.graph);
    if (!other) continue;
    if (!other.has(r.id)) problems.push(`${n.id}: points to ${r.graph} skill "${r.id}", which does not exist`);
    else if (other.get(r.id).name !== r.name) problems.push(`${n.id}: ${r.graph} skill "${r.id}" has been renamed; run build.cjs again`);
  }
}

// Levels: a skill never needs one from a higher level, its level label matches its unit,
// and every level has every strand it should.
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1'];
const levelOf = new Map(g.units.map((u, i) => [u.id, i]));
if (g.units.length !== LEVELS.length || g.units.some((u, i) => !u.name.startsWith(LEVELS[i]))) problems.push('the levels are not A1, A2, B1, B2, C1 in order');
for (const n of g.nodes) {
  if (n.section !== LEVELS[levelOf.get(n.unit)]) problems.push(`${n.id}: labelled ${n.section} but filed under ${n.unit}`);
  if (!n.chapter.startsWith(n.section + '-')) problems.push(`${n.id}: strand ${n.chapter} is not a ${n.section} strand`);
  for (const p of n.prerequisites) if (byId.has(p) && levelOf.get(byId.get(p).unit) > levelOf.get(n.unit)) problems.push(`${n.id} (${n.section}) needs ${p}, which is taught at a higher level (${byId.get(p).section})`);
}
for (const u of g.units) if (!g.nodes.some(n => n.unit === u.id && n.chapter.endsWith('-communication'))) problems.push(`${u.name} has no communication skills`);

// Coverage of the book: every chapter present, and which sections have no skill.
const covered = new Set(g.nodes.map(n => n.section));
const missingSections = [];
for (const [ch, count] of Object.entries(SECTIONS)) {
  if (!chapterIds.has(ch)) problems.push(`chapter ${ch} is missing`);
  for (let s = 1; s <= count; s++) if (!covered.has(`${ch}.${s}`)) missingSections.push(`${ch}.${s}`);
}
for (const n of g.nodes) {
  const m = /^(\d+)\.(\d+)$/.exec(n.section);
  if (m && !(SECTIONS[m[1]] >= +m[2])) problems.push(`${n.id}: section ${n.section} does not exist in the book`);
  if (m && m[1] !== n.chapter) problems.push(`${n.id}: section ${n.section} is filed under chapter ${n.chapter}`);
}

if (problems.length) { console.error('PROBLEMS FOUND\n' + problems.join('\n')); process.exit(1); }

const edges = g.nodes.reduce((s, n) => s + n.prerequisites.length, 0);
const roots = g.nodes.filter(n => n.prerequisites.length === 0);
const hasChild = new Set(g.nodes.flatMap(n => n.prerequisites));
console.log('OK - no cycles, no broken links, no duplicate ids, only direct prerequisites.');
console.log(`Skills: ${g.nodes.length}   Links: ${edges}   Chapters: ${g.chapters.length}   Units: ${g.units.length}`);
for (const u of g.units) console.log(`  ${u.name}: ${g.nodes.filter(n => n.unit === u.id).length}`);
console.log(`Starting points (no prerequisites): ${roots.length} -> ${roots.map(n => n.id).join(', ')}`);
console.log(`End points (nothing builds on them): ${g.nodes.filter(n => !hasChild.has(n.id)).length}`);
console.log(`Longest prerequisite chain: ${Math.max(...depth.values()) + 1} skills deep`);
console.log(`Most prerequisites overall: ${ancCount.slice(0, 3).map(([c, id]) => `${id} (${c})`).join(', ')}`);
console.log(`Pointers into other graphs (${Object.keys(g.related || {}).join(', ') || 'none'}): ${pointers}, from ${pointing.length} skills.`);
console.log('No skill needs one from a higher level.');
