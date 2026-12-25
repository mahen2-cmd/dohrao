import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readAnkiPackage, topicFromTags } from '../anki.js';
import { sideHtml, writeAnkiPackage } from '../ankiexport.js';
import { deckCsv, exportFileName, exportOrder, topicTag } from '../js/exporter.js';
import { newSchedule } from '../js/fsrs.js';
import { parseSpreadsheet, readZip } from '../js/importer.js';
import { createRecallServer } from '../server.js';
import { createSession, createUser } from '../server/auth.js';
import { openDb } from '../server/db.js';
import { applyChanges } from '../server/sync.js';
import { PNG, arrayBuffer } from './zip.js';

const NOW = new Date(2026, 11, 25, 12).getTime();
const IMAGE = `${'a'.repeat(32)}.png`;

const DECK = {
  id: 'd1', name: 'Portuguese: words', created: NOW,
  groups: [{ id: 'g1', name: 'Verbs' }],
  topics: [{ id: 't1', name: 'Simple future', groupId: 'g1' }, { id: 't2', name: 'Food', groupId: null }, { id: 't3', name: 'Past: irregular', groupId: 'g1' }],
};
const cardOf = (id, front, back, over = {}) => ({ id, deckId: 'd1', front, back, created: NOW, updated: NOW, ...newSchedule(NOW), ...over });
const CARDS = [
  cardOf('r2', 'waits second', 'b', { reserved: true, order: 2, created: NOW - 5 }),
  cardOf('r1', 'waits first', 'b', { reserved: true, order: 1 }),
  cardOf('c2', 'bread, "fresh"\nand warm', 'o pão', { topic: 't2', created: NOW + 2 }),
  cardOf('c1', 'I will be', 'serei', { topic: 't1', created: NOW + 1 }),
  cardOf('c3', 'If a < b & c, what is \\( a < c \\)?', `true <b>\n\\[ x\n= 1 \\]\n[image:${IMAGE}]`, { topic: 't3', created: NOW + 3 }),
  cardOf('c4', 'no topic', 'x', { topic: 'deleted', created: NOW + 4 }),
];
const ORDER = ['c1', 'c2', 'c3', 'c4', 'r1', 'r2'];

const write = (cards = CARDS, deck = DECK, readImage = async () => PNG) => writeAnkiPackage(deck, cards, { now: NOW, readImage });
const read = (bytes) => readAnkiPackage(bytes, { now: NOW, saveImage: async () => IMAGE });

test('a topic is written as the tag that makes it again on import', () => {
  const tags = CARDS.map((c) => topicTag(DECK, c));
  assert.deepEqual(tags, ['', '', 'Food', 'Verbs::Simple_future', 'Verbs::Past:_irregular', '']);
  assert.deepEqual(topicFromTags(tags[3]), { group: 'Verbs', name: 'Simple future' });
  assert.deepEqual(topicFromTags(tags[4]), { group: 'Verbs', name: 'Past: irregular' });
  // Colons and spaces that would be read as levels or separate tags.
  const odd = { groups: [{ id: 'g', name: ' Unit 1: ' }], topics: [{ id: 't', name: 'a::b  c', groupId: 'g' }] };
  assert.equal(topicTag(odd, { topic: 't' }), 'Unit_1::a:b_c');
});

test('cards go oldest first, then the reserve in its order', () => {
  assert.deepEqual(exportOrder(CARDS).map((c) => c.id), ORDER);
  const plain = [cardOf('b', 'b', '', { reserved: true, created: 2 }), cardOf('a', 'a', '', { reserved: true, created: 1 })];
  assert.deepEqual(exportOrder(plain).map((c) => c.id), ['a', 'b']);
});

test('a CSV holds every card with its tag, and reads back as it was', async () => {
  const text = deckCsv(DECK, CARDS);
  assert.ok(text.startsWith('\uFEFFFront,Back,Tags\r\n'));
  const rows = await parseSpreadsheet(arrayBuffer(Buffer.from(text)), 'deck.csv');
  const byId = new Map(CARDS.map((c) => [c.id, c]));
  assert.deepEqual(rows.slice(1).map((r) => r.slice(0, 2)), ORDER.map((id) => [byId.get(id).front, byId.get(id).back]));
  assert.deepEqual(rows.slice(1).map((r) => r[2]), ['Verbs::Simple_future', 'Food', 'Verbs::Past:_irregular', '', '', '']);
});

