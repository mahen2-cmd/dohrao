import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRecallServer } from '../server.js';
import { openDb } from '../server/db.js';
import { createUser, createInvite } from '../server/auth.js';
import { applyChanges } from '../server/sync.js';
import { fitLoad } from '../server/fit.js';
import { subscribed } from '../server/reminders.js';

const NOW = Date.now();
const fakeTts = {
  speak: async () => ({ body: Buffer.from('x'), type: 'audio/mpeg' }),
  engine: async () => 'Fake',
  saved: async () => false,
};

/** A server on a free port with a temp data folder, an admin and an invite. */
async function start(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-http-'));
  const db = openDb(join(dataDir, 'recall.db'));
  const admin = await createUser(db, { username: 'admin', name: 'Admin', password: 'admin-password', role: 'admin' }, NOW);
  const invite = createInvite(db, { uses: 5 }, NOW);
  const server = createRecallServer({ dataDir, tts: fakeTts, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { port: server.address().port, db, admin, invite, server };
}

/** One request; resolves `{ status, headers, json, text, cookie }`. */
function call(port, method, path, { body, cookie, headers = {} } = {}) {
  const data = body === undefined ? undefined
    : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path: `/${path}`,
      headers: {
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        const set = res.headers['set-cookie']?.[0];
        resolve({ status: res.statusCode, headers: res.headers, json, text, setCookie: set, cookie: set?.split(';')[0] });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

const signUp = (port, invite, username = 'ben') =>
  call(port, 'POST', 'api/signup', { body: { code: invite, username, name: 'Ben', password: 'ben-password' } });
const logIn = (port, username, password) => call(port, 'POST', 'api/login', { body: { username, password } });

const deck = { id: 'd1', name: 'Spanish', created: NOW, frontLang: 'es', backLang: 'en', saveAudio: false };
const card = { id: 'c1', deckId: 'd1', front: 'hola', back: 'hello', created: NOW, updated: NOW };

test('the API needs a session', async (t) => {
  const { port } = await start(t);
  assert.equal((await call(port, 'GET', 'api/state')).status, 401);
  assert.equal((await call(port, 'GET', 'api/tts?text=hi&lang=en-US')).status, 401);
  assert.equal((await call(port, 'POST', 'api/sync', { body: { decks: [deck] } })).status, 401);
  assert.equal((await call(port, 'GET', 'api/me')).status, 401);
  assert.equal((await call(port, 'GET', 'api/state', { cookie: 'recall_session=forged' })).status, 401);
  // The app itself loads without one, so the login screen can show.
  assert.equal((await call(port, 'GET', '')).status, 200);
});

test('sign up, then state and sync work with the cookie', async (t) => {
  const { port, invite } = await start(t);
  const res = await signUp(port, invite);
  assert.equal(res.status, 201);
  assert.equal(res.json.user.username, 'ben');
  assert.match(res.setCookie, /^recall_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=15552000$/);

  const me = await call(port, 'GET', 'api/me', { cookie: res.cookie });
  assert.deepEqual(me.json.user, res.json.user);

  const sync = await call(port, 'POST', 'api/sync', { cookie: res.cookie, body: { decks: [deck], cards: [card], savedAt: NOW } });
  assert.equal(sync.status, 200);
  assert.deepEqual(sync.json, { rejected: [] });

  const state = await call(port, 'GET', 'api/state', { cookie: res.cookie });
  assert.equal(state.status, 200);
  assert.equal(state.headers['x-tts-engine'], 'Fake');
  assert.equal(state.headers['x-data-file'], undefined);
  assert.deepEqual(state.json.decks.map((d) => d.name), ['Spanish']);
  assert.deepEqual(state.json.cards.map((c) => c.front), ['hola']);
  assert.equal(state.json.savedAt, NOW);

  const review = { id: 'r1', cardId: card.id, deckId: deck.id, at: NOW + 1, rating: 3, state: 0, elapsed: null, duration: 4000, scheduler: 'fsrs', retention: 0.9, intervalBefore: 0, intervalAfter: 0 };
  assert.equal((await call(port, 'POST', 'api/sync', { cookie: res.cookie, body: { reviews: [review] } })).status, 200);
  const first = await call(port, 'GET', 'api/first-answers', { cookie: res.cookie });
  assert.equal(first.status, 200);
  assert.deepEqual(first.json, { [card.id]: NOW + 1 });
  assert.equal((await call(port, 'GET', 'api/first-answers')).status, 401);

  // Malformed changes are refused before they reach the store.
  for (const body of [{ decks: 'x' }, { cards: [1] }, { deletedCards: [{}] }, { log: [] }, { savedAt: 'now' }, [], 'nope']) {
    const bad = await call(port, 'POST', 'api/sync', { cookie: res.cookie, body });
    assert.equal(bad.status, 400, JSON.stringify(body));
    assert.deepEqual(bad.json, { error: 'bad-request' });
  }

  // The same invite and username cannot be reused; bad codes are refused.
  assert.equal((await signUp(port, invite)).status, 409);
  assert.deepEqual((await signUp(port, 'NOPE', 'cal')).json, { error: 'bad-invite' });
  assert.equal((await logIn(port, 'ben', 'wrong-password')).status, 401);
  const login = await logIn(port, 'ben', 'ben-password');
  assert.equal(login.status, 200);
  assert.equal(login.json.user.username, 'ben');
});

test('logout ends the session', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  const out = await call(port, 'POST', 'api/logout', { cookie });
  assert.equal(out.status, 204);
  assert.match(out.setCookie, /^recall_session=; .*Max-Age=0/);
  assert.equal((await call(port, 'GET', 'api/state', { cookie })).status, 401);
});

test('admin endpoints refuse ordinary users', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  for (const [method, path] of [
    ['GET', 'api/admin/users'], ['GET', 'api/admin/invites'], ['POST', 'api/admin/invites'],
    ['DELETE', 'api/admin/invites/ABC'], ['GET', 'api/admin/decks'], ['POST', 'api/admin/decks/d1/assign'],
    ['POST', 'api/admin/decks/d1/unassign'], ['POST', 'api/admin/users/x/password'],
    ['GET', 'api/admin/progress'], ['GET', 'api/admin/progress/x'],
    ['GET', 'api/admin/folders/f'], ['POST', 'api/admin/folders/f/assign'], ['POST', 'api/admin/folders/f/unassign'],
  ]) {
    const res = await call(port, method, path, { cookie, body: {} });
    assert.equal(res.status, 403, `${method} ${path}`);
  }
  assert.equal((await call(port, 'GET', 'api/admin/users')).status, 401);
});

test('the admin gives a folder and the recipient sees it', async (t) => {
  const { port, invite } = await start(t);
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  const ben = await signUp(port, invite);
  const id = ben.json.user.id;
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [{ ...deck, folder: 'f' }], cards: [card], settings: { folders: [{ id: 'f', name: 'Languages' }, { id: 'e', name: 'Empty' }] } } });
  const post = (path, body) => call(port, 'POST', `api/admin/folders/${path}`, { cookie: admin, body });
  assert.equal((await post('f/assign', { userIds: ['nobody'] })).status, 400);
  assert.equal((await post('f/assign', {})).status, 400);
  assert.equal((await post('nope/assign', { userIds: [id] })).status, 404);
  assert.deepEqual((await post('e/assign', { userIds: [id] })).json, { error: 'empty-folder' });
  assert.deepEqual((await post('f/assign', { userIds: [id] })).json, { decks: 1 });
  const seen = (await call(port, 'GET', 'api/state', { cookie: ben.cookie })).json;
  assert.equal(seen.settings.folders[0].name, 'Languages');
  assert.equal(seen.decks[0].folder, 'f');
  const status = (await call(port, 'GET', 'api/admin/folders/f', { cookie: admin })).json;
  assert.deepEqual(status, { decks: 1, people: [{ userId: id, decks: 1, folder: true }] });
  assert.equal((await post('f/unassign', { userIds: [id] })).status, 200);
  assert.equal((await call(port, 'GET', 'api/state', { cookie: ben.cookie })).json.decks.length, 0);
});

