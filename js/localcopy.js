// The phone's copy of a person's collection, kept in IndexedDB so the app can open offline.
// Nothing here ever throws: if IndexedDB is missing or refuses (private mode), reads resolve to
// null, writes quietly do nothing, and the problem is logged once.

const DB_NAME = 'dohrao';
const STORE = 'kv';

let warned = false;
function warnOnce(error) {
  if (warned) return;
  warned = true;
  console.warn('Local copy unavailable:', error?.message || error);
}

/** A backend that keeps values in a Map, for tests and for browsers without IndexedDB. */
export function memoryBackend() {
  const map = new Map();
  return {
    get: async (key) => (map.has(key) ? structuredClone(map.get(key)) : null),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    remove: async (key) => { map.delete(key); },
  };
}

// How long opening the database may take. WebKit can leave an open hanging for good; past this the
// copy counts as missing, so the app loads from the server instead of a blank page.
let openTimeout = 3000;

/** How long opening the database may take (tests). */
export function setOpenTimeout(ms) {
  openTimeout = ms;
}

/** Turn an IndexedDB request into a promise. */
function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The real backend: database `dohrao`, object store `kv`, one transaction per call. */
function indexedDbBackend() {
  let opening = null;
  // The database once it is open.
  let ready = null;
  // Set when an open outran openTimeout and is still not done: calls fail at once meanwhile.
  let stalled = false;
  // The open's deadline, shared by every call waiting for it; null once it has opened.
  let deadline = null;
  const open = () => {
    if (opening) return waitFor(opening);
    stalled = false;
    let timer;
    deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        stalled = true;
        reject(new Error('IndexedDB did not open in time'));
      }, openTimeout);
    });
    deadline.catch(() => {});
    opening = new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        const db = request.result;
        // If the browser closes or upgrades the database under us, drop the handle so the
        // next call opens a fresh one instead of failing forever.
        const forget = () => { db.close(); opening = ready = null; };
        db.onversionchange = forget;
        db.onclose = forget;
        stalled = false;
        deadline = null;
        ready = db;
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('blocked'));
    });
    // The deadline goes once the open settles; a failed open may be retried on the next call.
    opening.then(() => clearTimeout(timer), () => { clearTimeout(timer); opening = null; stalled = false; });
    return waitFor(opening);
  };
  const waitFor = (promise) => {
    if (stalled) return Promise.reject(new Error('IndexedDB did not open'));
    return deadline ? Promise.race([promise, deadline]) : promise;
  };
  // A write only counts once its transaction commits, so a quota error at commit is seen.
  const write = async (action) => {
    // An open database is used in this same turn: a page being closed may not get another.
    const db = ready ?? (await open());
    const tx = db.transaction(STORE, 'readwrite');
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('aborted'));
    });
    action(tx.objectStore(STORE));
    await done;
  };
  return {
    get: async (key) => {
      const db = await open();
      return (await promisify(db.transaction(STORE, 'readonly').objectStore(STORE).get(key))) ?? null;
    },
    set: (key, value) => write((store) => store.put(value, key)),
    remove: (key) => write((store) => store.delete(key)),
    getMany: async (keys) => {
      const store = (await open()).transaction(STORE, 'readonly').objectStore(STORE);
      return Promise.all(keys.map((key) => promisify(store.get(key)).then((value) => value ?? null)));
    },
    // Several values put and removed together, or not at all, if `allowed` finds the value under
    // `key` as it should be; removing keys that start with `clear` first. Resolves to whether it did.
    change: async (puts, removes, { key, allowed, clear }) => {
      let done = true;
      await write((store) => {
        store.get(key).onsuccess = (event) => {
          done = allowed(event.target.result ?? null);
          if (!done) return;
          if (clear) store.delete(IDBKeyRange.bound(clear, `${clear}\uffff`));
          for (const k of removes) store.delete(k);
          for (const [k, value] of puts) store.put(value, k);
        };
      });
      return done;
    },
  };
}

let backend = null;

/** Swap the backend (tests). */
export function useBackend(next) {
  backend = next || null;
  warned = false;
}

function current() {
  backend ||= globalThis.indexedDB ? indexedDbBackend() : memoryBackend();
  return backend;
}

/** Read one stored value, or null when there is none or the store refuses. */
export async function getItem(key) {
  try {
    return (await current().get(key)) ?? null;
  } catch (error) {
    warnOnce(error);
    return null;
  }
}

/** Store one value; resolves to whether it was stored, quietly doing nothing when the store refuses. */
export async function setItem(key, value) {
  try {
    await current().set(key, value);
    return true;
  } catch (error) {
    warnOnce(error);
    return false;
  }
}

/** Remove one value; quietly does nothing when the store refuses. */
export async function removeItem(key) {
  try {
    await current().remove(key);
  } catch (error) {
    warnOnce(error);
  }
}

