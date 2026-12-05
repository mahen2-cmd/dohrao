import test from 'node:test';
import assert from 'node:assert/strict';

import { validZone, zonedClock, atLocal } from '../server/zone.js';

test('validZone accepts real zones and rejects the rest', () => {
  assert.equal(validZone('Asia/Karachi'), true);
  assert.equal(validZone('Europe/Lisbon'), true);
  assert.equal(validZone('Mars/Base'), false);
  assert.equal(validZone(''), false);
  assert.equal(validZone('A'.repeat(65)), false);
  assert.equal(validZone(null), false);
  assert.equal(validZone(5), false);
});

test('zonedClock reads the local minute, study day and day bounds', () => {
  const c = zonedClock(Date.UTC(2026, 11, 5, 14, 0), 'Asia/Karachi');
  assert.equal(c.minute, 1140);
  assert.equal(c.date, '2026-12-05');
  assert.equal(c.dayKey, '2026-12-05');
  assert.equal(c.dayStart, Date.UTC(2026, 11, 4, 23, 0));
  assert.equal(c.nextDay, Date.UTC(2026, 11, 5, 23, 0));
});

test('after midnight but before 4am is still the previous study day', () => {
  const c = zonedClock(Date.UTC(2026, 11, 5, 21, 30), 'Asia/Karachi');
  assert.equal(c.date, '2026-12-06');
  assert.equal(c.dayKey, '2026-12-05');
});

test('a study day is 23 or 25 hours long across a clock change', () => {
  // The clocks change at 1am, before the 4am rollover, so it is the study day
  // that began the day before which contains the change.
  const spring = zonedClock(Date.UTC(2026, 2, 28, 12, 0), 'Europe/Lisbon');
  assert.equal(spring.nextDay - spring.dayStart, 23 * 3600e3);
  const autumn = zonedClock(Date.UTC(2026, 9, 24, 12, 0), 'Europe/Lisbon');
  assert.equal(autumn.nextDay - autumn.dayStart, 25 * 3600e3);
});

test('atLocal turns a local wall time into epoch ms', () => {
  assert.equal(atLocal('2026-03-29', 1140, 'Europe/Lisbon'), Date.UTC(2026, 2, 29, 18, 0));
});
