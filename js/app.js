import * as api from './api.js';
import { bulletRuns, hasRichContent, imageToken, mathSpans, mathToken, parseContent, speechText, splitMore } from './content.js';
import { DAY, MINUTE, Rating, State, dayStart } from './fsrs.js';
import { HELP, HELP_LANGS, HELP_LANG_KEY, initialHelpLang, isHelpKey } from './help.js';
import { parseSpreadsheet } from './importer.js';
import { createUndo } from './undo.js';
import { laneColor, mapBars } from './graphs.js';
import { TABBED_DECK_QUERY, clampAmount, ownTicks, pruneTicks, pullAllLabel, pullPreview, tickOne, tickRange } from './deckpage.js';
import { mergeAnkiResults } from './ankibatch.js';
import { deckCsv, exportFileName } from './exporter.js';
import { naturalOrder, suggestFolderName } from './importfolder.js';
import { folderLabel, folderTotals, pickRange, subtreeDecks, totalsLine } from './home.js';
import { HEAT_WEEKS, PHONE_QUERY, canSwipeFrom, classifySwipe, inTab, isRevealTap, swipeLeaning, tabFilters } from './phone.js';
import { answer as answerPractice, currentId, dropCard, practiceCards, startRound, staysInRound } from './practice.js';
import { FORECAST_FROM, MIN_DAYS, RANGE, forecast } from './forecast.js';
import { pileSeries } from './pile.js';
import { recentStudy, rightShare } from './progress.js';
import { currentEndpoint, pushState, registerWorker, subscribe, unsubscribe, workerVersion } from './push.js';
import { DEFAULT_MINUTE } from './reminders.js';
import { IOS_HINT, NEEDS_CONNECTION, chipText, isEditing, isNetworkError, keepChecking, mayCheck, movedElsewhere, reloadAfter, safeToReload, shouldRetryFirstAnswers } from './offline.js';
import { mediaNames, mediaUrl, prefetch } from './offline-media.js';
import { audioStatus, downloadAudio, ttsUrl } from './audio-download.js';
import { deckClips, hasSpeech, heardOnly, sideSpeech, speaksSide, urduShown } from './speech-parts.js';
import * as store from './store.js';
import { createStudyClock, formatStudyTime, isStudying, wordCount } from './studytime.js';
import { effectiveTopic, filterLabel, inFilter, readableTopicName, resolveFilter, topicKeyFromFileName, topicLabel } from './topics.js';
import { accentMark, accentsFor, allowedRatings, checkAnswer, diffAnswer, expectedAnswer, isWritingDeck } from './typing.js';
import { canTranslateDecks, englishSide, frontShows, learnedLang, portugueseText } from './urdu.js';

const app = document.getElementById('app');

// The phone layout (640px and narrower). Most of it is CSS; this is for the few places where
// what is listed differs by width. Crossing the breakpoint (a rotation) draws the screen again.
const phoneQuery = matchMedia(PHONE_QUERY);
const isPhone = () => phoneQuery.matches;
phoneQuery.addEventListener('change', () => render());
// Up to 1099px the deck page shows tabs instead of the reserve beside the cards.
const tabbedQuery = matchMedia(TABBED_DECK_QUERY);
const isTabbedDeck = () => tabbedQuery.matches;
tabbedQuery.addEventListener('change', () => render());
const toasts = document.getElementById('toasts');

// The card currently on screen in study mode, and the session's answers for undo.
// On a writing deck `typed` is what is in the answer box and `correct` how it was marked (null
// until checked, and always null on a card that cannot be typed).
const session = { deckId: null, cardId: null, revealed: false, typed: '', correct: null, done: 0, spoken: null, undo: createUndo() };
// The practice round on screen: none of its answers is saved (see practice.js). `picked` holds the
// ids of a round of hand-picked cards, null for a round over the whole deck.
const practice = { deckId: null, round: null, cardId: null, revealed: false, spoken: null, picked: null };
// Who is signed in ({ id, username, name, role }), or null.
let account = null;
// Set when the server could not be reached as the app started.
let offline = false;
let query = '';

// Filters on a deck's card list, reset whenever a different deck is opened.
const NO_FILTERS = { groups: [], due: 'any', added: 'any', lapses: 'any', topics: [], sort: 'newest' };
let filters = { ...NO_FILTERS };
let filtersDeck = null;
// Whether the filter and sort selects are open on a phone, where they start folded away.
let filtersOpen = false;
// On a phone the deck page shows one of its tabs: 'reserve', 'cards' or 'topics'.
let deckTab = 'cards';
// On a wide screen: the topic the reserve column pulls from ('' for all), and how many (null: the default).
let reserveTopic = '';
let pullAmount = null;
// Ids of the ticked cards. Only cards on screen stay ticked; beside the reserve column, each list keeps its own.
let selected = new Set();
// The card last ticked or unticked by itself, where a Shift-click range starts (see `tickRange`).
let tickAnchor = null;
// How many cards the list draws at first, and how many more each "Show more" adds.
const CARD_PAGE = 200;

const CARD_GROUPS = [
  ['new', 'New'],
  ['learning', 'Learning'],
  ['due', 'Due'],
  ['later', 'Not due yet'],
  ['reserve', 'On reserve'],
];
const FILTER_SELECTS = [
  ['due', 'Next review', [['any', 'Any time'], ['overdue', 'Overdue'], ['today', 'Today or overdue'], ['week', 'Within 7 days'], ['month', 'Within 30 days']]],
  ['added', 'Added', [['any', 'Any time'], ['today', 'Today'], ['week', 'In the last 7 days'], ['month', 'In the last 30 days']]],
  ['lapses', 'Forgotten', [['any', 'Any'], ['some', 'At least once'], ['many', '3 times or more']]],
  ['sort', 'Sort by', [['newest', 'Newest first'], ['oldest', 'Oldest first'], ['due', 'Next review'], ['front', 'Front, A to Z'], ['lapses', 'Most forgotten'], ['reserve', 'Reserve order']]],
];

// ---- DOM helpers ----------------------------------------------------------

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...shownChildren(children));
  return el;
}

const shownChildren = (children) => children.flat(Infinity).filter((c) => c != null && c !== false);

/** Replace what `el` holds, taking children as `h` does; replaceChildren alone writes `false` and lists out as words. */
const fill = (el, ...children) => el.replaceChildren(...shownChildren(children));

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h4v-6h4v6h4V10"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  upload: '<path d="M12 16V5M7 9l5-5 5 5M5 20h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  hide: '<path d="M3 3l18 18"/><path d="M10.6 5.1A9.6 9.6 0 0 1 12 5c5 0 9 4.5 10 7a12.6 12.6 0 0 1-2.9 4M6.6 6.6C4.4 8 2.6 10.2 2 12c1 2.5 5 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
  speaker: '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  play: '<path d="M7 5l12 7-12 7V5z"/>',
  chart: '<path d="M5 20v-8M12 20V5M19 20v-5"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  box: '<path d="M4 8h16v11H4zM3 5h18v3H3zM10 12h4"/>',
  decks: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M7 5h10M9 2.5h6"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  next: '<path d="M9 6l6 6-6 6"/>',
  sliders: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  swap: '<path d="M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7"/>',
  grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/>',
  sigma: '<path d="M18 5H6l6 7-6 7h12"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 15l-5-5-9 9"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17h.01"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
  logout: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/>',
  graph: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.9l7.6-3.8M8.2 13.1l7.6 3.8"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>',
  share: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20a6 6 0 0 1 12 0M18 8v6M15 11h6"/>',
  bell: '<path d="M6 10a6 6 0 0 1 12 0c0 5 2 7 2 7H4s2-2 2-7z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
};

