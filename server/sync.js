// Each user's view of the store, and applying their changes under ownership rules.
import { randomUUID } from 'node:crypto';
import { DECK_SHARED, DECK_CUSTOM, CARD_CONTENT, OWN_SIDES, split, mergeTopics, mergeDeckTopics } from './fields.js';
import { newSchedule } from '../js/fsrs.js';
import { FRONTS, URDU_FIELDS, switchedFront } from '../js/urdu.js';
import { cleanCounts, mergeCounts } from '../js/counts.js';

// Keys the view adds to given decks; never stored.
const VIEW_ONLY = ['assigned', 'from', 'original', 'urduSwitch', 'urduSwitchAt'];

const pick = (obj, keys) => Object.fromEntries(keys.filter((key) => obj[key] !== undefined).map((key) => [key, obj[key]]));

const parse = (text) => (text ? JSON.parse(text) : {});
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));

// The most one card's progress and one deck's prefs may take, as JSON. Real ones are a few
// hundred bytes; these leave plenty of room and keep hand-made records small.
const MAX_PROGRESS = 4 * 1024;
const MAX_PREFS = 8 * 1024;
const URDU_SCRIPTS = ['arabic', 'roman'];
// A deck's folder is the id of one of the person's folders.
const MAX_FOLDER_ID = 100;
// The most a card's sides, its content and a deck may take, and how many cards one person may
// own. Real ones are far smaller: the longest side is under 1,000 characters, the largest card
// about 1 KB, the largest deck 11 KB and the biggest account about 100,000 cards.
const MAX_SIDE = 20_000;
const MAX_CARD = 64 * 1024;
const MAX_DECK = 512 * 1024;
const MAX_DECK_NAME = 300;
const MAX_LANG = 35;
export const MAX_CARDS = 500_000;
export const MAX_DECKS = 1_000;
// Progress fields the app reads, which must be finite numbers. Others (from a newer version
// of the app) are kept as they come.
const PROGRESS_NUMBERS = ['stability', 'difficulty', 'stability7', 'stabilityFast7', 'difficulty7', 'due', 'scheduledDays', 'ease', 'left', 'reps', 'lapses', 'introduced', 'order', 'pulled'];

/** Whether a card's progress has the types the app relies on, and a sensible size. */
// A key set to undefined is left out, as it is when sent as JSON.
const has = (obj, key) => obj[key] !== undefined;

function validProgress(p) {
  if (has(p, 'state') && !(Number.isInteger(p.state) && p.state >= 0 && p.state <= 3)) return false;
  if (PROGRESS_NUMBERS.some((key) => has(p, key) && !Number.isFinite(p[key]))) return false;
  if (has(p, 'lastReview') && p.lastReview !== null && !Number.isFinite(p.lastReview)) return false;
  if (has(p, 'reserved') && typeof p.reserved !== 'boolean') return false;
  // A person's own sides are card text, held to a side's limit rather than progress's.
  const rest = { ...p };
  for (const key of Object.values(OWN_SIDES)) {
    if (has(p, key) && !(typeof p[key] === 'string' && p[key].length <= MAX_SIDE)) return false;
    delete rest[key];
  }
  return bytes(rest) <= MAX_PROGRESS;
}

/** Whether a card's content fits the limits. Too much is refused, never cut short. */
function validContent(c) {
  const side = (key) => typeof c[key] !== 'string' || c[key].length <= MAX_SIDE;
  return side('front') && side('back') && bytes(c) <= MAX_CARD;
}

/** Whether a deck's shared fields fit the limits. */
const validShared = (d) => (typeof d.name !== 'string' || d.name.length <= MAX_DECK_NAME) && bytes(d) <= MAX_DECK;

/** Whether someone's own version of a given deck's name, languages and audio choice is one the app makes. */
function validCustom(c) {
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return false;
  return Object.entries(c).every(([key, value]) => {
    if (!DECK_CUSTOM.includes(key)) return false;
    if (key === 'saveAudio') return typeof value === 'boolean';
    if (key === 'name') return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_DECK_NAME;
    return typeof value === 'string' && value.length <= MAX_LANG;
  });
}