test('POST /api/admin/decks/:id/urdu needs the owner', async (t) => {
  const { port, invite } = await start(t);
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  const ben = await signUp(port, invite);
  const url = 'api/admin/decks/d1/urdu';
  assert.equal((await call(port, 'POST', url, { cookie: ben.cookie, body: { userId: 'x', on: true } })).status, 403);
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [deck], cards: [card] } });
  const id = ben.json.user.id;
  for (const body of [{}, { userId: id }, { userId: 5, on: true }, { userId: id, on: 'yes' }, { userId: id, front: 'fr' }]) {
    assert.equal((await call(port, 'POST', url, { cookie: admin, body })).status, 400);
  }
  assert.equal((await call(port, 'POST', url, { cookie: admin, body: { userId: id, on: true } })).status, 400, 'not given');
  assert.equal((await call(port, 'POST', 'api/admin/decks/nope/urdu', { cookie: admin, body: { userId: id, on: true } })).status, 404);
  await call(port, 'POST', 'api/admin/decks/d1/assign', { cookie: admin, body: { userIds: [id] } });
  assert.equal((await call(port, 'POST', url, { cookie: admin, body: { userId: id, on: true } })).status, 204);
  assert.equal((await call(port, 'GET', 'api/state', { cookie: ben.cookie })).json.decks[0].urduSwitch, 'ur');
  assert.equal((await call(port, 'POST', url, { cookie: admin, body: { userId: id, front: 'both' } })).status, 204);
  assert.equal((await call(port, 'GET', 'api/state', { cookie: ben.cookie })).json.decks[0].urduSwitch, 'both');
});

test('admin gives a deck and the recipient sees it', async (t) => {
  const { port, invite } = await start(t);
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  const ben = await signUp(port, invite);
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [deck], cards: [card] } });

  const users = await call(port, 'GET', 'api/admin/users', { cookie: admin });
  assert.deepEqual(users.json.map((u) => u.username).sort(), ['admin', 'ben']);
  const decks = await call(port, 'GET', 'api/admin/decks', { cookie: admin });
  assert.deepEqual(decks.json.map((d) => [d.id, d.cards]), [['d1', 1]]);

  const give = await call(port, 'POST', 'api/admin/decks/d1/assign', { cookie: admin, body: { userIds: [ben.json.user.id] } });
  assert.equal(give.status, 204);
  const seen = await call(port, 'GET', 'api/state', { cookie: ben.cookie });
  assert.deepEqual(seen.json.decks.map((d) => [d.id, d.assigned, d.from]), [['d1', true, 'Admin']]);
  assert.equal(seen.json.cards[0].reserved, true);

  assert.equal((await call(port, 'POST', 'api/admin/decks/nope/assign', { cookie: admin, body: { userIds: [] } })).status, 404);
  assert.equal((await call(port, 'POST', 'api/admin/decks/d1/assign', { cookie: admin, body: { userIds: 'x' } })).status, 400);

  const take = await call(port, 'POST', 'api/admin/decks/d1/unassign', { cookie: admin, body: { userIds: [ben.json.user.id] } });
  assert.equal(take.status, 204);
  assert.deepEqual((await call(port, 'GET', 'api/state', { cookie: ben.cookie })).json.decks, []);

  // Invites: create, list, revoke; uses must be 1-20.
  const made = await call(port, 'POST', 'api/admin/invites', { cookie: admin, body: { uses: 3 } });
  assert.equal(made.status, 201);
  assert.match(made.json.code, /^[A-Z2-9]{8}$/);
  for (const uses of [0, 21, 1.5, '2']) {
    assert.equal((await call(port, 'POST', 'api/admin/invites', { cookie: admin, body: { uses } })).status, 400);
  }
  const listed = await call(port, 'GET', 'api/admin/invites', { cookie: admin });
  assert.equal(listed.json.find((i) => i.code === made.json.code).usesLeft, 3);
  assert.equal((await call(port, 'DELETE', `api/admin/invites/${made.json.code}`, { cookie: admin })).status, 204);
  const after = await call(port, 'GET', 'api/admin/invites', { cookie: admin });
  assert.equal(after.json.find((i) => i.code === made.json.code).revoked, true);

  // Password reset signs the person out and lets them in with the new one.
  const reset = (id, password) => call(port, 'POST', `api/admin/users/${id}/password`, { cookie: admin, body: { password } });
  assert.equal((await reset('no-such-user', 'new-password')).status, 404);
  assert.equal((await reset(ben.json.user.id, 'short')).status, 400);
  assert.equal((await reset(ben.json.user.id, 'new-password')).status, 204);
  assert.equal((await call(port, 'GET', 'api/state', { cookie: ben.cookie })).status, 401);
  assert.equal((await logIn(port, 'ben', 'new-password')).status, 200);
});

test('login is not rate limited', async (t) => {
  const { port } = await start(t);
  for (let i = 0; i < 15; i++) assert.equal((await logIn(port, 'admin', 'wrong-password')).status, 401);
  assert.equal((await logIn(port, 'admin', 'admin-password')).status, 200);
});

test('requests for another host are refused', async (t) => {
  const { port, invite } = await start(t);
  assert.equal((await call(port, 'GET', '', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await call(port, 'GET', 'api/me', { headers: { Host: 'evil.example' } })).status, 403);
  const { cookie } = await signUp(port, invite);
  // Another website's page cannot make changes, even with the person's cookie.
  const forged = await call(port, 'POST', 'api/sync', { cookie, body: { decks: [deck] }, headers: { Origin: 'https://evil.example' } });
  assert.equal(forged.status, 403);
  const crossSite = await call(port, 'GET', 'api/state', { cookie, headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
  const own = await call(port, 'POST', 'api/sync', { cookie, body: { decks: [deck] }, headers: { Origin: `http://localhost:${port}`, Host: `localhost:${port}` } });
  assert.equal(own.status, 200);
});

test('static files stay inside the folders they are served from', async (t) => {
  const { port } = await start(t);
  for (const path of [
    'js/..%2F..%2Fpackage.json', 'js/..%2Fserver%2Fauth.js', 'js/..%2F..%2Fdata%2Frecall.db',
    'css/%2e%2e/%2e%2e/package.json', 'js/..%5C..%5Cpackage.json', 'js/app.js%00', 'server.js', 'data/recall.db',
  ]) {
    assert.equal((await call(port, 'GET', path)).status, 404, path);
  }
  assert.equal((await call(port, 'GET', 'js/app.js')).status, 200);
  assert.equal((await call(port, 'GET', 'index.html')).status, 200);
  assert.equal((await call(port, 'GET', 'api/media/..%2F..%2Fpackage.json', { cookie: (await logIn(port, 'admin', 'admin-password')).cookie })).status, 404);
});

test('the physics knowledge graph is served beside the app, and only its page and data', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'physics-graph/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Physics knowledge graph<\/title>/);
  assert.equal((await call(port, 'GET', 'physics-graph/index.html')).status, 200);
  assert.equal((await call(port, 'GET', 'physics-graph/graph-data.js')).headers['content-type'], 'text/javascript; charset=utf-8');
  const data = await call(port, 'GET', 'physics-graph/graph.json');
  assert.equal(data.headers['content-type'], 'application/json; charset=utf-8');
  assert.ok(JSON.parse(data.text).nodes.length > 500);
  for (const path of ['physics-graph/build.cjs', 'physics-graph/source/01-math.txt', 'physics-graph/README.md', 'physics-graph/..%2Fpackage.json']) {
    assert.equal((await call(port, 'GET', path)).status, 404, path);
  }
});

test('the calculus knowledge graph is served beside the app, and only its page and data', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'calculus-graph/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Calculus knowledge graph<\/title>/);
  assert.equal((await call(port, 'GET', 'calculus-graph')).status, 301);
  assert.equal((await call(port, 'GET', 'physics-graph')).status, 301);
  assert.equal((await call(port, 'GET', 'calculus-graph/graph-data.js')).headers['content-type'], 'text/javascript; charset=utf-8');
  assert.ok(JSON.parse((await call(port, 'GET', 'calculus-graph/graph.json')).text).nodes.length > 300);
  for (const path of ['calculus-graph/build.cjs', 'calculus-graph/source/01-foundations.txt', 'calculus-graph/README.md']) {
    assert.equal((await call(port, 'GET', path)).status, 404, path);
  }
});

test('the probability knowledge graph is served, and the graphs link to each other', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'probability-graph/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Probability and statistics knowledge graph<\/title>/);
  assert.equal((await call(port, 'GET', 'probability-graph')).status, 301);
  assert.equal((await call(port, 'GET', 'probability-graph/calculus-links.txt')).status, 404);
  // Every pointer from one graph into another names a page that is served and a skill that exists there.
  const graphs = {};
  for (const name of ['physics', 'calculus', 'probability', 'electrodynamics', 'robotics']) graphs[name] = JSON.parse((await call(port, 'GET', `${name}-graph/graph.json`)).text);
  let pointers = 0;
  for (const graph of Object.values(graphs)) {
    for (const node of graph.nodes) {
      for (const link of node.related ?? []) {
        pointers++;
        assert.equal(graph.related[link.graph].page, `../${link.graph}-graph/index.html`);
        assert.ok(graphs[link.graph].nodes.some((other) => other.id === link.id), `${node.id} -> ${link.graph}:${link.id}`);
      }
    }
  }
  assert.ok(pointers > 100);
});

