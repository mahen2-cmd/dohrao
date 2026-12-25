// Two devices of one person making random changes against a real server, offline at times and
// closed without warning at others. Once both have caught up, they and the server hold the same.
// It guards the store's noting of changed cards: a change that is not noted never reaches the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRecallServer } from '../server.js';
import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';
import { assignDeck } from '../server/admin.js';
import { applyChanges, buildView } from '../server/sync.js';

const realFetch = globalThis.fetch;
const realTimeout = globalThis.setTimeout;
const settle = (ms = 0) => new Promise((resolve) => realTimeout(resolve, ms));
const FIRST = Number(process.env.DEVICE_FIRST ?? 1);
const RUNS = Number(process.env.DEVICE_RUNS ?? 5);
const STEPS = 60;

/** Repeatable random numbers. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Storage {
  items = new Map();
  getItem(key) { return this.items.get(key) ?? null; }
  setItem(key, value) { this.items.set(key, String(value)); }
  removeItem(key) { this.items.delete(key); }
}

/** A device: its browser storage and IndexedDB, and the app open on it. */
function device(name) {
  const d = { name, storage: new Storage(), online: true, opened: 0, timers: new Map() };
  d.open = async () => {
    // The page open until now is gone, and its timers with it.
    for (const timer of d.timers.values()) realClear(timer);
    d.timers.clear();
    // A fresh page: its own copy of each module, over the same storage.
    const v = `${name}-${++d.opened}`;
    d.store = await import(`../js/store.js?device=${v}`);
    d.store.setCopyDelay(3);
    await d.store.load();
  };
  return d;
}

// The device whose turn it is; its storage and network are the ones the page sees.
let active;
// A device's timers wait while the other has its turn, as theirs is another browser.
globalThis.setTimeout = (run, ms) => {
  const owner = active;
  if (!owner) return realTimeout(run, ms);
  const fire = () => {
    if (active !== owner) return owner.timers.set(first, realTimeout(fire, 2));
    owner.timers.delete(first);
    run();
  };
  const first = realTimeout(fire, ms);
  owner.timers.set(first, first);
  return first;
};
const realClear = globalThis.clearTimeout;
globalThis.clearTimeout = (timer) => {
  if (active?.timers.has(timer)) {
    realClear(active.timers.get(timer));
    active.timers.delete(timer);
  }
  realClear(timer);
};
test.after(() => Object.assign(globalThis, { setTimeout: realTimeout, clearTimeout: realClear }));
Object.defineProperty(globalThis, 'localStorage', { get: () => active?.storage, configurable: true });

const byId = (list) => Object.fromEntries([...list].map((x) => [x.id, x]));

