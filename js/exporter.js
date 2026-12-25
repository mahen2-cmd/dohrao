// Writes a deck out for other programs: its cards in order, each one's topic as a tag, and a
// CSV file. The server uses the same order and tags when it makes an Anki package.

import { effectiveTopic } from './topics.js';

// Tags are separated by spaces, and `::` divides a group from its topic.
const tagPart = (name) => String(name ?? '').replace(/:{2,}/g, ':').replace(/^[:\s]+|[:\s]+$/g, '').replace(/\s+/g, '_');

/**
 * A card's topic as an Anki tag: `Verbs::Simple_future` for the topic "Simple future" in the group
 * "Verbs", `Food` for a topic with no group, and `''` for an unsorted card. Importing the tag
 * makes the same topic again (`topicFromTags` in anki.js).
 */
export function topicTag(deck, card) {
  const id = effectiveTopic(deck, card);
  const topic = id && deck.topics.find((t) => t.id === id);
  if (!topic) return '';
  const group = topic.groupId && (deck.groups ?? []).find((g) => g.id === topic.groupId);
  return [group?.name, topic.name].map(tagPart).filter(Boolean).join('::');
}

/** A deck's cards in the order they are studied new: oldest first, then the reserve in its order. */
export function exportOrder(cards) {
  const place = (c) => (c.reserved ? (c.order ?? Infinity) : -1);
  return [...cards].sort((a, b) => {
    if (Boolean(a.reserved) !== Boolean(b.reserved)) return a.reserved ? 1 : -1;
    const [x, y] = [place(a), place(b)];
    return x === y ? a.created - b.created : x - y;
  });
}

const cell = (text) => (/[",;\t\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** A deck as CSV text, one card a row: Front, Back and Tags. Starts with a mark that tells Excel it is UTF-8. */
export function deckCsv(deck, cards) {
  const rows = exportOrder(cards).map((c) => [c.front ?? '', c.back ?? '', topicTag(deck, c)]);
  return `\uFEFF${[['Front', 'Back', 'Tags'], ...rows].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** A file name made from a deck's name, without the characters Windows refuses. */
export function exportFileName(name, extension) {
  const safe = String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '');
  return `${safe || 'deck'}.${extension}`;
}
