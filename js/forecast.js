// A forecast of the Studying pile from the person's own pace: how many cards they took in on each
// past day. Cards come in bursts with gaps between, and a pace seldom holds for months, so instead
// of one straight line it weighs up many simple models. Each takes a recent pace (how far back it
// looks is `halfLife`) and lets it slow down day by day (`fade`). A model counts for more the closer
// it would have come to what really happened after each past day. The range comes from playing the
// future out many times with weeks picked from the person's own past, busy and empty ones alike.
// Pure, so the Statistics page and the tests share it.

/** The first day the forecast learns from, 26 October 2026: before it, pull times were not recorded. */
export const FORECAST_FROM = new Date(2026, 9, 26).getTime();

/** The fewest whole days of data it forecasts from. */
export const MIN_DAYS = 14;

// It learns from this many days at most, so an old pace is forgotten.
const LONGEST = 180;
const HALF_LIVES = [7, 14, 28, Infinity];
const FADES = [0.93, 0.95, 0.97, 0.98, 0.99, 1];
const MODELS = HALF_LIVES.flatMap((halfLife) => FADES.map((fade) => ({ halfLife, fade })));
// The days ahead at which a model is held against the past, and the days of data it starts from.
const CHECKS = [7, 14, 21, 28, 42];
const FIRST_CHECK = 6;
// How much worse than the best a model may be and still count: higher spreads the trust wider.
const TOLERANCE = 0.5;
const WEEK = 7;
const RUNS = 1000;
/** The share of the played-out futures inside the range. */
export const RANGE = 0.8;

/** Repeatable random numbers, so the same data always gives the same forecast. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How many days' worth of the first day's pace `h` days bring, when each keeps `fade` of the day before. */
const reach = (fade, h) => (fade === 1 ? h : (fade * (1 - fade ** h)) / (1 - fade));

/** For each day, the average of `added` up to it, a day counting half as much `halfLife` days later. */
function paces(added, halfLife) {
  const keep = 0.5 ** (1 / halfLife);
  let total = 0;
  let weight = 0;
  return added.map((n) => {
    total = total * keep + n;
    weight = weight * keep + 1;
    return total / weight;
  });
}

/**
 * What the models make of `added` (cards taken in on each day): `ahead(day, h)`, how many more
 * cards they expect `h` days after `day`, and `trust(day)`, each model's share of the say, both
 * from nothing later than `day`.
 */
function learn(added) {
  const byHalfLife = new Map(HALF_LIVES.map((halfLife) => [halfLife, paces(added, halfLife)]));
  const pile = running(added);
  const guess = ({ halfLife, fade }, day, h) => byHalfLife.get(halfLife)[day] * reach(fade, h);
  // Each model's misses known by each day, summed: a guess is judged on the day it was for.
  const missed = MODELS.map((model) => {
    const sums = added.map(() => 0);
    for (const h of CHECKS) {
      for (let from = FIRST_CHECK; from + h < added.length; from++) {
        sums[from + h] += Math.abs(pile[from] + guess(model, from, h) - pile[from + h]) / Math.sqrt(h);
      }
    }
    return running(sums);
  });
  const trust = (day) => {
    const judged = CHECKS.reduce((n, h) => n + Math.max(0, day - h - FIRST_CHECK + 1), 0);
    const misses = missed.map((sums) => (judged ? sums[day] / judged : 0));
    const best = Math.min(...misses);
    const says = misses.map((miss) => Math.exp(-(miss - best) / (TOLERANCE * (best || 1))));
    const all = says.reduce((a, b) => a + b, 0);
    return says.map((say) => say / all);
  };
  const ahead = (day, h, shares = trust(day)) => MODELS.reduce((sum, model, i) => sum + shares[i] * guess(model, day, h), 0);
  return { trust, ahead };
}

/** The slope of the least-squares line through `ys` at x = 0, 1, 2, ..., and its value at the last x. */
export function fitLine(ys) {
  const xMean = (ys.length - 1) / 2;
  const yMean = ys.reduce((a, b) => a + b, 0) / ys.length;
  let sxx = 0;
  let sxy = 0;
  ys.forEach((y, x) => {
    sxx += (x - xMean) ** 2;
    sxy += (x - xMean) * (y - yMean);
  });
  const slope = sxy / sxx;
  return { slope, end: yMean + slope * xMean };
}

