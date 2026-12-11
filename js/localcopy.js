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
  const open = () => {
    opening ||= new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('blocked'));
    });
    // Let a failed open be retried on the next call.
    opening.catch(() => { opening = null; });
    return opening;
  };
  const run = async (mode, action) => {
    const db = await open();
    return promisify(action(db.transaction(STORE, mode).objectStore(STORE)));
  };
  return {
    get: async (key) => (await run('readonly', (store) => store.get(key))) ?? null,
    set: async (key, value) => { await run('readwrite', (store) => store.put(value, key)); },
    remove: async (key) => { await run('readwrite', (store) => store.delete(key)); },
  };
}

let backend = null;

/** Swap the backend (tests). */
export function useBackend(next) {
  backend = next;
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

/** Store one value; quietly does nothing when the store refuses. */
export async function setItem(key, value) {
  try {
    await current().set(key, value);
  } catch (error) {
    warnOnce(error);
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

/** The saved copy for this person: { data, fingerprint, voice, user }, or null. */
export const readCopy = (userId) => getItem(`copy:${userId}`);

/** Save this person's copy, replacing any earlier one. */
export const writeCopy = (userId, copy) => setItem(`copy:${userId}`, copy);

/** Forget this person's copy. */
export const deleteCopy = (userId) => removeItem(`copy:${userId}`);

/** Who last signed in on this device ({ id, name, role }), or null. */
export const lastUser = () => getItem('lastUser');

/** Remember who signed in, or pass null to forget. */
export const setLastUser = (user) => (user ? setItem('lastUser', user) : removeItem('lastUser'));
