// A straight-line forecast of the Studying pile: ordinary least squares on the pile's size at
// the end of each day since FORECAST_FROM, carried forward with a 95% prediction interval.
// Pure, so the Statistics page and the tests share it.

/** The first day the forecast learns from: 17 November 2026, local time. */
export const FORECAST_FROM = new Date(2026, 10, 17).getTime();

/** The fewest days of data it forecasts from. */
export const MIN_DAYS = 7;

// Two-sided 95% quantiles of Student's t, by degrees of freedom.
const T_TABLE = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131,
  2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];
const T_FAR = [[40, 2.021], [60, 2.0], [120, 1.98]];

/** The t value that leaves 2.5% in each tail, for `df` degrees of freedom. */
export function tQuantile(df) {
  if (df <= T_TABLE.length) return T_TABLE[Math.max(1, Math.round(df)) - 1];
  let [x0, y0] = [30, T_TABLE[29]];
  for (const [x1, y1] of T_FAR) {
    if (df <= x1) return y0 + ((y1 - y0) * (df - x0)) / (x1 - x0);
    [x0, y0] = [x1, y1];
  }
  // Past 120 it falls towards 1.96 as 1/df does.
  return 1.96 + ((1.98 - 1.96) * 120) / df;
}

/** The least-squares line through `ys` at x = 0, 1, 2, ...: slope, intercept, R², residual SE. */
export function fitLine(ys) {
  const n = ys.length;
  const xMean = (n - 1) / 2;
  const yMean = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let sst = 0;
  ys.forEach((y, x) => {
    sxx += (x - xMean) ** 2;
    sxy += (x - xMean) * (y - yMean);
    sst += (y - yMean) ** 2;
  });
  const slope = sxy / sxx;
  const intercept = yMean - slope * xMean;
  const sse = ys.reduce((s, y, x) => s + (y - intercept - slope * x) ** 2, 0);
  return { n, slope, intercept, r2: sst === 0 ? NaN : 1 - sse / sst, s: n > 2 ? Math.sqrt(sse / (n - 2)) : NaN, xMean, sxx, sst };
}

/**
 * The next `days` days after `ys` (one value per day, the last being today): `{ fit, points,
 * runsOut }`. Each point is `{ y, lo, hi }`, the line and its 95% prediction interval, kept
 * between today's value and `cap` (the most cards there are). `runsOut` is the index of the first
 * day the line reaches `cap`, or null. Null altogether with under MIN_DAYS days or no change.
 */
export function forecast(ys, { days, cap }) {
  if (ys.length < MIN_DAYS) return null;
  const fit = fitLine(ys);
  if (!(fit.sst > 0)) return null;
  const { n, slope, intercept, s, xMean, sxx } = fit;
  const t = tQuantile(n - 2);
  const floor = ys[n - 1];
  const clamp = (v) => Math.min(cap, Math.max(floor, v));
  let runsOut = null;
  const points = Array.from({ length: days }, (_, i) => {
    const x = n + i;
    const y = intercept + slope * x;
    if (runsOut === null && y >= cap) runsOut = i;
    const half = t * s * Math.sqrt(1 + 1 / n + (x - xMean) ** 2 / sxx);
    return { y: clamp(y), lo: clamp(y - half), hi: clamp(y + half) };
  });
  return { fit, points, runsOut };
}