/** Whether one person's prefs for a deck hold choices the app has, at a sensible size. */
function validPrefs(p) {
  if (has(p, 'frontShows') && !FRONTS.includes(p.frontShows)) return false;
  if (has(p, 'urduScript') && !URDU_SCRIPTS.includes(p.urduScript)) return false;
  if (has(p, 'folder') && !(typeof p.folder === 'string' && p.folder.length <= MAX_FOLDER_ID)) return false;
  if (has(p, 'homeOrder') && !Number.isFinite(p.homeOrder)) return false;
  if (has(p, 'custom') && !validCustom(p.custom)) return false;
  return bytes(p) <= MAX_PREFS;
}
const validId = (id) => typeof id === 'string' && id.length >= 1 && id.length <= 100;

// The review log: one entry per answer, never sent back to the app.
const MAX_REVIEW = 1024;
const MAX_REVIEWS_PER_SYNC = 200_000;
const MAX_DURATION = 60_000;
const MAX_ACTIVE = 3_600_000;
const SCHEDULERS = ['sm2', 'fsrs', 'fsrs7'];
const intIn = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const finiteOrNull = (x) => x === null || Number.isFinite(x);

/** Whether a review log entry has the fields and types the log keeps, at a sensible size. */
function validReview(r) {
  return (
    validId(r.cardId) &&
    validId(r.deckId) &&
    Number.isFinite(r.at) &&
    intIn(r.rating, 1, 4) &&
    intIn(r.state, 0, 3) &&
    ['elapsed', 'retention', 'intervalBefore', 'intervalAfter'].every((k) => finiteOrNull(r[k])) &&
    (r.duration === null || (Number.isFinite(r.duration) && r.duration >= 0 && r.duration <= MAX_DURATION)) &&
    (r.active === undefined || r.active === null || intIn(r.active, 0, MAX_ACTIVE)) &&
    (r.scheduler === null || SCHEDULERS.includes(r.scheduler)) &&
    bytes(r) <= MAX_REVIEW
  );
}

/**
 * Keep one answer in `userId`'s log, once, for a card they can study. An answer to a card that
 * is gone (deleted since, here or on another device) is taken and dropped, as there is nothing
 * left to log it against. A sync can carry many thousands, so the statements and each card's
 * deck and access are looked up once per sync, in `room`.
 */
function applyReview(db, userId, r, room) {
  if (!validReview(r) || room.reviews-- <= 0) return false;
  room.insertReview ??= db.prepare('INSERT OR IGNORE INTO reviews (id, user_id, card_id, at, data) VALUES (?, ?, ?, ?, ?)');
  room.cardOf ??= new Map();
  if (!room.cardOf.has(r.cardId)) room.cardOf.set(r.cardId, cardAccess(db, userId, r.cardId));
  const card = room.cardOf.get(r.cardId);
  if (!card) return true;
  if (card.kind === 'other') return false;
  room.insertReview.run(r.id, userId, r.cardId, r.at, JSON.stringify({ ...r, deckId: card.deckId }));
  return true;
}

/** When `userId` first answered each card they have answered: `{ cardId: at }`. */
export function firstAnswers(db, userId) {
  const rows = db.prepare('SELECT card_id, MIN(at) AS at FROM reviews WHERE user_id = ? GROUP BY card_id').all(userId);
  return Object.fromEntries(rows.map((r) => [r.card_id, r.at]));
}

/** Everything in `userId`'s review log, oldest first. */
export function reviewsOf(db, userId) {
  return db.prepare('SELECT data FROM reviews WHERE user_id = ? ORDER BY at, rowid').all(userId).map((row) => JSON.parse(row.data));
}

function ownDecks(db, userId) {
  return db.prepare('SELECT id, data FROM decks WHERE owner_id = ? ORDER BY rowid').all(userId);
}

function givenDecks(db, userId) {
  return db.prepare(`
    SELECT d.id, d.data, u.name AS owner, a.urdu, a.urdu_at, a.front FROM assignments a
    JOIN decks d ON d.id = a.deck_id JOIN users u ON u.id = d.owner_id
    WHERE a.user_id = ? AND a.active = 1 AND d.owner_id <> ?
    ORDER BY a.assigned, d.rowid`).all(userId, userId);
}

