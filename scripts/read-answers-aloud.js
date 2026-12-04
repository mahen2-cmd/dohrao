// One-off: makes every deck, for every person, read the answer aloud when it is shown.
// Each person's auto-play setting moves from Off to Back, and from Front to Both sides; Back and
// Both sides stay. All their other settings stay, and each person can turn it off again in
// Deck settings. A missing setting is left missing: the default is now Back.
// Run it with: node scripts/read-answers-aloud.js --data <dir> [--dry-run]
// Stop Recall and back up recall.db first.

import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { openDb } from '../server/db.js';

const NEXT = { none: 'back', front: 'both' };

const parse = (text) => (text ? JSON.parse(text) : {});

/**
 * Switch every saved auto-play setting so it includes the answer. Returns how many settings
 * changed and how many already read the answer or have none saved. With `dryRun`, nothing is
 * written and the counts are what a run would do.
 */
export function readAnswersAloud(db, { dryRun = false } = {}) {
  const putPrefs = db.prepare('UPDATE deck_prefs SET data = ? WHERE user_id = ? AND deck_id = ?');
  const putDeck = db.prepare('UPDATE decks SET data = ? WHERE id = ?');

  let changed = 0;
  let kept = 0;
  db.exec('BEGIN');
  try {
    for (const { user_id: userId, deck_id: deckId, data } of db.prepare('SELECT user_id, deck_id, data FROM deck_prefs').all()) {
      const prefs = parse(data);
      if (!(prefs.speak in NEXT)) {
        kept++;
        continue;
      }
      putPrefs.run(JSON.stringify({ ...prefs, speak: NEXT[prefs.speak] }), userId, deckId);
      changed++;
    }
    // Decks moved from the old JSON file can carry the setting in their shared data,
    // which would show through for anyone without settings of their own.
    for (const { id, data } of db.prepare('SELECT id, data FROM decks').all()) {
      const d = parse(data);
      if (d.speak in NEXT) putDeck.run(JSON.stringify({ ...d, speak: NEXT[d.speak] }), id);
    }
    db.exec(dryRun ? 'ROLLBACK' : 'COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { changed, kept };
}

function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function main(args) {
  const dir = option(args, '--data');
  if (!dir) {
    console.error('Usage: node scripts/read-answers-aloud.js --data <dir> [--dry-run]');
    return 2;
  }
  const dryRun = args.includes('--dry-run');
  const db = openDb(join(resolve(dir), 'recall.db'));
  try {
    const { changed, kept } = readAnswersAloud(db, { dryRun });
    console.log(`${dryRun ? 'Would switch' : 'Switched'} ${changed} deck settings to read the answer aloud (${kept} left as they were).`);
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