test('the combined knowledge graph is served, holding all five subjects', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'knowledge-graph/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Knowledge graph: calculus, probability, physics, electrodynamics and robotics<\/title>/);
  assert.equal((await call(port, 'GET', 'knowledge-graph')).status, 301);
  assert.equal((await call(port, 'GET', 'knowledge-graph/build.cjs')).status, 404);
  assert.equal((await call(port, 'GET', 'knowledge-graph/graph-data.js')).status, 200);
  const graph = JSON.parse((await call(port, 'GET', 'knowledge-graph/graph.json')).text);
  assert.deepEqual(graph.subjects.map((s) => s.id), ['calculus', 'probability', 'physics', 'electrodynamics', 'robotics']);
  const ids = new Set(graph.nodes.map((n) => n.id));
  assert.ok(ids.size > 1000);
  assert.ok(graph.nodes.every((n) => n.prerequisites.every((p) => ids.has(p))));
  // A physics skill leans on calculus directly: the subjects really are joined.
  const subject = new Map(graph.nodes.map((n) => [n.id, n.subject]));
  assert.ok(graph.nodes.some((n) => n.subject === 'physics' && n.prerequisites.some((p) => subject.get(p) === 'calculus')));
  // Electrodynamics leans on physics, and never the other way round: the first course does not wait for the advanced one.
  assert.ok(graph.nodes.some((n) => n.subject === 'electrodynamics' && n.prerequisites.some((p) => subject.get(p) === 'physics')));
  assert.ok(graph.nodes.every((n) => n.subject === 'electrodynamics' || n.prerequisites.every((p) => subject.get(p) !== 'electrodynamics')));
  // Robotics leans on calculus and physics, and no other subject leans on robotics.
  for (const other of ['calculus', 'physics']) assert.ok(graph.nodes.some((n) => n.subject === 'robotics' && n.prerequisites.some((p) => subject.get(p) === other)));
  assert.ok(graph.nodes.every((n) => n.subject === 'robotics' || n.prerequisites.every((p) => subject.get(p) !== 'robotics')));
});

test('the Portuguese knowledge graph is served, with no skill resting on a higher level', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'portuguese-graph/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>European Portuguese knowledge graph<\/title>/);
  assert.equal((await call(port, 'GET', 'portuguese-graph')).status, 301);
  assert.equal((await call(port, 'GET', 'portuguese-graph/source/01-a1.txt')).status, 404);
  assert.equal((await call(port, 'GET', 'portuguese-graph/graph-data.js')).status, 200);
  const graph = JSON.parse((await call(port, 'GET', 'portuguese-graph/graph.json')).text);
  assert.deepEqual(graph.units.map((u) => u.name.slice(0, 2)), ['A1', 'A2', 'B1', 'B2', 'C1']);
  const level = new Map(graph.nodes.map((n) => [n.id, graph.units.findIndex((u) => u.id === n.unit)]));
  assert.ok(graph.nodes.length > 200);
  assert.ok(graph.nodes.every((n) => n.prerequisites.every((p) => level.get(p) <= level.get(n.id))));
});

test('the robotics knowledge graph is served, pointing into the calculus, physics and probability graphs', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'robotics-graph/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Robotics knowledge graph<\/title>/);
  assert.equal((await call(port, 'GET', 'robotics-graph')).status, 301);
  assert.equal((await call(port, 'GET', 'robotics-graph/source/02-kinematics.txt')).status, 404);
  assert.equal((await call(port, 'GET', 'robotics-graph/graph-data.js')).status, 200);
  const graph = JSON.parse((await call(port, 'GET', 'robotics-graph/graph.json')).text);
  assert.ok(graph.nodes.length > 400);
  const ids = new Set(graph.nodes.map((n) => n.id));
  assert.ok(graph.nodes.every((n) => n.prerequisites.every((p) => ids.has(p))));
  // Every pointer names a skill that the other graph really has.
  for (const [other, least] of [['calculus', 20], ['physics', 40], ['probability', 2]]) {
    const theirs = new Set(JSON.parse((await call(port, 'GET', `${other}-graph/graph.json`)).text).nodes.map((n) => n.id));
    const pointers = graph.nodes.flatMap((n) => (n.related || []).filter((r) => r.graph === other));
    assert.ok(pointers.length > least);
    assert.ok(pointers.every((r) => theirs.has(r.id)));
  }
});

test('the jiu-jitsu knowledge graph is served, each defense and transition resting on what it names', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'bjj-graph/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Brazilian jiu-jitsu knowledge graph<\/title>/);
  assert.equal((await call(port, 'GET', 'bjj-graph')).status, 301);
  assert.equal((await call(port, 'GET', 'bjj-graph/source/04-closed-guard.txt')).status, 404);
  assert.equal((await call(port, 'GET', 'bjj-graph/graph-data.js')).status, 200);
  const graph = JSON.parse((await call(port, 'GET', 'bjj-graph/graph.json')).text);
  assert.ok(graph.nodes.length > 600);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.ok(graph.nodes.every((n) => n.prerequisites.every((p) => byId.has(p))));
  // Everything a skill rests on, through however long a chain.
  const needs = (id, seen = new Set()) => {
    for (const p of byId.get(id).prerequisites) if (!seen.has(p)) needs(p, seen.add(p));
    return seen;
  };
  const named = graph.nodes.filter((n) => n.kind === 'defense' || n.kind === 'transition');
  assert.ok(named.length > 200);
  for (const n of named) {
    assert.ok(n.targets.length >= (n.kind === 'transition' ? 2 : 1), n.id);
    for (const target of n.targets) assert.ok(needs(n.id).has(target), `${n.id} -> ${target}`);
  }
  // Going from the triangle to the omoplata takes both; turning out of an armbar takes the armbar.
  assert.deepEqual(byId.get('triangle-to-omoplata').targets, ['triangle', 'omoplata']);
  assert.deepEqual(byId.get('armbar-hitchhiker').targets, ['armbar']);
  assert.ok(byId.get('armbar-hitchhiker').prerequisites.includes('armbar'));
  // Every skill says whether it is for the gi, for no-gi or for both, and none rests on the other kind.
  for (const n of graph.nodes) {
    assert.ok(['Gi', 'No-gi', 'Gi and no-gi'].includes(n.section), n.id);
    for (const p of needs(n.id)) assert.ok([n.section, 'Gi and no-gi'].includes(byId.get(p).section), `${n.id} -> ${p}`);
  }
});

test('the jiu-jitsu flowcharts are served, one chart for each course', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'bjj-flowcharts/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Jiu-jitsu instructional flowcharts<\/title>/);
  assert.equal((await call(port, 'GET', 'bjj-flowcharts')).status, 301);
  assert.equal((await call(port, 'GET', 'bjj-flowcharts/source/danaher/01-ets-leglocks.txt')).status, 404);
  assert.equal((await call(port, 'GET', 'bjj-flowcharts/graph-data.js')).status, 200);
  const graph = JSON.parse((await call(port, 'GET', 'bjj-flowcharts/graph.json')).text);
  // The map of the whole game first, then a chart for each of the 89 courses.
  assert.equal(graph.courses.length, 90);
  assert.deepEqual([...new Set(graph.courses.map((c) => c.teacher))], ['All courses', 'John Danaher', 'Gordon Ryan']);
  const [map] = graph.courses;
  assert.equal(map.basis, 'map');
  const onMap = new Set(graph.nodes.filter((n) => n.chapter === map.id).flatMap((n) => n.charts ?? []));
  assert.deepEqual([...onMap].sort(), graph.courses.slice(1).map((c) => c.id).sort(), 'every course is on the map, and nothing else');
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const skills = new Set(JSON.parse((await call(port, 'GET', 'bjj-graph/graph.json')).text).nodes.map((n) => n.id));
  for (const n of graph.nodes) {
    // A step is joined only to steps of its own course, and points only to skills the jiu-jitsu graph has.
    for (const id of [...n.prerequisites, ...(n.back ?? [])]) assert.equal(byId.get(id)?.chapter, n.chapter, `${n.id} -> ${id}`);
    for (const r of n.related ?? []) assert.ok(skills.has(r.id), `${n.id} -> ${r.id}`);
  }
  // The joins that make one chart of them all: the map leads into each course at its starts, and courses lead back out to the map.
  for (const [a, b] of graph.joins.in) assert.ok(byId.get(a).chapter === map.id && byId.get(b).chapter !== map.id && byId.get(b).kind !== 'finish', `${a} > ${b}`);
  for (const [a, b] of graph.joins.out) assert.ok(byId.get(a).chapter !== map.id && byId.get(a).kind !== 'start' && byId.get(b).chapter === map.id, `${a} > ${b}`);
  const led = new Set(graph.joins.in.map((j) => j[1]));
  for (const n of graph.nodes) if (n.kind === 'start' && n.chapter !== map.id) assert.ok(led.has(n.id), `nothing leads to ${n.id}`);
  for (const course of graph.courses) {
    const steps = graph.nodes.filter((n) => n.chapter === course.id);
    const after = new Set(steps.flatMap((n) => n.prerequisites));
    assert.ok(steps.length >= 28, course.id);
    assert.ok(steps.some((n) => n.kind === 'start') && steps.filter((n) => n.kind === 'decision').length >= 5, course.id);
    // Every line ends in a finish or goes back to an earlier step, and a start comes from nothing.
    for (const n of steps) {
      assert.ok(n.kind === 'finish' ? !after.has(n.id) : after.has(n.id) || n.back?.length, n.id);
      if (n.kind === 'start') assert.deepEqual(n.prerequisites, [], n.id);
    }
    if (course !== map) assert.match(course.url, /^https:\/\/bjjfanatics\.com\/products\//);
  }
});

