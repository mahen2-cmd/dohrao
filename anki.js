// Reads an Anki collection (the database inside an .apkg file) into Recall decks and cards,
// keeping every card where it was in Anki's schedule.
// Both of Anki's file layouts are read: the older one, which keeps decks and note types as
// JSON, and the current one, which keeps them in their own tables as protobuf.
// Images in the package are stored with the cards; maths written for Anki's MathJax is kept.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { imageToken } from './js/content.js';
import { DAY, LEARN_STEPS, MAX_INTERVAL, RELEARN_STEPS, State, dayStart, newSchedule, nextMemory } from './js/fsrs.js';
import { readZip } from './js/importer.js';

// ---- Protobuf ---------------------------------------------------------------

/** The fields of a protobuf message: field number to the list of its values. */
function protobuf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fields = new Map();
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    let byte;
    do {
      byte = bytes[at++];
      value += (byte & 0x7f) * scale;
      scale *= 128;
    } while (byte & 0x80);
    return value;
  };
  while (at < bytes.length) {
    const key = varint();
    const wire = key % 8;
    let value;
    if (wire === 0) value = varint();
    else if (wire === 1) value = view.getFloat64((at += 8) - 8, true);
    else if (wire === 2) {
      const length = varint();
      value = bytes.subarray(at, (at += length));
    } else if (wire === 5) value = view.getFloat32((at += 4) - 4, true);
    else throw new Error('This Anki file has settings Recall cannot read.');
    const number = Math.floor(key / 8);
    fields.set(number, [...(fields.get(number) ?? []), value]);
  }
  return fields;
}

const utf8 = new TextDecoder();
const tidy = (x) => +x.toFixed(4); // floats are stored in single precision

const pbNumber = (message, field, fallback = 0) => message.get(field)?.[0] ?? fallback;
const pbText = (message, field) => utf8.decode(message.get(field)?.[0] ?? new Uint8Array());

function pbFloats(message, field) {
  return (message.get(field) ?? []).flatMap((value) => {
    if (typeof value === 'number') return [tidy(value)];
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
    return Array.from({ length: value.length / 4 }, (_, i) => tidy(view.getFloat32(i * 4, true)));
  });
}

// ---- Deck options -----------------------------------------------------------

const OPTION_DEFAULTS = {
  learnSteps: LEARN_STEPS,
  relearnSteps: RELEARN_STEPS,
  newPerDay: 20,
  initialEase: 2.5,
  easyBonus: 1.3,
  hardFactor: 1.2,
  intervalModifier: 1,
  maxInterval: MAX_INTERVAL,
  minLapseInterval: 1,
  lapseMultiplier: 0,
  graduatingGood: 1,
  graduatingEasy: 4,
  retention: 0.9,
  fsrsParams: [],
};

function optionsFromJson(conf) {
  const params = [conf.fsrsParams6, conf.fsrsParams5, conf.fsrsWeights].find((p) => p?.length);
  return {
    learnSteps: conf.new?.delays,
    relearnSteps: conf.lapse?.delays,
    newPerDay: conf.new?.perDay,
    initialEase: conf.new?.initialFactor / 1000 || undefined,
    easyBonus: conf.rev?.ease4,
    hardFactor: conf.rev?.hardFactor,
    intervalModifier: conf.rev?.ivlFct,
    maxInterval: conf.rev?.maxIvl,
    minLapseInterval: conf.lapse?.minInt,
    lapseMultiplier: conf.lapse?.mult,
    graduatingGood: conf.new?.ints?.[0],
    graduatingEasy: conf.new?.ints?.[1],
    retention: conf.desiredRetention,
    fsrsParams: params,
  };
}

