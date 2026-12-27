// Builds graph.json (and graph-data.js, the same data wrapped so the page can
// load it when opened straight from disk) from the plain-text files in source/.
//
//   node bjj-graph/build.cjs
//
// Source line format:  id | gi, nogi or both | skill name | prerequisite ids | description | kind | instructors
//
// kind is concept, movement, grip, position or technique, or one of
//   defense: <ids>      an escape from, or answer to, each skill named
//   transition: <ids>   a move from the first skill named to the others, or a chain of them
// The skills a defense or transition names are its prerequisites too, so they are not listed twice.
// instructors (optional) are the teachers whose public material the skill is most associated with.
'use strict';
const fs = require('fs');
const path = require('path');

const dir = __dirname;
const srcDir = path.join(dir, 'source');
const files = fs.readdirSync(srcDir).filter(f => f.endsWith('.txt')).sort();

const units = [];      // { id, name }
const chapters = [];   // { id, title, unit }
const nodes = [];
const errors = [];
let unit = null, chapter = null;
const ATTIRE = { gi: 'Gi', nogi: 'No-gi', both: 'Gi and no-gi' };
const KINDS = ['concept', 'movement', 'grip', 'position', 'technique', 'defense', 'transition'];
const INSTRUCTORS = { danaher: 'John Danaher', ryan: 'Gordon Ryan', musumeci: 'Mikey Musumeci', giles: 'Lachlan Giles', jones: 'Craig Jones' };
const list = text => (text ? text.split(',').map(s => s.trim()).filter(Boolean) : []);

for (const file of files) {
  const lines = fs.readFileSync(path.join(srcDir, file), 'utf8').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const where = `${file}:${i + 1}`;
    if (!line || line.startsWith('#')) return;
    if (line.startsWith('@unit ')) {
      const name = line.slice(6).trim();
      unit = { id: name.toLowerCase().replace(/[^a-z]+/g, '-'), name };
      units.push(unit);
      return;
    }
    if (line.startsWith('@chapter ')) {
      const [id, title] = line.slice(9).split('|').map(s => s.trim());
      chapter = { id, title, unit: unit.id };
      chapters.push(chapter);
      return;
    }
    const parts = line.split('|').map(s => s.trim());
    if (parts.length !== 6 && parts.length !== 7) { errors.push(`${where}: expected 6 or 7 fields, found ${parts.length}`); return; }
    const [id, attire, name, prereqText, description, kindText, teacherText] = parts;
    if (!id || !attire || !name || !description || !kindText) errors.push(`${where}: empty field in "${id}"`);
    if (!ATTIRE[attire]) errors.push(`${where}: "${attire}" is not gi, nogi or both`);
    const [kind, targetText] = kindText.split(':').map(s => s.trim());
    if (!KINDS.includes(kind)) errors.push(`${where}: unknown kind "${kind}"`);
    const targets = list(targetText);
    const needsTargets = kind === 'defense' ? 1 : kind === 'transition' ? 2 : 0;
    if (targets.length < needsTargets) errors.push(`${where}: a ${kind} names at least ${needsTargets} skill${needsTargets > 1 ? 's' : ''}`);
    if (!needsTargets && targets.length) errors.push(`${where}: only a defense or a transition names other skills`);
    const teachers = list(teacherText);
    for (const t of teachers) if (!INSTRUCTORS[t]) errors.push(`${where}: unknown instructor "${t}"`);
    const node = {
      id, name, unit: unit.id, chapter: chapter.id, section: ATTIRE[attire], description, kind,
      prerequisites: [...new Set([...targets, ...list(prereqText)])],
    };
    if (needsTargets) node.targets = targets;
    if (teachers.length) node.instructors = teachers.map(t => INSTRUCTORS[t]);
    nodes.push(node);
  });
}

