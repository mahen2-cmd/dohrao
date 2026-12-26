// Admin actions: listing people, and giving decks to them and taking them back.
import { newSchedule } from '../js/fsrs.js';
import { cardStatus, deckProgress } from '../js/progress.js';
import { byReserveOrder } from '../js/queue.js';
import { buildView } from './sync.js';
import { remindersOn } from './reminders.js';
import { FRONTS, switchedFront } from '../js/urdu.js';

const parse = (text) => (text ? JSON.parse(text) : {});

export function listUsers(db) {
  return db.prepare('SELECT id, username, name, role, created FROM users ORDER BY name COLLATE NOCASE, rowid').all();
}

/**
 * Delete a person's account for good, with their decks, the cards they added to given decks, their
 * progress and answers; they are logged out everywhere. False when there is no such account. An
 * admin's account is refused (Error 'admin-account'): their decks are other people's too.
 */
export function deleteUser(db, userId) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const user = db.prepare('SELECT role FROM users WHERE id = ?').get(userId);
    if (user?.role === 'admin') throw new Error('admin-account');
    if (user) {
      const decks = db.prepare('SELECT id FROM decks WHERE owner_id = ?').all(userId);
      // Everything of theirs refers to the user row and goes with it, but the change marks do not.
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      for (const { id } of decks) {
        db.prepare('DELETE FROM deck_revs WHERE deck_id = ?').run(id);
        db.prepare('DELETE FROM deck_user_revs WHERE deck_id = ?').run(id);
      }
      db.prepare('DELETE FROM deck_user_revs WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM user_revs WHERE user_id = ?').run(userId);
    }
    db.exec('COMMIT');
    return Boolean(user);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** The owner's decks with card counts and everyone the deck has been given to. */
export function ownedDecks(db, ownerId) {
  const recipients = db.prepare(`
    SELECT a.user_id, u.name, a.active, a.urdu, a.urdu_at, a.front FROM assignments a JOIN users u ON u.id = a.user_id
    WHERE a.deck_id = ? ORDER BY a.assigned, u.name`);
  const count = db.prepare('SELECT COUNT(*) AS n FROM cards WHERE deck_id = ? AND owner_id IS NULL');
  return db.prepare('SELECT id, data FROM decks WHERE owner_id = ? ORDER BY rowid').all(ownerId).map((d) => ({
    id: d.id,
    name: parse(d.data).name,
    cards: count.get(d.id).n,
    urdu: Boolean(parse(d.data).urdu),
    recipients: recipients.all(d.id).map((r) => ({
      userId: r.user_id, name: r.name, active: r.active === 1, urdu: r.urdu === 1,
      front: r.urdu_at === null ? null : switchedFront(r),
    })),
  }));
}

/** Card ids in the owner's order: studied cards by age, then the reserve as arranged. */
export function ownerOrder(db, ownerId, deckId) {
  const rows = db.prepare(`
    SELECT c.id, c.data, p.data AS progress FROM cards c
    LEFT JOIN progress p ON p.card_id = c.id AND p.user_id = ?
    WHERE c.deck_id = ? AND c.owner_id IS NULL ORDER BY c.rowid`).all(ownerId, deckId)
    .map((r) => ({ id: r.id, created: parse(r.data).created ?? 0, ...parse(r.progress) }));
  const studied = rows.filter((c) => !c.reserved).sort((a, b) => a.created - b.created);
  const reserve = rows.filter((c) => c.reserved).sort(byReserveOrder);
  return [...studied, ...reserve].map((c) => c.id);
}

