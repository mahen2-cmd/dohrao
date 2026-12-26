// App state: decks, cards, saving to the server and the study queue.

import * as api from './api.js';
import { overlay } from './overlay.js';
import { CardBook } from './cardbook.js';
import { readHead, readCards, writeParts, deleteCopy, lastUser, setLastUser, getItem, setItem, removeItem } from './localcopy.js';
import { dayKey, streakOf } from './progress.js';
import { DEFAULT_NEW_PER_DAY, byReserveOrder, queueOf, reservePlace } from './queue.js';
import { readableTopicName, prefixGroup, resolveFilter, inFilter, effectiveTopic } from './topics.js';
import { URDU_FIELDS } from './urdu.js';
import { DAY, State, dayStart, newSchedule, nextDayAt, preview } from './fsrs.js';

// Per-deck settings.
//   scheduler     'fsrs' (FSRS-6, Anki with FSRS switched on, the default), 'fsrs7' (FSRS-7, the
//                 newest) or 'sm2' (Anki's older algorithm)
//   retention     desired retention, used by FSRS
//   easyInterval  days until the next review when Easy is pressed on a card still being
//                 learned for the first time, like Anki's "Easy interval"
//   speak         side read aloud automatically: 'none', 'front', 'back' or 'both'
//   frontLang     language the front is read in, such as 'en-US'
//   backLang      language the back is read in
//   speechRate    playback speed of that audio, where 1 is the voice's natural pace
//   saveAudio     whether the server keeps the audio it makes for the deck's cards; off, it
//                 is made each time it is played, and `npm run cache-voice` leaves the deck out
// A deck may also carry `fsrsParams` (21 FSRS-6 parameters, from an Anki import or fitted to the
// person's answers) and `fsrs7Params` (34 FSRS-7 parameters, fitted). Both are personal.
/** What auto-play can read: nothing, one side or both. */
const SPEAK_SIDES = ['none', 'front', 'back', 'both'];

export const DECK_DEFAULTS = {
  scheduler: 'fsrs',
  newPerDay: DEFAULT_NEW_PER_DAY,
  retention: 0.9,
  easyInterval: 4,
  speak: 'back',
  frontLang: 'en-US',
  backLang: 'pt-PT',
  speechRate: 0.8,
  saveAudio: true,
};

// `daily` counts the answers given on each day. `log` breaks the same answers down:
// log[day][deckId] holds twelve counts, Again to Easy for each kind in ANSWER_KINDS.
// `reviews` holds the answers logged here since the state was loaded, one entry each, and
// `reviewsUndone` the ids of those taken back by undo; the server keeps the full log.
// `time` holds the active study time, time[day][deckId] in whole seconds.
// The cards are kept apart, in `book`.
const emptyState = () => ({ version: 1, decks: [], daily: {}, log: {}, time: {}, settings: {}, reviews: [], reviewsUndone: [] });

// The most an answer's time is counted as, as in Anki.
export const MAX_DURATION = 60_000;
// The most active study time one answer can carry, in ms.
export const MAX_ACTIVE = 3_600_000;
// The most review log entries one sync carries; an Anki import's history goes up in several.
export const REVIEWS_PER_SYNC = 5_000;

let state = emptyState();
let book = new CardBook();

// ---- Persistence ------------------------------------------------------------
// The state lives on the server, which keeps each user's own. It is loaded from `api/state`,
// and each change sends `api/sync` only the decks, cards and figures that differ from what
// the server last took, so a phone and a laptop used on the same day do not overwrite each
// other's work.
//
// The device keeps a copy of what the server holds (localcopy.js, in IndexedDB), with the
// server's fingerprint of it, so the app opens at once with no signal and a check of an unchanged
// collection costs a 304. Changes that copy does not hold yet (those the server has not taken, and
// those it took since the copy was last written) are kept apart from it, in the browser's
// localStorage under the user's id (IndexedDB when localStorage is full), so answers given with no
// signal survive the page being closed. Logging out clears both.

const server = { available: false, ok: true, signedOut: false, voice: null, offline: false };
// What the server holds, as last loaded or saved, but for its cards: decks and figures as JSON.
let snapshot = snapshotOf(emptyState());
// The cards that may differ from what the server holds: id → the server's version as JSON, or null
// when it has none. A card is noted here (`touch`) before anything changes it, so a save looks at
// those alone and not at the whole collection. Every change to a card must go through `touch`,
// `insert`, `discard` or `applyLocal`: one that does not is never sent.
let touched = new Map();
// Each deck as JSON, by id, or null once one may have changed.
let decksJson = null;
// The server's mark for each deck's cards, `{ deckId: mark }`, where the cards the server gave or
// took are known to be what is held here; with them a changed collection comes down as the decks
// that changed.
let parts = {};
// The savedAt of what the server holds, kept with the device's copy.
let snapshotSavedAt = 0;
// The server's fingerprint of `snapshot`, or null when it is not known to match.
let fingerprint = null;
// The snapshot the device's copy holds, as last written (its fingerprint is kept beside it there),
// or null when no copy is known to match the server's line of states. What the server took that
// the copy lacks (`copied` to `snapshot`) is kept apart as `taken` until a copy holding it is
// written: otherwise a page closed before the copy is written would reopen an older copy without
// it. `taken` is only ever laid over that copy, never sent: the server already has it.
let copied = null;
// Where the cards of the copy differ from the server's: `behind`, the cards the server took since,
// and `stale`, the decks to be written again. Each has the number of the change that put it there,
// so a write clears only what it held; `allStale` is the number of the change after which every
// deck is to be written, or 0.
let behind = new Map();
let stale = new Map();
let changeCount = 1;
let allStale = 1;
// The decks whose cards the copy holds, and the tag of its last write from here (see `writeParts`).
let chunks = new Set();
let copyTag;
// Copy writes started and the latest one done, so a slower earlier write never wins.
let copyWrites = 0;
let copiedWrite = 0;
let userId = null;
// Who is signed in, { id, name, role }, as kept with the device's copy.
let user = null;
let writing = false;
// The save on its way, which resolves once it and any changes made meanwhile are sent or kept.
let sending = Promise.resolve();
let dirty = false;
let retry = null;
let notify = () => {};
// The waiting count the listener was last told about.
let told = 0;

// How long the background check waits for the server to answer, and for the collection to arrive.
let checkTimeout = 8000;
const BODY_TIMEOUT = 60_000;
// While offline, the server is checked again this often.
const OFFLINE_RETRY = 60_000;
// The device's copy is written this long after a save, so a run of answers writes it once.
let copyDelay = 5000;
let offlineTimer = null;
let copyTimer = null;
// The background check on its way, if any.
let checking = null;

/** How long the background check waits for the server (tests). */
export function setCheckTimeout(ms) {
  checkTimeout = ms;
}

/** How long after a save the device's copy is written (tests). */
export function setCopyDelay(ms) {
  copyDelay = ms;
}

/**
 * Whether the state came from the server and saves reach it, the server's voice, whether the
 * server could not be reached, and how many changes are waiting to be sent.
 */
export const storageInfo = () => ({
  ...server,
  // Worked out only when read, as it compares the whole state.
  get waiting() {
    return waitingIn(unsent());
  },
});

/**
 * Call `listener` whenever saving starts failing or recovers, the app goes offline or back online,
 * the number of changes waiting changes while offline, the session ends, or the state is reloaded
 * from the server. A reload after refused changes passes the message to show.
 */
export function onStorageChange(listener) {
  notify = listener;
}

/** Tell the listener, noting the waiting count it now knows. */
function tell(message) {
  told = waitingIn(unsent());
  notify(message);
}

function jsonById(list) {
  return new Map(list.map((x) => [x.id, JSON.stringify(x)]));
}

/**
 * Each deck and card as JSON, by id, and the daily figures, log and settings as JSON,
 * so a later state can be compared with this one.
 */
export function snapshotOf(s) {
  return {
    decks: jsonById(s.decks),
    cards: jsonById(s.cards ?? []),
    daily: JSON.stringify(s.daily),
    log: JSON.stringify(s.log),
    time: JSON.stringify(s.time ?? {}),
    settings: JSON.stringify(s.settings),
    reviews: new Map((s.reviews ?? []).map((r) => [r.id, JSON.stringify(r)])),
    reviewsUndone: new Set(s.reviewsUndone ?? []),
  };
}

/** What differs from `before` in `after`, both snapshots, as the changes `api/sync` takes, or null. */
function changesBetween(before, after, savedAt) {
  const changes = {};
  for (const kind of ['decks', 'cards']) {
    const changed = [...after[kind]].filter(([id, json]) => before[kind].get(id) !== json).map(([, json]) => JSON.parse(json));
    const gone = [...before[kind].keys()].filter((id) => !after[kind].has(id));
    if (changed.length) changes[kind] = changed;
    if (gone.length) changes[kind === 'decks' ? 'deletedDecks' : 'deletedCards'] = gone;
  }
  for (const key of ['daily', 'log', 'time', 'settings']) {
    if (before[key] !== after[key]) changes[key] = JSON.parse(after[key]);
  }
  // The review log only grows, so only entries not sent before go, and ids undone since.
  const reviews = [...after.reviews].filter(([id]) => !before.reviews.has(id)).map(([, json]) => JSON.parse(json));
  const undone = [...after.reviewsUndone].filter((id) => !before.reviewsUndone.has(id));
  if (reviews.length) changes.reviews = reviews;
  if (undone.length) changes.deletedReviews = undone;
  if (!Object.keys(changes).length) return null;
  return { ...changes, savedAt: savedAt ?? Date.now() };
}

/**
 * The changes that turn the state `snapshot` was taken of into `s`: decks and cards that are new
 * or differ, the ids of those removed, and the daily figures, log and settings when they changed.
 * Null when nothing changed.
 */
export const diffState = (snap, s) => changesBetween(snap, snapshotOf(s), s.savedAt);

/** Note a card before it is changed, so the change is sent. */
function touch(c) {
  if (!touched.has(c.id)) touched.set(c.id, JSON.stringify(c));
}

/** Add a new card. */
function insert(c) {
  if (!touched.has(c.id)) touched.set(c.id, null);
  book.add(c);
}

/** Take cards out. */
function discard(cards) {
  cards.forEach(touch);
  book.remove(cards);
}

const jsonOf = (id) => {
  const c = book.get(id);
  return c ? JSON.stringify(c) : null;
};

/** The JSON a card had in `versions` (id → JSON or null), as a Map of those there are. */
const existing = (versions) => new Map([...versions].filter(([, json]) => json !== null));

/** The state as a snapshot, with only the cards named in `ids`. */
function snapshotNow(ids = touched.keys()) {
  decksJson ??= jsonById(state.decks);
  const cards = new Map([...ids].map((id) => [id, jsonOf(id)]));
  return { ...snapshotOf({ ...state, decks: [], cards: [] }), decks: decksJson, cards: existing(cards) };
}

/** What the server has not taken yet, or null. */
const unsent = () => changesBetween({ ...snapshot, cards: existing(touched) }, snapshotNow(), state.savedAt);

