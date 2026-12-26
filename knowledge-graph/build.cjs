// Builds one combined graph from the subject graphs beside this folder.
//
//   node knowledge-graph/build.cjs
//
// It first rebuilds each subject from its own source/ files, then joins them using the
// pointers the subjects already hold to each other (their <graph>-links.txt files):
//
//   Merged    Two skills that point at each other are the same topic taught in two books.
//             They become one skill, filed under the later subject in SUBJECTS, that needs
//             everything either of them needed. Not so where the later subject "deepens"
//             the earlier one (the same topic again, at a higher level): merging would make
//             the first course wait for the advanced one, so such a pair is only Related.
//   Replaced  A foundation skill (a subject's own summary of the maths it assumes) that
//             points to skills in an earlier subject is removed. Whatever needed it now
//             needs those skills instead, so a path runs on into the other subject.
//   Related   Any other pointer joins two skills of different subjects that cover similar
//             ground. Neither is needed for the other; the page lists them side by side.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = __dirname;
// In learning order: a subject may lean on the ones before it.
const SUBJECTS = [
  { id: 'calculus', prefix: 'calc', name: 'Calculus', foundations: ['foundations'] },
  { id: 'probability', prefix: 'prob', name: 'Probability and statistics', foundations: ['foundations'] },
  { id: 'physics', prefix: 'phys', name: 'Physics', foundations: ['mathematics'] },
  { id: 'electrodynamics', prefix: 'ed', name: 'Electrodynamics', foundations: ['foundations'], deepens: ['physics'] },
  { id: 'robotics', prefix: 'rob', name: 'Robotics', foundations: ['foundations'] },
];
const rank = new Map(SUBJECTS.map((s, i) => [s.id, i]));
const prefixOf = new Map(SUBJECTS.map(s => [s.id, s.prefix]));
const key = (subject, id) => `${prefixOf.get(subject)}-${id}`;

if (!process.argv.includes('--no-rebuild')) {
  // Twice, because the subjects copy each other's skill names: the second pass picks up a rename.
  for (let pass = 0; pass < 2; pass++) for (const s of SUBJECTS) execFileSync(process.execPath, [path.join(dir, '..', `${s.id}-graph`, 'build.cjs')], { stdio: 'ignore' });
}