/**
 * A deck's cards for one user: content plus their progress, new arrivals on their reserve. In a
 * given deck, the cards they added themselves are marked `mine`; nobody else's added cards show.
 */
function cardsFor(db, userId, deckId, given, studied = false) {
  const rows = db.prepare(`
    SELECT c.id, c.data, c.owner_id, p.data AS progress FROM cards c
    ${studied ? '' : 'LEFT '}JOIN progress p ON p.card_id = c.id AND p.user_id = ?
    WHERE c.deck_id = ? AND (c.owner_id IS NULL OR c.owner_id = ?)
      ${studied ? "AND json_extract(p.data, '$.reserved') IS NOT 1" : ''} ORDER BY c.rowid`).all(userId, deckId, userId);
  return cardsOf(rows, deckId, given);
}

/** Cards for one user from their rows: `{ id, data, owner_id, progress }`, in the deck's order. */
function cardsOf(rows, deckId, given) {
  const cards = rows.map((r) => ({ id: r.id, deckId, ...parse(r.data), ...parse(r.progress), ...(r.owner_id !== null && { mine: true }) }));
  if (!given) return cards;
  // Sides of the owner's cards that the person changed in their copy show their text instead.
  for (const c of cards) {
    if (c.mine) continue;
    for (const [side, key] of Object.entries(OWN_SIDES)) if (typeof c[key] === 'string') c[side] = c[key];
  }
  const orders = rows.filter((r) => r.progress).map((r) => parse(r.progress).order).filter(Number.isFinite);
  // A loop, not Math.max(...orders): spreading a big deck's cards into a call overflows the stack.
  const maxOrder = orders.length ? orders.reduce((max, order) => (order > max ? order : max)) : -1;
  const fresh = cards.filter((_, i) => !rows[i].progress).sort((a, b) => a.created - b.created);
  fresh.forEach((c, i) => Object.assign(c, newSchedule(c.created), { reserved: true, order: maxOrder + 1 + i }));
  return cards;
}

/**
 * Everything one user sees: their decks, decks given to them, the cards in both, and their state.
 * With `studied`, the cards on reserve are left out, which is quick for a big collection.
 */
export function buildView(db, userId, now, { studied = false } = {}) {
  return view(db, userId, {
    cardsOf: (deckId, given) => cardsFor(db, userId, deckId, given, studied),
  });
}

/**
 * The part of the view a set of changes can alter: the decks they touch, the cards they name and
 * the person's state. Taken before and after applying them, the two show whether the server did
 * exactly what the device did. `changes` must have passed `validChanges`.
 */
export function touchedBy(db, userId, changes) {
  const cardIds = new Set([...(changes.cards ?? []).map((c) => c?.id), ...(changes.deletedCards ?? [])].filter(validId));
  const deckIds = new Set([...(changes.decks ?? []).map((d) => d?.id), ...(changes.cards ?? []).map((c) => c?.deckId), ...(changes.deletedDecks ?? [])].filter(validId));
  const deckOf = db.prepare('SELECT deck_id FROM cards WHERE id = ?');
  for (const id of cardIds) {
    const row = deckOf.get(id);
    if (row) deckIds.add(row.deck_id);
  }
  return { cardIds, deckIds };
}

/** The view of `userId` cut down to what `touchedBy` found. */
export function partView(db, userId, { cardIds, deckIds }) {
  const byDeck = new Map();
  const one = db.prepare(`
    SELECT c.rowid AS place, c.id, c.deck_id, c.data, c.owner_id, p.data AS progress FROM cards c
    LEFT JOIN progress p ON p.card_id = c.id AND p.user_id = ?
    WHERE c.id = ? AND (c.owner_id IS NULL OR c.owner_id = ?)`);
  for (const id of cardIds) {
    const row = one.get(userId, id, userId);
    if (row) byDeck.set(row.deck_id, [...(byDeck.get(row.deck_id) ?? []), row]);
  }
  // Cards of a given deck with no progress yet are numbered after the rest, so there one card's
  // change can move others: the whole deck is looked at.
  const unmet = db.prepare(`SELECT 1 FROM cards c WHERE c.deck_id = ? AND (c.owner_id IS NULL OR c.owner_id = ?)
    AND NOT EXISTS (SELECT 1 FROM progress p WHERE p.user_id = ? AND p.card_id = c.id) LIMIT 1`);
  return view(db, userId, {
    only: deckIds,
    cardsOf: (deckId, given) => (given && unmet.get(deckId, userId, userId)
      ? cardsFor(db, userId, deckId, true)
      : cardsOf((byDeck.get(deckId) ?? []).sort((a, b) => a.place - b.place), deckId, given)),
  });
}