// Field numbers are from Anki's deck_config.proto.
function optionsFromProtobuf(bytes) {
  const m = protobuf(bytes);
  const params = [6, 5, 3].map((field) => pbFloats(m, field)).find((p) => p.length);
  return {
    learnSteps: pbFloats(m, 1),
    relearnSteps: pbFloats(m, 2),
    newPerDay: pbNumber(m, 9),
    initialEase: tidy(pbNumber(m, 11)),
    easyBonus: tidy(pbNumber(m, 12)),
    hardFactor: tidy(pbNumber(m, 13)),
    lapseMultiplier: tidy(pbNumber(m, 14)),
    intervalModifier: tidy(pbNumber(m, 15)),
    maxInterval: pbNumber(m, 16),
    minLapseInterval: pbNumber(m, 17),
    graduatingGood: pbNumber(m, 18),
    graduatingEasy: pbNumber(m, 19),
    retention: tidy(pbNumber(m, 37, 0.9)),
    fsrsParams: params,
  };
}

const withDefaults = (options) => {
  const set = Object.fromEntries(Object.entries(options).filter(([, value]) => value != null));
  return { ...OPTION_DEFAULTS, ...set };
};

// Options Recall keeps fixed at Anki's defaults. The last four only matter without FSRS.
const FIXED = [
  ['learnSteps', 'learning steps'],
  ['relearnSteps', 'relearning steps'],
  ['maxInterval', 'maximum interval'],
  ['graduatingGood', 'graduating interval', 'sm2'],
  ['initialEase', 'starting ease', 'sm2'],
  ['easyBonus', 'easy bonus', 'sm2'],
  ['hardFactor', 'hard interval', 'sm2'],
  ['intervalModifier', 'interval modifier', 'sm2'],
  ['minLapseInterval', 'minimum interval after a lapse', 'sm2'],
  ['lapseMultiplier', 'new interval after a lapse', 'sm2'],
];

/** Recall deck settings for an Anki deck, and the names of the options that have no equivalent. */
function deckSettings(options, fsrs) {
  const custom = FIXED.filter(
    ([key, , only]) => (!only || !fsrs) && JSON.stringify(options[key]) !== JSON.stringify(OPTION_DEFAULTS[key]),
  ).map(([, label]) => label);

  // Recall schedules every deck with FSRS. A file with FSRS off comes in at 90% retention;
  // one with FSRS on keeps its own retention and parameters.
  const settings = {
    scheduler: 'fsrs',
    newPerDay: options.newPerDay,
    retention: fsrs ? options.retention : 0.9,
    // With FSRS on, Anki ignores the easy interval and lets FSRS choose.
    easyInterval: fsrs ? 0 : options.graduatingEasy,
  };
  if (fsrs && options.fsrsParams.length) {
    const w = options.fsrsParams;
    // FSRS-5 parameters are FSRS-6 ones with a fixed forgetting curve.
    if (w.length === 21) settings.fsrsParams = w;
    else if (w.length === 19) settings.fsrsParams = [...w, 0, 0.5];
    else custom.push('FSRS parameters');
  }
  return { settings, custom };
}

// ---- Reading the database ---------------------------------------------------

function readLegacy(all) {
  const col = all('select crt, conf, models, decks, dconf from col')[0];
  const config = JSON.parse(col.conf || '{}');
  const dconf = JSON.parse(col.dconf || '{}');
  return {
    crt: col.crt,
    config,
    decks: Object.values(JSON.parse(col.decks || '{}')).map((d) => ({
      id: d.id,
      name: d.name,
      options: optionsFromJson(dconf[d.conf] ?? dconf[1] ?? {}),
    })),
    notetypes: Object.values(JSON.parse(col.models || '{}')).map((m) => ({
      id: m.id,
      cloze: m.type === 1,
      fields: [...m.flds].sort((a, b) => a.ord - b.ord).map((f) => f.name),
      templates: [...m.tmpls].sort((a, b) => a.ord - b.ord).map((t) => ({ front: t.qfmt, back: t.afmt })),
    })),
  };
}

