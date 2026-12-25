import test from 'node:test';
import assert from 'node:assert/strict';

import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';
import { buildView, applyChanges } from '../server/sync.js';
import { newSchedule } from '../js/fsrs.js';

const NOW = 1_700_000_000_000;

const cardOf = (id, over = {}) => ({
  id, deckId: 'd1', front: `front ${id}`, back: `back ${id}`, created: NOW, updated: NOW, ...newSchedule(NOW), ...over,
});

/** Ana owns deck d1 with cards c1 and c2, and has given it to Ben and Cy. */
async function seed() {
  const db = openDb(':memory:');
  const ana = await createUser(db, { username: 'ana', name: 'Ana', password: 'password-ana' }, NOW);
  const ben = await createUser(db, { username: 'ben', name: 'Ben', password: 'password-ben' }, NOW);
  const cy = await createUser(db, { username: 'cyd', name: 'Cy', password: 'password-cyd' }, NOW);
  const deck = { id: 'd1', name: 'Spanish', created: NOW, newPerDay: 20 };
  applyChanges(db, ana.id, { decks: [deck], cards: [cardOf('c1'), cardOf('c2')] }, NOW);
  for (const user of [ben, cy]) {
    db.prepare('INSERT INTO assignments (deck_id, user_id, active, assigned) VALUES (?, ?, 1, ?)').run('d1', user.id, NOW);
  }
  return { db, ana, ben, cy };
}

const cardIn = (db, userId, id) => buildView(db, userId, NOW).cards.find((c) => c.id === id);

test("a recipient's edit to a given card shows only in their own view", async () => {
  const { db, ana, ben, cy } = await seed();
  const c1 = cardIn(db, ben.id, 'c1');
  const edited = { ...c1, front: 'mine', back: 'my back', ownFront: 'mine', ownBack: 'my back' };
  assert.deepEqual(applyChanges(db, ben.id, { cards: [edited] }, NOW), { rejected: [] });

  const benC1 = cardIn(db, ben.id, 'c1');
  assert.equal(benC1.front, 'mine');
  assert.equal(benC1.back, 'my back');
  assert.equal(cardIn(db, ben.id, 'c2').front, 'front c2');
  for (const other of [ana, cy]) {
    const c = cardIn(db, other.id, 'c1');
    assert.equal(c.front, 'front c1');
    assert.equal(c.back, 'back c1');
    assert.equal('ownFront' in c, false);
  }
});

test("the owner's later change reaches a recipient only on the sides they did not change", async () => {
  const { db, ana, ben, cy } = await seed();
  const c1 = cardIn(db, ben.id, 'c1');
  applyChanges(db, ben.id, { cards: [{ ...c1, back: 'my back', ownBack: 'my back' }] }, NOW);

  const anaC1 = cardIn(db, ana.id, 'c1');
  applyChanges(db, ana.id, { cards: [{ ...anaC1, front: 'fixed front', back: 'fixed back' }] }, NOW);

  const benC1 = cardIn(db, ben.id, 'c1');
  assert.equal(benC1.front, 'fixed front');
  assert.equal(benC1.back, 'my back');
  assert.equal(cardIn(db, cy.id, 'c1').back, 'fixed back');
});

test("a recipient's device sending stale card text never makes it theirs", async () => {
  const { db, ana, ben } = await seed();
  const stale = cardIn(db, ben.id, 'c1');
  const anaC1 = cardIn(db, ana.id, 'c1');
  applyChanges(db, ana.id, { cards: [{ ...anaC1, front: 'fixed front' }] }, NOW);
  // Ben answers on a device that has not seen the fix yet.
  assert.deepEqual(applyChanges(db, ben.id, { cards: [{ ...stale, due: NOW + 999 }] }, NOW), { rejected: [] });
  const benC1 = cardIn(db, ben.id, 'c1');
  assert.equal(benC1.front, 'fixed front');
  assert.equal(benC1.due, NOW + 999);
});

test("a recipient's edit survives studying the card afterwards", async () => {
  const { db, ben } = await seed();
  const c1 = cardIn(db, ben.id, 'c1');
  applyChanges(db, ben.id, { cards: [{ ...c1, front: 'mine', ownFront: 'mine' }] }, NOW);
  const after = cardIn(db, ben.id, 'c1');
  applyChanges(db, ben.id, { cards: [{ ...after, due: NOW + 5, reserved: false }] }, NOW);
  assert.equal(cardIn(db, ben.id, 'c1').front, 'mine');
});

test('own sides are held to the side limit, not the 4 KB progress limit', async () => {
  const { db, ben } = await seed();
  const c1 = cardIn(db, ben.id, 'c1');
  const long = 'x'.repeat(10_000);
  assert.deepEqual(applyChanges(db, ben.id, { cards: [{ ...c1, ownBack: long }] }, NOW), { rejected: [] });
  assert.equal(cardIn(db, ben.id, 'c1').back, long);
  assert.deepEqual(applyChanges(db, ben.id, { cards: [{ ...c1, ownBack: 'x'.repeat(20_001) }] }, NOW), { rejected: ['c1'] });
  assert.deepEqual(applyChanges(db, ben.id, { cards: [{ ...c1, ownFront: 42 }] }, NOW), { rejected: ['c1'] });
  assert.equal(cardIn(db, ben.id, 'c1').back, long);
});

test("editing the owner's card and adding cards work side by side in one copy", async () => {
  const { db, ana, ben } = await seed();
  const c1 = cardIn(db, ben.id, 'c1');
  assert.deepEqual(applyChanges(db, ben.id, {
    cards: [{ ...c1, front: 'mine', ownFront: 'mine' }, cardOf('b1', { mine: true, front: 'added' })],
  }, NOW), { rejected: [] });
  // An added card is its adder's own, so its text changes directly.
  applyChanges(db, ben.id, { cards: [{ ...cardIn(db, ben.id, 'b1'), front: 'added again' }] }, NOW);
  assert.equal(cardIn(db, ben.id, 'c1').front, 'mine');
  assert.equal(cardIn(db, ben.id, 'c1').mine, undefined);
  assert.equal(cardIn(db, ben.id, 'b1').front, 'added again');
  assert.deepEqual(buildView(db, ana.id, NOW).cards.map((c) => c.front), ['front c1', 'front c2']);
});