/** What the server took that the device's copy lacks, or null. */
function takenSince() {
  if (!copied || (copied === snapshot && !behind.size)) return null;
  const cards = [];
  const gone = [];
  for (const id of behind.keys()) {
    const json = touched.has(id) ? touched.get(id) : jsonOf(id);
    if (json === null) gone.push(id);
    else cards.push(JSON.parse(json));
  }
  const rest = changesBetween({ ...copied, cards: new Map() }, { ...snapshot, cards: new Map() }, snapshotSavedAt);
  if (!rest && !cards.length && !gone.length) return null;
  return { ...rest, ...(cards.length && { cards }), ...(gone.length && { deletedCards: gone }), savedAt: snapshotSavedAt };
}

/** The server has these cards now (id → JSON, or null for one it has not): the copy is behind by them. */
function serverTook(versions) {
  changeCount++;
  for (const [id, json] of versions) {
    const had = touched.get(id);
    if (jsonOf(id) === json) touched.delete(id);
    else touched.set(id, json);
    if (had === json) continue;
    behind.set(id, changeCount);
    for (const text of [had, json]) {
      if (!text) continue;
      const { deckId } = JSON.parse(text);
      stale.set(deckId, changeCount);
      delete parts[deckId];
    }
  }
}

/**
 * How many changes `changes` holds, as the person would count them: each answer, and each deck,
 * card or settings change that is not an answer's. Some change waiting always counts as one.
 */
function waitingIn(changes) {
  if (!changes) return 0;
  const answered = new Set((changes.reviews ?? []).map((r) => r.cardId));
  const n =
    (changes.reviews?.length ?? 0) +
    (changes.cards ?? []).filter((c) => !answered.has(c.id)).length +
    (changes.decks?.length ?? 0) +
    (changes.deletedDecks?.length ?? 0) +
    (changes.deletedCards?.length ?? 0) +
    (changes.settings ? 1 : 0);
  return Math.max(n, 1);
}

/** The ids of every deck and card a set of changes touches. */
const idsOf = (changes) => [
  ...(changes.decks ?? []).map((d) => d.id),
  ...(changes.cards ?? []).map((c) => c.id),
  ...(changes.deletedDecks ?? []),
  ...(changes.deletedCards ?? []),
  ...(changes.reviews ?? []).map((r) => r.id),
  ...(changes.deletedReviews ?? []),
];

// ---- Changes kept on the device
// `{ unsent, taken, fingerprint }`: `unsent`, the changes the server has not taken, to be laid over
// the state and sent; `taken`, what the server took that the device's copy lacks, laid over that
// copy when it opens and never sent (resent, it would put back cards another device has changed
// since), with `fingerprint`, the server's for the copy with `taken` laid over it.
// In localStorage, whose writes are synchronous and so survive the page being closed at once.
// When it refuses (full), they go to IndexedDB under `pending:<userId>` instead.

const pendingKey = () => `recall.pending.${userId}`;
const pendingDbKey = () => `pending:${userId}`;
// Whether this user's changes may be in IndexedDB, to be cleared once localStorage takes them.
let pendingInDb = false;
// Writes of the kept changes started, so one to IndexedDB that lands late clears nothing newer.
let pendingWrites = 0;

/** Kept changes as read: an older app kept only the unsent changes, as one plain object. */
const keptOf = (kept) => (!kept ? null : 'unsent' in kept ? kept : { unsent: kept, taken: null, fingerprint: null });

/** This user's kept changes, `{ unsent, taken, fingerprint }`, from localStorage or else from IndexedDB, or null. */
async function readPending() {
  if (!userId) return null;
  try {
    const raw = globalThis.localStorage?.getItem(pendingKey());
    if (raw) {
      const kept = JSON.parse(raw);
      // IndexedDB only takes them when localStorage refuses, so any left there are older.
      removeItem(pendingDbKey());
      return keptOf(kept);
    }
  } catch {
    // Unreadable; look in IndexedDB.
  }
  const kept = await getItem(pendingDbKey());
  if (kept) pendingInDb = true;
  return keptOf(kept);
}

function writePending(kept) {
  if (!userId) return;
  const storage = globalThis.localStorage;
  const key = pendingKey();
  const dbKey = pendingDbKey();
  const n = ++pendingWrites;
  try {
    if (!storage) throw new Error('no storage');
    if (kept) storage.setItem(key, JSON.stringify(kept));
    else storage.removeItem(key);
    if (pendingInDb) {
      pendingInDb = false;
      removeItem(dbKey);
    }
  } catch {
    // Browser storage full or blocked: keep them in IndexedDB. The older value here stays until
    // IndexedDB holds the newer one, so there is never a moment with neither.
    if (!kept) {
      pendingInDb = false;
      removeItem(dbKey);
      return;
    }
    pendingInDb = true;
    setItem(dbKey, kept).then((stored) => {
      if (!stored || n !== pendingWrites) return;
      try {
        storage?.removeItem(key);
      } catch {
        // Not known to happen: localStorage refusing to remove. Its older value would be read first.
      }
    });
  }
}

/**
 * Keep what the server has not taken yet, so closing the page does not lose it, and what it took
 * that the device's copy lacks. While offline or failing to save, a change in how many are
 * waiting is told to the listener.
 */
function keepPending() {
  const changes = unsent();
  // After the session ends the next open loads from the server, which has it all.
  const taken = server.signedOut ? null : takenSince();
  writePending(changes || taken ? { unsent: changes, taken, fingerprint: taken ? fingerprint : null } : null);
  const n = waitingIn(changes);
  if (n === told || (n && !server.offline && server.ok)) return;
  told = n;
  // After the change that called this has finished, not in the middle of it.
  queueMicrotask(() => notify());
}

/**
 * Lay changes made here over the state, leaving out those to the ids in `skip`. Answer counts
 * are merged, keeping the larger count, as the server does.
 */
function applyLocal(changes, skip = new Set()) {
  const { cards = [], deletedCards = [], ...rest } = changes;
  for (const id of changes.deletedDecks ?? []) if (!skip.has(id)) discard(book.inDeck(id));
  discard(deletedCards.filter((id) => !skip.has(id)).map(card).filter(Boolean));
  overlay(state, rest, skip);
  decksJson = null;
  for (const c of cards) {
    if (skip.has(c.id)) continue;
    const here = card(c.id);
    if (here) {
      touch(here);
      become(here, c);
    } else insert(c);
  }
}

/** Turn a card into `next`. It stays the same object, as a page may be showing it. */
function become(c, next) {
  const from = c.deckId;
  for (const key of Object.keys(c)) delete c[key];
  Object.assign(c, next);
  if (c.deckId !== from) book.moved(c, from);
}

/** Put every card back to the server's version. */
function takeBack() {
  for (const [id, json] of touched) {
    const c = book.get(id);
    if (json === null) {
      if (c) book.remove([c]);
    } else if (c) become(c, JSON.parse(json));
    else book.add(JSON.parse(json));
  }
  touched.clear();
}

/** Lay changes kept in the browser over the state, as loading does. */
export const applyPending = (changes) => applyLocal(changes);

// ---- The device's copy

/** What the server holds but for its cards, as the device's copy keeps it: the snapshot, never unsent changes. */
function copyData() {
  return {
    version: 1,
    decks: [...snapshot.decks.values()].map((json) => JSON.parse(json)),
    daily: JSON.parse(snapshot.daily),
    log: JSON.parse(snapshot.log),
    time: JSON.parse(snapshot.time),
    settings: JSON.parse(snapshot.settings),
    savedAt: snapshotSavedAt,
  };
}

/** The server's version of a deck's cards, given `cards`, those here: unsent changes taken back. */
function serverCards(deckId, cards) {
  const out = [];
  const here = new Set();
  const version = (id) => {
    const c = JSON.parse(touched.get(id));
    if (c?.deckId === deckId) out.push(c);
  };
  for (const c of cards) {
    if (!touched.has(c.id)) out.push(c);
    else {
      here.add(c.id);
      version(c.id);
    }
  }
  // Those deleted here, moved to another deck or not among the cards given.
  for (const id of touched.keys()) if (!here.has(id)) version(id);
  return out;
}

/** The decks the server has cards in, as far as is known here. */
function serverDecks() {
  const ids = new Set(book.deckIds());
  for (const json of touched.values()) if (json) ids.add(JSON.parse(json).deckId);
  return [...ids].filter((id) => snapshot.decks.has(id));
}

/**
 * Write the device's copy now, replacing one waiting to be written: its head, and the cards of the
 * decks that changed since the last write. Once it is stored, the changes kept apart shrink to what
 * it lacks. When the device refuses it (IndexedDB full), the old copy is deleted rather than kept
 * with a `taken` that would grow with every sync: the next open loads from the server instead,
 * until a copy is written again.
 */
function writeCopyNow() {
  clearTimeout(copyTimer);
  copyTimer = null;
  if (!userId || !user) return Promise.resolve();
  const who = userId;
  const written = snapshot;
  const upTo = changeCount;
  const n = ++copyWrites;
  const known = [];
  const texts = new Map();
  const studied = [];
  const reserves = {};
  for (const id of serverDecks()) {
    if (allStale || stale.has(id)) {
      const cards = serverCards(id, book.inDeck(id));
      if (!cards.length) continue;
      texts.set(id, JSON.stringify(cards));
      const ready = cards.filter((c) => !c.reserved);
      studied.push(...ready);
      reserves[id] = cards.length - ready.length;
    } else {
      if (!chunks.has(id)) continue;
      studied.push(...serverCards(id, book.studied(id)).filter((c) => !c.reserved));
      reserves[id] = book.sizes(id).reserve;
      // Unsent changes may have moved cards on or off the reserve here.
      for (const [cardId, json] of touched) {
        const c = book.get(cardId);
        const was = JSON.parse(json);
        if (c?.deckId === id && c.reserved) reserves[id]--;
        if (was?.deckId === id && was.reserved) reserves[id]++;
      }
    }
    known.push(id);
  }
  const gone = [...chunks].filter((id) => !known.includes(id));
  const from = copyTag;
  const tag = uid();
  const head = { data: copyData(), fingerprint, parts: { ...parts }, voice: server.voice, user, chunks: known, studied: JSON.stringify(studied), reserves, tag };
  chunks = new Set([...chunks, ...known]);
  copyTag = tag;
  return writeParts(who, head, texts, gone, from).then(async (stored) => {
    if (userId !== who || n < copiedWrite) return;
    if (stored === 'changed') {
      // Another tab wrote the copy since: which decks it holds is not known, so all are written.
      allStale = changeCount;
      copyTag = undefined;
      return n === copyWrites ? writeCopyNow() : undefined;
    }
    if (!stored) {
      // A later write may still land; it decides.
      if (n !== copyWrites) return;
      forgetCopy();
      keepPending();
      await deleteCopy(who);
      return;
    }
    copiedWrite = n;
    copied = written;
    if (n === copyWrites) chunks = new Set(known);
    if (allStale <= upTo) allStale = 0;
    for (const list of [behind, stale]) for (const [id, at] of list) if (at <= upTo) list.delete(id);
    keepPending();
  });
}

/** Write the device's copy now if it is behind, as before the page reloads or is put away. */
export const writeCopySoonest = () => (copyTimer || copied !== snapshot ? writeCopyNow() : Promise.resolve());

/** Write the device's copy shortly, once a run of saves has finished. */
function copySoon() {
  clearTimeout(copyTimer);
  copyTimer = setTimeout(writeCopyNow, copyDelay);
  copyTimer.unref?.();
}

// ---- Talking to the server

class Timeout extends Error {
  name = 'TimeoutError';
}

