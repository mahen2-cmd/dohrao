// Downloading a deck's audio for offline. Each clip is asked for with download=1, which the
// server answers at once when it has the clip and otherwise makes slowly (answering 429 with
// Retry-After meanwhile). The answer is kept in the tts-v1 cache under the address the app
// plays from (`ttsUrl`), so playing offline finds it.

import { eachAtOnce } from './offline-media.js';

/** The address a clip is played from, and kept under. With `save` false the server keeps nothing. */
export const ttsUrl = (text, lang, save = true) =>
  `api/tts?text=${encodeURIComponent(text)}&lang=${encodeURIComponent(lang)}${save ? '' : '&save=0'}`;

/** After this many failures in a row, the voice service is taken to be busy and the download pauses. */
const FAILURES_TO_PAUSE = 5;
const RETRY_AFTER = 3;

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/**
 * Download the clips not kept yet, `concurrency` at a time. `hasClip(url)` and `keep(url, response)`
 * look in and add to the cache. `onProgress({ done, total, saved, failed })` follows each clip,
 * counting kept ones as done. Resolves `{ saved, failed, paused }`: the clips saved now, those
 * that failed, and whether it stopped after FAILURES_TO_PAUSE failures in a row; with
 * `cancelled: true` as well when `signal` stopped it.
 */
export async function downloadAudio(clips, { fetch, hasClip, keep, onProgress = () => {}, signal, wait = sleep, concurrency = 4 }) {
  const total = clips.length;
  let done = 0;
  let saved = 0;
  let failed = 0;
  let inARow = 0;
  let paused = false;
  const stopped = () => paused || Boolean(signal?.aborted);

  async function one({ text, lang }) {
    const url = ttsUrl(text, lang);
    if (await hasClip(url)) return 'kept';
    for (;;) {
      if (stopped()) return false;
      let res;
      try {
        res = await fetch(`${url}&download=1`, { signal });
      } catch {
        if (signal?.aborted) return false;
        return 'down'; // no connection
      }
      if (res.status === 429) {
        const seconds = Number(res.headers.get('Retry-After')) || RETRY_AFTER;
        await wait(seconds * 1000, signal);
        continue;
      }
      if (!res.ok) return res.status >= 500 ? 'down' : 'refused';
      try {
        await keep(url, res);
      } catch {
        return 'down'; // the phone could not store it, perhaps for want of room
      }
      saved++;
      return 'made';
    }
  }

  await eachAtOnce(clips, concurrency, async (clip) => {
    const result = await one(clip);
    if (result === false) return; // stopped while it ran
    if (result === 'made') inARow = 0;
    else if (result !== 'kept') {
      failed++;
      // A refusal of this one clip (4xx) says nothing about the voice service.
      if (result === 'down') inARow++;
      if (inARow >= FAILURES_TO_PAUSE) paused = true;
    }
    done++;
    onProgress({ done, total, saved, failed });
  }, stopped);

  const result = { saved, failed, paused };
  if (signal?.aborted) result.cancelled = true;
  return result;
}

/** How many of `clips` are kept: `{ saved, total }`. */
export async function audioStatus(clips, hasClip) {
  let saved = 0;
  for (const { text, lang } of clips) if (await hasClip(ttsUrl(text, lang))) saved++;
  return { saved, total: clips.length };
}
