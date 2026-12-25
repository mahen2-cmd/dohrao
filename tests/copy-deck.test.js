import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';
import { CARD_CONTENT } from '../server/fields.js';
import { State } from '../js/fsrs.js';
import { copyDeck } from '../scripts/copy-deck.js';
import { needsUrdu, portugueseSide } from '../js/urdu.js';

const NOW = 1_800_000_000_000;
const NAME = 'Português A1 – Writing';

async function setup(db = openDb(':memory:')) {
  const admin = await createUser(db, { username: 'admin', name: 'Admin', password: 'password-1', role: 'admin' }, NOW);
  const ben = await createUser(db, { username: 'ben', name: 'Ben', password: 'password-2' }, NOW);
  const deck = {
    name: 'Português A1', created: 5, frontLang: 'en-US', backLang: 'pt-PT', saveAudio: true, urdu: true,
    groups: [{ id: 'g1', name: 'Basics' }], topics: [{ id: 't1', name: 'Greetings', groupId: 'g1', by: 'admin' }],
    topicsAt: 9, deletedTopicIds: ['t0'], ankiId: 77,
  };
  db.prepare('INSERT INTO decks (id, owner_id, data) VALUES (?, ?, ?)').run('src', admin.id, JSON.stringify(deck));
  // Inserted out of creation order, to show the copy follows `created`.
  const cards = [
    { front: 'Goodbye', back: 'Adeus.', created: 30, updated: 31, topic: 't1', topicBy: 'file', topicAt: 9, ankiId: 3 },
    { front: 'Hello', back: 'Olá.', created: 10, updated: 11, urdu: 'سلام', urduRoman: 'salaam', urduOf: 'Olá.', urduBy: 'google', urduAt: 12 },
    { front: 'Good morning', back: 'Bom dia.', created: 20, updated: 21 },
  ];
  cards.forEach((c, i) => db.prepare('INSERT INTO cards (id, deck_id, data) VALUES (?, ?, ?)').run(`s${i}`, 'src', JSON.stringify(c)));
  for (const user of [admin, ben]) {
    for (const id of ['s0', 's1']) db.prepare('INSERT INTO progress (user_id, card_id, data) VALUES (?, ?, ?)').run(user.id, id, JSON.stringify({ state: 2, reps: 3 }));
  }
  return { db, admin, ben, cards };
}

const run = (db, extra = {}) => copyDeck(db, { ownerUsername: 'admin', sourceName: 'Português A1', name: NAME, writing: true, now: NOW, ...extra });
const rows = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
const pick = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => keys.includes(k)));

test('copies the deck as a writing deck', async () => {
  const { db, admin } = await setup();
  const { deckId, cards } = run(db);
  assert.equal(cards, 3);
  const row = db.prepare('SELECT owner_id, data FROM decks WHERE id = ?').get(deckId);
  assert.equal(row.owner_id, admin.id);
  assert.deepEqual(JSON.parse(row.data), {
    name: NAME, created: NOW, writing: true, frontLang: 'en-US', backLang: 'pt-PT', saveAudio: true, urdu: true,
    groups: [{ id: 'g1', name: 'Basics' }], topics: [{ id: 't1', name: 'Greetings', groupId: 'g1', by: 'admin' }],
  });
});

test("copies every card's content under new ids", async () => {
  const { db, cards: source } = await setup();
  const { deckId } = run(db);
  const copies = db.prepare('SELECT id, data FROM cards WHERE deck_id = ?').all(deckId);
  assert.equal(copies.length, 3);
  for (const c of copies) assert.ok(!c.id.startsWith('s'));
  const content = (c) => {
    const kept = pick(c, CARD_CONTENT);
    delete kept.ankiId;
    return kept;
  };
  const byCreated = (list) => [...list].sort((a, b) => a.created - b.created);
  assert.deepEqual(byCreated(copies.map((c) => JSON.parse(c.data))), byCreated(source.map(content)));
});

test("puts the owner's copies in the reserve in the original order", async () => {
  const { db, admin } = await setup();
  const { deckId } = run(db);
  const progress = db.prepare(`
    SELECT p.user_id, p.data AS progress, c.data AS card FROM progress p JOIN cards c ON c.id = p.card_id
    WHERE c.deck_id = ?`).all(deckId);
  assert.equal(progress.length, 3);
  for (const p of progress) assert.equal(p.user_id, admin.id);
  const ordered = progress.map((p) => ({ ...JSON.parse(p.progress), front: JSON.parse(p.card).front })).sort((a, b) => a.order - b.order);
  assert.deepEqual(ordered.map((p) => [p.front, p.order, p.reserved, p.state]), [
    ['Hello', 0, true, State.New], ['Good morning', 1, true, State.New], ['Goodbye', 2, true, State.New],
  ]);
  assert.equal(rows(db, 'assignments').length, 0);
});

test('leaves the source untouched', async () => {
  const { db } = await setup();
  const source = () => [
    db.prepare("SELECT * FROM decks WHERE id = 'src'").all(),
    db.prepare("SELECT * FROM cards WHERE deck_id = 'src' ORDER BY rowid").all(),
    db.prepare("SELECT * FROM progress WHERE card_id LIKE 's%' ORDER BY rowid").all(),
  ];
  const before = source();
  run(db);
  assert.deepEqual(source(), before);
});