/** The first index in the rising `sums` that `at` falls under. */
const pick = (sums, at) => {
  const i = sums.findIndex((sum) => at < sum);
  return i < 0 ? sums.length - 1 : i;
};

const running = (list) => {
  let sum = 0;
  return list.map((n) => (sum += n));
};

/** The range of the pile's growth on each of the next `days` days, from RUNS played-out futures. */
function playOut(added, shares, days) {
  const models = running(shares);
  // Every run of seven days there has been, a recent one likelier by the model's half-life.
  const last = added.length - WEEK;
  const weeks = new Map(HALF_LIVES.map((halfLife) => [halfLife, running(Array.from({ length: last + 1 }, (_, i) => 0.5 ** ((last - i) / halfLife)))]));
  const grown = Array.from({ length: days }, () => new Float64Array(RUNS));
  for (let run = 0; run < RUNS; run++) {
    // Its own random numbers, so a run starts the same however many days are asked for.
    const next = random(run * 1_000_003 + added.length);
    const { halfLife, fade } = MODELS[pick(models, next())];
    const sums = weeks.get(halfLife);
    let from = 0;
    let total = 0;
    for (let i = 0; i < days; i++) {
      if (i % WEEK === 0) from = pick(sums, next() * sums.at(-1));
      total += added[from + (i % WEEK)] * fade ** (i + 1);
      grown[i][run] = total;
    }
  }
  const at = (share) => Math.round(share * (RUNS - 1));
  return grown.map((values) => {
    values.sort();
    return [values[at((1 - RANGE) / 2)], values[at((1 + RANGE) / 2)]];
  });
}

/**
 * How far off the forecast would have been `h` days ahead, from each past day on what was known
 * then, against a straight line fitted to the same days: `{ h, n, miss, line }`, the average misses
 * in cards. Null when there are under a week of days to test on.
 */
export function pastMisses(ys, h = 28) {
  const added = ys.slice(1).map((y, i) => y - ys[i]);
  const { ahead } = learn(added);
  let miss = 0;
  let line = 0;
  let n = 0;
  for (let day = MIN_DAYS - 1; day + h < added.length; day++) {
    const [now, then] = [ys[day + 1], ys[day + 1 + h]];
    const fit = fitLine(ys.slice(1, day + 2));
    miss += Math.abs(now + ahead(day, h) - then);
    line += Math.abs(Math.max(now, fit.end + fit.slope * h) - then);
    n++;
  }
  return n < WEEK ? null : { h, n, miss: miss / n, line: line / n };
}

/**
 * The next `days` days after `ys`: the pile at the end of the day before the first, then of each
 * day, the last being today, which may not be over and so is only started from, not learnt from.
 * `{ pace, points, runsOut, misses }`: `pace`, the cards a day it expects at first; `points`, each
 * `{ y, lo, hi }`, the forecast and its likely range, kept between today's pile and `cap` (the most
 * cards there are); `runsOut`, the index of the first day it reaches `cap`, or null; `misses`, as
 * `pastMisses` gives. Null altogether with under MIN_DAYS whole days, or none that added a card.
 */
export function forecast(ys, { days, cap }) {
  const now = ys.at(-1);
  const whole = ys.slice(0, -1).slice(-(LONGEST + 1));
  const added = whole.slice(1).map((y, i) => y - whole[i]);
  if (added.length < MIN_DAYS || !added.some((n) => n > 0)) return null;
  const day = added.length - 1;
  const { trust, ahead } = learn(added);
  const shares = trust(day);
  const ranges = playOut(added, shares, days);
  const clamp = (v) => Math.min(cap, Math.max(now, v));
  let runsOut = null;
  const points = ranges.map(([lo, hi], i) => {
    const y = now + ahead(day, i + 1, shares);
    if (runsOut === null && y >= cap) runsOut = i;
    return { y: clamp(y), lo: clamp(Math.min(y, now + lo)), hi: clamp(Math.max(y, now + hi)) };
  });
  return { pace: ahead(day, 1, shares), points, runsOut, misses: pastMisses(whole) };
}