function readCurrent(all) {
  const config = Object.fromEntries(
    all("select KEY as k, val as v from config where KEY in ('creationOffset', 'fsrs')").map((row) => [
      row.k,
      JSON.parse(typeof row.v === 'string' ? row.v : utf8.decode(row.v)),
    ]),
  );
  const options = new Map(all('select id, config from deck_config').map((row) => [row.id, optionsFromProtobuf(row.config)]));
  const fields = all('select ntid, name from fields order by ntid, ord');
  const templates = all('select ntid, config from templates order by ntid, ord');
  return {
    crt: all('select crt from col')[0].crt,
    config,
    decks: all('select id, name, kind from decks').map((row) => {
      // A normal deck names its options group; a filtered deck has none of its own.
      const normal = protobuf(row.kind).get(1)?.[0];
      const group = normal ? pbNumber(protobuf(normal), 1, 1) : 1;
      return { id: row.id, name: row.name.replaceAll('\x1f', '::'), options: options.get(group) ?? options.get(1) ?? {} };
    }),
    notetypes: all('select id, config from notetypes').map((row) => ({
      id: row.id,
      cloze: pbNumber(protobuf(row.config), 1) === 1,
      fields: fields.filter((f) => f.ntid === row.id).map((f) => f.name),
      templates: templates
        .filter((t) => t.ntid === row.id)
        .map((t) => protobuf(t.config))
        .map((m) => ({ front: pbText(m, 1), back: pbText(m, 2) })),
    })),
  };
}

// ---- Card text --------------------------------------------------------------
// Anki builds each side from a template and the note's fields, as HTML. Recall cards are
// plain text, so the template is filled in and the markup taken out. An image becomes an
// [image:...] token naming the file in the package, swapped later for the stored copy.

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
  hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
};

const decodeEntities = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, code) => {
    if (code[0] !== '#') return ENTITIES[code] ?? match;
    const point = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });

const IMAGE = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi;

