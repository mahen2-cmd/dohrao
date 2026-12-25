import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTts } from '../tts.js';

test('an ur-PK request picks the Urdu voice', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-tts-test-'));
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await rm(dataDir, { recursive: true, force: true });
  });
  await writeFile(
    join(dataDir, 'tts.json'),
    JSON.stringify({ azureKey: 'fake-key', azureRegion: 'westeurope', voice: 'pt-PT-RaquelNeural' }),
  );
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), body: options.body });
    return new Response(Buffer.from('fake mp3'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  // `root` has no .tts folder, so Edge and Piper are not offered.
  const tts = createTts({ root: dataDir, dataDir });

  const { engine } = await tts.prepare('آپ کہاں رہتے ہیں؟', 'ur-PK');
  assert.equal(engine, 'azure:ur-PK-UzmaNeural');
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /^https:\/\/westeurope\.tts\.speech\.microsoft\.com\//);
  assert.match(requests[0].body, /xml:lang='ur-PK'/);
  assert.match(requests[0].body, /<voice name='ur-PK-UzmaNeural'>آپ کہاں رہتے ہیں؟<\/voice>/);
});

test('German is read by Google Translate, even where Azure has a key', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-tts-test-'));
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await rm(dataDir, { recursive: true, force: true });
  });
  await writeFile(join(dataDir, 'tts.json'), JSON.stringify({ azureKey: 'fake-key', azureRegion: 'westeurope' }));
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(new URL(url));
    return new Response(Buffer.from('fake mp3'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  const tts = createTts({ root: dataDir, dataDir });
  assert.equal((await tts.prepare('Schöne Grüße!', 'de-DE')).engine, 'google:de-DE');
  assert.equal(urls.length, 1);
  assert.equal(urls[0].hostname, 'translate.google.com');
  assert.equal(urls[0].searchParams.get('tl'), 'de-DE');
  assert.equal(urls[0].searchParams.get('q'), 'Schöne Grüße!');
});

test('at most four pieces of audio are made at once; cached audio does not wait', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-tts-test-'));
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await rm(dataDir, { recursive: true, force: true });
  });
  await writeFile(join(dataDir, 'tts.json'), JSON.stringify({ azureKey: 'fake-key', azureRegion: 'westeurope' }));
  let running = 0;
  let most = 0;
  let held = true;
  const waiting = [];
  globalThis.fetch = async () => {
    running++;
    most = Math.max(most, running);
    if (held) await new Promise((resolve) => waiting.push(resolve));
    running--;
    return new Response(Buffer.from('fake mp3'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  const tts = createTts({ root: dataDir, dataDir });
  held = false;
  await tts.prepare('already here', 'pt-PT');
  held = true;

  const jobs = Array.from({ length: 7 }, (_, i) => tts.prepare(`sentence ${i}`, 'pt-PT'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(running, 4, 'four are being made, the rest wait');
  const cached = await tts.prepare('already here', 'pt-PT');
  assert.equal(cached.fresh, false);
  held = false;
  while (waiting.length) {
    waiting.shift()();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const done = await Promise.all(jobs);
  assert.equal(done.length, 7);
  assert.ok(done.every((d) => d.fresh));
  assert.equal(most, 4);
});

test('an Azure call that hangs is given up, so it cannot hold a slot for ever', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-tts-test-'));
  const realFetch = globalThis.fetch;
  const realTimeout = AbortSignal.timeout;
  t.after(async () => {
    globalThis.fetch = realFetch;
    AbortSignal.timeout = realTimeout;
    await rm(dataDir, { recursive: true, force: true });
  });
  await writeFile(join(dataDir, 'tts.json'), JSON.stringify({ azureKey: 'fake-key', azureRegion: 'westeurope', engine: 'azure' }));
  // Time runs out at once, and the stub only ever answers by being aborted.
  AbortSignal.timeout = () => AbortSignal.abort(new DOMException('timed out', 'TimeoutError'));
  const urls = [];
  globalThis.fetch = (url, options = {}) => {
    urls.push(String(url));
    if (String(url).includes('microsoft')) {
      return new Promise((_, reject) => {
        if (options.signal?.aborted) reject(options.signal.reason);
        options.signal?.addEventListener('abort', () => reject(options.signal.reason));
      });
    }
    return Promise.reject(new Error('offline'));
  };
  const tts = createTts({ root: dataDir, dataDir });
  await assert.rejects(tts.prepare('olá', 'pt-PT'));
  assert.match(urls[0], /microsoft/);
});

test('saved says whether a clip is already made, whatever its spacing', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-tts-test-'));
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await rm(dataDir, { recursive: true, force: true });
  });
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(Buffer.from('fake mp3'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  const tts = createTts({ root: dataDir, dataDir });
  assert.equal(await tts.saved('olá mundo', 'pt-PT'), false);
  assert.equal(calls, 0, 'checking makes nothing');
  await tts.prepare('olá mundo', 'pt-PT');
  assert.equal(await tts.saved('olá mundo', 'pt-PT'), true);
  assert.equal(await tts.saved('  olá   mundo ', 'pt-PT'), true);
  assert.equal(await tts.saved('olá mundo', 'en-US'), false);
  assert.equal(await tts.saved('', 'pt-PT'), false);
  assert.equal(await tts.saved('olá', 'bad lang'), false);
});

test('a clip kept only by a fallback engine is not saved, and kept-only serving makes nothing', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'recall-tts-test-'));
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await rm(dataDir, { recursive: true, force: true });
  });
  // Azure comes first; Google is the fallback.
  await writeFile(join(dataDir, 'tts.json'), JSON.stringify({ azureKey: 'k', azureRegion: 'westeurope', voice: 'pt-PT-RaquelNeural' }));
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(Buffer.from('fake mp3'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  const tts = createTts({ root: dataDir, dataDir });
  const hash = createHash('sha256').update('olá').digest('hex').slice(0, 32);
  await mkdir(join(dataDir, 'audio', 'google_pt-PT'), { recursive: true });
  await writeFile(join(dataDir, 'audio', 'google_pt-PT', `${hash}.mp3`), 'fallback');
  assert.equal(await tts.saved('olá', 'pt-PT'), false);
  assert.equal(await tts.speak('olá', 'pt-PT', { keptOnly: true }), null);
  assert.equal(calls, 0, 'nothing made');
  // Once the first engine has it, saved and kept-only serving agree.
  await tts.prepare('olá', 'pt-PT');
  assert.equal(calls, 1);
  assert.equal(await tts.saved('olá', 'pt-PT'), true);
  const kept = await tts.speak('olá', 'pt-PT', { keptOnly: true });
  assert.equal(kept.body.toString(), 'fake mp3');
  assert.equal(calls, 1, 'still nothing more made');
});