/** `promise`, or a Timeout error once `ms` have passed without it settling. */
function within(promise, ms) {
  let timer;
  const expire = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Timeout('timed out')), ms);
    timer.unref?.();
  });
  return Promise.race([promise, expire]).finally(() => clearTimeout(timer));
}

/**
 * `api/state`, read: its status, the fingerprint from its ETag (Caddy's weak `W/"…-gzip"` form
 * taken back to the plain one), the voice and, on a 200, the state. With a `timeout`, the server
 * must answer within it, and the state must then arrive within BODY_TIMEOUT. Throws when the
 * server cannot be reached in time.
 */
async function askState({ method, headers = {}, body } = {}, timeout) {
  const controller = new AbortController();
  let timer;
  const expire = (ms) =>
    new Promise((_, reject) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        controller.abort();
        reject(new Timeout('timed out'));
      }, ms);
      timer.unref?.();
    });
  const timed = (promise, ms) => (timeout == null ? promise : Promise.race([promise, expire(ms)]));
  try {
    const res = await timed(fetch('api/state', { method, cache: 'no-store', headers, body, signal: controller.signal }), timeout);
    const tag = res.headers.get('ETag');
    const engine = res.headers.get('X-Tts-Engine');
    const got = {
      status: res.status,
      fingerprint: tag ? tag.trim().replace(/^W\//, '').replace(/-(gzip|zstd|br)"$/, '"').replace(/^"|"$/g, '') || null : null,
      voice: engine == null ? undefined : decodeURIComponent(engine) || null,
    };
    if (res.ok) {
      const answer = await timed(res.json(), BODY_TIMEOUT);
      got.stale = answer.stale === true;
      got.parts = answer.parts ?? {};
      got.keep = answer.keep ?? [];
      if (!got.stale) got.data = normalize(answer);
    }
    return got;
  } finally {
    clearTimeout(timer);
  }
}

/** The whole state from the server, as `askState` reads it. */
const getState = (timeout) => askState({ headers: { 'X-Parts': '1' } }, timeout);

/**
 * The state from the server if it is not the one held here (a 304 says it is). When the marks of
 * the decks held are known, only the cards of the others come down, with `keep` naming the rest.
 */
async function getChanges(timeout) {
  if (!Object.keys(parts).length) {
    return askState({ headers: { 'X-Parts': '1', ...(fingerprint && { 'If-None-Match': `"${fingerprint}"` }) } }, timeout);
  }
  if (fingerprint) {
    const got = await askState({ headers: { 'X-Parts': 'have', 'If-None-Match': `"${fingerprint}"` } }, timeout);
    if (!got.stale) return got;
  }
  const got = await askState({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parts }) }, timeout);
  // An older server knows nothing of marks.
  return got.status === 404 || got.status === 405 ? getState(timeout) : got;
}

/** Hold the device's copy as not there: the next write writes all of it. */
function forgetCopy() {
  copied = null;
  behind.clear();
  stale.clear();
  allStale = ++changeCount;
  chunks = new Set();
  copyTag = undefined;
}

/**
 * Take what the server gave as the state it holds: `data`, with its `fingerprint` and `parts`, and
 * the cards of the decks in `keep` as they are here, without unsent changes. The device's copy no
 * longer matches it: `taken` is dropped (the server's data has it) until the copy is written again.
 */
function useState({ data: { cards, ...data }, fingerprint: print = null, parts: marks = {}, keep = [] }) {
  copied = null;
  behind.clear();
  changeCount++;
  if (keep.length) {
    takeBack();
    const kept = new Set(keep);
    for (const id of book.deckIds()) {
      if (kept.has(id)) continue;
      book.forget(id);
      stale.set(id, changeCount);
    }
    for (const c of cards) {
      if (kept.has(c.deckId)) continue;
      book.add(c);
      stale.set(c.deckId, changeCount);
    }
  } else {
    touched.clear();
    book = new CardBook(cards);
    allStale = changeCount;
  }
  state = data;
  parts = marks;
  decksJson = null;
  // Taken after normalize, so the defaults it fills in are not sent back as changes.
  snapshot = { ...snapshotNow([]), cards: new Map() };
  snapshotSavedAt = data.savedAt ?? 0;
  fingerprint = print;
}

/** Take the device's copy, read as `head` and the texts of its decks' cards, as the state. */
function useCopy(head, texts) {
  if (head.chunks) {
    const data = normalize({ ...head.data, cards: [] });
    const ready = groupByDeck(JSON.parse(head.studied).map(complete));
    useState({ data, fingerprint: head.fingerprint, parts: head.parts });
    book = new CardBook([], complete);
    const known = new Set(data.decks.map((d) => d.id));
    head.chunks.forEach((id, i) => {
      if (known.has(id)) book.addText(id, texts[i], ready.get(id) ?? [], head.reserves[id] ?? 0);
    });
    chunks = new Set(head.chunks);
    copyTag = head.tag;
    allStale = 0;
  } else useState({ data: normalize(head.data), fingerprint: head.fingerprint });
  copied = snapshot;
}

/** Who is signed in, or null. */
async function whoAmI() {
  try {
    return (await api.me()).user;
  } catch (error) {
    if (error.message === 'signed-out') return null;
    throw error;
  }
}

/** Forget any earlier session's timers and flags before loading. */
function startOver() {
  clearTimeout(offlineTimer);
  clearTimeout(copyTimer);
  copyTimer = null;
  server.available = false;
  server.signedOut = false;
  server.ok = true;
  server.offline = false;
  pendingInDb = false;
  told = 0;
  forgetCopy();
}

/**
 * Open the signed-in user's state. With a copy on this device for the user last signed in, it
 * opens from that at once, with the changes not yet sent laid over it, and checks the server in
 * the background. Otherwise it loads the state from the server, lays over it any changes this
 * device made for the same user that never reached the server, sends them and keeps a copy.
 * Throws when there is no copy and the server cannot be reached.
 */
export async function load() {
  startOver();
  const last = await lastUser();
  const copy = last?.id ? await readHead(last.id) : null;
  if (copy?.data) {
    try {
      const texts = copy.chunks ? await readCards(last.id, copy) : [];
      userId = last.id;
      user = copy.user ?? last;
      useCopy(copy, texts);
      server.voice = copy.voice ?? null;
      server.available = true;
      const pending = await readPending();
      if (pending?.taken) {
        // What the server took after the copy was written: part of what it holds, so laid over
        // the snapshot as well as the state, and never sent again.
        applyLocal(pending.taken);
        snapshot = { ...snapshotNow([]), cards: new Map() };
        serverTook(new Map([...touched.keys()].map((id) => [id, jsonOf(id)])));
        snapshotSavedAt = pending.taken.savedAt ?? snapshotSavedAt;
        fingerprint = pending.fingerprint ?? null;
        copySoon();
      }
      if (pending?.unsent) applyLocal(pending.unsent);
      checkServer();
      return { signedIn: true, user, fromCopy: true };
    } catch {
      // A copy that cannot be read: load from the server instead.
      startOver();
    }
  }
  const [me, got] = await Promise.all([whoAmI(), getState()]);
  if (!me || got.status === 401) return { signedIn: false };
  if (!got.data) throw new Error(`load failed: ${got.status}`);
  userId = me.id;
  user = { id: me.id, name: me.name, role: me.role };
  useState(got);
  server.voice = got.voice ?? null;
  server.available = true;
  // Read before the copy is written, as writing it keeps again what it lacks. What the server took
  // is in its data already; only what it has not taken is laid over it.
  const pending = (await readPending())?.unsent;
  if (pending) applyLocal(pending);
  await writeCopyNow();
  await setLastUser(user);
  if (pending) flush();
  return { signedIn: true };
}

// The check found the state changed here meanwhile; it looks again once saving is done.
const AGAIN = Symbol('again');

/**
 * Ask the server whether the device's copy is current: a 304 keeps it and sends what is waiting,
 * a 200 takes the new state, lays the changes not yet sent over it and keeps it as the copy.
 * With no answer in time the app is marked offline and the check is tried again later.
 */
export function checkServer() {
  return check().then(() => {});
}

/** The background check; resolves to whether it took a new state from the server. */
function check() {
  if (!server.available || server.signedOut || !userId) return Promise.resolve(false);
  checking ??= (async () => {
    try {
      for (let i = 0; i < 3; i++) {
        const result = await checkOnce();
        if (result !== AGAIN) return result;
        await sending;
      }
      return false;
    } catch (error) {
      // It runs in the background: a fault here must not go unhandled. The copy stays as it was.
      console.error('Checking the server failed:', error?.message ?? error);
      return false;
    } finally {
      checking = null;
    }
  })();
  return checking;
}

async function checkOnce() {
  clearTimeout(offlineTimer);
  const who = userId;
  const before = snapshot;
  let got;
  let me;
  try {
    got = await getChanges(checkTimeout);
    // A new state must be this user's: another person may have logged in since (in another tab).
    if (got.data) me = await within(whoAmI(), checkTimeout);
  } catch {
    if (userId === who && server.available) {
      setOffline(true);
      offlineSoon();
    }
    return false;
  }
  if (userId !== who || !server.available) return false;
  if (got.status === 401 || (got.data && me?.id !== userId)) {
    signOut();
    return false;
  }
  if (got.status === 304) {
    if (got.voice !== undefined && got.voice !== server.voice) {
      server.voice = got.voice;
      copySoon();
    }
    setOffline(false);
    await flush();
    return false;
  }
  if (!got.data) {
    // The server answered but failed; try again later.
    offlineSoon();
    return false;
  }
  // Something was saved or is being saved meanwhile; that is newer than what came back.
  if (writing || snapshot !== before) return AGAIN;
  const later = unsent();
  useState(got);
  if (got.voice !== undefined) server.voice = got.voice;
  if (later) applyLocal(later);
  server.offline = false;
  await writeCopyNow();
  tell();
  await flush();
  return true;
}

/** Check the server again in a while. */
function offlineSoon() {
  clearTimeout(offlineTimer);
  offlineTimer = setTimeout(check, OFFLINE_RETRY);
  offlineTimer.unref?.();
}

function setOffline(offline) {
  if (!offline) clearTimeout(offlineTimer);
  if (server.offline === offline) return;
  server.offline = offline;
  tell();
}

/**
 * Take the state from the server again, as another device may have changed it, unless changes
 * made here are still on their way. Usually a 304. Tells the listener when it did.
 */
export async function refresh() {
  if (!server.available || server.signedOut || writing || unsent()) return false;
  return check();
}

/**
 * Send what is left, waiting for a save already on its way, then log out and forget this user's
 * copy and the changes kept in the browser. Throws Error('unsaved'), staying signed in with those
 * changes kept, when the server has not taken them all, and Error('signed-out') when the session
 * had already ended. `endpoint` is this device's push endpoint, if it has one, so the server stops
 * sending it reminders.
 */
export async function logOut(endpoint) {
  await flush();
  if (server.signedOut) throw new Error('signed-out');
  if (unsent()) throw new Error('unsaved');
  await api.logOut(endpoint);
  // Anything changed while logging out stays kept for this user's next login, measured from what
  // the server holds, as the copy is about to go.
  copied = null;
  keepPending();
  const gone = userId;
  startOver();
  userId = null;
  user = null;
  useState({ data: { ...emptyState(), cards: [] } });
  await deleteCopy(gone);
  await setLastUser(null);
}

function setOk(ok) {
  if (server.ok === ok) return;
  server.ok = ok;
  tell();
}