function icon(name) {
  const span = h('span', { class: 'icon', 'aria-hidden': 'true' });
  span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name]}</svg>`;
  return span;
}

/** A small menu behind a "more" button. It closes when an item is chosen or on a click elsewhere. */
function menu(label, items, glyph = 'more', extra = '') {
  const el = h(
    'details',
    { class: `menu ${extra}`.trim() },
    h('summary', { class: 'icon-btn', title: label, 'aria-label': label }, icon(glyph)),
    h('div', { class: 'menu-items', onclick: () => el.removeAttribute('open') }, items),
  );
  return el;
}
document.addEventListener('click', (e) => {
  // On a phone an open menu is a sheet over a dimmed backdrop, drawn by the menu itself: a tap
  // on the backdrop lands on the menu element and closes it too.
  for (const open of document.querySelectorAll('details.menu[open]')) if (!open.contains(e.target) || e.target === open) open.removeAttribute('open');
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !isPhone()) return;
  const menus = document.querySelectorAll('details.menu[open]');
  // Marked handled, so Escape on a sheet closes only the sheet (not Select mode too).
  if (menus.length) e.preventDefault();
  for (const open of menus) open.removeAttribute('open');
});
// A sheet takes the focus when it opens, so a keyboard or screen reader lands in it.
document.addEventListener(
  'toggle',
  (e) => {
    const menu = e.target;
    if (isPhone() && menu.matches?.('details.menu') && menu.open) menu.querySelector('.menu-items > :is(a, button)')?.focus();
  },
  true,
);

const iconButton = (name, label, onclick, extra = '') =>
  h('button', { class: `icon-btn ${extra}`, type: 'button', title: label, 'aria-label': label, onclick }, icon(name));

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function toast(message) {
  const el = h('div', { class: 'toast' }, message);
  toasts.append(el);
  setTimeout(() => el.remove(), 2600);
}

/** Say "This needs a connection." when `error` is a request that never reached the server. Returns whether it was. */
function needsConnection(error) {
  if (!isNetworkError(error)) return false;
  toast(NEEDS_CONNECTION);
  return true;
}

function formatInterval(ms) {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return `${minutes}m`;
  const days = Math.round(ms / DAY);
  if (days < 1) return `${Math.round(minutes / 60)}h`;
  if (days < 30) return `${days}d`;
  if (days < 365) return `${+(days / 30).toFixed(1)}mo`;
  return `${+(days / 365).toFixed(1)}y`;
}

function cardStatus(card, now) {
  if (card.reserved) return { kind: 'zero', label: 'On reserve' };
  if (card.state === State.New) return { kind: 'new', label: 'New' };
  if (card.state !== State.Review) return { kind: 'learning', label: 'Learning' };
  const days = Math.round((new Date(card.due).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY);
  if (days <= 0) return { kind: 'review', label: 'Due today' };
  return { kind: 'zero', label: `Due in ${formatInterval(days * DAY)}` };
}

function tomorrowText({ tomorrow: t, reserve }) {
  if (!t.total) return reserve ? 'Nothing comes tomorrow. Pull some cards in from the reserve.' : 'Nothing comes tomorrow.';
  return `Tomorrow: ${plural(t.total, 'card')} (${t.new.toLocaleString()} new, ${t.learning.toLocaleString()} learning, ${t.review.toLocaleString()} due)`;
}

// A count is a coloured dot beside a figure: Anki's blue for new, ochre for learning, green for due.
const countOf = (kind, n, label) =>
  h('span', { class: `count ${n ? kind : 'zero'}`, title: `${n} ${label.toLowerCase()}` }, h('i', { class: 'dot', 'aria-hidden': 'true' }), h('b', null, n.toLocaleString()), h('span', null, label));

function countPills(c) {
  return h('div', { class: 'counts' }, countOf('new', c.new, 'New'), countOf('learning', c.learning, 'Learning'), countOf('review', c.review, 'Due'));
}

const statusMark = (status, label = status.label, extra = '') =>
  h('span', { class: `status ${status.kind} ${extra}` }, h('i', { class: 'dot', 'aria-hidden': 'true' }), label);

// ---- Card content ---------------------------------------------------------
// A side's text, with its maths typeset by KaTeX (loaded by index.html from vendor/katex/)
// and its images shown from the server.

/** Marks display maths too wide for its box, which then fades at the edge to show it scrolls. */
function markOverflow(root) {
  requestAnimationFrame(() => {
    for (const el of root.querySelectorAll('.katex-display')) el.classList.toggle('overflows', el.scrollWidth > el.clientWidth + 1);
  });
}

function mathElement(tex, display, onclick) {
  const el = h('span', { class: `math${display ? ' display' : ''}${onclick ? ' editable' : ''}`, title: onclick && 'Edit this maths', onclick });
  if (globalThis.katex) globalThis.katex.render(tex, el, { displayMode: display, throwOnError: false });
  else el.textContent = display ? `\\[${tex}\\]` : `\\(${tex}\\)`;
  return el;
}

/** The nodes that show a card side. With `editMath`, clicking the nth piece of maths calls `editMath(n)`. */
const rich = (text, editMath) => {
  let n = 0;
  return parseContent(text).map((part) => {
    if (part.text !== undefined) return part.text;
    if (part.math !== undefined) {
      const index = n++;
      return mathElement(part.math, part.display, editMath && (() => editMath(index)));
    }
    return h('img', {
      class: 'card-image',
      src: mediaUrl(part.image),
      alt: '',
      loading: 'lazy',
      onerror: (e) => e.target.replaceWith(h('span', { class: 'image-missing' }, 'Image not found')),
    });
  });
};

/** A back side's nodes, with what follows a "Show more" line folded away until it is opened. */
const foldable = (text, show = rich) => {
  const { shown, more } = splitMore(text);
  if (more == null) return show(shown);
  return [
    ...show(shown),
    h('details', { class: 'more' }, h('summary', null, h('span', { class: 'when-closed' }, 'Show more'), h('span', { class: 'when-open' }, 'Show less')), h('div', null, show(more))),
  ];
};

/** A side's nodes with each run of bullet lines in a block of its own, which the study screen lines up on the left. */
const bulleted = (text) =>
  bulletRuns(text).flatMap((run) => (run.list ? [h('div', { class: 'bullets' }, run.text.split('\n').map((line) => h('div', null, rich(line.trimStart()))))] : rich(run.text)));

/**
 * The nodes that show one side of a card: its text, and the Urdu under or in place of its English.
 * `study` marks the large centred faces, where bullet lines are set in a block of their own.
 */
function sideFace(card, deck, side, study = false) {
  const shown = urduShown(card, deck, side);
  const text = study ? bulleted : rich;
  const show = side === 'back' ? (t) => foldable(t, text) : text;
  if (!shown) return show(card[side]);
  const roman = shown.urduLang === 'ur-Latn';
  const urdu = h('div', roman ? { class: 'urdu roman', lang: 'ur-Latn' } : { class: 'urdu', lang: 'ur', dir: 'rtl' });
  urdu.textContent = shown.urdu;
  if (shown.english == null) return [urdu];
  // CSS cannot see text before an element, so the gap under the English is marked here.
  urdu.classList.add('after-english');
  return [...show(shown.english), urdu];
}

// ---- Equation editor ------------------------------------------------------
// MathLive, from vendor/mathlive/, loaded the first time it is needed. It shares KaTeX's fonts.

let mathLive = null;

function loadMathLive() {
  mathLive ??= import('../vendor/mathlive/mathlive.min.mjs').then(({ MathfieldElement }) => {
    MathfieldElement.fontsDirectory = new URL('../vendor/katex/fonts/', import.meta.url).href;
    MathfieldElement.soundsDirectory = null;
  });
  mathLive.catch(() => (mathLive = null));
  return mathLive;
}

// Shortcuts above the equation box. In each, #0 stands for what is selected and #? for an
// empty slot to fill in.
const matrix = (n) => `\\begin{bmatrix}${Array.from({ length: n }, () => Array(n).fill('#?').join('&')).join('\\\\')}\\end{bmatrix}`;
const MATH_TOOLS = [
  ['a/b', 'Fraction', '\\frac{#0}{#?}'],
  ['√', 'Square root', '\\sqrt{#0}'],
  ['xⁿ', 'Power', '#0^{#?}'],
  ['xₙ', 'Subscript', '#0_{#?}'],
  ['ẋ', 'Rate of change (dot)', '\\dot{#0}'],
  ['v⃗', 'Vector arrow', '\\vec{#0}'],
  ['2×2', '2 by 2 matrix', matrix(2)],
  ['3×3', '3 by 3 matrix', matrix(3)],
  ['4×4', '4 by 4 matrix', matrix(4)],
];

/**
 * Open the equation editor on `math` (LaTeX), and call `onsave(math, display)` with the result.
 * `display` is whether the maths sits on a line of its own.
 */
async function openMathDialog({ math = '', display = false, editing = false }, onsave) {
  try {
    await loadMathLive();
  } catch {
    toast('Could not load the equation editor.');
    return;
  }
  const field = h('math-field', { class: 'math-input', 'aria-label': 'Equation' });
  field.value = math;
  const ownLine = h('input', { type: 'checkbox', checked: display });
  const form = h(
    'form',
    {
      onsubmit: (e) => {
        e.preventDefault();
        // An empty slot left in a fraction or power is written as a placeholder; drop it.
        const latex = field
          .getValue('latex-expanded')
          .replace(/\\placeholder(?:\[[^\]]*\])?\{([^{}]*)\}/g, '$1')
          .trim();
        if (!latex) return field.focus();
        // Close first: closing hands the focus back, and the text box should end up with it.
        dialog.close();
        onsave(latex, ownLine.checked);
      },
    },
    h(
      'div',
      { class: 'math-tools', role: 'toolbar', 'aria-label': 'Insert' },
      MATH_TOOLS.map(([text, title, latex]) =>
        h(
          'button',
          {
            class: 'btn sm',
            type: 'button',
            title,
            'aria-label': title,
            // Keep the focus, and so the selection, in the equation box.
            onmousedown: (e) => e.preventDefault(),
            onclick: () => {
              field.insert(latex, { selectionMode: 'placeholder', focus: true });
              field.focus();
            },
          },
          text,
        ),
      ),
    ),
    field,
    h('small', { class: 'field-note math-help' }, 'Type maths as it looks: / starts a fraction, ^ a power and _ a subscript, and the arrow keys move between the parts and between the cells of a matrix. Type sqrt, theta, omega, pi or sum by name. More is in the menu at the end of the box. On a phone, a maths keyboard opens.'),
    h('label', { class: 'check' }, ownLine, 'On a line of its own, centred'),
    h(
      'div',
      { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit' }, editing ? 'Save' : 'Insert'),
    ),
  );
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  // The dialog sits above the page, so the maths keyboard opens in a layer inside it, and
  // the dialog moves to the top of the screen to stay clear of it.
  const keyboard = globalThis.mathVirtualKeyboard;
  const keyboardLayer = h('div', { class: 'math-keyboard' });
  const placeDialog = () => dialog.element.classList.toggle('with-keyboard', keyboard.visible);
  const dialog = modal(editing ? 'Edit maths' : 'Insert maths', form, {
    narrow: true,
    onclose: () => {
      keyboard.hide();
      keyboard.container = document.body;
      keyboard.removeEventListener('geometrychange', placeDialog);
      keyboard.removeEventListener('virtual-keyboard-toggle', placeDialog);
    },
  });
  dialog.element.append(keyboardLayer);
  keyboard.container = keyboardLayer;
  keyboard.addEventListener('geometrychange', placeDialog);
  keyboard.addEventListener('virtual-keyboard-toggle', placeDialog);
  field.focus();
}

/** Keep an image on the server, returning the name a card refers to it by. */
async function uploadImage(blob) {
  const res = await fetch('api/media', { method: 'POST', body: blob });
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()).name;
}

// ---- Speech ---------------------------------------------------------------
// Uses the server's voice when there is one, otherwise the browser's own. Only a side's words
// are read: its maths and images are skipped. A side that shows Urdu reads it after its
// English, in an Urdu voice.

const LANGUAGES = [
  ['pt-PT', 'Portuguese (Portugal)'],
  ['de-DE', 'German'],
  ['en-US', 'English (US)'],
  ['en-GB', 'English (UK)'],
];
let player = null;
let speechToken = 0;
let lastUtterance = null;
let endPart = null; // ends the part being read, when speech is stopped
// Notes shown once in this page's life.
const noteShown = { audioNotDownloaded: false };

const serverVoice = () => store.storageInfo().voice;
const canSpeak = () => Boolean(serverVoice()) || 'speechSynthesis' in window;

function stopSpeaking() {
  speechToken++;
  player?.pause();
  player = null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  endPart?.();
  endPart = null;
}

/**
 * Read `parts` (`{ text, lang }`) aloud, each starting when the one before has ended.
 * With `save` false, the server makes the audio without keeping it. Resolves to true once all of
 * it has been read, false when it could not be, and undefined when it was stopped.
 */
async function speak(parts, rate = 1, save = true) {
  stopSpeaking();
  const token = speechToken;
  for (const { text, lang } of parts) {
    if (!text.trim()) continue;
    if (token !== speechToken) return undefined;
    const read = await speakPart(text, lang, rate, save, token);
    if (token !== speechToken) return undefined;
    if (!read) return false;
  }
  return true;
}

/** The phone's own voice for `lang`, or null when it has none. */
const browserVoice = (lang) => speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === lang) ?? null;

/** Read one part with the browser's own voice; `voice` null leaves the choice to the browser. */
function speakWithBrowser(text, lang, rate, voice = browserVoice(lang)) {
  // Kept referenced: Chrome can drop an utterance nothing refers to, and then never end it.
  const utterance = (lastUtterance = new SpeechSynthesisUtterance(text));
  utterance.lang = lang;
  utterance.rate = rate;
  utterance.voice = voice;
  return new Promise((resolve) => {
    utterance.addEventListener('end', () => resolve(true));
    utterance.addEventListener('error', () => resolve(false));
    endPart = () => resolve(false);
    speechSynthesis.speak(utterance);
  });
}

/** Read one part aloud. Resolves once it has ended: true, or false when it failed or was stopped. */
async function speakPart(text, lang, rate, save, token) {
  if (!serverVoice()) return speakWithBrowser(text, lang, rate);
  try {
    const res = await fetch(ttsUrl(text, lang, save));
    if (!res.ok) throw new Error(api.speechErrorMessage(res.status));
    const url = URL.createObjectURL(await res.blob());
    if (token !== speechToken) { // moved on while the audio was loading
      URL.revokeObjectURL(url);
      return false;
    }
    player = new Audio(url);
    player.playbackRate = rate; // the browser keeps the pitch natural
    const ended = new Promise((resolve) => {
      player.addEventListener('ended', () => resolve(true));
      player.addEventListener('error', () => resolve(false));
      endPart = () => resolve(false);
    });
    ended.then(() => URL.revokeObjectURL(url));
    await player.play();
    return await ended;
  } catch (error) {
    if (token !== speechToken) return false;
    // Offline with the clip not downloaded: the phone's own voice reads it, if it has one.
    if (isNetworkError(error) && error.name !== 'AbortError') {
      const voice = 'speechSynthesis' in window ? browserVoice(lang) : null;
      if (voice) return speakWithBrowser(text, lang, rate, voice);
      // A short note once, not a toast on every side.
      if (!noteShown.audioNotDownloaded) toast('Audio not downloaded');
      noteShown.audioNotDownloaded = true;
      return false;
    }
    // The browser refuses sound before the first click or key press; that is not an error.
    const blocked = error.name === 'NotAllowedError' || error.name === 'AbortError';
    if (!blocked) toast(error.message || 'Could not play audio');
    return false;
  }
}

/** Generate audio ahead of time so it plays instantly later. */
function prepareSpeech(text, lang) {
  if (serverVoice() && text.trim()) fetch(ttsUrl(text, lang)).catch(() => {});
}

/** Read the words on one side of a card aloud, each part in its own language. */
const speakSideOf = (card, deck, side) => speak(sideSpeech(card, deck, side), deck.speechRate, deck.saveAudio);

/** Make a side's audio ahead of time, unless its deck keeps no audio to play later. */
function prepareSideSpeech(card, deck, side) {
  if (!deck.saveAudio) return;
  for (const { text, lang } of sideSpeech(card, deck, side)) prepareSpeech(text, lang);
}

function prepareCardSpeech(card) {
  const deck = store.deck(card.deckId);
  for (const side of ['front', 'back']) {
    if (speaksSide(card, deck, side)) prepareSideSpeech(card, deck, side);
  }
}

const speakButton = (card, deck, side) =>
  canSpeak() &&
  hasSpeech(card, deck, side) &&
  h('button', { class: 'speak', type: 'button', title: `Listen to the ${side} (R)`, 'aria-label': `Listen to the ${side}`, onclick: () => speakSideOf(card, deck, side) }, icon('speaker'));

// The side being read aloud from a list of cards: { deckId, cardId, side }, or null. Lists are
// redrawn while it plays, so their buttons are marked from this.
let rowSound = null;

const isRowSound = (cardId, side) => rowSound?.cardId === cardId && rowSound.side === side;

function markRowSounds() {
  for (const button of app.querySelectorAll('.row-sound')) button.setAttribute('aria-pressed', String(isRowSound(button.dataset.card, button.dataset.side)));
}

/** Read one side of a card in a list aloud, or stop it when it is the one playing. */
async function toggleRowSound(card, deck, side) {
  if (isRowSound(card.id, side)) return stopRowSound();
  const mine = (rowSound = { deckId: deck.id, cardId: card.id, side });
  markRowSounds();
  await speakSideOf(card, deck, side);
  if (rowSound !== mine) return; // another has started, or this one was stopped
  rowSound = null;
  markRowSounds();
}

function stopRowSound() {
  rowSound = null;
  stopSpeaking();
  markRowSounds();
}

/** The small speaker button beside one side of a card in a list. */
const rowSoundButton = (card, deck, side) =>
  canSpeak() &&
  hasSpeech(card, deck, side) &&
  h(
    'button',
    {
      class: 'icon-btn row-sound',
      type: 'button',
      title: `Listen to the ${side}`,
      'aria-label': `Listen to the ${side}`,
      'aria-pressed': String(isRowSound(card.id, side)),
      'data-card': card.id,
      'data-side': side,
      onclick: (e) => {
        e.stopPropagation(); // a click on the row opens the card
        toggleRowSound(card, deck, side);
      },
    },
    icon('speaker'),
  );

// The front of a listening deck's card is a sound in place of its text, played once each time the
// card comes up. `failed` is when it could not play (a browser refuses sound on a page nobody has
// touched yet), and only then is there a button to play it.
let heard = { cardId: null, failed: false };

const isHeardOnly = (card, deck) => canSpeak() && heardOnly(card, deck);

async function playOnce(card, deck) {
  const mine = (heard = { cardId: card.id, failed: false });
  redrawListenFace(card, deck);
  const read = await speakSideOf(card, deck, 'front');
  if (heard !== mine) return;
  mine.failed = read === false;
  redrawListenFace(card, deck);
}

const redrawListenFace = (card, deck) => app.querySelector('.listen-once')?.replaceWith(listenFace(card, deck));

const listenFace = (card, deck) =>
  h(
    'div',
    { class: 'listen-once' },
    heard.cardId === card.id && heard.failed
      ? h('button', { class: 'btn', type: 'button', title: 'Play the sound (R)', onclick: (e) => {
          e.stopPropagation(); // the button is redrawn as it plays, and a tap on the card would show the answer
          playOnce(card, deck);
        } }, icon('speaker'), 'Play the sound')
      : [icon('speaker'), h('p', null, 'Listen')],
  );

/** The front of the card being studied: its text and speaker button, or only a sound. */
const questionFace = (card, deck) =>
  isHeardOnly(card, deck)
    ? listenFace(card, deck)
    : [h('div', { class: `face question ${isShortSide(card, deck, 'front') ? 'short' : ''}` }, sideFace(card, deck, 'front', true)), speakButton(card, deck, 'front')];

/** Read the side of the card being studied that has just appeared, if its deck does. */
function speakAppeared(card, deck, revealed) {
  const side = revealed ? 'back' : 'front';
  if (!revealed && isHeardOnly(card, deck)) playOnce(card, deck);
  else if (speaksSide(card, deck, side)) speakSideOf(card, deck, side);
  // A sound that plays once is not cut short by showing the answer.
  else if (!(revealed && isHeardOnly(card, deck) && heard.cardId === card.id)) stopSpeaking();
}

/** R while studying: the side the deck reads aloud, or else whichever side appeared last. */
function replay(card, deck, revealed) {
  if (isHeardOnly(card, deck)) {
    if (heard.cardId === card.id && heard.failed) playOnce(card, deck);
    else if (revealed) speakSideOf(card, deck, 'back');
    return;
  }
  speakSideOf(card, deck, deck.speak === 'front' || !revealed ? 'front' : 'back');
}

// ---- Audio for offline ----------------------------------------------------
// A deck's auto-play audio can be downloaded on its page. The clips go in the service worker's
// tts-v1 cache, under the address a side is played from, so playing offline finds them.

const TTS_CACHE = 'tts-v1';
// Downloads under way, by deck id: { controller, progress }.
const audioDownloads = new Map();
// How the last download of each deck ended: { saved, failed, paused }.
const audioResults = new Map();

const canKeepAudio = () => Boolean(serverVoice()) && 'caches' in window;
const cacheKey = (url) => new URL(url, document.baseURI).href;

/** Whether a clip is kept, asking the cache each time. */
const hasClip = async (url) => Boolean(await (await caches.open(TTS_CACHE)).match(cacheKey(url), { ignoreVary: true }));

/** Like hasClip, but from one listing of the cache, for counting many clips at once. */
async function clipLister() {
  const keys = new Set((await (await caches.open(TTS_CACHE)).keys()).map((request) => request.url));
  return async (url) => keys.has(cacheKey(url));
}

const audioLineOf = (deckId) => [...document.querySelectorAll('.audio-line')].find((el) => el.dataset.deck === deckId);

/** Redraw a deck's audio line where it is on the page, if it is. */
function redrawAudioLine(deckId) {
  const el = audioLineOf(deckId);
  const deck = store.deck(deckId);
  if (el && deck) drawAudioLine(el, deck);
}

async function startAudioDownload(deck) {
  if (audioDownloads.has(deck.id)) return;
  if (store.storageInfo().offline) return toast(NEEDS_CONNECTION);
  const clips = deckClips(deck, store.cardsIn(deck.id));
  const job = { controller: new AbortController(), progress: { done: 0, total: clips.length } };
  audioDownloads.set(deck.id, job);
  audioResults.delete(deck.id);
  redrawAudioLine(deck.id);
  try {
    const cache = await caches.open(TTS_CACHE);
    const result = await downloadAudio(clips, {
      fetch: (url, init) => fetch(url, init),
      hasClip,
      keep: (url, response) => cache.put(cacheKey(url), response),
      signal: job.controller.signal,
      onProgress: (progress) => {
        job.progress = progress;
        redrawAudioLine(deck.id);
      },
    });
    if (!result.cancelled) audioResults.set(deck.id, result);
  } catch (error) {
    toast(error.message || 'Could not download the audio');
  } finally {
    audioDownloads.delete(deck.id);
    redrawAudioLine(deck.id);
  }
}

async function removeOfflineAudio(deck) {
  const cache = await caches.open(TTS_CACHE);
  for (const { text, lang } of deckClips(deck, store.cardsIn(deck.id))) await cache.delete(cacheKey(ttsUrl(text, lang)));
  audioResults.delete(deck.id);
  redrawAudioLine(deck.id);
  toast('Offline audio removed');
}

/** The deck page's line on its audio for offline, or null when the deck has none to download. */
function audioLine(deck) {
  if (!canKeepAudio() || !deckClips(deck, store.cardsIn(deck.id)).length) return null;
  const el = h('div', { class: 'audio-line', 'data-deck': deck.id });
  drawAudioLine(el, deck);
  return el;
}

async function drawAudioLine(el, deck) {
  const draw = (el.dataset.draw = String(Number(el.dataset.draw ?? 0) + 1));
  const job = audioDownloads.get(deck.id);
  const button = (label, onclick, extra = {}) => h('button', { class: 'btn', type: 'button', onclick, ...extra }, label);
  if (job) {
    const { done, total } = job.progress;
    el.replaceChildren(
      h('span', null, `Downloading audio for offline: ${done.toLocaleString()} of ${total.toLocaleString()} sides`),
      button('Cancel', () => job.controller.abort()),
    );
    return;
  }
  const clips = deckClips(deck, store.cardsIn(deck.id));
  let status;
  try {
    status = await audioStatus(clips, await clipLister());
  } catch {
    return; // the cache cannot be read: leave the line empty
  }
  if (el.dataset.draw !== draw || audioDownloads.has(deck.id)) return;
  const { saved, total } = status;
  const result = audioResults.get(deck.id);
  const text = result?.paused
    ? 'Paused: the voice service is busy. Press Download to carry on.'
    : `Audio saved for offline: ${saved.toLocaleString()} of ${total.toLocaleString()} sides` +
      (result?.failed ? ` (${result.failed.toLocaleString()} failed)` : '');
  fill(
    el,
    h('span', null, text),
    saved < total && button('Download audio for offline', () => startAudioDownload(deck)),
    saved > 0 && button('Remove offline audio', () => removeOfflineAudio(deck)),
  );
}

// ---- Theme ----------------------------------------------------------------

function applyTheme() {
  const saved = store.setting('theme');
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = saved ?? system;
}

function toggleTheme() {
  store.setSetting('theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  applyTheme();
  render();
}

// ---- Dialogs --------------------------------------------------------------

function modal(title, content, { narrow = false, onclose } = {}) {
  const dialog = h(
    'dialog',
    { class: `modal ${narrow ? 'narrow' : ''}` },
    h(
      'div',
      { class: 'modal-body' },
      h('div', { class: 'modal-head' }, h('h2', null, title), iconButton('close', 'Close', () => close())),
      content,
    ),
  );
  // Clean up synchronously; the native `close` event (fired late, e.g. on Esc) is a fallback.
  const finish = () => {
    if (!dialog.isConnected) return;
    dialog.remove();
    onclose?.();
  };
  const close = () => {
    dialog.close();
    finish();
  };
  // Close on a backdrop click, but not when a drag merely ends outside the box.
  let pressedBackdrop = false;
  dialog.addEventListener('mousedown', (e) => (pressedBackdrop = e.target === dialog));
  dialog.addEventListener('click', (e) => pressedBackdrop && e.target === dialog && close());
  dialog.addEventListener('close', finish);
  document.body.append(dialog);
  dialog.showModal();
  return { close, element: dialog };
}

function confirmDialog({ title, message, confirmLabel = 'Delete' }) {
  return new Promise((resolve) => {
    let confirmed = false;
    const dialog = modal(
      title,
      [
        h('p', { class: 'message' }, message),
        h(
          'div',
          { class: 'modal-foot' },
          h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
          h(
            'button',
            {
              class: 'btn danger',
              type: 'button',
              onclick: () => {
                confirmed = true;
                dialog.close();
              },
            },
            confirmLabel,
          ),
        ),
      ],
      { narrow: true, onclose: () => resolve(confirmed) },
    );
  });
}

/** The quiet line naming who gave a deck, or nothing for a deck of your own. */
const deckFrom = (deck) => deck.assigned && h('span', { class: 'deck-from' }, `From ${deck.from}`);

/**
 * Create a deck, or change one's settings. On a deck given by the admin every setting is the
 * person's own, and changes nothing for its owner or anyone else.
 */
function openDeckDialog(deck) {
  const defaults = deck ?? store.DECK_DEFAULTS;
  const own = !deck || store.editable(deck.id);
  const name = h('input', { type: 'text', required: true, maxLength: 80, value: deck?.name ?? '', placeholder: 'e.g. Spanish vocabulary' });
  const newPerDay = h('input', { type: 'number', required: true, min: 0, max: 9999, step: 1, value: defaults.newPerDay });
  const retention = h('input', { type: 'number', required: true, min: 70, max: 97, step: 1, value: Math.round(defaults.retention * 100) });
  const easyInterval = h('input', { type: 'number', required: true, min: 0, max: 365, step: 1, value: defaults.easyInterval });
  const scheduler = h(
    'select',
    null,
    [['fsrs', 'FSRS-6'], ['fsrs7', 'FSRS-7 (newest)'], ['sm2', 'SM-2 (older Anki default)']].map(([value, label]) =>
      h('option', { value, selected: value === defaults.scheduler }, label),
    ),
  );
  const speakSide = h(
    'select',
    null,
    [['none', 'Off'], ['front', 'Front'], ['back', 'Back'], ['both', 'Both sides']].map(([value, label]) =>
      h('option', { value, selected: value === defaults.speak }, label),
    ),
  );
  const languageSelect = (selected) =>
    h('select', null, LANGUAGES.map(([value, label]) => h('option', { value, selected: value === selected }, label)));
  const frontLang = languageSelect(defaults.frontLang);
  const backLang = languageSelect(defaults.backLang);

  const speechRate = h(
    'select',
    null,
    [[1, 'Normal'], [0.9, 'Slightly slower'], [0.8, 'Slower'], [0.7, 'Slow'], [0.6, 'Very slow']].map(([value, label]) =>
      h('option', { value, selected: value === defaults.speechRate }, label),
    ),
  );
  const saveAudio = h('input', { type: 'checkbox', checked: defaults.saveAudio });
  const hidden = h('input', { type: 'checkbox', checked: store.isHidden(deck) });
  // The deck's folder on the person's home page; '' is no folder.
  const NEW_FOLDER = '\u0000new';
  const folderOptions = (selected) => [
    h('option', { value: '', selected: !selected }, 'No folder'),
    store.folderTree().map((entry) => h('option', { value: entry.folder.id, selected: entry.folder.id === selected }, indented(entry))),
    h('option', { value: NEW_FOLDER }, 'New folder…'),
  ];
  let folderChosen = (deck && store.folderOf(deck)) ?? '';
  const folder = h('select', {
    onchange: () => {
      if (folder.value !== NEW_FOLDER) return (folderChosen = folder.value);
      folder.value = folderChosen;
      openFolderDialog({
        onsave: (made) => {
          folderChosen = made.id;
          folder.replaceChildren(...folderOptions(made.id).flat());
        },
      });
    },
  }, folderOptions(folderChosen));
  const urdu = h('input', { type: 'checkbox', checked: Boolean(defaults.urdu) });
  const choiceSelect = (options, selected) =>
    h('select', null, options.map(([value, label]) => h('option', { value, selected: value === selected }, label)));
  const shows = deck && frontShows(deck);
  const frontShowsSelect = choiceSelect([['en', 'English'], ['ur', 'Urdu'], ['both', 'Both']], shows);
  const urduScript = choiceSelect([['arabic', 'Urdu script'], ['roman', 'Roman Urdu']], deck?.urduScript ?? 'arabic');

  const form = h(
    'form',
    {
      onsubmit: (e) => {
        e.preventDefault();
        const values = {
          scheduler: scheduler.value,
          newPerDay: Number(newPerDay.value),
          retention: Number(retention.value) / 100,
          easyInterval: Number(easyInterval.value),
          ...(canSpeak() && { speak: speakSide.value, speechRate: Number(speechRate.value) }),
          name: name.value.trim(),
          ...(canSpeak() && { frontLang: frontLang.value, backLang: backLang.value }),
          ...(serverVoice() && { saveAudio: saveAudio.checked }),
          ...(own && canTranslateDecks(account) && { urdu: urdu.checked }),
          ...(deck?.urdu && {
            urduScript: urduScript.value,
            // Only a choice the person made: saving the dialog unchanged must not outrank a later admin switch.
            // Stamped newer than the switch so it shows at once, even when it repeats the stored value;
            // the server replaces the stamp with its own clock.
            ...(frontShowsSelect.value !== shows && {
              frontShows: frontShowsSelect.value,
              frontShowsAt: Math.max(Date.now(), (deck.urduSwitchAt ?? 0) + 1),
            }),
          }),
        };
        if (!values.name) return name.focus();
        if (deck) {
          store.updateDeck(deck.id, values);
          if (hidden.checked !== store.isHidden(deck)) {
            store.setHidden(deck.id, hidden.checked);
            hiddenToast(deck, hidden.checked);
          }
          if (folderChosen !== (store.folderOf(deck) ?? '')) store.setDeckFolder(deck.id, folderChosen || null);
        } else store.createDeck(values);
        dialog.close();
      },
    },
    !own && h('small', { class: 'field-note', style: 'margin: 0 0 14px' }, `These settings are yours. Changing them does not change ${deck.from}’s deck.`),
    h('label', { class: 'field' }, h('span', null, 'Name'), name),
    h(
      'div',
      { class: 'field-row' },
      h('label', { class: 'field' }, h('span', null, 'New cards per day'), newPerDay),
      h('label', { class: 'field' }, h('span', null, 'Easy interval (days)'), easyInterval),
    ),
    h(
      'div',
      { class: 'field-row' },
      h('label', { class: 'field' }, h('span', null, 'Scheduling'), scheduler),
      h('label', { class: 'field' }, h('span', null, 'FSRS retention (%)'), retention),
    ),
    deck?.writing && h('small', { class: 'field-note' }, 'Writing deck: every card is typed.'),
    deck?.listening && h('small', { class: 'field-note' }, 'Listening deck: the front is a sound that plays once, and its text is not shown.'),
    h('small', { class: 'field-note' }, 'SM-2 grows each interval by the card\u2019s ease, as Anki does out of the box. FSRS-6 matches Anki with FSRS switched on. FSRS-7 is the newest model, and also learns from answers given minutes apart. You can switch at any time.'),
    deck && fitSection(deck),
    canSpeak() && [
      h(
        'div',
        { class: 'field-row', style: 'margin-top: 16px' },
        h('label', { class: 'field' }, h('span', null, 'Auto-play audio'), speakSide),
        h('label', { class: 'field' }, h('span', null, 'Speaking speed'), speechRate),
      ),
      h(
        'div',
        { class: 'field-row' },
        h('label', { class: 'field' }, h('span', null, 'Front language'), frontLang),
        h('label', { class: 'field' }, h('span', null, 'Back language'), backLang),
      ),
      h('small', { class: 'field-note' }, 'Auto-play reads a side aloud when it appears, in that side’s language. You can always play either side with its speaker button. Maths is read out in words, in English; images are skipped.'),
      serverVoice() && [
        h('label', { class: 'check', style: 'margin-top: 12px' }, saveAudio, 'Keep the audio made for this deck'),
        h('small', { class: 'field-note' }, 'Turn this off for decks that are mostly maths: audio is then made each time it plays instead of being kept, and “npm run cache-voice” leaves the deck out.'),
      ],
    ],
    own && canTranslateDecks(account) && h('label', { class: 'check', style: 'margin-top: 16px' }, urdu, 'Translate the front into Urdu'),
    deck?.urdu && [
      h(
        'div',
        { class: 'field-row', style: 'margin-top: 16px' },
        h('label', { class: 'field' }, h('span', null, 'Front shows'), frontShowsSelect),
        h('label', { class: 'field' }, h('span', null, 'Urdu writing'), urduScript),
      ),
      h('small', { class: 'field-note' }, 'Urdu comes from Google Translate. The back stays as it is.'),
    ],
    deck && [
      h('label', { class: 'check', style: 'margin-top: 16px' }, hidden, 'Hide deck from the list'),
      h('small', { class: 'field-note' }, 'A hidden deck waits, folded away, at the bottom of your decks and leaves today’s figures. Only you see it hidden.'),
      h('label', { class: 'field', style: 'margin-top: 16px' }, h('span', null, 'Folder'), folder),
      h('small', { class: 'field-note' }, 'Folders group decks on your home page. Only you see them.'),
    ],
    h(
      'div',
      { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit' }, deck ? 'Save' : 'Create deck'),
    ),
  );
  const dialog = modal(deck ? 'Deck settings' : 'New deck', form, { narrow: true, onclose: render });
  name.focus();
}

const FIT_ERRORS = {
  'not-enough-answers': 'Not enough answers to fit yet.',
  'fit-running': 'A fit is already running. Try again in a minute.',
  busy: 'Other fits are running. Try again in a minute.',
};
const count = (n) => n.toLocaleString('en-US');
const ownWeights = (list, length) => (Array.isArray(list) && list.length === length ? list : undefined);

/**
 * Fitting FSRS to this deck in its settings: how many of the person's answers a fit can use, a
 * button that fits once there are enough, and a way back to the default weights. The weights a
 * fit keeps are saved on the deck like its other settings, at once, not when the dialog is saved.
 */
function fitSection(deck) {
  const hasWeights = () => {
    const d = store.deck(deck.id);
    return Boolean(d?.fsrsParams || d?.fsrs7Params);
  };
  const counter = h('span', { class: 'fit-count' });
  const result = h('small', { class: 'field-note fit-result', role: 'status' });
  let status = null;
  const ready = () => status && status.usable >= status.needed;
  const reset = h(
    'button',
    {
      class: 'btn',
      type: 'button',
      hidden: !hasWeights(),
      onclick: () => {
        store.setFittedWeights(deck.id, { fsrsParams: null, fsrs7Params: null });
        reset.hidden = true;
        result.textContent = '';
      },
    },
    'Reset to defaults',
  );
  const button = h('button', { class: 'btn', type: 'button', disabled: true, onclick: () => run() }, 'Fit to my answers');
  const row = h('div', { class: 'fit-row', hidden: true }, counter, button, reset);

  api
    .fitStatus(deck.id)
    .then((s) => {
      status = s;
      counter.textContent = `Answers ready for fitting: ${count(s.usable)} of ${count(s.needed)}`;
      button.disabled = !ready();
      row.hidden = false;
    })
    .catch(() => {});

  async function run() {
    button.disabled = true;
    button.textContent = 'Fitting\u2026';
    result.textContent = '';
    const d = store.deck(deck.id);
    try {
      const { fsrs6, fsrs7 } = await api.fit(deck.id, {
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        current6: ownWeights(d.fsrsParams, 21),
        current7: ownWeights(d.fsrs7Params, 34),
      });
      const kept = {};
      if (fsrs6.kept) kept.fsrsParams = fsrs6.params;
      if (fsrs7.kept) kept.fsrs7Params = fsrs7.params;
      if (Object.keys(kept).length) {
        store.setFittedWeights(deck.id, kept);
        const best = Math.max(...[fsrs6, fsrs7].filter((r) => r.kept).map((r) => r.improvement));
        result.textContent = `Fitted. Predictions are ${best}% more accurate on your answers.`;
      } else {
        result.textContent = 'Kept the current weights; the fit wasn\u2019t better.';
      }
      reset.hidden = !hasWeights();
    } catch (error) {
      result.textContent = isNetworkError(error) ? NEEDS_CONNECTION : FIT_ERRORS[error.message] ?? 'Fitting failed. Try again later.';
    } finally {
      button.textContent = 'Fit to my answers';
      button.disabled = !ready();
    }
  }
  return [row, result];
}

/**
 * Put `text` in a text box in place of `start` to `end` (the selection unless given), on a line
 * of its own when `ownLine` is set.
 */
function insertText(textarea, text, { start = textarea.selectionStart, end = textarea.selectionEnd, ownLine = false } = {}) {
  const { value } = textarea;
  const before = ownLine && start && value[start - 1] !== '\n' ? '\n' : '';
  const after = ownLine && end < value.length && value[end] !== '\n' ? '\n' : '';
  textarea.setRangeText(before + text + after, start, end, 'end');
  textarea.focus();
  textarea.dispatchEvent(new Event('input'));
}

const insertAtCursor = (textarea, text) => insertText(textarea, text, { ownLine: true });

/**
 * The editor for one side of a card: its text box, buttons to add maths and images, paste or
 * drop for images, and a preview of the side once it holds maths or images. Clicking maths in
 * the preview, or pressing Maths with the cursor in some, opens it in the equation editor.
 */
function sideEditor(label, textarea) {
  const preview = h('div', { class: 'side-preview', 'aria-live': 'polite' });
  const editMath = (span) =>
    openMathDialog({ ...span, editing: true }, (math, display) =>
      insertText(textarea, mathToken(math, display), { start: span.start, end: span.end, ownLine: display && !span.display }),
    );
  const update = () => {
    preview.hidden = !hasRichContent(textarea.value);
    if (!preview.hidden) {
      preview.replaceChildren(...rich(textarea.value, (n) => editMath(mathSpans(textarea.value)[n])));
      markOverflow(preview);
    }
  };
  const mathButton = () => {
    const { selectionStart: start, selectionEnd: end } = textarea;
    const inside = mathSpans(textarea.value).find((span) => span.start <= start && end <= span.end && start < span.end);
    if (inside) return editMath(inside);
    openMathDialog({}, (math, display) => insertText(textarea, mathToken(math, display), { start, end, ownLine: display }));
  };
  const isImage = (file) => file.type.startsWith('image/');
  const addImages = async (files) => {
    try {
      const names = [];
      for (const file of files.filter(isImage)) names.push(await uploadImage(file));
      if (names.length) insertAtCursor(textarea, names.map(imageToken).join('\n'));
    } catch (error) {
      if (!needsConnection(error)) toast(error.message || 'Could not add that image.');
    }
  };
  const picker = h('input', {
    type: 'file',
    accept: 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml',
    multiple: true,
    hidden: true,
    onchange: () => {
      addImages([...picker.files]);
      picker.value = '';
    },
  });
  textarea.setAttribute('aria-label', label);
  textarea.addEventListener('input', update);
  textarea.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])].filter(isImage);
    if (!files.length) return;
    e.preventDefault();
    addImages(files);
  });
  textarea.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
  textarea.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files ?? [])].filter(isImage);
    if (!files.length) return;
    e.preventDefault();
    textarea.focus();
    addImages(files);
  });
  update();
  return h(
    'div',
    { class: 'field' },
    h(
      'div',
      { class: 'field-head' },
      h('span', null, label),
      h(
        'div',
        { class: 'field-tools' },
        h('button', { class: 'btn ghost sm', type: 'button', title: `Write maths on the ${label.toLowerCase()}, or edit the maths at the cursor`, onclick: mathButton }, icon('sigma'), 'Maths'),
        h('button', { class: 'btn ghost sm', type: 'button', title: `Add an image to the ${label.toLowerCase()}`, onclick: () => picker.click() }, icon('image'), 'Add image'),
      ),
      picker,
    ),
    textarea,
    preview,
  );
}

/**
 * The Urdu and Roman Urdu boxes for a card of the user's own Urdu deck, to correct Google's
 * translation or ask for a fresh one. Null when the card has no place for Urdu.
 * `patch(edited)` gives the Urdu fields to save for the edited card: none when nothing changed.
 */
function urduEditor(card, deck, onKeydown) {
  if (!deck?.urdu || !store.editable(deck.id)) return null;
  const script = h('input', { type: 'text', value: card.urdu ?? '', dir: 'rtl', lang: 'ur', class: 'urdu', 'aria-label': 'Urdu' });
  const roman = h('input', { type: 'text', value: card.urduRoman ?? '', lang: 'ur-Latn', 'aria-label': 'Roman Urdu' });
  const again = h('small', { class: 'field-note urdu-note', hidden: true }, 'Google will translate this again shortly after you save.');
  let translateAgain = false;
  for (const box of [script, roman]) {
    box.addEventListener('keydown', onKeydown);
    // Typing after Translate again makes it a correction by hand.
    box.addEventListener('input', () => {
      translateAgain = false;
      again.hidden = true;
    });
  }
  const stale =
    card.urduBy === 'manual' && Boolean(card.urdu) && card.urduOf !== portugueseText(card, deck)
      ? h('small', { class: 'field-note urdu-note' }, 'The answer has changed since this Urdu was written.')
      : null;
  const fields = h(
    'div',
    { class: 'urdu-fields' },
    h('label', { class: 'field' }, h('span', null, 'Urdu'), script),
    h('label', { class: 'field' }, h('span', null, 'Roman Urdu'), roman),
    stale,
    h(
      'div',
      { class: 'urdu-actions' },
      h(
        'button',
        {
          class: 'btn sm',
          type: 'button',
          onclick: () => {
            script.value = roman.value = '';
            translateAgain = true;
            again.hidden = false;
            if (stale) stale.hidden = true;
          },
        },
        'Translate again',
      ),
    ),
    again,
  );
  const patch = (edited) => {
    if (translateAgain) return { urdu: '', urduRoman: '', urduBy: 'google', urduAt: Date.now() };
    const urdu = script.value.trim();
    const urduRoman = roman.value.trim();
    if (urdu === (card.urdu ?? '').trim() && urduRoman === (card.urduRoman ?? '').trim()) return {};
    return { urdu, urduRoman, urduOf: portugueseText(edited, deck), urduBy: 'manual', urduAt: Date.now() };
  };
  return { side: englishSide(card, deck), fields, patch };
}

function openCardDialog({ card, deckId }) {
  // The owner's card in a given deck: only this person's copy of its two sides can change.
  const own = !card || store.cardEditable(card);
  const front = h('textarea', { required: true, value: card?.front ?? '', placeholder: 'Question or prompt' });
  const back = h('textarea', { required: true, value: card?.back ?? '', placeholder: 'Answer' });
  const deckSelect = h(
    'select',
    null,
    store.decks().map((d) => h('option', { value: d.id, selected: d.id === (card?.deckId ?? deckId) }, d.name)),
  );
  // Only a card that has never been studied can wait on the reserve.
  const reserved = h('input', { type: 'checkbox', checked: Boolean(card?.reserved) });
  const canReserve = !card || card.state === State.New;
  const note = h('span', { class: 'note' }, 'Ctrl + Enter to save');
  // Topics belong to a deck, so the choices follow the deck chosen.
  const currentTopic = (deck) => (card && deck && card.deckId === deck.id ? effectiveTopic(deck, card) : '');
  const topicSelect = h('select', { 'aria-label': 'Topic' });
  const topicField = h('label', { class: 'field' }, h('span', null, 'Topic'), topicSelect);
  const privateNote = h('small', { class: 'field-note', style: 'margin: -6px 0 14px' });
  const fillTopics = () => {
    const d = store.deck(deckSelect.value);
    topicSelect.replaceChildren(...topicChoices(d, currentTopic(d)).flat(Infinity).filter(Boolean));
    topicField.hidden = !own || !(d?.topics ?? []).length;
    // Neither a card added to a given deck nor a change to one there reaches anyone else.
    privateNote.hidden = !d?.assigned;
    privateNote.textContent = !d?.assigned ? '' : own ? `This card goes in your copy only. ${d.from}’s deck stays as it is.` : `This changes only your copy of the card. ${d.from} and others keep the original.`;
  };
  deckSelect.addEventListener('change', fillTopics);
  fillTopics();

  const submitOnCtrlEnter = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      form.requestSubmit();
    }
  };
  front.addEventListener('keydown', submitOnCtrlEnter);
  back.addEventListener('keydown', submitOnCtrlEnter);
  const urdu = card && urduEditor(card, store.deck(card.deckId), submitOnCtrlEnter);

  const form = h(
    'form',
    {
      onsubmit: (e) => {
        e.preventDefault();
        const values = { front: front.value.trim(), back: back.value.trim() };
        if (!values.front) return front.focus();
        if (!values.back) return back.focus();
        const topic = topicField.hidden ? '' : topicSelect.value;
        if (card) {
          const wasIn = currentTopic(store.deck(deckSelect.value));
          const moved = deckSelect.value !== card.deckId;
          const chosen = own && (topic !== wasIn || (moved && topic));
          const urduPatch = urdu?.patch({ ...card, ...values }) ?? {};
          store.updateCard(card.id, { ...values, ...urduPatch, deckId: deckSelect.value, reserved: (canReserve && reserved.checked) || undefined });
          if (chosen) store.setCardsTopic([card.id], topic || null, Date.now());
          // A topic from the old deck means nothing in the new one.
          else if (moved && card.topic) store.clearCardTopic(card.id, Date.now());
          prepareCardSpeech(store.card(card.id));
          dialog.close();
          return;
        }
        // Stay open so several cards can be added in a row.
        const added = store.addCard(deckSelect.value, values.front, values.back, Date.now(), { reserved: reserved.checked });
        if (topic) store.setCardsTopic([added.id], topic, Date.now());
        else requestSort(deckSelect.value);
        prepareCardSpeech(added);
        front.value = back.value = '';
        for (const box of [front, back]) box.dispatchEvent(new Event('input'));
        note.textContent = reserved.checked ? 'Card added to the reserve' : 'Card added';
        note.className = 'note ok';
        front.focus();
        render();
      },
    },
    sideEditor('Front', front),
    urdu?.side === 'front' && urdu.fields,
    sideEditor('Back', back),
    urdu?.side === 'back' && urdu.fields,
    h('small', { class: 'field-note', style: 'margin: -6px 0 14px' }, 'Paste or drop images into a side. Press Maths to write an equation, or click one in the preview to change it. Maths can also be typed as LaTeX: \\( x^2 \\) within a line, \\[ x^2 \\] on its own line.'),
    own && h('label', { class: 'field' }, h('span', null, 'Deck'), deckSelect),
    privateNote,
    topicField,
    canReserve && h('label', { class: 'check' }, reserved, 'Keep on reserve, out of study until pulled in'),
    h(
      'div',
      { class: 'modal-foot' },
      note,
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, card ? 'Cancel' : 'Done'),
      h('button', { class: 'btn primary', type: 'submit' }, card ? 'Save' : 'Add card'),
    ),
  );
  const dialog = modal(card ? 'Edit card' : 'Add card', form, { onclose: render });
  front.focus();
}

/** How many people have been given a deck and still have it. Only an admin gives decks. */
async function recipientsOf(deckId) {
  if (account?.role !== 'admin') return 0;
  const given = await api.admin.decks();
  return given.find((d) => d.id === deckId)?.recipients.filter((r) => r.active).length ?? 0;
}

async function removeDeck(deck) {
  const n = store.cardsIn(deck.id).length;
  let people;
  try {
    people = await recipientsOf(deck.id);
  } catch (error) {
    if (!needsConnection(error)) toast('Could not check who has this deck. Try again when you are online.');
    return;
  }
  const ok = await confirmDialog({
    title: `Delete “${deck.name}”?`,
    message: people
      ? `${people === 1 ? '1 person has' : `${people.toLocaleString()} people have`} this deck. Deleting it removes it and their progress. Cards they added themselves are kept, in a deck of their own.`
      : n
        ? `This deck and its ${plural(n, 'card')} will be permanently deleted.`
        : 'This deck will be permanently deleted.',
    confirmLabel: 'Delete deck',
  });
  if (!ok) return;
  store.deleteDeck(deck.id);
  if (location.hash !== '#/') location.hash = '#/';
  else render();
}

async function removeCards(ids) {
  const one = ids.length === 1;
  const ok = await confirmDialog({
    title: `Delete ${plural(ids.length, 'card')}?`,
    message: `${one ? 'This card and its' : 'These cards and their'} review history will be permanently deleted.`,
    confirmLabel: `Delete ${plural(ids.length, 'card')}`,
  });
  if (!ok) return;
  const deleted = store.deleteCards(ids);
  for (const id of ids) selected.delete(id);
  toast(`${plural(deleted, 'card')} deleted`);
  render();
}

/**
 * Put a reversed copy of each card on the reserve, and leave the copies ticked, ready to be moved,
 * in place of the cards they came from. Other ticked cards stay ticked.
 */
function addReversedCards(ids) {
  const added = store.addReversed(ids);
  const skipped = ids.length - added.length;
  const already = skipped ? `${skipped.toLocaleString()} already had one` : '';
  if (added.length) {
    for (const id of ids) selected.delete(id);
    for (const card of added) selected.add(card.id);
    toast(`${plural(added.length, 'reversed card')} added to the reserve${already && `, ${already}`}`);
  } else {
    toast(skipped === 1 ? 'This card already has a reversed version' : 'These cards already have reversed versions');
  }
  render();
}

/** Put cards back on the reserve, after asking first if that wipes out their progress. */
async function returnCardsToReserve(ids) {
  const studied = ids.map(store.card).filter((card) => card && !card.reserved && card.state !== State.New).length;
  if (studied) {
    const one = studied === 1;
    const which = ids.length === 1 ? 'This card has' : one ? 'One of these cards has' : `${studied.toLocaleString()} of these cards have`;
    const ok = await confirmDialog({
      title: `Put ${plural(ids.length, 'card')} back on reserve?`,
      message: `${which} already been studied. ${one ? 'Its' : 'Their'} progress will be reset, and ${one ? 'it starts' : 'they start'} over as new when pulled in again.`,
      confirmLabel: 'Put back on reserve',
    });
    if (!ok) return;
  }
  const moved = store.returnToReserve(ids);
  // Like pulled cards, these change lists: none stays ticked in the reserve.
  for (const id of ids) selected.delete(id);
  toast(`${plural(moved, 'card')} put back on reserve`);
  render();
}

async function removeCard(card) {
  const ok = await confirmDialog({
    title: 'Delete this card?',
    message: 'The card and its review history will be permanently deleted.',
    confirmLabel: 'Delete card',
  });
  if (!ok) return;
  store.deleteCard(card.id);
  render();
}

// ---- Import cards from a spreadsheet ------------------------------------------

const columnName = (i) => (i >= 26 ? columnName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
const cardKey = (text) => text.trim().toLowerCase();

/** Work out which rows become cards, and why the others are left out. */
function planImport(rows, { front, back, header, skipExisting, existing }) {
  const seen = new Set(skipExisting ? existing : []);
  const plan = { cards: [], incomplete: 0, duplicates: 0 };
  for (const row of header ? rows.slice(1) : rows) {
    const pair = [row[front] ?? '', row[back] ?? ''];
    if (!pair[0] || !pair[1]) plan.incomplete++;
    else if (skipExisting && seen.has(cardKey(pair[0]))) plan.duplicates++;
    else {
      seen.add(cardKey(pair[0]));
      plan.cards.push(pair);
    }
  }
  return plan;
}

/**
 * Keep the pictures read from a spreadsheet on the server, and point the cells at the stored
 * copies. A picture the server will not take, such as a drawing saved by Excel as EMF, is left
 * out, as is any picture whose upload fails. Returns the rows and how many were left out.
 */
async function storeSheetImages(rows, images) {
  const stored = new Map();
  for (const [path, bytes] of images) {
    stored.set(path, await uploadImage(new Blob([bytes])).catch(() => null));
  }
  const cells = rows.map((row) =>
    row.map((cell) =>
      cell
        .replace(/\[image:([^\]\s]+)\]/g, (_, path) => (stored.get(path) ? imageToken(stored.get(path)) : ''))
        .trim(),
    ),
  );
  return { rows: cells, skipped: [...stored.values()].filter((name) => !name).length };
}

// ---- Sorting into topics (admin, own decks) -------------------------------

// Decks being sorted now; one poll loop each. Sorting runs in the background, and studying carries on.
const sorting = new Set();
const proposing = new Set();
const SORT_LIMIT = 15 * 60 * 1000;
let sortingOffShown = false;
const newId = () => globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

const sortingOff = () => {
  if (sortingOffShown) return;
  sortingOffShown = true;
  toast('Sorting is off: no API key on the server');
};

/** Only the admin's own decks are ever sorted. */
const canSort = (deckId) => account?.role === 'admin' && !!store.deck(deckId) && store.editable(deckId);

/**
 * Sort a deck's unsorted cards into its topics, and wait for it to finish. Quiet unless it fails.
 * A deck with no topics is never sorted this way; it gets a proposal first. With `started`,
 * the server has already begun (after Approve) and only the waiting is done here.
 */
async function requestSort(deckId, { started = false } = {}) {
  if (!canSort(deckId) || sorting.has(deckId)) return;
  if (!started && !(store.deck(deckId).topics ?? []).length) return;
  sorting.add(deckId);
  try {
    try {
      await store.flush();
    } catch {
      toast('Could not save before sorting. Try again in a moment.');
      return;
    }
    const before = store.unsortedCount(deckId);
    if (!started) {
      try {
        await api.admin.sort(deckId);
      } catch (error) {
        if (error.message === 'no-sorter') sortingOff();
        else if (!needsConnection(error)) toast('Could not start sorting. Try again in a moment.');
        return;
      }
    }
    render();
    let failures = 0;
    const giveUp = Date.now() + SORT_LIMIT;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      // Signed out, or the deck is gone: nothing left to wait for.
      if (!canSort(deckId)) return;
      if (Date.now() > giveUp) {
        toast('Sorting is taking a long time. Check back later.');
        return;
      }
      try {
        if (!(await api.admin.sortStatus(deckId)).running) break;
        failures = 0;
      } catch {
        if (++failures >= 3) {
          toast('Lost track of the sort. Reload to see where it got to.');
          return;
        }
      }
    }
    try {
      await store.refresh();
    } catch {
      toast('Sorted, but could not reload the deck. Reload the page.');
      return;
    }
    const done = before - store.unsortedCount(deckId);
    toast(done > 0 ? `Sorted ${plural(done, 'card')}` : 'Sorting finished');
  } catch {
    toast('Sorting stopped. Try again in a moment.');
  } finally {
    sorting.delete(deckId);
    render();
  }
}

/** The deck's saved proposal for groups and topics, or a new one. The AI call can take a while. */
async function startProposal(deck) {
  if (proposing.has(deck.id)) return;
  proposing.add(deck.id);
  render();
  try {
    await store.flush();
    let proposal;
    try {
      proposal = await api.admin.proposal(deck.id);
    } catch (error) {
      if (error.message !== 'not-found') throw error;
      proposal = await api.admin.propose(deck.id);
    }
    openProposalDialog(deck, proposal);
  } catch (error) {
    if (error.message === 'no-sorter') sortingOff();
    else if (!needsConnection(error)) toast('Could not make a proposal. Try again in a moment.');
  } finally {
    proposing.delete(deck.id);
    render();
  }
}

/** Review a proposed set of groups and topics, change it, and approve it. No card moves before Approve. */
function openProposalDialog(deck, proposal) {
  const groups = proposal.groups.map((g) => ({ ...g }));
  const topics = proposal.topics.map((t) => ({ ...t, groupId: groups.some((g) => g.id === t.groupId) ? t.groupId : null }));
  const box = h('div', { class: 'topics-edit' });
  const note = h('span', { class: 'note' });
  const nameInput = (item, label) =>
    h('input', { type: 'text', value: item.name, maxlength: 60, 'aria-label': label, oninput: (e) => (item.name = e.target.value) });
  const topicRow = (t) =>
    h(
      'div',
      { class: 'topic-row' },
      nameInput(t, 'Topic name'),
      h(
        'select',
        { 'aria-label': 'Group of this topic', onchange: (e) => ((t.groupId = e.target.value || null), draw()) },
        h('option', { value: '', selected: !t.groupId }, 'No group'),
        groups.map((g) => h('option', { value: g.id, selected: g.id === t.groupId }, g.name || 'Unnamed group')),
      ),
      iconButton('trash', 'Delete topic', () => (topics.splice(topics.indexOf(t), 1), draw()), 'danger'),
    );
  function draw() {
    fill(
      box,
      groups.map((g) =>
        h(
          'div',
          { class: 'topic-group' },
          h(
            'div',
            { class: 'topic-group-head' },
            nameInput(g, 'Group name'),
            iconButton(
              'trash',
              'Delete group, its topics stay without a group',
              () => {
                groups.splice(groups.indexOf(g), 1);
                topics.forEach((t) => t.groupId === g.id && (t.groupId = null));
                draw();
              },
              'danger',
            ),
          ),
          topics.filter((t) => t.groupId === g.id).map(topicRow),
        ),
      ),
      topics.some((t) => !t.groupId) && h('div', { class: 'topic-group' }, h('div', { class: 'topic-group-head' }, h('strong', null, 'No group')), topics.filter((t) => !t.groupId).map(topicRow)),
      h('button', { class: 'btn', type: 'button', onclick: () => (groups.push({ id: newId(), name: 'New group' }), draw()) }, icon('plus'), 'Add group'),
    );
  }
  draw();
  const approve = h('button', { class: 'btn primary', type: 'submit' }, 'Approve and sort');
  const dialog = modal(
    `Topics for ${deck.name}`,
    h(
      'form',
      {
        onsubmit: async (e) => {
          e.preventDefault();
          for (const item of [...groups, ...topics]) item.name = item.name.trim();
          if (!topics.length) return void (note.textContent = 'Keep at least one topic.');
          if ([...groups, ...topics].some((item) => !item.name || item.name.length > 60)) return void (note.textContent = 'Every name needs 1 to 60 characters.');
          approve.disabled = true;
          try {
            await api.admin.approve(deck.id, { groups: groups.map(({ id, name }) => ({ id, name })), topics: topics.map(({ id, name, groupId }) => ({ id, name, groupId })) });
          } catch (error) {
            approve.disabled = false;
            if (error.message === 'no-sorter') sortingOff();
            else note.textContent = isNetworkError(error) ? NEEDS_CONNECTION : 'Could not approve. Try again in a moment.';
            return;
          }
          dialog.close();
          toast('Sorting started. You can keep studying.');
          requestSort(deck.id, { started: true });
        },
      },
      h('p', { class: 'message', style: 'margin-bottom: 12px' }, 'This is how Dohrao would sort the deck. Nothing moves until you approve. Rename, move or delete anything first.'),
      box,
      h('div', { class: 'modal-foot' }, note, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), approve),
    ),
  );
}

/** How many of a deck's topics sit outside any group, counted only when the deck has groups. */
function looseTopics(deck) {
  const groups = deck?.groups ?? [];
  if (!groups.length) return 0;
  return (deck.topics ?? []).filter((t) => !groups.some((g) => g.id === t.groupId)).length;
}

/** On a deck page: the unsorted count with Sort now, or the way in to a first sort. */
/** While the deck's cards are being sorted into topics, a line saying so; otherwise null. */
function sortStatus(deck) {
  if (sorting.has(deck.id)) return h('p', { class: 'message', role: 'status' }, 'Sorting cards into topics. You can keep studying.');
  if (proposing.has(deck.id)) return h('p', { class: 'message', role: 'status' }, 'Reading the cards to suggest topics. This can take a minute.');
  return null;
}

/** On a wide screen, sorting into topics is an item in the deck's ⋯ menu, when there is anything to sort. */
function sortAction(deck) {
  if (!canSort(deck.id) || sorting.has(deck.id) || proposing.has(deck.id)) return null;
  const unsorted = store.unsortedCount(deck.id);
  if ((deck.topics ?? []).length > 0) {
    if (unsorted > 0) return h('button', { type: 'button', onclick: () => requestSort(deck.id) }, icon('check'), `Sort ${unsorted.toLocaleString()} unsorted`);
    return looseTopics(deck) > 0 ? h('button', { type: 'button', onclick: () => requestSort(deck.id) }, icon('check'), 'Sort now') : null;
  }
  return store.cardsIn(deck.id).length > 0 ? h('button', { type: 'button', onclick: () => startProposal(deck) }, icon('check'), 'Sort into topics') : null;
}

function sortBar(deck) {
  if (!canSort(deck.id)) return null;
  const hasTopics = (deck.topics ?? []).length > 0;
  const unsorted = store.unsortedCount(deck.id);
  const loose = looseTopics(deck);
  const status = sortStatus(deck);
  if (status) return status;
  if (hasTopics && (unsorted > 0 || loose > 0)) {
    const what = unsorted > 0 ? `${unsorted.toLocaleString()} unsorted` : `${plural(loose, 'topic')} without a group`;
    return h('p', { class: 'message' }, `${what} · `, h('button', { class: 'btn', type: 'button', onclick: () => requestSort(deck.id) }, 'Sort now'));
  }
  if (!hasTopics && store.cardsIn(deck.id).length > 0) {
    return h('p', { class: 'message' }, h('button', { class: 'btn', type: 'button', onclick: () => startProposal(deck) }, 'Sort this deck into topics'));
  }
  return null;
}

function pickImportFile(deck, toReserve = false) {
  const input = h('input', {
    type: 'file',
    accept: '.xlsx,.csv,.tsv,.txt',
    onchange: async () => {
      const file = input.files[0];
      if (!file) return;
      try {
        const images = new Map();
        let rows = await parseSpreadsheet(await file.arrayBuffer(), file.name, images);
        if (!rows.length) throw new Error('That file has no rows to import.');
        if (images.size) {
          const result = await storeSheetImages(rows, images);
          rows = result.rows;
          if (result.skipped) toast(`${plural(result.skipped, 'picture')} in a format Dohrao cannot show will be left out`);
        }
        openImportDialog(deck, file.name, rows, toReserve);
      } catch (error) {
        toast(error.message || 'Could not read that file.');
      }
    },
  });
  input.click();
}

function openImportDialog(deck, fileName, rows, toReserve = false) {
  const width = Math.max(...rows.map((row) => row.length));
  const existing = store.cardsIn(deck.id).map((card) => cardKey(card.front));
  const columnSelect = (selected) =>
    h(
      'select',
      { onchange: () => update() },
      Array.from({ length: width }, (_, i) => {
        const sample = rows.find((row) => row[i])?.[i] ?? 'empty';
        const words = sample.replace(/\[image:[^\]\s]+\]/g, '(image)');
        const label = `${columnName(i)}: ${words.length > 28 ? `${words.slice(0, 28)}…` : words}`;
        return h('option', { value: i, selected: i === selected }, label);
      }),
    );
  const front = columnSelect(0);
  const back = columnSelect(Math.min(1, width - 1));
  const header = h('input', { type: 'checkbox', onchange: () => update() });
  const skipExisting = h('input', { type: 'checkbox', checked: true, onchange: () => update() });
  const reserved = h('input', { type: 'checkbox', checked: toReserve });
  // A file named like a topic file puts all its cards in that topic.
  // A given deck's topics are its owner's, so there only a topic it already has counts.
  const named = topicKeyFromFileName(fileName);
  const topicKey = store.editable(deck.id) || (deck.topics ?? []).some((t) => t.key === named) ? named : null;
  const preview = h('div', { class: 'import-preview' });
  const summary = h('p', { class: 'import-summary' });
  const submit = h('button', { class: 'btn primary', type: 'submit' });

  const plan = () =>
    planImport(rows, {
      front: Number(front.value),
      back: Number(back.value),
      header: header.checked,
      skipExisting: skipExisting.checked,
      existing,
    });

  function update() {
    const { cards, incomplete, duplicates } = plan();
    const sameColumn = front.value === back.value;
    const table = h(
      'table',
      null,
      h('thead', null, h('tr', null, h('th', null, 'Front'), h('th', null, 'Back'))),
      h('tbody', null, cards.slice(0, 5).map(([f, b]) => h('tr', null, h('td', null, rich(f)), h('td', null, rich(b))))),
    );
    const more = cards.length > 5 ? [h('div', { class: 'import-more' }, `and ${cards.length - 5} more`)] : [];
    preview.replaceChildren(table, ...more);
    preview.hidden = !cards.length;
    const skipped = [
      incomplete && `${plural(incomplete, 'row')} missing a front or back`,
      duplicates && `${plural(duplicates, 'duplicate')}`,
    ].filter(Boolean);
    summary.textContent = sameColumn
      ? 'Front and back are set to the same column. Choose two different columns.'
      : (cards.length ? '' : 'Nothing to import. ') + (skipped.length ? `Skipping ${skipped.join(' and ')}.` : '');
    summary.hidden = !summary.textContent;
    submit.textContent = cards.length ? `Import ${plural(cards.length, 'card')}` : 'Import';
    submit.disabled = !cards.length || sameColumn;
  }

  const form = h(
    'form',
    {
      onsubmit: (e) => {
        e.preventDefault();
        const { cards } = plan();
        if (!cards.length) return;
        const hadTopic = !!topicKey && (store.deck(deck.id).topics ?? []).some((t) => t.key === topicKey);
        store.addCards(deck.id, cards, Date.now(), { reserved: reserved.checked, ...(topicKey && { topicKey }) });
        dialog.close();
        if (!topicKey) requestSort(deck.id);
        else if (!hadTopic) {
          // A new topic from a file that fits no group yet: the sorter puts it in one.
          const after = store.deck(deck.id);
          const made = (after.topics ?? []).find((t) => t.key === topicKey);
          if (made && made.groupId == null && (after.groups ?? []).length) requestSort(deck.id);
        }
        toast(`Imported ${plural(cards.length, 'card')} into ${reserved.checked ? `the reserve of ${deck.name}` : deck.name}`);
      },
    },
    h('p', { class: 'message', style: 'margin-bottom: 16px' }, `${fileName}: ${plural(rows.length, 'row')}${width > 26 ? '' : `, ${plural(width, 'column')}`}`),
    h(
      'div',
      { class: 'field-row' },
      h('label', { class: 'field' }, h('span', null, 'Front'), front),
      h('label', { class: 'field' }, h('span', null, 'Back'), back),
    ),
    topicKey && h('p', { class: 'message', style: 'margin-bottom: 12px' }, `Cards go into the topic ${readableTopicName(topicKey)}`),
    h('label', { class: 'check' }, header, 'The first row is a header, skip it'),
    h('label', { class: 'check' }, skipExisting, 'Skip cards already in this deck'),
    h('label', { class: 'check' }, reserved, 'Put these cards on reserve, to pull in when you want them'),
    preview,
    summary,
    h(
      'div',
      { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      submit,
    ),
  );
  update();
  const dialog = modal(`Import into ${deck.name}`, form, { onclose: render });
  submit.focus();
}

// ---- Import decks from Anki ---------------------------------------------------

// The server reads one Anki file at a time for everyone; a busy answer is retried this often.
const ANKI_BUSY_TRIES = 6;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Send one Anki file to be read, waiting out a busy server. Resolves to its result, or throws the reason. */
async function readAnkiFile(file, onBusy) {
  for (let attempt = 1; ; attempt++) {
    // The whole package goes, as the server stores the images the cards show.
    const res = await fetch('api/anki', { method: 'POST', body: file });
    if (res.ok) return res.json();
    const reason = await res.text();
    if (res.status !== 429 || attempt >= ANKI_BUSY_TRIES) throw new Error(reason || 'Could not read that file.');
    onBusy();
    await sleep((Number(res.headers.get('Retry-After')) || 10) * 1000);
  }
}

// True while a batch of Anki files is being read.
let ankiReading = false;

function pickAnkiFile() {
  const input = h('input', {
    type: 'file',
    accept: '.apkg,.colpkg',
    multiple: true,
    onchange: async () => {
      const files = [...input.files];
      if (!files.length) return;
      // One batch at a time: a second would only compete with the first for the server.
      if (ankiReading) return toast('Still reading the last Anki files. Try again when they are done.');
      ankiReading = true;
      // A line says how far the reading has got (with several files) or that the server is busy.
      const status = h('div', { class: 'toast', role: 'status' });
      const say = (text) => {
        status.textContent = text;
        if (!status.isConnected) toasts.append(status);
      };
      try {
        const results = [];
        for (const [i, file] of files.entries()) {
          const where = files.length > 1 ? `Reading ${i + 1} of ${files.length}…` : '';
          if (where) say(where);
          try {
            const data = await readAnkiFile(file, () => say(`The server is busy with another import. Trying again… ${where}`.trim()));
            results.push({ file: file.name, data });
          } catch (error) {
            results.push({ file: file.name, error: isNetworkError(error) ? NEEDS_CONNECTION : error.message || 'Could not read that file.' });
          }
        }
        status.remove();
        const merged = mergeAnkiResults(results);
        if (merged.failed.length === files.length) return toast(merged.failed[0].error);
        openAnkiDialog(files.length === 1 ? files[0].name : `${files.length} files`, merged);
      } catch (error) {
        if (!needsConnection(error)) toast(error.message || 'Could not import those files.');
      } finally {
        status.remove();
        ankiReading = false;
      }
    },
  });
  input.click();
}

function openAnkiDialog(fileName, { decks, suspended, blank, sound, missingImages, repeated = 0, failed = [] }) {
  const known = store.ankiCardIds();
  const incoming = decks
    .map((deck) => ({ ...deck, cards: deck.cards.filter((card) => !known.has(card.ankiId)) }))
    .filter((deck) => deck.cards.length);
  const total = incoming.reduce((sum, deck) => sum + deck.cards.length, 0);
  // Cards already here are skipped; say which decks hold them, as a file can reuse another deck's ids.
  const duplicates = store.ankiDuplicates(decks);
  const fresh = incoming.reduce((sum, deck) => sum + deck.cards.filter((card) => card.state === State.New).length, 0);
  const reserved = h('input', { type: 'checkbox' });
  // Anki's tags become topics, unless this is unticked: some decks use tags for other things.
  const fromTags = h('input', { type: 'checkbox', checked: true });
  const tagTopics = incoming.reduce((sum, deck) => sum + new Set(deck.cards.filter((c) => c.tagTopic).map((c) => JSON.stringify(c.tagTopic))).size, 0);

  // The folder the decks this import makes are filed in. Several new decks default to a new
  // folder named after what their names share ("Decision Theory"); decks already here stay put.
  const newDecks = store.newAnkiDecks(incoming);
  const suggested = newDecks.length > 1 ? suggestFolderName(newDecks.map((deck) => deck.name)) : '';
  const NEW_FOLDER = '\u0000new';
  const canMake = store.folders().length < store.MAX_FOLDERS;
  const folderName = h('input', { type: 'text', maxLength: 80, value: suggested, placeholder: 'e.g. Textbooks' });
  const nameField = h('label', { class: 'field' }, h('span', null, 'New folder’s name'), folderName);
  const folderChoice = h(
    'select',
    null,
    h('option', { value: '', selected: !(suggested && canMake) }, 'No folder'),
    store.folderTree().map((entry) => h('option', { value: entry.folder.id }, indented(entry))),
    canMake && h('option', { value: NEW_FOLDER, selected: Boolean(suggested) }, 'New folder…'),
  );
  const making = () => folderChoice.value === NEW_FOLDER;
  const submit = h('button', { class: 'btn primary', type: 'submit', disabled: !total }, total ? `Import ${plural(total, 'card')}` : 'Import');
  const update = () => {
    nameField.style.display = making() ? '' : 'none';
    submit.disabled = !total || (making() && !folderName.value.trim());
  };
  folderChoice.addEventListener('change', update);
  folderName.addEventListener('input', update);
  update();

  const breakdown = (cards) => {
    const count = (...states) => cards.filter((card) => states.includes(card.state)).length;
    return [
      [count(State.New), 'new'],
      [count(State.Learning, State.Relearning), 'learning'],
      [count(State.Review), 'in review'],
    ]
      .filter(([n]) => n)
      .map(([n, label]) => `${n} ${label}`)
      .join(', ');
  };
  const notes = [
    ...failed.map(({ file, error }) => `${file} could not be read: ${error}`),
    repeated > 0 && `${plural(repeated, 'card')} ${repeated === 1 ? 'appears' : 'appear'} in more than one file and will be imported once.`,
    ...duplicates.map(({ deck, cards }) => `${plural(cards, 'card')} ${cards === 1 ? 'is' : 'are'} already in “${deck}” and will be skipped.`),
    suspended && `${plural(suspended, 'suspended card')} will be left out.`,
    blank && `${plural(blank, 'card')} with no text on the front will be left out.`,
    sound && 'Audio is not imported. Images and maths are.',
    missingImages && `${plural(missingImages, 'image')} named on cards ${missingImages === 1 ? 'is' : 'are'} missing from the file or in a format Dohrao cannot show, and will be left out.`,
    ...incoming
      .filter((deck) => deck.custom.length)
      .map((deck) => `“${deck.name}” has its own ${deck.custom.join(', ')} in Anki. Dohrao uses Anki’s defaults for these, so some intervals will differ.`),
  ].filter(Boolean);

  const form = h(
    'form',
    {
      onsubmit: (e) => {
        e.preventDefault();
        if (submit.disabled) return;
        const touched = new Set();
        const created = new Set();
        const added = store.importAnkiDecks(incoming, Date.now(), { reserved: reserved.checked, topics: fromTags.checked, touched, created });
        let folder = null;
        if (created.size && newDecks.length && folderChoice.value) {
          folder = making() ? store.createFolder(folderName.value) : store.folders().find((f) => f.id === folderChoice.value);
          if (folder) {
            store.moveDecks(naturalOrder([...created].map(store.deck)).map((d) => d.id), folder.id);
            keepFolderOpen(folder.id, true);
          }
        }
        dialog.close();
        for (const id of touched) requestSort(id);
        const into = folder ? ` into ${folder.name}` : '';
        const onReserve = !reserved.checked ? '' : fresh === added ? ' onto the reserve' : `, ${fresh.toLocaleString()} of them on reserve`;
        toast(`Imported ${plural(added, 'card')} from Anki${into}${onReserve}`);
      },
    },
    h(
      'p',
      { class: 'message' },
      total ? `${fileName}: every card keeps its due date, interval and ease from Anki.` : `${fileName}: nothing new to import.`,
    ),
    total > 0 &&
      h(
        'div',
        { class: 'import-preview' },
        h(
          'table',
          null,
          h('thead', null, h('tr', null, h('th', null, 'Deck'), h('th', null, 'Cards'))),
          h('tbody', null, incoming.map((deck) => h('tr', null, h('td', null, deck.name), h('td', null, breakdown(deck.cards))))),
        ),
      ),
    newDecks.length > 0 &&
      h(
        'div',
        { style: 'margin-top: 14px' },
        h('label', { class: 'field' }, h('span', null, newDecks.length === 1 ? 'Folder for the new deck' : `Folder for the ${newDecks.length} new decks`), folderChoice),
        nameField,
      ),
    fresh > 0 &&
      h(
        'label',
        { class: 'check', style: 'margin-top: 14px' },
        reserved,
        fresh === total ? 'Put these cards on reserve, to pull in when you want them' : `Put the ${plural(fresh, 'new card')} on reserve, to pull in when you want them`,
      ),
    tagTopics > 0 && h('label', { class: 'check' }, fromTags, `Sort the cards into ${plural(tagTopics, 'topic')} from their Anki tags`),
    notes.map((note) => h('p', { class: 'import-summary' }, note)),
    h(
      'div',
      { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      submit,
    ),
  );
  const dialog = modal('Import from Anki', form, { onclose: render });
}

// ---- Backup ---------------------------------------------------------------

/** Hand the browser a file to save. */
function saveFile(blob, name) {
  const url = URL.createObjectURL(blob);
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportBackup() {
  saveFile(new Blob([store.exportData()], { type: 'application/json' }), `recall-backup-${new Date().toISOString().slice(0, 10)}.json`);
}

// ---- Export a deck ----------------------------------------------------------

function exportCsv(deck) {
  const cards = store.cardsIn(deck.id);
  saveFile(new Blob([deckCsv(deck, cards)], { type: 'text/csv' }), exportFileName(deck.name, 'csv'));
  toast(`Exported ${plural(cards.length, 'card')} to CSV`);
}

let exportingAnki = false;

/** Save a deck as an .apkg file, which the server makes from its own copy: changes here go up first. */
async function exportAnki(deck) {
  if (exportingAnki) return;
  exportingAnki = true;
  toast('Making the Anki file…');
  try {
    await store.flush();
    const { offline, waiting } = store.storageInfo();
    if (offline) return toast(NEEDS_CONNECTION);
    if (waiting) throw new Error('Your last changes are not saved yet. Try again in a moment.');
    const res = await fetch(`api/decks/${encodeURIComponent(deck.id)}/apkg`);
    if (res.status === 429) throw new Error('You have exported many decks just now. Try again in a few minutes.');
    if (!res.ok) throw new Error(res.status === 400 ? await res.text() : 'Could not make the Anki file. Try again.');
    saveFile(await res.blob(), exportFileName(deck.name, 'apkg'));
    toast(`Exported ${plural(store.cardsIn(deck.id).length, 'card')} to Anki`);
  } catch (error) {
    if (!needsConnection(error)) toast(error.message);
  } finally {
    exportingAnki = false;
  }
}

function loadSampleDeck() {
  const deck = store.createDeck({ name: 'How memory works' });
  const cards = [
    ['What is spaced repetition?', 'Reviewing material at increasing intervals, just before you would forget it.'],
    ['What does FSRS stand for?', 'Free Spaced Repetition Scheduler'],
    ['In FSRS, what is “stability”?', 'The number of days it takes for your chance of recalling a card to fall to 90%.'],
    ['In FSRS, what is “retrievability”?', 'The probability that you can recall a card right now.'],
    ['In FSRS, what is “difficulty”?', 'A value from 1 to 10 describing how hard a card is to remember. Harder cards gain stability more slowly.'],
    ['What is the testing effect?', 'Actively recalling information strengthens memory more than re-reading it.'],
  ];
  cards.forEach(([front, back], i) => store.addCard(deck.id, front, back, Date.now() + i));
  render();
}

// ---- Views ----------------------------------------------------------------

function storageChip() {
  const info = store.storageInfo();
  const { text, kind } = chipText(info);
  if (kind === 'ok') return h('span', { class: 'save-chip', title: 'Your changes are saved' }, icon('check'), h('span', null, text));
  if (kind === 'offline') {
    return h('span', { class: 'save-chip offline', title: 'Dohrao cannot reach the server. Your changes are kept on this device and are sent when the connection is back.' }, icon('alert'), h('span', null, text));
  }
  return h(
    'span',
    { class: 'save-chip error', title: 'Cannot reach Dohrao. Your changes are kept on this device and are sent when the connection is back.' },
    icon('alert'),
    h('span', null, text),
  );
}

/** Log out after sending what is left; with answers unsent or no connection, stay signed in and say so. */
async function logOut() {
  try {
    // The server forgets this device's push subscription, so the next person here gets no nudges.
    await store.logOut(await currentEndpoint().catch(() => null));
  } catch (error) {
    // The session had already ended: start again at the login screen, keeping unsent changes.
    if (error.message === 'signed-out') return location.reload();
    if (error.message === 'unsaved') toast("Some answers haven't been saved yet. Try again when you're online.");
    else toast('Could not log out without a connection. Try again when you are online.');
    return;
  }
  unsubscribe().catch(() => {});
  forgetReminders();
  account = null;
  history.replaceState(null, '', location.pathname + location.search);
  render();
}

/** The signed-in user's name, opening Admin (for admins), the knowledge graphs, Export backup on phones, and Log out. */
function accountMenu() {
  const name = account?.name ?? 'Account';
  const el = h(
    'details',
    { class: 'menu account' },
    h('summary', { title: name, 'aria-label': `Account: ${name}` }, icon('user'), h('span', { class: 'account-name' }, name)),
    h(
      'div',
      { class: 'menu-items', onclick: () => el.removeAttribute('open') },
      account?.username && h('div', { class: 'menu-who' }, h('b', null, account.name), h('span', null, account.username)),
      account?.role === 'admin' && h('a', { href: '#/admin' }, icon('shield'), 'Admin'),
      h('a', { href: '#/graphs' }, icon('graph'), 'Knowledge graphs'),
      h('button', { class: 'phone-only', type: 'button', onclick: exportBackup }, icon('download'), 'Export backup'),
      h('a', { href: '#/reminders' }, icon('bell'), 'Reminders'),
      h('a', { href: '#/help' }, icon('help'), 'How it works'),
      h('button', { type: 'button', onclick: logOut }, icon('logout'), 'Log out'),
    ),
  );
  return el;
}

/** The app's name, Dohrao ("revise!"), with its Urdu spelling beside it. */
function brand(tag, attrs = {}) {
  return h(tag, { ...attrs, class: 'brand' }, 'Dohrao', h('span', { class: 'brand-ur', lang: 'ur', dir: 'rtl' }, 'دہراؤ'));
}

/** The top bar; `title` is what a phone shows on its left in place of the app's name. */
function topbar(title) {
  const dark = document.documentElement.dataset.theme === 'dark';
  const here = location.hash.split('/')[1] || '';
  // On a phone the same links become a tab bar along the bottom, each with its icon.
  const tab = (path, label, glyph) =>
    h('a', { href: `#/${path}`, 'aria-current': (path === here || (path === '' && here === 'deck')) && 'page' }, icon(glyph), h('span', null, label));
  return h(
    'header',
    { class: 'topbar' },
    brand('a', { href: '#/' }),
    title && h('span', { class: 'topbar-title phone-only' }, title),
    h('nav', { class: 'nav', 'aria-label': 'Main' }, tab('', 'Decks', 'decks'), tab('upcoming', 'Upcoming', 'calendar'), tab('stats', 'Statistics', 'chart')),
    h('span', { class: 'spacer' }),
    storageChip(),
    // On a phone, Export backup moves into the account menu so the bar fits.
    iconButton('download', 'Export backup', exportBackup, 'wide-only'),
    iconButton(dark ? 'sun' : 'moon', dark ? 'Light theme' : 'Dark theme', toggleTheme),
    accountMenu(),
  );
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: 'long' });