const errors = [];
const units = [], chapters = [], all = new Map(), order = [];
for (const s of SUBJECTS) {
  const folder = path.join(dir, '..', `${s.id}-graph`);
  const g = JSON.parse(fs.readFileSync(path.join(folder, 'graph.json'), 'utf8'));
  s.book = g.source.replace(/^Structured after /, '').replace(/\. Skill names.*$/, '');
  // Each unit keeps the colour its own page gives it: the first value is for light, the second for dark.
  const colours = new Map();
  for (const m of fs.readFileSync(path.join(folder, 'index.html'), 'utf8').matchAll(/--u-([a-z-]+):\s*(#[0-9a-fA-F]{6})/g)) {
    if (!colours.has(m[1])) colours.set(m[1], []);
    colours.get(m[1]).push(m[2]);
  }
  for (const u of g.units) {
    const c = colours.get(u.id) || [];
    if (c.length < 2) errors.push(`${s.id}: unit "${u.id}" has no colour in its page`);
    units.push({ id: `${s.id}-${u.id}`, name: u.name, subject: s.id, foundation: s.foundations.includes(u.id), light: c[0], dark: c[1] });
  }
  for (const c of g.chapters) chapters.push({ id: `${s.id}:${c.id}`, number: /^\d/.test(c.id) ? c.id : null, title: c.title, unit: `${s.id}-${c.unit}`, subject: s.id });
  for (const n of g.nodes) {
    const node = {
      id: key(s.id, n.id), name: n.name, subject: s.id, unit: `${s.id}-${n.unit}`, chapter: `${s.id}:${n.chapter}`, section: n.section,
      description: n.description, foundation: s.foundations.includes(n.unit),
      own: n.prerequisites.map(p => key(s.id, p)),
      points: (n.related || []).map(r => key(r.graph, r.id)),
    };
    if (all.has(node.id)) errors.push(`duplicate id ${node.id}`);
    all.set(node.id, node); order.push(node);
  }
}
for (const n of order) for (const t of n.points) if (!all.has(t)) errors.push(`${n.id}: points to "${t}", which does not exist`);
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

// ---- Merged: pairs that point at each other.
const absorbedInto = new Map();   // absorbed id -> kept id
const merged = [];
for (const a of order) for (const t of a.points) {
  const b = all.get(t);
  if (rank.get(a.subject) <= rank.get(b.subject) || !b.points.includes(a.id)) continue;
  if ((SUBJECTS[rank.get(a.subject)].deepens || []).includes(b.subject)) continue;   // two levels of one topic: related, not merged
  if (absorbedInto.has(b.id) || merged.some(m => m.kept === a.id)) { errors.push(`${a.id} and ${b.id}: a skill can be merged with only one other`); continue; }
  absorbedInto.set(b.id, a.id); merged.push({ kept: a.id, absorbed: b.id });
}

// ---- Replaced: foundation skills that point back into an earlier subject.
const replacedBy = new Map();     // replaced id -> ids it pointed to
for (const n of order) {
  if (!n.foundation || absorbedInto.has(n.id) || merged.some(m => m.kept === n.id)) continue;
  const earlier = n.points.filter(t => rank.get(all.get(t).subject) < rank.get(n.subject));
  if (earlier.length) replacedBy.set(n.id, earlier);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

// What a skill id stands for in the combined graph: itself, the skill it was merged into, or
// (if replaced) its replacements together with whatever it needed itself.
const resolved = new Map();
function resolve(id, trail) {
  if (resolved.has(id)) return resolved.get(id);
  trail = trail || [];
  if (trail.includes(id)) { errors.push(`the replacements go round in a circle: ${trail.concat(id).join(' -> ')}`); return new Set(); }
  let out;
  if (absorbedInto.has(id)) out = resolve(absorbedInto.get(id), trail.concat(id));
  else if (replacedBy.has(id)) {
    out = new Set();
    for (const t of replacedBy.get(id).concat(all.get(id).own)) for (const r of resolve(t, trail.concat(id))) out.add(r);
  } else out = new Set([id]);
  resolved.set(id, out);
  return out;
}

const nodes = [], byId = new Map();
for (const n of order) {
  if (absorbedInto.has(n.id) || replacedBy.has(n.id)) continue;
  const partners = merged.filter(m => m.kept === n.id).map(m => all.get(m.absorbed));
  const need = new Set();
  for (const src of [n, ...partners]) for (const p of src.own) for (const r of resolve(p)) if (r !== n.id) need.add(r);
  const node = { id: n.id, name: n.name, subject: n.subject, unit: n.unit, chapter: n.chapter, section: n.section, description: n.description, prerequisites: [...need] };
  if (partners.length) node.also = partners.map(p => ({ subject: p.subject, name: p.name, chapter: p.chapter, section: p.section }));
  nodes.push(node); byId.set(node.id, node);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

// ---- No loops.
{
  const left = new Map(nodes.map(n => [n.id, n.prerequisites.length])), kids = new Map(nodes.map(n => [n.id, []]));
  for (const n of nodes) for (const p of n.prerequisites) kids.get(p).push(n.id);
  const ready = nodes.filter(n => !n.prerequisites.length).map(n => n.id); let done = 0;
  while (ready.length) { const id = ready.pop(); done++; for (const c of kids.get(id)) { left.set(c, left.get(c) - 1); if (!left.get(c)) ready.push(c); } }
  if (done !== nodes.length) {
    console.error('Joining the subjects made a loop among: ' + nodes.filter(n => left.get(n.id) > 0).map(n => n.id).join(', '));
    process.exit(1);
  }
}

// ---- Only direct prerequisites: drop a link that a longer chain already implies.
const ancestors = new Map();
function anc(id) {
  if (ancestors.has(id)) return ancestors.get(id);
  const s = new Set();
  for (const p of byId.get(id).prerequisites) { s.add(p); for (const a of anc(p)) s.add(a); }
  ancestors.set(id, s); return s;
}
let dropped = 0;
const position = new Map(nodes.map((n, i) => [n.id, i]));
for (const n of nodes) {
  const keep = n.prerequisites.filter(p => !n.prerequisites.some(o => o !== p && anc(o).has(p)));
  dropped += n.prerequisites.length - keep.length;
  n.prerequisites = keep.sort((a, b) => position.get(a) - position.get(b));
}

// ---- Related: the pointers that were not used to merge or replace.
const see = new Map(nodes.map(n => [n.id, new Set()]));
let relatedPairs = 0;
for (const src of order) {
  if (replacedBy.has(src.id)) continue;
  const from = absorbedInto.get(src.id) || src.id;
  for (const t of src.points) for (const to of resolve(t)) {
    if (to === from || anc(from).has(to) || anc(to).has(from) || see.get(from).has(to)) continue;
    see.get(from).add(to); see.get(to).add(from); relatedPairs++;
  }
}
for (const n of nodes) if (see.get(n.id).size) n.related = [...see.get(n.id)].sort((a, b) => position.get(a) - position.get(b));

const usedUnits = units.filter(u => nodes.some(n => n.unit === u.id));
const usedChapters = chapters.filter(c => nodes.some(n => n.chapter === c.id));
const graph = {
  title: 'Knowledge graph',
  source: 'Combines ' + SUBJECTS.length + ' maps: ' + SUBJECTS.map(s => `${s.name} (${s.book})`).join('; ') + '. Skill names and descriptions are original; only chapter and section numbers refer to the books.',
  subjects: SUBJECTS.map(s => ({ id: s.id, name: s.name, book: s.book })),
  units: usedUnits.map(({ foundation, ...u }) => u), chapters: usedChapters, nodes,
  merged: merged.map(m => ({ kept: m.kept, absorbed: m.absorbed, name: all.get(m.absorbed).name })),
  replaced: [...replacedBy.keys()].map(id => ({ id, name: all.get(id).name, by: [...new Set(replacedBy.get(id).flatMap(t => [...resolve(t)]))] })),
};
fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph, null, 1) + '\n');
fs.writeFileSync(path.join(dir, 'graph-data.js'), '// Generated by build.cjs from graph.json - do not edit by hand.\nwindow.KNOWLEDGE_GRAPH = ' + JSON.stringify(graph) + ';\n');

const edges = nodes.reduce((s, n) => s + n.prerequisites.length, 0);
console.log(`Built ${nodes.length} skills from ${order.length}, ${edges} prerequisite links, ${usedChapters.length} chapters, ${usedUnits.length} units, ${SUBJECTS.length} subjects.`);
console.log(`Merged ${merged.length} pairs of duplicate skills. Replaced ${replacedBy.size} foundation skills by the skills they pointed to. Kept ${relatedPairs} pairs as related.`);
console.log(`Dropped ${dropped} links that were already implied by a longer chain.`);