for (let run = FIRST; run < FIRST + RUNS; run++) {
  test(`two devices and the server end up the same (${run})`, async (t) => {
    const { useBackend, memoryBackend } = await import('../js/localcopy.js');
    const rnd = random(run * 7919);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const dataDir = await mkdtemp(join(tmpdir(), 'recall-devices-'));
    const db = openDb(join(dataDir, 'recall.db'));
    const now = Date.now();
    const admin = await createUser(db, { username: 'admin', name: 'Admin', password: 'admin-password', role: 'admin' }, now);
    const ana = await createUser(db, { username: 'ana', name: 'Ana', password: 'ana-password', role: 'user' }, now);
    const cardsOf = (deckId, n) => Array.from({ length: n }, (_, i) => ({ id: `${deckId}-${i}`, deckId, front: `f${i}`, back: `b${i}`, created: now - 1000 + i, updated: now, ...(i > 3 && { reserved: true }) }));
    applyChanges(db, admin.id, { decks: [{ id: 'g', name: 'Given', created: now, frontLang: 'en-US', backLang: 'pt-PT' }], cards: cardsOf('g', 8).map(({ reserved, ...c }) => c) }, now);
    assignDeck(db, { ownerId: admin.id, deckId: 'g', userIds: [ana.id] }, now);
    applyChanges(db, ana.id, { decks: ['a', 'b', 'c'].map((id) => ({ id, name: id, created: now, frontLang: 'en-US', backLang: 'pt-PT' })), cards: ['a', 'b', 'c'].flatMap((id) => cardsOf(id, 12)) }, now);
    const server = createRecallServer({ dataDir, sorter: null, tts: { speak: async () => ({}), engine: async () => 'Fake' } });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/`;
    const login = await realFetch(`${base}api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'ana', password: 'ana-password' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    t.after(async () => {
      globalThis.fetch = realFetch;
      active = null;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const backends = [memoryBackend(), memoryBackend()];
    const devices = [device(`x${run}`), device(`y${run}`)];
    const turn = (i) => {
      active = devices[i];
      useBackend(backends[i]);
      globalThis.fetch = (url, options = {}) => (active.online ? realFetch(base + url, { ...options, headers: { ...options.headers, Cookie: cookie } }) : Promise.reject(new TypeError('offline')));
    };
    const rest = async (d) => { await d.store.flush(); await settle(6); await d.store.flush(); };
    for (const i of [0, 1]) { turn(i); await devices[i].open(); await settle(6); }

    const act = (s) => {
      const own = s.decks().filter((d) => !d.assigned);
      const decks = s.decks();
      const d = pick(decks);
      const cards = d ? s.cardsIn(d.id) : [];
      const c = cards.length ? pick(cards) : null;
      const mine = own.length ? pick(own) : null;
      const at = Date.now();
      const moves = {
        answer: () => { const next = d && s.nextCard(d.id, at); if (next) return s.answerCard(next.id, 1 + Math.floor(rnd() * 4), at, { active: 3000 }); },
        undo: () => { const next = d && s.nextCard(d.id, at); if (next) s.restoreCard(s.answerCard(next.id, 3, at)); },
        edit: () => c && s.updateCard(c.id, { front: `edit ${rnd()}` }),
        move: () => c && mine && s.cardEditable(c) && s.updateCard(c.id, { deckId: mine.id }),
        add: () => d && s.addCard(d.id, `new ${rnd()}`, 'x', at, { reserved: rnd() < 0.5 }),
        addMany: () => mine && s.addCards(mine.id, [[`p${rnd()}`, 'q'], [`r${rnd()}`, 's']], at, { topicKey: 'k1' }),
        remove: () => c && s.cardEditable(c) && s.deleteCard(c.id),
        removeMany: () => { const some = cards.filter((x) => s.cardEditable(x)).slice(0, 2); if (some.length) s.deleteCards(some.map((x) => x.id)); },
        pull: () => d && s.pullFromReserve(d.id, 2, at),
        back: () => c && s.returnToReserve([c.id], at),
        arrange: () => d && s.reverseReserve(d.id),
        place: () => { const r = d ? s.reserveIn(d.id) : []; if (r.length > 2) s.moveInReserve(d.id, [r[2].id], { before: r[0].id }); },
        reversed: () => c && s.addReversed([c.id], at),
        topic: () => { if (!mine) return; const tp = s.createTopic(mine.id, `t${rnd()}`); const x = s.cardsIn(mine.id)[0]; if (x) s.setCardsTopic([x.id], tp.id); },
        untopic: () => { const tp = mine?.topics?.[0]; if (tp) s.deleteTopic(mine.id, tp.id); },
        deck: () => d && s.updateDeck(d.id, { newPerDay: Math.floor(rnd() * 30) }),
        newDeck: () => s.addCard(s.createDeck({ name: `n${rnd()}`.slice(0, 6) }).id, 'one', 'two'),
        dropDeck: () => own.length > 2 && s.deleteDeck(mine.id),
        folder: () => { if (d) s.setDeckFolder(d.id, s.createFolder('F').id); },
        practice: () => d && s.addStudyTime(d.id, 5000, at),
        setting: () => s.setSetting('theme', pick(['dark', 'light'])),
      };
      moves[pick(Object.keys(moves))]();
    };

    let which = 0;
    for (let step = 0; step < STEPS; step++) {
      if (rnd() < 0.2) {
        // Leave this device with nothing on its way, then use the other.
        await rest(active);
        which = 1 - which;
        turn(which);
        active.online = rnd() < 0.75;
        await active.store.checkServer();
      }
      if (rnd() < 0.12) {
        // Closed without warning, perhaps before the copy is written, and opened again.
        if (rnd() < 0.5) await active.store.writeCopySoonest();
        await active.store.flush();
        const before = active.store.currentState();
        await active.open();
        // Offline, what the reopened page shows is exactly what the closed one did.
        if (!active.online) assert.deepEqual(byId(active.store.currentState().cards), byId(before.cards), `step ${step}`);
      }
      act(active.store);
      if (rnd() < 0.4) await active.store.flush();
    }

    // Both catch up, twice over, so each has what the other sent last.
    for (const i of [0, 1, 0, 1, 0]) {
      turn(i);
      active.online = true;
      await rest(active);
      await active.store.checkServer();
      await rest(active);
      assert.equal(active.store.storageInfo().waiting, 0);
    }
    const view = JSON.parse(JSON.stringify(buildView(db, ana.id, now)));
    for (const i of [1, 0]) {
      turn(i);
      await active.store.checkServer();
      const { cards, decks, daily, log, time, settings } = active.store.currentState();
      assert.deepEqual(decks.map((d) => d.id).sort(), view.decks.map((d) => d.id).sort());
      assert.deepEqual(Object.keys(byId(cards)).sort(), Object.keys(byId(view.cards)).sort());
      const seen = byId(cards);
      for (const c of view.cards) for (const key of Object.keys(c)) assert.deepEqual(seen[c.id][key], c[key], `${active.name} ${c.id} ${key}`);
      assert.deepEqual({ daily, log, time, settings }, { daily: view.daily, log: view.log, time: view.time, settings: view.settings });
      for (const d of decks) assert.equal(active.store.counts(d.id).cards, active.store.cardsIn(d.id).length);
      // And the copy on the device opens as the same, with no signal.
      await active.store.writeCopySoonest();
      active.online = false;
      await active.open();
      for (const d of decks) assert.equal(active.store.counts(d.id).reserve, view.cards.filter((c) => c.deckId === d.id && c.reserved).length);
      assert.deepEqual(byId(active.store.currentState().cards), seen);
    }
  });
}
