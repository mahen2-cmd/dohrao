import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORECAST_FROM, MIN_DAYS, fitLine, forecast, pastMisses } from '../js/forecast.js';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
/** The pile before the first day and after each, from what each day added; today adds none so far. */
const pileOf = (added, start = 100) => {
  let sum = start;
  return [start, ...added.map((n) => (sum += n)), sum];
};
const steady = (days, n) => Array(days).fill(n);
// Weeks of bursts and gaps, as real piles grow.
const bursts = Array.from({ length: 8 }, () => [30, 0, 20, 0, 0, 13, 0]).flat();

test('the forecast learns from 26 October 2026', () => {
  assert.equal(new Date(FORECAST_FROM).toDateString(), 'Mon Oct 26 2026');
});

test('fitLine finds a line exactly', () => {
  const { slope, end } = fitLine([3, 5, 7, 9]);
  near(slope, 2);
  near(end, 9);
});

test('a steady pace is carried on', () => {
  const { pace, points, misses } = forecast(pileOf(steady(60, 5)), { days: 30, cap: 1e6 });
  near(pace, 5, 0.3);
  assert.equal(points.length, 30);
  // Models that slow down were wrong about this past, so they have little say.
  near(points[29].y, 400 + 150, 25);
  assert.ok(misses.miss < 25);
});

test('a pace that has been slowing is not carried on in a straight line', () => {
  const ys = pileOf(Array.from({ length: 60 }, (_, i) => Math.round(30 * 0.96 ** i)));
  const now = ys.at(-1);
  const { points, misses } = forecast(ys, { days: 60, cap: 1e6 });
  const fit = fitLine(ys.slice(0, -1));
  assert.ok(points[59].y - now < (fit.slope * 60) / 3, 'well under the line');
  assert.ok(misses.miss < misses.line / 3, `${misses.miss} against ${misses.line}`);
});

test('the range holds the forecast, widens and never falls below today', () => {
  const ys = pileOf(bursts);
  const { points } = forecast(ys, { days: 60, cap: 1e6 });
  for (const [i, p] of points.entries()) {
    assert.ok(p.lo <= p.y && p.y <= p.hi, `day ${i + 1}`);
    assert.ok(p.lo >= ys.at(-1));
    if (i) assert.ok(p.y >= points[i - 1].y);
  }
  assert.ok(points[59].hi - points[59].lo > points[6].hi - points[6].lo);
});

test('the same data gives the same forecast, and a longer one starts the same', () => {
  const ys = pileOf(bursts);
  const short = forecast(ys, { days: 30, cap: 1e6 });
  assert.deepEqual(forecast(ys, { days: 30, cap: 1e6 }), short);
  assert.deepEqual(forecast(ys, { days: 90, cap: 1e6 }).points.slice(0, 30), short.points);
});

test('today, not over yet, moves the start but not the pace', () => {
  const ys = pileOf(bursts);
  const later = [...ys.slice(0, -1), ys.at(-1) + 50];
  const a = forecast(ys, { days: 10, cap: 1e6 });
  const b = forecast(later, { days: 10, cap: 1e6 });
  assert.equal(a.pace, b.pace);
  near(b.points[9].y - a.points[9].y, 50);
});

test('it stops at the cards there are and says when', () => {
  const ys = pileOf(steady(60, 5));
  const { points, runsOut } = forecast(ys, { days: 30, cap: ys.at(-1) + 50 });
  assert.ok(runsOut >= 9 && runsOut <= 12, `ran out on ${runsOut}`);
  assert.ok(points.every((p) => p.hi <= ys.at(-1) + 50));
  assert.equal(forecast(ys, { days: 30, cap: 1e6 }).runsOut, null);
});

test('past misses use nothing later than the day they were made on', () => {
  const calm = steady(40, 5);
  const before = pastMisses(pileOf(calm).slice(0, -1), 7);
  // One more day only adds one more guess to judge; every earlier one must stay as it was.
  const after = pastMisses(pileOf([...calm, 500]).slice(0, -1), 7);
  assert.equal(after.n, before.n + 1);
  near(after.miss * after.n - before.miss * before.n, 495, 5);
});

test('too few days, or no cards added, give no forecast', () => {
  assert.equal(forecast(pileOf(steady(MIN_DAYS - 1, 5)), { days: 30, cap: 1e6 }), null);
  assert.ok(forecast(pileOf(steady(MIN_DAYS, 5)), { days: 30, cap: 1e6 }));
  assert.equal(forecast(pileOf(steady(MIN_DAYS, 5)), { days: 30, cap: 1e6 }).misses, null);
  assert.equal(forecast(pileOf(steady(30, 0)), { days: 30, cap: 1e6 }), null);
});