test('the admin deletes an account, and its owner is logged out for good', async (t) => {
  const { port, invite, admin: { id: adminId } } = await start(t);
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  const ben = await signUp(port, invite);
  const id = ben.json.user.id;
  const remove = (who, cookie) => call(port, 'DELETE', `api/admin/users/${who}`, { cookie });
  assert.equal((await remove(id)).status, 401);
  assert.equal((await remove(id, ben.cookie)).status, 403);
  assert.deepEqual([(await remove(adminId, admin)).status, (await remove(adminId, admin)).json], [409, { error: 'admin-account' }]);
  assert.equal((await remove(id, admin)).status, 204);
  assert.equal((await remove(id, admin)).status, 404);
  assert.equal((await call(port, 'GET', 'api/state', { cookie: ben.cookie })).status, 401);
  assert.equal((await logIn(port, 'ben', 'ben-password')).status, 401);
  assert.deepEqual((await call(port, 'GET', 'api/admin/users', { cookie: admin })).json.map((u) => u.username), ['admin']);
});

test('the admin shares a graph, and it joins that person\'s list', async (t) => {
  const { port, invite } = await start(t);
  assert.equal((await call(port, 'GET', 'api/graphs')).status, 401);
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  const ben = await signUp(port, invite);
  const all = (await call(port, 'GET', 'api/graphs', { cookie: admin })).json;
  assert.ok(all.length >= 8 && all.every((g) => g.skills > 100 && g.people.length === 0));
  assert.ok(all.some((g) => g.id === 'bjj-graph' && g.name === 'Brazilian jiu-jitsu' && g.lanes.length === 10));
  assert.ok(all.some((g) => g.id === 'bjj-flowcharts' && g.name === 'Jiu-jitsu instructional flowcharts' && g.lanes.length === 15));
  // Each one listed opens.
  for (const g of all) assert.equal((await call(port, 'GET', `${g.id}/`)).status, 200);
  assert.deepEqual((await call(port, 'GET', 'api/graphs', { cookie: ben.cookie })).json, []);

  const share = (id, body, cookie = admin) => call(port, 'PUT', `api/admin/graphs/${id}/people`, { cookie, body });
  assert.equal((await share('physics-graph', { userIds: [ben.json.user.id] })).status, 204);
  assert.deepEqual((await call(port, 'GET', 'api/graphs', { cookie: ben.cookie })).json.map((g) => g.name), ['Physics']);
  const search = (q, cookie) => call(port, 'GET', `api/graphs/search?q=${encodeURIComponent(q)}`, { cookie });
  const found = (await search('static friction', ben.cookie)).json;
  assert.ok(found.total > 0 && found.results.every((s) => s.graph === 'physics-graph'));
  // The admin's search reaches every graph, the jiu-jitsu one by technique and by teacher.
  for (const q of ['triangle to omoplata', 'danaher']) assert.ok((await search(q, admin)).json.results.some((s) => s.graph === 'bjj-graph'), q);
  assert.ok((await search('enter the system heel hook', admin)).json.results.some((s) => s.graph === 'bjj-flowcharts'));
  assert.equal((await search('friction')).status, 401);
  assert.equal((await search('x'.repeat(201), admin)).status, 400);
  assert.deepEqual((await call(port, 'GET', 'api/graphs/search', { cookie: admin })).json, { total: 0, results: [] });
  assert.equal((await share('no-graph', { userIds: [] })).status, 404);
  for (const body of [{}, { userIds: 'x' }, { userIds: ['nobody'] }]) assert.equal((await share('physics-graph', body)).status, 400);
  assert.equal((await share('physics-graph', { userIds: [] }, ben.cookie)).status, 403);
  assert.equal((await share('physics-graph', { userIds: [] })).status, 204);
  assert.deepEqual((await call(port, 'GET', 'api/graphs', { cookie: ben.cookie })).json, []);
});

test('the electrodynamics knowledge graph is served, pointing into the calculus and physics graphs', async (t) => {
  const { port } = await start(t);
  const page = await call(port, 'GET', 'electrodynamics-graph/');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Electrodynamics knowledge graph<\/title>/);
  assert.equal((await call(port, 'GET', 'electrodynamics-graph')).status, 301);
  assert.equal((await call(port, 'GET', 'electrodynamics-graph/source/02-electrostatics.txt')).status, 404);
  assert.equal((await call(port, 'GET', 'electrodynamics-graph/graph-data.js')).status, 200);
  const graph = JSON.parse((await call(port, 'GET', 'electrodynamics-graph/graph.json')).text);
  assert.ok(graph.nodes.length > 300);
  const ids = new Set(graph.nodes.map((n) => n.id));
  assert.ok(graph.nodes.every((n) => n.prerequisites.every((p) => ids.has(p))));
  // Every pointer names a skill that the other graph really has.
  for (const other of ['calculus', 'physics']) {
    const theirs = new Set(JSON.parse((await call(port, 'GET', `${other}-graph/graph.json`)).text).nodes.map((n) => n.id));
    const pointers = graph.nodes.flatMap((n) => (n.related || []).filter((r) => r.graph === other));
    assert.ok(pointers.length > 30);
    assert.ok(pointers.every((r) => theirs.has(r.id)));
  }
});