/** "Thursday evening": the day, and the part of it, that the home page greets. */
function partOfDay(now) {
  const d = new Date(now);
  const hour = d.getHours();
  const part = hour < 4 ? 'night' : hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  // Days roll over at 4am, so the small hours still belong to the day before.
  return `${weekdayLong.format(hour < 4 ? addDays(d, -1) : d)} ${part}`;
}

/** The day's headline: how much is left to study, in a sentence. */
function todayHeadline(due, reviewedToday) {
  if (!due) return reviewedToday ? 'All caught up for today.' : 'Nothing is due today.';
  const count = due <= 10 ? NUMBER_WORDS[due] : due.toLocaleString();
  return `${count} ${due === 1 ? 'card' : 'cards'}, then you’re done.`;
}

/** Today at a glance: the headline and the way into the first deck with cards due, beside the day's figures. */
function todayPanel(all, now) {
  const { reviewedToday, streak, studiedToday } = store.stats(now);
  const studied = studiedToday > 0 ? ` · ${formatStudyTime(studiedToday)} studied` : '';
  const due = all.reduce((total, { c }) => total + c.total, 0);
  const tomorrow = all.reduce((total, { c }) => total + c.tomorrow.total, 0);
  const waiting = all.filter(({ c }) => c.total);
  const first = waiting[0]?.deck;
  const days = store.recentDays(7, now);

  return h(
    'section',
    { class: 'today', 'aria-label': 'Today' },
    h(
      'div',
      { class: 'today-main' },
      h('p', { class: 'today-when' }, partOfDay(now)),
      h('h1', null, todayHeadline(due, reviewedToday)),
      // On a phone the day's figures fit on one line under the headline.
      h('p', { class: 'today-line phone-only' }, `${reviewedToday.toLocaleString()} reviewed today${studied} · ${streak}-day streak · ${tomorrow.toLocaleString()} tomorrow`),
      first &&
        h(
          'div',
          { class: 'today-go wide-only' },
          h('a', { class: 'btn primary lg', href: `#/study/${first.id}` }, icon('play'), 'Start review'),
          h('span', null, waiting.length > 1 ? `${first.name} first, then ${plural(waiting.length - 1, 'more deck')}` : `From ${first.name}`),
        ),
      // On a phone the way in is docked above the tab bar, in reach of the thumb.
      first &&
        h(
          'div',
          { class: 'dock phone-only' },
          h('a', { class: 'btn primary lg', href: `#/study/${first.id}` }, icon('play'), 'Start review', h('span', { class: 'dock-count' }, `· ${due.toLocaleString()}`)),
          h('span', null, waiting.length > 1 ? `${first.name} first, then ${plural(waiting.length - 1, 'more deck')}` : `From ${first.name}`),
        ),
    ),
    h(
      'dl',
      { class: 'today-figures wide-only' },
      h('div', null, h('dd', null, reviewedToday.toLocaleString()), h('dt', null, 'reviewed today')),
      studiedToday > 0 && h('div', null, h('dd', null, formatStudyTime(studiedToday)), h('dt', null, 'studied today')),
      h(
        'div',
        { class: 'streak' },
        h(
          'div',
          { class: 'streak-days', 'aria-hidden': 'true' },
          days.map(({ date, n }, i) =>
            withTip(h('i', { class: `${n ? 'on' : ''} ${i === days.length - 1 ? 'now' : ''}` }), n ? plural(n, 'review') : 'No reviews', longDate.format(date)),
          ),
        ),
        h('dd', null, `${streak}-day`),
        h('dt', null, 'streak'),
      ),
      h('div', null, h('dd', null, tomorrow.toLocaleString()), h('dt', null, 'due tomorrow')),
    ),
  );
}

// Whether the home page's hidden section is open; kept across renders so Show can be pressed again.
let hiddenOpen = false;

const hiddenToast = (deck, hidden) => toast(hidden ? `Hidden “${deck.name}”.` : `“${deck.name}” is back in your decks.`);

function setDeckHidden(deck, hidden) {
  store.setHidden(deck.id, hidden);
  hiddenToast(deck, hidden);
  render();
  // The page is drawn afresh, so keep the keyboard near where it was: on the hidden section
  // after hiding, on the deck itself after showing it (or the hidden section, if its folder is shut).
  const candidates = [!hidden && document.querySelector(`.deck[data-deck="${CSS.escape(deck.id)}"] a[href]`), document.querySelector('.hidden-decks summary')];
  candidates.find((el) => el && (el.checkVisibility?.() ?? true))?.focus();
}

/** The folded section of hidden decks at the bottom of the home page, or nothing when none is hidden. */
function hiddenSection(hidden, now) {
  if (!hidden.length) {
    hiddenOpen = false; // the next deck hidden starts the section folded again
    return null;
  }
  const section = h(
    'details',
    { class: 'hidden-decks', open: hiddenOpen, ontoggle: () => (hiddenOpen = section.open) },
    h('summary', null, icon('next'), `Hidden · ${hidden.length.toLocaleString()}`),
    h(
      'ul',
      { class: 'hidden-list', 'aria-label': 'Hidden decks' },
      hidden.map((deck) =>
        h(
          'li',
          null,
          h('a', { class: 'hidden-name', href: `#/deck/${deck.id}` }, h('span', null, deck.name), deckFrom(deck)),
          h('span', { class: 'hidden-meta' }, plural(store.counts(deck.id, now).cards, 'card')),
          h('button', { class: 'btn', type: 'button', onclick: () => setDeckHidden(deck, false) }, 'Show'),
        ),
      ),
    ),
  );
  return section;
}

// ---- Folders on the home page ----------------------------------------------
// Folders are the person's own grouping of their decks (see store.folders). Which ones are
// open is remembered on this device; they start closed.

const OPEN_FOLDERS_KEY = 'recall.openFolders';

/** A folder's name in a list of options, stepped in by how deep it sits (`store.folderTree`'s entries). */
const indented = ({ folder, depth }) => '\u00a0\u00a0\u00a0'.repeat(Math.min(depth, 4)) + folder.name;

function openFolders() {
  try {
    const ids = JSON.parse(localStorage.getItem(OPEN_FOLDERS_KEY) ?? '[]');
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
}

function keepFolderOpen(id, open) {
  const ids = openFolders();
  if (open) ids.add(id);
  else ids.delete(id);
  try {
    localStorage.setItem(OPEN_FOLDERS_KEY, JSON.stringify([...ids]));
  } catch {}
}

/**
 * Ask for a folder's name: to rename `folder`, or to make a new one (inside `parentId` when
 * given). An empty name keeps the dialog open. Calls `onsave` with the folder.
 */
function openFolderDialog({ folder, parentId = null, onsave, oncancel } = {}) {
  if (!folder && store.folders().length >= store.MAX_FOLDERS) {
    toast(`You have ${store.MAX_FOLDERS} folders, the most there can be. Delete one to make another.`);
    return oncancel?.();
  }
  const name = h('input', { type: 'text', required: true, maxLength: 80, value: folder?.name ?? '', placeholder: 'e.g. Textbooks' });
  let saved = false;
  const form = h(
    'form',
    {
      onsubmit: (e) => {
        e.preventDefault();
        try {
          let result = folder;
          if (folder) store.renameFolder(folder.id, name.value);
          else result = store.createFolder(name.value, parentId);
          saved = true;
          dialog.close();
          onsave?.(result);
        } catch (err) {
          if (err.message !== 'empty-name') throw err;
          name.value = '';
          name.focus();
        }
      },
    },
    h('label', { class: 'field' }, h('span', null, 'Name'), name),
    h(
      'div',
      { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit' }, 'Save'),
    ),
  );
  const dialog = modal(folder ? 'Rename folder' : parentId ? 'New folder inside' : 'New folder', form, { narrow: true, onclose: () => !saved && oncancel?.() });
  name.focus();
  name.select();
}

/** Make an empty folder at the top level of the home page, shown open so it says how to fill it. */
const newFolder = () =>
  openFolderDialog({
    onsave: (made) => {
      keepFolderOpen(made.id, true);
      render();
    },
  });

async function removeFolder(folder) {
  const up = store.folders().find((f) => f.id === store.folderParent(folder.id));
  const where = up ? `move up to “${up.name}”` : 'go back to your list';
  const ok = await confirmDialog({
    title: `Delete “${folder.name}”?`,
    message: `The folder goes. Its decks and folders ${where}.`,
    confirmLabel: 'Delete folder',
  });
  if (!ok) return;
  const moved = store.deleteFolder(folder.id);
  keepFolderOpen(folder.id, false);
  const what = [moved.decks && plural(moved.decks, 'deck'), moved.folders && plural(moved.folders, 'folder')].filter(Boolean).join(' and ');
  const many = moved.decks + moved.folders > 1;
  toast(`Deleted “${folder.name}”.${what ? ` ${what} ${up ? `moved to “${up.name}”` : `${many ? 'are' : 'is'} back in your list`}.` : ''}`);
  render();
}

/** Ask where a folder goes: the top level or another folder, never itself or one inside it. */
function openMoveFolderDialog(folder) {
  const inside = store.folderInside(folder.id);
  const here = store.folderParent(folder.id);
  const moveTo = (target) => {
    dialog.close();
    if (!store.moveFolder(folder.id, target?.id ?? null)) return;
    if (target) keepFolderOpen(target.id, true);
    toast(target ? `Moved “${folder.name}” to “${target.name}”` : `Moved “${folder.name}” to the top level`);
    render();
  };
  const choice = (label, target, depth) =>
    h(
      'button',
      {
        type: 'button',
        class: 'folder-choice',
        style: `--depth: ${Math.min(depth, 4)}`,
        disabled: (target?.id ?? null) === here,
        onclick: () => moveTo(target),
      },
      icon('folder'),
      h('span', null, label),
      (target?.id ?? null) === here && h('span', { class: 'folder-here' }, 'here'),
    );
  const dialog = modal(
    `Move “${folder.name}”`,
    h(
      'div',
      { class: 'folder-choices' },
      choice('Top level', null, 0),
      store.folderTree().filter(({ folder: f }) => !inside.has(f.id)).map(({ folder: f, depth }) => choice(f.name, f, depth + 1)),
    ),
    { narrow: true },
  );
}

// The decks being dragged on the home page (desktop only): the picked ones when a picked deck is
// dragged, otherwise just the one.
let draggedDecks = null;
// The folder being dragged on the home page (desktop only), by its heading.
let draggedFolder = null;

// Decks picked on the home page, by Ctrl/⌘-click or in Select mode, to move together. `anchor` is
// the last deck toggled, where a Shift-click range starts; `hash` is the page they were picked on.
const picking = { on: false, ids: new Set(), anchor: null, hash: '' };

function endPicking() {
  Object.assign(picking, { on: false, ids: new Set(), anchor: null });
}

/**
 * The shown decks in the order the home page lists them: folders first, each folder's inner
 * folders before its own decks, then loose decks. With `onScreen`, only decks whose folders
 * are all open, as a Shift-click range takes what can be seen.
 */
function pageOrder(onScreen = false) {
  const groups = store.homeGroups(store.decks());
  const open = openFolders();
  const walk = (nodes) => nodes.filter((n) => !onScreen || open.has(n.folder.id)).flatMap((n) => [...walk(n.folders), ...n.decks]);
  return [...walk(groups.folders), ...groups.loose].map((d) => d.id);
}

/** The picked decks still shown (a sync may have hidden or deleted some), in page order. */
const pickedIds = () => pageOrder().filter((id) => picking.ids.has(id));

/** Pick or unpick a deck; with `range`, pick every deck from the last one toggled to this one. */
function pickDeck(id, range) {
  if (!picking.on) Object.assign(picking, { on: true, hash: location.hash });
  if (range && picking.anchor) for (const other of pickRange(pageOrder(true), picking.anchor, id)) picking.ids.add(other);
  else if (picking.ids.has(id)) picking.ids.delete(id);
  else picking.ids.add(id);
  picking.anchor = id;
  render();
  // The page is drawn afresh: keep the keyboard on the deck just picked.
  app.querySelector(`.deck[data-deck="${CSS.escape(id)}"] .deck-main`)?.focus();
}

/** File the picked decks in `folderId` (null: out of their folders) and say so. */
function movePicked(folderId) {
  const moved = store.moveDecks(pickedIds(), folderId);
  endPicking();
  toastMoved(moved, folderId);
  render();
}

function toastMoved(count, folderId) {
  const folder = store.folders().find((f) => f.id === folderId);
  toast(folder ? `Moved ${plural(count, 'deck')} to ${folder.name}` : `Moved ${plural(count, 'deck')} out of their folders`);
}

/**
 * Make `el` take dragged decks and file them in `folderId` (null: take them out of their
 * folders). The loose list (null) also takes a dragged folder, to the top level; a folder's
 * heading takes one through `folderDropTarget`.
 */
function deckDropTarget(el, folderId) {
  const accepts = () =>
    draggedFolder
      ? folderId === null && store.folderParent(draggedFolder) !== null
      : draggedDecks?.some((id) => store.folderOf(store.deck(id)) !== folderId);
  el.addEventListener('dragover', (e) => {
    if (!accepts()) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', (e) => {
    if (!el.contains(e.relatedTarget)) el.classList.remove('drop-target');
  });
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop-target');
    if (!accepts()) return;
    e.preventDefault();
    if (draggedFolder) dropFolder(folderId);
    else dropDeck(folderId);
  });
  return el;
}

/**
 * Make a folder's heading take a dragged folder: near its top edge to go before this folder, near
 * its bottom edge to go after it, and in between to go inside it. Beside a folder means in the
 * same place as it, so a folder is also dragged out of a bigger one this way.
 */
