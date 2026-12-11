// What a card side holds besides plain text: maths and images.
//   \( ... \)        maths within a line
//   \[ ... \]        maths on a line of its own
//   [image:<name>]   an image kept by the server in data/media/
// Used by the app to draw cards, and by the server and scripts to work out what to read aloud.

import { mathSpeech } from './mathspeech.js';

const TOKEN = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\[image:([^\]\s]+)\]/g;

/** A side's text split into parts: `{ text }`, `{ math, display }` and `{ image }`. */
export function parseContent(raw) {
  const text = String(raw ?? '');
  const parts = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    if (m[3] !== undefined) parts.push({ image: m[3] });
    else parts.push({ math: (m[1] ?? m[2]).trim(), display: m[2] !== undefined });
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** Where each piece of maths sits in a side's text: `[{ start, end, math, display }]`. */
export function mathSpans(raw) {
  const text = String(raw ?? '');
  return [...text.matchAll(TOKEN)]
    .filter((m) => m[3] === undefined)
    .map((m) => ({ start: m.index, end: m.index + m[0].length, math: (m[1] ?? m[2]).trim(), display: m[2] !== undefined }));
}

/** Maths as it is written on a card. */
export const mathToken = (math, display) => (display ? `\\[ ${math} \\]` : `\\( ${math} \\)`);

/** Whether a side holds anything other than plain text. */
export const hasRichContent = (text) => parseContent(text).some((part) => part.text === undefined);

/** The words of a side to read aloud: its text and maths, without images. */
export function speechText(text) {
  return parseContent(text)
    .map((part) => (part.math !== undefined ? ` ${mathSpeech(part.math)} ` : part.text ?? ' '))
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/ ([?.,;:!])/g, '$1')
    .trim();
}

const BULLET = /^\s*•/;

/**
 * A side split into runs of lines: `{ text, list }`, where `list` marks consecutive lines that
 * start with a bullet (•). The line break between two runs is dropped, as each run is drawn as
 * its own block. A side with no bullets, or one whose bullets sit inside maths, is one run.
 */
export function bulletRuns(raw) {
  const text = String(raw ?? '');
  const lines = text.split('\n');
  if (!lines.some((line) => BULLET.test(line))) return [{ text, list: false }];
  const runs = [];
  let at = 0;
  for (const line of lines) {
    const list = BULLET.test(line);
    const last = runs.at(-1);
    if (last && last.list === list) last.lines.push(line);
    else runs.push({ list, start: at, lines: [line] });
    at += line.length + 1;
  }
  const inMath = (i) => mathSpans(text).some((m) => m.start < i && i < m.end);
  if (runs.slice(1).some((run) => inMath(run.start))) return [{ text, list: false }];
  return runs.map(({ list, lines: l }) => ({ text: l.join('\n'), list }));
}

// A line starting "Show more" folds away the rest of a side. Decks from Anki carry it as the
// <summary> of a <details> block, which turns into plain text on import.
const MORE = /^[ \t]*show more[ \t:.…▾▼⌄↓>»-]*/im;

/** A side split at its "Show more" line: `shown` before it, `more` after it (null when nothing is folded). */
export function splitMore(raw) {
  const text = String(raw ?? '');
  const m = MORE.exec(text);
  if (!m) return { shown: text, more: null };
  const more = text.slice(m.index + m[0].length).trim();
  return { shown: text.slice(0, m.index).trimEnd(), more: more || null };
}

/** The names of the images a side shows. */
export const imageNames = (text) => parseContent(text).filter((part) => part.image).map((part) => part.image);

/** The token that shows a stored image on a card. */
export const imageToken = (name) => `[image:${name}]`;

// ---- Image files ------------------------------------------------------------

// Stored images are named by a hash of their bytes, so the same picture is only kept once.
export const MEDIA_NAME = /^[0-9a-f]{32}\.(png|jpg|gif|webp|svg)$/;

export const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const startsWith = (bytes, signature, offset = 0) => signature.every((byte, i) => bytes[offset + i] === byte);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

/** The file extension of an image from its first bytes, or null when it is not one Recall shows. */
export function imageType(bytes) {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpg';
  if (startsWith(bytes, ascii('GIF8'))) return 'gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'webp';
  const head = new TextDecoder().decode(bytes.subarray(0, 1000)).replace(/^﻿/, '').trimStart();
  if (head.startsWith('<') && /<svg[\s>]/i.test(head)) return 'svg';
  return null;
}