/** The view, with each deck's cards as `cardsOf(deckId, given)` gives them; `only` names the decks to take, if not all. */
function view(db, userId, { cardsOf, only }) {
  const prefsOf = (deckId) =>
    parse(db.prepare('SELECT data FROM deck_prefs WHERE user_id = ? AND deck_id = ?').get(userId, deckId)?.data);
  const decks = [];
  const cards = [];
  for (const d of ownDecks(db, userId)) {
    if (only && !only.has(d.id)) continue;
    decks.push({ id: d.id, ...parse(d.data), ...prefsOf(d.id) });
    for (const c of cardsOf(d.id, false)) cards.push(c);
  }
  for (const d of givenDecks(db, userId)) {
    if (only && !only.has(d.id)) continue;
    const shared = parse(d.data);
    const prefs = prefsOf(d.id);
    // `original` is the owner's side of what the person may set for themselves, to go back to.
    const given = { id: d.id, ...shared, ...prefs, ...prefs.custom, assigned: true, from: d.owner, original: pick(shared, DECK_CUSTOM) };
    if (d.urdu_at !== null) Object.assign(given, { urduSwitch: switchedFront(d), urduSwitchAt: d.urdu_at });
    decks.push(given);
    for (const c of cardsOf(d.id, true)) cards.push(c);
  }
  const s = db.prepare('SELECT daily, log, time, settings, saved_at FROM user_state WHERE user_id = ?').get(userId);
  return {
    version: 1,
    decks,
    cards,
    daily: parse(s?.daily),
    log: parse(s?.log),
    time: parse(s?.time),
    settings: parse(s?.settings),
    savedAt: s?.saved_at ?? 0,
  };
}

/**
 * The view as JSON text, plus `extra` fields. `skip` names decks whose cards are left out. The
 * stored JSON of a card in the person's own deck goes in as it is, which spares reading and
 * writing tens of thousands of cards one by one.
 */
export function viewJson(db, userId, { skip = new Set(), extra = {} } = {}) {
  const texts = [];
  const rows = db.prepare(`
    SELECT c.id, c.data, c.owner_id, p.data AS progress FROM cards c
    LEFT JOIN progress p ON p.card_id = c.id AND p.user_id = ?
    WHERE c.deck_id = ? AND (c.owner_id IS NULL OR c.owner_id = ?) ORDER BY c.rowid`);
  const inner = (text) => (text && text.length > 2 ? `,${text.slice(1, -1)}` : '');
  const { cards, ...rest } = view(db, userId, {
    cardsOf: (deckId, given) => {
      if (skip.has(deckId)) return [];
      if (given) for (const c of cardsFor(db, userId, deckId, true)) texts.push(JSON.stringify(c));
      else {
        const deck = JSON.stringify(deckId);
        for (const r of rows.iterate(userId, deckId, userId)) {
          texts.push(`{"id":${JSON.stringify(r.id)},"deckId":${deck}${inner(r.data)}${inner(r.progress)}${r.owner_id !== null ? ',"mine":true' : ''}}`);
        }
      }
      return [];
    },
  });
  return `${JSON.stringify({ ...rest, ...extra }).slice(0, -1)},"cards":[${texts.join(',')}]}`;
}