// ---- A person's copy
// Kept as a head (all but the cards, under `copy:<user>`) and one JSON text of cards per deck
// (`cards:<user>:<deck>`), so a save rewrites only the decks that changed, and the head alone is
// enough to draw the home page: it also holds the cards being studied, and how many are on
// reserve in each deck. Texts are read and written far faster than tens of thousands of objects.

const headKey = (userId) => `copy:${userId}`;
const cardsKey = (userId, deckId) => `cards:${userId}:${deckId}`;

const getMany = (keys) => (current().getMany ? current().getMany(keys) : Promise.all(keys.map((key) => current().get(key))));

// One change at a time where the store cannot do it as one step.
let changing = Promise.resolve();

function change(userId, puts, removes, { allowed = () => true, clear = false } = {}) {
  const backend = current();
  const key = headKey(userId);
  if (backend.change) return backend.change(puts, removes, { key, allowed, clear: clear && cardsKey(userId, '') });
  const run = async () => {
    const head = (await backend.get(key)) ?? null;
    if (!allowed(head)) return false;
    const old = clear ? (head?.chunks ?? []).map((deckId) => cardsKey(userId, deckId)) : [];
    for (const [k, value] of puts) await backend.set(k, value);
    const kept = new Set(puts.map(([k]) => k));
    for (const k of [...old, ...removes]) if (!kept.has(k)) await backend.remove(k);
    return true;
  };
  const done = changing.then(run);
  changing = done.catch(() => {});
  return done;
}

/**
 * The saved copy for this person without its cards, or null: { data, fingerprint, parts, voice,
 * user, chunks, studied, reserves }. `chunks` lists the decks whose cards `readCards` gives,
 * `studied` holds the cards not on reserve, as JSON, and `reserves` how many are, by deck; `tag` names the write. A copy kept by
 * an older app has its cards in `data` and no `chunks`.
 */
export const readHead = (userId) => getItem(headKey(userId));

/** The cards of each deck of a head, as JSON texts in the order of its `chunks`. Throws when any is missing. */
export async function readCards(userId, head) {
  const texts = await getMany(head.chunks.map((deckId) => cardsKey(userId, deckId)));
  if (texts.some((text) => typeof text !== 'string')) throw new Error('part of the copy is missing');
  return texts;
}

/**
 * Save a head with the cards of the decks in `cards` (`Map` of deck id to JSON text), leaving the
 * other decks' cards as they are; those of decks in `gone` are removed. All of it or none, where
 * the store can. `from` is the `tag` of the head this one follows: when another tab has written the
 * copy since, nothing is saved. Without `from` the copy is written afresh, and `cards` must hold every deck.
 * Resolves to whether it was stored, or 'changed' for another tab's copy.
 */
export async function writeParts(userId, head, cards, gone = [], from) {
  try {
    const puts = [...[...cards].map(([deckId, text]) => [cardsKey(userId, deckId), text]), [headKey(userId), head]];
    const options = from === undefined ? { clear: true } : { allowed: (stored) => stored?.tag === from };
    return (await change(userId, puts, gone.map((deckId) => cardsKey(userId, deckId)), options)) || 'changed';
  } catch (error) {
    warnOnce(error);
    return false;
  }
}

/** The saved copy for this person, whole: { data, fingerprint, voice, user }, or null. */
export async function readCopy(userId) {
  const head = await readHead(userId);
  if (!head?.chunks) return head;
  const { chunks, studied, reserves, tag, ...copy } = head;
  try {
    return { ...copy, data: { ...copy.data, cards: (await readCards(userId, head)).flatMap((text) => JSON.parse(text)) } };
  } catch (error) {
    warnOnce(error);
    return null;
  }
}

/** Save this person's copy whole, replacing any earlier one; resolves to whether it was stored. */
export function writeCopy(userId, { data: { cards, ...data }, ...copy }) {
  const byDeck = new Map();
  for (const c of cards) byDeck.set(c.deckId, [...(byDeck.get(c.deckId) ?? []), c]);
  const reserves = Object.fromEntries([...byDeck].map(([id, list]) => [id, list.filter((c) => c.reserved).length]));
  const head = { ...copy, data, chunks: [...byDeck.keys()], studied: JSON.stringify(cards.filter((c) => !c.reserved)), reserves, tag: 'whole' };
  return writeParts(userId, head, new Map([...byDeck].map(([id, list]) => [id, JSON.stringify(list)])));
}

/** Forget this person's copy. */
export async function deleteCopy(userId) {
  try {
    await change(userId, [], [headKey(userId)], { clear: true });
  } catch (error) {
    warnOnce(error);
  }
}

/** Who last signed in on this device ({ id, name, role }), or null. */
export const lastUser = () => getItem('lastUser');

/** Remember who signed in, or pass null to forget. */
export const setLastUser = (user) => (user ? setItem('lastUser', user) : removeItem('lastUser'));
