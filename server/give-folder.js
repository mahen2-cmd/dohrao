// Giving a whole folder: every deck in it, at any depth, with the folders themselves made on the
// other person's home page. Folders are each person's own settings, so what they get is a copy:
// they can rename, move or delete the folders, and the owner's later changes to theirs stay theirs.
import { giveTo, ownerOrder } from './admin.js';

const parse = (text) => (text ? JSON.parse(text) : {});
const listOf = (settings) =>
  Array.isArray(settings.folders) ? settings.folders.filter((f) => f && typeof f.id === 'string' && typeof f.name === 'string') : [];

const settingsOf = (db, userId) => parse(db.prepare('SELECT settings FROM user_state WHERE user_id = ?').get(userId)?.settings);
const prefsOf = (db, userId, deckId) =>
  parse(db.prepare('SELECT data FROM deck_prefs WHERE user_id = ? AND deck_id = ?').get(userId, deckId)?.data);

function saveSettings(db, userId, settings) {
  db.prepare(`INSERT INTO user_state (user_id, daily, log, settings, saved_at) VALUES (?, '{}', '{}', ?, 0)
    ON CONFLICT (user_id) DO UPDATE SET settings = excluded.settings`).run(userId, JSON.stringify(settings));
}

function savePrefs(db, userId, deckId, prefs) {
  db.prepare(`INSERT INTO deck_prefs (user_id, deck_id, data) VALUES (?, ?, ?)
    ON CONFLICT (user_id, deck_id) DO UPDATE SET data = excluded.data`).run(userId, deckId, JSON.stringify(prefs));
}

/**
 * The owner's folder `folderId` with the folders inside it, each after the one it sits in, and
 * the owner's own decks in them, in home page order. Decks the owner hides are left out, as they
 * do not show in the folder, and so are decks someone gave the owner. Null when there is no such folder.
 */
function contents(db, ownerId, folderId) {
  const all = listOf(settingsOf(db, ownerId));
  const root = all.find((f) => f.id === folderId);
  if (!root) return null;
  const folders = [{ id: root.id, name: root.name }];
  const seen = new Set([root.id]);
  for (const { id } of folders) { // grows as it goes; `seen` ends a loop of parents
    for (const f of all) {
      if (f.parent !== id || seen.has(f.id)) continue;
      seen.add(f.id);
      folders.push({ id: f.id, name: f.name, parent: id });
    }
  }
  const place = (d) => d.homeOrder ?? Infinity;
  const decks = db.prepare('SELECT id FROM decks WHERE owner_id = ? ORDER BY rowid').all(ownerId)
    .map(({ id }) => ({ id, ...prefsOf(db, ownerId, id) }))
    .filter((d) => seen.has(d.folder) && !d.hidden)
    .sort((a, b) => (place(a) === place(b) ? 0 : place(a) < place(b) ? -1 : 1))
    .map(({ id, folder }) => ({ id, folder }));
  return { folders, decks };
}

function mustContents(db, ownerId, folderId) {
  const found = contents(db, ownerId, folderId);
  if (!found) throw new Error('no-folder');
  return found;
}

function transaction(db, change) {
  db.exec('BEGIN');
  try {
    const result = change();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** How many decks a folder gives, and for each person how many of them they have and whether they have the folder. */
export function folderRecipients(db, { ownerId, folderId }) {
  const { decks } = mustContents(db, ownerId, folderId);
  const has = db.prepare('SELECT 1 FROM assignments WHERE deck_id = ? AND user_id = ? AND active = 1');
  const people = db.prepare('SELECT id FROM users WHERE id <> ?').all(ownerId).map(({ id }) => ({
    userId: id,
    decks: decks.filter((d) => has.get(d.id, id)).length,
    folder: listOf(settingsOf(db, id)).some((f) => f.id === folderId),
  }));
  return { decks: decks.length, people };
}

/**
 * Give every deck in a folder to people, and make the folders for them, under the same ids so
 * that giving it again adds only what is new. A folder they have already stays as they keep it,
 * and a deck they have already filed stays where it is.
 */
export function giveFolder(db, { ownerId, folderId, userIds }, now) {
  return transaction(db, () => {
    const { folders, decks } = mustContents(db, ownerId, folderId);
    if (!decks.length) throw new Error('empty-folder');
    const orders = new Map(decks.map((d) => [d.id, ownerOrder(db, ownerId, d.id)]));
    for (const userId of new Set(userIds)) {
      if (userId === ownerId) continue;
      const settings = settingsOf(db, userId);
      const theirs = listOf(settings);
      const had = new Set(theirs.map((f) => f.id));
      // Later than any earlier gift, so a device that has not seen this one can be told apart (see keepGivenFolders).
      const given = Math.max(now, (settings.foldersGivenAt ?? 0) + 1);
      const made = folders.filter((f) => !had.has(f.id)).map((f) => ({ ...f, given }));
      const list = [...theirs, ...made];
      if (made.length) saveSettings(db, userId, { ...settings, folders: list, foldersGivenAt: given });
      const ids = new Set(list.map((f) => f.id));
      decks.forEach((d, i) => {
        giveTo(db, ownerId, d.id, userId, orders.get(d.id), now);
        const prefs = prefsOf(db, userId, d.id);
        if (!ids.has(prefs.folder)) savePrefs(db, userId, d.id, { ...prefs, folder: d.folder, homeOrder: i });
      });
    }
    return { decks: decks.length };
  });
}

/**
 * Take every deck in a folder back from people, whichever way they got it. Their progress stays.
 * The folders made for them go too, except any that still hold something else.
 */
export function takeFolderBack(db, { ownerId, folderId, userIds }) {
  return transaction(db, () => {
    const { folders, decks } = mustContents(db, ownerId, folderId);
    const off = db.prepare('UPDATE assignments SET active = 0 WHERE deck_id = ? AND user_id = ?');
    const visible = db.prepare(`SELECT id FROM decks WHERE owner_id = ?
      UNION SELECT deck_id FROM assignments WHERE user_id = ? AND active = 1`);
    for (const userId of new Set(userIds)) {
      if (userId === ownerId) continue;
      for (const d of decks) off.run(d.id, userId);
      const settings = settingsOf(db, userId);
      const inUse = new Set(visible.all(userId, userId).map((d) => prefsOf(db, userId, d.id).folder));
      let list = listOf(settings);
      const before = list.length;
      // Inner folders first, so one left with nothing in it goes as well.
      for (const { id } of [...folders].reverse()) {
        const mine = list.find((f) => f.id === id);
        if (mine?.given && !inUse.has(id) && !list.some((f) => f.parent === id)) list = list.filter((f) => f !== mine);
      }
      if (list.length < before) saveSettings(db, userId, { ...settings, folders: list });
    }
    return { decks: decks.length };
  });
}