/** 'own', 'given' (actively assigned to the user), 'other', or null when no such deck. */
export function access(db, userId, deckId) {
  const d = db.prepare('SELECT owner_id FROM decks WHERE id = ?').get(deckId);
  if (!d) return null;
  if (d.owner_id === userId) return 'own';
  const a = db.prepare('SELECT 1 FROM assignments WHERE deck_id = ? AND user_id = ? AND active = 1').get(deckId, userId);
  return a ? 'given' : 'other';
}

/** How many cards are the user's own: those of their decks, and those they added to given decks. */
const ownedCards = (db, userId) =>
  db.prepare(`SELECT count(*) AS n FROM cards c JOIN decks d ON d.id = c.deck_id
    WHERE coalesce(c.owner_id, d.owner_id) = ?`).get(userId).n;

/**
 * What a card is to the user: `{ deckId, kind }`, or null when there is no such card. `kind` is
 * 'own' (a card of their own deck), 'mine' (one they added to a deck given to them), 'given' (the
 * owner's card in a given deck) or 'other'. Another person's added card is 'other' even to the
 * deck's owner.
 */
function cardAccess(db, userId, cardId) {
  const c = db.prepare('SELECT deck_id, owner_id FROM cards WHERE id = ?').get(cardId);
  if (!c) return null;
  const kind = access(db, userId, c.deck_id);
  if (c.owner_id === null) return { deckId: c.deck_id, kind };
  return { deckId: c.deck_id, kind: c.owner_id === userId && kind === 'given' ? 'mine' : 'other' };
}

const mayChange = (kind) => kind === 'own' || kind === 'mine';

/**
 * Before a deck goes, move the cards other people added to it into a new deck of their own, with
 * their progress and their settings, so a deck's owner never deletes someone else's work.
 */
function keepAddedCards(db, deckId, now) {
  const people = db.prepare('SELECT DISTINCT owner_id AS id FROM cards WHERE deck_id = ? AND owner_id IS NOT NULL').all(deckId);
  if (!people.length) return;
  const shared = parse(db.prepare('SELECT data FROM decks WHERE id = ?').get(deckId).data);
  for (const { id: userId } of people) {
    const stored = db.prepare('SELECT data FROM deck_prefs WHERE user_id = ? AND deck_id = ?').get(userId, deckId);
    // The study filter names topics, which go with the old deck.
    const { custom, studyFilter, ...prefs } = parse(stored?.data);
    const newId = randomUUID();
    const deck = { ...pick(shared, [...DECK_CUSTOM, 'writing', 'listening', 'speakDefault']), ...custom, created: now };
    db.prepare('INSERT INTO decks (id, owner_id, data) VALUES (?, ?, ?)').run(newId, userId, JSON.stringify(deck));
    savePrefs(db, userId, newId, prefs);
    db.prepare('UPDATE cards SET deck_id = ?, owner_id = NULL WHERE deck_id = ? AND owner_id = ?').run(newId, deckId, userId);
  }
}

function savePrefs(db, userId, deckId, prefs) {
  db.prepare(`INSERT INTO deck_prefs (user_id, deck_id, data) VALUES (?, ?, ?)
    ON CONFLICT (user_id, deck_id) DO UPDATE SET data = excluded.data`).run(userId, deckId, JSON.stringify(prefs));
}

function saveProgress(db, userId, cardId, progress) {
  db.prepare(`INSERT INTO progress (user_id, card_id, data) VALUES (?, ?, ?)
    ON CONFLICT (user_id, card_id) DO UPDATE SET data = excluded.data`).run(userId, cardId, JSON.stringify(progress));
}