function folderDropTarget(summary, folderId) {
  const wrap = () => summary.closest('.deck-folder-wrap');
  const spot = (e) => {
    if (!draggedFolder || store.folderInside(draggedFolder).has(folderId)) return null;
    const box = summary.getBoundingClientRect();
    const y = (e.clientY - box.top) / box.height;
    // One already inside this folder has nothing to gain from the middle.
    if (y > 0.3 && y < 0.7 && store.folderParent(draggedFolder) !== folderId) return 'inside';
    return y < 0.5 ? 'before' : 'after';
  };
  const mark = (where) => {
    summary.classList.toggle('drop-target', where === 'inside');
    wrap().classList.toggle('drop-before', where === 'before');
    wrap().classList.toggle('drop-after', where === 'after');
  };
  summary.addEventListener('dragover', (e) => {
    if (!draggedFolder) return;
    const where = spot(e);
    mark(where);
    if (!where) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  summary.addEventListener('dragleave', (e) => {
    if (draggedFolder && !summary.contains(e.relatedTarget)) mark(null);
  });
  summary.addEventListener('drop', (e) => {
    const where = spot(e);
    if (!where) return;
    e.preventDefault();
    mark(null);
    if (where === 'inside') return dropFolder(folderId);
    const id = draggedFolder;
    draggedFolder = null;
    document.body.classList.remove('dragging-deck');
    store.placeFolder(id, folderId, where === 'after');
    render();
  });
}

/** Move a folder one place up (`step` -1) or down (1) among those it sits with, from its menu. */
function shiftFolder(folder, step) {
  const beside = store.folderNeighbour(folder.id, step);
  if (!beside) return;
  store.placeFolder(folder.id, beside.id, step > 0);
  render();
  // The page is drawn again; the keyboard stays on this folder's menu.
  app.querySelector(`[data-folder="${CSS.escape(folder.id)}"] > .folder-menu summary`)?.focus();
}

/** Put the dragged folder inside `folderId` (null: at the top level). */
function dropFolder(folderId) {
  const id = draggedFolder;
  draggedFolder = null;
  document.body.classList.remove('dragging-deck');
  if (store.moveFolder(id, folderId) && folderId) keepFolderOpen(folderId, true);
  render();
}

/**
 * Put the dragged decks in `folderId`'s group (null: the loose list), filing them there if they
 * were elsewhere: just before or after `at.id`, or last when `at` is not given.
 */
function dropDeck(folderId, at) {
  const ids = draggedDecks;
  draggedDecks = null;
  document.body.classList.remove('dragging-deck');
  const moved = store.moveDecks(ids, folderId, at);
  if (picking.ids.has(ids[0]) && picking.on) {
    endPicking();
    toastMoved(moved, folderId);
  }
  render();
}

/** Whether a drag event's pointer is in the lower half of the element it is over. */
const lowerHalf = (e) => {
  const box = e.currentTarget.getBoundingClientRect();
  return e.clientY > box.top + box.height / 2;
};

/** One deck's row on the home page, shared by the loose list and each folder. */
function deckRow({ deck, c }) {
  const drags = !isPhone();
  const picked = picking.ids.has(deck.id);
  return h(
    'li',
    {
      class: `deck${picked ? ' picked' : ''}`,
      'data-deck': deck.id,
      // In Select mode a click anywhere on the row picks it, rather than opening the deck.
      onclick: (e) => {
        if (!picking.on) return;
        e.preventDefault();
        pickDeck(deck.id, e.shiftKey);
      },
      ...(drags && {
        draggable: 'true',
        ondragstart: (e) => {
          draggedDecks = picked ? pickedIds() : [deck.id];
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', deck.name);
          document.body.classList.add('dragging-deck');
        },
        ondragend: () => {
          draggedDecks = null;
          document.body.classList.remove('dragging-deck');
          for (const el of document.querySelectorAll('.drop-target')) el.classList.remove('drop-target');
          for (const el of document.querySelectorAll('.deck.drop-before, .deck.drop-after')) el.classList.remove('drop-before', 'drop-after');
        },
        // Another deck dropped on this row goes just above or below it, in this row's group.
        // The row takes the drop itself, so the loose list around it does not also file the deck.
        ondragover: (e) => {
          if (!draggedDecks || draggedDecks.includes(deck.id)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          const after = lowerHalf(e);
          // The line replaces the loose list's own outline, which a gap may have lit.
          e.currentTarget.parentElement.classList.remove('drop-target');
          e.currentTarget.classList.toggle('drop-before', !after);
          e.currentTarget.classList.toggle('drop-after', after);
        },
        ondragleave: (e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('drop-before', 'drop-after');
        },
        ondrop: (e) => {
          e.currentTarget.classList.remove('drop-before', 'drop-after');
          if (!draggedDecks) return;
          e.preventDefault();
          e.stopPropagation();
          if (draggedDecks.includes(deck.id)) {
            draggedDecks = null;
            document.body.classList.remove('dragging-deck');
            return;
          }
          dropDeck(store.folderOf(deck), { id: deck.id, after: lowerHalf(e) });
        },
      }),
    },
    picking.on && h('span', { class: 'deck-pick', 'aria-hidden': 'true' }, picked && icon('check')),
    h(
      'a',
      {
        class: 'deck-main',
        href: `#/deck/${deck.id}`,
        draggable: drags ? 'false' : null,
        // In Select mode the link picks rather than opens, so it says whether it is picked.
        role: picking.on ? 'checkbox' : null,
        'aria-checked': picking.on ? String(picked) : null,
        // Ctrl/⌘-click picks the deck instead of opening it, and starts Select mode.
        onclick: (e) => {
          if (picking.on || !(e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          e.stopPropagation();
          pickDeck(deck.id, false);
        },
      },
      h('span', { class: 'deck-name' }, deck.name),
      deckFrom(deck),
      h('span', { class: 'deck-meta wide-only' }, plural(c.cards, 'card') + (c.reserve ? ` · ${c.reserve.toLocaleString()} on reserve` : '') + (c.tomorrow.total ? ` · ${c.tomorrow.total.toLocaleString()} tomorrow` : '')),
      // A phone keeps the row to one short line; the reserve shows on the deck's own page.
      h('span', { class: 'deck-meta phone-only' }, plural(c.cards, 'card') + (c.tomorrow.total ? ` · ${c.tomorrow.total.toLocaleString()} tomorrow` : '')),
    ),
    // On a phone: today's total and a chevron, the whole row opening the deck.
    h(
      'a',
      { class: 'deck-due phone-only', href: `#/deck/${deck.id}`, tabindex: '-1', 'aria-hidden': 'true' },
      c.total ? [h('i', { class: 'dot' }), c.total.toLocaleString()] : c.cards ? h('span', { class: 'deck-done' }, 'Done') : '',
      icon('next'),
    ),
    countPills(c),
    h(
      'div',
      { class: 'deck-actions' },
      iconButton('hide', 'Hide deck', () => setDeckHidden(deck, true)),
      iconButton('edit', 'Deck settings', () => openDeckDialog(deck)),
      store.editable(deck.id) && iconButton('trash', 'Delete deck', () => removeDeck(deck), 'danger'),
      c.total
        ? h('a', { class: 'btn', href: `#/study/${deck.id}`, draggable: drags ? 'false' : null }, `Study ${c.total}`)
        : c.cards
          ? h('span', { class: 'caught-up' }, icon('check'), 'Caught up')
          : store.editable(deck.id)
            ? h('button', { class: 'btn', type: 'button', onclick: () => openCardDialog({ deckId: deck.id }) }, icon('plus'), 'Add cards')
            : h('span', { class: 'caught-up' }, 'No cards yet'),
    ),
  );
}

/**
 * A folder on the home page: a heading that opens and closes, with the folders inside it and
 * then its own decks' rows. `node` is one of `store.homeGroups`' folders; `rowOf` gives a deck's
 * row with its counts. The heading's figures add up every deck under it, at any depth.
 */
function folderSection(node, rowOf, open, depth = 0) {
  const { folder } = node;
  const rows = subtreeDecks(node).map(rowOf);
  const sum = (key) => rows.reduce((total, { c }) => total + c[key], 0);
  const due = sum('total');
  const label = folderLabel(folder.name, node.folders.length, rows.length);
  const line = totalsLine(folderTotals(rows.map((row) => row.c)));
  const summary = h(
    'summary',
    null,
    icon('next'),
    h(
      'span',
      { class: 'folder-title' },
      h('span', { class: 'folder-name' }, label),
      line && h('span', { class: 'deck-meta folder-meta' }, line),
    ),
    // On a phone the pills give way to today's total, as on the deck rows.
    rows.length > 0 && countPills({ new: sum('new'), learning: sum('learning'), review: sum('review') }),
    due > 0 && h('span', { class: 'folder-due phone-only' }, h('i', { class: 'dot' }), due.toLocaleString()),
  );
  if (!isPhone()) {
    deckDropTarget(summary, folder.id);
    folderDropTarget(summary, folder.id);
    // On a desktop the heading can be dragged onto or beside another folder, or out to the loose list.
    Object.assign(summary, {
      draggable: true,
      ondragstart: (e) => {
        draggedFolder = folder.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', folder.name);
        // Opens the empty loose list to take it, which a folder already at the top level has no use for.
        if (store.folderParent(folder.id)) document.body.classList.add('dragging-deck');
      },
      ondragend: () => {
        draggedFolder = null;
        document.body.classList.remove('dragging-deck');
        for (const el of document.querySelectorAll('.drop-target')) el.classList.remove('drop-target');
        for (const el of document.querySelectorAll('.deck-folder-wrap.drop-before, .deck-folder-wrap.drop-after')) el.classList.remove('drop-before', 'drop-after');
      },
    });
  }
  // What a closed folder holds is drawn only once it is opened: with many decks, that is most of the page.
  let drawn = open;
  const inside = () => [
    ...node.folders.map((inner) => folderSection(inner, rowOf, openFolders().has(inner.folder.id), depth + 1)),
    node.decks.length > 0 && h('ul', { class: 'deck-list', 'aria-label': folder.name }, node.decks.map((d) => deckRow(rowOf(d)))),
    !node.decks.length && !node.folders.length &&
      h('p', { class: 'folder-empty' }, isPhone() ? 'No decks yet. File one from its Deck settings.' : 'No decks yet. Drag one here, or file it from its Deck settings.'),
  ];
  const section = h(
    'details',
    {
      class: 'deck-folder',
      open,
      ontoggle: () => {
        if (section.open && !drawn) section.append(...inside().filter(Boolean));
        drawn ||= section.open;
        keepFolderOpen(folder.id, section.open);
      },
    },
    summary,
    open && inside(),
  );
  // The menu sits beside the folder, laid over the end of its heading, not inside the
  // <summary>: a button in a summary is nested interactive content.
  return h(
    'div',
    // Past four levels the indent stops growing, so deep folders never squeeze a phone.
    { class: `deck-folder-wrap${depth >= 4 ? ' deep' : ''}`, 'data-folder': folder.id },
    section,
    h(
      'span',
      { class: 'folder-menu' },
      menu(`Folder ${folder.name}`, [
        h(
          'button',
          {
            type: 'button',
            onclick: () =>
              openFolderDialog({
                parentId: folder.id,
                onsave: () => {
                  keepFolderOpen(folder.id, true);
                  render();
                },
              }),
          },
          icon('plus'),
          'New folder inside…',
        ),
        store.folderNeighbour(folder.id, -1) && h('button', { type: 'button', onclick: () => shiftFolder(folder, -1) }, icon('up'), 'Move up'),
        store.folderNeighbour(folder.id, 1) && h('button', { type: 'button', onclick: () => shiftFolder(folder, 1) }, icon('down'), 'Move down'),
        h('button', { type: 'button', onclick: () => openMoveFolderDialog(folder) }, icon('folder'), 'Move to…'),
        h('button', { type: 'button', onclick: () => openFolderDialog({ folder, onsave: render }) }, icon('edit'), 'Rename folder'),
        account?.role === 'admin' && h('button', { type: 'button', onclick: () => openGiveFolderDialog(folder) }, icon('share'), 'Give to…'),
        h('button', { type: 'button', class: 'danger', onclick: () => removeFolder(folder) }, icon('trash'), 'Delete folder'),
      ]),
    ),
  );
}

function pickMode() {
  Object.assign(picking, { on: true, hash: location.hash });
  render();
  app.querySelector('.pick-bar .btn')?.focus();
}

/** Leave Select mode, putting the keyboard back on the Select button. */
function leavePicking() {
  endPicking();
  render();
  app.querySelector('.select-decks')?.focus();
}

/** The bar over the deck list in Select mode: how many are picked, where to move them, and Done. */
function pickBar() {
  const count = pickedIds().length;
  const item = (label, folderId, depth = 0) =>
    h('button', { type: 'button', style: depth ? `padding-inline-start: ${10 + 14 * Math.min(depth, 4)}px` : null, onclick: () => movePicked(folderId) }, label);
  const move = h(
    'details',
    { class: 'menu pick-move' },
    h('summary', { class: 'btn primary' }, 'Move to folder'),
    h(
      'div',
      { class: 'menu-items', onclick: () => move.removeAttribute('open') },
      store.folderTree().map(({ folder, depth }) => item(folder.name, folder.id, depth)),
      item('No folder', null),
      h('button', { type: 'button', onclick: () => openFolderDialog({ onsave: (made) => movePicked(made.id) }) }, icon('plus'), 'New folder…'),
    ),
  );
  return h(
    'div',
    { class: 'pick-bar', role: 'region', 'aria-label': 'Picked decks' },
    h('span', { class: 'pick-count', 'aria-live': 'polite' }, count ? `${plural(count, 'deck')} picked` : 'Pick decks to move'),
    count > 0 && move,
    h('button', { class: 'btn', type: 'button', onclick: leavePicking }, 'Done'),
  );
}

function renderHome() {
  const now = Date.now();
  const decks = store.decks();
  const groups = store.homeGroups(decks);
  const withCounts = (list) => list.map((deck) => ({ deck, c: store.counts(deck.id, now) }));
  // Today's figures take every shown deck, whatever its folder, in the list's order.
  const all = withCounts(groups.shown);
  const counted = new Map(all.map((row) => [row.deck.id, row]));
  const rowsOf = (list) => list.map((d) => counted.get(d.id));
  const open = openFolders();
  const folderSections = groups.folders.map((node) => folderSection(node, (d) => counted.get(d.id), open.has(node.folder.id)));
  const loose = rowsOf(groups.loose);
  const hidden = groups.hidden;
  // With folders, the loose list is always drawn (if empty) so a deck can be dragged out to it.
  const looseList =
    (loose.length > 0 || (folderSections.length > 0 && !isPhone())) &&
    h('ul', { class: `deck-list loose ${folderSections.length ? 'with-folders' : ''}`, 'aria-label': 'Decks' }, loose.map(deckRow));
  if (looseList && folderSections.length && !isPhone()) deckDropTarget(looseList, null);

  const body = decks.length
    ? [
        todayPanel(all, now),
        reminderOffer(all, now),
        h(
          'div',
          { class: 'section-head' },
          h('h2', null, 'Decks'),
          h(
            'div',
            { class: 'actions' },
            h('button', { class: 'btn wide-only', type: 'button', title: 'Import decks from an Anki .apkg file', onclick: pickAnkiFile }, icon('upload'), 'Import from Anki'),
            !picking.on && h('button', { class: 'btn wide-only select-decks', type: 'button', title: 'Pick decks to move into a folder (or Ctrl/⌘-click a deck)', onclick: () => pickMode() }, icon('check'), 'Select'),
            h('button', { class: 'btn wide-only', type: 'button', onclick: newFolder }, icon('folder'), 'New folder'),
            h('button', { class: 'btn wide-only', type: 'button', onclick: () => openDeckDialog() }, icon('plus'), 'New deck'),
            menu(
              'New deck, folder or import',
              [
                h('button', { type: 'button', onclick: () => openDeckDialog() }, icon('plus'), 'New deck'),
                h('button', { type: 'button', onclick: newFolder }, icon('folder'), 'New folder'),
                h('button', { type: 'button', onclick: pickAnkiFile }, icon('upload'), 'Import from Anki'),
                h('button', { type: 'button', onclick: () => pickMode() }, icon('check'), 'Select decks'),
              ],
              'plus',
              'phone-only',
            ),
          ),
        ),
        picking.on && pickBar(),
        folderSections,
        looseList,
        hiddenSection(hidden, now),
      ]
    : h(
        'div',
        { class: 'empty' },
        h('h2', null, 'Create your first deck'),
        h('p', null, 'Decks group related cards. Add a few cards, then study a little every day. Dohrao schedules each review for you.'),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn primary', type: 'button', onclick: () => openDeckDialog() }, icon('plus'), 'New deck'),
          h('button', { class: 'btn', type: 'button', onclick: pickAnkiFile }, icon('upload'), 'Import from Anki'),
          h('button', { class: 'btn', type: 'button', onclick: loadSampleDeck }, 'Try a sample deck'),
        ),
      );

  app.replaceChildren(
    h(
      'div',
      { class: `page${picking.on ? ' picking' : ''}` },
      topbar(partOfDay(now)),
      !decks.length && h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Decks'), h('p', { class: 'sub' }, 'Nothing here yet'))),
      body,
    ),
  );
}

/** A deck's topic counts; a card whose topic no longer exists counts as Unsorted (see `effectiveTopic`). */
const topicTotals = (deck, now) => store.topicCounts(deck.id, now);

const countsText = (n) => [n.due && `${n.due.toLocaleString()} due`, n.fresh && `${n.fresh.toLocaleString()} new`].filter(Boolean).join(', ') || 'Nothing due';

/** Choose which topics to study. The choice is the user's own, so it is kept even on a deck the admin gave. */
function openTopicPicker(deck) {
  const now = Date.now();
  const totals = topicTotals(deck, now);
  const groups = deck.groups ?? [];
  const topics = deck.topics ?? [];
  const live = new Set(['unsorted', ...groups.map((g) => `g:${g.id}`), ...topics.map((t) => `t:${t.id}`)]);
  const picked = new Set((deck.studyFilter ?? []).filter((e) => live.has(e)));
  const sum = (ids) =>
    ids.reduce(
      (a, id) => {
        const n = totals.get(id);
        return n ? { due: a.due + n.due, fresh: a.fresh + n.fresh } : a;
      },
      { due: 0, fresh: 0 },
    );

  const boxes = new Map();
  const row = (entry, label, n, { nested = false } = {}) => {
    const box = h('input', {
      type: 'checkbox',
      checked: picked.has(entry),
      onchange: () => {
        if (box.checked) picked.add(entry);
        else picked.delete(entry);
        sync();
      },
    });
    boxes.set(entry, box);
    return h('label', { class: `pick-row${nested ? ' nested' : ''}` }, box, h('span', { class: 'pick-name' }, label), h('span', { class: 'pick-count' }, countsText(n)));
  };
  const everything = h('input', {
    type: 'checkbox',
    onchange: () => {
      picked.clear();
      sync();
    },
  });
  const sync = () => {
    everything.checked = picked.size === 0;
    for (const [entry, box] of boxes) {
      box.checked = picked.has(entry);
      // A ticked group already holds all its topics.
      if (entry.startsWith('t:')) {
        const t = topics.find((x) => `t:${x.id}` === entry);
        const inGroup = Boolean(t.groupId) && picked.has(`g:${t.groupId}`);
        box.disabled = inGroup;
        if (inGroup) box.checked = true;
      }
    }
  };

  const items = [h('label', { class: 'pick-row' }, everything, h('span', { class: 'pick-name' }, 'Everything'), h('span', { class: 'pick-count' }, countsText(sum([...totals.keys()]))))];
  for (const g of groups) {
    const own = topics.filter((t) => t.groupId === g.id);
    const inner = h('div', { class: 'pick-topics', hidden: true }, own.map((t) => row(`t:${t.id}`, t.name, sum([t.id]), { nested: true })));
    const toggle = h('button', {
      class: 'icon-btn pick-toggle',
      type: 'button',
      'aria-expanded': 'false',
      'aria-label': `Show the topics in ${g.name}`,
      onclick: () => {
        inner.hidden = !inner.hidden;
        toggle.setAttribute('aria-expanded', String(!inner.hidden));
      },
    }, icon('chevron'));
    items.push(h('div', { class: 'pick-group' }, h('div', { class: 'pick-head' }, row(`g:${g.id}`, g.name, sum(own.map((t) => t.id))), own.length > 0 && toggle), inner));
  }
  for (const t of topics.filter((x) => !groups.some((g) => g.id === x.groupId))) items.push(row(`t:${t.id}`, t.name, sum([t.id])));
  if (totals.has('')) items.push(row('unsorted', 'Unsorted', sum([''])));
  sync();

  const { newLeft } = store.counts(deck.id, now);
  const dialog = modal(
    'Study which topics',
    [
      h('p', { class: 'pick-note' }, `${plural(newLeft, 'new card')} left today for this deck.`),
      h('div', { class: 'pick-list' }, items),
      h(
        'div',
        { class: 'pick-actions' },
        h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
        h(
          'button',
          {
            class: 'btn primary',
            type: 'button',
            onclick: () => {
              store.updateDeck(deck.id, { studyFilter: [...picked] });
              dialog.close();
              render();
            },
          },
          'Save',
        ),
      ),
    ],
    { narrow: true },
  );
}

/**
 * The topic choices for a select: everything, each group, each topic, then Unsorted. Values are
 * filter entries. With `totals` each shows how many cards are on reserve; without, just the name.
 */
function topicOptions(deck, totals, everything = 'Everything') {
  const groups = deck.groups ?? [];
  const topics = deck.topics ?? [];
  const reserveOf = (ids) => ids.reduce((a, id) => a + (totals.get(id)?.reserve ?? 0), 0);
  const opt = (value, label, ids) => h('option', { value }, totals ? `${label} (${reserveOf(ids).toLocaleString()})` : label);
  const out = [opt('', everything, totals ? [...totals.keys()] : [])];
  for (const g of groups) out.push(opt(`g:${g.id}`, g.name, topics.filter((t) => t.groupId === g.id).map((t) => t.id)));
  for (const t of topics) {
    const group = groups.find((g) => g.id === t.groupId);
    out.push(opt(`t:${t.id}`, group ? `${group.name}: ${t.name}` : t.name, [t.id]));
  }
  if (!totals || totals.has('')) out.push(opt('unsorted', 'Unsorted', ['']));
  return out;
}

/** Options to put one card in one topic: Unsorted, then each topic (grouped). The value is a topic id, or '' for Unsorted. */
function topicChoices(deck, value) {
  const groups = deck?.groups ?? [];
  const topics = deck?.topics ?? [];
  const opt = (t) => h('option', { value: t.id, selected: t.id === value }, t.name);
  return [
    h('option', { value: '', selected: !value }, 'Unsorted'),
    groups.map((g) => {
      const own = topics.filter((t) => t.groupId === g.id);
      return own.length > 0 && h('optgroup', { label: g.name }, own.map(opt));
    }),
    topics.filter((t) => !groups.some((g) => g.id === t.groupId)).map(opt),
  ];
}

/** The topic a card sits in, if that topic still exists. */

/** Move ticked cards into a topic, or out of any topic. */
function openMoveToTopic(deck, ids) {
  const select = h('select', { 'aria-label': 'Topic' }, topicChoices(deck, ''));
  const dialog = modal(
    `Move ${plural(ids.length, 'card')} to a topic`,
    h(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          const moved = store.setCardsTopic(ids, select.value || null, Date.now());
          const where = select.value ? `“${select.selectedOptions[0].textContent}”` : 'Unsorted';
          dialog.close();
          toast(`${plural(moved, 'card')} moved to ${where}`);
          render();
        },
      },
      h('label', { class: 'field' }, h('span', null, 'Topic'), select),
      h('div', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Move')),
    ),
    { narrow: true },
  );
  select.focus();
}

/** Manage a deck's groups and topics. A deck given by the admin is shown but not changed. */
function openTopicsDialog(deck) {
  const editable = store.editable(deck.id);
  const box = h('div', { class: 'topics-edit' });
  const cardsIn = (topicId) => store.cardsIn(deck.id).filter((c) => c.topic === topicId).length;
  const nameInput = (value, label, save) => {
    const input = h('input', {
      type: 'text',
      value,
      required: true,
      maxlength: 80,
      'aria-label': label,
      onchange: () => {
        const name = input.value.trim();
        if (!name) input.value = value;
        else {
          value = name;
          input.value = name;
          save(name);
        }
      },
    });
    return input;
  };
  const groupSelect = (value, label, onchange) => {
    const select = h(
      'select',
      { 'aria-label': label, onchange: () => onchange(select.value || null) },
      h('option', { value: '', selected: !value }, 'No group'),
      (deck.groups ?? []).map((g) => h('option', { value: g.id, selected: g.id === value }, g.name)),
    );
    return select;
  };
  const removeTopic = async (t) => {
    const n = cardsIn(t.id);
    const ok = await confirmDialog({
      title: `Delete “${t.name}”?`,
      message: n ? `${plural(n, 'card')} in this topic will become Unsorted.` : 'No cards are in this topic.',
      confirmLabel: 'Delete topic',
    });
    if (!ok) return;
    store.deleteTopic(deck.id, t.id, Date.now());
    draw();
  };
  const removeGroup = async (g) => {
    const n = (deck.topics ?? []).filter((t) => t.groupId === g.id).length;
    const ok = await confirmDialog({
      title: `Delete the group “${g.name}”?`,
      message: n ? `Its ${plural(n, 'topic')} stay, with no group. No cards change.` : 'The group is empty.',
      confirmLabel: 'Delete group',
    });
    if (!ok) return;
    store.deleteGroup(deck.id, g.id, Date.now());
    draw();
  };
  const topicRow = (t) => {
    const n = cardsIn(t.id);
    if (!editable) return h('div', { class: 'topic-row' }, h('span', { class: 'topic-name' }, t.name), h('span', { class: 'pick-count' }, plural(n, 'card')));
    return h(
      'div',
      { class: 'topic-row' },
      nameInput(t.name, `Name of the topic ${t.name}`, (name) => store.renameTopic(deck.id, t.id, name, Date.now())),
      (deck.groups ?? []).length > 0 &&
        groupSelect(t.groupId, `Group of ${t.name}`, (groupId) => {
          store.moveTopic(deck.id, t.id, groupId, Date.now());
          draw();
        }),
      h('span', { class: 'pick-count' }, plural(n, 'card')),
      iconButton('trash', `Delete the topic ${t.name}`, () => removeTopic(t), 'danger'),
    );
  };
  const add = (placeholder, label, onadd, withGroup) => {
    const input = h('input', { type: 'text', required: true, maxlength: 80, placeholder, 'aria-label': label });
    const group = withGroup && (deck.groups ?? []).length > 0 ? groupSelect(null, 'Group for the new topic', () => {}) : null;
    return h(
      'form',
      {
        class: 'topic-row topic-add',
        onsubmit: (e) => {
          e.preventDefault();
          const name = input.value.trim();
          if (!name) return input.focus();
          onadd(name, group?.value || null);
          draw();
        },
      },
      input,
      group,
      h('button', { class: 'btn', type: 'submit' }, icon('plus'), 'Add'),
    );
  };

  const draw = () => {
    deck = store.deck(deck.id);
    const groups = deck.groups ?? [];
    const topics = deck.topics ?? [];
    const loose = topics.filter((t) => !groups.some((g) => g.id === t.groupId));
    const unsorted = store.cardsIn(deck.id).filter((c) => !effectiveTopic(deck, c)).length;
    fill(
      box,
      !editable && h('p', { class: 'pick-note' }, `${deck.from ? `${deck.from} sets` : 'The owner sets'} this deck's topics. You can see them here, but not change them.`),
      !topics.length && !groups.length && h('p', { class: 'pick-note' }, editable ? 'This deck has no topics yet. Add one below, then move cards into it.' : 'This deck has no topics.'),
      groups.map((g) =>
        h(
          'section',
          { class: 'topic-group' },
          h(
            'div',
            { class: 'topic-group-head' },
            editable ? nameInput(g.name, `Name of the group ${g.name}`, (name) => store.renameGroup(deck.id, g.id, name, Date.now())) : h('b', null, g.name),
            editable && iconButton('trash', `Delete the group ${g.name}`, () => removeGroup(g), 'danger'),
          ),
          topics.filter((t) => t.groupId === g.id).map(topicRow),
        ),
      ),
      loose.length > 0 && h('section', { class: 'topic-group' }, groups.length > 0 && h('div', { class: 'topic-group-head' }, h('b', null, 'No group')), loose.map(topicRow)),
      topics.length > 0 && h('p', { class: 'pick-note' }, `${plural(unsorted, 'card')} Unsorted.`),
      editable && [
        h('h3', { class: 'topics-sub' }, 'Add a topic'),
        add('Topic name', 'Name of the new topic', (name, groupId) => store.createTopic(deck.id, name, groupId, Date.now()), true),
        h('h3', { class: 'topics-sub' }, 'Add a group'),
        add('Group name', 'Name of the new group', (name) => store.createGroup(deck.id, name, Date.now()), false),
      ],
    );
  };
  draw();
  const dialog = modal('Topics', [box, h('div', { class: 'pick-actions' }, h('button', { class: 'btn primary', type: 'button', onclick: () => dialog.close() }, 'Done'))], { onclose: render });
}

/** A deck's reserve: how many cards are waiting, and the controls to pull some in or rearrange them. */
function reserveBar(deck, n) {
  const hasTopics = (deck.topics ?? []).length > 0;
  const topic = hasTopics && h('select', { class: 'reserve-topic', 'aria-label': 'Which topic to pull in from' }, topicOptions(deck, topicTotals(deck, Date.now())));
  const pull = (count) => {
    const pulled = store.pullFromReserve(deck.id, count, Date.now(), topic && topic.value ? [topic.value] : undefined);
    toast(`${plural(pulled, 'card')} pulled in as new ${pulled === 1 ? 'card' : 'cards'}`);
    render();
  };
  const amount = h('input', { type: 'number', required: true, min: 1, max: n, step: 1, value: Math.min(n, 10), 'aria-label': 'How many cards to pull in' });
  const reorder = () => {
    query = '';
    filters = { ...NO_FILTERS, groups: ['reserve'], sort: 'reserve' };
    deckTab = 'reserve';
    render();
  };
  // Shown as buttons on a wide screen, and folded into a menu on a phone.
  const more = [
    n > 1 && ['Pull all', hasTopics ? 'Pull all' : `Pull all ${n.toLocaleString()}`, null, () => pull(n), null],
    // Only a phone needs it: wider, the Reserve tab and the reserve column list the reserve in order already.
    n > 1 && isPhone() && ['Choose cards', 'Choose cards', 'check', reorder, 'List the reserve in the order it is pulled in, to tick cards to pull in or to rearrange it'],
    ['Import to reserve', 'Import to reserve', 'upload', () => pickImportFile(deck, true), 'Import cards from a CSV or Excel file straight into the reserve'],
  ].filter(Boolean);
  return h(
    'form',
    {
      class: 'reserve',
      onsubmit: (e) => {
        e.preventDefault();
        pull(Number(amount.value));
      },
    },
    icon('box'),
    h(
      'div',
      { class: 'reserve-text' },
      h('b', null, n ? `${plural(n, 'card')} on reserve` : 'Nothing on reserve'),
      h('span', null, n ? 'Kept out of study until you pull them in, the first in line first.' : 'Cards on reserve are kept out of study until you pull them in.'),
    ),
    n > 0 && [topic, amount, h('button', { class: 'btn primary', type: 'submit' }, 'Pull in')],
    more.map(([, label, glyph, onclick, title]) => h('button', { class: 'btn reserve-wide', type: 'button', title, onclick }, glyph && icon(glyph), label)),
    more.length > 0 && h('div', { class: 'reserve-narrow' }, menu('More for the reserve', more.map(([, label, glyph, onclick]) => h('button', { type: 'button', onclick }, icon(glyph ?? 'down'), label)))),
  );
}

/**
 * A deck's card list, in one of two views: 'cards' (the cards being studied) or 'reserve'
 * (the reserve, in the order it is pulled in). Lists
 * share the ticked cards, but each prunes and acts only on its own.
 *
 * `column` makes a reserve list the wide screen's reserve column: narrowed to `column.topics`,
 * each row numbered by its place in the queue with the cards Pull in would take tinted
 * (`column.preview()`), and the ticked cards' actions handed to `column.onDraw` for its foot.
 */
function cardList(deck, view, { filters, filtering, hasTopics, now, column = null }) {
  const cards = store.cardsIn(deck.id);
  const list = h('div', { class: 'deck-cards' });
  const shown = h('span', { class: 'count' });
  // Ids of the reserve cards being dragged to a new place.
  let dragged = null;
  // How many matching cards are drawn; a deck can hold thousands, and drawing them all is slow.
  let limit = CARD_PAGE;

  const drawList = (fresh = false) => {
    if (fresh) limit = CARD_PAGE;
    const q = query.trim();
    // A view narrows the list: the reserve, or everything else.
    const matches = store
      .findCards(deck.id, { text: q, ...tabFilters(filters, view), ...(column && { topics: column.topics }) }, now)
      .filter((card) => inTab(card, view));
    shown.textContent = q || filtering ? `${matches.length.toLocaleString()} of ${plural(cards.length, 'card')}` : plural(cards.length, 'card');
    // Only cards on screen stay ticked; ticks in another list's view are that list's to keep.
    // With one list on screen (the tabs), anything it does not show is unticked, as it always was;
    // beside another list, a list keeps that list's ticks.
    pruneTicks(selected, matches, isTabbedDeck() ? 'all' : view, store.card);
    const mine = new Set(ownTicks(selected, matches, view));
    // Deleting and filing need every ticked card to be the person's to change.
    const changeable = matches.every((card) => !mine.has(card.id) || store.cardEditable(card));
    const pick = (ids, on) => {
      for (const id of ids) on ? selected.add(id) : selected.delete(id);
      tickAnchor = null;
      drawList();
    };
    const tick = (id, on) => {
      tickAnchor = tickOne(selected, id, on);
      drawList();
    };
    // Shift-click ticks every card from the last one clicked; Ctrl/⌘-click ticks or unticks one.
    // Returns whether the click was one of these.
    const tickClick = (e, id) => {
      if (e.shiftKey) {
        tickAnchor = tickRange(selected, matches.slice(0, limit).map((card) => card.id), tickAnchor, id);
        drawList();
      } else if (e.ctrlKey || e.metaKey) tick(id);
      else return false;
      e.preventDefault();
      return true;
    };
    // In reserve order, the reserve cards shown can be moved: `line` is those, first to last.
    const line = view === 'reserve' ? matches.filter((card) => card.reserved) : [];
    const picked = line.filter((card) => selected.has(card.id));
    const waiting = line.filter((card) => !selected.has(card.id));
    const movable = picked.length > 0 && picked.length === mine.size;
    // Ticked cards not on reserve, which can be put back on it.
    const unreserved = matches.filter((card) => selected.has(card.id) && !card.reserved).map((card) => card.id);
    // Ticked cards on reserve, which can be pulled in.
    const reserved = matches.filter((card) => selected.has(card.id) && card.reserved).map((card) => card.id);
    const move = (ids, where) => {
      dragged = null;
      store.moveInReserve(deck.id, ids, where);
      drawList();
    };
    // One place up or down among the cards shown, which gathers the ticked cards together.
    const step = (down) => {
      const edge = line.indexOf(picked.at(down ? -1 : 0));
      const anchor = line[edge + (down ? 1 : -1)] ?? waiting.at(down ? -1 : 0);
      if (anchor) move([...mine], { [down ? 'after' : 'before']: anchor.id });
    };
    const toTop = () => {
      const first = store.reserveIn(deck.id).find((card) => !selected.has(card.id));
      if (first) move([...mine], { before: first.id });
    };
    const moveButton = (label, title, onclick, glyph) => h('button', { class: 'btn', type: 'button', title, onclick }, glyph && icon(glyph), label);
    column?.onDraw({ ticked: [...mine], movable: movable && line.length > 1, step, toTop, toBottom: () => move([...mine]), untick: () => pick([...mine], false) });
    if (!matches.length) {
      // The reserve column, with no search or filter, only comes up short when its topic has nothing on reserve.
      const message =
        q && !filtering ? `No cards match “${q}”.` : q ? `No cards match “${q}” with these filters.` : column && !filtering ? 'Nothing on reserve in this topic.' : 'No cards match these filters.';
      list.replaceChildren(h('div', { class: 'card-list' }, h('div', { class: 'list-empty' }, message)));
      return;
    }
    // In the reserve column: each card's place in the queue, and the ones Pull in would take.
    const preview = column?.preview();
    const lastNext = preview && [...preview.next].at(-1);
    list.replaceChildren(
      h(
        'div',
        { class: 'card-list' },
        h(
          'div',
          { class: 'select-bar' },
          h(
            'label',
            { class: 'pick' },
            h('input', {
              type: 'checkbox',
              checked: mine.size === matches.length,
              indeterminate: mine.size > 0 && mine.size < matches.length,
              onchange: (e) => pick(matches.map((card) => card.id), e.target.checked),
            }),
            // The reserve column's foot says how many are ticked; its top only offers to tick them all.
            mine.size && !column ? `${mine.size.toLocaleString()} selected` : matches.length === cards.length || column ? 'Select all' : `Select all ${matches.length.toLocaleString()} shown`,
          ),
          column
            ? line.length > 1 && !mine.size && h('span', { class: 'hint' }, 'Drag to reorder')
            : [
          line.length > 1 && !mine.size && h('span', { class: 'hint' }, 'Drag cards to reorder them, or tick several to move them together.'),
          // Only with the whole reserve in view, so nothing out of sight moves.
          line.length > 1 &&
            !mine.size &&
            line.length === store.reserveIn(deck.id).length &&
            moveButton('Reverse order', 'Turn the whole reserve around, so the last card is pulled in first', () => {
              store.reverseReserve(deck.id);
              drawList();
            }, 'swap'),
          movable &&
            line.length > 1 &&
            h(
              'div',
              { class: 'bulk-move' },
              moveButton('Up', 'Move up one place', () => step(false), 'up'),
              moveButton('Down', 'Move down one place', () => step(true), 'down'),
              moveButton('To top', 'Move to the front of the reserve, to be pulled in first', toTop),
              moveButton('To bottom', 'Move to the end of the reserve, to be pulled in last', () => move([...mine])),
            ),
          // On a phone these become a toolbar along the bottom: an icon over a short label each.
          mine.size > 0 &&
            h(
              'div',
              { class: 'bulk' },
              movable &&
                line.length > 1 &&
                menu(
                  'Move',
                  [
                    h('button', { type: 'button', onclick: () => step(false) }, icon('up'), 'Up one place'),
                    h('button', { type: 'button', onclick: () => step(true) }, icon('down'), 'Down one place'),
                    h('button', { type: 'button', onclick: toTop }, icon('up'), 'To the top'),
                    h('button', { type: 'button', onclick: () => move([...mine]) }, icon('down'), 'To the bottom'),
                  ],
                  'swap',
                  'phone-only bulk-menu',
                ),
            reserved.length > 0 &&
              h(
                'button',
                {
                  class: 'btn primary',
                  type: 'button',
                  title: 'Pull the ticked reserve cards in as new cards, in their reserve order',
                  onclick: () => {
                    const pulled = store.pullCards(reserved);
                    toast(`${plural(pulled, 'card')} pulled in as new ${pulled === 1 ? 'card' : 'cards'}`);
                    render();
                  },
                },
                icon('box'),
                reserved.length === mine.size ? 'Pull in' : `Pull in ${reserved.length.toLocaleString()}`,
              ),
            unreserved.length > 0 &&
              h(
                'button',
                { class: 'btn', type: 'button', title: 'Take the ticked cards out of study and put them back in their place on the reserve', 'data-short': 'To reserve', onclick: () => returnCardsToReserve(unreserved) },
                icon('box'),
                'Back to reserve',
              ),
            h(
              'button',
              { class: 'btn', type: 'button', title: 'Practise just the ticked cards; nothing is scheduled', 'data-short': 'Practise', onclick: () => practisePicked(deck, mine) },
              icon('play'),
              'Practise these',
            ),
            [
              changeable && hasTopics &&
                h('button', { class: 'btn', type: 'button', title: 'Put the ticked cards in a topic, or take them out of one', 'data-short': 'Topic', onclick: () => openMoveToTopic(deck, [...mine]) }, h('span', { class: 'phone-only' }, icon('check')), 'Move to topic…'),
              h(
                'button',
                { class: 'btn', type: 'button', title: 'Add a copy of each ticked card with its front and back swapped, on the reserve', 'data-short': 'Reversed', onclick: () => addReversedCards([...mine]) },
                icon('swap'),
                'Add reversed',
              ),
              changeable && h('button', { class: 'btn danger', type: 'button', 'data-short': 'Delete', onclick: () => removeCards([...mine]) }, icon('trash'), `Delete ${plural(mine.size, 'card')}`),
            ],
            ),
          mine.size > 0 && h('button', { class: 'btn ghost bulk-cancel', type: 'button', onclick: () => pick([...mine], false) }, 'Cancel'),
              ],
        ),
        matches.slice(0, limit).map((card) => {
          const status = cardStatus(card, now);
          const editable = store.cardEditable(card);
          const sortable = line.length > 1 && card.reserved;
          // Dropping on the lower half of a row puts the cards after it.
          const below = (e) => {
            const box = row.getBoundingClientRect();
            return e.clientY > box.top + box.height / 2;
          };
          const mark = (side) => {
            row.classList.toggle('drop-before', side === 'before');
            row.classList.toggle('drop-after', side === 'after');
          };
          const row = h(
            'div',
            {
              class: `card-row ${selected.has(card.id) ? 'selected' : ''} ${hasTopics && !column ? 'has-topic' : ''} ${preview?.next.has(card.id) ? 'next' : ''} ${card.id === lastNext ? 'next-last' : ''}`,
              onclick: (e) => tickClick(e, card.id) || openCardDialog({ card }),
              // A Shift-click would select the text in between as well.
              onmousedown: (e) => e.shiftKey && e.preventDefault(),
              // A phone reorders through the Move sheet: touch does not drag rows.
              ...(sortable && !isPhone() && {
                draggable: true,
                // Dragging a ticked card takes the other ticked cards along.
                ondragstart: (e) => {
                  dragged = selected.has(card.id) ? picked.map((c) => c.id) : [card.id];
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', card.front);
                },
                ondragover: (e) => {
                  if (!dragged || dragged.includes(card.id)) return;
                  e.preventDefault();
                  mark(below(e) ? 'after' : 'before');
                },
                ondragleave: () => mark(),
                ondrop: (e) => {
                  if (!dragged || dragged.includes(card.id)) return;
                  e.preventDefault();
                  move(dragged, { [below(e) ? 'after' : 'before']: card.id });
                },
                ondragend: () => {
                  dragged = null;
                },
              }),
            },
            h(
              'label',
              {
                class: 'pick',
                title: isPhone() ? null : 'Shift-click to select every card in between',
                onclick: (e) => {
                  e.stopPropagation();
                  tickClick(e, card.id);
                },
              },
              sortable && h('span', { class: 'grip', title: 'Drag to reorder' }, icon('grip')),
              h('input', { type: 'checkbox', 'aria-label': 'Select card', checked: selected.has(card.id), onchange: (e) => tick(card.id, e.target.checked) }),
            ),
            column && h('span', { class: 'place' }, preview.place.get(card.id)?.toLocaleString()),
            h(
              'div',
              { class: 'side' },
              rowSoundButton(card, deck, 'front'),
              h('div', { class: 'text' }, sideFace(card, deck, 'front'), card.mine && h('span', { class: 'mine-mark', title: `You added this card. It is not in ${deck.from}’s deck.` }, 'Yours')),
            ),
            h('div', { class: 'side back-side' }, rowSoundButton(card, deck, 'back'), h('div', { class: 'text back-text' }, sideFace(card, deck, 'back'))),
            !column && hasTopics && h('div', { class: 'topic-name' }, topicLabel(deck, card)),
            !column && statusMark(status, status.label, 'due'),
            !column &&
              h(
                'div',
                { class: 'row-actions', onclick: (e) => e.stopPropagation() },
                iconButton('edit', 'Edit card', () => openCardDialog({ card })),
                editable && iconButton('trash', 'Delete card', () => removeCard(card), 'danger'),
              ),
          );
          if (isPhone()) holdToTick(row, () => tick(card.id, true));
          return row;
        }),
        matches.length > limit &&
          h(
            'div',
            { class: 'list-more' },
            h(
              'button',
              {
                class: 'btn',
                type: 'button',
                onclick: () => {
                  limit += CARD_PAGE;
                  drawList();
                  list.querySelector('.list-more .btn')?.focus({ preventScroll: true });
                },
              },
              `Show ${Math.min(CARD_PAGE, matches.length - limit).toLocaleString()} more`,
            ),
            h('span', null, `${limit.toLocaleString()} of ${matches.length.toLocaleString()} shown`),
          ),
      ),
    );
  };
  return { el: list, count: shown, draw: drawList };
}

function renderDeck(deck) {
  const now = Date.now();
  // A given deck's own cards and topics are changed only by its owner; anyone can add cards of their own.
  const editable = store.editable(deck.id);
  const c = store.counts(deck.id, now, deck.studyFilter);
  const cards = store.cardsIn(deck.id);
  if (filtersDeck !== deck.id) {
    filters = { ...NO_FILTERS };
    filtersDeck = deck.id;
    selected = new Set();
    tickAnchor = null;
    // The reserve comes first, to pull cards in from, unless there is nothing on it.
    deckTab = c.reserve ? 'reserve' : 'cards';
    reserveTopic = '';
    pullAmount = null;
  }
  if (reserveTopic && !topicOptions(deck, null).some((o) => o.value === reserveTopic)) reserveTopic = '';
  const hasTopics = (deck.topics ?? []).length > 0;
  // A topic filter that no longer exists (deleted, or the deck changed) is dropped.
  if (filters.topics.length && !topicOptions(deck, null).some((o) => o.value === filters.topics[0])) filters = { ...filters, topics: [] };
  const filtering = Object.keys(NO_FILTERS).some((key) => key !== 'sort' && String(filters[key]) !== String(NO_FILTERS[key]));
  const setFilters = (patch) => {
    filters = { ...filters, ...patch };
    render();
  };

  const groupCounts = {};
  for (const card of cards) {
    const group = store.cardGroup(card, now);
    groupCounts[group] = (groupCounts[group] ?? 0) + 1;
  }
  const phone = isPhone();
  const tabbed = isTabbedDeck();
  // Beside the reserve column, the studying cards' filters leave out the reserve's chip and order.
  const groups = phone ? CARD_GROUPS : CARD_GROUPS.filter(([group]) => group !== 'reserve');
  const selects = phone ? FILTER_SELECTS : FILTER_SELECTS.map(([key, label, options]) => [key, label, key === 'sort' ? options.filter(([value]) => value !== 'reserve') : options]);
  const filterBar = [
    h(
      'div',
      { class: 'chips', role: 'group', 'aria-label': 'Show cards that are' },
      groups.map(([group, label]) => {
        const on = filters.groups.includes(group);
        return h(
          'button',
          {
            class: 'chip',
            type: 'button',
            'data-group': group,
            'aria-pressed': String(on),
            onclick: () => setFilters({ groups: on ? filters.groups.filter((g) => g !== group) : [...filters.groups, group] }),
          },
          label,
          h('b', null, (groupCounts[group] ?? 0).toLocaleString()),
        );
      }),
    ),
    h(
      'button',
      {
        class: 'btn filter-toggle',
        type: 'button',
        'aria-expanded': String(filtersOpen || filtering),
        onclick: () => {
          filtersOpen = !(filtersOpen || filtering);
          render();
        },
      },
      filtering ? 'Filters on' : 'Filter and sort',
    ),
    h(
      'div',
      { class: `filters ${filtersOpen || filtering ? 'open' : ''}` },
      selects.map(([key, label, options]) => {
        const select = h(
          'select',
          { onchange: () => setFilters({ [key]: select.value }) },
          options.map(([value, text]) => h('option', { value, selected: value === filters[key] }, text)),
        );
        return h('label', { class: key !== 'sort' && filters[key] !== NO_FILTERS[key] ? 'on' : '' }, h('span', null, label), select);
      }),
      hasTopics &&
        (() => {
          const select = h(
            'select',
            { onchange: () => setFilters({ topics: select.value ? [select.value] : [] }) },
            topicOptions(deck, null, 'All topics').map((o) => (o.value === (filters.topics[0] ?? '') ? Object.assign(o, { selected: true }) : o)),
          );
          return h('label', { class: filters.topics.length ? 'on' : '' }, h('span', null, 'Topic'), select);
        })(),
      filtering && h('button', { class: 'btn ghost', type: 'button', onclick: () => setFilters({ ...NO_FILTERS, sort: filters.sort }) }, icon('close'), 'Clear filters'),
    ),
  ];

  const options = { filters, filtering, hasTopics, now };
  // Up to 1099px one list fills the chosen tab; wider, the reserve and the studying cards sit side by side.
  const reserveCol = !tabbed && reserveColumn(deck, options);
  const lists = tabbed ? [cardList(deck, deckTab === 'reserve' ? 'reserve' : 'cards', options)] : [reserveCol.list, cardList(deck, 'cards', options)].filter(Boolean);
  if (tabbed) {
    lists[0].el.id = 'deck-cards';
    lists[0].el.setAttribute('role', 'tabpanel');
    lists[0].el.setAttribute('aria-labelledby', `deck-tab-${deckTab}`);
  }
  const studyList = !tabbed && lists.at(-1);

  const search = h('input', {
    type: 'search',
    placeholder: tabbed ? 'Search cards' : `Search all ${cards.length.toLocaleString()} cards`,
    value: query,
    'aria-label': 'Search cards',
    oninput: () => {
      query = search.value;
      for (const list of lists) list.draw(true);
    },
  });
  const searchBox = h('div', { class: 'search' }, icon('search'), search);
  // Beside the search on a wide screen: the filters open from one button.
  const filterButton = h(
    'button',
    {
      class: `btn filter-open ${filtering ? 'on' : ''}`,
      type: 'button',
      'aria-expanded': String(filtersOpen || filtering),
      onclick: () => {
        filtersOpen = !(filtersOpen || filtering);
        render();
      },
    },
    icon('sliders'),
    filtering ? 'Filters on' : 'Filter and sort',
  );
  // The chips and the dropdowns, shown together when the filters are open.
  const filterPanel = (filtersOpen || filtering) && h('div', { class: 'filter-panel' }, filterBar[0], filterBar[2]);

  let content;
  if (!cards.length) {
    content = h(
      'div',
      { class: 'empty' },
      h('h2', null, 'No cards yet'),
      h('p', null, editable ? 'Add a question on the front and its answer on the back, or import a list from an Excel file.' : `Cards appear here when ${deck.from} adds them. You can also add your own, which go in your copy only.`),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => openCardDialog({ deckId: deck.id }) }, icon('plus'), 'Add card'),
        h('button', { class: 'btn', type: 'button', onclick: () => pickImportFile(deck) }, icon('upload'), 'Import from Excel'),
      ),
    );
  } else if (phone) {
    content = [
      reserveBar(deck, c.reserve),
      h(
        'div',
        { class: 'toolbar' },
        searchBox,
        lists[0].count,
        // On a phone the filters open from a button beside the search.
        h(
          'button',
          {
            class: `icon-btn filter-icon phone-only ${filtering ? 'on' : ''}`,
            type: 'button',
            title: 'Filter and sort',
            'aria-label': 'Filter and sort',
            'aria-expanded': String(filtersOpen || filtering),
            onclick: () => {
              filtersOpen = !(filtersOpen || filtering);
              render();
            },
          },
          icon('sliders'),
        ),
      ),
      filterBar,
      lists[0].el,
    ];
  } else if (tabbed) {
    // A tablet or a narrow window: the phone's tabs, each drawing only what it needs.
    content =
      deckTab === 'topics'
        ? null
        : deckTab === 'reserve'
          ? [reserveBar(deck, c.reserve), h('div', { class: 'toolbar' }, searchBox), lists[0].el]
          : [h('div', { class: 'toolbar' }, searchBox, filterButton), filterPanel, lists[0].el];
  } else {
    content = h(
      'div',
      { class: 'deck-columns' },
      reserveCol.el,
      h(
        'section',
        { class: 'deck-studying', 'aria-label': 'Studying' },
        h('div', { class: 'column-head' }, h('h2', null, 'Studying'), h('span', null, plural(cards.length - c.reserve, 'card'))),
        h('div', { class: 'toolbar' }, searchBox, filterButton),
        filterPanel,
        studyList.el,
      ),
    );
  }
  if (cards.length) for (const list of lists) list.draw();

  const status = !phone && sortStatus(deck);
  app.replaceChildren(
    h(
      'div',
      { class: `page screen-drill${tabbed ? '' : ' deck-page'}`, 'data-tab': deckTab },
      topbar(),
      h('a', { class: 'back', href: '#/' }, icon('back'), 'All decks'),
      h(
        'div',
        { class: 'page-head', style: 'margin-top: 14px' },
        h(
          'div',
          null,
          h('h1', null, deck.name),
          deckFrom(deck),
          phone
            ? [countPills(c), h('div', { class: 'deck-meta tomorrow' }, tomorrowText(c), ' ', h('a', { href: `#/upcoming/${deck.id}` }, 'See the days ahead'))]
            : h('div', { class: 'deck-line' }, countPills(c), c.tomorrow.total > 0 && h('span', { class: 'deck-meta' }, `${c.tomorrow.total.toLocaleString()} tomorrow`)),
        ),
        h(
          'div',
          { class: 'actions' },
          h('button', { class: 'btn wide-only', type: 'button', onclick: () => openCardDialog({ deckId: deck.id }) }, icon('plus'), 'Add card'),
          menu('More for this deck', [
            h('a', { href: `#/upcoming/${deck.id}` }, icon('calendar'), 'Upcoming cards'),
            h('a', { href: `#/stats/${deck.id}` }, icon('chart'), 'Statistics'),
            h('button', { type: 'button', title: 'Import cards from an Excel or CSV file', onclick: () => pickImportFile(deck) }, icon('upload'), 'Import from Excel'),
            cards.length > 0 && h('button', { type: 'button', title: 'Save this deck as an Anki .apkg file, with its topics as tags', onclick: () => exportAnki(deck) }, icon('download'), 'Export to Anki (.apkg)'),
            cards.length > 0 && h('button', { type: 'button', title: 'Save this deck as a CSV file, with its topics as tags', onclick: () => exportCsv(deck) }, icon('download'), 'Export to CSV'),
            (hasTopics || editable) && h('button', { type: 'button', title: 'See the deck\'s groups and topics', onclick: () => openTopicsDialog(deck) }, icon('check'), 'Topics…'),
            !phone && sortAction(deck),
            h('button', { type: 'button', onclick: () => openDeckDialog(deck) }, icon('edit'), 'Deck settings'),
            editable && h('button', { type: 'button', class: 'danger', onclick: () => removeDeck(deck) }, icon('trash'), 'Delete deck'),
          ]),
          hasTopics && h('button', { class: 'btn topic-pick wide-only', type: 'button', title: 'Choose which topics to study', onclick: () => openTopicPicker(deck) }, h('span', null, filterLabel(deck, deck.studyFilter)), icon('chevron')),
          canPractise(deck) && practiceLink(deck, 'btn wide-only'),
          c.total > 0
            ? h('a', { class: 'btn primary wide-only', href: `#/study/${deck.id}` }, icon('play'), `Study ${c.total}`)
            : h('button', { class: 'btn primary wide-only', type: 'button', disabled: true }, 'Nothing due'),
        ),
      ),
      cards.length > 0 && tabbed && deckTabs(deck, c, cards, editable || hasTopics),
      phone ? sortBar(deck) : status,
      audioLine(deck),
      cards.length > 0 && tabbed && deckTab === 'topics' && topicsTab(deck, editable),
      content,
      deckDock(deck, c),
    ),
  );
}

