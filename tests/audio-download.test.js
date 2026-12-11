import test from 'node:test';
import assert from 'node:assert/strict';
import { audioStatus, downloadAudio, ttsUrl } from '../js/audio-download.js';

const clips = (n) => Array.from({ length: n }, (_, i) => ({ text: `word ${i}`, lang: 'pt-PT' }));

/** A cache standing in for tts-v1, and a server that answers by the clip's text. */
function setup(answer = () => 200) {
  const cache = new Set();
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    const status = answer(url, asked.filter((u) => u === url).length);
    if (status === 'network') throw new TypeError('Failed to fetch');
    return { ok: status === 200, status, headers: { get: (name) => (name.toLowerCase() === 'retry-after' ? '3' : null) } };
  };
  const hasClip = async (url) => cache.has(url);
  const keep = async (url) => void cache.add(url);
  return { cache, asked, fetch, hasClip, keep };
}

test('ttsUrl matches the address played audio is kept under', () => {
  assert.equal(ttsUrl('olá mundo', 'pt-PT'), 'api/tts?text=ol%C3%A1%20mundo&lang=pt-PT');
  assert.equal(ttsUrl('x', 'en-US', false), 'api/tts?text=x&lang=en-US&save=0');
});

test('downloadAudio skips saved clips and reports progress', async () => {
  const s = setup();
  const list = clips(6);
  s.cache.add(ttsUrl(list[0].text, list[0].lang));
  s.cache.add(ttsUrl(list[3].text, list[3].lang));
  const progress = [];
  const result = await downloadAudio(list, { ...s, onProgress: (p) => progress.push(p) });
  assert.deepEqual(result, { saved: 4, failed: 0, paused: false });
  assert.equal(s.asked.length, 4);
  for (const url of s.asked) assert.match(url, /^api\/tts\?text=word%20\d&lang=pt-PT&download=1$/);
  // Kept under the address the app plays from, without download=1.
  for (const clip of list) assert.ok(s.cache.has(ttsUrl(clip.text, clip.lang)));
  assert.deepEqual(progress.at(-1), { done: 6, total: 6, saved: 4, failed: 0 });
  assert.equal(progress.length, 6);
  assert.deepEqual(await audioStatus(list, s.hasClip), { saved: 6, total: 6 });
});

test('downloadAudio waits on 429 and carries on', async () => {
  const s = setup((url, times) => (url.includes('word%201') && times === 1 ? 429 : 200));
  const waits = [];
  const result = await downloadAudio(clips(3), { ...s, wait: async (ms) => void waits.push(ms) });
  assert.deepEqual(result, { saved: 3, failed: 0, paused: false });
  assert.deepEqual(waits, [3000]);
  assert.equal(s.asked.length, 4);
});

test('downloadAudio pauses after 5 failures in a row; a second run skips what was saved', async () => {
  let broken = false;
  const s = setup((url) => {
    if (url.includes('word%204')) broken = true;
    return broken ? (url.includes('word%206') ? 'network' : 503) : 200;
  });
  const list = clips(20);
  const first = await downloadAudio(list, { ...s, concurrency: 1 });
  assert.equal(first.paused, true);
  assert.equal(first.saved, 4);
  assert.equal(first.failed, 5);
  assert.equal(s.asked.length, 9);
  broken = false;
  const fixed = setup();
  fixed.cache = s.cache;
  const second = await downloadAudio(list, { ...fixed, hasClip: s.hasClip, keep: s.keep });
  assert.deepEqual(second, { saved: 16, failed: 0, paused: false });
  assert.equal(fixed.asked.length, 16);
  assert.deepEqual(await audioStatus(list, s.hasClip), { saved: 20, total: 20 });
});

test('a failure between successes does not pause', async () => {
  const s = setup((url) => (/word%20[02468]&/.test(url) ? 500 : 200));
  const result = await downloadAudio(clips(10), { ...s, concurrency: 1 });
  assert.deepEqual(result, { saved: 5, failed: 5, paused: false });
});

test('downloadAudio stops when cancelled', async () => {
  const controller = new AbortController();
  const s = setup();
  const fetch = async (url, init) => {
    controller.abort();
    if (init.signal.aborted) throw new DOMException('aborted', 'AbortError');
    return s.fetch(url);
  };
  const result = await downloadAudio(clips(10), { ...s, fetch, signal: controller.signal, concurrency: 1 });
  assert.deepEqual(result, { saved: 0, failed: 0, paused: false, cancelled: true });
});
