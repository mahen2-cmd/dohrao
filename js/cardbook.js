// The cards in memory, by deck. A deck read from the device's copy stays as its JSON text until its
// cards are asked for: only the cards being studied are ready at once. A big collection is nearly all
// reserve, and turning tens of thousands of cards into objects is most of the work of opening it.

export class CardBook {
  // Deck id → `{ list }`, or, not opened yet, `{ text, studied, reserve }`: the JSON of all its
  // cards, those not on reserve as objects, and how many are on reserve.
  #decks = new Map();
  // Card id → card, for every card that is an object by now.
  #byId = new Map();
  #read;

  /** A book holding `cards`; `read` completes each card as it is parsed from a deck's text. */
  constructor(cards = [], read = (c) => c) {
    this.#read = read;
    for (const c of cards) this.add(c);
  }

  /** Hold a deck as the text of its cards. */
  addText(deckId, text, studied, reserve) {
    for (const c of studied) this.#byId.set(c.id, c);
    this.#decks.set(deckId, { text, studied, reserve });
  }

  #open(deckId) {
    const d = this.#decks.get(deckId);
    if (!d || d.list) return d?.list;
    // A card already in use stays the same object, with what has been done to it since.
    const list = JSON.parse(d.text).map((c) => this.#byId.get(c.id) ?? this.#read(c));
    for (const c of list) this.#byId.set(c.id, c);
    this.#decks.set(deckId, { list });
    return list;
  }

  /** The card with this id, or undefined. */
  get(id) {
    const c = this.#byId.get(id);
    if (c || typeof id !== 'string') return c;
    const mark = JSON.stringify(id);
    for (const [deckId, d] of this.#decks) {
      if (d.list || !d.text.includes(mark)) continue;
      this.#open(deckId);
      if (this.#byId.has(id)) break;
    }
    return this.#byId.get(id);
  }

  /** A new list of a deck's cards. */
  inDeck(deckId) {
    return [...(this.#open(deckId) ?? [])];
  }

  /** A new list of a deck's cards that are not on reserve. */
  studied(deckId) {
    const d = this.#decks.get(deckId);
    return (d?.list ?? d?.studied ?? []).filter((c) => !c.reserved);
  }

  /** How many cards a deck holds, and how many of them are on reserve. */
  sizes(deckId) {
    const d = this.#decks.get(deckId);
    if (!d) return { cards: 0, reserve: 0 };
    if (!d.list) return { cards: d.studied.length + d.reserve, reserve: d.reserve };
    let reserve = 0;
    for (const c of d.list) if (c.reserved) reserve++;
    return { cards: d.list.length, reserve };
  }

  /** The ids of the decks that hold cards. */
  deckIds() {
    return [...this.#decks.keys()];
  }

  /** Every card, deck by deck. */
  all() {
    return this.deckIds().flatMap((id) => this.#open(id));
  }

  /** The cards of the decks whose text may hold `word`: every deck opened already, and those of the rest that do. */
  mentioning(word) {
    return [...this.#decks].flatMap(([id, d]) => (d.list || d.text.includes(word) ? this.#open(id) : []));
  }

  add(card) {
    if (!this.#decks.has(card.deckId)) this.#decks.set(card.deckId, { list: [] });
    this.#open(card.deckId).push(card);
    this.#byId.set(card.id, card);
  }

  /** Take cards out. */
  remove(cards) {
    const gone = new Set(cards);
    for (const deckId of new Set(cards.map((c) => c.deckId))) this.#take(deckId, gone);
    for (const c of cards) this.#byId.delete(c.id);
  }

  /** Put a card whose `deckId` was `from` in the deck it now names. */
  moved(card, from) {
    this.#take(from, new Set([card]));
    this.add(card);
  }

  #take(deckId, gone) {
    const list = this.#open(deckId)?.filter((c) => !gone.has(c)) ?? [];
    if (list.length) this.#decks.set(deckId, { list });
    else this.#decks.delete(deckId);
  }

  /** Take a deck's cards out without opening it. */
  forget(deckId) {
    const d = this.#decks.get(deckId);
    if (!d) return;
    for (const c of d.list ?? d.studied) this.#byId.delete(c.id);
    this.#decks.delete(deckId);
  }
}
