// Writes a deck as an Anki package (.apkg): a ZIP of an SQLite collection and the images its
// cards show. It uses the older of Anki's two layouts, which every version of Anki opens.
// anki.js reads these files back.

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';

import { MEDIA_NAME, parseContent } from './js/content.js';
import { exportOrder, topicTag } from './js/exporter.js';

const deflate = promisify(deflateRaw);

// The most image bytes one package holds; imports take packages of up to 100 MB.
const MAX_IMAGES = 95 * 1024 * 1024;

// ---- ZIP --------------------------------------------------------------------

/** A ZIP of `[name, bytes]` entries. Images are stored as they are, being compressed already. */
async function zip(entries) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [name, bytes, compress] of entries) {
    const nameBytes = Buffer.from(name);
    const data = compress ? await deflate(bytes) : bytes;
    // The fields both kinds of header share, from "version needed" to "extra length".
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(compress ? 8 : 0, 4);
    common.writeUInt16LE(0x21, 8); // 1 January 1980, the first date a ZIP can give
    common.writeUInt32LE(crc32(bytes), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(bytes.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), common, nameBytes, data);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, rest, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, central, end]);
}

// ---- Card text --------------------------------------------------------------

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A card side as the HTML an Anki field holds. Maths keeps its markers, which Anki uses too. */
export function sideHtml(side) {
  return parseContent(String(side ?? '').replace(/\r\n?/g, '\n').replaceAll('\x1f', ' '))
    .map((part) => {
      if (part.image) return MEDIA_NAME.test(part.image) ? `<img src="${part.image}">` : '';
      if (part.math === undefined) return escapeHtml(part.text).replaceAll('\n', '<br>');
      // A line break inside maths would split it in two on Anki's page.
      const math = escapeHtml(part.math.replace(/\s*\n\s*/g, ' '));
      return part.display ? `\\[${math}\\]` : `\\(${math}\\)`;
    })
    .join('');
}

// ---- The collection ---------------------------------------------------------

const SCHEMA = `
  CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null,
    ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null,
    models text not null, decks text not null, dconf text not null, tags text not null);
  CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null,
    usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null,
    flags integer not null, data text not null);
  CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null,
    mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null,
    ivl integer not null, factor integer not null, reps integer not null, lapses integer not null,
    left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
  CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null,
    ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
  CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
  CREATE INDEX ix_notes_usn ON notes (usn);
  CREATE INDEX ix_cards_usn ON cards (usn);
  CREATE INDEX ix_revlog_usn ON revlog (usn);
  CREATE INDEX ix_cards_nid ON cards (nid);
  CREATE INDEX ix_cards_sched ON cards (did, queue, due);
  CREATE INDEX ix_revlog_cid ON revlog (cid);
  CREATE INDEX ix_notes_csum ON notes (csum);`;

const MODEL = 1735000000001;
const CSS = '.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white; }\nimg { max-width: 100%; }';

const hash = (text) => createHash('sha256').update(String(text)).digest();
/** A number below 2^40 that is always the same for the same text. */
const numberOf = (text) => hash(text).readUIntBE(0, 5);

