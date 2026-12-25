// What each side of a card reads aloud, and in which language. Used to play a side and to
// download a deck's audio for offline.

import { speechText } from './content.js';
import { englishSide, shownSide } from './urdu.js';

export const URDU_LANG = 'ur-PK';

/** How a card side is shown with its Urdu, or null when the side shows no Urdu. */
export function urduShown(card, deck, side) {
  if (side !== englishSide(card, deck)) return null;
  const shown = shownSide(card, deck);
  return shown.urdu == null ? null : shown;
}

// A reversed card shows the deck's back on its front, so each of its sides takes the
// language and the auto-play setting of the deck's other side.
export const deckSide = (card, side) => (card.reversed ? (side === 'front' ? 'back' : 'front') : side);
export const sideLang = (card, deck, side) => deck[`${deckSide(card, side)}Lang`];

/**
 * What one side of a card reads aloud, as `{ text, lang }` parts in order: the words it
 * shows, in its language, then any Urdu it shows. The Urdu is always read from its own
 * script, even when Roman Urdu is shown.
 */
export function sideSpeech(card, deck, side) {
  const lang = sideLang(card, deck, side);
  const shown = urduShown(card, deck, side);
  if (!shown) return [{ text: speechText(card[side]), lang }];
  return [
    ...(shown.english == null ? [] : [{ text: speechText(shown.english), lang }]),
    { text: card.urdu, lang: URDU_LANG },
  ];
}

/** Whether one side of a card has any words to read aloud. */
export const hasSpeech = (card, deck, side) => sideSpeech(card, deck, side).some(({ text }) => text.trim() !== '');

/**
 * Whether a card's front is only heard, not shown: on a listening deck, for a front with words to
 * read. A reversed card there has the deck's other side on its front, so it is shown as usual.
 */
export const heardOnly = (card, deck) => deck.listening === true && !card.reversed && hasSpeech(card, deck, 'front');

/** Whether auto-play reads this side of the card. A front that is only heard is always read. */
export const speaksSide = (card, deck, side) =>
  deck.speak === deckSide(card, side) || deck.speak === 'both' || (side === 'front' && heardOnly(card, deck));

/**
 * The clips auto-play reads for `cards` (the deck's, the reserve included), as `{ text, lang }`
 * once each. None when the deck keeps no audio or reads nothing aloud.
 */
export function deckClips(deck, cards) {
  if (deck.saveAudio === false || (deck.speak === 'none' && !deck.listening)) return [];
  const clips = new Map();
  for (const card of cards) {
    for (const side of ['front', 'back']) {
      if (!speaksSide(card, deck, side)) continue;
      for (const { text, lang } of sideSpeech(card, deck, side)) {
        if (text.trim() && !clips.has(`${lang}\n${text}`)) clips.set(`${lang}\n${text}`, { text, lang });
      }
    }
  }
  return [...clips.values()];
}
