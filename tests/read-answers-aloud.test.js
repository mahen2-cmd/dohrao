import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';
import { buildView } from '../server/sync.js';
import { readAnswersAloud } from '../scripts/read-answers-aloud.js';

const NOW = 1_700_000_000_000;

/** Ana owns d1 (speak off) and d2 (speak kept in its data); Ben has d1 on Front, Cal on Both, Dan with none saved. */
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'recall-speak-'));
  const file = join(dir, 'recall.db');
  const db = openDb(file);
  const users = {};
  for (const [name, role] of [['ana', 'admin'], ['ben'], ['cal'], ['dan']]) {
    users[name] = await createUser(db, { username: name, name, password: `password-${name}`, role }, NOW);
  }
  const deck = db.prepare('INSERT INTO decks (id, owner_id, data) VALUES (?, ?, ?)');
  deck.run('d1', users.ana.id, JSON.stringify({ name: 'Words', created: NOW }));
  deck.run('d2', users.ana.id, JSON.stringify({ name: 'Old', created: NOW, speak: 'none' }));
  const assign = db.prepare('INSERT INTO assignments (deck_id, user_id, active, assigned) VALUES (?, ?, 1, ?)');
  for (const name of ['ben', 'cal', 'dan']) assign.run('d1', users[name].id, NOW);
  const prefs = db.prepare('INSERT INTO deck_prefs (user_id, deck_id, data) VALUES (?, ?, ?)');
  prefs.run(users.ana.id, 'd1', JSON.stringify({ speak: 'none', newPerDay: 7 }));
  prefs.run(users.ben.id, 'd1', JSON.stringify({ speak: 'front' }));
  prefs.run(users.cal.id, 'd1', JSON.stringify({ speak: 'both' }));
  prefs.run(users.dan.id, 'd1', JSON.stringify({ newPerDay: 3 }));
  return { dir, file, db, users };
}

const prefsOf = (db, userId, deckId) => JSON.parse(db.prepare('SELECT data FROM deck_prefs WHERE user_id = ? AND deck_id = ?').get(userId, deckId).data);

test('Off becomes Back and Front becomes Both, keeping other settings', async () => {
  const { dir, db, users } = await setup();
  try {
    readAnswersAloud(db);
    assert.deepEqual(prefsOf(db, users.ana.id, 'd1'), { speak: 'back', newPerDay: 7 });
    assert.deepEqual(prefsOf(db, users.ben.id, 'd1'), { speak: 'both' });
    assert.deepEqual(prefsOf(db, users.cal.id, 'd1'), { speak: 'both' });
    assert.deepEqual(prefsOf(db, users.dan.id, 'd1'), { newPerDay: 3 });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rewrites the setting kept in deck data', async () => {
  const { dir, db, users } = await setup();
  try {
    readAnswersAloud(db);
    const data = JSON.parse(db.prepare("SELECT data FROM decks WHERE id = 'd2'").get().data);
    assert.equal(data.speak, 'back');
    assert.equal(data.name, 'Old');
    assert.equal(buildView(db, users.ana.id, NOW).decks.find((d) => d.id === 'd2').speak, 'back');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('counts and is idempotent', async () => {
  const { dir, db } = await setup();
  try {
    assert.deepEqual(readAnswersAloud(db), { changed: 2, kept: 2 });
    assert.deepEqual(readAnswersAloud(db), { changed: 0, kept: 4 });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dry run reports the same counts and writes nothing', async () => {
  const { dir, file, db } = await setup();
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const before = readFileSync(file);
    assert.deepEqual(readAnswersAloud(db, { dryRun: true }), { changed: 2, kept: 2 });
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    assert.deepEqual(readFileSync(file), before);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