test('phones can add the app to the home screen with a proper icon', async (t) => {
  const { port } = await start(t);
  const page = (await call(port, 'GET', '')).text;
  assert.match(page, /<link rel="manifest" href="manifest\.webmanifest"/);
  assert.match(page, /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png"/);

  const manifest = await call(port, 'GET', 'manifest.webmanifest');
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers['content-type'], 'application/manifest+json');
  const json = JSON.parse(manifest.text);
  assert.equal(json.name, 'Dohrao');
  assert.equal(json.display, 'standalone');
  for (const icon of json.icons) {
    const file = await call(port, 'GET', icon.src);
    assert.equal(file.status, 200, icon.src);
    assert.equal(file.headers['content-type'], 'image/png');
  }
  assert.ok(json.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  assert.equal((await call(port, 'GET', 'icons/apple-touch-icon.png')).headers['content-type'], 'image/png');
});

test('the app files are cached by the phone and revalidated with an ETag', async (t) => {
  const { port, invite } = await start(t);
  const first = await call(port, 'GET', 'js/app.js');
  assert.equal(first.status, 200);
  assert.equal(first.headers['cache-control'], 'no-cache');
  const etag = first.headers.etag;
  assert.match(etag, /^"[^"]+"$/);
  assert.equal((await call(port, 'GET', 'js/app.js')).headers.etag, etag);

  const again = await call(port, 'GET', 'js/app.js', { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
  assert.equal(again.text, '');
  assert.equal(again.headers.etag, etag);
  // The ETag Caddy hands out for a compressed copy matches too.
  const gzipped = `W/${etag.slice(0, -1)}-gzip"`;
  assert.equal((await call(port, 'GET', 'js/app.js', { headers: { 'If-None-Match': gzipped } })).status, 304);
  assert.equal((await call(port, 'GET', 'js/app.js', { headers: { 'If-None-Match': '"other"' } })).status, 200);

  const page = await call(port, 'GET', '');
  assert.equal(page.status, 200);
  assert.equal(page.headers['cache-control'], 'no-cache');
  assert.ok(page.headers.etag);
  assert.equal((await call(port, 'GET', 'index.html', { headers: { 'If-None-Match': page.headers.etag } })).status, 304);

  // Libraries in vendor/ change only with a release, so they are kept for longer.
  const library = await call(port, 'GET', 'vendor/katex/katex.min.js');
  assert.equal(library.status, 200);
  assert.match(library.headers['cache-control'], /^public, max-age=\d+$/);
  assert.ok(library.headers.etag);

  // A matching ETag never opens files outside the served folders, and the API is never cached.
  assert.equal((await call(port, 'GET', 'server.js', { headers: { 'If-None-Match': etag } })).status, 404);
  assert.equal((await call(port, 'GET', 'data/recall.db', { headers: { 'If-None-Match': '*' } })).status, 404);
  const { cookie } = await signUp(port, invite);
  const state = await call(port, 'GET', 'api/state', { cookie });
  assert.equal(state.headers['cache-control'], 'no-store');
  // api/state's ETag is the collection's fingerprint, which the app sends itself; the browser keeps no copy.
  assert.match(state.headers.etag, /^"[A-Za-z0-9_-]{22}"$/);
});

test('tts audio is cacheable on the phone', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  const saved = await call(port, 'GET', 'api/tts?text=ola&lang=pt-PT', { cookie });
  assert.equal(saved.status, 200);
  assert.equal(saved.headers['content-type'], 'audio/mpeg');
  assert.equal(saved.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.equal(saved.text, 'x');
  const unsaved = await call(port, 'GET', 'api/tts?text=ola&lang=pt-PT&save=0', { cookie });
  assert.equal(unsaved.headers['cache-control'], 'no-store');
});

test('the session cookie is Secure when served over https', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-http-'));
  const db = openDb(join(dataDir, 'recall.db'));
  const invite = createInvite(db, {}, NOW);
  const server = createRecallServer({ dataDir, origin: 'https://recall.example', tts: fakeTts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const { port } = server.address();
  const res = await call(port, 'POST', 'api/signup', {
    body: { code: invite, username: 'ben', name: 'Ben', password: 'ben-password' },
    headers: { Host: 'recall.example', Origin: 'https://recall.example' },
  });
  assert.equal(res.status, 201);
  assert.match(res.setCookie, /; Secure$/);
});

test('sign-up says which field is wrong', async (t) => {
  const { port, invite } = await start(t);
  const signUpWith = (over) =>
    call(port, 'POST', 'api/signup', { body: { code: invite, username: 'ben', name: 'Ben', password: 'ben-password', ...over } });
  assert.deepEqual([(await signUpWith({ name: ' ' })).status, (await signUpWith({ name: ' ' })).json], [400, { error: 'bad-name' }]);
  assert.deepEqual((await signUpWith({ username: 'Ben Smith' })).json, { error: 'bad-username' });
  assert.deepEqual((await signUpWith({ password: 'short' })).json, { error: 'weak-password' });
});

test("the admin sees everyone's progress, and one person's cards", async (t) => {
  const { port, invite } = await start(t);
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  const ben = await signUp(port, invite);
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [deck], cards: [card] } });
  await call(port, 'POST', 'api/admin/decks/d1/assign', { cookie: admin, body: { userIds: [ben.json.user.id] } });

  const all = await call(port, 'GET', 'api/admin/progress', { cookie: admin });
  assert.equal(all.status, 200);
  const row = all.json.find((p) => p.user.username === 'ben');
  assert.deepEqual([row.decks[0].id, row.decks[0].total, row.decks[0].reserve], ['d1', 1, 1]);

  const one = await call(port, 'GET', `api/admin/progress/${ben.json.user.id}`, { cookie: admin });
  assert.equal(one.status, 200);
  assert.deepEqual(one.json.cards, []);
  assert.equal((await call(port, 'GET', 'api/admin/progress/nobody', { cookie: admin })).status, 404);
});

/** A sorter that counts calls and puts every card it is shown into a new topic. */
function fakeSorter() {
  const calls = { place: 0, propose: 0, group: 0 };
  return {
    calls,
    async placeCards({ cards }) {
      calls.place++;
      return { placements: cards.map((c) => ({ id: c.id, topic: 'new:1' })), newTopics: [{ ref: 'new:1', name: 'Greetings', groupId: null }] };
    },
    async proposeTopics() {
      calls.propose++;
      return { groups: [{ id: 'g1', name: 'Words' }], topics: [{ id: 't1', name: 'Hello', groupId: 'g1' }] };
    },
    async groupTopics() {
      calls.group++;
      return [];
    },
  };
}

/** Wait until the sort for a deck is no longer running. */
async function sortDone(port, cookie, deckId = 'd1') {
  for (let i = 0; i < 200; i++) {
    const res = await call(port, 'GET', `api/admin/decks/${deckId}/sort`, { cookie });
    if (!res.json.running) return res.json;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('sort never finished');
}

test('sorting is refused to non-admins and for decks the admin does not own', async (t) => {
  const sorter = fakeSorter();
  const { port, db, admin: adminUser, invite } = await start(t, { sorter });
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  const ben = await signUp(port, invite);
  for (const [method, path] of [
    ['POST', 'api/admin/decks/d1/sort'], ['GET', 'api/admin/decks/d1/sort'], ['POST', 'api/admin/decks/d1/propose'],
    ['GET', 'api/admin/decks/d1/proposal'], ['POST', 'api/admin/decks/d1/proposal/approve'],
  ]) {
    assert.equal((await call(port, method, path, { cookie: ben.cookie, body: {} })).status, 403, path);
  }
  // A deck owned by Ben and given to the admin is still not the admin's to sort.
  applyChanges(db, ben.json.user.id, { decks: [{ ...deck, id: 'b1' }], cards: [{ ...card, id: 'bc', deckId: 'b1' }] }, NOW);
  db.prepare('INSERT INTO assignments (deck_id, user_id, active, assigned) VALUES (?, ?, 1, ?)').run('b1', adminUser.id, NOW);
  for (const id of ['b1', 'missing']) {
    for (const [method, tail] of [['POST', 'sort'], ['GET', 'sort'], ['POST', 'propose'], ['GET', 'proposal']]) {
      assert.equal((await call(port, method, `api/admin/decks/${id}/${tail}`, { cookie: admin, body: {} })).status, 404, `${id} ${tail}`);
    }
    assert.equal((await call(port, 'POST', `api/admin/decks/${id}/proposal/approve`, { cookie: admin, body: { groups: [], topics: [] } })).status, 404);
  }
  assert.deepEqual(sorter.calls, { place: 0, propose: 0, group: 0 });
});

/** The test deck with one topic, so it can be sorted without a proposal first. */
const topical = { ...deck, topics: [{ id: 't0', name: 'Other', groupId: null, by: 'admin' }], topicsAt: NOW };

test('sorting a deck with no topics is refused; it needs a proposal first', async (t) => {
  const sorter = fakeSorter();
  const { port } = await start(t, { sorter });
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [deck], cards: [card] } });
  const res = await call(port, 'POST', 'api/admin/decks/d1/sort', { cookie: admin });
  assert.deepEqual([res.status, res.json], [409, { error: 'no-topics' }]);
  assert.deepEqual(await sortDone(port, admin), { running: false, unsorted: 1 });
  assert.equal(sorter.calls.place, 0);
});

test('the admin sorts a deck in the background', async (t) => {
  const sorter = fakeSorter();
  const { port } = await start(t, { sorter });
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [topical], cards: [card] } });
  assert.equal((await call(port, 'GET', 'api/admin/decks/d1/sort', { cookie: admin })).json.unsorted, 1);
  const started = await call(port, 'POST', 'api/admin/decks/d1/sort', { cookie: admin });
  assert.equal(started.status, 202);
  assert.deepEqual(started.json, { running: true });
  assert.deepEqual(await sortDone(port, admin), { running: false, unsorted: 0 });
  const state = await call(port, 'GET', 'api/state', { cookie: admin });
  const sorted = state.json.cards.find((c) => c.id === 'c1');
  assert.equal(state.json.decks[0].topics.find((x) => x.id === sorted.topic).name, 'Greetings');
  assert.equal(sorted.topicBy, 'ai');
});

test('a failing sort ends without crashing the server', async (t) => {
  const sorter = { ...fakeSorter(), async placeCards() { throw new Error('network down'); } };
  const { port } = await start(t, { sorter });
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [topical], cards: [card] } });
  const log = console.error;
  console.error = () => {};
  try {
    await call(port, 'POST', 'api/admin/decks/d1/sort', { cookie: admin });
    assert.deepEqual(await sortDone(port, admin), { running: false, unsorted: 1 });
  } finally {
    console.error = log;
  }
});

