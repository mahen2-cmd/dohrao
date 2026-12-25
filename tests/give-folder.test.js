import test from 'node:test';
import assert from 'node:assert/strict';

import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';
import { buildView, applyChanges } from '../server/sync.js';
import { assignDeck } from '../server/admin.js';
import { folderRecipients, giveFolder, takeFolderBack } from '../server/give-folder.js';
import { newSchedule } from '../js/fsrs.js';

const NOW = 1_700_000_000_000;
const deck = (id, folder, over = {}) => ({ id, name: id, created: NOW, folder, ...over });
const card = (deckId) => ({ id: `c-${deckId}`, deckId, front: 'f', back: 'b', created: NOW, updated: NOW, ...newSchedule(NOW) });
const FOLDERS = [{ id: 'b1', name: 'B1', parent: 'pt' }, { id: 'pt', name: 'Portuguese', parent: 'lang' }, { id: 'lang', name: 'Languages' }, { id: 'phys', name: 'Physics' }];

/** Ana keeps Languages › Portuguese › B1. Portuguese holds two (second first) and one; B1 holds deep; hid is hidden. */
async function seed() {
  const db = openDb(':memory:');
  const make = (name) => createUser(db, { username: name, name, password: `password-${name}` }, NOW);
  const [ana, ben, cal] = [await make('ana'), await make('ben'), await make('cal')];
  const decks = [deck('one', 'pt', { homeOrder: 1 }), deck('two', 'pt', { homeOrder: 0 }), deck('deep', 'b1'), deck('hid', 'pt', { hidden: true }), deck('kin', 'phys')];
  applyChanges(db, ana.id, { decks, cards: decks.map((d) => card(d.id)), settings: { folders: FOLDERS } }, NOW);
  const give = (people, now = NOW, folderId = 'pt') => giveFolder(db, { ownerId: ana.id, folderId, userIds: people.map((p) => p.id) }, now);
  const take = (people) => takeFolderBack(db, { ownerId: ana.id, folderId: 'pt', userIds: people.map((p) => p.id) });
  const view = (who) => buildView(db, who.id, NOW);
  return { db, ana, ben, cal, give, take, view };
}
const filed = (v) => Object.fromEntries(v.decks.map((d) => [d.id, d.folder]));
const tree = (v) => (v.settings.folders ?? []).map(({ id, name, parent }) => [id, name, parent ?? null]);

test('giving a folder gives its decks at every depth, in the same folders and order', async () => {
  const { ana, ben, cal, give, view } = await seed();
  assert.deepEqual(give([ben]), { decks: 3 });
  const v = view(ben);
  assert.deepEqual(filed(v), { one: 'pt', two: 'pt', deep: 'b1' });
  // The folder given comes to the top level; the one it sits in at Ana's is not given.
  assert.deepEqual(tree(v), [['pt', 'Portuguese', null], ['b1', 'B1', 'pt']]);
  const order = Object.fromEntries(v.decks.map((d) => [d.id, d.homeOrder]));
  assert.ok(order.two < order.one);
  assert.ok(v.cards.length === 3 && v.cards.every((c) => c.reserved));
  assert.equal(view(cal).decks.length, 0);
  assert.deepEqual(view(ana).settings.folders, FOLDERS);
});

test("the person's own folders, settings and answers stay", async () => {
  const { db, ben, give, view } = await seed();
  applyChanges(db, ben.id, { settings: { theme: 'dark', folders: [{ id: 'x', name: 'Mine' }] }, daily: { '2023-11-14': 3 }, savedAt: 5 }, NOW);
  give([ben]);
  const v = view(ben);
  assert.equal(v.settings.theme, 'dark');
  assert.equal(v.savedAt, 5);
  assert.deepEqual(tree(v).map(([id]) => id), ['x', 'pt', 'b1']);
  assert.deepEqual(v.daily, { '2023-11-14': 3 });
});