/**
 * On a wide screen, the reserve's own column: every reserve card in the order it is pulled in,
 * with Pull in at its foot and the cards it would take tinted. Returns the column and its list
 * (null when the reserve is empty).
 */
function reserveColumn(deck, options) {
  const hasTopics = (deck.topics ?? []).length > 0;
  const topics = reserveTopic ? [reserveTopic] : [];
  // What Pull in takes from, asked afresh each time: dragging a card changes the order.
  const queue = () => store.findCards(deck.id, { groups: ['reserve'], topics, sort: 'reserve' }, Date.now());
  const total = store.reserveIn(deck.id).length;
  const amount = (n = queue().length) => clampAmount(pullAmount ?? 10, n);
  const topicName = reserveTopic && topicOptions(deck, null).find((o) => o.value === reserveTopic)?.textContent;
  const pulledToast = (pulled) => toast(`${plural(pulled, 'card')} pulled in as new ${pulled === 1 ? 'card' : 'cards'}`);
  const pullNext = (n) => {
    // Pulled cards leave the reserve: none of them stays ticked in the studying list.
    for (const id of [...selected]) if (store.card(id)?.reserved) selected.delete(id);
    pulledToast(store.pullFromReserve(deck.id, n, Date.now(), topics.length ? topics : undefined));
    render();
  };

  const waiting = queue().length;
  const more = [
    waiting > 1 && h('button', { type: 'button', onclick: () => pullNext(Infinity) }, icon('box'), pullAllLabel(waiting, topicName)),
    total > 1 &&
      h(
        'button',
        {
          type: 'button',
          title: 'Turn the whole reserve around, so the last card is pulled in first',
          onclick: () => {
            store.reverseReserve(deck.id);
            render();
          },
        },
        icon('swap'),
        'Reverse order',
      ),
    h('button', { type: 'button', title: 'Import cards from a CSV or Excel file straight into the reserve', onclick: () => pickImportFile(deck, true) }, icon('upload'), 'Import to reserve'),
  ].filter(Boolean);
  const head = h(
    'div',
    { class: 'column-head' },
    h('h2', null, 'Reserve'),
    h('span', null, `${total.toLocaleString()} · pulled in from the top`),
    more.length > 0 && menu('More for the reserve', more),
  );

  if (!total) {
    return {
      list: null,
      el: h(
        'section',
        { class: 'deck-reserve', 'aria-label': 'Reserve' },
        head,
        h(
          'div',
          { class: 'reserve-box reserve-empty' },
          h('b', null, 'Nothing on reserve'),
          h('p', null, 'Cards on reserve are kept out of study until you pull them in.'),
          h('button', { class: 'btn', type: 'button', onclick: () => pickImportFile(deck, true) }, icon('upload'), 'Import to reserve'),
        ),
      ),
    };
  }

  // The foot with nothing ticked: the topic, how many, and Pull in. Built once, so typing in the
  // number keeps its focus while the tint follows it.
  const topicSelect =
    hasTopics &&
    h(
      'select',
      {
        class: 'reserve-topic',
        'aria-label': 'Which topic to pull in from',
        onchange: (e) => {
          reserveTopic = e.target.value;
          render();
        },
      },
      topicOptions(deck, topicTotals(deck, Date.now())).map((o) => Object.assign(o, { selected: o.value === reserveTopic })),
    );
  const amountBox = h('input', {
    type: 'number',
    min: 1,
    max: waiting,
    step: 1,
    value: amount(waiting),
    'aria-label': 'How many cards to pull in',
    oninput: () => {
      pullAmount = amountBox.value === '' ? null : Number(amountBox.value);
      list.draw();
    },
    onchange: () => {
      amountBox.value = amount();
    },
  });
  const pullButton = h('button', { class: 'btn primary', type: 'submit' });
  const plain = h(
    'form',
    {
      class: 'reserve-pull',
      onsubmit: (e) => {
        e.preventDefault();
        pullNext(amount());
      },
    },
    topicSelect,
    // An empty topic is told in the list above, so the foot says nothing more.
    waiting > 0 && h('div', { class: 'foot-row' }, amountBox, pullButton),
  );

  const foot = h('div', { class: 'reserve-foot' });
  const drawFoot = ({ ticked, movable, step, toTop, toBottom, untick }) => {
    if (!ticked.length) {
      pullButton.textContent = `Pull in the next ${amount().toLocaleString()}`;
      if (foot.firstChild !== plain) foot.replaceChildren(plain);
      return;
    }
    const moveButton = (label, title, onclick, glyph) => h('button', { class: 'btn', type: 'button', title, onclick }, glyph && icon(glyph), label);
    const changeable = ticked.every((id) => store.cardEditable(store.card(id)));
    foot.replaceChildren(
      h('div', { class: 'foot-row' }, h('b', null, `${ticked.length.toLocaleString()} selected`), h('button', { class: 'btn ghost', type: 'button', onclick: untick }, 'Cancel')),
      h(
        'div',
        { class: 'foot-row wrap' },
        h(
          'button',
          {
            class: 'btn primary',
            type: 'button',
            title: 'Pull the ticked reserve cards in as new cards, in their reserve order',
            onclick: () => {
              for (const id of ticked) selected.delete(id);
              pulledToast(store.pullCards(ticked));
              render();
            },
          },
          icon('box'),
          `Pull in ${ticked.length.toLocaleString()}`,
        ),
        movable && [
          moveButton('Up', 'Move up one place', () => step(false), 'up'),
          moveButton('Down', 'Move down one place', () => step(true), 'down'),
          moveButton('To top', 'Move to the front of the reserve, to be pulled in first', toTop),
          moveButton('To bottom', 'Move to the end of the reserve, to be pulled in last', toBottom),
        ],
        h('button', { class: 'btn', type: 'button', title: 'Practise just the ticked cards; nothing is scheduled', onclick: () => practisePicked(deck, ticked) }, icon('play'), 'Practise these'),
        [
          changeable && hasTopics && h('button', { class: 'btn', type: 'button', title: 'Put the ticked cards in a topic, or take them out of one', onclick: () => openMoveToTopic(deck, ticked) }, 'Move to topic…'),
          h('button', { class: 'btn', type: 'button', title: 'Add a copy of each ticked card with its front and back swapped, on the reserve', onclick: () => addReversedCards(ticked) }, icon('swap'), 'Add reversed'),
          changeable && h('button', { class: 'btn danger', type: 'button', onclick: () => removeCards(ticked) }, icon('trash'), 'Delete'),
        ],
      ),
    );
  };

  const list = cardList(deck, 'reserve', { ...options, column: { topics, preview: () => pullPreview(queue(), amount()), onDraw: drawFoot } });
  return { list, el: h('section', { class: 'deck-reserve', 'aria-label': 'Reserve' }, head, h('div', { class: 'reserve-box' }, list.el, foot)) };
}

/**
 * On a phone, holding a finger on a card row ticks it; moving the finger first (to scroll)
 * cancels, and the tap that ends a hold does not also open the card.
 */
function holdToTick(row, tick) {
  let timer = null;
  let start = null;
  const cancel = () => clearTimeout(timer);
  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => {
      heldAt = Date.now();
      navigator.vibrate?.(10);
      tick();
    }, 450);
  });
  row.addEventListener('pointermove', (e) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) cancel();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) row.addEventListener(type, cancel);
}
// When a hold last ticked a row. Ticking redraws the list, so the tap that ends the hold lands
// on a new row: any click just after a hold is swallowed, wherever it lands.
let heldAt = 0;
document.addEventListener(
  'click',
  (e) => {
    if (Date.now() - heldAt > 700) return;
    heldAt = 0;
    e.stopPropagation();
    e.preventDefault();
  },
  true,
);
document.addEventListener('contextmenu', (e) => Date.now() - heldAt < 700 && e.preventDefault());

/** On a phone: the deck's tabs, Reserve, Cards and (when there is anything to show) Topics. */
function deckTabs(deck, c, cards, withTopics) {
  const tabs = [
    ['reserve', 'Reserve', c.reserve],
    ['cards', 'Cards', cards.length - c.reserve],
    withTopics && ['topics', 'Topics', null],
  ].filter(Boolean);
  if (!withTopics && deckTab === 'topics') deckTab = 'cards';
  const choose = (key, focus) => {
    deckTab = key;
    render();
    if (focus) document.getElementById(`deck-tab-${key}`)?.focus();
  };
  // Arrow keys, Home and End move between the tabs, as in any tab list.
  const onkeydown = (e) => {
    const keys = tabs.map(([key]) => key);
    const at = keys.indexOf(deckTab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: keys.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    choose(keys[(to + keys.length) % keys.length], true);
  };
  return h(
    'div',
    { class: 'deck-tabs', role: 'tablist', 'aria-label': 'Show', onkeydown },
    tabs.map(([key, label, n]) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `deck-tab-${key}`,
          'aria-controls': key === 'topics' ? 'deck-topics' : 'deck-cards',
          'aria-selected': String(deckTab === key),
          tabindex: deckTab === key ? '0' : '-1',
          onclick: () => choose(key, false),
        },
        label,
        n !== null && h('b', null, n.toLocaleString()),
      ),
    ),
  );
}

/** On a phone, the Topics tab: what to study, managing topics, and each topic, which filters the cards. */
function topicsTab(deck, editable) {
  const now = Date.now();
  const hasTopics = (deck.topics ?? []).length > 0;
  const rows = hasTopics
    ? topicOptions(deck, null)
        .slice(1)
        .map((o) => ({ value: o.value, name: o.textContent, n: store.findCards(deck.id, { topics: [o.value] }, now).length }))
    : [];
  return h(
    'section',
    { class: 'deck-topics', id: 'deck-topics', role: 'tabpanel', 'aria-labelledby': 'deck-tab-topics' },
    h(
      'div',
      { class: 'deck-topics-actions' },
      hasTopics && h('button', { class: 'btn', type: 'button', onclick: () => openTopicPicker(deck) }, icon('play'), 'Choose what to study'),
      h('button', { class: 'btn', type: 'button', onclick: () => openTopicsDialog(deck) }, icon('check'), editable ? 'Manage topics…' : 'Topics…'),
    ),
    rows.length > 0 &&
      h(
        'ul',
        { class: 'deck-topic-list' },
        rows.map(({ value, name, n }) =>
          h(
            'li',
            null,
            h(
              'button',
              {
                type: 'button',
                onclick: () => {
                  filters = { ...filters, topics: [value] };
                  deckTab = 'cards';
                  render();
                },
              },
              h('span', null, name),
              h('b', null, n.toLocaleString()),
              icon('next'),
            ),
          ),
        ),
      ),
  );
}

/** On a phone: Add card and Study, docked at the bottom, with what Study will study above them. */
function deckDock(deck, c) {
  const topics = (deck.topics ?? []).length > 0;
  return h(
    'div',
    { class: 'dock deck-dock phone-only' },
    topics && h('button', { class: 'dock-topic', type: 'button', onclick: () => openTopicPicker(deck) }, `Studying: ${filterLabel(deck, deck.studyFilter)}`, icon('next')),
    h(
      'div',
      { class: 'dock-row' },
      h('button', { class: 'btn dock-add', type: 'button', title: 'Add card', 'aria-label': 'Add card', onclick: () => openCardDialog({ deckId: deck.id }) }, icon('plus')),
      canPractise(deck) && practiceLink(deck, 'btn lg'),
      c.total > 0
        ? h('a', { class: 'btn primary lg', href: `#/study/${deck.id}` }, icon('play'), `Study ${c.total.toLocaleString()}`)
        : h('button', { class: 'btn primary lg', type: 'button', disabled: true }, 'Nothing due'),
    ),
  );
}

const RATINGS = [
  { rating: Rating.Again, label: 'Again', kind: 'again' },
  { rating: Rating.Hard, label: 'Hard', kind: 'hard' },
  { rating: Rating.Good, label: 'Good', kind: 'good' },
  { rating: Rating.Easy, label: 'Easy', kind: 'easy' },
];

// Where each answer would send the card, on a logarithmic time line from a minute to a year.
const RULER_TICKS = [
  ['1m', MINUTE],
  ['1h', 60 * MINUTE],
  ['1d', DAY],
  ['1w', 7 * DAY],
  ['1mo', 30 * DAY],
  ['1y', 365 * DAY],
];
const rulerAt = (ms) => {
  const span = Math.log(365 * DAY / MINUTE);
  return Math.min(1, Math.max(0, Math.log(Math.max(ms, MINUTE) / MINUTE) / span)) * 100;
};

// Marks closer than this (in % of the ruler) are pushed apart, so each stays readable on a phone.
const RULER_GAP = 4;

function intervalRuler(options, now) {
  const at = RATINGS.map(({ rating }) => rulerAt(options[rating].due - now));
  for (let i = 1; i < at.length; i++) at[i] = Math.max(at[i], at[i - 1] + RULER_GAP);
  for (let i = at.length - 1; i >= 0; i--) at[i] = Math.min(at[i], 100 - RULER_GAP * (at.length - 1 - i));
  return h(
    'div',
    { class: 'ruler', 'aria-hidden': 'true' },
    h(
      'div',
      { class: 'ruler-line' },
      RATINGS.map(({ rating, kind }, i) => h('i', { class: `mark ${kind}`, style: `left: ${at[i]}%; --i: ${i}`, 'data-n': String(rating) })),
    ),
    h('div', { class: 'ruler-ticks' }, RULER_TICKS.map(([label, ms]) => h('span', { style: `left: ${rulerAt(ms)}%` }, label))),
  );
}

// Sessions up to this many cards show a segment per card in the progress bar.
const MAX_SEGMENTS = 24;

/** How far through a session: one segment per card when short, a single bar when long. */
function sessionBar(done, total, word = 'done') {
  const label = `${done} of ${total} cards ${word}`;
  return total > 1 && total <= MAX_SEGMENTS
    ? h('div', { class: 'progress segments', role: 'img', 'aria-label': label }, Array.from({ length: total }, (_, i) => h('i', { class: i < done ? 'done' : '' })))
    : h('div', { class: 'progress', role: 'img', 'aria-label': label }, h('div', { style: `width: ${total ? (done / total) * 100 : 100}%` }));
}