test('sorting without a key answers 503 and the app still works', async (t) => {
  const { port } = await start(t, { sorter: null });
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [deck], cards: [card] } });
  for (const tail of ['sort', 'propose']) {
    const res = await call(port, 'POST', `api/admin/decks/d1/${tail}`, { cookie: admin });
    assert.deepEqual([res.status, res.json], [503, { error: 'no-sorter' }]);
  }
  const res = await call(port, 'POST', 'api/admin/decks/d1/proposal/approve', { cookie: admin, body: { groups: [], topics: [] } });
  assert.equal(res.status, 503);
  assert.deepEqual((await call(port, 'GET', 'api/admin/decks/d1/sort', { cookie: admin })).json, { running: false, unsorted: 1 });
  assert.equal((await call(port, 'GET', 'api/state', { cookie: admin })).status, 200);
});

test('approving a proposal writes the topics and starts a sort', async (t) => {
  const sorter = fakeSorter();
  const { port } = await start(t, { sorter });
  const admin = (await logIn(port, 'admin', 'admin-password')).cookie;
  await call(port, 'POST', 'api/sync', { cookie: admin, body: { decks: [deck], cards: [card] } });
  assert.equal((await call(port, 'GET', 'api/admin/decks/d1/proposal', { cookie: admin })).status, 404);
  const made = await call(port, 'POST', 'api/admin/decks/d1/propose', { cookie: admin });
  assert.equal(made.status, 200);
  assert.equal(made.json.topics[0].name, 'Hello');
  const got = await call(port, 'GET', 'api/admin/decks/d1/proposal', { cookie: admin });
  assert.deepEqual(got.json, made.json);

  const badBody = { groups: [], topics: [{ id: 't', name: '', groupId: null }] };
  assert.equal((await call(port, 'POST', 'api/admin/decks/d1/proposal/approve', { cookie: admin, body: badBody })).status, 400);

  const body = { groups: made.json.groups, topics: made.json.topics };
  assert.equal((await call(port, 'POST', 'api/admin/decks/d1/proposal/approve', { cookie: admin, body })).status, 204);
  await sortDone(port, admin);
  const state = await call(port, 'GET', 'api/state', { cookie: admin });
  const names = state.json.decks[0].topics.map((x) => [x.name, x.by]).sort();
  assert.deepEqual(names, [['Greetings', 'ai'], ['Hello', 'admin']]);
  assert.equal((await call(port, 'GET', 'api/admin/decks/d1/proposal', { cookie: admin })).status, 404);
  assert.equal(sorter.calls.place, 1);
});

test("a sync on the admin's urdu deck queues its new cards", async (t) => {
  const translator = { async toUrdu(text) { return { urdu: `ur:${text}`, urduRoman: `rom:${text}` }; } };
  const { port, server } = await start(t, { translator });
  const { cookie } = await logIn(port, 'admin', 'admin-password');
  const ptDeck = { id: 'd1', name: 'Portuguese', created: NOW, frontLang: 'en-US', backLang: 'pt-PT', urdu: true };
  const ptCard = { id: 'c1', deckId: 'd1', front: 'hello', back: 'olá', created: NOW, updated: NOW };
  const sync = await call(port, 'POST', 'api/sync', { cookie, body: { decks: [ptDeck], cards: [ptCard] } });
  assert.deepEqual(sync.json, { rejected: [] });
  assert.deepEqual(await server.urduQueue.idle(), { translated: 1, failed: 0 });
  const state = await call(port, 'GET', 'api/state', { cookie });
  assert.equal(state.json.cards[0].urdu, 'ur:olá');
  assert.equal(state.json.cards[0].urduBy, 'google');
});

test('a sync that is saved still answers 200 when the Urdu scan fails', async (t) => {
  const { port, invite, db, admin } = await start(t);
  const { cookie } = await signUp(port, invite);
  // Another user's deck whose stored data can't be read: the scan of it throws.
  db.prepare('INSERT INTO decks (id, owner_id, data) VALUES (?, ?, ?)').run('broken', admin.id, '{not json');
  const errors = t.mock.method(console, 'error', () => {});
  const mine = { id: 'd1', name: 'Mine', created: NOW, frontLang: 'en-US', backLang: 'pt-PT' };
  const sync = await call(port, 'POST', 'api/sync', { cookie, body: { decks: [mine, { ...mine, id: 'broken' }] } });
  assert.equal(sync.status, 200);
  assert.deepEqual(sync.json, { rejected: ['broken'] });
  assert.equal((await call(port, 'GET', 'api/state', { cookie })).json.decks[0].name, 'Mine');
  assert.match(errors.mock.calls.map((c) => c.arguments.join(' ')).join('\n'), /Urdu scan failed/);
});

/** Start an upload to `path` that sends `first` and waits; `finish()` sends the rest. */
function openUpload(port, path, cookie, first) {
  let req;
  const answer = new Promise((resolve, reject) => {
    req = request({ host: '127.0.0.1', port, method: 'POST', path: `/${path}`, headers: { Cookie: cookie } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });
  req.write(first);
  return { answer, finish: (rest = Buffer.alloc(0)) => req.end(rest) };
}

test('only one Anki import is read at a time; a second one meanwhile is told the server is busy', async (t) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const reads = [];
  const ankiReader = async (bytes) => {
    reads.push(bytes.length);
    if (reads.length === 1) await held;
    return { decks: [], suspended: 0, blank: 0, sound: false, missingImages: 0 };
  };
  const { port, invite } = await start(t, { ankiReader });
  const { cookie } = await signUp(port, invite);
  const first = call(port, 'POST', 'api/anki', { cookie, body: 'first' });
  for (let i = 0; i < 200 && !reads.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(reads.length, 1, 'the first package is being read');
  const second = await call(port, 'POST', 'api/anki', { cookie, body: 'second' });
  release();
  assert.equal(second.status, 429);
  assert.match(second.text, /another Anki import/i);
  assert.equal((await first).status, 200, 'the first one goes on and gives its own answer');
  // Once it has finished, the next import is read.
  assert.equal((await call(port, 'POST', 'api/anki', { cookie, body: 'third' })).status, 200);
  assert.deepEqual(reads, [5, 5]);
});

test('an Anki upload still being sent does not hold up another import', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  const slow = openUpload(port, 'api/anki', cookie, Buffer.from('PK'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const other = await call(port, 'POST', 'api/anki', { cookie, body: 'not a zip' });
  slow.finish();
  await slow.answer;
  assert.equal(other.status, 400);
  assert.match(other.text, /not a valid Anki file/);
});

test('an Anki package over 100 MB is refused with a message the app shows', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  const upload = openUpload(port, 'api/anki', cookie, Buffer.alloc(60 * 1024 * 1024));
  upload.finish(Buffer.alloc(41 * 1024 * 1024));
  const res = await upload.answer;
  assert.equal(res.status, 400);
  assert.match(res.text, /larger than 100 MB/);
});

test('a sync body up to 100 MB is read; a larger one is refused', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  // A refused body makes the app drop every change in it, so the cap is kept generous.
  const large = await call(port, 'POST', 'api/sync', { cookie, body: { padding: 'x'.repeat(41 * 1024 * 1024) } });
  assert.equal(large.status, 200);
  const big = await call(port, 'POST', 'api/sync', { cookie, body: { padding: 'x'.repeat(100 * 1024 * 1024) } });
  assert.equal(big.status, 413);
});

test('settings over 16 KB refuse the whole sync; smaller ones save', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  const bad = await call(port, 'POST', 'api/sync', { cookie, body: { decks: [deck], settings: { note: 'x'.repeat(16 * 1024) } } });
  assert.equal(bad.status, 400);
  assert.deepEqual((await call(port, 'GET', 'api/state', { cookie })).json.decks, []);
  const ok = await call(port, 'POST', 'api/sync', { cookie, body: { settings: { theme: 'dark' } } });
  assert.equal(ok.status, 200);
});

test('a person can add 300 images a day; the next one is refused', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  const { cookie: other } = await call(port, 'POST', 'api/signup', { body: { code: invite, username: 'cal', name: 'Cal', password: 'cal-password' } });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const send = (c) => call(port, 'POST', 'api/media', { cookie: c, body: png, headers: { 'Content-Type': 'image/png' } });
  for (let i = 0; i < 300; i++) assert.equal((await send(cookie)).status, 200, `upload ${i + 1}`);
  const over = await send(cookie);
  assert.equal(over.status, 429);
  assert.match(over.text, /300 images/);
  assert.equal((await send(other)).status, 200, 'someone else still can');
});

