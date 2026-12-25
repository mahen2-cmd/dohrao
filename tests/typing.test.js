import test from 'node:test';
import assert from 'node:assert/strict';

import { ACCENTS, ACCENT_MARKS, accentMark, accentsFor, allowedRatings, checkAnswer, diffAnswer, expectedAnswer, isWritingDeck, normaliseAnswer } from '../js/typing.js';

const deck = { frontLang: 'en-GB', backLang: 'pt-PT' };
const expect = (back) => expectedAnswer({ front: 'x', back }, deck);

test('the accent buttons, in order', () => {
  assert.deepEqual(ACCENTS, ['á', 'à', 'â', 'ã', 'ç', 'é', 'ê', 'í', 'ó', 'ô', 'õ', 'ú']);
});

test('normalising ignores case, punctuation and spacing but keeps accents', () => {
  assert.equal(normaliseAnswer('  A Casa é NOVA. '), 'a casa é nova');
  assert.equal(normaliseAnswer('«Olá!» — tudo bem?'), 'olá tudo bem');
});

test('the expected answer drops bracketed notes', () => {
  assert.deepEqual(expect('a bica (Lisbon word)').options, ['a bica']);
});

test('either side of a slash is an answer, as is the whole', () => {
  assert.deepEqual(expect('interessado / interessada').options, ['interessado interessada', 'interessado', 'interessada']);
});

test('only the text before Show more is asked for', () => {
  assert.equal(expect('o ano\nShow more\nnotes').shown, 'o ano');
});

test('images, maths and empty answers cannot be typed', () => {
  assert.equal(expect('[image:0123456789abcdef0123456789abcdef.png]'), null);
  assert.equal(expect('\\( x^2 \\)'), null);
  assert.equal(expect('...'), null);
});

test('a reversed card takes its answer from the front', () => {
  assert.deepEqual(expectedAnswer({ front: 'o gato', back: 'the cat', reversed: true }, deck).options, ['o gato']);
});

test('accents count, capitals and the full stop do not', () => {
  const e = expect('Olá.');
  assert.equal(checkAnswer('olá', e), true);
  assert.equal(checkAnswer('OLÁ', e), true);
  assert.equal(checkAnswer('ola', e), false);
  assert.equal(checkAnswer('', e), false);
});

test('articles count, spacing does not', () => {
  const e = expect('o ano');
  assert.equal(checkAnswer('ano', e), false);
  assert.equal(checkAnswer('o anó', e), false);
  assert.equal(checkAnswer(' o  ano ', e), true);
});

test('one option of several is right', () => {
  assert.equal(checkAnswer('interessada', expect('interessado / interessada')), true);
});

test('the diff marks the wrong letters of what was typed', () => {
  const runs = diffAnswer('o anó', expect('o ano'));
  assert.equal(runs.map((r) => r.text).join(''), 'o anó');
  const wrong = runs.filter((r) => !r.ok);
  assert.equal(wrong.length, 1);
  assert.equal(wrong[0].text, 'ó');
  assert.deepEqual(diffAnswer('', expect('o ano')), []);
});

test('which ratings are allowed', () => {
  assert.deepEqual(allowedRatings(null), [1, 2, 3, 4]);
  assert.deepEqual(allowedRatings(true), [2, 3, 4]);
  assert.deepEqual(allowedRatings(false), [1]);
});

test('only writing: true makes a writing deck', () => {
  assert.equal(isWritingDeck({ writing: true }), true);
  assert.equal(isWritingDeck({}), false);
  assert.equal(isWritingDeck({ writing: 'yes' }), false);
});

const pair = (front, back) => expectedAnswer({ front, back }, deck);

test('a list on the front needs every part of the answer', () => {
  const e = pair('the father / the mother', 'o pai / a mãe');
  assert.equal(checkAnswer('o pai', e), false);
  assert.equal(checkAnswer('o pai / a mãe', e), true);
  assert.equal(checkAnswer('Sim', pair('Yes / No', 'Sim. / Não.')), false);
});

test('choices in brackets on the front still accept one part', () => {
  const e = pair('Thank you (m / f)', 'Obrigado. / Obrigada.');
  assert.equal(checkAnswer('obrigada', e), true);
  assert.equal(checkAnswer('interessado', pair('interested', 'interessado / interessada')), true);
});

test('the whole answer may be typed with commas, spaces or a bare slash', () => {
  const e = pair('the father / the mother', 'o pai / a mãe');
  for (const typed of ['o pai, a mãe', 'o pai a mãe', 'o pai/a mãe']) assert.equal(checkAnswer(typed, e), true, typed);
});

test('a mark typed after a letter becomes its accent', () => {
  const at = (value) => accentMark(value, value.length);
  assert.deepEqual(at('a~'), { value: 'ã', caret: 1 });
  assert.deepEqual(at('nao~'), { value: 'naõ', caret: 3 });
  assert.deepEqual(at("voce^"), { value: 'você', caret: 4 });
  assert.deepEqual(at("cafe'"), { value: 'café', caret: 4 });
  assert.deepEqual(at('a`'), { value: 'à', caret: 1 });
  assert.deepEqual(at('c,'), { value: 'ç', caret: 1 });
  assert.deepEqual(at('A~'), { value: 'Ã', caret: 1 });
  assert.deepEqual(at('C,'), { value: 'Ç', caret: 1 });
});

test('the mark works mid-word, where the caret is', () => {
  assert.deepEqual(accentMark('maca, ok', 5), null);          // a comma after "a" is just a comma
  assert.deepEqual(accentMark('mac,a', 4), { value: 'maça', caret: 3 });
});

test('marks that make no Portuguese letter are left alone', () => {
  for (const v of ['b~', "x'", 'i^', 'u`', 'a,', '~', 'é~', '']) assert.equal(accentMark(v, v.length), null, v);
});

test('every accent button letter has a mark, in Portuguese and in German', () => {
  for (const deck of [{ backLang: 'pt-PT' }, { backLang: 'de-DE' }]) {
    const { letters, marks } = accentsFor(deck);
    for (const letter of letters) assert.ok(Object.values(marks).some((m) => Object.values(m).includes(letter)), letter);
  }
});

test('a German deck has its own letters and marks, also on a reversed copy', () => {
  for (const deck of [{ frontLang: 'en-US', backLang: 'de-DE' }, { frontLang: 'de-DE', backLang: 'en-US' }]) {
    const { letters, marks } = accentsFor(deck);
    assert.deepEqual(letters, ['ä', 'ö', 'ü', 'ß']);
    assert.deepEqual(accentMark('schoo"', 6, marks), { value: 'schoö', caret: 5 });
    assert.deepEqual(accentMark('Stras"', 6, marks), { value: 'Straß', caret: 5 });
    assert.deepEqual(accentMark('U"', 2, marks), { value: 'Ü', caret: 1 });
    assert.equal(accentMark('a~', 2, marks), null);
  }
  assert.equal(accentsFor({ backLang: 'pt-PT' }).letters, ACCENTS);
});

test('a German writing deck asks for the German', () => {
  const deck = { frontLang: 'en-US', backLang: 'de-DE' };
  const card = { front: 'the street', back: 'die Straße' };
  const expected = expectedAnswer(card, deck);
  assert.equal(expected.shown, 'die Straße');
  assert.ok(checkAnswer('Die Straße', expected));
  assert.ok(!checkAnswer('die Strasse', expected));
});
