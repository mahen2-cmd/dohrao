// The Knowledge graphs page: what each graph holds, the search, and who each is shared with.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * What the page shows of a graph: its name, how many skills it has, and its shape for the small
 * map. The shape is `lanes`, one per area (or per subject, where the graph joins several), each
 * with how many skills sit at every depth: 0 needs nothing first, the next needs those, and so on.
 */
export function summarize(id, graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const depths = new Map();
  // Walks each chain with a list of its own rather than recursion, however long the chain.
  const depthOf = (start) => {
    const todo = [start];
    while (todo.length) {
      const node = todo.at(-1);
      const needs = node.prerequisites.map((p) => byId.get(p)).filter(Boolean);
      const open = needs.filter((n) => !depths.has(n));
      if (open.length) {
        todo.push(...open);
        continue;
      }
      depths.set(node, needs.reduce((max, n) => Math.max(max, depths.get(n) + 1), 0));
      todo.pop();
    }
    return depths.get(start);
  };
  const key = graph.subjects ? 'subject' : 'unit';
  const lanes = (graph.subjects ?? graph.units).map(({ id: lane, name }) => {
    const nodes = graph.nodes.filter((n) => n[key] === lane);
    const levels = [];
    for (const n of nodes) {
      const depth = depthOf(n);
      while (levels.length <= depth) levels.push(0);
      levels[depth]++;
    }
    return { name, skills: nodes.length, levels };
  });
  return {
    id,
    name: graph.subjects ? 'All subjects joined' : graph.title.replace(/ knowledge graph$/i, ''),
    joined: Boolean(graph.subjects),
    skills: graph.nodes.length,
    lanes,
  };
}

/** Text as the search compares it: lower case, without accents. */
const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** A graph's skills as the search reads and shows them; `lane` is their row on the small map. */
export function skillsOf(id, graph, summary) {
  const units = new Map(graph.units.map((u) => [u.id, u]));
  const chapters = new Map(graph.chapters.map((c) => [c.id, c.title]));
  const lanes = (graph.subjects ?? graph.units).map((lane) => lane.id);
  return graph.nodes.map((n) => {
    const chapter = chapters.get(n.chapter) ?? '';
    const unit = units.get(n.unit)?.name ?? '';
    return {
      shown: {
        graph: id,
        graphName: summary.name,
        id: n.id,
        name: n.name,
        description: n.description,
        where: [...new Set([unit, chapter])].filter(Boolean).join(' · '),
        lane: lanes.indexOf(graph.subjects ? n.subject : n.unit),
      },
      joined: summary.joined,
      name: fold(n.name),
      // A skill may name the teachers it is credited to (the jiu-jitsu graph does).
      rest: fold(`${n.description} ${unit} ${chapter} ${n.section ?? ''} ${(n.instructors ?? []).join(' ')} ${summary.name}`),
    };
  });
}

const escaped = (word) => word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** How far a skill is from what was typed (lower is nearer), or null when a word is missing. */
function distance(skill, words) {
  let score = 0;
  for (const word of words) {
    if (skill.name.startsWith(word) || new RegExp(`[^\\p{L}\\p{N}]${escaped(word)}`, 'u').test(skill.name)) continue; // starts a word of the name
    if (skill.name.includes(word)) score += 2;
    else if (skill.rest.includes(word)) score += 10;
    else return null;
  }
  return score + (skill.name.includes(words.join(' ')) ? 0 : 1);
}

/**
 * The skills holding every word of `query` in their name, description or place, nearest first:
 * `{ total, results }`, at most `limit` results. The joined graph repeats the other graphs'
 * skills, so its copy of one that another graph here has is left out.
 */
export function searchSkills(skills, query, limit = 40) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return { total: 0, results: [] };
  const same = (s) => `${s.name}\n${fold(s.shown.description)}`;
  const found = skills.map((skill) => ({ skill, score: distance(skill, words) })).filter((f) => f.score !== null);
  const elsewhere = new Set(found.filter((f) => !f.skill.joined).map((f) => same(f.skill)));
  const kept = found.filter((f) => !f.skill.joined || !elsewhere.has(same(f.skill)));
  kept.sort((a, b) => a.score - b.score || a.skill.name.length - b.skill.name.length);
  return { total: kept.length, results: kept.slice(0, limit).map((f) => f.skill.shown) };
}

const kept = new Map(); // file → { mtime, summary, skills }

async function readGraph(root, id) {
  const file = join(root, id, 'graph.json');
  const { mtimeMs } = await stat(file);
  if (kept.get(file)?.mtime !== mtimeMs) {
    const graph = JSON.parse(await readFile(file, 'utf8'));
    const summary = summarize(id, graph);
    kept.set(file, { mtime: mtimeMs, summary, skills: skillsOf(id, graph, summary) });
  }
  return kept.get(file);
}

const allShares = (db) => db.prepare('SELECT graph, user_id FROM graph_shares').all();

/** The graphs this person's page has: all for the admin, for others those shared with them. */
async function graphsFor(user, shares, root, ids) {
  const mine = ids.filter((id) => user.role === 'admin' || shares.some((s) => s.graph === id && s.user_id === user.id));
  // One graph being rebuilt must not take the page down.
  return (await Promise.all(mine.map((id) => readGraph(root, id).catch(() => null)))).filter(Boolean);
}

/**
 * The graphs a person's page lists, the joined one first. For the admin each has `people`, the
 * ids of those it is shared with.
 */
export async function listGraphs(db, user, root, ids) {
  const shares = allShares(db);
  return (await graphsFor(user, shares, root, ids))
    .map((g) => g.summary)
    .sort((a, b) => b.joined - a.joined)
    .map((g) => (user.role === 'admin' ? { ...g, people: shares.filter((s) => s.graph === g.id).map((s) => s.user_id) } : g));
}

/** Search the skills of every graph on this person's page (see `searchSkills`). */
export async function searchGraphs(db, user, root, ids, query) {
  return searchSkills((await graphsFor(user, allShares(db), root, ids)).flatMap((g) => g.skills), query);
}

/** Share a graph with exactly these people. */
export function shareGraph(db, id, userIds) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM graph_shares WHERE graph = ?').run(id);
    const insert = db.prepare('INSERT INTO graph_shares (graph, user_id) VALUES (?, ?)');
    for (const userId of new Set(userIds)) insert.run(id, userId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