// --- validation ---------------------------------------------------------
const byId = new Map();
for (const n of nodes) {
  if (byId.has(n.id)) errors.push(`duplicate id: ${n.id}`);
  byId.set(n.id, n);
}
for (const n of nodes) {
  for (const p of n.prerequisites) {
    if (!byId.has(p)) errors.push(`${n.id}: unknown prerequisite "${p}"`);
    if (p === n.id) errors.push(`${n.id}: lists itself as a prerequisite`);
  }
  // What a defense answers or a transition joins is something done on the mat, not a grip or a way of moving.
  for (const t of n.targets || []) if (byId.has(t) && ['grip', 'movement'].includes(byId.get(t).kind)) errors.push(`${n.id}: "${t}" is a ${byId.get(t).kind}, which cannot be defended or joined`);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

// Cycle check + topological order (Kahn's algorithm).
const indeg = new Map(nodes.map(n => [n.id, n.prerequisites.length]));
const children = new Map(nodes.map(n => [n.id, []]));
for (const n of nodes) for (const p of n.prerequisites) children.get(p).push(n.id);
const queue = nodes.filter(n => n.prerequisites.length === 0).map(n => n.id);
const topo = [];
while (queue.length) {
  const id = queue.shift();
  topo.push(id);
  for (const c of children.get(id)) {
    indeg.set(c, indeg.get(c) - 1);
    if (indeg.get(c) === 0) queue.push(c);
  }
}
if (topo.length !== nodes.length) {
  const stuck = nodes.filter(n => indeg.get(n.id) > 0).map(n => n.id);
  console.error('CYCLE: these skills are caught in a prerequisite loop:\n  ' + stuck.join(', '));
  process.exit(1);
}

// Keep only direct prerequisites: drop any link already implied by a longer chain.
const anc = new Map();
for (const id of topo) {
  const set = new Set();
  for (const p of byId.get(id).prerequisites) { set.add(p); for (const a of anc.get(p)) set.add(a); }
  anc.set(id, set);
}
let dropped = 0;
for (const n of nodes) {
  const keep = n.prerequisites.filter(p => !n.prerequisites.some(q => q !== p && anc.get(q).has(p)));
  dropped += n.prerequisites.length - keep.length;
  n.prerequisites = keep;
}

// Pointers from skills here into the other knowledge graphs. Each graph named in LINKS has a
// file "<graph>-links.txt" beside this script. A pointer is stored with the other skill's
// name, so the page can show it without loading that graph.
const LINKS = [
];
const related = {};
let linked = 0;
for (const L of LINKS) {
  const file = `${L.graph}-links.txt`;
  const otherFile = path.join(dir, '..', `${L.graph}-graph`, 'graph.json');
  if (!fs.existsSync(otherFile)) { console.error(`${L.graph}-graph/graph.json is missing: build that graph first.`); process.exit(1); }
  const other = new Map(JSON.parse(fs.readFileSync(otherFile, 'utf8')).nodes.map(n => [n.id, n]));
  const seen = new Set();
  fs.readFileSync(path.join(dir, file), 'utf8').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const where = `${file}:${i + 1}`;
    const [id, targets] = line.split('|').map(s => s.trim());
    const node = byId.get(id);
    if (!node) { errors.push(`${where}: unknown skill "${id}"`); return; }
    if (seen.has(id)) { errors.push(`${where}: "${id}" is listed twice`); return; }
    seen.add(id);
    const ids = (targets || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!ids.length) { errors.push(`${where}: "${id}" has no ${L.graph} skills`); return; }
    for (const t of ids) if (!other.has(t)) errors.push(`${where}: unknown ${L.graph} skill "${t}"`);
    node.related = (node.related || []).concat(ids.filter(t => other.has(t)).map(t => ({ graph: L.graph, id: t, name: other.get(t).name })));
    linked++;
  });
  related[L.graph] = { title: L.title, page: `../${L.graph}-graph/index.html` };
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

const graph = {
  title: 'Brazilian jiu-jitsu knowledge graph',
  related,
  source: 'Brazilian jiu-jitsu in the gi and without it: positions, techniques, their defenses and the transitions between them. It follows no book. The organisation and many of the terms come from the publicly known systems of John Danaher, Gordon Ryan, Mikey Musumeci, Lachlan Giles and Craig Jones; every name and description is written from scratch, and which teacher a skill is credited to is a judgement.',
  units, chapters, nodes,
};
const json = JSON.stringify(graph, null, 1);
fs.writeFileSync(path.join(dir, 'graph.json'), json + '\n');
fs.writeFileSync(path.join(dir, 'graph-data.js'), '// Generated by build.cjs from graph.json - do not edit by hand.\nwindow.KNOWLEDGE_GRAPH = ' + JSON.stringify(graph) + ';\n');

const edges = nodes.reduce((s, n) => s + n.prerequisites.length, 0);
console.log(`Built ${nodes.length} skills, ${edges} prerequisite links, ${chapters.length} chapters, ${units.length} units.`);
console.log(`${linked} pointers lines read: skills here point into ${LINKS.map(L => 'the ' + L.graph + ' graph').join(' and ') || 'no other graph'}.`);
console.log(`Dropped ${dropped} links that were already implied by a longer chain.`);
