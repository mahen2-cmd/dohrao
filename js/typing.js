// Typed answers on writing decks: what counts as right, where a wrong answer differs, and
// which ratings each outcome allows. Pure, so the study screen and the tests share it.
import { hasRichContent, speechText, splitMore } from './content.js';
import { englishSide, learnedLang, portugueseSide } from './urdu.js';

/** The accent buttons under the answer box on a Portuguese deck, in order. */
export const ACCENTS = ['á', 'à', 'â', 'ã', 'ç', 'é', 'ê', 'í', 'ó', 'ô', 'õ', 'ú'];

/**
 * Accents typed from any keyboard: a mark straight after a letter, which it looks like, turns
 * the pair into the accented letter (a~ ã, a' á, a` à, e^ ê, c, ç). Keyed by mark, then letter.
 */
export const ACCENT_MARKS = {
  '~': { a: 'ã', o: 'õ' },
  "'": { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú' },
  '`': { a: 'à' },
  '^': { a: 'â', e: 'ê', o: 'ô' },
  ',': { c: 'ç' },
};

/** The same for a German deck: a" ä, o" ö, u" ü, s" ß. */
export const GERMAN_ACCENTS = ['ä', 'ö', 'ü', 'ß'];
export const GERMAN_MARKS = { '"': { a: 'ä', o: 'ö', u: 'ü', s: 'ß' } };

/** A deck's accent buttons and the marks that type them. */
export const accentsFor = (deck) =>
  learnedLang(deck) === 'de' ? { letters: GERMAN_ACCENTS, marks: GERMAN_MARKS } : { letters: ACCENTS, marks: ACCENT_MARKS };

/**
 * The text with the letter and mark just before `caret` made into one accented letter, and where
 * the caret then is; null when those two characters are not a letter and its mark.
 */
export function accentMark(value, caret, marks = ACCENT_MARKS) {
  if (caret < 2) return null;
  const letter = value[caret - 2];
  const accented = marks[value[caret - 1]]?.[letter.toLowerCase()];
  if (!accented) return null;
  const replaced = letter === letter.toLowerCase() || accented === 'ß' ? accented : accented.toUpperCase();
  return { value: value.slice(0, caret - 2) + replaced + value.slice(caret), caret: caret - 1 };
}

// A slash counts as a space, so "o pai / a mãe" may be typed "o pai, a mãe" or "o pai a mãe".
const PUNCTUATION = /[.,!?¡¿;:"'«»\-–—/]/g;

/** Text as compared: no bracketed notes or punctuation, lower case, single spaces. Accents stay. */
export const normaliseAnswer = (text) =>
  String(text ?? '')
    .normalize('NFC')
    .replace(/\([^)]*\)/g, ' ')
    .replace(PUNCTUATION, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** A side's plain text before any "Show more" line, without markup. */
const plainShown = (raw) => speechText(splitMore(raw).shown.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' '));

/**
 * Whether a " / " on the Portuguese side offers choices rather than a list: it does unless the
 * English side lists several things too ("the father / the mother"). A " / " in brackets, as in
 * "Thank you (m / f)", is a note about choices, not a list.
 */
const offersChoices = (card, deck) => !plainShown(card[englishSide(card, deck)] ?? '').replace(/\([^)]*\)/g, ' ').includes(' / ');

/**
 * What a card's Portuguese side asks to be typed: `shown`, its text, and `options`, the answers
 * accepted: the whole, and each side of a " / " when those are choices (see offersChoices). Null
 * when it holds an image or maths, or no words.
 */
export function expectedAnswer(card, deck) {
  const raw = card[portugueseSide(card, deck)] ?? '';
  if (hasRichContent(raw)) return null;
  const shown = plainShown(raw);
  const whole = normaliseAnswer(shown);
  if (!whole) return null;
  const parts = shown.includes(' / ') && offersChoices(card, deck) ? shown.split(' / ').map(normaliseAnswer) : [];
  return { shown, options: [...new Set([whole, ...parts])].filter(Boolean) };
}

/** Whether what was typed is one of the accepted answers. */
export const checkAnswer = (typed, expected) => expected.options.includes(normaliseAnswer(typed));

/** The characters of `a` that are part of a longest common subsequence with `b`. */
function lcsMarks(a, b) {
  const t = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const kept = new Array(a.length).fill(false);
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) { kept[i++] = true; j++; }
    else if (t[i + 1][j] >= t[i][j + 1]) i++;
    else j++;
  }
  return kept;
}

/** How far apart two strings are, by the characters they don't share in order. */
const distance = (a, b) => a.length + b.length - 2 * lcsMarks(a, b).filter(Boolean).length;

/** What was typed, in runs marked `ok: false` where it differs from the nearest accepted answer. */
export function diffAnswer(typed, expected) {
  const chars = Array.from(String(typed ?? '').normalize('NFC'));
  if (chars.length === 0) return [];
  const lower = chars.map((c) => c.toLowerCase());
  const target = expected.options.reduce((best, o) => (distance(lower, Array.from(o)) < distance(lower, Array.from(best)) ? o : best));
  const kept = lcsMarks(lower, Array.from(target));
  const runs = [];
  chars.forEach((c, i) => {
    const ok = kept[i] || /[\s.,!?¡¿;:"'«»\-–—/]/.test(c);
    if (runs.length && runs.at(-1).ok === ok) runs.at(-1).text += c;
    else runs.push({ text: c, ok });
  });
  return runs;
}

/** The ratings allowed: all four on an untyped card, Hard to Easy when right, Again when wrong. */
export const allowedRatings = (correct) => (correct === null ? [1, 2, 3, 4] : correct ? [2, 3, 4] : [1]);

/** Whether a deck asks for every answer to be typed. */
export const isWritingDeck = (deck) => deck?.writing === true;