test('giving it again adds only what is new, and leaves what they arranged', async () => {
  const { db, ana, ben, give, view } = await seed();
  give([ben]);
  const v = view(ben);
  const folders = [...v.settings.folders.map((f) => (f.id === 'pt' ? { ...f, name: 'Português' } : f)), { id: 'x', name: 'Mine' }];
  applyChanges(db, ben.id, { settings: { ...v.settings, folders }, decks: [{ ...v.decks.find((d) => d.id === 'one'), folder: 'x' }], cards: [{ ...v.cards.find((c) => c.deckId === 'one'), reserved: false, reps: 4 }] }, NOW);
  applyChanges(db, ana.id, { decks: [deck('new', 'pt')], cards: [card('new')] }, NOW);
  assert.deepEqual(folderRecipients(db, { ownerId: ana.id, folderId: 'pt' }).people.find((p) => p.userId === ben.id), { userId: ben.id, decks: 3, folder: true });
  give([ben], NOW + 1);
  const after = view(ben);
  assert.deepEqual(filed(after), { one: 'x', two: 'pt', deep: 'b1', new: 'pt' });
  assert.equal(after.settings.folders.find((f) => f.id === 'pt').name, 'Português');
  assert.equal(after.settings.folders.length, 3);
  assert.equal(after.cards.find((c) => c.deckId === 'one').reps, 4);
});

test('a deck they already had, loose, moves into the folder', async () => {
  const { db, ana, ben, give, view } = await seed();
  assignDeck(db, { ownerId: ana.id, deckId: 'one', userIds: [ben.id] }, NOW);
  give([ben]);
  assert.equal(filed(view(ben)).one, 'pt');
});

test('a device that has not seen the gift cannot wipe its folders; one that has may delete them', async () => {
  const { db, ben, give, view } = await seed();
  const old = { theme: 'light', folders: [{ id: 'x', name: 'Mine' }] };
  applyChanges(db, ben.id, { settings: old }, NOW);
  give([ben]);
  applyChanges(db, ben.id, { settings: { ...old, theme: 'dark' } }, NOW + 1);
  let v = view(ben);
  assert.equal(v.settings.theme, 'dark');
  assert.deepEqual(tree(v).map(([id]) => id), ['x', 'pt', 'b1']);
  applyChanges(db, ben.id, { settings: { ...v.settings, folders: v.settings.folders.filter((f) => f.id !== 'b1') } }, NOW + 2);
  v = view(ben);
  assert.deepEqual(tree(v).map(([id]) => id), ['x', 'pt']);
});

test('taking it back hides the decks, keeps progress and removes the folders made', async () => {
  const { db, ben, cal, give, take, view } = await seed();
  give([ben, cal]);
  applyChanges(db, ben.id, { cards: [{ ...view(ben).cards.find((c) => c.deckId === 'deep'), reserved: false, reps: 7 }] }, NOW);
  take([ben]);
  assert.equal(view(ben).decks.length, 0);
  assert.deepEqual(tree(view(ben)), []);
  assert.equal(view(cal).decks.length, 3);
  give([ben], NOW + 5);
  assert.equal(view(ben).cards.find((c) => c.deckId === 'deep').reps, 7);
  assert.deepEqual(filed(view(ben)), { one: 'pt', two: 'pt', deep: 'b1' });
});

test('taking it back keeps a folder that holds something of theirs', async () => {
  const { db, ben, give, take, view } = await seed();
  give([ben]);
  applyChanges(db, ben.id, { decks: [deck('bens', 'b1')] }, NOW);
  take([ben]);
  assert.deepEqual(filed(view(ben)), { bens: 'b1' });
  assert.deepEqual(tree(view(ben)), [['pt', 'Portuguese', null], ['b1', 'B1', 'pt']]);
});

test('only a folder of your own with decks in it can be given, and folders in a loop end', async () => {
  const { db, ana, ben, give, view } = await seed();
  assert.throws(() => give([ben], NOW, 'nope'), /no-folder/);
  assert.throws(() => giveFolder(db, { ownerId: ben.id, folderId: 'pt', userIds: [ana.id] }, NOW), /no-folder/);
  applyChanges(db, ana.id, { settings: { folders: [{ id: 'pt', name: 'P', parent: 'b1' }, { id: 'b1', name: 'B', parent: 'pt' }, { id: 'e', name: 'Empty' }] } }, NOW);
  assert.throws(() => give([ben], NOW, 'e'), /empty-folder/);
  assert.equal(view(ben).decks.length, 0);
  assert.deepEqual(give([ben, ana]), { decks: 3 });
  assert.equal(view(ben).settings.folders.length, 2);
  assert.equal(view(ana).settings.foldersGivenAt, undefined);
});