/** Give one person a deck, inside the caller's transaction; `ids` are its cards in `ownerOrder`. */
export function giveTo(db, ownerId, deckId, userId, ids, now) {
  const row = db.prepare('SELECT active FROM assignments WHERE deck_id = ? AND user_id = ?').get(deckId, userId);
  if (row) {
    db.prepare('UPDATE assignments SET active = 1 WHERE deck_id = ? AND user_id = ?').run(deckId, userId);
    return;
  }
  db.prepare('INSERT INTO assignments (deck_id, user_id, active, assigned) VALUES (?, ?, 1, ?)').run(deckId, userId, now);
  const insert = db.prepare('INSERT OR IGNORE INTO progress (user_id, card_id, data) VALUES (?, ?, ?)');
  ids.forEach((id, i) => insert.run(userId, id, JSON.stringify({ ...newSchedule(now), reserved: true, order: i })));
  const prefs = db.prepare('SELECT data FROM deck_prefs WHERE user_id = ? AND deck_id = ?').get(ownerId, deckId);
  if (prefs) {
    // Whether the owner hides the deck, which folder they keep it in and where it sits there, and what their card
    // fronts show, are their own choices.
    const { hidden, folder, homeOrder, frontShows, frontShowsAt, urduScript, ...copied } = parse(prefs.data);
    db.prepare('INSERT OR IGNORE INTO deck_prefs (user_id, deck_id, data) VALUES (?, ?, ?)').run(userId, deckId, JSON.stringify(copied));
  }
}

/** Give a deck to people. New people get every card on their reserve; returning people keep their progress. */
export function assignDeck(db, { ownerId, deckId, userIds }, now) {
  const own = db.prepare('SELECT 1 FROM decks WHERE id = ? AND owner_id = ?').get(deckId, ownerId);
  if (!own) throw new Error('not-owner');
  db.exec('BEGIN');
  try {
    const ids = ownerOrder(db, ownerId, deckId);
    for (const userId of userIds) {
      if (userId !== ownerId) giveTo(db, ownerId, deckId, userId, ids, now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Take a deck back from people: it disappears for them, their progress stays. */
export function unassignDeck(db, { ownerId, deckId, userIds }) {
  const own = db.prepare('SELECT 1 FROM decks WHERE id = ? AND owner_id = ?').get(deckId, ownerId);
  if (!own) throw new Error('not-owner');
  const off = db.prepare('UPDATE assignments SET active = 0 WHERE deck_id = ? AND user_id = ?');
  db.exec('BEGIN');
  try {
    for (const userId of userIds) off.run(deckId, userId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Set what one person's copy of a deck shows on the front: `front` is 'en', 'ur' or 'both'
 * (`on` is the older form: true for Urdu, false for English). They must have been given it.
 */
export function setUrduSwitch(db, { ownerId, deckId, userId, front, on }, now) {
  const value = front ?? (on ? 'ur' : 'en');
  if (!FRONTS.includes(value)) throw new Error('bad-front');
  const own = db.prepare('SELECT 1 FROM decks WHERE id = ? AND owner_id = ?').get(deckId, ownerId);
  if (!own) throw new Error('not-owner');
  const { changes } = db.prepare('UPDATE assignments SET urdu = ?, front = ?, urdu_at = ? WHERE deck_id = ? AND user_id = ?')
    .run(value === 'en' ? 0 : 1, value, now, deckId, userId);
  if (!changes) throw new Error('not-given');
}

/** One person's decks with how far they have got in each, and their answers per day. */
function progressOf(db, user, now) {
  const view = buildView(db, user.id, now);
  const decks = view.decks.map((d) => ({
    id: d.id,
    name: d.name,
    assigned: d.assigned === true,
    from: d.from ?? null,
    ...deckProgress(view.cards.filter((c) => c.deckId === d.id)),
  }));
  return { view, row: { user: { id: user.id, username: user.username, name: user.name, role: user.role }, reminders: remindersOn(db, user.id), daily: view.daily, log: view.log, decks } };
}

/** Everyone's progress at a glance, for the admin. */
export function peopleProgress(db, now) {
  return listUsers(db).map((user) => progressOf(db, user, now).row);
}

/** One person's progress in full, with every card they have started; null for an unknown user. */
export function personProgress(db, userId, now) {
  const user = listUsers(db).find((u) => u.id === userId);
  if (!user) return null;
  const { view, row } = progressOf(db, user, now);
  const cards = view.cards
    .map((c) => ({ c, status: cardStatus(c) }))
    .filter(({ status }) => status !== 'reserve' && status !== 'waiting')
    .map(({ c, status }) => ({ id: c.id, deckId: c.deckId, front: c.front, back: c.back, status, lapses: c.lapses ?? 0, reps: c.reps ?? 0, due: c.due }));
  return { ...row, cards };
}
