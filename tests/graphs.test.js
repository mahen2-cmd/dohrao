import test from 'node:test';
import assert from 'node:assert/strict';

import { mapBars } from '../js/graphs.js';
import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';
import { listGraphs, shareGraph, summarize } from '../server/graphs.js';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const IDS = ['physics-graph', 'calculus-graph', 'knowledge-graph'];
const node = (id, unit, ...prerequisites) => ({ id, unit, subject: unit === 'a' ? 's1' : 's2', prerequisites });

test('a summary counts the skills of each area at every depth', () => {
  const units = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  // Listed before what they need, and through more than one chain: the longest one counts.
  const nodes = [node('4', 'b', '1', '3'), node('3', 'b', '2'), node('2', 'a', '1'), node('1', 'a'), node('5', 'a')];
  const graph = summarize('x-graph', { title: 'X knowledge graph', units, nodes });
  assert.deepEqual(graph, {
    id: 'x-graph', name: 'X', joined: false, skills: 5,
    lanes: [{ name: 'A', skills: 3, levels: [2, 1] }, { name: 'B', skills: 2, levels: [0, 0, 1, 1] }],
  });
  // A graph of several subjects has a lane for each.
  const joined = summarize('k', { title: 'K', units, nodes, subjects: [{ id: 's1', name: 'One' }, { id: 's2', name: 'Two' }] });
  assert.deepEqual([joined.joined, joined.lanes.map((l) => l.name)], [true, ['One', 'Two']]);
});

test('the map draws a bar for each level that has skills, inside its box', () => {
  const bars = mapBars([{ levels: [2, 1] }, { levels: [0, 0, 8] }], 300, 100);
  assert.deepEqual(bars.map((b) => [b.x, b.color]), [[0, 0], [100, 0], [200, 1]]);
  assert.ok(bars.every((b) => b.x + b.width <= 300 && b.y >= 0 && b.y + b.height <= 100));
  assert.ok(bars[2].height > bars[0].height && bars[0].height > bars[1].height);
  assert.deepEqual(mapBars([], 300, 100), []);
});

test('the admin sees every graph; others see only what is shared with them', async () => {
  const db = openDb(':memory:');
  const ana = { ...(await createUser(db, { username: 'ana', name: 'Ana', password: 'password-ana' }, 1)), role: 'admin' };
  const ben = { ...(await createUser(db, { username: 'ben', name: 'Ben', password: 'password-ben' }, 1)), role: 'user' };
  const cal = { ...(await createUser(db, { username: 'cal', name: 'Cal', password: 'password-cal' }, 1)), role: 'user' };
  const names = async (user) => (await listGraphs(db, user, ROOT, IDS)).map((g) => g.id);
  assert.deepEqual(await names(ana), ['knowledge-graph', 'physics-graph', 'calculus-graph']);
  assert.deepEqual(await names(ben), []);

  shareGraph(db, 'physics-graph', [ben.id, cal.id, ben.id]);
  assert.deepEqual(await names(ben), ['physics-graph']);
  const [forBen] = await listGraphs(db, ben, ROOT, IDS);
  assert.equal(forBen.people, undefined); // who else has it is the admin's to know
  const physics = (await listGraphs(db, ana, ROOT, IDS)).find((g) => g.id === 'physics-graph');
  assert.deepEqual(new Set(physics.people), new Set([ben.id, cal.id]));

  shareGraph(db, 'physics-graph', [cal.id]);
  assert.deepEqual([await names(ben), await names(cal)], [[], ['physics-graph']]);
  // A folder that is missing or half built is left out, not an error.
  assert.deepEqual((await listGraphs(db, ana, ROOT, ['no-graph', 'physics-graph'])).map((g) => g.id), ['physics-graph']);
  // An account that goes takes its shares along.
  db.prepare('DELETE FROM users WHERE id = ?').run(cal.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graph_shares').get().n, 0);
});
