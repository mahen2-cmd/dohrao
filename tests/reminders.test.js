import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REMINDER_LANGS, DEFAULT_MINUTE, FOLLOWUP_AFTER, LATE_LIMIT, reminderText, momentsFor } from '../js/reminders.js';

test('English wording', () => {
  const body = (kind, o) => reminderText('en', kind, o).body;
  assert.equal(body('first', { due: 12, minutes: 4 }), '12 cards waiting · about 4 min');
  assert.equal(body('first', { due: 12, minutes: null }), '12 cards waiting');
  assert.equal(body('first', { due: 1, minutes: 1 }), '1 card waiting · about 1 min');
  assert.equal(body('followup', { due: 12 }), 'Still 12 cards waiting. Even 5 helps.');
  assert.equal(body('followup', { due: 6 }), 'Still 6 cards waiting. Even 5 helps.');
  assert.equal(body('followup', { due: 5 }), 'Still 5 cards waiting.');
  assert.equal(body('followup', { due: 3 }), 'Still 3 cards waiting.');
  assert.equal(body('test', {}), 'Reminders are working.');
});

test('Roman Urdu wording', () => {
  const body = (kind, o) => reminderText('ur-Latn', kind, o).body;
  assert.equal(body('first', { due: 12, minutes: 4 }), '12 cards baqi hain · taqreeban 4 min');
  assert.equal(body('followup', { due: 12 }), 'Abhi bhi 12 cards baqi hain. 5 bhi kaafi hain.');
  assert.equal(body('followup', { due: 3 }), 'Abhi bhi 3 cards baqi hain.');
  assert.equal(body('test', {}), 'Reminders kaam kar rahe hain.');
  assert.equal(body('first', { due: 1, minutes: null }), '1 card baqi hai');
});

test('every language has every kind, with the title and the due number', () => {
  assert.deepEqual(REMINDER_LANGS, ['en', 'ur', 'ur-Latn']);
  for (const lang of REMINDER_LANGS) {
    for (const kind of ['first', 'followup', 'test']) {
      const { title, body } = reminderText(lang, kind, { due: 17, minutes: 6 });
      assert.equal(title, 'Dohrao');
      assert.ok(body.length > 0);
      if (kind !== 'test') assert.ok(body.includes('17'), `${lang} ${kind}: ${body}`);
    }
    assert.ok(reminderText(lang, 'followup', { due: 3 }).body.includes('3'));
  }
});

test('an unknown language falls back to English', () => {
  assert.deepEqual(reminderText('fr', 'test', {}), reminderText('en', 'test', {}));
});

test('constants', () => {
  assert.equal(DEFAULT_MINUTE, 1140);
  assert.equal(FOLLOWUP_AFTER, 150);
  assert.equal(LATE_LIMIT, 60);
});

// A stand-in for the zone-bound atLocal: the date and minute as UTC.
const atLocal = (date, minute) => Date.parse(`${date}T00:00:00Z`) + minute * 60000;
const dayEnd = atLocal('2026-12-06', 240);

test('moments: first and follow-up 150 minutes apart', () => {
  const m = momentsFor({ minute: 1140, followup: true }, '2026-12-05', atLocal, dayEnd);
  assert.deepEqual(m.map((x) => x.kind), ['first', 'followup']);
  assert.equal(m[0].at, atLocal('2026-12-05', 1140));
  assert.equal(m[1].at - m[0].at, 150 * 60000);
});

test('moments: follow-up off gives one', () => {
  const m = momentsFor({ minute: 1140, followup: false }, '2026-12-05', atLocal, dayEnd);
  assert.deepEqual(m.map((x) => x.kind), ['first']);
});

test('moments: before 04:00 falls on the next date', () => {
  const m = momentsFor({ minute: 60, followup: false }, '2026-12-05', atLocal, dayEnd);
  assert.equal(m[0].at, atLocal('2026-12-06', 60));
  const edge = momentsFor({ minute: 239, followup: false }, '2026-12-31', atLocal, dayEnd);
  assert.equal(edge[0].at, atLocal('2027-01-01', 239));
  const on = momentsFor({ minute: 240, followup: false }, '2026-12-05', atLocal, dayEnd);
  assert.equal(on[0].at, atLocal('2026-12-05', 240));
});

test('moments: no follow-up at or after the end of the study day', () => {
  const first = atLocal('2026-12-05', 180);
  const m = momentsFor({ minute: 180, followup: true }, '2026-12-05', atLocal, first + 30 * 60000);
  assert.deepEqual(m.map((x) => x.kind), ['first']);
  const exact = momentsFor({ minute: 180, followup: true }, '2026-12-05', atLocal, first + 150 * 60000);
  assert.equal(exact.length, 1);
});