test('speech is only made in the languages the app reads', async (t) => {
  const spoken = [];
  const tts = { ...fakeTts, speak: async (text, lang) => (spoken.push(lang), { body: Buffer.from('x'), type: 'audio/mpeg' }) };
  const { port, invite } = await start(t, { tts });
  const { cookie } = await signUp(port, invite);
  for (const lang of ['pt-PT', 'pt-BR', 'de-DE', 'en-US', 'en-GB', 'ur-PK']) {
    assert.equal((await call(port, 'GET', `api/tts?text=hi&lang=${lang}`, { cookie })).status, 200, lang);
  }
  // No language means the voice's own, as before.
  assert.equal((await call(port, 'GET', 'api/tts?text=hi&lang=', { cookie })).status, 200);
  assert.equal((await call(port, 'GET', 'api/tts?text=hi', { cookie })).status, 200);
  for (const lang of ['es-ES', 'xx', 'pt-pt', 'en-US;rm', 'ur']) {
    const res = await call(port, 'GET', `api/tts?text=hi&lang=${encodeURIComponent(lang)}`, { cookie });
    assert.equal(res.status, 400, lang);
    assert.deepEqual(res.json, { error: 'bad-request' });
  }
  assert.deepEqual(spoken, ['pt-PT', 'pt-BR', 'de-DE', 'en-US', 'en-GB', 'ur-PK', '', null]);
});

test('each person may ask for 120 pieces of speech a minute', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  const { cookie: other } = await call(port, 'POST', 'api/signup', { body: { code: invite, username: 'cal', name: 'Cal', password: 'cal-password' } });
  for (let i = 0; i < 120; i++) assert.equal((await call(port, 'GET', `api/tts?text=word${i}&lang=pt-PT`, { cookie })).status, 200, `request ${i + 1}`);
  const over = await call(port, 'GET', 'api/tts?text=again&lang=pt-PT', { cookie });
  assert.equal(over.status, 429);
  assert.deepEqual(over.json, { error: 'rate-limited' });
  assert.equal((await call(port, 'GET', 'api/tts?text=hi&lang=pt-PT', { cookie: other })).status, 200);
});

test('download=1 serves a saved clip without counting it', async (t) => {
  const made = [];
  const tts = { ...fakeTts, saved: async (text) => text.startsWith('kept'), speak: async (text) => (made.push(text), { body: Buffer.from('x'), type: 'audio/mpeg' }) };
  const { port, invite } = await start(t, { tts });
  const { cookie } = await signUp(port, invite);
  // More than either limit allows, all straight away.
  for (let i = 0; i < 125; i++) {
    const res = await call(port, 'GET', `api/tts?text=kept${i}&lang=pt-PT&download=1`, { cookie });
    assert.equal(res.status, 200, `download ${i + 1}`);
    assert.equal(res.headers['cache-control'], 'private, max-age=31536000, immutable');
  }
  assert.equal(made.length, 125);
  // Played audio still has its full 120 a minute.
  for (let i = 0; i < 120; i++) assert.equal((await call(port, 'GET', `api/tts?text=word${i}&lang=pt-PT`, { cookie })).status, 200, `request ${i + 1}`);
});

test('download=1 makes at most one new clip every 3 seconds per user', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  const { cookie: other } = await call(port, 'POST', 'api/signup', { body: { code: invite, username: 'cal', name: 'Cal', password: 'cal-password' } });
  assert.equal((await call(port, 'GET', 'api/tts?text=new1&lang=pt-PT&download=1', { cookie })).status, 200);
  const over = await call(port, 'GET', 'api/tts?text=new2&lang=pt-PT&download=1', { cookie });
  assert.equal(over.status, 429);
  assert.equal(over.headers['retry-after'], '3');
  assert.deepEqual(over.json, { error: 'rate-limited' });
  assert.equal((await call(port, 'GET', 'api/tts?text=new2&lang=pt-PT&download=1', { cookie: other })).status, 200, 'someone else still can');
  // Playing is not held up by a download.
  assert.equal((await call(port, 'GET', 'api/tts?text=new3&lang=pt-PT', { cookie })).status, 200);
});

test('download=1 is not limited by the 120 per minute', async (t) => {
  const { port, invite } = await start(t);
  const { cookie } = await signUp(port, invite);
  for (let i = 0; i < 120; i++) assert.equal((await call(port, 'GET', `api/tts?text=word${i}&lang=pt-PT`, { cookie })).status, 200, `request ${i + 1}`);
  assert.equal((await call(port, 'GET', 'api/tts?text=again&lang=pt-PT', { cookie })).status, 429);
  assert.equal((await call(port, 'GET', 'api/tts?text=again&lang=pt-PT&download=1', { cookie })).status, 200);
});

// ---- Fitting FSRS ---------------------------------------------------------------

/** ana with deck d1 holding `count` cards, each answered `each` times from new, logged. */
async function fitSetup(t, count, each) {
  const s = await start(t);
  const ana = await createUser(s.db, { username: 'ana', name: 'Ana', password: 'ana-password' }, NOW);
  const cards = Array.from({ length: count }, (_, i) => ({ ...card, id: `c${i}` }));
  applyChanges(s.db, ana.id, { decks: [deck], cards }, NOW);
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const reviews = [];
  for (const c of cards) {
    let at = NOW - 400 * 86_400_000;
    let days = 1;
    for (let k = 0; k < each; k++) {
      const rating = rnd() < 0.15 ? 1 : 3;
      reviews.push({ id: `${c.id}-${k}`, cardId: c.id, deckId: 'd1', at, rating, state: k ? 2 : 0, elapsed: null,
        duration: 3000, scheduler: 'fsrs', retention: 0.9, intervalBefore: 0, intervalAfter: 0 });
      days = rating === 1 ? 1 : days * 2.5;
      at += Math.round(days * 86_400_000);
    }
  }
  assert.deepEqual(applyChanges(s.db, ana.id, { reviews }, NOW), { rejected: [] });
  const cookie = (await logIn(s.port, 'ana', 'ana-password')).cookie;
  return { ...s, ana, cookie };
}

test('fit status counts usable answers', async (t) => {
  const { port, cookie } = await fitSetup(t, 3, 4);
  const res = await call(port, 'GET', 'api/decks/d1/fit', { cookie });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { usable: 12, needed: 1000 });
});

test('fitting below the threshold is refused', async (t) => {
  const { port, cookie } = await fitSetup(t, 3, 4);
  const res = await call(port, 'POST', 'api/decks/d1/fit', { cookie, body: { timezone: 'Europe/Lisbon' } });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'not-enough-answers');
});

test('fitting a deck you cannot study is refused', async (t) => {
  const { port, invite } = await fitSetup(t, 3, 4);
  const ben = (await signUp(port, invite)).cookie;
  assert.equal((await call(port, 'GET', 'api/decks/d1/fit', { cookie: ben })).status, 404);
  assert.equal((await call(port, 'POST', 'api/decks/d1/fit', { cookie: ben, body: { timezone: 'UTC' } })).status, 404);
  assert.equal((await call(port, 'GET', 'api/decks/nope/fit', { cookie: ben })).status, 404);
});