/** A side that is a word or a short phrase, plain text on one line, which the card sets larger. */
const isShort = (text) => text.length <= 28 && !/\n|\\[([]|\[image:/.test(text);

/** Whether a side, with any Urdu it shows, is short enough for the large type. */
function isShortSide(card, deck, side) {
  const shown = urduShown(card, deck, side);
  return shown ? [shown.english, shown.urdu].every((text) => text == null || isShort(text)) : isShort(card[side]);
}

function currentStudyCard(deckId, now) {
  const deck = store.deck(deckId);
  let card = session.cardId && store.card(session.cardId);
  if (!card || card.deckId !== deckId || card.reserved || !inFilter(card, resolveFilter(deck, deck.studyFilter), deck)) {
    card = store.nextCard(deckId, now, deck.studyFilter);
    session.cardId = card?.id ?? null;
    session.revealed = false;
    session.typed = '';
    session.correct = null;
    session.shownAt = Date.now(); // the answer's time, for the review log, counts from here
    if (card) clock.start(cardWords(card, false));
  }
  return card;
}

// Active study time: counted only while a card is on screen, in view, and someone is at work.
const clock = createStudyClock();
const cardWords = (card, revealed) => wordCount(card.front) + (revealed ? wordCount(card.back) : 0);
// Read straight from the address, as this runs on every pointer move.
const studying = () =>
  isStudying({ view: location.hash.split('/')[1] ?? '', hidden: document.hidden, focused: document.hasFocus(), dialogOpen: !!document.querySelector('dialog[open]') });
const markInput = () => (studying() ? clock.input() : clock.pause());
for (const type of ['pointerdown', 'keydown', 'wheel', 'scroll', 'touchstart', 'focus']) {
  window.addEventListener(type, markInput, { passive: true, capture: true });
}
// A moving pointer fires many times a second; a quarter-second's gap costs the clock nothing.
let lastMove = 0;
window.addEventListener(
  'pointermove',
  (e) => {
    if (e.timeStamp - lastMove < 250) return;
    lastMove = e.timeStamp;
    markInput();
  },
  { passive: true, capture: true },
);
window.addEventListener('blur', () => clock.pause());

// How many times the answer has been shown on this device; a phone's "tap anywhere" hint
// goes away after the first few.
const HINT_KEY = 'dohrao.revealHints';
const REVEAL_HINTS = 5;
function revealCount() {
  try {
    return Number(localStorage.getItem(HINT_KEY)) || 0;
  } catch {
    return REVEAL_HINTS;
  }
}

function countReveal() {
  const shown = revealCount();
  if (shown < REVEAL_HINTS) {
    try {
      localStorage.setItem(HINT_KEY, String(shown + 1));
    } catch {}
  }
}

function reveal() {
  session.revealed = true;
  clock.input();
  countReveal();
  render();
}

/** What a card on a writing deck asks to be typed, or null when it is studied by flipping. */
const typedAnswer = (card, deck) => (isWritingDeck(deck) ? expectedAnswer(card, deck) : null);

/** Mark what was typed and show the answer. */
function check(expected) {
  session.correct = checkAnswer(session.typed, expected);
  reveal();
}

function rate(rating) {
  if (!session.cardId || !session.revealed || !allowedRatings(session.correct).includes(rating)) return;
  const count = session.undo.countAnswer(session.cardId);
  const now = Date.now();
  const duration = session.shownAt ? now - session.shownAt : null;
  const active = clock.take(now);
  session.undo.record(store.answerCard(session.cardId, rating, now, { count, duration, active }));
  session.cardId = null;
  session.done++;
  render();
}

/** Take back the last answer of this session and show that card again, its answer revealed. */
function undoAnswer() {
  // A card deleted since it was answered cannot come back; undo goes further back instead.
  const copy = session.undo.undo(store.restoreCard);
  if (copy) {
    const back = store.card(copy.id);
    // A typed card comes back to an empty answer box, to be answered again.
    const typed = back && typedAnswer(back, store.deck(back.deckId)) !== null;
    Object.assign(session, { cardId: copy.id, revealed: !typed, typed: '', correct: null, done: Math.max(0, session.done - 1), shownAt: Date.now() });
    if (back) clock.start(cardWords(back, !typed));
    stopSpeaking();
  }
  render();
}

/**
 * On a phone, swipe the shown answer to rate it: right Good, left Again, up Easy, down Hard.
 * The card follows the finger; past the threshold a stamp shows the answer and when the card
 * would come back, and letting go there rates it. Short of it the card springs back.
 */
function attachSwipe(card, options, now, allowed = allowedRatings(null)) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const scrollsX = (el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible';
  // A card long enough to scroll keeps up and down for scrolling. Its length can change after
  // it is drawn (an image loading), so this is checked again whenever its content resizes, and
  // once more as each drag starts.
  const fits = () => card.scrollHeight <= card.clientHeight + 1;
  let verticalAllowed = true;
  const measure = () => {
    verticalAllowed = fits();
    card.style.touchAction = verticalAllowed ? 'none' : 'pan-y';
  };
  measure();
  const resized = new ResizeObserver(() => (card.isConnected ? measure() : resized.disconnect()));
  for (const child of card.children) resized.observe(child);
  for (const img of card.querySelectorAll('img')) img.addEventListener('load', measure);
  // The stamp sits on the screen above the card, so it shows however far the card is scrolled.
  const stamp = h('div', { class: 'swipe-stamp', 'aria-hidden': 'true' });
  card.after(stamp);
  const marks = [...app.querySelectorAll('.ruler .mark')];
  let start = null;

  const show = (dx, dy) => {
    const box = { dx, dy, width: card.clientWidth, height: card.clientHeight, verticalAllowed };
    const swiped = classifySwipe(box);
    const rating = allowed.includes(swiped) ? swiped : null;
    const leaning = swipeLeaning(box);
    if (!reduce) {
      card.style.setProperty('--swipe-x', `${dx}px`);
      card.style.setProperty('--swipe-y', `${verticalAllowed ? dy : 0}px`);
      card.style.setProperty('--swipe-rot', `${Math.max(-8, Math.min(8, dx / 20))}deg`);
    }
    const r = RATINGS.find((x) => x.rating === rating);
    stamp.className = `swipe-stamp ${r ? `on ${r.kind}` : ''}`;
    stamp.textContent = r ? `${r.label.toUpperCase()} · ${options[rating].state === State.Review ? '' : '<'}${formatInterval(options[rating].due - now)}` : '';
    marks.forEach((mark, i) => mark.classList.toggle('lean', RATINGS[i].rating === leaning));
    return rating;
  };
  const reset = () => {
    start = null;
    card.classList.remove('swiping');
    show(0, 0);
  };

  // One finger swipes; a second one landing does not restart or steer it.
  card.addEventListener('pointerdown', (e) => {
    if (start || e.pointerType !== 'touch' || !canSwipeFrom(e.target, { scrollsX, stop: card })) return;
    measure();
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    card.classList.add('swiping');
  });
  card.addEventListener('pointermove', (e) => {
    if (start && e.pointerId === start.id) show(e.clientX - start.x, e.clientY - start.y);
  });
  card.addEventListener('pointerup', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const rating = show(e.clientX - start.x, e.clientY - start.y);
    if (rating) rate(rating);
    else reset();
  });
  card.addEventListener('pointercancel', (e) => start && e.pointerId === start.id && reset());
}

/** On a phone, the study card's tools in a sheet: edit, listen again, delete. Null when there are none. */
function cardOptions(card, deck, revealed = session.revealed) {
  const editable = store.cardEditable(card);
  const side = revealed ? 'back' : 'front';
  const items = [
    h('button', { type: 'button', onclick: () => openCardDialog({ card }) }, icon('edit'), 'Edit card'),
    canSpeak() && hasSpeech(card, deck, side) && !(side === 'front' && isHeardOnly(card, deck)) && h('button', { type: 'button', onclick: () => speakSideOf(card, deck, side) }, icon('speaker'), 'Listen again'),
    editable && h('button', { type: 'button', class: 'danger', onclick: () => removeCard(card) }, icon('trash'), 'Delete card'),
  ].filter(Boolean);
  return items.length > 0 && menu('Card options', items, 'more', 'phone-only');
}

function renderStudy(deck) {
  const now = Date.now();
  if (session.deckId !== deck.id) Object.assign(session, { deckId: deck.id, cardId: null, revealed: false, typed: '', correct: null, done: 0, spoken: null, undo: createUndo() });
  const card = currentStudyCard(deck.id, now);
  // The idle limit follows the card as it now reads: its answer shown, or its text edited.
  if (card) clock.setWords(cardWords(card, session.revealed));
  const c = store.counts(deck.id, now, deck.studyFilter);
  const filtered = resolveFilter(deck, deck.studyFilter) !== null;
  const label = filterLabel(deck, deck.studyFilter);
  const total = session.done + c.total;
  const bar = sessionBar(session.done, total);

  const top = [
    h(
      'div',
      { class: 'study-top' },
      h('a', { class: 'icon-btn', href: `#/deck/${deck.id}`, title: 'Stop studying', 'aria-label': 'Stop studying' }, icon('close')),
      h('a', { class: 'icon-btn', href: '#/', title: 'Home (H)', 'aria-label': 'Home' }, icon('home')),
      h('div', { class: 'study-title' }, filtered ? `${deck.name} · ${label}` : deck.name),
      card && statusMark(cardStatus(card, now), card.state === State.Review ? 'Review' : cardStatus(card, now).label, 'state'),
      countPills(c),
      session.undo.size > 0 && iconButton('undo', 'Undo last answer (Ctrl+Z)', undoAnswer, 'undo'),
      card && h('div', { class: 'tools' }, iconButton('edit', 'Edit card (E)', () => openCardDialog({ card })), store.cardEditable(card) && iconButton('trash', 'Delete card', () => removeCard(card), 'danger')),
      // On a phone: where you are in the session, and the card's tools in a sheet.
      card && h('span', { class: 'study-count phone-only' }, `${(session.done + 1).toLocaleString()} of ${total.toLocaleString()}`),
      card && cardOptions(card, deck),
    ),
    bar,
  ];

  if (!card) {
    const empty = c.cards === 0;
    // This topic is finished but the deck is not: offer the whole deck.
    const topicDone = filtered && !empty && store.counts(deck.id, now).total > 0;
    app.replaceChildren(
      h(
        'div',
        { class: 'study screen-drill' },
        top,
        h(
          'div',
          { class: 'done' },
          h('div', { class: 'badge' }, icon('check')),
          h('h1', null, empty ? 'This deck is empty' : topicDone ? `${label} is done for today` : 'All caught up'),
          h(
            'p',
            null,
            empty
              ? 'Add some cards to start studying.'
              : session.done
                ? `You reviewed ${plural(session.done, 'card')} this session. Come back tomorrow for more.`
                : filtered
                  ? `Nothing is due in ${label} right now.`
                  : 'Nothing is due in this deck right now.',
          ),
          // Tomorrow's numbers are for the whole deck, so they are left out while studying part of it.
          !empty && !filtered && h('p', null, tomorrowText(c)),
          topicDone && h('button', { class: 'btn primary', type: 'button', onclick: () => { store.updateDeck(deck.id, { studyFilter: [] }); render(); } }, 'Study everything'),
          h('a', { class: topicDone ? 'btn' : 'btn primary', href: empty ? `#/deck/${deck.id}` : '#/' }, empty ? 'Go to deck' : 'Back to decks'),
          !empty && canPractise(deck) && practiceLink(deck, 'btn'),
        ),
      ),
    );
    return;
  }

  const options = session.revealed ? store.previewCard(card.id, now) : null;
  const expected = typedAnswer(card, deck);
  const allowed = allowedRatings(session.correct);
  const spaceRating = session.correct === false ? Rating.Again : Rating.Good;
  const focusedBox = document.activeElement?.classList.contains('typed-answer') ? document.activeElement : null;
  const caret = focusedBox ? [focusedBox.selectionStart, focusedBox.selectionEnd] : null;

  // Read the side that has just appeared, once.
  const shown = `${card.id}:${session.revealed}`;
  if (session.spoken !== shown) {
    session.spoken = shown;
    speakAppeared(card, deck, session.revealed);
    if (!session.revealed && speaksSide(card, deck, 'back')) prepareSideSpeech(card, deck, 'back');
  }

  app.replaceChildren(
    h(
      'div',
      { class: 'study screen-drill' },
      top,
      h(
        'div',
        { class: 'flashcard' },
        questionFace(card, deck),
        expected && !session.revealed && answerBox(expected),
        expected && session.revealed && typedResult(expected),
        session.revealed && [h('hr'), h('div', { class: `face answer ${isShortSide(card, deck, 'back') ? 'short' : ''}` }, sideFace(card, deck, 'back', true)), speakButton(card, deck, 'back')],
      ),
      h(
        'div',
        { class: 'answer-bar' },
        session.revealed
          ? [
              intervalRuler(options, now),
              h(
                'div',
                { class: `ratings ${{ 1: 'one', 3: 'three' }[allowed.length] ?? ''}` },
                // Space and Enter also answer Good, so Good is the one the screen leans toward.
                RATINGS.filter(({ rating }) => allowed.includes(rating)).map(({ rating, label, kind }) =>
                  h(
                    'button',
                    { class: `rate ${kind}`, type: 'button', title: rating === spaceRating ? `${label} (${rating}, Space or Enter)` : `${label} (${rating})`, onclick: () => rate(rating) },
                    h('span', { class: 'label' }, label),
                    h('span', { class: 'ivl' }, (options[rating].state === State.Review ? '' : '<') + formatInterval(options[rating].due - now)),
                    h('kbd', null, rating === spaceRating ? `${rating} · Space` : String(rating)),
                  ),
                ),
              ),
            ]
          : expected
            ? h('button', { class: 'btn primary lg', type: 'button', onclick: () => check(expected) }, 'Check', h('kbd', null, 'Enter'))
            : [
                revealCount() < REVEAL_HINTS && h('p', { class: 'reveal-hint phone-only' }, 'Tap anywhere to show the answer'),
                h('button', { class: 'btn primary lg', type: 'button', onclick: reveal }, 'Show answer', h('kbd', null, 'Space')),
              ],
      ),
    ),
  );
  markOverflow(app);
  // On a phone a tap anywhere on the card shows the answer.
  const flashcard = app.querySelector('.flashcard');
  if (!session.revealed && !expected) flashcard.addEventListener('click', (e) => isPhone() && isRevealTap(e.target, flashcard) && reveal());
  else if (session.revealed && isPhone()) attachSwipe(flashcard, options, now, allowed);
  // The box keeps the keyboard across redraws; on a desktop it takes it as each card appears.
  const box = app.querySelector('.typed-answer');
  if (box && (focusedBox || !isPhone())) {
    box.focus();
    box.setSelectionRange(...(caret ?? [box.value.length, box.value.length]));
  }
}

/**
 * Whether an answer is being typed on the study screen right now. A desktop's box has the keyboard
 * from the start and keeps it across a redraw, so while it is empty nothing is being typed.
 */
const typingAnswer = () => {
  const box = document.activeElement;
  return route().view === 'study' && !!box?.classList.contains('typed-answer') && (isPhone() || box.value !== '');
};

/** The answer box of a typed card, with the accent letters under it. Enter checks. */
function answerBox(expected) {
  const deck = store.deck(session.deckId);
  const lang = learnedLang(deck);
  const { letters, marks } = accentsFor(deck);
  let marked = null; // the last mark swapped for its accent, which Backspace can undo
  const box = h('input', {
    class: 'typed-answer', type: 'text', lang, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
    'aria-label': 'Your answer', placeholder: 'Type the answer', value: session.typed,
    oninput: (e) => {
      marked = null;
      // A mark typed after its letter (a~, c,) becomes the accented letter.
      const swap = e.inputType === 'insertText' && !e.isComposing && accentMark(box.value, box.selectionStart, marks);
      if (swap) {
        marked = { before: box.value, after: swap.value, caret: swap.caret };
        box.value = swap.value;
        box.setSelectionRange(swap.caret, swap.caret);
      }
      session.typed = box.value;
    },
    onkeydown: (e) => {
      // Backspace straight after a swap gives back the letter and mark, for a real "c,".
      if (e.key === 'Backspace' && marked && box.value === marked.after && box.selectionStart === marked.caret && box.selectionEnd === marked.caret) {
        e.preventDefault();
        box.value = marked.before;
        box.setSelectionRange(marked.caret + 1, marked.caret + 1);
        session.typed = box.value;
        marked = null;
        return;
      }
      // The box always has the keyboard, so Ctrl+Z in an empty box takes back the last answer.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && box.value === '' && session.undo.size > 0) {
        e.preventDefault();
        undoAnswer();
        return;
      }
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      check(expected);
    },
  });
  box.spellcheck = false; // h() would set the string 'false', which counts as on
  const insert = (letter) => {
    const start = box.selectionStart ?? box.value.length;
    box.setRangeText(letter, start, box.selectionEnd ?? start, 'end');
    session.typed = box.value;
    box.focus();
  };
  const accents = h(
    'div',
    { class: 'accents', 'aria-label': 'Accented letters' },
    // pointerdown is stopped so the box keeps the keyboard (and a phone keeps it open).
    letters.map((letter) => h('button', { type: 'button', tabindex: '-1', lang, title: `Or type ${markFor(letter, marks)}`, onpointerdown: (e) => e.preventDefault(), onclick: () => insert(letter) }, letter)),
  );
  return h('div', { class: 'typed' }, box, accents, accentKey(letters, marks, lang));
}

/** The key to typing accents from a keyboard: each accented letter beside the letter and mark that make it. */
const accentKey = (letters, marks, lang) =>
  h(
    'aside',
    { class: 'accent-key', 'aria-label': 'Typing accents' },
    h('h2', null, 'Typing accents'),
    h('p', null, 'Type the letter, then the mark:'),
    h('dl', null, letters.map((letter) => h('div', null, h('dt', null, h('kbd', null, markFor(letter, marks))), h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'), h('dd', { lang }, letter)))),
  );

/** The letter and mark that type an accented letter, such as "a~" for ã. */
function markFor(accented, marks) {
  for (const [mark, letters] of Object.entries(marks)) {
    const base = Object.keys(letters).find((l) => letters[l] === accented);
    if (base) return base + mark;
  }
  return '';
}

/** What was typed, marked right, or wrong with its mistakes highlighted. */
function typedResult(expected) {
  const lang = learnedLang(store.deck(session.deckId));
  if (session.correct) return h('div', { class: 'typed-result right', lang }, icon('check'), h('span', null, session.typed.trim()));
  const runs = diffAnswer(session.typed.trim(), expected);
  return h(
    'div',
    { class: 'typed-result wrong', lang },
    runs.length ? runs.map((r) => (r.ok ? r.text : h('mark', null, r.text))) : h('span', { class: 'none' }, 'No answer'),
  );
}

// ---- Practice ---------------------------------------------------------------

/** Whether a deck has any cards to practise. */
const canPractise = (deck) => practiceCards(deck, store.cardsIn(deck.id)).length > 0;

/** A link that starts a practice round in a deck. */
const practiceLink = (deck, cls) => h('a', { class: cls, href: `#/practice/${deck.id}` }, 'Practice');

function startPracticeRound(deck, picked = null) {
  const ids = picked ? picked.filter((id) => staysInRound(store.card(id), deck, true)) : practiceCards(deck, store.cardsIn(deck.id)).map((c) => c.id);
  Object.assign(practice, {
    deckId: deck.id,
    picked,
    round: startRound(ids),
    cardId: null,
    revealed: false,
    spoken: null,
  });
}

/** Practise just these cards of the deck (ticked on the deck page). */
function practisePicked(deck, ids) {
  startPracticeRound(deck, [...ids]);
  location.hash = `#/practice/${deck.id}`;
}

/**
 * The round's card on screen, after taking out any card deleted or moved since it began (and, in
 * a whole-deck round, any put on the reserve or filtered out).
 */
function currentPracticeCard(deck) {
  for (let id = currentId(practice.round); id; id = currentId(practice.round)) {
    const card = store.card(id);
    if (staysInRound(card, deck, Boolean(practice.picked))) {
      if (practice.cardId !== id) {
        Object.assign(practice, { cardId: id, revealed: false });
        clock.start(cardWords(card, false));
      }
      return card;
    }
    dropCard(practice.round, id);
  }
  practice.cardId = null;
  return null;
}

function revealPractice() {
  practice.revealed = true;
  clock.input();
  countReveal();
  render();
}

/** Answer the practice card: nothing is scheduled, only the time spent is kept as study time. */
function answerPracticeCard(gotIt) {
  if (!practice.cardId || !practice.revealed) return;
  store.addStudyTime(practice.deckId, clock.take(Date.now()));
  answerPractice(practice.round, gotIt);
  Object.assign(practice, { cardId: null, revealed: false });
  render();
}

/** On a phone, swipe a shown practice answer: right for Got it, left for Missed it. */
function attachPracticeSwipe(card) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const scrollsX = (el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible';
  card.style.touchAction = 'pan-y';
  const stamp = h('div', { class: 'swipe-stamp', 'aria-hidden': 'true' });
  card.after(stamp);
  let start = null;
  const show = (dx, dy) => {
    const rating = classifySwipe({ dx, dy, width: card.clientWidth, height: card.clientHeight, verticalAllowed: false });
    if (!reduce) {
      card.style.setProperty('--swipe-x', `${dx}px`);
      card.style.setProperty('--swipe-rot', `${Math.max(-8, Math.min(8, dx / 20))}deg`);
    }
    const got = rating === Rating.Good ? true : rating === Rating.Again ? false : null;
    stamp.className = `swipe-stamp ${got == null ? '' : got ? 'on good' : 'on again'}`;
    stamp.textContent = got == null ? '' : got ? 'GOT IT' : 'MISSED IT';
    return got;
  };
  const reset = () => {
    start = null;
    card.classList.remove('swiping');
    show(0, 0);
  };
  card.addEventListener('pointerdown', (e) => {
    if (start || e.pointerType !== 'touch' || !canSwipeFrom(e.target, { scrollsX, stop: card })) return;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    card.classList.add('swiping');
  });
  card.addEventListener('pointermove', (e) => {
    if (start && e.pointerId === start.id) show(e.clientX - start.x, e.clientY - start.y);
  });
  card.addEventListener('pointerup', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const got = show(e.clientX - start.x, e.clientY - start.y);
    if (got == null) reset();
    else answerPracticeCard(got);
  });
  card.addEventListener('pointercancel', (e) => start && e.pointerId === start.id && reset());
}

function renderPractice(deck) {
  if (practice.deckId !== deck.id || !practice.round) startPracticeRound(deck);
  const round = practice.round;
  const card = currentPracticeCard(deck);
  if (card) clock.setWords(cardWords(card, practice.revealed));
  const filtered = resolveFilter(deck, deck.studyFilter) !== null;
  const label = filterLabel(deck, deck.studyFilter);
  const editable = store.cardEditable(card);

  const top = [
    h(
      'div',
      { class: 'study-top' },
      h('a', { class: 'icon-btn', href: `#/deck/${deck.id}`, title: 'Stop practising', 'aria-label': 'Stop practising' }, icon('close')),
      h('a', { class: 'icon-btn', href: '#/', title: 'Home (H)', 'aria-label': 'Home' }, icon('home')),
      h('div', { class: 'study-title' }, practice.picked ? `${deck.name} · Picked cards` : filtered ? `${deck.name} · ${label}` : deck.name),
      statusMark({ kind: 'practice' }, 'Practice', 'state'),
      card && h('div', { class: 'tools' }, iconButton('edit', 'Edit card (E)', () => openCardDialog({ card })), editable && iconButton('trash', 'Delete card', () => removeCard(card), 'danger')),
      card && h('span', { class: 'study-count phone-only' }, `${round.got.toLocaleString()} of ${round.total.toLocaleString()}`),
      card && cardOptions(card, deck, practice.revealed),
    ),
    sessionBar(round.got, round.total, 'right'),
  ];

  if (!card) {
    const empty = round.total === 0;
    app.replaceChildren(
      h(
        'div',
        { class: 'study screen-drill' },
        top,
        h(
          'div',
          { class: 'done' },
          h('div', { class: 'badge' }, icon('check')),
          h('h1', null, empty ? (practice.picked ? 'These cards are gone' : 'Nothing to practise yet') : 'Practice done'),
          h('p', null, empty ? (practice.picked ? 'The cards you picked were deleted or moved to another deck.' : 'Study some cards first, then come back to practise them.') : `${round.firstTime.toLocaleString()} of ${round.total.toLocaleString()} right first time`),
          !empty && h('button', { class: 'btn primary', type: 'button', onclick: () => { startPracticeRound(deck, practice.picked); render(); } }, 'Practise again'),
          h('a', { class: empty ? 'btn primary' : 'btn', href: `#/deck/${deck.id}` }, 'Back to deck'),
        ),
      ),
    );
    return;
  }

  // Read the side that has just appeared, once.
  const shown = `${card.id}:${practice.revealed}`;
  if (practice.spoken !== shown) {
    practice.spoken = shown;
    speakAppeared(card, deck, practice.revealed);
    if (!practice.revealed && speaksSide(card, deck, 'back')) prepareSideSpeech(card, deck, 'back');
  }

  app.replaceChildren(
    h(
      'div',
      { class: 'study practice screen-drill' },
      top,
      h(
        'div',
        { class: 'flashcard' },
        questionFace(card, deck),
        practice.revealed && [h('hr'), h('div', { class: `face answer ${isShortSide(card, deck, 'back') ? 'short' : ''}` }, sideFace(card, deck, 'back', true)), speakButton(card, deck, 'back')],
      ),
      h(
        'div',
        { class: 'answer-bar' },
        practice.revealed
          ? h(
              'div',
              { class: 'ratings two' },
              h('button', { class: 'rate again', type: 'button', title: 'Missed it (1)', onclick: () => answerPracticeCard(false) }, h('span', { class: 'label' }, 'Missed it'), h('kbd', null, '1')),
              h('button', { class: 'rate good', type: 'button', title: 'Got it (3, Space or Enter)', onclick: () => answerPracticeCard(true) }, h('span', { class: 'label' }, 'Got it'), h('kbd', null, '3 · Space')),
            )
          : [
              revealCount() < REVEAL_HINTS && h('p', { class: 'reveal-hint phone-only' }, 'Tap anywhere to show the answer'),
              h('button', { class: 'btn primary lg', type: 'button', onclick: revealPractice }, 'Show answer', h('kbd', null, 'Space')),
            ],
      ),
    ),
  );
  markOverflow(app);
  const flashcard = app.querySelector('.flashcard');
  if (!practice.revealed) flashcard.addEventListener('click', (e) => isPhone() && isRevealTap(e.target, flashcard) && revealPractice());
  else if (isPhone()) attachPracticeSwipe(flashcard);
}

/** The practice screen's keys: as in study, with 1 for Missed it and 3, Space or Enter for Got it. */
function practiceKey(e) {
  if (e.target.closest?.('input, textarea, select, [contenteditable], button, a, summary')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.toLowerCase() === 'h') {
    location.hash = '#/';
    return;
  }
  const card = practice.cardId && store.card(practice.cardId);
  if (!card) return;
  const deck = store.deck(card.deckId);
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    if (practice.revealed) answerPracticeCard(true);
    else revealPractice();
  } else if (practice.revealed && (e.key === '1' || e.key === '3')) {
    answerPracticeCard(e.key === '3');
  } else if (e.key.toLowerCase() === 'r' && canSpeak()) {
    replay(card, deck, practice.revealed);
  } else if (e.key.toLowerCase() === 'e') {
    e.preventDefault();
    openCardDialog({ card });
  }
}

// ---- Statistics -----------------------------------------------------------

// `bin` is how many days each bar of the forecast covers.
const RANGES = [
  { days: 30, bin: 1, label: '1 month', span: 'month' },
  { days: 91, bin: 7, label: '3 months', span: '3 months' },
  { days: 360, bin: 30, label: '1 year', span: 'year' },
];
let statsRange = RANGES[0];

const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const longDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const yearDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const monthName = new Intl.DateTimeFormat(undefined, { month: 'short' });

const sum = (list) => list.reduce((total, n) => total + n, 0);
const percent = (part, whole) => `${Math.round((part / whole) * 100)}%`;

function addDays(t, n) {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d;
}

/** A day key such as '2026-01-31', written out. */
const sinceDate = (key) => longDate.format(new Date(`${key}T12:00`));

// One tooltip shared by every chart.
const tip = h('div', { class: 'chart-tip', hidden: true });
let tipTimer = null;
document.body.append(tip);

/** Show `value` and `label` beside the pointer while it is over `el`. */
function withTip(el, value, label) {
  const show = (e) => {
    clearTimeout(tipTimer);
    tip.replaceChildren(h('b', null, value), h('span', null, label));
    tip.hidden = false;
    const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
    const y = e.clientY - tip.offsetHeight - 12;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${y < 8 ? e.clientY + 18 : y}px`;
  };
  const hide = () => (tip.hidden = true);
  el.addEventListener('pointerdown', show);
  el.addEventListener('pointermove', show);
  // A finger leaves as soon as it lifts, so keep the tooltip up long enough to read.
  el.addEventListener('pointerleave', (e) => (e.pointerType === 'mouse' ? hide() : (tipTimer = setTimeout(hide, 1800))));
  return el;
}

/** The same figures as a chart, for screen readers. */
const dataTable = (caption, head, rows) =>
  h(
    'table',
    { class: 'sr-only' },
    h('caption', null, caption),
    h('thead', null, h('tr', null, head.map((text) => h('th', { scope: 'col' }, text)))),
    h('tbody', null, rows.map((row) => h('tr', null, row.map((text) => h('td', null, String(text)))))),
  );

const panel = (title, sub, ...content) =>
  h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, title), sub && h('p', null, sub)), content);

/** A round number at or above `max` for the top of an axis, and the step between its ticks. */
function axisTop(max) {
  const rough = Math.max(max, 4) / 4;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * unit).find((size) => size >= rough);
  return { step, top: Math.ceil(Math.max(max, 4) / step) * step };
}

/**
 * Vertical bars from `[{ value, label, tick, parts }]`; `tick` is the text under a bar, if any,
 * and `parts`, if given, splits the bar into `[kind, value]` pieces, from the bottom up.
 * `axis`, if given, names the unit of the numbers up the side, such as "min".
 */
function columnChart(items, unit, axis) {
  const { step, top } = axisTop(Math.max(...items.map((item) => item.value)));
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  return h(
    'div',
    { class: 'chart', 'aria-hidden': 'true' },
    axis && h('div', { class: 'chart-axis' }, axis),
    h(
      'div',
      { class: 'chart-plot' },
      ticks.map((t) => h('div', { class: 'chart-tick', style: `bottom: ${(t / top) * 100}%` }, h('span', null, t >= 1000 ? `${+(t / 1000).toFixed(1)}K` : String(t)))),
      h(
        'div',
        { class: 'chart-cols' },
        items.map((item) =>
          withTip(
            h(
              'div',
              { class: 'chart-col' },
              item.value > 0 &&
                h(
                  'div',
                  { class: item.parts ? 'chart-bar split' : 'chart-bar', style: `height: ${(item.value / top) * 100}%` },
                  item.parts?.filter(([, n]) => n).map(([kind, n]) => h('i', { class: `k-${kind}`, style: `flex: ${n} 0 0` })),
                ),
            ),
            item.tip ?? plural(item.value, unit),
            item.label,
          ),
        ),
      ),
    ),
    h('div', { class: 'chart-x' }, items.map((item) => h('span', null, item.tick ?? ''))),
  );
}

function forecastPanel(s, today) {
  const { days, bin, span } = statsRange;
  const every = { 1: 7, 7: 4, 30: 3 }[bin];
  const items = [];
  for (let i = 0; i < days; i += bin) {
    const from = addDays(today, i);
    const label =
      bin > 1
        ? `${shortDate.format(from)} to ${shortDate.format(addDays(today, i + bin - 1))}`
        : i === 0
          ? 'Today, with anything overdue'
          : longDate.format(from);
    const tick = (i / bin) % every ? null : i === 0 && bin === 1 ? 'Today' : shortDate.format(from);
    items.push({ value: sum(s.forecast.slice(i, i + bin)), label, tick });
  }
  const total = sum(s.forecast);
  const sub = total
    ? `${plural(total, 'review')} scheduled over the next ${span}, about ${+(total / days).toFixed(1)} a day.`
    : `No reviews are scheduled over the next ${span}.`;
  return panel(
    'Forecast',
    sub,
    columnChart(items, 'review'),
    dataTable('Reviews coming due', ['When', 'Reviews'], items.map((item) => [item.label, item.value])),
  );
}

/** Study time over the chosen period, oldest first, in the period's bins: days, weeks or months. */
function studyTimePanel(s, today) {
  const { days, bin, span } = statsRange;
  const every = { 1: 7, 7: 4, 30: 3 }[bin];
  const items = [];
  for (let i = days - bin; i >= 0; i -= bin) {
    const from = addDays(today, -(i + bin - 1));
    const to = addDays(today, -i);
    let seconds = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) seconds += s.time.perDay[store.dayKey(d)] ?? 0;
    const label = bin > 1 ? `${shortDate.format(from)} to ${shortDate.format(to)}` : i === 0 ? 'Today' : longDate.format(from);
    const n = items.length;
    const tick = (Math.ceil(days / bin) - 1 - n) % every ? null : i === 0 && bin === 1 ? 'Today' : shortDate.format(from);
    items.push({ value: seconds / 60, seconds, label, tick, tip: formatStudyTime(seconds) });
  }
  const { total } = s.time;
  const studiedDays = Object.values(s.time.perDay).filter((n) => n > 0).length;
  const sub = total
    ? `${formatStudyTime(total)} over the past ${span}, about ${formatStudyTime(total / studiedDays)} a day you studied.`
    : `No study time recorded over the past ${span}.`;
  return panel(
    'Study time',
    sub,
    columnChart(items, 'minute', 'min'),
    dataTable('Study time', ['When', 'Time'], items.map((item) => [item.label, formatStudyTime(item.seconds)])),
  );
}

// When each card was first answered, for the Studying pile chart: fetched once, when the chart is
// first shown. Until it arrives, or if it can't be had, cards fall back to when they were added.
let firstAnswered = null;
let firstAnsweredAsked = false;
// Set when that fetch failed for want of a connection; the chart then says so.
let firstAnswersOffline = false;
let firstAnswersFailedAt = 0;

function loadFirstAnswers() {
  const retry = firstAnswersOffline;
  if (!shouldRetryFirstAnswers({ offline: store.storageInfo().offline, failedOffline: firstAnswersOffline, asked: firstAnsweredAsked, sinceFailure: Date.now() - firstAnswersFailedAt })) return;
  firstAnswersOffline = false;
  if (retry) firstAnswered = null;
  firstAnsweredAsked = true;
  api.firstAnswers()
    .then((answers) => (firstAnswered = answers ?? {}))
    .catch((error) => {
      firstAnswered = {};
      if (isNetworkError(error)) {
        firstAnswersOffline = true;
        firstAnswersFailedAt = Date.now();
      }
    })
    .finally(() => route().view === 'stats' && render());
}

/** How many cards were in study at the end of each day, week or month of the period, oldest first. */
function pilePanel(deck, decks, today) {
  loadFirstAnswers();
  if (store.storageInfo().offline || firstAnswersOffline) {
    return panel('Studying pile', NEEDS_CONNECTION, h('p', { class: 'panel-note' }, 'The chart comes back when Dohrao can reach the server.'));
  }
  const { days, bin, span } = statsRange;
  const every = { 1: 7, 7: 4, 30: 3 }[bin];
  const cards = deck ? store.cardsIn(deck.id) : decks.flatMap((d) => store.cardsIn(d.id));
  const bins = [];
  for (let i = days - bin; i >= 0; i -= bin) bins.push({ from: addDays(today, -(i + bin - 1)), to: addDays(today, -i), i });
  const ends = bins.map(({ to }) => Math.min(addDays(to, 1).getTime() - 1, Date.now()));
  const counts = pileSeries(cards, firstAnswered ?? {}, [...ends, addDays(today, -days).getTime() - 1]);
  const before = counts.pop();
  const items = bins.map(({ from, to, i }, n) => ({
    value: counts[n],
    label: bin > 1 ? `${shortDate.format(from)} to ${shortDate.format(to)}` : i === 0 ? 'Today' : longDate.format(from),
    tick: (bins.length - 1 - n) % every ? null : i === 0 && bin === 1 ? 'Today' : shortDate.format(from),
    tip: `${plural(counts[n], 'card')} in study`,
  }));
  const now = counts.at(-1) ?? 0;
  const added = now - before;
  const sub = firstAnswered === null
    ? 'Loading…'
    : `${plural(now, 'card')} in study now${added > 0 ? `, ${added.toLocaleString()} more than ${{ month: 'a month', year: 'a year' }[span] ?? 'three months'} ago` : ''}.`;
  return panel(
    'Studying pile',
    sub,
    columnChart(items, 'card'),
    h('p', { class: 'panel-note' }, 'Each card counts from when it was pulled in from the reserve, or else first answered or added. Cards since deleted or sent back to the reserve are left out.'),
    dataTable('Cards in study', ['When', 'Cards'], items.map((item) => [item.label, item.value])),
  );
}

const SVG = 'http://www.w3.org/2000/svg';
/** An SVG element, as h() makes HTML ones. */
function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value != null) el.setAttribute(key, value);
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const whole = (n) => Math.round(n).toLocaleString();

// The forecast always says where the pile will be in one and in two months, whatever the period.
const FORECAST_MONTHS = [1, 2];

/**
 * Admin only: a forecast of the Studying pile, learnt from the cards taken in on each day since
 * FORECAST_FROM and carried to the end of the chosen period, or two months if that is longer (see
 * forecast.js).
 */
function pileForecastPanel(deck, decks, today) {
  loadFirstAnswers();
  const cards = deck ? store.cardsIn(deck.id) : decks.flatMap((d) => store.cardsIn(d.id));
  const start = new Date(FORECAST_FROM);
  const days = [];
  for (let d = start; d <= today; d = addDays(d, 1)) days.push(d);
  const ends = days.map((d) => Math.min(addDays(d, 1).getTime() - 1, Date.now()));
  // With the pile as the first day began, so what that day added is known.
  const all = pileSeries(cards, firstAnswered ?? {}, [FORECAST_FROM - 1, ...ends]);
  const ys = all.slice(1);
  const reserve = cards.filter((c) => c.reserved).length;
  const now = ys.at(-1) ?? 0;
  const inMonths = FORECAST_MONTHS.map((n) => {
    const day = new Date(today);
    day.setMonth(day.getMonth() + n, 1);
    // The same date, or the month's last where it has no such date.
    day.setDate(Math.min(new Date(today).getDate(), new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate()));
    return { n, day, ahead: Math.round((day - today) / DAY) };
  });
  const result = firstAnswered && forecast(all, { days: Math.max(statsRange.days, inMonths.at(-1).ahead), cap: now + reserve });
  const title = 'Pile forecast';
  if (firstAnswered === null) return panel(title, 'Loading…');
  if (!result) {
    return panel(title, days.length <= MIN_DAYS
      ? `The forecast needs ${MIN_DAYS} whole days of data since ${shortDate.format(start)}.`
      : `No cards joined the pile from ${shortDate.format(start)} to yesterday, so there is no pace to forecast from.`);
  }
  const { pace, points, runsOut, misses } = result;
  const sub = [
    `${plural(now, 'card')} in study now, and about ${pace.toFixed(1)} more a day at your recent pace.`,
    runsOut !== null && `All ${reserve.toLocaleString()} cards in your reserve would be in study by about ${yearDate.format(addDays(today, runsOut + 1))}.`,
  ].filter(Boolean).join(' ');
  const host = h('div', { class: 'forecast-chart' });
  const draw = () => drawForecast(host, { ys, days, points, today });
  // Drawn at the width it gets, and again when that changes.
  const resized = new ResizeObserver(() => (host.isConnected ? draw() : resized.disconnect()));
  resized.observe(host);
  const key = (cls, label) => h('span', { class: `forecast-key ${cls}` }, h('i', { 'aria-hidden': 'true' }), label);
  return h(
    'section',
    { class: 'panel forecast' },
    h('div', { class: 'panel-head' }, h('h2', null, title, h('span', { class: 'admin-tag' }, 'Admin')), h('p', null, sub)),
    h('dl', { class: 'forecast-months' }, inMonths.map(({ n, day, ahead }) => {
      const p = points[ahead - 1];
      return h(
        'div',
        null,
        h('dt', null, `${n === 1 ? 'In a month' : 'In two months'}, ${shortDate.format(day)}`),
        h('dd', null, h('b', null, `about ${whole(p.y)} cards`), h('span', null, `likely ${whole(p.lo)} to ${whole(p.hi)}`)),
      );
    })),
    h('div', { class: 'forecast-legend' }, key('actual', 'Your pile'), key('ahead', 'Forecast'), key('band', `Likely range (${RANGE * 100}%)`)),
    host,
    h('p', { class: 'panel-note' }, [
      `Learnt from the cards you took in on each day since ${shortDate.format(start)}. It weighs up models that look back over different stretches and let your pace slow down by different amounts, trusting most those that would have been right about your past. The range plays the future out 1,000 times with weeks like the ones you have had, busy and empty.`,
      misses && `Tested on your own past, ${misses.h} days ahead, it was off by ${plural(Math.round(misses.miss), 'card')} on average; a straight line through the same days was off by ${whole(misses.line)}.`,
      'Changing how many cards you pull in changes the outcome.',
    ].filter(Boolean).join(' ')),
    dataTable('Pile forecast', ['Day', 'Cards', 'Low', 'High'], [
      ...days.map((d, i) => [longDate.format(d), ys[i], '', '']),
      ...points.map((p, i) => [longDate.format(addDays(today, i + 1)), whole(p.y), whole(p.lo), whole(p.hi)]),
    ]),
  );
}

/** Draw the forecast chart into `host`, as wide as it is. */
function drawForecast(host, { ys, days, points, today }) {
  const width = host.clientWidth;
  if (!width) return;
  const height = isPhone() ? 220 : 280;
  const m = { top: 16, right: 16, bottom: 28, left: 48 };
  const n = ys.length;
  const total = n + points.length;
  const { step, top } = axisTop(Math.max(...ys, ...points.map((p) => p.hi)));
  const x = (i) => m.left + (i / (total - 1)) * (width - m.left - m.right);
  const y = (v) => m.top + (1 - v / top) * (height - m.top - m.bottom);
  const path = (pts) => pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
  const dateOf = (i) => (i < n ? days[i] : addDays(today, i - n + 1));

  const grid = [];
  for (let v = 0; v <= top; v += step) {
    grid.push(svg('line', { class: 'fc-grid', x1: m.left, x2: width - m.right, y1: y(v), y2: y(v) }));
    grid.push(svg('text', { class: 'fc-label', x: m.left - 8, y: y(v), 'text-anchor': 'end', 'dominant-baseline': 'middle' }, v >= 1000 ? `${+(v / 1000).toFixed(1)}K` : String(v)));
  }
  // Date labels: about one per 110px, always including the first day and today.
  const every = Math.max(1, Math.ceil(total / Math.max(2, Math.floor((width - m.left - m.right) / 110))));
  const ticks = [];
  for (let i = 0; i < total; i += every) if (Math.abs(i - (n - 1)) >= every / 2) ticks.push(i);
  const xLabels = ticks.map((i) => svg('text', { class: 'fc-label', x: x(i), y: height - 8, 'text-anchor': i === 0 ? 'start' : 'middle' }, shortDate.format(dateOf(i))));

  const ahead = points.map((p, i) => [x(n + i), p]);
  const band = `${path([[x(n - 1), y(ys[n - 1])], ...ahead.map(([px, p]) => [px, y(p.hi)])])}${ahead.map(([px, p]) => `L${px.toFixed(1)},${y(p.lo).toFixed(1)}`).reverse().join('')}L${x(n - 1).toFixed(1)},${y(ys[n - 1]).toFixed(1)}Z`;
  const forward = path([[x(n - 1), y(ys[n - 1])], ...ahead.map(([px, p]) => [px, y(p.y)])]);
  const actual = path(ys.map((v, i) => [x(i), y(v)]));
  const todayX = x(n - 1);

  const cross = svg('line', { class: 'fc-cross', y1: m.top, y2: height - m.bottom, visibility: 'hidden' });
  const spot = svg('circle', { class: 'fc-spot', r: 5, visibility: 'hidden' });
  const chart = svg(
    'svg',
    { class: 'fc', width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' },
    grid,
    svg('path', { class: 'fc-band', d: band }),
    svg('line', { class: 'fc-today', x1: todayX, x2: todayX, y1: m.top, y2: height - m.bottom }),
    svg('text', { class: 'fc-label fc-today-label', x: todayX, y: height - 8, 'text-anchor': 'middle' }, 'Today'),
    svg('path', { class: 'fc-ahead', d: forward }),
    svg('path', { class: 'fc-actual', d: actual }),
    (width - m.left - m.right) / (total - 1) >= 10 && ys.map((v, i) => svg('circle', { class: 'fc-dot', cx: x(i), cy: y(v), r: 3.5 })),
    xLabels,
    cross,
    spot,
  );
  // The crosshair: the day nearest the pointer, its figure in the shared tooltip.
  const place = (e) => {
    const box = chart.getBoundingClientRect();
    const i = Math.max(0, Math.min(total - 1, Math.round(((e.clientX - box.left - m.left) / (width - m.left - m.right)) * (total - 1))));
    const v = i < n ? ys[i] : points[i - n].y;
    for (const [attr, val] of [['x1', x(i)], ['x2', x(i)]]) cross.setAttribute(attr, val);
    spot.setAttribute('cx', x(i));
    spot.setAttribute('cy', y(v));
    spot.setAttribute('class', i < n ? 'fc-spot' : 'fc-spot ahead');
    cross.setAttribute('visibility', 'visible');
    spot.setAttribute('visibility', 'visible');
    const p = points[i - n];
    const label = i < n
      ? longDate.format(dateOf(i))
      : `${longDate.format(dateOf(i))} · forecast, likely ${whole(p.lo)}–${whole(p.hi)}`;
    tip.replaceChildren(h('b', null, `${whole(v)} cards`), h('span', null, label));
    tip.hidden = false;
    const tx = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
    const ty = e.clientY - tip.offsetHeight - 12;
    tip.style.left = `${Math.max(8, tx)}px`;
    tip.style.top = `${ty < 8 ? e.clientY + 18 : ty}px`;
  };
  const leave = () => {
    cross.setAttribute('visibility', 'hidden');
    spot.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  chart.addEventListener('pointermove', place);
  chart.addEventListener('pointerdown', place);
  chart.addEventListener('pointerleave', leave);
  host.replaceChildren(chart);
}

/** How the period's study time splits between decks, most first; shown when two or more decks have some. */
function timeByDeckPanel(s, decks) {
  const rows = decks.filter((d) => s.time.byDeck[d.id] > 0).map((d) => [d, s.time.byDeck[d.id]]).sort((a, b) => b[1] - a[1]);
  if (rows.length < 2) return null;
  const total = sum(rows.map(([, seconds]) => seconds));
  return panel(
    'Time by deck',
    `Where your study time went over the past ${statsRange.span}.`,
    h(
      'ul',
      { class: 'deck-time' },
      rows.map(([d, seconds]) =>
        h(
          'li',
          null,
          h('a', { href: `#/stats/${d.id}` }, d.name),
          h('b', null, formatStudyTime(seconds)),
          h('span', { class: 'share' }, percent(seconds, total)),
          h('i', { 'aria-hidden': 'true', style: `width: ${(seconds / rows[0][1]) * 100}%` }),
        ),
      ),
    ),
  );
}

