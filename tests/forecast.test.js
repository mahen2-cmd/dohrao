import test from 'node:test';
import assert from 'node:assert/strict';

import { FORECAST_FROM, MIN_DAYS, fitLine, forecast, tQuantile } from '../js/forecast.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('the data starts on 17 November 2026 and needs a week of it', () => {
  assert.equal(new Date(FORECAST_FROM).toDateString(), new Date(2026, 10, 17).toDateString());
  assert.equal(MIN_DAYS, 7);
});

test('a straight line is fitted exactly', () => {
  const f = fitLine([1, 3, 5, 7, 9, 11, 13]);
  close(f.slope, 2);
  close(f.intercept, 1);
  close(f.r2, 1);
  close(f.s, 0);
  assert.equal(f.n, 7);
});

test('a noisy line: least squares by hand', () => {
  // x 0..4, y 2 4 5 4 5: x̄ 2, ȳ 4, Sxy 6, Sxx 10, slope 0.6, intercept 2.8,
  // residuals -0.8 0.6 1 -0.6 -0.2, SSE 2.4, SST 6, R² 0.6, s √(2.4/3).
  const f = fitLine([2, 4, 5, 4, 5]);
  close(f.slope, 0.6);
  close(f.intercept, 2.8);
  close(f.r2, 0.6);
  close(f.s, Math.sqrt(0.8));
});

test('t quantiles for the 95% interval', () => {
  close(tQuantile(5), 2.571, 1e-3);
  close(tQuantile(21), 2.080, 1e-3);
  close(tQuantile(200), 1.972, 5e-3);
});

test('the forecast continues the line with a widening 95% range', () => {
  const ys = [2, 4, 5, 4, 5, 7, 8, 8, 10];
  const f = fitLine(ys);
  const out = forecast(ys, { days: 5, cap: 1000 });
  assert.equal(out.points.length, 5);
  out.points.forEach((p, i) => {
    close(p.y, f.intercept + f.slope * (ys.length + i));
    assert.ok(p.lo < p.y && p.y < p.hi);
  });
  const width = (p) => p.hi - p.lo;
  assert.ok(width(out.points[4]) > width(out.points[0]));
  // Interval by the formula at the first forecast day.
  const x = ys.length;
  const xbar = (ys.length - 1) / 2;
  const sxx = ys.reduce((s, _, i) => s + (i - xbar) ** 2, 0);
  close(out.points[0].hi - out.points[0].y, tQuantile(ys.length - 2) * f.s * Math.sqrt(1 + 1 / ys.length + (x - xbar) ** 2 / sxx));
  assert.equal(out.runsOut, null);
});

test('the forecast stops at the cards there are and says when they run out', () => {
  const ys = [0, 10, 20, 30, 40, 50, 60];
  const out = forecast(ys, { days: 10, cap: 95 });
  assert.equal(out.runsOut, 3);                 // 70, 80, 90, then 100 ≥ 95 on the 4th day ahead (index 3)
  assert.ok(out.points.every((p) => p.y <= 95 && p.hi <= 95));
  assert.equal(out.points[9].y, 95);
});

test('the forecast never drops below today', () => {
  const out = forecast([50, 48, 47, 45, 44, 42, 40], { days: 3, cap: 1000 });
  assert.ok(out.points.every((p) => p.y >= 40 && p.lo >= 40));
});

test('too few days, or no change at all, gives no forecast', () => {
  assert.equal(forecast([1, 2, 3, 4, 5, 6], { days: 3, cap: 100 }), null);
  assert.equal(forecast([5, 5, 5, 5, 5, 5, 5], { days: 3, cap: 100 }), null);
});