test('refuses a second copy', async () => {
  const { db } = await setup();
  run(db);
  assert.throws(() => run(db), /already exists/);
});

test('a missing source deck fails clearly', async () => {
  const { db } = await setup();
  assert.throws(() => run(db, { sourceName: 'Portuguese B2' }), /No deck named/);
});

test('dry run writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'writing-'));
  try {
    const db = openDb(join(dir, 'recall.db'));
    await setup(db);
    db.close();
    const cli = spawnSync(process.execPath, ['scripts/copy-deck.js', '--data', dir, '--username', 'admin', '--deck', 'Português A1', '--writing', '--dry-run'], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /Dry run\. Would copy 3 cards into "Português A1 – Writing"/);
    const check = openDb(join(dir, 'recall.db'));
    assert.equal(rows(check, 'decks').length, 1);
    check.close();
    assert.equal(existsSync(join(dir, 'backups')) && readdirSync(join(dir, 'backups')).length > 0, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a real run backs up first, then copies, and a second run is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'writing-'));
  try {
    const db = openDb(join(dir, 'recall.db'));
    await setup(db);
    db.close();
    const cli = () => spawnSync(process.execPath, ['scripts/copy-deck.js', '--data', dir, '--username', 'admin', '--deck', 'Português A1', '--writing'], { encoding: 'utf8' });
    const first = cli();
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Copied 3 cards into "Português A1 – Writing"/);
    assert.equal(readdirSync(join(dir, 'backups')).filter((f) => f.startsWith('recall-before-writing-deck-')).length, 1);
    const second = cli();
    assert.equal(second.status, 1);
    assert.match(second.stderr, /already exists/);
    const check = openDb(join(dir, 'recall.db'));
    assert.equal(rows(check, 'decks').length, 2);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reversed copy swaps each card's sides and the deck's languages", async () => {
  const { db, cards: source } = await setup();
  const { deckId } = run(db, { writing: false, reversed: true, name: 'Português A1 – Reversed' });
  const deck = JSON.parse(db.prepare('SELECT data FROM decks WHERE id = ?').get(deckId).data);
  assert.equal(deck.frontLang, 'pt-PT');
  assert.equal(deck.backLang, 'en-US');
  assert.equal('writing' in deck, false);
  assert.equal(deck.speakDefault, 'front');
  const copies = db.prepare('SELECT data FROM cards WHERE deck_id = ?').all(deckId).map((r) => JSON.parse(r.data));
  for (const s of source) {
    const c = copies.find((x) => x.created === s.created);
    assert.equal(c.front, s.back);
    assert.equal(c.back, s.front);
    assert.equal(portugueseSide(c, deck), 'front');
  }
  const withUrdu = copies.find((c) => c.urdu);
  assert.equal(needsUrdu(withUrdu, deck), false);
});

const cliIn = async (args) => {
  const dir = mkdtempSync(join(tmpdir(), 'copy-'));
  const db = openDb(join(dir, 'recall.db'));
  await setup(db);
  db.close();
  const out = spawnSync(process.execPath, ['scripts/copy-deck.js', '--data', dir, '--username', 'admin', '--deck', 'Português A1', ...args], { encoding: 'utf8' });
  const check = openDb(join(dir, 'recall.db'));
  const decks = rows(check, 'decks').length;
  check.close();
  rmSync(dir, { recursive: true, force: true });
  return { out, decks };
};

test('the CLI needs --writing or --reversed', async () => {
  const { out, decks } = await cliIn([]);
  assert.equal(out.status, 2);
  assert.equal(decks, 1);
});

test('the CLI names a reversed copy', async () => {
  const { out } = await cliIn(['--reversed', '--dry-run']);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Would copy 3 cards into "Português A1 – Reversed"/);
});

test('a listening copy is reversed, and its front is heard, not shown', async () => {
  const { db } = await setup();
  const { deckId } = run(db, { writing: false, listening: true, name: 'Português A1 – Listening' });
  const deck = JSON.parse(db.prepare('SELECT data FROM decks WHERE id = ?').get(deckId).data);
  assert.equal(deck.listening, true);
  assert.equal(deck.speakDefault, 'front');
  assert.deepEqual([deck.frontLang, deck.backLang], ['pt-PT', 'en-US']);
  const cards = db.prepare('SELECT data FROM cards WHERE deck_id = ?').all(deckId).map((r) => JSON.parse(r.data));
  assert.deepEqual(cards.map((c) => [c.front, c.back]), [['Olá.', 'Hello'], ['Bom dia.', 'Good morning'], ['Adeus.', 'Goodbye']]);
});

test('the CLI names a listening copy, and refuses one that is typed', async () => {
  const { out } = await cliIn(['--listening', '--dry-run']);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Would copy 3 cards into "Português A1 – Listening"/);
  assert.equal((await cliIn(['--listening', '--writing', '--dry-run'])).out.status, 2);
});