test('an Anki package reads back with its text, maths, picture, topics and order', async () => {
  const result = await read(await write());
  assert.equal(result.decks.length, 1);
  const [deck] = result.decks;
  assert.equal(deck.name, DECK.name);
  assert.deepEqual(deck.custom, []);
  assert.equal(result.missingImages, 0);
  const cards = [...deck.cards].sort((a, b) => a.created - b.created);
  assert.deepEqual(cards.map((c) => c.front), ['I will be', 'bread, "fresh"\nand warm', 'If a < b & c, what is \\(a < c\\)?', 'no topic', 'waits first', 'waits second']);
  assert.equal(cards[2].back, `true <b>\n\\[x = 1\\]\n[image:${IMAGE}]`);
  assert.deepEqual(cards.map((c) => c.tagTopic ?? null), [
    { group: 'Verbs', name: 'Simple future' }, { group: null, name: 'Food' }, { group: 'Verbs', name: 'Past: irregular' }, null, null, null,
  ]);
});

test('a card has the same number in every export, and cards made together have different ones', async () => {
  const ids = async (cards) => (await read(await write(cards))).decks[0].cards.map((c) => c.ankiId).sort();
  assert.deepEqual(await ids(CARDS), await ids([...CARDS].reverse()));
  const [one] = await ids([cardOf('x', 'x', '')]);
  const [two] = await ids([cardOf('y', 'y', '')]);
  assert.notEqual(one, two);
});

test('a picture whose file is gone leaves the rest of the package whole', async () => {
  const bytes = await write(CARDS, DECK, async () => null);
  const files = readZip(arrayBuffer(bytes), 'Anki');
  assert.deepEqual([...files.keys()], ['collection.anki2', 'media']);
  assert.equal((await read(bytes)).decks[0].cards.length, CARDS.length);
});

test('card text cannot add markup of its own', () => {
  assert.equal(sideHtml('<script>x</script>\n[image:../../secret]'), '&lt;script&gt;x&lt;/script&gt;<br>');
});

test('file names leave out what Windows refuses', () => {
  assert.equal(exportFileName('Lec 19/20: "Kalman"?', 'csv'), 'Lec 19 20 Kalman.csv');
  assert.equal(exportFileName('Português B1.', 'apkg'), 'Português B1.apkg');
  assert.equal(exportFileName('///', 'csv'), 'deck.csv');
});

test('the server exports a deck to those who have it, each their own copy', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-export-test-'));
  const db = openDb(join(dataDir, 'recall.db'));
  const people = {};
  for (const username of ['ana', 'ben', 'cyd']) {
    people[username] = await createUser(db, { username, name: username, password: `password-${username}` }, Date.now());
  }
  applyChanges(db, people.ana.id, { decks: [DECK], cards: CARDS }, NOW);
  db.prepare('INSERT INTO assignments (deck_id, user_id, active, assigned) VALUES (?, ?, 1, ?)').run('d1', people.ben.id, NOW);
  // Ben changes one of Ana's cards and adds one of his own.
  applyChanges(db, people.ben.id, { cards: [{ ...CARDS[3], ownBack: 'serei (Ben)' }, cardOf('mine', 'butter', 'a manteiga', { mine: true })] }, NOW);
  await mkdir(join(dataDir, 'media'), { recursive: true });
  await writeFile(join(dataDir, 'media', IMAGE), PNG);
  const server = createRecallServer({ dataDir, tts: { speak: async () => ({}), engine: async () => 'Fake', saved: async () => false } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const get = (username, id = 'd1') =>
    new Promise((resolve, reject) => {
      const headers = username ? { Cookie: `recall_session=${createSession(db, people[username].id, Date.now())}` } : {};
      request({ host: '127.0.0.1', port: server.address().port, path: `/api/decks/${id}/apkg`, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c)).on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      }).on('error', reject).end();
    });
  const backs = async (username) => {
    const { status, body } = await get(username);
    assert.equal(status, 200);
    const result = await read(body);
    assert.equal(result.missingImages, 0);
    return new Map(result.decks[0].cards.map((c) => [c.front, c.back]));
  };
  const ana = await backs('ana');
  assert.equal(ana.size, 6);
  assert.equal(ana.get('I will be'), 'serei');
  const ben = await backs('ben');
  assert.equal(ben.size, 7);
  assert.equal(ben.get('I will be'), 'serei (Ben)');
  assert.equal(ben.get('butter'), 'a manteiga');
  assert.equal((await get('cyd')).status, 404);
  assert.equal((await get('ana', 'nope')).status, 404);
  assert.equal((await get(null)).status, 401);
});
