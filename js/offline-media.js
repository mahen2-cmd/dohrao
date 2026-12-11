// Pictures for offline: the addresses of every picture the cards show, fetched in the
// background so the service worker keeps them (it stores api/media/ answers in media-v1).

import { parseContent } from './content.js';

const FIELDS = ['front', 'back', 'urdu'];

/** Where a stored image is served from. */
export const mediaUrl = (name) => `api/media/${encodeURIComponent(name)}`;

/** The address of each picture `cards` show, once each. */
export function mediaNames(cards) {
  const urls = new Set();
  for (const card of cards) {
    for (const field of FIELDS) {
      for (const part of parseContent(card[field])) if (part.image) urls.add(mediaUrl(part.image));
    }
  }
  return [...urls];
}

/**
 * Run `task` on each item, `concurrency` at a time, until `stop()` says to. Resolves when the
 * ones started have finished.
 */
export async function eachAtOnce(items, concurrency, task, stop = () => false) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) await task(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

/** Ask for each address, a few at a time; the worker keeps the answers. Resolves `{ ok, failed }`. */
export async function prefetch(urls, { fetch, concurrency = 4 }) {
  let ok = 0;
  let failed = 0;
  await eachAtOnce(urls, concurrency, async (url) => {
    try {
      if ((await fetch(url)).ok) ok++;
      else failed++;
    } catch {
      failed++;
    }
  });
  return { ok, failed };
}