function collection(file, deck, cards, now) {
  const seconds = Math.floor(now / 1000);
  // The same deck and cards get the same ids every time, so Anki knows them when a newer export
  // is imported. Notes are dated by the export, so it then updates them instead of adding them twice.
  const deckId = 1_400_000_000_000 + (numberOf(deck.id) % 300_000_000_000);
  const emptyDeck = (id, name) => ({
    id, name, mod: seconds, usn: -1, desc: '', dyn: 0, conf: 1, collapsed: false, browserCollapsed: false,
    extendNew: 0, extendRev: 0, newToday: [0, 0], revToday: [0, 0], lrnToday: [0, 0], timeToday: [0, 0],
  });
  const field = (name, ord) => ({ name, ord, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] });
  const model = {
    id: MODEL, name: 'Dohrao', type: 0, mod: seconds, usn: -1, sortf: 0, did: deckId, tags: [], vers: [],
    flds: [field('Front', 0), field('Back', 1)],
    tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}', bqfmt: '', bafmt: '', did: null }],
    css: CSS, latexPre: '', latexPost: '', req: [[0, 'any', [0]]],
  };
  const options = {
    id: 1, name: 'Default', mod: 0, usn: 0, maxTaken: 60, autoplay: true, timer: 0, replayq: true, dyn: false,
    new: { delays: [1, 10], ints: [1, 4, 0], initialFactor: 2500, order: 1, perDay: 20, bury: false },
    rev: { perDay: 200, ease4: 1.3, ivlFct: 1, maxIvl: 36500, hardFactor: 1.2, bury: false },
    lapse: { delays: [10], mult: 0, minInt: 1, leechFails: 8, leechAction: 1 },
  };
  const conf = {
    nextPos: cards.length + 1, curDeck: deckId, activeDecks: [deckId], curModel: MODEL, sortType: 'noteFld',
    sortBackwards: false, addToCur: true, newSpread: 0, collapseTime: 1200, timeLim: 0, estTimes: true, dueCounts: true,
  };

  const db = new DatabaseSync(file);
  try {
    db.exec(SCHEMA);
    db.exec('BEGIN');
    db.prepare('INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, ?)').run(
      seconds, now, now, JSON.stringify(conf), JSON.stringify({ [MODEL]: model }),
      JSON.stringify({ 1: emptyDeck(1, 'Default'), [deckId]: emptyDeck(deckId, deck.name) }), JSON.stringify({ 1: options }), '{}',
    );
    const addNote = db.prepare("INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, '')");
    const addCard = db.prepare("INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, '{}')");
    const used = new Set();
    cards.forEach((card, i) => {
      // Anki numbers a card by when it was made. Cards made together in different decks must not
      // share a number, so it is moved back by up to 12 days, by an amount of the card's own.
      let id = Math.floor(card.created > 1e12 ? card.created : 1_500_000_000_000) - (numberOf(card.id) % 1_000_000_000);
      while (used.has(id)) id++;
      used.add(id);
      const front = sideHtml(card.front);
      const tag = topicTag(deck, card);
      const checksum = createHash('sha1').update(front.replace(/<[^>]*>/g, '')).digest().readUInt32BE(0);
      addNote.run(id, hash(card.id).toString('base64url').slice(0, 16), MODEL, seconds, tag && ` ${tag} `, `${front}\x1f${sideHtml(card.back)}`, front, checksum);
      addCard.run(id, id, deckId, seconds, i + 1);
    });
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

// ---- Entry point ------------------------------------------------------------

/**
 * The bytes of an .apkg file holding `deck` and `cards`, as one person sees them, each card new
 * and tagged with its topic. `readImage(name)` gives a stored image's bytes, or null when it is gone.
 */
export async function writeAnkiPackage(deck, cards, { now = Date.now(), readImage = async () => null } = {}) {
  const ordered = exportOrder(cards);
  const names = new Set(ordered.flatMap((c) => [c.front, c.back]).flatMap((side) => parseContent(side).map((p) => p.image)).filter((name) => name && MEDIA_NAME.test(name)));
  const images = [];
  const media = {};
  let size = 0;
  for (const name of names) {
    const bytes = await readImage(name);
    if (!bytes) continue;
    size += bytes.length;
    if (size > MAX_IMAGES) throw new Error('This deck has too many pictures to export to Anki.');
    media[images.length] = name;
    images.push([String(images.length), bytes, false]);
  }
  // SQLite writes to a file, so the collection spends a moment in a temporary folder.
  const folder = await mkdtemp(join(tmpdir(), 'recall-export-'));
  try {
    const file = join(folder, 'collection.anki2');
    collection(file, deck, ordered, now);
    return await zip([['collection.anki2', await readFile(file), true], ['media', Buffer.from(JSON.stringify(media)), true], ...images]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
