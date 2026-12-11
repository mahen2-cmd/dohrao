// A short fingerprint of what one person sees, so a phone whose copy is current is not sent it again.

import { createHash } from 'node:crypto';

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
// The same deck or card with its fields in another order (a field the phone added last comes
// before the view's own on the server) is the same deck or card.
function keysSorted(obj) {
  const out = {};
  for (const key of Object.keys(obj).sort()) out[key] = obj[key];
  return out;
}
const inOrder = (list) => [...list].sort(byId).map(keysSorted);

/**
 * The fingerprint of a view (as buildView returns it) read with voice `engine`: the first 16
 * bytes of a SHA-256, in base64url. Decks and cards are taken in id order, each with its fields
 * in name order, so the same collection in another order has the same fingerprint. The view
 * itself is left as it is.
 */
export function fingerprintOf(view, engine) {
  const sorted = { ...view, decks: inOrder(view.decks), cards: inOrder(view.cards) };
  return createHash('sha256').update(`${JSON.stringify(sorted)}\n${engine}`).digest().subarray(0, 16).toString('base64url');
}
