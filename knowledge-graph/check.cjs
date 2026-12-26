// Independent check of the combined graph.json against the subject graphs.
// Run:  node knowledge-graph/check.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const g = read(path.join(__dirname, 'graph.json'));
const PREFIX = { calculus: 'calc', probability: 'prob', physics: 'phys', electrodynamics: 'ed', robotics: 'rob' };
const problems = [];

const byId = new Map();
for (const n of g.nodes) { if (byId.has(n.id)) problems.push(`duplicate id ${n.id}`); byId.set(n.id, n); }
const unitIds = new Set(g.units.map(u => u.id)), chapterIds = new Set(g.chapters.map(c => c.id)), subjectIds = new Set(g.subjects.map(s => s.id));
for (const n of g.nodes) {
  if (!n.name || !n.description) problems.push(`${n.id}: missing name or description`);
  if (!subjectIds.has(n.subject) || !unitIds.has(n.unit) || !chapterIds.has(n.chapter)) problems.push(`${n.id}: unknown subject, unit or chapter`);
  for (const p of n.prerequisites) { if (!byId.has(p)) problems.push(`${n.id}: unknown prerequisite ${p}`); if (p === n.id) problems.push(`${n.id}: needs itself`); }
  if (new Set(n.prerequisites).size !== n.prerequisites.length) problems.push(`${n.id}: a prerequisite is listed twice`);
  for (const r of n.related || []) {
    if (!byId.has(r)) problems.push(`${n.id}: related skill ${r} does not exist`);
    else if (!(byId.get(r).related || []).includes(n.id)) problems.push(`${n.id}: related skill ${r} does not point back`);
  }
}
for (const u of g.units) if (!/^#[0-9a-f]{6}$/i.test(u.light) || !/^#[0-9a-f]{6}$/i.test(u.dark)) problems.push(`unit ${u.id}: missing colour`);
if (problems.length) { console.error('PROBLEMS FOUND\n' + problems.join('\n')); process.exit(1); }

// No loops: every skill can be reached by learning its prerequisites first.
const state = new Map();
function visit(id, trail) {
  if (state.get(id) === 2) return;
  if (state.get(id) === 1) { problems.push('loop: ' + trail.slice(trail.indexOf(id)).concat(id).join(' -> ')); return; }
  state.set(id, 1);
  for (const p of byId.get(id).prerequisites) visit(p, trail.concat(id));
  state.set(id, 2);
}
for (const n of g.nodes) visit(n.id, []);
if (problems.length) { console.error('PROBLEMS FOUND\n' + problems.join('\n')); process.exit(1); }

const ancMemo = new Map();
function ancestors(id) {
  if (ancMemo.has(id)) return ancMemo.get(id);
  const s = new Set();
  for (const p of byId.get(id).prerequisites) { s.add(p); for (const a of ancestors(p)) s.add(a); }
  ancMemo.set(id, s); return s;
}
// Only direct prerequisites.
for (const n of g.nodes) for (const p of n.prerequisites) {
  if (n.prerequisites.some(o => o !== p && ancestors(o).has(p))) problems.push(`${n.id}: the link to ${p} is already implied by a longer chain`);
}
// Related skills are neither needed for one another.
for (const n of g.nodes) for (const r of n.related || []) if (ancestors(n.id).has(r)) problems.push(`${n.id}: ${r} is listed as related but is a prerequisite`);

// Every skill of every subject is accounted for: kept, merged into another, or replaced.
const absorbed = new Map(g.merged.map(m => [m.absorbed, m.kept])), replaced = new Map(g.replaced.map(r => [r.id, r.by]));
for (const m of g.merged) if (!byId.has(m.kept) || byId.has(m.absorbed)) problems.push(`merge ${m.absorbed} -> ${m.kept} is not reflected in the skills`);
for (const r of g.replaced) {
  if (byId.has(r.id)) problems.push(`${r.id} is listed as replaced but is still a skill`);
  if (!r.by.length) problems.push(`${r.id} is replaced by nothing`);
  for (const b of r.by) if (!byId.has(b)) problems.push(`${r.id}: replacement ${b} does not exist`);
}
// What an original skill stands for now.
const standsFor = id => byId.has(id) ? [id] : absorbed.has(id) ? [absorbed.get(id)] : replaced.has(id) ? replaced.get(id) : null;
let original = 0, originalLinks = 0;
const perSubject = {};
for (const s of g.subjects) {
  const src = read(path.join(__dirname, '..', `${s.id}-graph`, 'graph.json'));
  perSubject[s.id] = src.nodes.length;
  for (const n of src.nodes) {
    original++;
    const id = `${PREFIX[s.id]}-${n.id}`, now = standsFor(id);
    if (!now) { problems.push(`${id} is missing from the combined graph`); continue; }
    if (byId.has(id) && byId.get(id).name !== n.name) problems.push(`${id}: its name differs from the ${s.id} graph; run build.cjs again`);
    // Nothing a skill needed has been lost: each prerequisite, or what stands for it, still comes before it.
    if (!byId.has(id) && !absorbed.has(id)) continue;
    const self = now[0];
    for (const p of n.prerequisites) {
      originalLinks++;
      const before = standsFor(`${PREFIX[s.id]}-${p}`);
      if (!before) continue;
      for (const b of before) if (b !== self && !ancestors(self).has(b)) problems.push(`${id}: it needed ${p}, but ${b} no longer comes before it`);
    }
  }
}
if (g.nodes.length + g.merged.length + g.replaced.length !== original) problems.push(`skills do not add up: ${g.nodes.length} kept + ${g.merged.length} merged + ${g.replaced.length} replaced is not ${original}`);

if (problems.length) { console.error('PROBLEMS FOUND\n' + problems.join('\n')); process.exit(1); }

const edges = g.nodes.reduce((s, n) => s + n.prerequisites.length, 0);
const cross = g.nodes.reduce((s, n) => s + n.prerequisites.filter(p => byId.get(p).subject !== n.subject).length, 0);
const depth = new Map();
const d = id => { if (depth.has(id)) return depth.get(id); const v = 1 + Math.max(-1, ...byId.get(id).prerequisites.map(d)); depth.set(id, v); return v; };
g.nodes.forEach(n => d(n.id));
const top = g.nodes.map(n => [ancestors(n.id).size, n.id]).sort((a, b) => b[0] - a[0]).slice(0, 3);
const hasChild = new Set(g.nodes.flatMap(n => n.prerequisites));
console.log('OK - no loops, no broken links, no duplicate ids, only direct prerequisites, nothing lost from the ' + g.subjects.length + ' subjects.');
console.log(`Skills: ${g.nodes.length} (from ${original}: ${g.merged.length} merged, ${g.replaced.length} replaced)   Links: ${edges}, of which ${cross} cross between subjects`);
for (const s of g.subjects) console.log(`  ${s.name}: ${g.nodes.filter(n => n.subject === s.id).length} of ${perSubject[s.id]}`);
console.log(`Related pairs across subjects: ${g.nodes.reduce((s, n) => s + (n.related || []).length, 0) / 2}`);
console.log(`Starting points: ${g.nodes.filter(n => !n.prerequisites.length).map(n => n.id).join(', ')}`);
console.log(`End points: ${g.nodes.filter(n => !hasChild.has(n.id)).length}`);
console.log(`Longest prerequisite chain: ${Math.max(...depth.values()) + 1} skills deep`);
console.log(`Most prerequisites overall: ${top.map(([c, id]) => `${id} (${c})`).join(', ')}`);