/** A year of days as a grid of weeks, shaded by how many cards were answered. */
function activityPanel(s, today, deck) {
  // A phone shows the weeks that fit its width.
  const WEEKS = isPhone() ? HEAT_WEEKS.phone : HEAT_WEEKS.wide;
  const span = isPhone() ? `the last ${HEAT_WEEKS.phone} weeks` : 'the past year';
  const start = addDays(today, -((WEEKS - 1) * 7 + ((new Date(today).getDay() + 6) % 7))); // a Monday
  const days = [];
  for (let d = start; d <= today; d = addDays(d, 1)) days.push({ date: d, n: s.perDay[store.dayKey(d)] ?? 0 });
  const max = Math.max(...days.map((day) => day.n));
  const active = days.filter((day) => day.n);

  const months = [];
  for (let week = 0; week < WEEKS; week++) {
    const monday = addDays(start, week * 7);
    if (week === 0 || monday.getMonth() !== addDays(monday, -7).getMonth()) months.push({ week, name: monthName.format(monday) });
  }
  // The first month is often a sliver; drop its name when the next would run into it.
  if (months[1]?.week < 3) months.shift();

  const scroller = h(
    'div',
    { class: 'heat-scroll' },
    h('div', { class: 'heat-months' }, months.map(({ week, name }) => h('span', { style: `grid-column: ${week + 1}` }, name))),
    h(
      'div',
      { class: 'heat-grid' },
      days.map(({ date, n }) =>
        withTip(h('i', { class: `heat l${n ? Math.ceil((4 * n) / max) : 0}` }), n ? plural(n, 'review') : 'No reviews', longDate.format(date)),
      ),
    ),
  );
  const sub = active.length
    ? `${plural(sum(active.map((day) => day.n)), 'review')} on ${plural(active.length, 'day')} in ${span}.`
    : `No reviews in ${span}.`;
  const section = panel(
    'Activity',
    sub,
    h(
      'div',
      { class: 'heat-wrap' },
      h(
        'div',
        { class: 'heatmap', role: 'img', 'aria-label': `Calendar of reviews per day. ${sub}` },
        h('div', { class: 'heat-days', 'aria-hidden': 'true' }, ['Mon', '', 'Wed', '', 'Fri', '', ''].map((day) => h('span', null, day))),
        scroller,
      ),
      h(
        'div',
        { class: 'heat-key', 'aria-hidden': 'true' },
        'Less',
        [0, 1, 2, 3, 4].map((level) => h('i', { class: `heat l${level}` })),
        'More',
      ),
    ),
    deck && s.partial && h('p', { class: 'panel-note' }, `Reviews are counted for each deck separately ${s.loggedFrom ? `since ${sinceDate(s.loggedFrom)}` : 'from now on'}. Choose all decks to see earlier ones.`),
  );
  return { section, scroller };
}

const CARD_KINDS = [
  ['new', 'New', 'never studied'],
  ['learning', 'Learning', 'in their first steps, or being relearned'],
  ['young', 'Young', 'in review, with an interval under 21 days'],
  ['mature', 'Mature', 'in review, with an interval of 21 days or more'],
];

function cardsPanel(s) {
  const total = sum(Object.values(s.cards));
  return panel(
    'Cards',
    `${plural(total, 'card')} by how well you know them.`,
    h(
      'div',
      { class: 'stack', 'aria-hidden': 'true' },
      CARD_KINDS.filter(([kind]) => s.cards[kind]).map(([kind, label]) =>
        withTip(h('div', { class: `k-${kind}`, style: `flex-grow: ${s.cards[kind]}` }), plural(s.cards[kind], 'card'), `${label}, ${percent(s.cards[kind], total)}`),
      ),
    ),
    h(
      'ul',
      { class: 'legend' },
      CARD_KINDS.map(([kind, label, meaning]) =>
        h(
          'li',
          { title: `${label}: ${meaning}` },
          h('i', { class: `k-${kind}` }),
          h('span', null, label),
          h('b', null, s.cards[kind].toLocaleString()),
          h('span', { class: 'share' }, percent(s.cards[kind], total)),
        ),
      ),
    ),
  );
}

function answersPanel(s) {
  const { span } = statsRange;
  const names = RATINGS.map((r) => r.label);
  const max = Math.max(...s.answers.flat());
  const since = s.partial && s.loggedFrom && `Recorded since ${sinceDate(s.loggedFrom)}; reviews before that are not broken down.`;
  if (!max) {
    const message = s.partial && !s.loggedFrom ? 'Dohrao has only just started recording which button you press. Study some cards to see the breakdown here.' : `No answers in the past ${span}.`;
    return panel('Answer buttons', null, h('p', { class: 'panel-empty' }, message));
  }
  return panel(
    'Answer buttons',
    `How often you pressed each button over the past ${span}, by the kind of card.`,
    h(
      'div',
      { class: 'answers', 'aria-hidden': 'true' },
      s.answers.map((counts, kind) => {
        const total = sum(counts);
        return h(
          'div',
          { class: 'answer-kind' },
          h('div', { class: 'answer-head' }, h('b', null, store.ANSWER_KINDS[kind]), h('span', null, total ? `${percent(total - counts[0], total)} correct` : 'No answers')),
          h(
            'div',
            { class: 'answer-cols' },
            counts.map((n, i) =>
              withTip(
                h('div', { class: 'answer-col' }, h('span', { class: 'cap' }, n.toLocaleString()), h('div', { class: 'chart-bar', style: `height: ${(n / max) * 96}px` }), h('span', null, names[i])),
                plural(n, 'answer'),
                total ? `${names[i]} on ${store.ANSWER_KINDS[kind].toLowerCase()} cards, ${percent(n, total)}` : names[i],
              ),
            ),
          ),
        );
      }),
    ),
    dataTable('Answers by kind of card', ['Kind', ...names], s.answers.map((counts, kind) => [store.ANSWER_KINDS[kind], ...counts])),
    since && h('p', { class: 'panel-note' }, since),
  );
}

function renderStats(deck) {
  const now = Date.now();
  const decks = store.decks();
  const s = store.statistics(deck?.id, statsRange.days, now);
  const today = new Date(dayStart(now));
  const reviews = [...s.answers[1], ...s.answers[2]];
  const reviewed = sum(reviews);
  const hasCards = sum(Object.values(s.cards)) > 0;

  const deckSelect = h(
    'select',
    { 'aria-label': 'Deck', onchange: () => (location.hash = deckSelect.value ? `#/stats/${deckSelect.value}` : '#/stats') },
    h('option', { value: '' }, 'All decks'),
    decks.map((d) => h('option', { value: d.id, selected: d.id === deck?.id }, d.name)),
  );
  const activity = hasCards && activityPanel(s, today, deck);

  app.replaceChildren(
    h(
      'div',
      { class: 'page' },
      topbar(),
      deck && h('a', { class: 'back', href: `#/deck/${deck.id}` }, icon('back'), deck.name),
      h('div', { class: 'page-head', style: deck ? 'margin-top: 14px' : null }, h('h1', null, 'Statistics')),
      hasCards
        ? [
            h(
              'div',
              { class: 'filters stats-filters' },
              decks.length > 1 && deckSelect,
              h(
                'div',
                { class: 'segmented', role: 'group', 'aria-label': 'Period' },
                RANGES.map((range) =>
                  h(
                    'button',
                    {
                      type: 'button',
                      'aria-pressed': String(range === statsRange),
                      onclick: () => {
                        statsRange = range;
                        render();
                      },
                    },
                    range.label,
                  ),
                ),
              ),
            ),
            h(
              'div',
              { class: 'summary' },
              h('div', { class: 'stat' }, h('b', null, String(s.forecast[0])), s.forecast[0] === 1 ? 'review due today' : 'reviews due today'),
              h('div', { class: 'stat' }, h('b', null, String(s.reviewedToday)), 'reviewed today'),
              h('div', { class: 'stat' }, h('b', null, String(s.streak)), 'day streak'),
              s.time.today > 0 && h('div', { class: 'stat' }, h('b', null, formatStudyTime(s.time.today)), 'studied today'),
              s.time.total > 0 && h('div', { class: 'stat' }, h('b', null, formatStudyTime(s.time.total)), `studied over the past ${statsRange.span}`),
              reviewed > 0 &&
                h(
                  'div',
                  { class: 'stat', title: `Reviews you answered Hard, Good or Easy over the past ${statsRange.span}. Cards still being learned are not counted.` },
                  h('b', null, percent(reviewed - reviews[0] - reviews[4], reviewed)),
                  'retention',
                ),
            ),
            forecastPanel(s, today),
            studyTimePanel(s, today),
            pilePanel(deck, decks, today),
            account?.role === 'admin' && pileForecastPanel(deck, decks, today),
            !deck && timeByDeckPanel(s, decks),
            activity.section,
            cardsPanel(s),
            answersPanel(s),
          ]
        : h(
            'div',
            { class: 'empty' },
            h('h2', null, 'Nothing to show yet'),
            h('p', null, 'Add some cards and study them. Your progress will be charted here.'),
            h('a', { class: 'btn primary', href: deck ? `#/deck/${deck.id}` : '#/' }, deck ? 'Go to deck' : 'Go to decks'),
          ),
    ),
  );
  // Show the most recent weeks when the calendar is wider than the screen.
  if (activity) activity.scroller.scrollLeft = activity.scroller.scrollWidth;
}

// ---- Upcoming -------------------------------------------------------------

// How many days ahead of today the page lists, and how often the chart labels a day.
const AHEAD = [
  { days: 7, every: 1, label: '1 week', span: 'week' },
  { days: 30, every: 7, label: '1 month', span: 'month' },
  { days: 90, every: 14, label: '3 months', span: '3 months' },
];
let ahead = AHEAD[0];

const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });

// The kinds of card counted each day, as `store.upcoming` names them, and their colours.
const UPCOMING_KINDS = [
  ['new', 'New', 'new'],
  ['learning', 'Learning', 'learning'],
  ['review', 'Due', 'young'],
];

const breakdown = (day) => UPCOMING_KINDS.map(([kind, label]) => `${day[kind].toLocaleString()} ${label.toLowerCase()}`).join(', ');

function renderUpcoming(deck) {
  const now = Date.now();
  const decks = store.decks();
  const all = store.upcoming(deck?.id, Math.max(31, ahead.days + 1), now);
  const days = all.slice(0, ahead.days + 1);
  const name = (day, i) => (i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : dayName.format(day.start));
  const cards = deck ? store.cardsIn(deck.id) : decks.flatMap((d) => store.cardsIn(d.id));
  const hasCards = cards.length > 0;
  const reserve = cards.some((c) => c.reserved);

  const deckSelect = h(
    'select',
    { 'aria-label': 'Deck', onchange: () => (location.hash = deckSelect.value ? `#/upcoming/${deckSelect.value}` : '#/upcoming') },
    h('option', { value: '' }, 'All decks'),
    decks.map((d) => h('option', { value: d.id, selected: d.id === deck?.id }, d.name)),
  );
  const stat = (n, label) => h('div', { class: 'stat' }, h('b', null, n.toLocaleString()), label);
  const ahead7 = sum(all.slice(1, 8).map((d) => d.total));
  const ahead30 = sum(all.slice(1, 31).map((d) => d.total));

  const items = days.map((day, i) => ({
    value: day.total,
    label: `${i < 2 ? `${name(day, i)}, ${dayName.format(day.start)}` : longDate.format(day.start)}: ${breakdown(day)}`,
    tick: i % ahead.every ? null : i === 0 ? 'Today' : ahead.every === 1 ? weekday.format(day.start) : shortDate.format(day.start),
    parts: [...UPCOMING_KINDS].reverse().map(([kind, , colour]) => [colour, day[kind]]),
  }));
  const total = sum(days.slice(1).map((d) => d.total));
  const busiest = days.slice(1).reduce((best, day) => (day.total > best.total ? day : best), { total: 0 });
  const sub = total
    ? `${plural(total, 'card')} over the next ${ahead.span}, about ${+(total / ahead.days).toFixed(1)} a day. The busiest day is ${dayName.format(busiest.start)}, with ${busiest.total.toLocaleString()}.`
    : `Nothing comes up over the next ${ahead.span}.`;

  const table = h(
    'table',
    { class: 'upcoming' },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Day'), UPCOMING_KINDS.map(([, label]) => h('th', { scope: 'col' }, label)), h('th', { scope: 'col' }, 'Total'))),
    h(
      'tbody',
      null,
      days.map((day, i) =>
        h(
          'tr',
          { class: [!day.total && 'none', i > 0 && new Date(day.start).getDay() === 1 && 'week-start'].filter(Boolean).join(' ') },
          h('th', { scope: 'row' }, name(day, i), i < 2 && h('span', null, dayName.format(day.start))),
          UPCOMING_KINDS.map(([kind]) => h('td', { class: day[kind] ? kind : null }, day[kind] ? day[kind].toLocaleString() : '–')),
          h('td', null, h('b', null, day.total.toLocaleString())),
        ),
      ),
    ),
  );

  app.replaceChildren(
    h(
      'div',
      { class: 'page' },
      topbar(),
      deck && h('a', { class: 'back', href: `#/deck/${deck.id}` }, icon('back'), deck.name),
      h('div', { class: 'page-head', style: deck ? 'margin-top: 14px' : null }, h('h1', null, 'Upcoming')),
      hasCards
        ? [
            h(
              'div',
              { class: 'filters stats-filters' },
              decks.length > 1 && deckSelect,
              h(
                'div',
                { class: 'segmented', role: 'group', 'aria-label': 'How far ahead' },
                AHEAD.map((range) =>
                  h(
                    'button',
                    {
                      type: 'button',
                      'aria-pressed': String(range === ahead),
                      onclick: () => {
                        ahead = range;
                        render();
                      },
                    },
                    range.label,
                  ),
                ),
              ),
            ),
            h('div', { class: 'summary' }, stat(all[0].total, 'today'), stat(all[1].total, 'tomorrow'), stat(ahead7, 'in the next 7 days'), stat(ahead30, 'in the next 30 days')),
            panel(
              'Cards each day',
              sub,
              columnChart(items, 'card'),
              h(
                'ul',
                { class: 'legend' },
                UPCOMING_KINDS.map(([kind, label, colour]) => h('li', null, h('i', { class: `k-${colour}` }), h('span', null, label), h('b', null, sum(days.map((d) => d[kind])).toLocaleString()))),
              ),
            ),
            panel(
              'Day by day',
              null,
              h('div', { class: 'table-scroll' }, table),
              h(
                'p',
                { class: 'panel-note' },
                'New cards are counted at each deck’s daily limit, supposing you study every day. The cards you study will come back on later days too, so those days fill up as you go.',
                reserve ? ' Cards on reserve are not counted until they are pulled in.' : '',
              ),
            ),
          ]
        : h(
            'div',
            { class: 'empty' },
            h('h2', null, 'Nothing coming up'),
            h('p', null, 'Add some cards and study them. The days they come back on will be listed here.'),
            h('a', { class: 'btn primary', href: deck ? `#/deck/${deck.id}` : '#/' }, deck ? 'Go to deck' : 'Go to decks'),
          ),
    ),
  );
}

// ---- Signing in -----------------------------------------------------------

const AUTH_ERRORS = {
  'bad-invite': 'That invite code doesn’t work. Check it with whoever sent it.',
  'username-taken': 'That username is taken.',
  'weak-password': 'Your password needs at least 8 characters.',
  'bad-username': 'Your username can only use 3–32 letters, numbers, dots, dashes or underscores, with no spaces.',
  'bad-name': 'Enter your name, up to 60 characters.',
  'bad-login': 'Wrong username or password.',
  'rate-limited': 'Too many attempts. Try again in a few minutes.',
};

/** What to say when logging in or signing up fails with `error`. */
function authMessage(error) {
  if (error instanceof TypeError) return 'Can’t reach Dohrao. Check your connection.';
  return AUTH_ERRORS[error.message] ?? 'Something went wrong. Try again.';
}

/**
 * A labelled, required input. `plain` fields (usernames, codes) are not capitalised or corrected.
 * A `hint` under the field says what it takes before anyone gets it wrong.
 */
function authField(label, attrs, plain = false, hint = null) {
  const input = h('input', { required: true, ...attrs, ...(plain && { autocapitalize: 'none' }) });
  if (plain) {
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('spellcheck', 'false');
  }
  return h('label', { class: 'field' }, h('span', null, label), input, hint && h('small', null, hint));
}

/** The login form, or with `mode` 'signup' the form that creates an account from an invite code. */
function renderAuth(mode) {
  const signup = mode === 'signup';
  const fields = signup
    ? [
        authField('Invite code', { name: 'code', autocomplete: 'off' }, true),
        authField('Your name', { name: 'name', autocomplete: 'name', maxlength: 60 }),
        authField('Username', { name: 'username', autocomplete: 'username', maxlength: 32 }, true, 'Letters, numbers, dots, dashes or underscores, with no spaces.'),
        authField('Password', { name: 'password', type: 'password', autocomplete: 'new-password', minLength: 8 }, false, 'At least 8 characters.'),
      ]
    : [
        authField('Username', { name: 'username', autocomplete: 'username' }, true),
        authField('Password', { name: 'password', type: 'password', autocomplete: 'current-password' }),
      ];
  const error = h('p', { class: 'auth-error', role: 'alert' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, signup ? 'Create account' : 'Log in');
  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        const values = Object.fromEntries(new FormData(form));
        submit.disabled = true;
        error.textContent = '';
        try {
          if (signup) await api.signUp(values);
          else await api.logIn(values.username, values.password);
          // A new account starts at home; logging in again stays where the session ended.
          if (signup) history.replaceState(null, '', location.pathname + location.search);
          location.reload();
        } catch (err) {
          error.textContent = authMessage(err);
          submit.disabled = false;
        }
      },
    },
    fields,
    error,
    submit,
  );
  const sub = signup
    ? 'You need an invite code from whoever invited you to Dohrao. They can see your study progress.'
    : store.storageInfo().signedOut
      ? 'Your session ended. Log in again and nothing you did here is lost.'
      : 'Pick up where you left off.';
  app.replaceChildren(
    h(
      'main',
      { class: 'auth', 'data-mode': mode },
      brand('p'),
      h('h1', null, signup ? 'Create your account' : 'Log in'),
      h('p', { class: 'sub' }, sub),
      form,
      h('p', { class: 'auth-switch' }, signup ? h('a', { href: '#/' }, 'Have an account? Log in') : h('a', { href: '#/signup' }, 'Have an invite code? Sign up')),
      h('p', { class: 'auth-switch' }, h('a', { href: '#/help' }, 'How it works')),
    ),
  );
}

/** The How it works page, in the language chosen on its toggle (remembered in this browser). */
function renderHelp() {
  const signedIn = account && !store.storageInfo().signedOut;
  let saved = null;
  try {
    saved = localStorage.getItem(HELP_LANG_KEY);
  } catch {}
  let lang = initialHelpLang(saved, signedIn ? store.decks() : undefined);

  const toggle = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Language' });
  const body = h('div');
  const draw = () => {
    const page = HELP[lang];
    const urdu = lang === 'ur';
    // Keys stay left to right inside Urdu script, so Ctrl+Z never reads Z+Ctrl.
    const keyNames = (names) => names.flatMap((name, i) => [i ? (lang === 'en' ? ' or ' : ' / ') : null, h('kbd', { dir: 'ltr' }, name)]).filter(Boolean);
    toggle.replaceChildren(
      ...HELP_LANGS.map(([code, label]) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(code === lang),
            lang: code === 'ur' ? 'ur' : null,
            onclick: () => {
              lang = code;
              try {
                localStorage.setItem(HELP_LANG_KEY, code);
              } catch {}
              draw();
            },
          },
          label,
        ),
      ),
    );
    body.replaceChildren(
      h(
        'article',
        { class: `help-text${urdu ? ' urdu-text' : ''}`, lang, dir: urdu ? 'rtl' : 'ltr' },
        h('h1', null, page.title),
        h('p', { class: 'help-intro' }, page.intro),
        page.sections.map((s) =>
          h(
            'section',
            { class: 'help-section', 'aria-labelledby': `help-${s.id}` },
            h('h2', { id: `help-${s.id}` }, s.heading),
            s.steps && h('ol', null, s.steps.map((step) => h('li', null, step))),
            s.terms && h('dl', null, s.terms.flatMap(([term, meaning]) => [h('dt', null, term), h('dd', null, meaning)])),
            s.keys && h('dl', { class: 'help-keys' }, s.keys.flatMap(([names, meaning]) => [h('dt', null, keyNames(names)), h('dd', null, meaning)])),
            s.text?.map((para) => h('p', null, para)),
          ),
        ),
      ),
    );
  };
  draw();

  app.replaceChildren(
    h(
      'div',
      { class: 'page help' },
      signedIn ? topbar('How it works') : h('header', { class: 'help-bar' }, brand('a', { href: '#/' }), h('a', { href: '#/' }, 'Log in')),
      h('div', { class: 'help-toggle' }, toggle),
      body,
    ),
  );
}

/** Shown when the server cannot be reached at all as the app starts. */
function renderOffline() {
  app.replaceChildren(
    h(
      'main',
      { class: 'auth offline' },
      brand('p'),
      h('h1', null, 'Can’t reach Dohrao. Check your connection.'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => location.reload() }, 'Try again'),
    ),
  );
}

// ---- Reminders ------------------------------------------------------------
// This device's push endpoint and what the server knows about it: { endpoint, subscribed,
// settings, publicKey }. Checked once per page load (for the home page's offer and the time
// zone), and again each time the Reminders screen opens.

const reminders = { data: null, loading: null };
const OFFER_KEY = 'dohrao.reminderOffer';
// A new key from the reminders-only hint, so people who closed that one see the offline wording once.
const IOS_HINT_KEY = 'dohrao.iosHint2';
const BLOCKED = "Notifications are blocked for this site in the browser's settings.";

/** What the server knows about this device's reminders, asked once and then kept. */
function loadReminders() {
  reminders.loading ??= (async () => {
    const endpoint = await currentEndpoint();
    const { settings, publicKey, subscribed } = await api.reminders.get(endpoint);
    reminders.data = { endpoint, settings, publicKey, subscribed: Boolean(endpoint && subscribed) };
    return reminders.data;
  })();
  return reminders.loading;
}

/** Forget what was loaded, so the next `loadReminders` asks the server again. */
function forgetReminders() {
  reminders.data = null;
  reminders.loading = null;
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The saved settings, or the defaults for someone who never chose any. */
const reminderSettings = (data) =>
  data.settings ?? { minute: DEFAULT_MINUTE, followup: true, lang: initialHelpLang(undefined, store.decks()) };

/** A minute after midnight as the person's clock shows it, e.g. "7:00 pm". */
const clockTime = (minute) => new Date(2000, 0, 1, Math.floor(minute / 60), minute % 60).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** A minute after midnight as a time input's "HH:MM", and back. */
const timeValue = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const minuteOf = (value) => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};

/** A travelling person's reminders follow them: save the new time zone when it changed. */
async function refreshZone(data) {
  const tz = timeZone();
  if (!data.subscribed || !data.settings || data.settings.tz === tz) return;
  const { settings } = await api.reminders.save({ ...data.settings, tz });
  data.settings = settings;
}

/**
 * Ask for permission, subscribe this device and save the schedule (the person's own, or the
 * defaults). Call it straight from a tap. Throws Error('permission-denied') when refused.
 */
async function turnOnReminders(data) {
  const subscription = await subscribe(data.publicKey);
  const { minute, followup, lang } = reminderSettings(data);
  const { settings } = await api.reminders.save({ minute, followup, tz: timeZone(), lang, subscription });
  Object.assign(data, { endpoint: subscription.endpoint, settings, subscribed: true });
}

/** Say why turning reminders on or saving them failed. */
function reminderError(error, fallback) {
  if (error.message === 'signed-out') return location.reload();
  if (needsConnection(error)) return;
  if (error.message === 'no-worker') return toast("Reminders aren't available in this browser right now. Reload and try again.");
  toast(error.message === 'permission-denied' ? BLOCKED : fallback);
}

function dismissed(key) {
  try {
    return localStorage.getItem(key) === 'dismissed';
  } catch {
    return false;
  }
}

function dismiss(key) {
  try {
    localStorage.setItem(key, 'dismissed');
  } catch {}
}

/**
 * The home page's offer to switch reminders on, once the day's reviews are done and while this
 * device is not subscribed. The page is drawn without waiting for the server: a hidden
 * placeholder is swapped for the card when the answer comes, if the page is still showing.
 */
function reminderOffer(all, now) {
  const state = pushState();
  // The iPhone card covers offline use as well as reminders, so it shows whatever the day's reviews.
  if (state === 'ios-install') return dismissed(IOS_HINT_KEY) ? null : iosHintCard();
  const due = all.reduce((total, { c }) => total + c.total, 0);
  if (due > 0 || store.stats(now).reviewedToday === 0) return null;
  if (state !== 'ready' || dismissed(OFFER_KEY)) return null;
  if (reminders.data) return reminders.data.subscribed ? null : offerCard(reminders.data);
  const placeholder = h('div', { hidden: true });
  loadReminders()
    .then((data) => {
      if (placeholder.isConnected && !data.subscribed) placeholder.replaceWith(offerCard(data));
    })
    .catch(() => {});
  return placeholder;
}

function offerCard(data) {
  const { minute, followup } = reminderSettings(data);
  const line = followup ? `One reminder at ${clockTime(minute)}, and one more later if you haven't studied.` : `One reminder at ${clockTime(minute)}.`;
  const notNow = h('button', { class: 'btn ghost', type: 'button', onclick: () => {
    dismiss(OFFER_KEY);
    card.remove();
  } }, 'Not now');
  const remind = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    notNow.disabled = remind.disabled = true;
    try {
      await turnOnReminders(data);
    } catch (error) {
      notNow.disabled = remind.disabled = false;
      return reminderError(error, "Couldn't turn reminders on. Try again.");
    }
    toast('Reminders are on.');
    card.remove();
  } }, 'Remind me');
  const card = h(
    'section',
    { class: 'reminder-offer', 'aria-label': 'Reminders' },
    h('div', { class: 'reminder-offer-text' }, h('h2', null, 'Want a nudge when cards are waiting?'), h('p', null, line)),
    h('div', { class: 'reminder-offer-actions' }, notNow, remind),
  );
  return card;
}

function iosHintCard() {
  const card = h(
    'section',
    { class: 'reminder-offer', 'aria-label': 'Offline and reminders' },
    h('div', { class: 'reminder-offer-text' }, h('p', null, IOS_HINT)),
    h('div', { class: 'reminder-offer-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => {
      dismiss(IOS_HINT_KEY);
      card.remove();
    } }, 'Got it')),
  );
  return card;
}

// The Reminders screen asks the server again each time it opens; `fresh` is cleared on leaving.
const remindersScreen = { fresh: false, error: false, saving: Promise.resolve() };

async function openRemindersScreen() {
  remindersScreen.fresh = true;
  remindersScreen.error = false;
  forgetReminders();
  try {
    await loadReminders();
  } catch (error) {
    if (error.message === 'signed-out') return location.reload();
    remindersScreen.error = isNetworkError(error) ? 'network' : true;
  }
  if (route().view === 'reminders') render();
}

/** Draw the Reminders screen again, if it is still the one showing. */
const redrawReminders = () => route().view === 'reminders' && render();

/** What this device can do, in a line: on, off, blocked, not available, or the iPhone hint. */
function deviceStateText(state, subscribed) {
  if (state === 'denied') return "Blocked by the browser. Allow notifications for this site in the browser's settings.";
  if (subscribed) return 'On';
  if (state === 'unsupported') return 'Not available in this browser.';
  if (state === 'ios-install') return IOS_HINT;
  return 'Off';
}

/** The Reminders screen: this device's switch, the shared schedule and language, and a test. */
function renderReminders() {
  if (!remindersScreen.fresh) openRemindersScreen();
  const data = reminders.data;
  const head = h('div', { class: 'page-head' }, h('h1', null, 'Reminders'));
  let body;
  if (remindersScreen.error) {
    body = h('div', { class: 'empty' }, h('h2', null, remindersScreen.error === 'network' ? NEEDS_CONNECTION : 'Could not load this page'), h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: openRemindersScreen }, 'Try again')));
  } else if (!data) {
    body = h('p', { class: 'admin-empty' }, 'Loading…');
  } else {
    body = remindersForm(data);
  }
  app.replaceChildren(h('div', { class: 'page' }, topbar('Reminders'), head, body));
}

function remindersForm(data) {
  const state = pushState();
  const settings = reminderSettings(data);

  // Each change is saved straight away, one after another so a quick second change is not lost
  // to the first. A failure says so and shows again what the server has.
  const save = (change) => {
    const next = { ...reminderSettings(data), ...change, tz: timeZone() };
    data.settings = next;
    remindersScreen.saving = remindersScreen.saving
      .then(() => api.reminders.save(next))
      .then(({ settings: saved }) => data.settings === next && (data.settings = saved))
      .catch((error) => {
        reminderError(error, "Couldn't save your reminders. Try again.");
        openRemindersScreen();
      });
  };

  const onDevice = h('input', {
    type: 'checkbox',
    role: 'switch',
    checked: data.subscribed,
    // Off can always be chosen; on needs a browser that can subscribe.
    disabled: !data.subscribed && state !== 'ready',
    onchange: async () => {
      onDevice.disabled = true;
      try {
        if (onDevice.checked) {
          await turnOnReminders(data);
          toast('Reminders are on.');
        } else {
          await api.reminders.removeDevice(data.endpoint);
          Object.assign(data, { endpoint: null, subscribed: false });
          await unsubscribe().catch(() => {});
        }
      } catch (error) {
        reminderError(error, "Couldn't save your reminders. Try again.");
      }
      redrawReminders();
    },
  });
  const time = h('input', {
    type: 'time',
    step: 60,
    required: true,
    value: timeValue(settings.minute),
    onchange: () => time.value && save({ minute: minuteOf(time.value) }),
  });
  const followup = h('input', { type: 'checkbox', checked: settings.followup, onchange: () => save({ followup: followup.checked }) });
  const lang = h(
    'select',
    { onchange: () => save({ lang: lang.value }) },
    HELP_LANGS.map(([code, label]) => h('option', { value: code, selected: code === settings.lang }, label)),
  );
  const test = h('button', {
    class: 'btn',
    type: 'button',
    disabled: !data.subscribed,
    onclick: async () => {
      test.disabled = true;
      try {
        await api.reminders.test(data.endpoint);
      } catch (error) {
        if (error.message === 'signed-out') return location.reload();
        if (needsConnection(error)) {
          test.disabled = false;
          return;
        }
        if (error.message === 'not-subscribed') {
          toast('This device is no longer subscribed. Turn reminders on again.');
          return openRemindersScreen();
        }
        toast(error.message === 'rate-limited' ? 'Too many tests. Try again in an hour.' : "The test couldn't be sent. Try again later.");
      }
      test.disabled = false;
    },
  }, icon('bell'), 'Send a test');

  return h(
    'div',
    { class: 'reminders' },
    h(
      'section',
      { class: 'reminders-device' },
      h('label', { class: 'check' }, onDevice, 'Reminders on this device'),
      h('p', { class: 'field-note reminders-state', role: 'status' }, deviceStateText(state, data.subscribed)),
    ),
    h(
      'section',
      { class: 'reminders-schedule' },
      h('label', { class: 'field' }, h('span', null, 'Time'), time),
      h('label', { class: 'check' }, followup, "Remind me again later if I haven't studied"),
      h('label', { class: 'field reminders-lang' }, h('span', null, 'Language of the reminders'), lang),
      h('small', { class: 'field-note' }, 'Time, follow-up and language apply to all your devices.'),
    ),
    h('div', { class: 'reminders-test' }, test),
  );
}

// ---- Admin ----------------------------------------------------------------
// People, invite codes and the decks the admin gives. Loaded from the server on arrival and
// after each change; `fresh` is cleared on leaving, so coming back loads it again.

const adminState = { data: null, fresh: false, error: false };
const listFormat = new Intl.ListFormat(undefined, { type: 'conjunction' });

async function loadAdmin() {
  adminState.fresh = true;
  try {
    const [users, invites, decks, progress] = await Promise.all([api.admin.users(), api.admin.invites(), api.admin.decks(), api.admin.progress()]);
    adminState.data = { users, invites, decks, progress };
    adminState.error = false;
  } catch (error) {
    // The session ended, perhaps by resetting your own password: log in again.
    if (error.message === 'signed-out') return location.reload();
    adminState.error = isNetworkError(error) ? 'network' : true;
  }
  if (route().view === 'admin' && !document.querySelector('dialog[open]')) render();
}

/** Run an admin change, say `done` (or what `done` makes of its result), then load the screen again. */
async function adminChange(change, done) {
  let result;
  try {
    result = await change();
  } catch (error) {
    if (!needsConnection(error)) toast('Could not save that. Try again.');
    return;
  }
  toast(typeof done === 'function' ? done(result) : done);
  await loadAdmin();
}

const adminRow = (main, meta, ...actions) =>
  h('li', { class: 'admin-row' }, h('div', { class: 'admin-main' }, main, h('span', { class: 'admin-meta' }, meta)), h('div', { class: 'admin-actions' }, actions));

function openResetDialog(user) {
  const password = h('input', { type: 'password', name: 'password', required: true, minLength: 8, autocomplete: 'new-password' });
  const error = h('p', { class: 'auth-error', role: 'alert' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Set password');
  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        submit.disabled = true;
        error.textContent = '';
        try {
          await api.admin.resetPassword(user.id, password.value);
        } catch (err) {
          error.textContent = err.message === 'not-found' ? 'That account no longer exists.' : authMessage(err);
          submit.disabled = false;
          return;
        }
        dialog.close();
        toast(`Password changed for ${user.name}`);
      },
    },
    h('label', { class: 'field' }, h('span', null, 'New password'), password, h('small', null, `${user.name} is logged out everywhere and logs in with this password.`)),
    error,
    h('div', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), submit),
  );
  const dialog = modal(`Reset password for ${user.name}`, form, { narrow: true, onclose: render });
  password.focus();
}

/** Delete someone's account. It cannot be undone, so their username is typed to confirm it. */
function openDeleteUserDialog(user) {
  const typed = h('input', { type: 'text', name: 'confirm-username', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, oninput: () => (submit.disabled = !matches()) });
  const matches = () => typed.value.trim().toLowerCase() === user.username.toLowerCase();
  const error = h('p', { class: 'auth-error', role: 'alert' });
  const submit = h('button', { class: 'btn danger', type: 'submit', disabled: true }, 'Delete account');
  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        if (!matches()) return;
        submit.disabled = true;
        error.textContent = '';
        try {
          await api.admin.deleteUser(user.id);
        } catch (err) {
          // Already gone, perhaps deleted on another device: that is what was asked for.
          if (err.message !== 'not-found') {
            error.textContent = isNetworkError(err) ? NEEDS_CONNECTION : 'Could not delete the account. Try again.';
            submit.disabled = false;
            return;
          }
        }
        dialog.close();
        toast(`${user.name}’s account is deleted`);
        await loadAdmin();
      },
    },
    h('p', { class: 'message' }, `This deletes ${user.name}’s own decks and cards, their progress on every deck, and their study history, and logs them out everywhere. It cannot be undone. Decks you gave them stay yours.`),
    h('label', { class: 'field' }, h('span', null, `Type ${user.username} to confirm`), typed),
    error,
    h('div', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), submit),
  );
  const dialog = modal(`Delete ${user.name}’s account?`, form, { narrow: true, onclose: render });
  typed.focus();
}

function openGiveDialog(deck, users) {
  const people = users.filter((u) => u.id !== account.id);
  const had = new Set(deck.recipients.filter((r) => r.active).map((r) => r.userId));
  const boxes = people.map((u) => h('input', { type: 'checkbox', value: u.id, checked: had.has(u.id) }));
  const nameOf = (id) => people.find((u) => u.id === id).name;
  // On an Urdu deck the admin sets what each person's front shows. Only someone who has the deck
  // can be set. '' means it was never set, so the person's own choice stands.
  const FRONT_LABELS = { en: 'English', ur: 'Urdu', both: 'Both' };
  const hadFront = new Map(deck.recipients.map((r) => [r.userId, r.front ?? '']));
  const frontPicks = deck.urdu
    ? people.map((u, i) => {
        const was = hadFront.get(u.id) ?? '';
        const options = [...(was === '' ? [['', 'Their choice']] : []), ...Object.entries(FRONT_LABELS)];
        const pick = h(
          'select',
          { disabled: !boxes[i].checked, 'aria-label': `Front for ${u.name}` },
          options.map(([value, label]) => h('option', { value, selected: value === was }, label)),
        );
        boxes[i].addEventListener('change', () => (pick.disabled = !boxes[i].checked));
        return pick;
      })
    : [];
  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        const now = new Set(boxes.filter((box) => box.checked).map((box) => box.value));
        const added = [...now].filter((id) => !had.has(id));
        const removed = [...had].filter((id) => !now.has(id));
        // Only the people who have the deck after saving can have their front set.
        const switched = frontPicks
          .map((pick, i) => ({ id: boxes[i].value, front: pick.value }))
          .filter(({ id, front }) => now.has(id) && front !== '' && front !== (hadFront.get(id) ?? ''));
        dialog.close();
        if (!added.length && !removed.length && !switched.length) return;
        const said = [
          added.length && `Given to ${listFormat.format(added.map(nameOf))}`,
          removed.length && `taken back from ${listFormat.format(removed.map(nameOf))}`,
          ...Object.entries(FRONT_LABELS).map(([front, label]) => {
            const who = switched.filter((s) => s.front === front).map((s) => nameOf(s.id));
            return who.length > 0 && `${label} on the front for ${listFormat.format(who)}`;
          }),
        ].filter(Boolean);
        const toastText = said.join(', ');
        await adminChange(async () => {
          if (added.length) await api.admin.assign(deck.id, added);
          if (removed.length) await api.admin.unassign(deck.id, removed);
          for (const { id, front } of switched) await api.admin.setFront(deck.id, id, front);
        }, toastText[0].toUpperCase() + toastText.slice(1));
      },
    },
    people.length
      ? [
          h('p', { class: 'message' }, 'They study it with their own progress and cannot change its cards. Taking it back hides it from them and keeps their progress.'),
          h(
            'div',
            { class: 'give-list' },
            people.map((u, i) =>
              h(
                'div',
                { class: 'give-row' },
                h('label', { class: 'check' }, boxes[i], h('span', null, u.name, ' ', h('span', { class: 'give-user' }, u.username))),
                frontPicks[i] && h('label', { class: 'give-urdu' }, h('span', null, 'Front'), frontPicks[i]),
              ),
            ),
          ),
        ]
      : h('p', { class: 'message' }, 'No one else has an account yet. Make an invite code and send it to them.'),
    h(
      'div',
      { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      people.length > 0 && h('button', { class: 'btn primary', type: 'submit' }, 'Save'),
    ),
  );
  const dialog = modal(`Give “${deck.name}” to…`, form, { narrow: true, onclose: render });
  boxes[0]?.focus();
}