/**
 * The session has ended. The changes not yet sent stay kept for this user's next login, and
 * opening the app again goes to the log-in page rather than this user's copy.
 */
function signOut() {
  server.signedOut = true;
  keepPending();
  setLastUser(null);
  tell();
}

/**
 * Some changes were refused: start again from what the server holds, then lay over it the
 * changes made since `sent` was sent (with `sentCards`, the cards in it), except those to the ids in `refused`. Returns whether
 * the state was reloaded.
 */
async function reload(sent, sentCards, refused) {
  let got;
  try {
    got = await getState();
  } catch {
    return false;
  }
  if (got.status === 401) {
    signOut();
    return false;
  }
  if (!got.data) return false;
  const before = new Map([...touched, ...sentCards]);
  const later = changesBetween({ ...sent, cards: existing(before) }, snapshotNow(before.keys()), state.savedAt);
  useState(got);
  if (got.voice !== undefined) server.voice = got.voice;
  if (later) applyLocal(later, refused);
  copySoon();
  tell('Some changes could not be saved');
  return true;
}

/**
 * Send the server what changed since it last saved. Each change is read when it is sent, and
 * only what was sent counts as saved, so edits made meanwhile go in the next request.
 * A failure to reach the server is retried every 5 seconds. Resolves when nothing is on its way,
 * waiting for a save already being sent.
 */
export function flush() {
  if (!server.available || server.signedOut) return Promise.resolve();
  if (writing) {
    dirty = true;
    return sending;
  }
  writing = true;
  sending = send();
  return sending;
}

/** Send changes until none are left or sending fails. */
async function send() {
  clearTimeout(retry);
  do {
    dirty = false;
    const sentCards = new Map([...touched.keys()].map((id) => [id, jsonOf(id)]));
    const next = snapshotNow();
    const changes = changesBetween({ ...snapshot, cards: existing(touched) }, next, state.savedAt);
    if (!changes) break;
    // A long review log goes up a part at a time: entries left out stay unsent for the next round.
    if (changes.reviews?.length > REVIEWS_PER_SYNC) {
      for (const r of changes.reviews.slice(REVIEWS_PER_SYNC)) next.reviews.delete(r.id);
      changes.reviews = changes.reviews.slice(0, REVIEWS_PER_SYNC);
      dirty = true;
    }
    let reached = false;
    try {
      const res = await fetch('api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // `base` lets the server say whether the copy here, with these changes, is now its own.
        body: JSON.stringify(fingerprint ? { ...changes, base: fingerprint } : changes),
      });
      reached = true;
      setOffline(false);
      if (res.status === 401) {
        signOut();
        break;
      }
      // Any other refusal of the whole request would only be refused again: start over.
      const refusedAll = res.status >= 400 && res.status < 500 && res.status !== 429;
      if (!res.ok && !refusedAll) throw new Error(`save failed: ${res.status}`);
      const result = refusedAll ? { rejected: idsOf(changes) } : await res.json();
      const { rejected = [] } = result;
      // Without a fingerprint back, the server changed something or the copy was behind: the
      // next check downloads the whole state.
      fingerprint = refusedAll ? null : (result.fingerprint ?? null);
      if (!refusedAll) {
        snapshot = { ...next, cards: new Map() };
        snapshotSavedAt = changes.savedAt;
        serverTook(sentCards);
        for (const id of changes.deletedDecks ?? []) delete parts[id];
        for (const [id, mark] of Object.entries(result.parts ?? {})) if (mark) parts[id] = mark;
        forgetSentReviews();
        copySoon();
      }
      setOk(true);
      if (refusedAll || rejected.length) {
        if (!(await reload(next, sentCards, new Set(rejected)))) {
          if (server.signedOut) break;
          throw new Error('reload failed');
        }
        dirty = true;
      }
    } catch {
      if (!reached) setOffline(true);
      setOk(false);
      retry = setTimeout(flush, 5000);
      retry.unref?.();
      break;
    }
  } while (dirty && !server.signedOut);
  writing = false;
  keepPending();
}

/**
 * The server keeps the review log, so entries and undone ids it has taken are dropped here, from
 * the state and the snapshot alike, and each save does not go over them all again. Undoing a
 * dropped entry still works: its id goes on `reviewsUndone` and is sent.
 */
function forgetSentReviews() {
  state.reviews = state.reviews.filter((r) => !snapshot.reviews.has(r.id));
  state.reviewsUndone = state.reviewsUndone.filter((id) => !snapshot.reviewsUndone.has(id));
  snapshot.reviews.clear();
  snapshot.reviewsUndone.clear();
}

// Back online, check at once; and a copy that is behind is written as the page is put away or
// goes. iOS can end a hidden Home Screen app without a pagehide, so hiding it is enough.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => checkServer());
  window.addEventListener('pagehide', () => writeCopySoonest());
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') writeCopySoonest();
  });
}

function save() {
  decksJson = null;
  saveCards();
}

/** Save a change to cards and figures alone, which leaves every deck as it was. */
function saveCards() {
  state.savedAt = Date.now();
  keepPending();
  flush();
}

const CARD_KEYS = [...Object.keys(newSchedule(0)), 'front', 'back'];

/** A card with every field it needs. */
const complete = (c) => (CARD_KEYS.every((key) => key in c) ? c : { ...newSchedule(c.created ?? Date.now()), front: '', back: '', ...c });

function groupByDeck(cards) {
  const out = new Map();
  for (const c of cards) {
    if (!out.has(c.deckId)) out.set(c.deckId, []);
    out.get(c.deckId).push(c);
  }
  return out;
}

function normalize(data) {
  if (!data || !Array.isArray(data.decks) || !Array.isArray(data.cards)) {
    throw new Error('Not a valid backup file');
  }
  const decks = data.decks
    .filter((d) => d && d.id && typeof d.name === 'string')
    // A deck's owner can set the auto-play its people start with; their own choice still wins.
    .map((d) => ({ ...DECK_DEFAULTS, created: Date.now(), ...(SPEAK_SIDES.includes(d.speakDefault) && { speak: d.speakDefault }), ...d }));
  const ids = new Set(decks.map((d) => d.id));
  const cards = data.cards
    .filter((c) => c && c.id && ids.has(c.deckId))
    .map(complete);
  return {
    ...emptyState(),
    savedAt: data.savedAt ?? 0,
    daily: data.daily ?? {},
    log: data.log ?? {},
    time: data.time ?? {},
    settings: data.settings ?? {},
    decks,
    cards,
    // The review log lives on the server; a loaded state starts with none of its own.
    reviews: [],
    reviewsUndone: [],
  };
}

const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

export { dayKey };

// ---- Settings -------------------------------------------------------------

export const setting = (name) => state.settings[name];

export function setSetting(name, value) {
  state.settings[name] = value;
  save();
}

// ---- Decks ----------------------------------------------------------------

export const decks = () => state.decks;
export const deck = (id) => state.decks.find((d) => d.id === id);

// A deck given by the admin (`assigned: true`, from its owner `from`) is studied like any other,
// but its cards and these deck fields are the owner's, as listed in server/fields.js.
const SHARED_DECK_KEYS = ['name', 'created', 'ankiId', 'frontLang', 'backLang', 'saveAudio', 'groups', 'urdu', 'topics', 'topicsAt', 'deletedGroupIds', 'deletedTopicIds', 'writing', 'listening', 'speakDefault'];

// Of those, a person may set these for themselves on a given deck. Their choices are kept in the
// deck's `custom`; `original` holds the owner's, which a field they have not set follows.
const CUSTOM_DECK_KEYS = ['name', 'frontLang', 'backLang', 'saveAudio'];

/** Whether a deck is the person's own to change for everyone: not one given by the admin. */
export const editable = (deckId) => !deck(deckId)?.assigned;

// Where a person keeps their own text for a card side in a deck given to them, as in server/fields.js.
const OWN_SIDES = { front: 'ownFront', back: 'ownBack' };

/**
 * Whether a card is the person's to delete, move and file: it is in a deck of theirs, or they
 * added it (`mine`) to a given one. The sides of the owner's cards in a given deck can still be
 * edited, which changes only this person's copy (see `updateCard`).
 */
export const cardEditable = (c) => Boolean(c) && (c.mine === true || editable(c.deckId));

// A card someone adds to a given deck is theirs alone, and says so.
const mineFlag = (deckId) => (editable(deckId) ? {} : { mine: true });

function mustEdit(deckId) {
  if (!editable(deckId)) throw new Error('read-only deck');
}

function mustEditCard(c) {
  if (!cardEditable(c)) throw new Error('read-only deck');
}

export function createDeck({ name, ...options }) {
  const d = { ...DECK_DEFAULTS, ...options, id: uid(), name, created: Date.now() };
  state.decks.push(d);
  save();
  return d;
}

/**
 * Change a deck's settings. On a given deck, its name, languages and audio choice change for this
 * person alone; one set back to the owner's follows the owner's again.
 */
export function updateDeck(id, patch) {
  const d = deck(id);
  const own = editable(id);
  if (SHARED_DECK_KEYS.some((key) => key in patch && (own || !CUSTOM_DECK_KEYS.includes(key)))) mustEdit(id);
  if (!own) {
    const original = { ...DECK_DEFAULTS, ...d.original };
    const custom = { ...d.custom };
    for (const key of CUSTOM_DECK_KEYS) {
      if (!(key in patch) || patch[key] === d[key]) continue;
      if (patch[key] === original[key]) delete custom[key];
      else custom[key] = patch[key];
    }
    if (Object.keys(custom).length) d.custom = custom;
    else delete d.custom;
  }
  Object.assign(d, patch);
  save();
}

/**
 * Save FSRS weights fitted to the person's answers on a deck: `fsrsParams` (FSRS-6) and
 * `fsrs7Params` (FSRS-7). A model left out is left alone; null takes its weights away.
 */
export function setFittedWeights(id, weights) {
  const d = deck(id);
  for (const key of ['fsrsParams', 'fsrs7Params']) {
    if (!(key in weights)) continue;
    if (weights[key] === null) delete d[key];
    else d[key] = weights[key];
  }
  save();
}

// Hiding a deck takes it off the home page's list and today's figures. It is the user's own
// choice, kept per user like the deck's other personal settings.
export const isHidden = (d) => d?.hidden === true;

export function setHidden(id, hidden) {
  const d = deck(id);
  if (hidden) d.hidden = true;
  else delete d.hidden;
  save();
}

// ---- Folders --------------------------------------------------------------

// Folders group decks on the person's own home page, and may sit inside other folders. The
// list is kept flat in their settings, in display order among siblings, so it follows them
// between devices. A folder's `parent` is the id of the folder it sits in, absent at the top
// level. A deck's folder is its personal pref `folder`, absent when the deck is loose.

// At most this many folders, and this long a name (the name field's maxLength).
export const MAX_FOLDERS = 50;
const MAX_FOLDER_NAME = 80;

/** The person's folders, in display order. A malformed list, or entry, counts as none. */
export function folders() {
  const list = setting('folders');
  return Array.isArray(list) ? list.filter((f) => f && typeof f.id === 'string' && typeof f.name === 'string') : [];
}

function folderName(name) {
  const trimmed = String(name ?? '').trim().slice(0, MAX_FOLDER_NAME).trim();
  if (!trimmed) throw new Error('empty-name');
  return trimmed;
}

const folderById = (id) => folders().find((f) => f.id === id);