export function htmlToText(html) {
  const text = html
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\[sound:[^\]]*\]/g, '')
    .replace(IMAGE, (_, a, b, c) => imageToken(encodeURIComponent(decodeEntities(a ?? b ?? c))))
    .replace(/\r?\n/g, ' ')
    .replace(/<br\b[^>]*>|<hr\b[^>]*>|<summary\b[^>]*>|<\/(div|p|li|tr|h[1-6]|blockquote|summary)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(text)
    // Anki's other way of writing maths, typeset with LaTeX, in the form MathJax uses.
    .replace(/\[\$\$\]([\s\S]*?)\[\/\$\$\]/g, '\\[$1\\]')
    .replace(/\[\$\]([\s\S]*?)\[\/\$\]/g, '\\($1\\)')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Show or hide the deletions in cloze text. `ord` is the deletion this card asks for. */
function cloze(text, ord, answer) {
  return text.replace(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, (_, n, hidden, hint) =>
    answer || Number(n) !== ord + 1 ? hidden : `[${hint || '...'}]`,
  );
}

function fillTemplate(template, fields, { ord, answer }) {
  const filled = (name) => {
    const clozeNumber = /^c(\d+)$/.exec(name);
    if (clozeNumber) return Number(clozeNumber[1]) === ord + 1;
    return htmlToText(fields.get(name) ?? '') !== '';
  };
  // Sections shown only when a field is filled in ({{#Field}}) or empty ({{^Field}}).
  const section = /\{\{([#^])\s*([^}]+?)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}/g;
  let previous;
  do {
    previous = template;
    template = template.replace(section, (_, kind, name, body) => (filled(name) === (kind === '#') ? body : ''));
  } while (template !== previous);

  // A template can name a field many times over, so what goes in is counted as it goes, and a
  // side that would pass MAX_SIDE is refused before it is built.
  let length = template.length;
  return template.replace(/\{\{([^{}]*)\}\}/g, (_, reference) => {
    const parts = reference.split(':').map((part) => part.trim());
    const name = parts.pop();
    const filters = parts.map((part) => part.split(' ')[0]);
    // Typed answers and Anki's own text-to-speech have no place on a plain card.
    if (filters.includes('type') || filters.includes('tts') || filters.includes('tts-voices')) return '';
    const value = fields.get(name) ?? ''; // {{FrontSide}}, {{Tags}} and the like are left out
    const text = filters.includes('cloze') ? cloze(value, ord, answer) : value;
    length += text.length;
    if (length > MAX_SIDE) throw new Error(TOO_LARGE);
    return text;
  });
}

// The languages Recall can read a side in, of those an Anki template may ask for.
const SPOKEN = ['pt-PT', 'de-DE', 'en-US', 'en-GB'];

/**
 * The languages a template asks Anki to read its sides in, as `{ frontLang, backLang }`, from
 * tags such as {{tts de_DE:Back}}. A side without one, or in a language Recall lacks, is left out.
 */
export function templateLangs({ front, back }) {
  const langOf = (side) => {
    const lang = /\{\{\s*tts\s+([a-z]{2})_([A-Z]{2})\b[^{}]*\}\}/.exec(side ?? '')?.slice(1).join('-');
    return SPOKEN.includes(lang) ? lang : undefined;
  };
  const [frontLang, backLang] = [langOf(front), langOf(back)];
  return { ...(frontLang && { frontLang }), ...(backLang && { backLang }) };
}

/** The plain-text front and back of the card made from `values` by template `ord`. */
export function renderCard(notetype, values, ord) {
  const fields = new Map(notetype.fields.map((name, i) => [name, values[i] ?? '']));
  const template = notetype.templates[notetype.cloze ? 0 : ord] ?? notetype.templates[0];
  if (!template) return { front: '', back: '' };
  // The back usually repeats the front above a divider; keep only what comes after it.
  const back = fillTemplate(template.back, fields, { ord, answer: true });
  const divider = /<hr\b[^>]*\bid\s*=\s*["']?answer\b[^>]*>/i.exec(back);
  return {
    front: htmlToText(fillTemplate(template.front, fields, { ord, answer: false })),
    back: htmlToText(divider ? back.slice(divider.index + divider[0].length) : back),
  };
}

// ---- Topics -----------------------------------------------------------------

// Tags Anki puts on notes itself, which say nothing about what a card is about.
const OWN_TAGS = new Set(['leech', 'marked']);
const MAX_TOPIC_NAME = 60;
// The most topics one deck takes from its tags; cards past that come in without one.
const MAX_TOPICS = 500;

/**
 * The topic a note's tags put its cards in, as `{ group, name }`, or null. Anki separates tags
 * with spaces, so a tag writes its own as underscores. `Verbs::Simple_future` is the topic
 * "Simple future" in the group "Verbs", and deeper levels stay in the topic's name; a tag with
 * one level is a topic with no group. A card has one topic, so the first tag with a group is
 * used, or else the first tag.
 */
export function topicFromTags(tags) {
  const paths = String(tags ?? '').split(/\s+/)
    .map((tag) => tag.split('::').map((part) => part.replace(/_+/g, ' ').trim()).filter(Boolean))
    .filter((path) => path.length && !(path.length === 1 && OWN_TAGS.has(path[0].toLowerCase())));
  const path = paths.find((p) => p.length > 1) ?? paths[0];
  if (!path) return null;
  const short = (name) => name.slice(0, MAX_TOPIC_NAME).trim();
  return path.length > 1 ? { group: short(path[0]), name: short(path.slice(1).join(': ')) } : { group: null, name: short(path[0]) };
}

// ---- Schedule ---------------------------------------------------------------

/**
 * Anki's number for the day `now` falls in. Review cards are due on a numbered day,
 * counted from the date the collection was made.
 */
function ankiToday(crt, minutesWest, now) {
  const made = new Date(crt * 1000);
  const start =
    minutesWest == null
      ? Date.UTC(made.getFullYear(), made.getMonth(), made.getDate())
      : Math.floor((crt - minutesWest * 60) / 86_400) * DAY;
  const today = new Date(dayStart(now));
  return Math.round((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - start) / DAY);
}

const parseJson = (text) => {
  try {
    return JSON.parse(text || '{}') ?? {};
  } catch {
    return {};
  }
};

// Anki's revlog kinds (0 learn, 1 review, 2 relearn) as the state a card was in when answered.
const STATE_OF_KIND = { 0: State.Learning, 1: State.Review, 2: State.Relearning };
const MAX_DURATION = 60_000;

/**
 * A card's Anki answers as review log entries, oldest first. Intervals are in days; Anki gives
 * a learning step's as negative seconds, which count as 0.
 */
function reviewHistory(rows) {
  return rows.map((r, i) => ({
    at: r.id,
    rating: r.ease,
    state: i === 0 ? State.New : STATE_OF_KIND[r.type],
    elapsed: i === 0 ? null : r.id - rows[i - 1].id,
    duration: Math.min(Math.max(r.time ?? 0, 0), MAX_DURATION),
    intervalBefore: r.lastIvl > 0 ? r.lastIvl : 0,
    intervalAfter: r.ivl > 0 ? r.ivl : 0,
  }));
}

/** FSRS stability and difficulty worked out from a card's past answers, as Anki does. */
function memoryFromHistory(history, w) {
  let memory = null;
  let last = null;
  for (const { id, ease } of history) {
    const elapsed = last == null ? 0 : Math.round((dayStart(id) - dayStart(last)) / DAY);
    memory = nextMemory(memory, ease, elapsed, w);
    last = id;
  }
  return memory;
}

/**
 * Recall's scheduling fields for a row of Anki's `cards` table.
 *   history  the card's past answers, oldest first, as `{ id, ease }`
 *   dayAt    turns one of Anki's day numbers into a time
 */
function cardSchedule(row, history, { fsrs, w, dayAt }) {
  const fresh = newSchedule(row.mod * 1000);
  if (row.type === 0) return fresh;

  const data = parseJson(row.data);
  const memory = data.s > 0 && data.d > 0 ? { stability: data.s, difficulty: data.d } : memoryFromHistory(history, w);
  const lastAnswer = data.lrt ? data.lrt * 1000 : (history.at(-1)?.id ?? null);
  const common = {
    ...fresh,
    ...memory,
    ease: row.factor ? row.factor / 1000 : fresh.ease,
    reps: row.reps,
    lapses: row.lapses,
    introduced: history[0]?.id,
  };
  // A card in a filtered deck keeps its real due date to one side.
  const due = row.odid && row.odue ? row.odue : row.due;

  if (row.type === 2) {
    const interval = Math.max(row.ivl, 1);
    return {
      ...common,
      state: State.Review,
      due: dayAt(due),
      scheduledDays: interval,
      // Without FSRS, Anki counts how late a card is from its due day, so place the last
      // review exactly one interval before it.
      lastReview: fsrs && lastAnswer ? lastAnswer : dayAt(due - interval),
    };
  }
  return {
    ...common,
    state: row.type === 3 ? State.Relearning : State.Learning,
    // Steps of a day or more are due on a numbered day; shorter ones at a time in seconds.
    due: due < 1e9 ? dayAt(due) : due * 1000,
    scheduledDays: Math.max(row.ivl, 0),
    left: row.left,
    lastReview: lastAnswer,
  };
}

// ---- Converting -------------------------------------------------------------

const groupBy = (rows, key) => {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[key])) groups.set(row[key], []);
    groups.get(row[key]).push(row);
  }
  return groups;
};

function convert(all, now) {
  const tables = new Set(all("select name from sqlite_master where type = 'table'").map((row) => row.name));
  if (!tables.has('cards') || !tables.has('notes')) throw new Error('This is not an Anki collection.');
  const source = tables.has('notetypes') ? readCurrent(all) : readLegacy(all);

  const fsrs = source.config.fsrs === true;
  const today = ankiToday(source.crt, source.config.creationOffset, now);
  const dayAt = (day) => {
    const date = new Date(dayStart(now));
    date.setDate(date.getDate() + day - today);
    return date.getTime() + DAY / 2; // mid-day, clear of the rollover and of clock changes
  };

  // Real templates are a few KB; a huge one could build a huge card out of a short note.
  const longTemplate = (t) => [t.front, t.back].some((side) => Buffer.byteLength(String(side ?? '')) > MAX_TEMPLATE);
  if (source.notetypes.some((n) => n.templates.some(longTemplate))) throw new Error(TOO_LARGE);
  const notetypes = new Map(source.notetypes.map((n) => [n.id, n]));
  // Hand-made collections may keep a cut-down review log, or none; what is missing counts as empty.
  const logged = tables.has('revlog') ? new Set(all('select name from pragma_table_info(\'revlog\')').map((c) => c.name)) : new Set();
  const column = (name) => (logged.has(name) ? name : `null as ${name}`);
  const history = groupBy(
    ['id', 'cid', 'ease', 'type'].every((name) => logged.has(name))
      ? all(`select id, cid, ease, ${column('ivl')}, ${column('lastIvl')}, ${column('time')}, type from revlog
          where ease between 1 and 4 and type < 3 order by id`)
      : [],
    'cid',
  );
  // Each card is read with its note's text, so one long note shared by many cards would be held
  // many times over: the total is checked before anything is read.
  // Hand-made collections may have no tags.
  const tags = all("select name from pragma_table_info('notes')").some((c) => c.name === 'tags') ? 'n.tags' : "''";
  const [size] = all(`select count(*) as cards, sum(length(n.flds) + length(${tags})) as chars from cards c join notes n on n.id = c.nid`);
  if (size.cards > MAX_CARDS || (size.chars ?? 0) > MAX_TEXT) throw new Error(TOO_LARGE);
  const rows = all(
    `select c.id, c.did, c.ord, c.mod, c.type, c.queue, c.due, c.ivl, c.factor, c.reps, c.lapses,
            c.left, c.odue, c.odid, c.data, n.mid, n.flds, ${tags} as tags
       from cards c join notes n on n.id = c.nid order by c.id`,
  );

  const result = { decks: [], suspended: 0, blank: 0, sound: false, missingImages: 0 };
  // Templates can repeat a field, so the text the cards are given is counted as well.
  let text = 0;
  const byDeck = groupBy(rows.map((row) => ({ ...row, deck: row.odid || row.did })), 'deck');
  for (const deck of source.decks) {
    const options = withDefaults(deck.options);
    const { settings, custom } = deckSettings(options, fsrs);
    const cards = [];
    const topics = new Set();
    for (const row of byDeck.get(deck.id) ?? []) {
      if (row.queue === -1) {
        result.suspended++;
        continue;
      }
      const notetype = notetypes.get(row.mid);
      const { front, back } = notetype ? renderCard(notetype, row.flds.split('\x1f'), row.ord) : { front: '', back: '' };
      if (!front) {
        result.blank++;
        continue;
      }
      // The deck is read in the languages its first card's template names.
      if (!cards.length) Object.assign(settings, templateLangs(notetype.templates[row.ord] ?? notetype.templates[0] ?? {}));
      text += front.length + back.length;
      if (text > MAX_TEXT) throw new Error(TOO_LARGE);
      if (/\[sound:/i.test(row.flds)) result.sound = true;
      let tagTopic = topicFromTags(row.tags);
      if (tagTopic) {
        const key = JSON.stringify(tagTopic);
        if (topics.has(key) || topics.size < MAX_TOPICS) topics.add(key);
        else tagTopic = null;
      }
      cards.push({
        ankiId: row.id,
        front,
        back,
        ...(tagTopic && { tagTopic }),
        // Anki numbers a card by the time it was made.
        created: row.id > 1e11 ? row.id : row.mod * 1000,
        updated: row.mod * 1000,
        position: row.due,
        ...cardSchedule(row, history.get(row.id) ?? [], { fsrs, w: settings.fsrsParams, dayAt }),
        history: reviewHistory(history.get(row.id) ?? []),
      });
    }
    if (!cards.length) continue;

    // Recall shows new cards oldest first. Anki has its own order for them, so hand the
    // new cards' creation times out again in that order.
    const fresh = cards.filter((card) => card.state === State.New).sort((a, b) => a.position - b.position);
    const times = fresh.map((card) => card.created).sort((a, b) => a - b);
    fresh.forEach((card, i) => (card.created = times[i]));
    for (const card of cards) delete card.position;

    result.decks.push({ ankiId: deck.id, name: deck.name, settings, custom, cards });
  }
  return result;
}

// ---- Images -----------------------------------------------------------------

const PACKAGE_IMAGE = /\[image:([^\]\s]+)\]/g;

const decodeName = (name) => {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

/**
 * Swap each image token naming a file in the package for the stored copy, using
 * `store(names)`, which returns a map of package names to stored names. Images it could not
 * store are left out, and so are cards left with nothing on the front.
 */
async function storeImages(result, store) {
  const names = new Set();
  for (const deck of result.decks) {
    for (const card of deck.cards) {
      for (const side of [card.front, card.back]) for (const m of side.matchAll(PACKAGE_IMAGE)) names.add(decodeName(m[1]));
    }
  }
  if (!names.size) return;
  const stored = await store([...names]);
  result.missingImages = [...names].filter((name) => !stored.has(name)).length;
  const swap = (text) =>
    text
      .replace(PACKAGE_IMAGE, (_, name) => (stored.has(decodeName(name)) ? imageToken(stored.get(decodeName(name))) : ''))
      .replace(/[ \t]+\n|\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  for (const deck of result.decks) {
    const before = deck.cards.length;
    deck.cards = deck.cards.filter((card) => {
      card.front = swap(card.front);
      card.back = swap(card.back);
      return card.front !== '';
    });
    result.blank += before - deck.cards.length;
  }
  result.decks = result.decks.filter((deck) => deck.cards.length);
}

// ---- Entry points -----------------------------------------------------------

const ZSTD = [0x28, 0xb5, 0x2f, 0xfd];
const isZstd = (bytes) => ZSTD.every((byte, i) => bytes[i] === byte);

// The most a package's collection, and each of its other files, may unpack to; a small hostile
// file must not be able to fill the server's memory.
const MAX_COLLECTION = 64 * 1024 * 1024;
const MAX_MEDIA_FILE = 25 * 1024 * 1024;
// The most image bytes one import saves. A real deck's images come to a few MB.
const MAX_IMAGE_BYTES = 200 * 1024 * 1024;
const TOO_LARGE = 'This Anki file is too large to open.';
// The most cards, and characters of card text, one collection may give. A real one has a few
// hundred cards and tens of thousands of characters.
const MAX_CARDS = 100_000;
const MAX_TEXT = 64_000_000;
// The most one card template may take, and the most characters one side may be filled to.
const MAX_TEMPLATE = 64 * 1024;
const MAX_SIDE = 1_000_000;

async function unzstd(bytes, limit) {
  const { zstdDecompressSync } = await import('node:zlib');
  if (!zstdDecompressSync) throw new Error('This Anki file needs Node.js 22.15 or newer to open.');
  try {
    return zstdDecompressSync(bytes, { maxOutputLength: limit });
  } catch (error) {
    if (error instanceof RangeError) throw new Error(TOO_LARGE);
    throw error;
  }
}

/**
 * Refuse a collection whose schema could run code of its own while it is read: a view (which
 * can hide an endless query behind a table's name), a trigger, a generated column (which can
 * make a huge value out of nothing as a row is read) or a virtual table. Anki uses none.
 */
function checkSchema(db) {
  db.exec('PRAGMA trusted_schema = OFF');
  const count = (sql) => db.prepare(sql).get().n;
  const refused =
    count("SELECT count(*) AS n FROM sqlite_master WHERE type IN ('view', 'trigger')") > 0 ||
    count("SELECT count(*) AS n FROM sqlite_master WHERE sql LIKE '%CREATE%VIRTUAL%TABLE%'") > 0 ||
    count("SELECT count(*) AS n FROM sqlite_master m, pragma_table_xinfo(m.name) x WHERE m.type = 'table' AND x.hidden IN (2, 3)") > 0;
  if (refused) throw new Error('This Anki collection has parts Recall cannot open.');
}

/**
 * Decks and cards from the bytes of an Anki collection database:
 * `{ decks: [{ ankiId, name, settings, custom, cards }], suspended, blank, sound, missingImages }`.
 * `storeImagesFor(names)` keeps the images the cards show, given their names in the package,
 * and returns a map of those names to stored ones. Without it, images are left out.
 */
export async function readAnkiCollection(bytes, now = Date.now(), storeImagesFor = async () => new Map()) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    throw new Error('Importing from Anki needs Node.js 22.5 or newer.');
  }
  // Current Anki compresses the database inside the package.
  if (isZstd(bytes)) bytes = await unzstd(bytes, MAX_COLLECTION);
  if (utf8.decode(bytes.subarray(0, 15)) !== 'SQLite format 3') throw new Error('This is not an Anki collection.');

  // SQLite reads from a file, so the database spends a moment in a temporary folder.
  const folder = await mkdtemp(join(tmpdir(), 'recall-anki-'));
  let db;
  let result;
  try {
    const file = join(folder, 'collection.db');
    await writeFile(file, bytes);
    db = new DatabaseSync(file, { readOnly: true });
    checkSchema(db);
    result = convert((sql) => db.prepare(sql).all(), now);
  } finally {
    db?.close();
    await rm(folder, { recursive: true, force: true });
  }
  await storeImages(result, storeImagesFor);
  return result;
}

/**
 * Package file names by the names cards use for them. Older packages list them as JSON;
 * current ones as compressed protobuf, where an entry's place in the list is its file name.
 */
async function mediaFiles(files) {
  if (!files.has('media')) return new Map();
  let bytes = await files.get('media')(MAX_MEDIA_FILE);
  if (isZstd(bytes)) bytes = await unzstd(bytes, MAX_MEDIA_FILE);
  if (utf8.decode(bytes.subarray(0, 64)).trimStart().startsWith('{')) {
    return new Map(Object.entries(JSON.parse(utf8.decode(bytes))).map(([file, name]) => [name, file]));
  }
  // Field numbers are from Anki's media.proto: entries = 1, and in each, name = 1.
  return new Map(
    (protobuf(bytes).get(1) ?? []).map((entry, i) => {
      const m = protobuf(entry);
      return [pbText(m, 1), String(pbNumber(m, 255, i))];
    }),
  );
}

/**
 * Decks and cards from an Anki .apkg or .colpkg file, as `readAnkiCollection` gives them.
 * `saveImage(bytes)` keeps an image and returns its stored name, or throws for a file that is
 * not an image Recall can show.
 */
export async function readAnkiPackage(bytes, { now = Date.now(), saveImage, maxImageBytes = MAX_IMAGE_BYTES } = {}) {
  const files = readZip(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), 'Anki');
  // Newest layout first; packages made for older versions of Anki carry the other two.
  const name = ['collection.anki21b', 'collection.anki21', 'collection.anki2'].find((n) => files.has(n));
  if (!name) throw new Error('This file has no Anki collection in it.');
  const media = await mediaFiles(files);
  return readAnkiCollection(await files.get(name)(MAX_COLLECTION), now, async (names) => {
    const stored = new Map();
    // A card may name the same file in a second way, such as with its spaces written as %20.
    const byFile = new Map();
    // Past its share of image bytes, the import goes on without the rest of its images.
    let room = maxImageBytes;
    for (const image of names) {
      const file = media.get(image) ?? media.get(decodeName(image));
      if (!file || !files.has(file) || !saveImage) continue;
      if (!byFile.has(file)) {
        // Not an image Recall can show, or larger than any image it takes: the cards go without it.
        const unpack = async () => {
          const data = await files.get(file)(MAX_MEDIA_FILE);
          return isZstd(data) ? unzstd(data, MAX_MEDIA_FILE) : data;
        };
        const save = async (data) => {
          if (data.length > room) {
            room = 0;
            return null;
          }
          room -= data.length;
          return saveImage(data);
        };
        byFile.set(file, await unpack().then(save).catch(() => null));
      }
      if (byFile.get(file)) stored.set(image, byFile.get(file));
    }
    return stored;
  });
}
