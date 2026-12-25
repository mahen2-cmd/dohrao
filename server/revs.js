// Which parts of each person's collection have changed, without reading the cards. Triggers in the
// database put a fresh random mark on a deck when it or its cards change, on a person's side of a
// deck when their progress, settings or access to it do, and on a person when their counts or
// settings do. They run for any write, whichever program makes it. The marks are random, not
// counted, so a database put back from a backup never repeats one for different contents.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const MARK = 'lower(hex(randomblob(8)))';
const deckMark = (id) => `INSERT INTO deck_revs (deck_id, rev) VALUES (${id}, ${MARK}) ON CONFLICT (deck_id) DO UPDATE SET rev = excluded.rev;`;
const sideMark = (user, deck) => `INSERT INTO deck_user_revs (user_id, deck_id, rev) VALUES (${user}, ${deck}, ${MARK}) ON CONFLICT (user_id, deck_id) DO UPDATE SET rev = excluded.rev;`;
// A progress row names its card, not its deck. A card already deleted has marked its deck itself.
const progressMark = (row) => `INSERT INTO deck_user_revs (user_id, deck_id, rev) SELECT ${row}.user_id, deck_id, ${MARK} FROM cards WHERE id = ${row}.card_id ON CONFLICT (user_id, deck_id) DO UPDATE SET rev = excluded.rev;`;
const userMark = (id) => `INSERT INTO user_revs (user_id, rev) VALUES (${id}, ${MARK}) ON CONFLICT (user_id) DO UPDATE SET rev = excluded.rev;`;

const EVENTS = { INSERT: ['NEW'], UPDATE: ['OLD', 'NEW'], DELETE: ['OLD'] };
const triggers = (table, mark) =>
  Object.entries(EVENTS).map(([event, rows]) =>
    `CREATE TRIGGER IF NOT EXISTS ${table}_rev_${event.toLowerCase()} AFTER ${event} ON ${table} BEGIN ${[...new Set(rows.map(mark))].join(' ')} END;`).join('\n');

export const REVS_SCHEMA = `
CREATE TABLE IF NOT EXISTS deck_revs (deck_id TEXT PRIMARY KEY, rev TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deck_user_revs (user_id TEXT NOT NULL, deck_id TEXT NOT NULL, rev TEXT NOT NULL, PRIMARY KEY (user_id, deck_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS user_revs (user_id TEXT PRIMARY KEY, rev TEXT NOT NULL) WITHOUT ROWID;
${triggers('decks', (row) => deckMark(`${row}.id`))}
${triggers('cards', (row) => deckMark(`${row}.deck_id`))}
${triggers('progress', progressMark)}
${triggers('deck_prefs', (row) => sideMark(`${row}.user_id`, `${row}.deck_id`))}
${triggers('assignments', (row) => sideMark(`${row}.user_id`, `${row}.deck_id`))}
${triggers('user_state', (row) => userMark(`${row}.user_id`))}
-- What was there before the marks gets one now, so no part is ever without.
INSERT OR IGNORE INTO deck_revs SELECT id, ${MARK} FROM decks;
INSERT OR IGNORE INTO user_revs SELECT id, ${MARK} FROM users;
`;

// A release that builds the view differently changes every mark, so no device keeps the old view.
const CODE = createHash('sha256');
for (const file of ['./sync.js', './fields.js', '../js/fsrs.js', '../js/urdu.js']) CODE.update(readFileSync(new URL(file, import.meta.url)));
const VERSION = CODE.digest('hex').slice(0, 12);

/**
 * The marks of all `userId` sees: `parts`, one per deck (`{ deckId: mark }`), and `fingerprint`,
 * of those with the person's own state and the voice `engine`. The same fingerprint means the
 * same view, and the same mark the same cards in that deck.
 */
export function marksOf(db, userId, engine) {
  const rows = db.prepare(`
    SELECT d.id, '' AS owner, r.rev AS deck, s.rev AS side FROM decks d
      LEFT JOIN deck_revs r ON r.deck_id = d.id LEFT JOIN deck_user_revs s ON s.deck_id = d.id AND s.user_id = ?1
      WHERE d.owner_id = ?1
    UNION ALL
    SELECT d.id, u.name, r.rev, s.rev FROM assignments a JOIN decks d ON d.id = a.deck_id JOIN users u ON u.id = d.owner_id
      LEFT JOIN deck_revs r ON r.deck_id = d.id LEFT JOIN deck_user_revs s ON s.deck_id = d.id AND s.user_id = ?1
      WHERE a.user_id = ?1 AND a.active = 1 AND d.owner_id <> ?1
    ORDER BY 1`).all(userId);
  const mine = db.prepare('SELECT rev FROM user_revs WHERE user_id = ?').get(userId)?.rev ?? '';
  const hash = createHash('sha256').update(JSON.stringify([VERSION, userId, engine, mine]));
  const parts = {};
  for (const r of rows) {
    parts[r.id] = `${VERSION}.${r.deck ?? ''}.${r.side ?? ''}`;
    hash.update(JSON.stringify([r.id, r.owner, parts[r.id]]));
  }
  return { parts, fingerprint: hash.digest().subarray(0, 16).toString('base64url') };
}