/**
 * The folder the folder `id` sits in, or null at the top level. A parent that is gone (deleted
 * on another device, or by an older copy of the app) or that would make a loop counts as the
 * top level, so no folder is ever lost from the page.
 */
export function folderParent(id) {
  const byId = new Map(folders().map((f) => [f.id, f]));
  const seen = new Set([id]);
  for (let at = byId.get(id)?.parent; at !== undefined; at = byId.get(at).parent) {
    if (!byId.has(at) || seen.has(at)) return null;
    seen.add(at);
  }
  return byId.get(id)?.parent ?? null;
}

/** Every folder in page order, each folder's own folders just under it, with its depth (0 at the top level). */
export function folderTree() {
  const list = folders();
  const parents = new Map(list.map((f) => [f.id, folderParent(f.id)]));
  const walk = (parent, depth) =>
    list.filter((f) => parents.get(f.id) === parent).flatMap((folder) => [{ folder, depth }, ...walk(folder.id, depth + 1)]);
  return walk(null, 0);
}

/** The folder's id and those of every folder inside it, at any depth. */
export function folderInside(id) {
  const inside = new Set([id]);
  for (const { folder } of folderTree()) if (inside.has(folderParent(folder.id))) inside.add(folder.id);
  return inside;
}

/** Make a folder at the end of the list, inside `parentId` when that folder exists. Names may repeat; ids tell them apart. */
export function createFolder(name, parentId = null) {
  if (folders().length >= MAX_FOLDERS) throw new Error('too-many-folders');
  const folder = { id: uid(), name: folderName(name) };
  if (parentId && folderById(parentId)) folder.parent = parentId;
  setSetting('folders', [...folders(), folder]);
  return folder;
}

/**
 * Put a folder inside `parentId` (null: at the top level), last among the folders there. A
 * folder can't go inside itself or a folder inside it. Returns whether it moved.
 */
export function moveFolder(id, parentId) {
  const folder = folderById(id);
  if (!folder || (parentId && (!folderById(parentId) || folderInside(id).has(parentId)))) return false;
  const { parent, ...moved } = folder;
  if (parentId) moved.parent = parentId;
  setSetting('folders', [...folders().filter((f) => f.id !== id), moved]);
  return true;
}

/**
 * Put a folder just before or after the folder `besideId`, in whatever folder that one sits in
 * (or the top level). Never beside a folder inside it. Returns whether it could.
 */
export function placeFolder(id, besideId, after) {
  const folder = folderById(id);
  if (!folder || !folderById(besideId) || folderInside(id).has(besideId)) return false;
  const { parent, ...moved } = folder;
  const up = folderParent(besideId);
  if (up) moved.parent = up;
  // The list is flat, in order among siblings, so a place beside one of them is enough.
  const list = folders().filter((f) => f.id !== id);
  list.splice(list.findIndex((f) => f.id === besideId) + (after ? 1 : 0), 0, moved);
  setSetting('folders', list);
  return true;
}

/** The folder just above (`step` -1) or below (1) a folder, among those it sits with, or undefined. */
export function folderNeighbour(id, step) {
  const up = folderParent(id);
  const siblings = folders().filter((f) => folderParent(f.id) === up);
  const at = siblings.findIndex((f) => f.id === id);
  return at < 0 ? undefined : siblings[at + step];
}

export function renameFolder(id, name) {
  const trimmed = folderName(name);
  if (!folders().some((f) => f.id === id)) return;
  setSetting('folders', folders().map((f) => (f.id === id ? { ...f, name: trimmed } : f)));
}

/**
 * Remove a folder. What it held moves up one level, to the folder it sat in or the top level:
 * nothing is ever deleted or hidden. Returns how many decks and folders moved.
 */
export function deleteFolder(id) {
  const up = folderParent(id);
  const moved = { decks: 0, folders: 0 };
  // The folder's decks keep their order among themselves, after the decks already there.
  const movedDecks = byHomeOrder(state.decks.filter((d) => folderOf(d) === id));
  for (const d of movedDecks) {
    if (up) d.folder = up;
    else delete d.folder;
    delete d.homeOrder;
    moved.decks++;
  }
  const kept = folders()
    .filter((f) => f.id !== id)
    .map((f) => {
      if (folderParent(f.id) !== id) return f;
      moved.folders++;
      const { parent, ...rest } = f;
      return up ? { ...rest, parent: up } : rest;
    });
  setSetting('folders', kept);
  if (movedDecks.length) {
    const groups = homeGroups(state.decks);
    const group = up ? folderNode(groups, up)?.decks ?? [] : groups.loose;
    const movedIds = new Set(movedDecks.map((d) => d.id));
    reorderDecks([...group.filter((d) => !movedIds.has(d.id)), ...movedDecks].map((d) => d.id));
  }
  return moved;
}

/** File a deck in a folder, or take it out with null. A deck that changes group goes to the end of it. */
export function setDeckFolder(deckId, folderId) {
  const d = deck(deckId);
  if (!d) return;
  if ((d.folder ?? null) !== (folderId ?? null)) delete d.homeOrder; // its old place was in another group
  if (folderId) d.folder = folderId;
  else delete d.folder;
  save();
}

/**
 * File several decks in a folder at once (null: out of their folders), in the order given:
 * last in that group, or just before or after the deck `at.id`. Ids that are no longer
 * shown decks are skipped. Returns how many decks moved.
 */
export function moveDecks(ids, folderId, at) {
  // A folder gone meanwhile (deleted on another device) leaves the decks loose.
  if (folderId && !folders().some((f) => f.id === folderId)) folderId = null;
  const moving = ids.map(deck).filter((d) => d && !isHidden(d));
  for (const d of moving) {
    if ((d.folder ?? null) !== (folderId ?? null)) delete d.homeOrder;
    if (folderId) d.folder = folderId;
    else delete d.folder;
  }
  const groups = homeGroups(state.decks);
  const group = folderId ? folderNode(groups, folderId)?.decks ?? [] : groups.loose;
  const movingIds = new Set(moving.map((d) => d.id));
  const order = group.map((d) => d.id).filter((id) => !movingIds.has(id));
  const place = at && order.includes(at.id) ? order.indexOf(at.id) + (at.after ? 1 : 0) : order.length;
  order.splice(place, 0, ...moving.map((d) => d.id));
  reorderDecks(order);
  return moving.length;
}

/** The deck's folder id, or null when it has none or its folder no longer exists. */
export const folderOf = (d) => (d?.folder && folders().some((f) => f.id === d.folder) ? d.folder : null);

/**
 * Number decks by their place in ids, as their personal `homeOrder`. Ids that are not decks
 * are ignored. A deck's folder is untouched.
 */
export function reorderDecks(ids) {
  ids.forEach((id, i) => {
    const d = deck(id);
    if (d) d.homeOrder = i;
  });
  save();
}

/** A stable sort by homeOrder; decks without one come last, in the order given. */
const byHomeOrder = (list) => [...list].sort((a, b) => {
  const x = a.homeOrder ?? Infinity;
  const y = b.homeOrder ?? Infinity;
  return x === y ? 0 : x < y ? -1 : 1; // not x - y, which is NaN for two Infinitys
});

/**
 * The home page's grouping: the top-level folders in list order (empty ones too), each with
 * the folders inside it as `folders` and its own decks, then loose decks. Each group of decks
 * is sorted by homeOrder and otherwise in the order given. A hidden deck goes only under
 * hidden, whatever its folder.
 */
export function homeGroups(list) {
  const hidden = list.filter(isHidden);
  const shown = list.filter((d) => !isHidden(d));
  const all = folders();
  const parents = new Map(all.map((f) => [f.id, folderParent(f.id)]));
  const nodes = (parent) =>
    all.filter((f) => parents.get(f.id) === parent).map((folder) => ({
      folder,
      folders: nodes(folder.id),
      decks: byHomeOrder(shown.filter((d) => folderOf(d) === folder.id)),
    }));
  return {
    folders: nodes(null),
    loose: byHomeOrder(shown.filter((d) => folderOf(d) === null)),
    hidden,
    shown, // every deck not hidden, in the list's order: what today's figures count
  };
}

/** The folder `id`'s node anywhere in `homeGroups`' tree, or null. */
export function folderNode(groups, id) {
  const find = (nodes) => {
    for (const node of nodes) {
      const found = node.folder.id === id ? node : find(node.folders);
      if (found) return found;
    }
    return null;
  };
  return find(groups.folders);
}

export function deleteDeck(id) {
  mustEdit(id);
  state.decks = state.decks.filter((d) => d.id !== id);
  discard(book.inDeck(id));
  save();
}

// ---- Cards ----------------------------------------------------------------

export const card = (id) => book.get(id);
export const cardsIn = (deckId) => book.inDeck(deckId);
/** The cards that may have `word` in them, in every deck. */
export const cardsMentioning = (word) => book.mentioning(word);

// A card on reserve (`reserved: true`) is kept out of study until it is pulled in.
const reserveFlag = (reserved) => (reserved ? { reserved: true } : {});

/** Add a card to a deck. In a given deck it is the person's own: nobody else sees it. */
export function addCard(deckId, front, back, now = Date.now(), { reserved = false } = {}) {
  const c = { id: uid(), deckId, front, back, created: now, updated: now, ...newSchedule(now), ...reserveFlag(reserved), ...mineFlag(deckId) };
  insert(c);
  save();
  return c;
}

/**
 * Add many cards at once from `[front, back]` pairs. Returns how many were added. With `topicKey`
 * (from a topic file's name), every card is placed in that topic, which is made if it is new. A
 * given deck's topics are its owner's, so there only a topic it already has is used.
 */
export function addCards(deckId, pairs, now = Date.now(), { reserved = false, topicKey } = {}) {
  const topic = topicKey && (editable(deckId) ? ensureTopic(deckId, topicKey, now) : (deck(deckId).topics ?? []).find((t) => t.key === topicKey));
  const place = topic ? { topic: topic.id, topicBy: 'file', topicAt: now } : {};
  pairs.forEach(([front, back], i) => {
    // Stagger creation times so the cards keep the order they had in the file.
    const created = now + i;
    insert({ id: uid(), deckId, front, back, created, updated: created, ...newSchedule(now), ...reserveFlag(reserved), ...place, ...mineFlag(deckId) });
  });
  save();
  return pairs.length;
}

/**
 * Add decks read from an Anki file by the server, with every card's schedule as it was.
 * Importing the same file again adds only the cards that are not here yet. With `reserved`,
 * the new cards go on their deck's reserve, in Anki's order; cards already being studied keep
 * their schedule. With `topics`, cards go in the topics their Anki tags name (`tagTopic`), which are
 * made, with their groups, where the deck has none of that name. Returns how many cards were added; a `touched` Set collects the ids of the decks that got cards, and a `created` Set those of the decks it made.
 */
