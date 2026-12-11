import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaNames, mediaUrl, prefetch } from '../js/offline-media.js';
import { deckClips } from '../js/speech-parts.js';

const A = '0123456789abcdef0123456789abcdef.png';
const B = 'fedcba9876543210fedcba9876543210.jpg';

test('mediaNames finds each picture once across cards', () => {
  const cards = [
    { front: `Look [image:${A}]`, back: 'gato' },
    { front: 'cão', back: `[image:${A}] and [image:${B}]` },
    { front: 'x', back: 'y', urdu: `[image:${B}]` },
    { front: '\\( x^2 \\)', back: 'plain' },
  ];
  assert.deepEqual(mediaNames(cards).sort(), [mediaUrl(A), mediaUrl(B)].sort());
  assert.equal(mediaUrl(A), `api/media/${A}`);
  assert.deepEqual(mediaNames([]), []);
});

test('prefetch fetches every address, four at a time, and counts what failed', async () => {
  let running = 0;
  let most = 0;
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    running++;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 2));
    running--;
    if (url === 'bad') throw new TypeError('Failed to fetch');
    return { ok: url !== 'missing', status: url === 'missing' ? 404 : 200 };
  };
  const urls = ['a', 'b', 'bad', 'c', 'missing', 'd', 'e', 'f', 'g'];
  const result = await prefetch(urls, { fetch });
  assert.deepEqual(result, { ok: 7, failed: 2 });
  assert.deepEqual(asked.sort(), [...urls].sort());
  assert.equal(most, 4);
});

const deck = { id: 'd1', speak: 'back', frontLang: 'en-US', backLang: 'pt-PT', saveAudio: true };

test('deckClips covers reserve cards and only auto-play sides', () => {
  const cards = [
    { id: 'c1', deckId: 'd1', front: 'cat', back: 'gato' },
    { id: 'c2', deckId: 'd1', front: 'dog', back: 'cão', reserved: true },
    // A reversed card shows the deck's back on its front, so its front is read in Portuguese.
    { id: 'c3', deckId: 'd1', front: 'casa', back: 'house', reversed: true },
    { id: 'c4', deckId: 'd1', front: 'again', back: 'gato' },
    { id: 'c5', deckId: 'd1', front: 'picture', back: `[image:${A}]` },
  ];
  assert.deepEqual(deckClips(deck, cards), [
    { text: 'gato', lang: 'pt-PT' },
    { text: 'cão', lang: 'pt-PT' },
    { text: 'casa', lang: 'pt-PT' },
  ]);
  assert.deepEqual(deckClips({ ...deck, speak: 'front' }, cards), [
    { text: 'cat', lang: 'en-US' },
    { text: 'dog', lang: 'en-US' },
    { text: 'house', lang: 'en-US' },
    { text: 'again', lang: 'en-US' },
    { text: 'picture', lang: 'en-US' },
  ]);
  assert.equal(deckClips({ ...deck, speak: 'both' }, cards).length, 8);
  assert.deepEqual(deckClips({ ...deck, speak: 'none' }, cards), []);
  assert.deepEqual(deckClips({ ...deck, saveAudio: false }, cards), []);
});

test('deckClips reads the Urdu a side shows in its own voice', () => {
  const urduDeck = { ...deck, speak: 'front', urdu: true, frontShows: 'both' };
  const cards = [{ id: 'c1', deckId: 'd1', front: 'cat', back: 'gato', urdu: 'بلی' }];
  assert.deepEqual(deckClips(urduDeck, cards), [
    { text: 'cat', lang: 'en-US' },
    { text: 'بلی', lang: 'ur-PK' },
  ]);
});
