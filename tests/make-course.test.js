import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';
import { State } from '../js/fsrs.js';
import { expectedAnswer, checkAnswer, normaliseAnswer } from '../js/typing.js';
import { interleave, makeCourse, readCourse } from '../scripts/make-course.js';
import { copyDeck } from '../scripts/copy-deck.js';

const NOW = 1_800_000_000_000;
const B1 = fileURLToPath(new URL('../courses/portuguese-b1', import.meta.url));
const B2 = fileURLToPath(new URL('../courses/portuguese-b2', import.meta.url));
const C1 = fileURLToPath(new URL('../courses/portuguese-c1', import.meta.url));
const GERMAN = ['a1', 'a2', 'b1', 'b2', 'c1'].map((level) => fileURLToPath(new URL(`../courses/german-${level}`, import.meta.url)));

async function setup() {
  const db = openDb(':memory:');
  const admin = await createUser(db, { username: 'admin', name: 'Admin', password: 'password-1', role: 'admin' }, NOW);
  return { db, admin };
}
const make = (db, extra = {}) => makeCourse(db, { ownerUsername: 'admin', course: readCourse(B1), now: NOW, ...extra });

const studyOrder = (db, deckId) =>
  db.prepare('SELECT c.data AS card, p.data AS progress FROM cards c JOIN progress p ON p.card_id = c.id WHERE c.deck_id = ?').all(deckId)
    .map((r) => ({ ...JSON.parse(r.card), ...JSON.parse(r.progress) }))
    .sort((a, b) => a.order - b.order);

test('interleave spreads each list over the whole and keeps its order', () => {
  assert.deepEqual(interleave([[1, 2, 3, 4], ['a', 'b']]), [1, 'a', 2, 3, 'b', 4]);
});

// The letters an answer may hold in each language, with digits and spaces: nothing the check would insist on.
const TYPED = { 'pt-PT': /^[a-záàâãçéêíóôõúü0-9 ]+$/, 'de-DE': /^[a-zäöüßéèàêç ]+$/ };

for (const dir of [B1, B2, C1, ...GERMAN]) {
  test(`every ${readCourse(dir).name} card is unique on both sides and can be typed`, () => {
    const { cards, frontLang, backLang } = readCourse(dir);
    const deck = { frontLang, backLang };
    const fronts = new Set();
    const answers = new Set();
    for (const card of cards) {
      const { front, back } = card;
      const front_ = front.toLowerCase();
      const answer = normaliseAnswer(back);
      assert.ok(!fronts.has(front_), `front twice: ${front}`);
      assert.ok(!answers.has(answer), `answer twice: ${back}`);
      fronts.add(front_);
      answers.add(answer);
      assert.equal(front, front.trim());
      assert.equal(back, back.trim());
      assert.match(answer, TYPED[backLang], back);
      const expected = expectedAnswer(card, deck);
      assert.ok(expected && checkAnswer(back, expected), back);
    }
  });
}

test('a course repeats no answer or front from the levels before it', () => {
  for (const levels of [[B1, B2, C1], GERMAN]) {
    const answers = new Set();
    const fronts = new Set();
    for (const dir of levels) {
      const { cards } = readCourse(dir);
      const repeats = cards.filter((c) => answers.has(normaliseAnswer(c.back)) || fronts.has(c.front.toLowerCase()));
      assert.deepEqual(repeats, [], dir);
      for (const c of cards) {
        answers.add(normaliseAnswer(c.back));
        fronts.add(c.front.toLowerCase());
      }
    }
  }
});

test('the German courses are read in German and make a deck that is typed in German', async () => {
  const { db } = await setup();
  for (const dir of GERMAN) {
    const course = readCourse(dir);
    assert.deepEqual([course.frontLang, course.backLang], ['en-US', 'de-DE'], dir);
  }
  const { deckId } = make(db, { course: readCourse(GERMAN[0]) });
  const { deckId: copyId } = copyDeck(db, { ownerUsername: 'admin', sourceName: 'Deutsch A1', writing: true, now: NOW + 1 });
  assert.notEqual(copyId, deckId);
  const deck = JSON.parse(db.prepare('SELECT data FROM decks WHERE id = ?').get(copyId).data);
  const card = JSON.parse(db.prepare('SELECT data FROM cards WHERE deck_id = ? LIMIT 1').get(copyId).data);
  assert.equal(expectedAnswer(card, deck).shown, card.back);
});

test('makes the deck with topics, and every card in the owner’s reserve', async () => {
  const { db, admin } = await setup();
  const course = readCourse(B1);
  const { deckId, cards } = make(db);
  assert.equal(cards, course.cards.length);
  const row = db.prepare('SELECT owner_id, data FROM decks WHERE id = ?').get(deckId);
  const deck = JSON.parse(row.data);
  assert.equal(row.owner_id, admin.id);
  assert.equal(deck.name, 'Português B1');
  assert.equal(deck.backLang, 'pt-PT');
  const keyOf = new Map(deck.topics.map((t) => [t.id, t.key]));
  const made = studyOrder(db, deckId);
  assert.deepEqual(made.map((c) => [keyOf.get(c.topic), c.front, c.back]), course.cards.map((c) => [c.topic, c.front, c.back]));
  assert.ok(made.every((c) => c.reserved && c.state === State.New));
  assert.equal(db.prepare('SELECT count(*) AS n FROM assignments').get().n, 0);
});

test('leaves out answers already in the decks named', async () => {
  const { db, admin } = await setup();
  const [first, second] = readCourse(B1).cards;
  db.prepare('INSERT INTO decks (id, owner_id, data) VALUES (?, ?, ?)').run('a2', admin.id, JSON.stringify({ name: 'Português A2', frontLang: 'en-US', backLang: 'pt-PT' }));
  db.prepare('INSERT INTO cards (id, deck_id, data) VALUES (?, ?, ?)').run('k', 'a2', JSON.stringify({ front: 'x', back: first.back.toUpperCase() }));
  const { deckId, skipped } = make(db, { skipKnown: ['Português A2'] });
  assert.equal(skipped, 1);
  assert.equal(studyOrder(db, deckId)[0].back, second.back);
  assert.throws(() => make(db, { name: 'Other', skipKnown: ['Português A9'] }), /No deck named/);
});

test('a dry run writes nothing, and a second deck of the same name is refused', async () => {
  const { db } = await setup();
  assert.equal(make(db, { dryRun: true }).deckId, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM decks').get().n, 0);
  make(db);
  assert.throws(() => make(db), /already exists/);
});

test('its writing and reversed copies keep the course’s order', async () => {
  const { db } = await setup();
  const { deckId } = make(db);
  const source = studyOrder(db, deckId);
  const copy = (name, extra) => studyOrder(db, copyDeck(db, { ownerUsername: 'admin', sourceName: 'Português B1', name, now: NOW, ...extra }).deckId);
  assert.deepEqual(copy('W', { writing: true }).map((c) => c.back), source.map((c) => c.back));
  assert.deepEqual(copy('R', { reversed: true }).map((c) => c.front), source.map((c) => c.back));
});
