// One-off: copies a deck into a new writing deck, where every answer is typed. The copy has the
// same owner, cards (content only, under new ids), topics and Urdu. The owner's copies start in
// the reserve in the order the cards were made; nobody else gets the deck until it is given to them.
// Run it with: node scripts/make-writing-deck.js --data <dir> --username <admin> --deck "Português A1"
//   [--name "Português A1 – Writing"] [--dry-run]
// It saves a copy of the database in <dir>/backups first (not on a dry run).

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

import { openDb } from '../server/db.js';
import { CARD_CONTENT } from '../server/fields.js';
import { newSchedule } from '../js/fsrs.js';
import { backupBefore, findDeck } from './assign-topics.js';

/** The deck fields the copy keeps; tombstones, Anki ids and topic times start afresh. */
const DECK_COPIED = ['frontLang', 'backLang', 'saveAudio', 'urdu', 'groups', 'topics'];
/** The card fields the copy keeps: its content, without the Anki id. */
const CARD_COPIED = CARD_CONTENT.filter((key) => key !== 'ankiId');

const pick = (obj, keys) => Object.fromEntries(keys.filter((key) => key in obj).map((key) => [key, obj[key]]));

/**
 * Copy the owner's deck `sourceName` into a new writing deck called `name`.
 * Returns { deckId, cards }; deckId is null on a dry run. Throws if `name` already exists.
 */
export function makeWritingDeck(db, { ownerUsername, sourceName, name, now = Date.now(), dryRun = false }) {
  const source = findDeck(db, ownerUsername, sourceName);
  const ownerId = db.prepare('SELECT owner_id FROM decks WHERE id = ?').get(source.id).owner_id;
  const taken = db.prepare('SELECT data FROM decks WHERE owner_id = ?').all(ownerId).some((d) => JSON.parse(d.data).name === name);
  if (taken) throw new Error(`A deck named "${name}" already exists`);
  const cards = db.prepare('SELECT data FROM cards WHERE deck_id = ? ORDER BY rowid').all(source.id)
    .map((row) => pick(JSON.parse(row.data), CARD_COPIED))
    .sort((a, b) => (a.created ?? 0) - (b.created ?? 0));
  if (dryRun) return { deckId: null, cards: cards.length };

  const deckId = randomUUID();
  const deck = { name, created: now, writing: true, ...pick(JSON.parse(source.data), DECK_COPIED) };
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO decks (id, owner_id, data) VALUES (?, ?, ?)').run(deckId, ownerId, JSON.stringify(deck));
    const addCard = db.prepare('INSERT INTO cards (id, deck_id, data) VALUES (?, ?, ?)');
    const addProgress = db.prepare('INSERT INTO progress (user_id, card_id, data) VALUES (?, ?, ?)');
    cards.forEach((card, order) => {
      const id = randomUUID();
      addCard.run(id, deckId, JSON.stringify(card));
      addProgress.run(ownerId, id, JSON.stringify({ ...newSchedule(card.created ?? now), reserved: true, order }));
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { deckId, cards: cards.length };
}

function option(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function main(args) {
  const dataDir = option(args, '--data');
  const username = option(args, '--username');
  const sourceName = option(args, '--deck');
  const dryRun = args.includes('--dry-run');
  if (!dataDir || !username || !sourceName) {
    console.error('Usage: node scripts/make-writing-deck.js --data <dir> --username <admin> --deck "Português A1" [--name "<new name>"] [--dry-run]');
    return 2;
  }
  const name = option(args, '--name') ?? `${sourceName} – Writing`;
  const dbFile = join(resolve(dataDir), 'recall.db');
  if (!existsSync(dbFile)) { console.error(`No database at ${dbFile}`); return 1; }
  let db;
  try {
    db = openDb(dbFile);
    // A typo or a second run fails here, before a backup is written.
    makeWritingDeck(db, { ownerUsername: username, sourceName, name, dryRun: true });
    if (dryRun) {
      const { cards } = makeWritingDeck(db, { ownerUsername: username, sourceName, name, dryRun: true });
      console.log(`Dry run. Would copy ${cards} cards into "${name}".`);
      return 0;
    }
    console.log(`Backup: ${backupBefore(db, resolve(dataDir), new Date(), 'writing-deck')}`);
    const { deckId, cards } = makeWritingDeck(db, { ownerUsername: username, sourceName, name });
    console.log(`Copied ${cards} cards into "${name}" (deck ${deckId}).`);
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  } finally {
    db?.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