/** `room.decks` is how many more decks the user may own, counted once per sync like cards. */
function applyDeck(db, userId, deck, now, room) {
  const clean = { ...deck };
  for (const key of VIEW_ONLY) delete clean[key];
  const [shared, prefs] = split(clean, DECK_SHARED);
  const kind = access(db, userId, deck.id);
  // Only a given deck has an owner's version to differ from.
  if (kind !== 'given') delete prefs.custom;
  if (!validPrefs(prefs)) return false;
  if (kind === 'other') return false;
  if ((kind === null || kind === 'own') && !validShared(shared)) return false;
  // A given deck that no longer exists was deleted by its owner; a device still showing it must
  // not bring it back as the recipient's own.
  if (kind === null && deck.assigned) return false;
  if (kind === null) {
    room.decks ??= MAX_DECKS - db.prepare('SELECT count(*) AS n FROM decks WHERE owner_id = ?').get(userId).n;
    if (room.decks <= 0) return false;
    room.decks--;
    db.prepare('INSERT INTO decks (id, owner_id, data) VALUES (?, ?, ?)').run(deck.id, userId, JSON.stringify(shared));
  } else if (kind === 'own') {
    const stored = parse(db.prepare('SELECT data FROM decks WHERE id = ?').get(deck.id).data);
    const merged = mergeDeckTopics(stored, shared);
    db.prepare('UPDATE decks SET data = ? WHERE id = ?').run(JSON.stringify(merged), deck.id);
  }
  // The server stamps when each person last chose what their card fronts show; a device's own
  // clock is never trusted for it. A newer stamp from the device marks a fresh choice, even of
  // the value already stored; an echo of the stored stamp is not one.
  const storedPrefs = parse(db.prepare('SELECT data FROM deck_prefs WHERE user_id = ? AND deck_id = ?').get(userId, deck.id)?.data);
  const chosen = prefs.frontShows !== storedPrefs.frontShows || (prefs.frontShowsAt ?? 0) > (storedPrefs.frontShowsAt ?? 0);
  if (chosen) prefs.frontShowsAt = now;
  else if (storedPrefs.frontShowsAt !== undefined) prefs.frontShowsAt = storedPrefs.frontShowsAt;
  else delete prefs.frontShowsAt;
  savePrefs(db, userId, deck.id, prefs);
  return true;
}

/**
 * `room.left` is how many more cards the user may own; it is counted once per sync and goes
 * down with each card added.
 */
function applyCard(db, userId, { mine, ...card }, now, room) {
  if (!validId(card.deckId)) return false;
  const [content, progress] = split(card, CARD_CONTENT);
  if (!validProgress(progress)) return false;
  const current = cardAccess(db, userId, card.id);
  const target = access(db, userId, card.deckId);
  if (target !== 'own' && target !== 'given') return false;
  // In a deck given to them, a card they add or move there is theirs alone.
  const cardOwner = target === 'given' ? userId : null;
  if (!current) {
    // One in a given deck must say it is their own: without that it is the owner's card, deleted
    // since, and a device still showing it must not bring it back.
    if ((target === 'given' && mine !== true) || !validContent(content)) return false;
    room.left ??= MAX_CARDS - ownedCards(db, userId);
    if (room.left <= 0) return false;
    room.left--;
    db.prepare('INSERT INTO cards (id, deck_id, data, owner_id) VALUES (?, ?, ?, ?)').run(card.id, card.deckId, JSON.stringify(content), cardOwner);
  } else {
    if (mayChange(current.kind)) {
      if (!validContent(content)) return false;
      const stored = parse(db.prepare('SELECT data FROM cards WHERE id = ?').get(card.id).data);
      // Only the sorter writes 'ai', and it never moves a manual card, so a hand placement
      // (even one made offline before the sort) wins over it whatever the times say.
      const manualOverAi = content.topicBy === 'manual' && stored.topicBy === 'ai';
      const topicMerged = manualOverAi ? content : mergeTopics(stored, content, ['topic', 'topicBy'], 'topicAt');
      // A newer Urdu edit is stamped with the server's clock, the one the translation queue
      // uses, so a device whose clock runs behind can't lose it to a later Google write.
      const urduEdited = URDU_FIELDS.some((key) => key in topicMerged && topicMerged[key] !== stored[key]);
      const urduStamped = urduEdited && (stored.urduAt === undefined || (topicMerged.urduAt ?? 0) > stored.urduAt)
        ? { ...topicMerged, urduAt: now } : topicMerged;
      // The server writes the Urdu itself, so an older device never wipes or overwrites it.
      const merged = mergeTopics(stored, urduStamped, URDU_FIELDS, 'urduAt');
      db.prepare('UPDATE cards SET deck_id = ?, data = ?, owner_id = ? WHERE id = ?').run(card.deckId, JSON.stringify(merged), cardOwner, card.id);
    } else if (!(current.kind === 'given' && current.deckId === card.deckId)) {
      return false;
    }
  }
  saveProgress(db, userId, card.id, progress);
  return true;
}

