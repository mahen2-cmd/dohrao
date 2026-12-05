// The daily reminder's wording in English, Urdu script and Roman Urdu, and when a person's
// reminders fall on a study day. Shared by the browser and the server, so it takes the
// time-zone helpers as parameters instead of importing them.
// The Urdu script wording is unreviewed. A native reader should look it over.

import { HELP_LANGS } from './help.js';

/** The languages a reminder can be written in, as on the "How it works" page. */
export const REMINDER_LANGS = HELP_LANGS.map(([code]) => code);

/** The default time of the first reminder, in minutes after midnight (19:00). */
export const DEFAULT_MINUTE = 1140;

/** How long after the first reminder the follow-up comes, in minutes. */
export const FOLLOWUP_AFTER = 150;

/** How late a reminder may still be sent, in minutes. */
export const LATE_LIMIT = 60;

// Reminders before this minute (04:00) belong to the study day that began the day before.
const DAY_STARTS = 240;

// The "Even N helps." sentence is left out unless more than N cards are due.
const HELPS_AT = 5;

const TEXT = {
  en: {
    cards: (n) => `${n} ${n === 1 ? 'card' : 'cards'}`,
    first: (c, mins) => `${c} waiting${mins}`,
    about: (m) => ` · about ${m} min`,
    followup: (c) => `Still ${c} waiting.`,
    helps: `Even ${HELPS_AT} helps.`,
    test: 'Reminders are working.',
  },
  ur: {
    cards: (n) => `${n} کارڈ`,
    first: (c, mins) => `${c} باقی ${plural('ہے', 'ہیں', c)}${mins}`,
    about: (m) => ` · تقریباً ${m} منٹ`,
    followup: (c) => `ابھی بھی ${c} باقی ${plural('ہے', 'ہیں', c)}۔`,
    helps: `${HELPS_AT} بھی کافی ہیں۔`,
    test: 'ریمائنڈر کام کر رہے ہیں۔',
  },
  'ur-Latn': {
    cards: (n) => `${n} ${n === 1 ? 'card' : 'cards'}`,
    first: (c, mins) => `${c} baqi ${plural('hai', 'hain', c)}${mins}`,
    about: (m) => ` · taqreeban ${m} min`,
    followup: (c) => `Abhi bhi ${c} baqi ${plural('hai', 'hain', c)}.`,
    helps: `${HELPS_AT} bhi kaafi hain.`,
    test: 'Reminders kaam kar rahe hain.',
  },
};

// Picks the singular or plural verb from a phrase that starts with "1 ".
function plural(one, many, phrase) {
  return /^1\s/.test(phrase) ? one : many;
}

/**
 * The notification for a reminder: its title and body. `kind` is 'first', 'followup' or
 * 'test'. `due` is how many cards are waiting, and `minutes` about how long they take (or
 * null when that is not known). An unknown language falls back to English.
 */
export function reminderText(lang, kind, { due, minutes } = {}) {
  const t = TEXT[lang] || TEXT.en;
  const cards = t.cards(due);
  let body;
  if (kind === 'test') body = t.test;
  else if (kind === 'followup') body = due > HELPS_AT ? `${t.followup(cards)} ${t.helps}` : t.followup(cards);
  else body = t.first(cards, minutes == null ? '' : t.about(minutes));
  return { title: 'Dohrao', body };
}

// The calendar date after a 'YYYY-MM-DD' one, worked out without any local time.
function nextDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * When a person's reminders fall on one study day, as `{ kind, at }` in epoch ms. `dayKey`
 * is the study day ('2026-12-05'). `atLocal(date, minute)` gives the epoch ms of a local
 * time, and `dayEnd` is when the study day ends. The follow-up is left out if it would
 * fall at or after the end of the day.
 */
export function momentsFor({ minute, followup }, dayKey, atLocal, dayEnd) {
  const date = minute < DAY_STARTS ? nextDate(dayKey) : dayKey;
  const first = atLocal(date, minute);
  const moments = [{ kind: 'first', at: first }];
  const later = first + FOLLOWUP_AFTER * 60000;
  if (followup && later < dayEnd) moments.push({ kind: 'followup', at: later });
  return moments;
}
