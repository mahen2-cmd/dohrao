// Makes a new deck from a course folder: course.json (the deck's name, languages, groups, topics
// and units) and one <topic>.csv per topic, each row a front and a back. The owner's cards start in the reserve in
// the course's order; nobody else gets the deck until it is given to them.
// Run it with: node scripts/make-course.js --data <dir> --username <admin> --course courses/portuguese-b1
//   [--skip-known "Português A1"]... [--name "<name>"] [--dry-run]
// --skip-known leaves out cards whose answer is already in that deck; it can be given several times.
// It saves a copy of the database in <dir>/backups first (not on a dry run).

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

import { openDb } from '../server/db.js';
import { newSchedule } from '../js/fsrs.js';
import { normaliseAnswer } from '../js/typing.js';
import { portugueseSide } from '../js/urdu.js';
import { backupBefore, findDeck, parseCsv } from './assign-topics.js';

/** Several lists merged so that each is spread evenly over the whole, keeping its own order. */
export function interleave(lists) {
  return lists
    .flatMap((list, l) => list.map((item, i) => ({ item, at: (i + 0.5) / list.length, l })))
    .sort((a, b) => a.at - b.at || a.l - b.l)
    .map(({ item }) => item);
}

/**
 * Read a course folder. Returns { name, frontLang, backLang, groups, cards }, the cards as
 * { topic, front, back } in study order: unit by unit, with each unit's topics mixed together.
 * Throws when a topic has no file or no unit, or a file has no topic.
 */
export function readCourse(dir) {
  const { units, ...course } = JSON.parse(readFileSync(join(dir, 'course.json'), 'utf8'));
  const files = new Map(readdirSync(dir).filter((name) => name.endsWith('.csv'))
    .map((name) => [name.slice(0, -'.csv'.length), parseCsv(readFileSync(join(dir, name), 'utf8'))]));
  const topics = course.groups.flatMap((g) => Object.keys(g.topics));
  const extra = [...files.keys()].filter((key) => !topics.includes(key));
  if (extra.length) throw new Error(`Files with no topic in course.json: ${extra.join(', ')}`);
  const inUnits = units.flat();
  const wrong = [
    ...topics.filter((key) => !files.has(key) || inUnits.filter((k) => k === key).length !== 1),
    ...inUnits.filter((key) => !topics.includes(key)),
  ];
  if (wrong.length) throw new Error(`Each topic needs one file and one place in the units: ${wrong.join(', ')}`);
  const cards = units.flatMap((unit) =>
    interleave(unit.map((topic) => files.get(topic).map(([front, back]) => ({ topic, front, back })))));
  return { ...course, cards };
}

/** The answers already in the owner's deck, as the typing check compares them. */
function answersIn(db, ownerUsername, deckName) {
  const row = findDeck(db, ownerUsername, deckName);
  const deck = JSON.parse(row.data);
  return db.prepare('SELECT data FROM cards WHERE deck_id = ? AND owner_id IS NULL').all(row.id)
    .map((c) => JSON.parse(c.data))
    .map((card) => normaliseAnswer(card[portugueseSide(card, deck)]));
}

/**
 * Make the course's deck for the owner, without the cards whose answer is in a `skipKnown` deck.
 * Returns { deckId, cards, skipped }; deckId is null on a dry run. Throws if `name` already exists.
 */
export function makeCourse(db, { ownerUsername, course, name = course.name, skipKnown = [], now = Date.now(), dryRun = false }) {
  const user = db.prepare('SELECT id FROM users WHERE username = ?').get(ownerUsername);
  if (!user) throw new Error(`No user named ${ownerUsername}`);
  const taken = db.prepare('SELECT data FROM decks WHERE owner_id = ?').all(user.id).some((d) => JSON.parse(d.data).name === name);
  if (taken) throw new Error(`A deck named "${name}" already exists`);
  const known = new Set(skipKnown.flatMap((deckName) => answersIn(db, ownerUsername, deckName)));
  const cards = course.cards.filter((c) => !known.has(normaliseAnswer(c.back)));
  const skipped = course.cards.length - cards.length;
  if (dryRun) return { deckId: null, cards: cards.length, skipped };

  const groups = [];
  const topics = [];
  for (const { group, topics: names } of course.groups) {
    const groupId = randomUUID();
    groups.push({ id: groupId, name: group });
    for (const [key, topic] of Object.entries(names)) topics.push({ id: randomUUID(), key, name: topic, groupId, by: 'admin' });
  }
  const topicIds = new Map(topics.map((t) => [t.key, t.id]));
  const deckId = randomUUID();
  const deck = { name, created: now, frontLang: course.frontLang, backLang: course.backLang, groups, topics, topicsAt: now };
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO decks (id, owner_id, data) VALUES (?, ?, ?)').run(deckId, user.id, JSON.stringify(deck));
    const addCard = db.prepare('INSERT INTO cards (id, deck_id, data) VALUES (?, ?, ?)');
    const addProgress = db.prepare('INSERT INTO progress (user_id, card_id, data) VALUES (?, ?, ?)');
    cards.forEach(({ topic, front, back }, order) => {
      const id = randomUUID();
      // A millisecond apart, so copies of the deck (copy-deck.js) keep this order.
      const created = now + order;
      addCard.run(id, deckId, JSON.stringify({ front, back, created, updated: created, topic: topicIds.get(topic), topicBy: 'file', topicAt: now }));
      addProgress.run(user.id, id, JSON.stringify({ ...newSchedule(created), reserved: true, order }));
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { deckId, cards: cards.length, skipped };
}

/** Every value given for a flag, in order. */
const options = (args, flag) => args.flatMap((arg, i) => (arg === flag && args[i + 1] !== undefined ? [args[i + 1]] : []));

function main(args) {
  const [dataDir] = options(args, '--data');
  const [username] = options(args, '--username');
  const [courseDir] = options(args, '--course');
  const skipKnown = options(args, '--skip-known');
  if (!dataDir || !username || !courseDir) {
    console.error('Usage: node scripts/make-course.js --data <dir> --username <admin> --course courses/portuguese-b1 [--skip-known "<deck>"]... [--name "<name>"] [--dry-run]');
    return 2;
  }
  const dbFile = join(resolve(dataDir), 'recall.db');
  if (!existsSync(dbFile)) { console.error(`No database at ${dbFile}`); return 1; }
  let db;
  try {
    const course = readCourse(resolve(courseDir));
    const [name = course.name] = options(args, '--name');
    db = openDb(dbFile);
    const make = (dryRun) => makeCourse(db, { ownerUsername: username, course, name, skipKnown, dryRun });
    const planned = make(true); // a typo or a second run fails here, before a backup is written
    const known = skipKnown.length ? `, leaving out ${planned.skipped} already in ${skipKnown.map((d) => `"${d}"`).join(' and ')}` : '';
    if (args.includes('--dry-run')) {
      console.log(`Dry run. Would make "${name}" with ${planned.cards} cards${known}.`);
      return 0;
    }
    console.log(`Backup: ${backupBefore(db, resolve(dataDir), new Date(), 'course')}`);
    const { deckId, cards } = make(false);
    console.log(`Made "${name}" with ${cards} cards${known} (deck ${deckId}).`);
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  } finally {
    db?.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