/**
 * A device sends its settings whole. One that has not yet seen folders given to the person since
 * it last loaded would wipe them, so those are put back; one that has seen them may delete them.
 */
function keepGivenFolders(stored, sent) {
  const seen = Number.isFinite(sent?.foldersGivenAt) ? sent.foldersGivenAt : 0;
  if (!(stored.foldersGivenAt > seen) || !Array.isArray(stored.folders)) return sent;
  const folders = Array.isArray(sent.folders) ? sent.folders : [];
  const ids = new Set(folders.map((f) => f?.id));
  const missed = stored.folders.filter((f) => f?.given > seen && !ids.has(f.id));
  return { ...sent, folders: [...folders, ...missed], foldersGivenAt: stored.foldersGivenAt };
}

function applyState(db, userId, changes, now) {
  const s = db.prepare('SELECT daily, log, time, settings, saved_at FROM user_state WHERE user_id = ?').get(userId);
  const settings = changes.settings === undefined ? (s?.settings ?? '{}') : JSON.stringify(keepGivenFolders(parse(s?.settings), changes.settings));
  // Answer counts from two devices are merged; neither one's count for a day is lost.
  // Only real days and whole counts are kept, on both sides, so hand-made data never sticks.
  const merge = (key) => (changes[key] !== undefined
    ? JSON.stringify(mergeCounts(cleanCounts(parse(s?.[key]), key, now), cleanCounts(changes[key], key, now)))
    : (s?.[key] ?? '{}'));
  db.prepare(`INSERT INTO user_state (user_id, daily, log, time, settings, saved_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET daily = excluded.daily, log = excluded.log, time = excluded.time,
      settings = excluded.settings, saved_at = excluded.saved_at`)
    .run(userId, merge('daily'), merge('log'), merge('time'), settings,
      changes.savedAt !== undefined ? changes.savedAt : (s?.saved_at ?? 0));
}

/**
 * Apply one user's changes in a single transaction. Shared content changes only on decks they
 * own. On decks given to them, their own prefs and progress are saved, which hold the text of any
 * card sides they changed in their copy, and so are cards they add. None of it reaches anyone else.
 * Returns the ids that were refused.
 */
export function applyChanges(db, userId, changes, now) {
  const rejected = [];
  const each = (list, apply) => {
    for (const item of list ?? []) {
      const id = typeof item === 'object' && item !== null ? item.id : item;
      if (!validId(id) || !apply(item, id)) rejected.push(String(id));
    }
  };
  db.exec('BEGIN');
  try {
    each(changes.deletedCards, (_, id) => {
      const card = cardAccess(db, userId, id);
      if (!card) return true; // already gone
      if (!mayChange(card.kind)) return false;
      db.prepare('DELETE FROM cards WHERE id = ?').run(id);
      return true;
    });
    each(changes.deletedDecks, (_, id) => {
      const kind = access(db, userId, id);
      if (kind === null) return true; // already gone
      if (kind !== 'own') return false;
      keepAddedCards(db, id, now);
      db.prepare('DELETE FROM decks WHERE id = ?').run(id);
      return true;
    });
    // Counted after the deletions above, so decks and cards removed in this sync make room.
    const room = {};
    each(changes.decks, (deck) => applyDeck(db, userId, deck, now, room));
    each(changes.cards, (card) => applyCard(db, userId, card, now, room));
    // After the cards, so an answer to a card made in this same sync finds it.
    room.reviews = MAX_REVIEWS_PER_SYNC;
    each(changes.reviews, (review) => applyReview(db, userId, review, room));
    each(changes.deletedReviews, (_, id) => {
      db.prepare('DELETE FROM reviews WHERE id = ? AND user_id = ?').run(id, userId);
      return true;
    });
    if (['daily', 'log', 'time', 'settings', 'savedAt'].some((k) => changes[k] !== undefined)) applyState(db, userId, changes, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { rejected };
}