export function importAnkiDecks(imported, now = Date.now(), { reserved = false, topics = true, touched, created } = {}) {
  const known = ankiCardIds();
  let added = 0;
  for (const { ankiId, name, settings, cards } of imported) {
    const fresh = cards.filter((c) => !known.has(c.ankiId));
    if (!fresh.length) continue;
    // A given deck from the same file is the owner's; the import makes a deck of your own.
    let d = state.decks.find((x) => x.ankiId === ankiId && editable(x.id));
    if (!d) {
      d = { ...DECK_DEFAULTS, ...settings, id: uid(), name, ankiId, created: now };
      state.decks.push(d);
      created?.add(d.id);
    }
    const topicOf = topicPlacer(d, now);
    // Behind a reserve that was rearranged, whatever the cards' age; otherwise by age.
    let end = reserved && cardsIn(d.id).some((c) => c.order !== undefined) ? endOfReserve(d.id) : null;
    for (const { history = [], tagTopic, ...c } of fresh) {
      const place = topics && tagTopic ? { topic: topicOf(tagTopic), topicBy: 'file', topicAt: now } : {};
      const card = { ...newSchedule(now), ...c, ...place, id: uid(), deckId: d.id, ...reserveFlag(reserved && c.state === State.New) };
      if (card.reserved && end !== null) card.order = end++;
      insert(card);
      // Anki's answers to the card join the review log.
      for (const h of history) {
        state.reviews.push({ id: uid(), cardId: card.id, deckId: d.id, scheduler: null, retention: null, ...h });
      }
    }
    added += fresh.length;
    touched?.add(d.id);
  }
  if (added) save();
  return added;
}

/**
 * A function giving the id of a deck's topic for `{ group, name }`, making the topic and its group
 * when the deck has none of that name (in any case). The caller saves.
 */
function topicPlacer(d, now) {
  const key = (groupId, name) => `${groupId ?? ''}|${name.toLowerCase()}`;
  const groups = new Map((d.groups ?? []).map((g) => [g.name.toLowerCase(), g.id]));
  const topics = new Map((d.topics ?? []).map((t) => [key(t.groupId, t.name), t.id]));
  return ({ group, name }) => {
    let groupId = group ? groups.get(group.toLowerCase()) : null;
    if (group && !groupId) {
      groupId = uid();
      (d.groups ??= []).push({ id: groupId, name: group });
      groups.set(group.toLowerCase(), groupId);
      d.topicsAt = now;
    }
    if (!topics.has(key(groupId, name))) {
      const topic = { id: uid(), name, groupId, by: 'file' };
      (d.topics ??= []).push(topic);
      topics.set(key(groupId, name), topic.id);
      d.topicsAt = now;
    }
    return topics.get(key(groupId, name));
  };
}

/** Anki's ids of the cards already imported. */
export const ankiCardIds = () => new Set(book.all().map((c) => c.ankiId).filter(Boolean));

/** The incoming Anki decks an import would make here: those with new cards and no deck of yours yet. */
export function newAnkiDecks(imported) {
  const known = ankiCardIds();
  return imported.filter(
    ({ ankiId, cards }) => cards.some((c) => !known.has(c.ankiId)) && !state.decks.some((x) => x.ankiId === ankiId && editable(x.id)),
  );
}

/**
 * Where the cards of an Anki file that are already here live: `[{ deck, cards }]`, one entry
 * per deck holding some, by that deck's name here. A file whose cards reuse another deck's
 * ids is otherwise silently skipped.
 */
export function ankiDuplicates(imported) {
  const deckOf = new Map(book.all().filter((c) => c.ankiId).map((c) => [c.ankiId, c.deckId]));
  const counts = new Map();
  for (const { cards } of imported) {
    for (const c of cards) {
      const deckId = deckOf.get(c.ankiId);
      if (deckId) counts.set(deckId, (counts.get(deckId) ?? 0) + 1);
    }
  }
  return [...counts].map(([deckId, cards]) => ({ deck: state.decks.find((d) => d.id === deckId)?.name ?? 'a deleted deck', cards }));
}

/** After an edit that may have taken a card off its reserve or put it on: `was` it on before? */
function keepPlace(c, was) {
  if (was === Boolean(c.reserved)) return;
  if (was) {
    c.order = reservePlace(c);
    return;
  }
  if (c.order === undefined) {
    // Looked up as it was before the edit, still off the reserve.
    c.reserved = undefined;
    const place = c.pulled === undefined ? endOfReserve(c.deckId, c) : lostPlaces(c.deckId).get(c);
    c.reserved = true;
    if (place !== undefined) c.order = place;
  }
  delete c.pulled;
}

export function updateCard(id, patch) {
  const c = card(id);
  if (!cardEditable(c)) {
    // The owner's card in a given deck: only this person's copy of its sides changes, where it is.
    if (('deckId' in patch && patch.deckId !== c.deckId) || URDU_FIELDS.some((key) => key in patch)) mustEditCard(c);
    const was = Boolean(c.reserved);
    touch(c);
    for (const [side, key] of Object.entries(OWN_SIDES)) {
      if (side in patch && patch[side] !== c[side]) c[key] = patch[side];
    }
    Object.assign(c, patch);
    keepPlace(c, was);
    saveCards();
    return;
  }
  const from = c.deckId;
  const was = Boolean(c.reserved);
  const moved = patch.deckId && patch.deckId !== from;
  touch(c);
  Object.assign(c, patch, { updated: Date.now() });
  if (moved) {
    delete c.mine;
    Object.assign(c, mineFlag(c.deckId));
    book.moved(c, from);
  }
  // Its place was in the old deck's reserve; in the new one it goes to the end.
  if (moved && hasPlace(c)) c.order = endOfReserve(c.deckId, c);
  keepPlace(c, was);
  saveCards();
}

/** Whether a card is on the reserve or was before, and so has a place in it. */
const hasPlace = (c) => Boolean(c.reserved) || c.order !== undefined || c.pulled !== undefined;

/** The first place behind every card that has one in a deck's reserve, `except` for one card. */
function endOfReserve(deckId, except) {
  let end = -1;
  for (const c of cardsIn(deckId)) if (c !== except && hasPlace(c)) end = Math.max(end, reservePlace(c));
  return end + 1;
}

/**
 * Give back the places of a deck's cards that were pulled in by versions before 26 December 2026,
 * which dropped them. Those numbered a reserve 0, 1, 2…, so each pulled card left a hole; the
 * holes go to the cards in the order they were pulled in. When there are fewer holes than cards,
 * the reserve was renumbered since, and only the cards pulled last left one. Returns card → place.
 */
function lostPlaces(deckId) {
  const lost = [];
  const taken = new Set();
  let last = -1;
  for (const c of cardsIn(deckId)) {
    if (!c.reserved && c.order === undefined && c.pulled !== undefined) lost.push(c);
    // Larger numbers are places by age, in milliseconds.
    if (c.order === undefined || c.order > 1e9) continue;
    taken.add(c.order);
    last = Math.max(last, c.order);
  }
  const holes = [];
  if (lost.length) for (let i = 0; i < last; i++) if (!taken.has(i)) holes.push(i);
  lost.sort((a, b) => a.pulled - b.pulled);
  return new Map(lost.slice(-holes.length || lost.length).map((c, i) => [c, holes[i]]));
}

/**
 * Put the reserve cards in `list` in that order. They share out the places they already hold, so
 * the places kept for cards pulled in stay right, and those cards, whose progress another device
 * may be changing, are not touched.
 */
function arrange(list) {
  const places = list.map(reservePlace).sort((a, b) => a - b);
  // Two cards can hold the same place; a sliver between them keeps the order given.
  for (let i = 1; i < places.length; i++) if (places[i] <= places[i - 1]) places[i] = places[i - 1] + 2 ** -10;
  list.forEach((c, i) => {
    if (reservePlace(c) === places[i]) return;
    touch(c);
    c.order = places[i];
  });
}

/** A deck's reserve in the order its cards are pulled in: as arranged, otherwise oldest first. */
export const reserveIn = (deckId) => cardsIn(deckId).filter((c) => c.reserved).sort(byReserveOrder);

/**
 * Move cards of a deck's reserve together to a new place in it, keeping their own order:
 * just `before` or `after` the card with that id, or to the end when neither is given.
 * Returns how many moved.
 */
export function moveInReserve(deckId, ids, { before, after } = {}) {
  const moving = new Set(ids);
  const all = reserveIn(deckId);
  const moved = all.filter((c) => moving.has(c.id));
  if (!moved.length) return 0;
  const rest = all.filter((c) => !moving.has(c.id));
  const anchor = rest.findIndex((c) => c.id === (before ?? after));
  rest.splice(anchor < 0 ? rest.length : anchor + (before ? 0 : 1), 0, ...moved);
  arrange(rest);
  save();
  return moved.length;
}

/** Turn a deck's whole reserve around, so the last card is pulled in first. Returns how many cards it holds. */
export function reverseReserve(deckId) {
  const all = reserveIn(deckId).reverse();
  arrange(all);
  save();
  return all.length;
}

/**
 * Move up to `n` cards from the front of a deck's reserve in with its new cards, where
 * they wait behind the new cards already there, in the order they had. Returns how many moved.
 * With a study `filter` (see `resolveFilter`), only reserve cards in it count: the first `n` of them.
 */
export function pullFromReserve(deckId, n = Infinity, now = Date.now(), filter) {
  const d = deck(deckId);
  const set = resolveFilter(d, filter);
  return pullIn(reserveIn(deckId).filter((c) => inFilter(c, set, d)).slice(0, Math.max(0, n)), now);
}

/**
 * Move the reserve cards named in with their decks' new cards, in the order they had on the
 * reserve, behind the new cards already there. Cards not on reserve are skipped. Returns how many moved.
 */
export function pullCards(ids, now = Date.now()) {
  const named = new Set(ids);
  const deckIds = [...new Set(ids.map(card).filter((c) => c?.reserved).map((c) => c.deckId))];
  return pullIn(deckIds.flatMap((deckId) => reserveIn(deckId).filter((c) => named.has(c.id))), now);
}

function pullIn(pulled, now) {
  pulled.forEach((c, i) => {
    touch(c);
    c.order = reservePlace(c); // kept, for returnToReserve
    delete c.reserved;
    c.pulled = now + i;
  });
  if (pulled.length) saveCards();
  return pulled.length;
}

/**
 * Put the cards named back on their deck's reserve: each in the place it was pulled in from, or,
 * if it was never on the reserve, at the end in the order given.
 * A card already studied starts over as a new card, since the reserve holds only those.
 * Cards already on reserve are skipped. Returns how many went back.
 */
export function returnToReserve(ids, now = Date.now()) {
  const back = ids.map(card).filter((c) => c && !c.reserved);
  const ends = new Map();
  const lost = new Map();
  for (const c of back) {
    if (c.order === undefined && c.pulled !== undefined && !lost.has(c.deckId)) lost.set(c.deckId, lostPlaces(c.deckId));
    if (!hasPlace(c) && !ends.has(c.deckId)) ends.set(c.deckId, endOfReserve(c.deckId));
  }
  for (const c of back) {
    touch(c);
    if (!hasPlace(c)) {
      c.order = ends.get(c.deckId);
      ends.set(c.deckId, c.order + 1);
    }
    const place = c.order === undefined ? lost.get(c.deckId)?.get(c) : undefined;
    if (place !== undefined) c.order = place;
    if (c.state !== State.New) Object.assign(c, newSchedule(now));
    delete c.pulled;
    c.reserved = true;
    c.updated = now;
  }
  if (back.length) save();
  return back.length;
}

/**
 * Add a reversed copy of each card named, its back as the front, to the end of its deck's
 * reserve. A copy is marked `reversed`, so each side is still read in its own language.
 * Cards whose reverse is already in their deck are skipped. In a given deck the copies are the
 * person's own. Returns the cards added.
 */
