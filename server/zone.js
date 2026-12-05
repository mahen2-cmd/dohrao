// Tells the time and the study day in a person's own IANA time zone.
import { ROLLOVER_HOUR } from '../js/fsrs.js';

const formatters = new Map();

function formatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Whether `tz` is a time zone name this server knows. */
export function validZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock fields of the instant `ms` in `tz`. */
function localFields(ms, tz) {
  const f = {};
  for (const p of formatter(tz).formatToParts(ms)) f[p.type] = Number(p.value);
  return f;
}

/** How far `tz` is ahead of UTC at the instant `ms`, in ms. */
function offsetAt(ms, tz) {
  const f = localFields(ms, tz);
  const asUtc = Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Epoch ms of the local wall time `minute` minutes after midnight on `date` ('2026-12-05'). */
export function atLocal(date, minute, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minute);
  let t = guess - offsetAt(guess, tz);
  t = guess - offsetAt(t, tz);
  return t;
}

/** The calendar date `days` after `date`, written the same way. */
function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * The time at `now` in `tz`: local date and minute after midnight, plus the
 * study day (which starts at the rollover hour) with its start and end.
 */
export function zonedClock(now, tz) {
  const f = localFields(now, tz);
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${f.year}-${pad(f.month)}-${pad(f.day)}`;
  const minute = f.hour * 60 + f.minute;
  const rollover = ROLLOVER_HOUR * 60;
  const dayKey = minute < rollover ? addDays(date, -1) : date;
  return {
    dayKey,
    dayStart: atLocal(dayKey, rollover, tz),
    nextDay: atLocal(addDays(dayKey, 1), rollover, tz),
    minute,
    date,
  };
}