/**
 * Give a whole folder: every deck in it, with its folders made on each person's home page. Ticked
 * people have all of it. Anyone with only part says so, with a half-ticked box: left alone it
 * changes nothing, ticked it gives the rest, and unticked it takes back what they have.
 */
async function openGiveFolderDialog(folder) {
  let users;
  let status;
  try {
    // The server gives what it holds, so what was just moved or made must reach it first.
    await store.flush();
    if (!store.storageInfo().ok) throw new TypeError('not saved');
    [users, status] = await Promise.all([api.admin.users(), api.admin.folder(folder.id)]);
  } catch (error) {
    if (!needsConnection(error)) toast('Could not open that. Try again.');
    return;
  }
  const people = users.filter((u) => u.id !== account.id);
  const has = new Map(status.people.map((p) => [p.userId, p]));
  const complete = (id) => status.decks > 0 && has.get(id)?.decks === status.decks && has.get(id).folder;
  const note = (id) => {
    const p = has.get(id);
    if (!p?.decks || complete(id)) return null;
    return p.decks === status.decks ? 'Has the decks, not the folder' : `Has ${p.decks} of ${plural(status.decks, 'deck')}`;
  };
  const boxes = people.map((u) => h('input', { type: 'checkbox', value: u.id, checked: complete(u.id), indeterminate: Boolean(note(u.id)) }));
  const names = (ids) => listFormat.format(ids.map((id) => people.find((u) => u.id === id).name));
  const close = () => dialog.close();
  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        const added = boxes.filter((box) => box.checked && !complete(box.value)).map((box) => box.value);
        const removed = boxes.filter((box) => !box.checked && !box.indeterminate && has.get(box.value)?.decks > 0).map((box) => box.value);
        close();
        if (!added.length && !removed.length) return;
        try {
          if (added.length) await api.admin.giveFolder(folder.id, added);
          if (removed.length) await api.admin.takeFolderBack(folder.id, removed);
        } catch (error) {
          if (!needsConnection(error)) toast('Could not save that. Try again.');
          return;
        }
        toast(
          [added.length && `“${folder.name}” given to ${names(added)}`, removed.length && `${added.length ? 'taken' : `“${folder.name}” taken`} back from ${names(removed)}`]
            .filter(Boolean)
            .join(', '),
        );
      },
    },
    !status.decks
      ? h('p', { class: 'message' }, 'This folder has no decks of yours to give. Hidden decks are left out.')
      : people.length
        ? [
            h('p', { class: 'message' }, `They get every deck in it (${status.decks.toLocaleString()}), in the same folders, and study with their own progress. Decks you add to the folder later are not given until you come back here. Taking it back hides its decks from them and keeps their progress.`),
            h(
              'div',
              { class: 'give-list' },
              people.map((u, i) =>
                h('div', { class: 'give-row' }, h('label', { class: 'check' }, boxes[i], h('span', null, u.name, ' ', h('span', { class: 'give-user' }, u.username))), note(u.id) && h('span', { class: 'give-user' }, note(u.id))),
              ),
            ),
          ]
        : h('p', { class: 'message' }, 'No one else has an account yet. Make an invite code and send it to them.'),
    h(
      'div',
      { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: close }, status.decks && people.length ? 'Cancel' : 'Close'),
      status.decks > 0 && people.length > 0 && h('button', { class: 'btn primary', type: 'submit' }, 'Save'),
    ),
  );
  const dialog = modal(`Give “${folder.name}” to…`, form, { narrow: true, onclose: render });
  boxes[0]?.focus();
}

function copyCode(code) {
  const copied = navigator.clipboard?.writeText(code) ?? Promise.reject();
  copied.then(() => toast(`Copied ${code}`), () => toast(`Could not copy. The code is ${code}`));
}

function peopleSection({ users }) {
  return h(
    'section',
    { class: 'admin-section', 'aria-label': 'People' },
    h('div', { class: 'section-head' }, h('h2', null, 'People')),
    h(
      'ul',
      { class: 'admin-list' },
      users.map((u) =>
        adminRow(
          h('b', null, u.name),
          u.role === 'admin' ? `${u.username} · admin` : u.username,
          h('button', { class: 'btn', type: 'button', onclick: () => openResetDialog(u) }, icon('key'), 'Reset password'),
          u.role !== 'admin' && iconButton('trash', `Delete ${u.name}’s account`, () => openDeleteUserDialog(u), 'danger'),
        ),
      ),
    ),
  );
}

function invitesSection({ invites }) {
  const active = invites.filter((invite) => !invite.revoked && invite.usesLeft > 0);
  const uses = h('input', { type: 'number', required: true, min: 1, max: 20, step: 1, value: 1, 'aria-label': 'Uses' });
  return h(
    'section',
    { class: 'admin-section', 'aria-label': 'Invite codes' },
    h(
      'div',
      { class: 'section-head' },
      h('h2', null, 'Invite codes'),
      h(
        'form',
        {
          class: 'actions invite-new',
          onsubmit: (e) => {
            e.preventDefault();
            adminChange(() => api.admin.createInvite(Number(uses.value)), ({ code }) => `Invite code ${code} made`);
          },
        },
        h('label', { class: 'uses' }, h('span', null, 'Uses'), uses),
        h('button', { class: 'btn primary', type: 'submit' }, icon('plus'), 'New invite code'),
      ),
    ),
    h(
      'ul',
      { class: 'admin-list' },
      active.length
        ? active.map((invite) =>
            adminRow(
              h('b', { class: 'invite-code' }, invite.code),
              `${plural(invite.usesLeft, 'use')} left · made ${shortDate.format(invite.created)}`,
              iconButton('copy', `Copy ${invite.code}`, () => copyCode(invite.code)),
              iconButton('close', `Revoke ${invite.code}`, () => adminChange(() => api.admin.revokeInvite(invite.code), `Invite code ${invite.code} revoked`), 'danger'),
            ),
          )
        : h('li', { class: 'admin-empty' }, 'No active invite codes. Make one to let someone sign up.'),
    ),
  );
}

function decksSection({ decks, users }) {
  const given = (deck) => {
    const names = deck.recipients.filter((r) => r.active).map((r) => r.name);
    return names.length ? `Given to ${listFormat.format(names)}` : 'Not given to anyone';
  };
  return h(
    'section',
    { class: 'admin-section', 'aria-label': 'Your decks' },
    h('div', { class: 'section-head' }, h('h2', null, 'Your decks')),
    h(
      'ul',
      { class: 'admin-list' },
      decks.length
        ? decks.map((deck) =>
            adminRow(
              h('b', null, deck.name),
              `${plural(deck.cards, 'card')} · ${given(deck)}`,
              h('button', { class: 'btn', type: 'button', onclick: () => openGiveDialog(deck, users) }, icon('share'), 'Give to…'),
            ),
          )
        : h('li', { class: 'admin-empty' }, 'You have no decks yet.'),
    ),
  );
}

// ---- Progress (admin only) -----------------------------------------------
// How each person is getting on. Days are counted in this device's time, like Stats.

const STATUS_LABELS = { known: 'known well', learning: 'learning', struggling: 'struggling', waiting: 'waiting', reserve: 'on reserve' };
const relativeDays = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

/** "today", "yesterday", "5 days ago" or "never", for a day key like '2026-01-31'. */
function lastStudiedText(key) {
  if (!key) return 'never';
  const [y, m, d] = key.split('-').map(Number);
  const days = Math.round((dayStart(Date.now()) - dayStart(new Date(y, m - 1, d, 12).getTime())) / DAY);
  return relativeDays.format(-days, 'day');
}

/** A row of small squares, one per day, filled on days with answers. */
function dayStrip(days) {
  return h(
    'span',
    { class: 'day-strip', role: 'img', 'aria-label': `Studied on ${plural(days.filter((d) => d.n).length, 'day')} of the last ${days.length}` },
    days.map((d) => withTip(h('i', { class: d.n ? 'on' : '' }), d.n ? plural(d.n, 'answer') : 'No answers', d.key)),
  );
}

/** One bar split by status: known well, learning, struggling, waiting, then the reserve. */
function progressBar(p) {
  const parts = ['known', 'learning', 'struggling', 'waiting', 'reserve'];
  return h(
    'span',
    { class: 'prog-bar', role: 'img', 'aria-label': `${p.known} known well, ${p.learning} learning, ${p.struggling} struggling, ${p.waiting} waiting, ${p.reserve} on reserve` },
    parts.map((part) => p[part] > 0 && h('i', { class: `prog-${part}`, style: `flex-grow: ${p[part]}` })),
  );
}

/**
 * `build()`, or `fallback()` when it throws: one bad value in a person's hand-made data then
 * shows as "—" in its own row instead of leaving the whole admin page blank.
 */
function guarded(build, fallback) {
  try {
    return build();
  } catch (error) {
    console.error('Could not show a row:', error);
    return fallback();
  }
}

const textOr = (value) => (typeof value === 'string' && value ? value : '—');

function progressSection({ progress }) {
  return h(
    'section',
    { class: 'admin-section', 'aria-label': 'Progress' },
    h('div', { class: 'section-head' }, h('h2', null, 'Progress')),
    h(
      'ul',
      { class: 'admin-list progress-list' },
      progress.map((p) => guarded(() => {
        const r = recentStudy(p.daily, Date.now());
        const learned = sum(p.decks.map((d) => d.learned));
        const total = sum(p.decks.map((d) => d.total));
        return h(
          'li',
          null,
          h(
            'a',
            { class: 'progress-row', href: `#/admin/${encodeURIComponent(p.user.id)}` },
            h('b', { class: 'progress-name' }, p.user.name),
            dayStrip(r.last14),
            h('span', { class: 'progress-fact' }, r.streak ? `${r.streak}-day streak` : 'no streak'),
            h('span', { class: 'progress-fact' }, total ? `${learned.toLocaleString()} of ${total.toLocaleString()} learned` : 'no decks yet'),
            h('span', { class: 'progress-fact muted' }, `last studied ${lastStudiedText(r.lastStudied)}`),
            h('span', { class: 'progress-fact muted' }, p.reminders ? 'reminders on' : 'reminders off'),
          ),
        );
      }, () => h('li', null, h('span', { class: 'progress-row' }, h('b', { class: 'progress-name' }, textOr(p?.user?.name)), h('span', { class: 'progress-fact muted' }, '—'))))),
    ),
  );
}

const personState = { id: null, data: null, error: false, query: '' };

async function loadPerson(id) {
  personState.id = id;
  personState.data = null;
  personState.error = false;
  personState.query = '';
  try {
    personState.data = await api.admin.personProgress(id);
  } catch (error) {
    if (error.message === 'signed-out') return location.reload();
    personState.error = isNetworkError(error) ? 'network' : true;
  }
  if (route().view === 'admin' && personState.id === id) render();
}

function renderPerson(id) {
  if (account.role !== 'admin') return;
  if (personState.id !== id) loadPerson(id);
  const p = personState.data;
  const back = h('a', { class: 'btn', href: '#/admin' }, icon('back'), 'Admin');
  if (!p) {
    app.replaceChildren(
      h(
        'div',
        { class: 'page' },
        topbar(),
        h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Progress')), back),
        personState.error
          ? h('div', { class: 'empty' }, h('h2', null, personState.error === 'network' ? NEEDS_CONNECTION : 'Could not load this person'), h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => loadPerson(id) }, 'Try again')))
          : h('p', { class: 'admin-empty' }, 'Loading…'),
      ),
    );
    return;
  }
  const now = Date.now();
  const summary = guarded(() => {
    const r = recentStudy(p.daily, now);
    const right = rightShare(p.log, null, now);
    return [
      `Studied ${r.daysIn30} of the last 30 days`,
      r.streak ? `${r.streak}-day streak` : 'no streak',
      `${plural(r.answersIn7, 'answer')} this week`,
      `${plural(r.answersIn30, 'answer')} in 30 days`,
      right !== null && `right ${Math.round(right * 100)}% of the time`,
      `last studied ${lastStudiedText(r.lastStudied)}`,
    ].filter(Boolean);
  }, () => ['—']);

  const decks = p.decks.map((d) => guarded(() => {
    const share = rightShare(p.log, d.id, now);
    return h(
      'div',
      { class: 'person-deck' },
      h('h3', null, d.name, d.assigned ? h('span', { class: 'muted' }, ' · given by ', d.from) : h('span', { class: 'muted' }, ' · their own')),
      progressBar(d),
      h(
        'p',
        { class: 'muted' },
        [
          `${d.known.toLocaleString()} known well`,
          `${d.learning.toLocaleString()} learning`,
          `${d.struggling.toLocaleString()} struggling`,
          `${d.waiting.toLocaleString()} waiting`,
          `${d.reserve.toLocaleString()} on reserve`,
        ].join(' · '),
        h('br'),
        `Pulled in ${d.pulledIn.toLocaleString()} of ${d.total.toLocaleString()} cards`,
        share !== null ? ` · right ${Math.round(share * 100)}% of the time in the last 30 days` : '',
      ),
    );
  }, () => h('div', { class: 'person-deck' }, h('h3', null, textOr(d?.name)), h('p', { class: 'muted' }, '—'))));

  const deckName = Object.fromEntries(p.decks.map((d) => [d.id, d.name]));
  const order = { struggling: 0, learning: 1, known: 2 };
  const list = h('ul', { class: 'person-cards' });
  const drawCards = () => {
    const q = personState.query.trim().toLowerCase();
    const cardText = (c) => guarded(() => `${speechText(c.front)} ${speechText(c.back)}`.toLowerCase(), () => '');
    const shown = p.cards
      .filter((c) => !q || cardText(c).includes(q))
      .sort((a, b) => order[a.status] - order[b.status] || b.lapses - a.lapses || a.due - b.due);
    list.replaceChildren(
      ...(shown.length
        ? shown.map((c) => guarded(() =>
            h(
              'li',
              null,
              h('span', { class: 'person-card-text' }, speechText(c.front), h('span', { class: 'muted' }, ' → '), speechText(c.back)),
              h(
                'span',
                { class: `person-card-status status-${c.status}` },
                STATUS_LABELS[c.status],
                c.lapses ? ` · forgot ${c.lapses}×` : '',
                ` · due ${lastStudiedText(store.dayKey(c.due))}`,
                p.decks.length > 1 ? ` · ${deckName[c.deckId] ?? ''}` : '',
              ),
            ),
          () => h('li', { class: 'muted' }, '—')))
        : [h('li', { class: 'muted' }, p.cards.length ? 'No cards match.' : 'No cards started yet.')]),
    );
  };
  drawCards();
  const search = h('input', {
    type: 'search',
    placeholder: 'Search cards',
    'aria-label': 'Search cards',
    value: personState.query,
    oninput: () => {
      personState.query = search.value;
      drawCards();
    },
  });

  app.replaceChildren(
    h(
      'div',
      { class: 'page' },
      topbar(),
      h('div', { class: 'page-head' }, h('div', null, h('h1', null, p.user.name), h('p', { class: 'sub' }, summary.join(' · '))), back),
      activityPanel({ perDay: p.daily }, new Date(dayStart(now)), null).section,
      h('section', { class: 'admin-section', 'aria-label': 'Decks' }, h('div', { class: 'section-head' }, h('h2', null, 'Decks')), decks.length ? decks : h('p', { class: 'muted' }, 'No decks yet.')),
      h(
        'section',
        { class: 'admin-section', 'aria-label': 'Cards started' },
        h('div', { class: 'section-head' }, h('h2', null, `Cards started (${p.cards.length.toLocaleString()})`)),
        h('div', { class: 'search person-search' }, icon('search'), search),
        list,
      ),
    ),
  );
}

function renderAdmin() {
  if (!adminState.fresh) loadAdmin();
  const d = adminState.data;
  const body = d
    ? [progressSection(d), peopleSection(d), invitesSection(d), decksSection(d)]
    : adminState.error
      ? h('div', { class: 'empty' }, h('h2', null, adminState.error === 'network' ? NEEDS_CONNECTION : 'Could not load this page'), h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: loadAdmin }, 'Try again')))
      : h('p', { class: 'admin-empty' }, 'Loading…');
  app.replaceChildren(
    h(
      'div',
      { class: 'page' },
      topbar(),
      h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Admin'), h('p', { class: 'sub' }, 'People, invite codes and the decks you give.'))),
      body,
    ),
  );
}

// ---- Knowledge graphs -----------------------------------------------------
// Every graph on a tile of its own, opening the graph's page (a page beside the app, so in a new
// tab). The admin sees them all and shares them; anyone else sees the ones shared with them.

// `query` is what is typed in the search, and `found` the answer to `foundFor`.
const graphsScreen = { data: null, fresh: false, error: false, query: '', found: null, foundFor: '' };

async function loadGraphs() {
  graphsScreen.fresh = true;
  try {
    const [graphs, users] = await Promise.all([api.graphs(), account.role === 'admin' ? api.admin.users() : []]);
    graphsScreen.data = { graphs, people: users.filter((u) => u.id !== account.id) };
    graphsScreen.error = false;
  } catch (error) {
    if (error.message === 'signed-out') return location.reload();
    graphsScreen.error = isNetworkError(error) ? 'network' : true;
  }
  if (route().view === 'graphs' && !document.querySelector('dialog[open]')) render();
}

const graphUrl = (graph) => new URL(`${graph.id}/`, location.href).href;

/** A graph's shape in small: a coloured row for each area, running right as skills build on others. */
function graphMap(graph) {
  const [width, height] = graph.joined ? [960, 170] : [440, 130];
  const bars = mapBars(graph.lanes, width, height);
  const el = h('div', { class: 'graph-map', 'aria-hidden': 'true' });
  el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${bars
    .map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="1.5" style="fill:${b.color}"/>`)
    .join('')}</svg>`;
  return el;
}

function graphTile(graph, people) {
  const shared = people.filter((p) => graph.people?.includes(p.id)).map((p) => p.name);
  return h(
    'li',
    { class: `graph-tile${graph.joined ? ' joined' : ''}` },
    graphMap(graph),
    h(
      'div',
      { class: 'graph-text' },
      h('h2', null, h('a', { href: `${graph.id}/`, target: '_blank', rel: 'noopener' }, graph.name)),
      h('p', { class: 'graph-meta' }, `${plural(graph.skills, 'skill')} in ${plural(graph.lanes.length, graph.joined ? 'subject' : 'area')}`),
      h('p', { class: 'graph-areas' }, graph.lanes.map((lane) => lane.name).join(' · ')),
    ),
    account.role === 'admin' &&
      h(
        'div',
        { class: 'graph-foot' },
        h('span', null, shared.length ? `Shared with ${listFormat.format(shared)}` : 'Not shared with anyone yet'),
        h('button', { class: 'btn', type: 'button', 'aria-label': `Share ${graph.name}`, onclick: () => openShareGraph(graph, people) }, icon('share'), 'Share'),
      ),
  );
}

/** Share a graph: its link, for anyone, and which people here have it on their own page. */
function openShareGraph(graph, people) {
  const url = graphUrl(graph);
  const link = h('input', { type: 'text', readOnly: true, value: url, 'aria-label': 'Link', onfocus: () => link.select() });
  const copy = () =>
    (navigator.clipboard?.writeText(url) ?? Promise.reject()).then(
      () => toast('Link copied'),
      () => {
        link.focus();
        toast('Could not copy. The link is selected, to copy yourself.');
      },
    );
  const send = () => navigator.share({ title: `${graph.name} knowledge graph`, url }).catch(() => {});
  const boxes = people.map((p) => h('input', { type: 'checkbox', value: p.id, checked: graph.people.includes(p.id) }));
  const save = h('button', { class: 'btn primary', type: 'submit' }, 'Save');
  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        const now = boxes.filter((box) => box.checked).map((box) => box.value);
        save.disabled = true;
        try {
          await api.admin.shareGraph(graph.id, now);
        } catch (error) {
          save.disabled = false;
          if (!needsConnection(error)) toast('Could not save that. Try again.');
          return;
        }
        dialog.close();
        const names = people.filter((p) => now.includes(p.id)).map((p) => p.name);
        toast(names.length ? `${graph.name} is shared with ${listFormat.format(names)}` : `${graph.name} is not shared with anyone here`);
        await loadGraphs();
      },
    },
    h('h3', { class: 'share-head' }, 'Send a link'),
    h('p', { class: 'message' }, 'Anyone who has the link can open this graph, without an account.'),
    h(
      'div',
      { class: 'share-link' },
      link,
      h('button', { class: 'btn', type: 'button', onclick: copy }, 'Copy link'),
      navigator.share && h('button', { class: 'btn', type: 'button', onclick: send }, 'Send…'),
    ),
    h('h3', { class: 'share-head' }, 'Share with people on Dohrao'),
    people.length
      ? [
          h('p', { class: 'message' }, 'It appears on their Knowledge graphs page. Unticking someone takes it off that page; the link still works.'),
          h('div', { class: 'give-list' }, people.map((p, i) => h('div', { class: 'give-row' }, h('label', { class: 'check' }, boxes[i], h('span', null, p.name, ' ', h('span', { class: 'give-user' }, p.username)))))),
        ]
      : h('p', { class: 'message' }, 'No one else has an account yet.'),
    h('div', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, people.length ? 'Cancel' : 'Close'), people.length > 0 && save),
  );
  const dialog = modal(`Share “${graph.name}”`, form, { narrow: true, onclose: render });
}

/** The skills found, each opening its graph at that skill. */
function graphResults({ total, results }, query) {
  if (!results.length) return h('p', { class: 'admin-empty' }, `No skill matches “${query}”.`);
  return [
    h(
      'ul',
      { class: 'skill-results' },
      results.map((s) =>
        h(
          'li',
          null,
          h(
            'a',
            { href: `${s.graph}/#${encodeURIComponent(s.id)}`, target: '_blank', rel: 'noopener' },
            h('span', { class: 'skill-dot', style: `background: ${laneColor(s.lane)}` }),
            h('span', { class: 'skill-main' }, h('b', null, s.name), h('span', { class: 'skill-about' }, s.description), h('span', { class: 'skill-where' }, s.where)),
            h('span', { class: 'skill-graph' }, s.graphName),
          ),
        ),
      ),
    ),
    total > results.length && h('p', { class: 'graph-more' }, `${(total - results.length).toLocaleString()} more. Keep typing to narrow it down.`),
  ];
}

/** The search over every graph on the page, and what it finds in place of the tiles. */
function graphSearch(d) {
  const tiles = h('ul', { class: 'graph-tiles' }, d.graphs.map((g) => graphTile(g, d.people)));
  const body = h('div', null);
  const status = h('p', { class: 'sr-only', role: 'status' });
  const input = h('input', { type: 'search', value: graphsScreen.query, placeholder: 'Search skills in every graph', 'aria-label': 'Search skills in every graph', autocomplete: 'off', spellcheck: false, maxLength: 200 });
  const show = () => {
    const query = graphsScreen.query.trim();
    if (!query) {
      status.textContent = '';
      return body.replaceChildren(tiles);
    }
    if (graphsScreen.found && graphsScreen.foundFor === query) {
      status.textContent = `${plural(graphsScreen.found.total, 'skill')} found`;
      body.replaceChildren(...[graphResults(graphsScreen.found, query)].flat().filter(Boolean));
    }
  };
  let timer;
  const find = async () => {
    clearTimeout(timer);
    const query = graphsScreen.query.trim();
    if (query && query !== graphsScreen.foundFor) {
      try {
        const found = await api.searchGraphs(query);
        if (query !== graphsScreen.query.trim()) return; // typed on since
        Object.assign(graphsScreen, { found, foundFor: query });
      } catch (error) {
        if (error.message === 'signed-out') return location.reload();
        if (query !== graphsScreen.query.trim()) return;
        return body.replaceChildren(h('p', { class: 'admin-empty' }, isNetworkError(error) ? NEEDS_CONNECTION : 'Could not search. Try again.'));
      }
    }
    show();
  };
  input.addEventListener('input', () => {
    graphsScreen.query = input.value;
    clearTimeout(timer);
    if (input.value.trim()) timer = setTimeout(find, 150);
    else show();
  });
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = graphsScreen.query = '';
      show();
    } else if (e.key === 'Enter' && input.value.trim()) {
      e.preventDefault();
      await find();
      body.querySelector('.skill-results a')?.focus();
    }
  });
  show();
  return [h('div', { class: 'search graph-search' }, icon('search'), input), status, body];
}

function renderGraphs() {
  if (!graphsScreen.fresh) loadGraphs();
  const d = graphsScreen.data;
  const admin = account.role === 'admin';
  const empty = (title, ...rest) => h('div', { class: 'empty' }, h('h2', null, title), rest);
  const body = graphsScreen.error
    ? empty(graphsScreen.error === 'network' ? NEEDS_CONNECTION : 'Could not load this page', h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: loadGraphs }, 'Try again')))
    : !d
      ? h('p', { class: 'admin-empty' }, 'Loading…')
      : d.graphs.length
        ? graphSearch(d)
        : empty('No graphs yet', h('p', null, 'When someone shares a knowledge graph with you, it appears here.'));
  const typing = document.activeElement?.closest('.graph-search');
  app.replaceChildren(
    h(
      'div',
      { class: 'page' },
      topbar(),
      h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Knowledge graphs'), h('p', { class: 'sub' }, admin ? 'Maps of what to learn, and what each skill rests on. Open one, or share it.' : 'Maps of what to learn, and what each skill rests on.'))),
      body,
    ),
  );
  if (typing) app.querySelector('.graph-search input')?.focus();
}

// ---- Routing and shortcuts ------------------------------------------------

function route() {
  const [, view = '', id] = location.hash.split('/');
  return { view, id, deck: id && store.deck(id) };
}

// The screens where a card is being worked on, and the study time clock may run.
const STUDY_VIEWS = ['study', 'practice'];

// Set when the worker has a new version of the app ready; the page switches to it at a safe moment.
let updateReady = false;
// Set while a reload waits for the device's copy to be written.
let reloading = false;

const reloadIsSafe = () =>
  safeToReload({
    view: route().view,
    dialogOpen: !!document.querySelector('dialog[open]'),
    focused: document.activeElement,
    sending: store.storageInfo().waiting > 0,
  });

/** Reload into the new version once it is ready and nothing would be lost; true when reloading. */
function reloadWhenSafe() {
  if (!updateReady || reloading || !reloadIsSafe()) return false;
  reloading = true;
  // The device's copy is written first (for 2 s at most), so what the server took is not kept
  // only apart from it. Anything begun meanwhile is drawn as usual, and if it is no longer safe
  // then, the update waits for the next safe moment.
  reloadAfter(store.writeCopySoonest(), { safe: reloadIsSafe, reload: () => location.reload() }).then((reloaded) => {
    if (!reloaded) reloading = false;
  });
  return true;
}

function render() {
  if (reloadWhenSafe()) return;
  if (!STUDY_VIEWS.includes(route().view)) clock.pause();
  const { view, id, deck } = route();
  if (offline) return;
  // How it works is readable signed in or out, so a newcomer with only a link can read it.
  if (view === 'help') return renderHelp();
  if (!account || store.storageInfo().signedOut) {
    session.deckId = session.cardId = null;
    stopSpeaking();
    // A dialog left open would sit over the login form.
    for (const open of document.querySelectorAll('dialog[open]')) open.close();
    const mode = view === 'signup' ? 'signup' : 'login';
    // Leave a form being filled in alone when nothing about it changed.
    if (app.querySelector(`.auth[data-mode="${mode}"]`)) return;
    return renderAuth(mode);
  }
  if (view !== 'study' && session.deckId) {
    session.deckId = null;
    stopSpeaking();
  }
  // A card playing from a deck's list stops when that deck's page is left.
  if (rowSound && !(view === 'deck' && id === rowSound.deckId)) stopRowSound();
  // Leaving practice ends the round; coming back starts a fresh one.
  if (view !== 'practice' && practice.deckId) {
    Object.assign(practice, { deckId: null, round: null, cardId: null, revealed: false, spoken: null, picked: null });
    stopSpeaking();
  }
  // Practising ticked cards keeps the deck page as it was (ticks, search), to come back to.
  const practisingTicked = view === 'practice' && practice.picked && practice.deckId === filtersDeck;
  if (view !== 'deck' && !practisingTicked) {
    query = '';
    filtersDeck = null;
  }
  // Picks belong to the page they were made on.
  if (picking.on && location.hash !== picking.hash) endPicking();
  if (view !== 'admin') adminState.fresh = false;
  if (view !== 'reminders') remindersScreen.fresh = false;
  if (view !== 'graphs') Object.assign(graphsScreen, { fresh: false, query: '', found: null, foundFor: '' });
  if (view !== 'admin' || !id) personState.id = null;
  tip.hidden = true;
  if (view === 'admin' && account.role !== 'admin') {
    history.replaceState(null, '', '#/');
    renderHome();
  } else if (view === 'admin' && id) renderPerson(decodeURIComponent(id));
  else if (view === 'admin') renderAdmin();
  else if (view === 'deck' && deck) renderDeck(deck);
  else if (view === 'study' && deck) renderStudy(deck);
  else if (view === 'practice' && deck) renderPractice(deck);
  else if (view === 'stats') renderStats(deck);
  else if (view === 'upcoming') renderUpcoming(deck);
  else if (view === 'reminders') renderReminders();
  else if (view === 'graphs') renderGraphs();
  else renderHome();
}

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (picking.on && e.key === 'Escape' && !e.defaultPrevented) {
    // Escape first closes an open menu (Move to folder, a folder's ⋯); only then leaves Select mode.
    const menus = document.querySelectorAll('details.menu[open]');
    if (menus.length) return menus.forEach((open) => open.removeAttribute('open'));
    return leavePicking();
  }
  if (route().view === 'practice') return practiceKey(e);
  if (route().view !== 'study') return;
  // Ctrl+Z in a text box is the browser's own undo of the typing.
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undoAnswer();
    return;
  }
  if (e.target.closest?.('button, a, summary')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  // Home works on the "All caught up" screen too, where there is no card.
  if (e.key.toLowerCase() === 'h') {
    location.hash = '#/';
    return;
  }
  if (!session.cardId) return;

  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    const box = app.querySelector('.typed-answer');
    if (session.revealed) rate(session.correct === false ? Rating.Again : Rating.Good);
    else if (box) box.focus();
    else reveal();
  } else if (session.revealed && ['1', '2', '3', '4'].includes(e.key)) {
    // Kept from the next card's answer box, which takes the keyboard as it appears.
    e.preventDefault();
    rate(Number(e.key));
  } else if (e.key.toLowerCase() === 'r' && canSpeak()) {
    const card = store.card(session.cardId);
    replay(card, store.deck(card.deckId), session.revealed);
  } else if (e.key.toLowerCase() === 'e') {
    e.preventDefault();
    openCardDialog({ card: store.card(session.cardId) });
  }
});

// ? opens How it works from any screen, signed in or out, unless typing or in a dialog.
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]') || route().view === 'help') return;
  const typing = !!e.target.closest?.('input, textarea, select, [contenteditable], math-field');
  if (!isHelpKey({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, typing })) return;
  e.preventDefault();
  location.hash = '#/help';
});

window.addEventListener('hashchange', () => {
  window.scrollTo(0, 0);
  render();
});

// Counts change as the day rolls over and learning steps come due. Another device may also have
// changed the state meanwhile; when it is reloaded, the listener below renders it.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clock.pause();
  else if (studying()) clock.input();
  if (document.hidden) return;
  if (reloadWhenSafe()) return;
  if (!document.querySelector('dialog[open]') && route().view !== 'study') render();
  if (!document.querySelector('dialog[open]')) takeChanges();
});

// Whether a pointer is held down or something is being dragged: a redraw would drop it. A native drag
// ends the pointer's events with a pointercancel, so the two are kept apart; and a drop whose row is
// redrawn away sends no dragend, so the drop itself ends it too.
let pointerHeld = false;
let dragging = false;
for (const [type, set] of Object.entries({
  pointerdown: () => { pointerHeld = true; dragging = false; },
  pointerup: () => { pointerHeld = false; },
  pointercancel: () => { pointerHeld = false; },
  dragstart: () => { dragging = true; },
  dragend: () => { dragging = false; },
  drop: () => { dragging = false; },
})) window.addEventListener(type, set, { passive: true, capture: true });

/** Whether a field outside a dialog is being typed in; a ticked box keeps the focus but takes no typing. */
function typingNow() {
  const el = document.activeElement;
  if (el?.classList.contains('typed-answer')) return typingAnswer();
  return isEditing(el) && !['checkbox', 'radio'].includes(el.type) && !el.closest('dialog');
}

const menuOpen = () => !!document.querySelector('details.menu[open]');

/** Whether redrawing the page now would interrupt someone. */
const redrawInterrupts = () => typingNow() || menuOpen() || pointerHeld || dragging;

// Set when a change that came in is not drawn yet, as it would have interrupted.
let drawLater = false;

/** Take what another device changed. A card on the study screen that was answered there gives way to the next. */
async function takeChanges() {
  if (drawLater && !redrawInterrupts()) {
    drawLater = false;
    render();
  }
  const shown = session.cardId && { ...store.card(session.cardId) };
  if (!(await store.refresh())) return;
  if (!shown || route().view !== 'study' || session.cardId !== shown.id || session.revealed || session.typed) return;
  if (!movedElsewhere(shown, store.card(shown.id))) return;
  session.cardId = null;
  if (redrawInterrupts()) drawLater = true;
  else render();
}

// Changes made here are sent at once; those made on another device are looked for while the page is
// in view, and as its window is clicked back into, which is no visibility change.
const lookForChanges = keepChecking({
  may: () =>
    mayCheck({
      hidden: document.hidden,
      dialogOpen: !!document.querySelector('dialog[open]'),
      menuOpen: menuOpen(),
      typing: typingNow(),
      held: pointerHeld || dragging,
      answering: (route().view === 'study' && session.revealed) || (route().view === 'practice' && practice.revealed),
    }),
  check: takeChanges,
});
window.addEventListener('focus', lookForChanges);

// Pictures asked for in this page's life. One that failed is dropped from here, so the next pass
// tries it again.
const picturesAsked = new Set();

/** Fetch, in the background, each card picture not asked for yet, so the worker keeps it for offline. */
function fetchPictures() {
  if (store.storageInfo().offline) return;
  const urls = mediaNames(store.cardsMentioning('[image:')).filter((url) => !picturesAsked.has(url));
  for (const url of urls) picturesAsked.add(url);
  const fetchOne = async (url) => {
    try {
      const res = await fetch(url);
      if (!res.ok) picturesAsked.delete(url);
      return res;
    } catch (error) {
      picturesAsked.delete(url);
      throw error;
    }
  };
  if (urls.length) prefetch(urls, { fetch: fetchOne }).catch(() => {});
}

/** Ask once for storage the browser will not clear, so offline decks and answers survive. */
function askPersistentStorage() {
  try {
    if (localStorage.getItem('dohrao.persistAsked')) return;
    localStorage.setItem('dohrao.persistAsked', '1');
  } catch {
    return;
  }
  navigator.storage?.persist?.().catch?.(() => {});
}

applyTheme();
if ('serviceWorker' in navigator) {
  registerWorker();
  // Tell the worker which version of the app this page runs, so it keeps serving that version's
  // files until a reload, even after a new version has downloaded.
  let pageVersion = null;
  workerVersion().then((version) => {
    pageVersion = version;
    if (version) navigator.serviceWorker.controller?.postMessage({ type: 'hello', version });
  });
  // The worker announces each version that becomes current, the first download included. Only a
  // version different from the one this page runs calls for a reload.
  navigator.serviceWorker.addEventListener('message', async (event) => {
    if (event.data?.type !== 'app-updated') return;
    pageVersion ??= await workerVersion();
    if (pageVersion === null) pageVersion = event.data.version;
    if (event.data.version === pageVersion) return;
    updateReady = true;
    reloadWhenSafe();
  });
}
try {
  // From the device's copy, the person is known at once; otherwise ask the server who this is.
  const loaded = await store.load();
  const { signedIn } = loaded;
  // Signed in even if the name did not come back; the menu then just says "Account".
  if (signedIn) account = loaded.user ?? (loaded.fromCopy ? null : (await api.me().catch(() => null))?.user) ?? {};
  store.onStorageChange((message) => {
    fetchPictures();
    // A redraw while someone types would swap the box under them, closing a phone's keyboard or
    // cutting a word being composed. The next check or answer draws the change.
    drawLater = !store.storageInfo().signedOut && redrawInterrupts();
    if (!drawLater) render();
    if (message) toast(message);
  });
  applyTheme();
  render();
  if (signedIn) {
    loadReminders().then(refreshZone).catch(() => {});
    fetchPictures();
    askPersistentStorage();
  }
} catch {
  offline = true;
  applyTheme();
  renderOffline();
}