export function addReversed(ids, now = Date.now()) {
  const key = (deckId, front, back) => [deckId, front, back].map((text) => text.trim().toLowerCase()).join('\n');
  const named = ids.map(card).filter(Boolean);
  const known = new Set([...new Set(named.map((c) => c.deckId))].flatMap(cardsIn).map((c) => key(c.deckId, c.front, c.back)));
  const added = [];
  for (const c of named) {
    const copy = key(c.deckId, c.back, c.front);
    if (known.has(copy)) continue;
    known.add(copy);
    // Stagger creation times so the copies keep the order of their originals.
    const created = now + added.length;
    added.push({ id: uid(), deckId: c.deckId, front: c.back, back: c.front, created, updated: created, ...newSchedule(now), reserved: true, ...(!c.reversed && { reversed: true }), ...mineFlag(c.deckId) });
  }
  added.forEach(insert);
  if (added.length) save();
  return added;
}

/** Delete several cards at once. Returns how many were deleted. */
export function deleteCards(ids) {
  const doomed = [...new Set(ids.map(card).filter(Boolean))];
  for (const c of doomed) mustEditCard(c);
  discard(doomed);
  if (doomed.length) save();
  return doomed.length;
}

/** The group a card is listed under: 'reserve', 'new', 'learning', 'due' or 'later'. */
export function cardGroup(c, now = Date.now()) {
  if (c.reserved) return 'reserve';
  if (c.state === State.New) return 'new';
  if (isLearning(c)) return 'learning';
  return c.due < nextDayAt(now) ? 'due' : 'later';
}

const SORTS = {
  newest: (a, b) => b.created - a.created,
  oldest: (a, b) => a.created - b.created,
  front: (a, b) => a.front.localeCompare(b.front, undefined, { sensitivity: 'base' }),
  lapses: (a, b) => b.lapses - a.lapses || b.created - a.created,
  reserve: (a, b) => Boolean(b.reserved) - Boolean(a.reserved) || (a.reserved ? byReserveOrder(a, b) : b.created - a.created),
};

/**
 * The cards of a deck that pass every filter given, sorted.
 *   text    words to find on either side
 *   groups  card groups to keep (see `cardGroup`); none means all of them
 *   due     'overdue', 'today' (or earlier), 'week' or 'month': when the next review falls.
 *           New and reserve cards have no review coming, so any of these leaves them out.
 *   added   'today', 'week' or 'month': how recently the card was created
 *   lapses  'some' (forgotten at least once) or 'many' (three times or more)
 *   topics  a study filter (see `resolveFilter`: `g:` groups, `t:` topics, `'unsorted'`); none means all
 *   sort    'newest', 'oldest', 'due' (soonest first), 'front' (A to Z), 'lapses' or
 *           'reserve' (the reserve first, in the order it is pulled in)
 */
export function findCards(deckId, { text = '', groups = [], due = 'any', added = 'any', lapses = 'any', topics = [], sort = 'newest' } = {}, now = Date.now()) {
  const q = text.trim().toLowerCase();
  const today = dayStart(now);
  const tomorrow = nextDayAt(now);
  const wanted = new Set(groups);
  const d = deck(deckId);
  const topicSet = resolveFilter(d, topics);
  const scheduled = (c) => !c.reserved && c.state !== State.New;
  const dueBefore = { today: tomorrow, week: tomorrow + 6 * DAY, month: tomorrow + 29 * DAY }[due];
  const addedSince = { today, week: today - 6 * DAY, month: today - 29 * DAY }[added];
  const minLapses = { some: 1, many: 3 }[lapses] ?? 0;
  const dueAt = (c) => (scheduled(c) ? c.due : Infinity);

  return cardsIn(deckId)
    .filter(
      (c) =>
        (!q || `${c.front}\n${c.back}`.toLowerCase().includes(q)) &&
        (!wanted.size || wanted.has(cardGroup(c, now))) &&
        inFilter(c, topicSet, d) &&
        (due !== 'overdue' || (c.state === State.Review && !c.reserved && c.due < today)) &&
        (!dueBefore || (scheduled(c) && c.due < dueBefore)) &&
        (!addedSince || c.created >= addedSince) &&
        c.lapses >= minLapses,
    )
    .sort(sort === 'due' ? (a, b) => dueAt(a) - dueAt(b) || b.created - a.created : (SORTS[sort] ?? SORTS.newest));
}

export function deleteCard(id) {
  const c = card(id);
  if (c) {
    mustEditCard(c);
    discard([c]);
  }
  save();
}

// ---- Topics ---------------------------------------------------------------
// A deck's cards sit in topics, and topics sit in groups (or on their own). Both are the owner's
// content, so in a given deck none of this can change but where the person's own added cards sit.
// None of it touches a card's schedule.

// Stamp a change to the deck's groups or topics, and save.
function touchTopics(d, now) {
  d.topicsAt = now;
  save();
}

export function createGroup(deckId, name, now = Date.now()) {
  mustEdit(deckId);
  const d = deck(deckId);
  const group = { id: uid(), name };
  (d.groups ??= []).push(group);
  touchTopics(d, now);
  return group;
}

export function renameGroup(deckId, groupId, name, now = Date.now()) {
  mustEdit(deckId);
  const d = deck(deckId);
  const group = (d.groups ?? []).find((g) => g.id === groupId);
  if (!group) return;
  group.name = name;
  touchTopics(d, now);
}

// Remember a deleted group or topic id (the most recent 500), so a sync never brings it back.
const remember = (list, id) => [...(list ?? []).filter((x) => x !== id), id].slice(-500);

/** Remove a group. Its topics are kept, outside any group. */
export function deleteGroup(deckId, groupId, now = Date.now()) {
  mustEdit(deckId);
  const d = deck(deckId);
  d.groups = (d.groups ?? []).filter((g) => g.id !== groupId);
  d.deletedGroupIds = remember(d.deletedGroupIds, groupId);
  for (const t of d.topics ?? []) if (t.groupId === groupId) t.groupId = null;
  touchTopics(d, now);
}

/** The topic with this file key, made (named from the key, in its prefix's group) if it is new. */
export function ensureTopic(deckId, key, now = Date.now()) {
  mustEdit(deckId);
  const d = deck(deckId);
  const known = (d.topics ?? []).find((t) => t.key === key);
  if (known) return known;
  const topic = { id: uid(), key, name: readableTopicName(key), groupId: prefixGroup(d, key), by: 'file' };
  (d.topics ??= []).push(topic);
  touchTopics(d, now);
  return topic;
}

export function createTopic(deckId, name, groupId = null, now = Date.now()) {
  mustEdit(deckId);
  const d = deck(deckId);
  const topic = { id: uid(), name, groupId: groupId ?? null, by: 'admin' };
  (d.topics ??= []).push(topic);
  touchTopics(d, now);
  return topic;
}

export function renameTopic(deckId, topicId, name, now = Date.now()) {
  mustEdit(deckId);
  const d = deck(deckId);
  const topic = (d.topics ?? []).find((t) => t.id === topicId);
  if (!topic) return;
  topic.name = name;
  touchTopics(d, now);
}

/** Put a topic in a group, or on its own with `null`. */
export function moveTopic(deckId, topicId, groupId, now = Date.now()) {
  mustEdit(deckId);
  const d = deck(deckId);
  const topic = (d.topics ?? []).find((t) => t.id === topicId);
  if (!topic) return;
  topic.groupId = groupId ?? null;
  touchTopics(d, now);
}

/** Remove a topic. Its cards become unsorted again, and the clearing wins when decks sync. */
export function deleteTopic(deckId, topicId, now = Date.now()) {
  mustEdit(deckId);
  const d = deck(deckId);
  d.topics = (d.topics ?? []).filter((t) => t.id !== topicId);
  d.deletedTopicIds = remember(d.deletedTopicIds, topicId);
  for (const c of cardsIn(deckId)) {
    if (c.topic !== topicId) continue;
    touch(c);
    delete c.topic;
    delete c.topicBy;
    c.topicAt = now;
  }
  touchTopics(d, now);
}

/**
 * Place cards in a topic by hand, or with `null` take them out of any topic. Either way the
 * placement is theirs to keep: the sorter leaves it alone. Returns how many cards changed.
 */
export function setCardsTopic(ids, topicId, now = Date.now()) {
  const cards = ids.map(card).filter(Boolean);
  for (const c of cards) mustEditCard(c);
  for (const c of cards) {
    touch(c);
    if (topicId) c.topic = topicId;
    else delete c.topic;
    c.topicBy = 'manual';
    c.topicAt = now;
  }
  if (cards.length) save();
  return cards.length;
}

/**
 * Take a card out of its topic without marking it as placed by hand (so the sorter may place
 * it), as when it moves to another deck. The time is stamped so the clearing wins a sync.
 */
export function clearCardTopic(id, now = Date.now()) {
  const c = card(id);
  if (!c) return;
  mustEditCard(c);
  touch(c);
  delete c.topic;
  delete c.topicBy;
  c.topicAt = now;
  save();
}

/** How many cards in a deck have no topic (see `effectiveTopic`) and were not left that way by hand. */
export function unsortedCount(deckId) {
  const d = deck(deckId);
  return cardsIn(deckId).filter((c) => !effectiveTopic(d, c) && c.topicBy !== 'manual').length;
}

/**
 * For each topic id (`''` is Unsorted) with cards, what it holds now: `due` learning and review
 * cards, `fresh` new cards (all of them, not only today's allowance) and `reserve` cards.
 */
export function topicCounts(deckId, now = Date.now()) {
  const d = deck(deckId);
  const out = new Map();
  const end = nextDayAt(now);
  for (const c of cardsIn(deckId)) {
    const id = effectiveTopic(d, c);
    const n = out.get(id) ?? { due: 0, fresh: 0, reserve: 0 };
    if (c.reserved) n.reserve++;
    else if (c.state === State.New) n.fresh++;
    else if (c.state === State.Review ? c.due < end : isLearning(c)) n.due++;
    out.set(id, n);
  }
  return out;
}

// ---- Study queue ----------------------------------------------------------

const isLearning = (c) => c.state === State.Learning || c.state === State.Relearning;

// The cards to study today. The new-card allowance is the deck's, whatever the `filter` (a study
// filter, see `resolveFilter`): the filter picks which cards fill it, and none means all of them.
function queue(deckId, now, filter) {
  return queueOf(deck(deckId), book.studied(deckId), dayStart(now), nextDayAt(now), filter);
}

/**
 * How many cards are waiting in a deck today, by kind, and how many it holds in all and on reserve.
 * `tomorrow` counts the same kinds for tomorrow, as `upcoming` does.
 * With a study `filter`, `new`, `learning`, `review` and `total` count only cards in it; the rest
 * stay deck-wide. `newLeft` is the deck's new-card allowance left today, which a filter shares.
 */
export function counts(deckId, now = Date.now(), filter) {
  const q = queue(deckId, now, filter);
  const n = { new: q.fresh.length, learning: q.learning.length, review: q.review.length };
  const { cards, reserve } = book.sizes(deckId);
  const { start, ...tomorrow } = upcoming(deckId, 2, now)[1];
  return {
    ...n,
    total: n.new + n.learning + n.review,
    newLeft: q.allowance,
    tomorrow,
    cards,
    reserve,
  };
}

/**
 * The cards coming up on each of the next `days` days, starting with today, for one deck or,
 * without `deckId`, for all of them. Each day is `{ start, new, learning, review, total }`.
 * Today is what the study queue holds now, overdue cards included. Later days suppose every
 * day's cards are studied: the learning and review cards already scheduled for that day, and new
 * cards at the deck's daily limit until none are left. The reserve is left out, as its cards only
 * come in when pulled, and so are the reviews of cards not yet studied, as their days are not known.
 */