test('a fit request with bad input is refused', async (t) => {
  const { port, cookie } = await fitSetup(t, 3, 4);
  for (const body of [{}, { timezone: 7 }, { timezone: 'x'.repeat(65) }, { timezone: 'UTC', current6: [1, 2] }, { timezone: 'UTC', current7: Array(34).fill('x') }]) {
    const res = await call(port, 'POST', 'api/decks/d1/fit', { cookie, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.json.error, 'bad-request');
  }
});

test('a fit returns weights for both models', async (t) => {
  const { port, cookie, db } = await fitSetup(t, 250, 6);
  const before = db.prepare('SELECT data FROM decks WHERE id = ?').get('d1').data;
  const res = await call(port, 'POST', 'api/decks/d1/fit', { cookie, body: { timezone: 'Europe/Lisbon' } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.usable, 1500);
  for (const [model, length] of [['fsrs6', 21], ['fsrs7', 34]]) {
    assert.equal(typeof res.json[model].kept, 'boolean');
    if (res.json[model].kept) assert.equal(res.json[model].params.length, length);
  }
  assert.equal(db.prepare('SELECT data FROM decks WHERE id = ?').get('d1').data, before);
});

test('the server answers other requests while a fit runs', async (t) => {
  const { port, cookie } = await fitSetup(t, 250, 6);
  const order = [];
  const fit = call(port, 'POST', 'api/decks/d1/fit', { cookie, body: { timezone: 'Europe/Lisbon' } }).then((r) => order.push('fit') && r);
  const me = call(port, 'GET', 'api/me', { cookie }).then((r) => order.push('me') && r);
  const [fitRes, meRes] = await Promise.all([fit, me]);
  assert.equal(fitRes.status, 200);
  assert.equal(meRes.status, 200);
  assert.deepEqual(order, ['me', 'fit']);
});

test('one person runs one fit at a time', async (t) => {
  const { port, cookie } = await fitSetup(t, 250, 6);
  const body = { timezone: 'Europe/Lisbon' };
  const results = await Promise.all([1, 2].map(() => call(port, 'POST', 'api/decks/d1/fit', { cookie, body })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 429]);
  assert.equal(results.find((r) => r.status === 429).json.error, 'fit-running');
});

test('fits from different people run one after another', async (t) => {
  const s = await fitSetup(t, 250, 6);
  const cookies = [s.cookie];
  for (const name of ['bea', 'cid']) {
    const user = await createUser(s.db, { username: name, name, password: `${name}-password` }, NOW);
    s.db.prepare('INSERT INTO assignments (deck_id, user_id, active, assigned) VALUES (?, ?, 1, ?)').run('d1', user.id, NOW);
    const reviews = s.db.prepare('SELECT data FROM reviews').all().map((r) => JSON.parse(r.data)).map((r) => ({ ...r, id: `${name}-${r.id}` }));
    assert.deepEqual(applyChanges(s.db, user.id, { reviews }, NOW), { rejected: [] });
    cookies.push((await logIn(s.port, name, `${name}-password`)).cookie);
  }
  fitLoad().most = 0;
  const results = await Promise.all(cookies.map((cookie) => call(s.port, 'POST', 'api/decks/d1/fit', { cookie, body: { timezone: 'Europe/Lisbon' } })));
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
  assert.equal(fitLoad().most, 1);
});

const SUB = { endpoint: 'https://push.example/abc', keys: { p256dh: 'BKey', auth: 'authsecret' } };
const REMINDER = { minute: 1140, followup: true, tz: 'Europe/London', lang: 'en' };

test('a bad subscription leaves the reminder settings unsaved', async (t) => {
  const { port, invite } = await start(t, { pushSend: async () => 201 });
  const { cookie } = await signUp(port, invite);
  const bad = await call(port, 'PUT', 'api/reminders', { cookie, body: { ...REMINDER, subscription: { ...SUB, endpoint: 'http://push.example/abc' } } });
  assert.equal(bad.status, 400);
  assert.equal((await call(port, 'GET', 'api/reminders', { cookie })).json.settings, null);
});

test('reminder settings, devices and the test notification', async (t) => {
  const sent = [];
  const { port, db, invite } = await start(t, { pushSend: async (sub, payload) => { sent.push({ sub, payload }); return 201; } });
  const { cookie, json: { user } } = await signUp(port, invite);
  const url = `api/reminders?endpoint=${encodeURIComponent(SUB.endpoint)}`;

  const empty = await call(port, 'GET', url, { cookie });
  assert.equal(empty.status, 200);
  assert.equal(empty.json.settings, null);
  assert.match(empty.json.publicKey, /^[A-Za-z0-9_-]{87}$/);
  assert.equal(empty.json.subscribed, false);

  const saved = await call(port, 'PUT', 'api/reminders', { cookie, body: { ...REMINDER, subscription: SUB } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json, { settings: REMINDER, subscribed: true });
  assert.equal((await call(port, 'GET', url, { cookie })).json.subscribed, true);
  assert.equal((await call(port, 'GET', 'api/reminders', { cookie })).json.subscribed, false);

  const bad = await call(port, 'PUT', 'api/reminders', { cookie, body: { ...REMINDER, tz: 'Nowhere/Land' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, 'bad-request');

  const test = await call(port, 'POST', 'api/reminders/test', { cookie, body: { endpoint: SUB.endpoint } });
  assert.equal(test.status, 204);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.body, 'Reminders are working.');
  assert.equal(sent[0].sub.endpoint, SUB.endpoint);
  assert.equal((await call(port, 'POST', 'api/reminders/test', { cookie, body: { endpoint: 'https://push.example/other' } })).status, 404);
  assert.equal(sent.length, 1);

  assert.equal((await call(port, 'DELETE', 'api/reminders/device', { cookie, body: { endpoint: SUB.endpoint } })).status, 204);
  assert.equal((await call(port, 'GET', url, { cookie })).json.subscribed, false);
  assert.equal(subscribed(db, user.id, SUB.endpoint), false);
});

test('logging out removes the sent endpoint', async (t) => {
  const { port, db, invite } = await start(t, { pushSend: async () => 201 });
  const { cookie, json: { user } } = await signUp(port, invite);
  await call(port, 'PUT', 'api/reminders', { cookie, body: { ...REMINDER, subscription: SUB } });
  assert.equal(subscribed(db, user.id, SUB.endpoint), true);
  assert.equal((await call(port, 'POST', 'api/logout', { cookie, body: { endpoint: SUB.endpoint } })).status, 204);
  assert.equal(subscribed(db, user.id, SUB.endpoint), false);
  assert.equal((await call(port, 'GET', 'api/me', { cookie })).status, 401);
});

test('the reminder routes need a session', async (t) => {
  const { port } = await start(t);
  const body = { endpoint: SUB.endpoint };
  assert.equal((await call(port, 'GET', 'api/reminders')).status, 401);
  assert.equal((await call(port, 'PUT', 'api/reminders', { body: REMINDER })).status, 401);
  assert.equal((await call(port, 'DELETE', 'api/reminders/device', { body })).status, 401);
  assert.equal((await call(port, 'POST', 'api/reminders/test', { body })).status, 401);
});

test('the service worker is served and always rechecked', async (t) => {
  const { port } = await start(t);
  const res = await call(port, 'GET', 'sw.js');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /^text\/javascript/);
  assert.equal(res.headers['cache-control'], 'no-cache');
});

test('the test notification reports what the push service said', async (t) => {
  let status = 410;
  const { port, db, invite } = await start(t, { pushSend: async () => status });
  const { cookie, json: { user } } = await signUp(port, invite);
  const send = () => call(port, 'POST', 'api/reminders/test', { cookie, body: { endpoint: SUB.endpoint } });
  await call(port, 'PUT', 'api/reminders', { cookie, body: { ...REMINDER, subscription: SUB } });
  assert.equal((await send()).status, 404);
  assert.equal(subscribed(db, user.id, SUB.endpoint), false);

  await call(port, 'PUT', 'api/reminders', { cookie, body: { ...REMINDER, subscription: SUB } });
  status = 500;
  const failed = await send();
  assert.equal(failed.status, 502);
  assert.equal(failed.json.error, 'push-failed');
  assert.equal(subscribed(db, user.id, SUB.endpoint), true);
});

test('on a shared phone, the earlier person logging out leaves the new owner subscribed', async (t) => {
  const { port, db, invite } = await start(t, { pushSend: async () => 201 });
  const a = await signUp(port, invite, 'ann');
  const b = await signUp(port, invite, 'ben');
  await call(port, 'PUT', 'api/reminders', { cookie: a.cookie, body: { ...REMINDER, subscription: SUB } });
  await call(port, 'PUT', 'api/reminders', { cookie: b.cookie, body: { ...REMINDER, subscription: SUB } });
  await call(port, 'POST', 'api/logout', { cookie: a.cookie, body: { endpoint: SUB.endpoint } });
  assert.equal(subscribed(db, b.json.user.id, SUB.endpoint), true);
  assert.equal(subscribed(db, a.json.user.id, SUB.endpoint), false);
});

test('api/app-files lists the app\'s files and a version', async (t) => {
  const { port } = await start(t);
  const res = await call(port, 'GET', 'api/app-files');
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-cache');
  assert.match(res.json.version, /^[0-9a-f]{12}$/);
  const files = res.json.files;
  for (const name of ['', 'index.html', 'manifest.webmanifest', 'js/app.js', 'vendor/katex/katex.min.js']) {
    assert.ok(files.includes(name), `lists ${JSON.stringify(name)}`);
  }
  assert.ok(!files.includes('sw.js'));
  assert.ok(!files.some((name) => name.startsWith('data/') || name.startsWith('/')));
});

test('the app-files version changes when an app file changes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'recall-root-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'js'));
  await mkdir(join(root, 'data'));
  await writeFile(join(root, 'index.html'), '<html>');
  await writeFile(join(root, 'sw.js'), 'x');
  await writeFile(join(root, 'js', 'a.js'), 'one');
  await writeFile(join(root, 'js', '.hidden'), 'h');
  await writeFile(join(root, 'data', 'secret.db'), 's');
  const { port } = await start(t, { root });
  const first = await call(port, 'GET', 'api/app-files');
  assert.deepEqual(first.json.files, ['', 'index.html', 'js/a.js']);
  const again = await call(port, 'GET', 'api/app-files');
  assert.equal(again.json.version, first.json.version);
  await writeFile(join(root, 'js', 'a.js'), 'changed!');
  const second = await call(port, 'GET', 'api/app-files');
  assert.notEqual(second.json.version, first.json.version);
});
