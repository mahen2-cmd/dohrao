// The Knowledge graphs page: what each graph holds, and who it is shared with.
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

const kept = new Map(); // file → { mtime, summary }

async function summaryOf(root, id) {
  const file = join(root, id, 'graph.json');
  const { mtimeMs } = await stat(file);
  if (kept.get(file)?.mtime !== mtimeMs) {
    kept.set(file, { mtime: mtimeMs, summary: summarize(id, JSON.parse(await readFile(file, 'utf8'))) });
  }
  return kept.get(file).summary;
}

/**
 * The graphs a person's page lists, the joined one first. The admin sees them all, each with
 * `people`, the ids of those it is shared with; anyone else, the ones shared with them.
 */
export async function listGraphs(db, user, root, ids) {
  const shares = db.prepare('SELECT graph, user_id FROM graph_shares').all();
  const admin = user.role === 'admin';
  const mine = ids.filter((id) => admin || shares.some((s) => s.graph === id && s.user_id === user.id));
  // One graph being rebuilt must not take the page down.
  const found = (await Promise.all(mine.map((id) => summaryOf(root, id).catch(() => null)))).filter(Boolean);
  return found
    .sort((a, b) => b.joined - a.joined)
    .map((g) => (admin ? { ...g, people: shares.filter((s) => s.graph === g.id).map((s) => s.user_id) } : g));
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