export function upcoming(deckId, days = 30, now = Date.now()) {
  const out = [];
  for (let i = 0, start = dayStart(now); i < days; i++, start = nextDayAt(start)) {
    out.push({ start, new: 0, learning: 0, review: 0, total: 0 });
  }
  for (const d of deckId ? [deck(deckId)] : state.decks) {
    const q = queue(d.id, now);
    out[0].new += q.fresh.length;
    out[0].learning += q.learning.length;
    out[0].review += q.review.length;
    const studied = book.studied(d.id);
    let waiting = studied.filter((c) => c.state === State.New).length - q.fresh.length;
    for (const day of out.slice(1)) {
      const n = Math.min(d.newPerDay, waiting);
      day.new += n;
      waiting -= n;
    }
    for (const c of studied) {
      if (c.state === State.New) continue;
      // Rounded, as a day can be an hour short or long when the clocks change.
      const i = Math.round((dayStart(c.due) - out[0].start) / DAY);
      if (i > 0 && i < days) out[i][isLearning(c) ? 'learning' : 'review']++;
    }
  }
  for (const day of out) day.total = day.new + day.learning + day.review;
  return out;
}

/** The next card to study, or `undefined` when the deck is done for today. `filter` limits it to a study filter. */
export function nextCard(deckId, now = Date.now(), filter) {
  const q = queue(deckId, now, filter);
  if (q.learning[0]?.due <= now) return q.learning[0];
  // Otherwise show waiting learning cards early rather than making the user wait.
  return q.review[0] ?? q.fresh[0] ?? q.learning[0];
}

// Deterministic per card and review, so the intervals shown are the ones applied.
function fuzzFactor(c) {
  let h = 2166136261;
  for (const ch of `${c.id}:${c.reps}`) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), h | 1);
  h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
  return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
}

/** `list` when it is `length` finite numbers, else undefined, so bad weights fall back to the defaults. */
const fittedWeights = (list, length) =>
  Array.isArray(list) && list.length === length && list.every(Number.isFinite) ? list : undefined;

function schedulingOptions(c) {
  const { scheduler, retention, easyInterval, fsrsParams, fsrs7Params } = deck(c.deckId);
  return {
    scheduler,
    retention,
    easyInterval,
    w: fittedWeights(fsrsParams, 21),
    w7: fittedWeights(fsrs7Params, 34),
    fuzz: fuzzFactor(c),
  };
}

// What answering can change on a card; each must come out a real number.
const OUTCOME_KEYS = ['due', 'scheduledDays', 'stability', 'difficulty', 'stability7', 'stabilityFast7', 'difficulty7'];

/**
 * Every rating's outcome for `c`, as `preview` gives it. Weights that are the right size but
 * nonsense (hand-edited, say) can still break the formulas; then the defaults are used instead.
 */
function outcomes(c, now, options = schedulingOptions(c)) {
  const p = preview(c, now, options);
  const sound = [1, 2, 3, 4].every((g) => OUTCOME_KEYS.every((key) => Number.isFinite(p[g][key])));
  if (sound || (!options.w && !options.w7)) return p;
  return preview(c, now, { ...options, w: undefined, w7: undefined });
}

export function previewCard(id, now = Date.now()) {
  return outcomes(card(id), now);
}

// What answering changes on a card, and so what undoing puts back. Its text, deck and the rest
// are left alone, so an edit made between the answer and the undo is kept.
const SCHEDULE_KEYS = [...Object.keys(newSchedule()), 'introduced'];

/**
 * Answer a card, and hand back its scheduling from before the answer, for `restoreCard`.
 * With `count: false` the answer is not added to the day's counts: a card answered again
 * after an undo was already counted, and counts are never lowered.
 */
export function answerCard(id, rating, now = Date.now(), { count = true, duration = null, active = null } = {}) {
  const c = card(id);
  const before = { id: c.id };
  for (const key of SCHEDULE_KEYS) if (key in c) before[key] = structuredClone(c[key]);
  const options = schedulingOptions(c);
  touch(c);
  const next = outcomes(c, now, options)[rating];
  const review = {
    id: uid(),
    cardId: c.id,
    deckId: c.deckId,
    at: now,
    rating,
    state: c.state,
    elapsed: c.lastReview == null ? null : now - c.lastReview,
    duration: duration == null ? null : Math.min(Math.max(0, Math.round(duration)), MAX_DURATION),
    active: active == null ? null : Math.min(Math.max(0, Math.round(active)), MAX_ACTIVE),
    scheduler: options.scheduler ?? null,
    retention: options.retention ?? null,
    intervalBefore: c.scheduledDays ?? null,
    intervalAfter: next.scheduledDays ?? null,
  };
  state.reviews.push(review);
  before.reviewId = review.id;
  if (c.state === State.New) c.introduced = now;
  const kind = c.state !== State.Review ? 0 : c.scheduledDays < MATURE_DAYS ? 1 : 2;
  Object.assign(c, next);
  if (count) {
    const key = dayKey(now);
    state.daily[key] = (state.daily[key] ?? 0) + 1;
    const answers = ((state.log[key] ??= {})[c.deckId] ??= Array(12).fill(0));
    answers[kind * 4 + rating - 1]++;
  }
  // Time really spent counts even on an answer given again after an undo.
  const seconds = Math.round((review.active ?? 0) / 1000);
  if (seconds > 0) {
    const byDeck = (state.time[dayKey(now)] ??= {});
    byDeck[c.deckId] = (byDeck[c.deckId] ?? 0) + seconds;
  }
  saveCards();
  return before;
}

/** Count `ms` of active time on a deck as study time with no answer, as practice does. Nothing else changes. */
export function addStudyTime(deckId, ms, now = Date.now()) {
  const seconds = Math.round(Math.min(Math.max(0, ms), MAX_ACTIVE) / 1000);
  if (seconds <= 0) return;
  const byDeck = (state.time[dayKey(now)] ??= {});
  byDeck[deckId] = (byDeck[deckId] ?? 0) + seconds;
  saveCards();
}

/** Put back a card's scheduling as `answerCard` handed it back, undoing the answer. False when the card is gone. */
export function restoreCard(copy) {
  // The answer leaves the review log even when its card has gone since.
  if (copy.reviewId) {
    state.reviews = state.reviews.filter((r) => r.id !== copy.reviewId);
    state.reviewsUndone.push(copy.reviewId);
  }
  const c = card(copy.id);
  if (!c) {
    if (copy.reviewId) saveCards();
    return false;
  }
  touch(c);
  for (const key of SCHEDULE_KEYS) {
    if (key in copy) c[key] = structuredClone(copy[key]);
    else delete c[key];
  }
  saveCards();
  return true;
}

// ---- Stats and backup -----------------------------------------------------

// A review card is mature once its interval reaches three weeks, as in Anki.
const MATURE_DAYS = 21;

/** The kinds of card an answer is logged under, in the order `statistics` reports them. */
export const ANSWER_KINDS = ['Learning', 'Young', 'Mature'];

export const stats = (now = Date.now()) => ({
  ...streakOf(state.daily, now),
  studiedToday: Object.values(state.time[dayKey(now)] ?? {}).reduce((sum, n) => sum + n, 0),
});

/** Reviews on each of the last `n` days, oldest first and ending today, as `{ date, n }`. */
export function recentDays(n, now = Date.now()) {
  const day = new Date(dayStart(now));
  day.setDate(day.getDate() - (n - 1));
  const days = [];
  for (let i = 0; i < n; i++, day.setDate(day.getDate() + 1)) days.push({ date: new Date(day), n: state.daily[dayKey(day)] ?? 0 });
  return days;
}

/**
 * Figures for the statistics page, for one deck or, without `deckId`, for all of them.
 *   cards      how many cards are new, learning, young and mature, leaving out the reserve
 *   perDay     answers given on each day, keyed like '2026-01-31'
 *   forecast   cards coming due on each of the next `days` days; today includes overdue ones
 *   answers    Again, Hard, Good and Easy counts over the last `days` days, per ANSWER_KINDS
 *   loggedFrom the first day `answers` has data for, or null
 *   partial    whether answers were given before `loggedFrom`, which `answers` (and a
 *              single deck's `perDay`) cannot include
 */
export function statistics(deckId, days = 30, now = Date.now()) {
  const today = dayStart(now);
  const mine = deckId ? book.studied(deckId) : state.decks.flatMap((d) => book.studied(d.id));

  const cards = { new: 0, learning: 0, young: 0, mature: 0 };
  const forecast = Array(days).fill(0);
  for (const c of mine) {
    if (c.state === State.New) {
      cards.new++;
      continue;
    }
    if (isLearning(c)) cards.learning++;
    else if (c.scheduledDays < MATURE_DAYS) cards.young++;
    else cards.mature++;
    const offset = Math.max(0, Math.round((dayStart(c.due) - today) / DAY));
    if (offset < days) forecast[offset]++;
  }

  const first = new Date(today);
  first.setDate(first.getDate() - (days - 1));
  const from = dayKey(first);
  const answers = ANSWER_KINDS.map(() => [0, 0, 0, 0]);
  const logged = {};
  for (const [key, byDeck] of Object.entries(state.log)) {
    for (const [id, row] of Object.entries(byDeck)) {
      if (deckId && id !== deckId) continue;
      logged[key] = (logged[key] ?? 0) + row.reduce((sum, n) => sum + n, 0);
      if (key >= from) row.forEach((n, i) => (answers[Math.floor(i / 4)][i % 4] += n));
    }
  }
  const loggedFrom = Object.keys(logged).sort()[0] ?? null;
  const perDay = deckId ? logged : state.daily;

  // Study time over the same days: per day for `deckId` (or all decks), and per existing deck.
  const decksHere = new Set(state.decks.map((d) => d.id));
  const time = { perDay: {}, byDeck: {}, total: 0, today: 0 };
  for (const [key, byDeck] of Object.entries(state.time)) {
    if (key < from || key > dayKey(now)) continue;
    for (const [id, seconds] of Object.entries(byDeck)) {
      if (decksHere.has(id)) time.byDeck[id] = (time.byDeck[id] ?? 0) + seconds;
      if (deckId && id !== deckId) continue;
      time.perDay[key] = (time.perDay[key] ?? 0) + seconds;
      time.total += seconds;
      if (key === dayKey(now)) time.today += seconds;
    }
  }

  return {
    cards,
    perDay,
    time,
    ...streakOf(perDay, now),
    forecast,
    answers,
    loggedFrom,
    partial: Object.keys(state.daily).some((key) => !loggedFrom || key < loggedFrom),
  };
}

export const exportData = () => {
  const { version, decks, reviews, reviewsUndone, ...rest } = state;
  return JSON.stringify({ version, decks, cards: book.all(), ...rest }, null, 2);
};

/** A copy of the whole state, review log included. */
export const currentState = () => structuredClone({ ...state, cards: book.all() });

/** The answers logged here that the server has not taken yet, oldest first. */
export const reviewLog = () => state.reviews;

export function importData(json) {
  const { cards, ...data } = normalize(JSON.parse(json));
  discard(book.all());
  state = data;
  cards.forEach(insert);
  save();
}

export function reset() {
  discard(book.all());
  state = emptyState();
  save();
}
