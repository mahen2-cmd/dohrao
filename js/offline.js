// Wording and checks for when the server cannot be reached.

export const NEEDS_CONNECTION = 'This needs a connection.';

/** What the save chip says. `kind` is 'ok', 'offline' or 'error'. */
export function chipText({ ok, offline, waiting }) {
  if (offline) {
    if (waiting > 0) return { text: `Offline: ${waiting} ${waiting === 1 ? 'change' : 'changes'} waiting to sync`, kind: 'offline' };
    return { text: 'Offline', kind: 'offline' };
  }
  if (!ok) return { text: 'Not saved, retrying', kind: 'error' };
  return { text: 'Saved', kind: 'ok' };
}

/** Whether a failed request never reached the server: fetch's TypeError, an abort or a timeout. */
export function isNetworkError(error) {
  if (!error) return false;
  return error instanceof TypeError || error.name === 'AbortError' || error.name === 'TimeoutError';
}

/** How long after a failed fetch of first answers another try may be made. */
export const RETRY_AFTER = 5000;

/**
 * Whether to ask the server for when cards were first answered: never while offline, once when
 * not yet asked, and again (not sooner than RETRY_AFTER) after a failure for want of a connection.
 */
export function shouldRetryFirstAnswers({ offline, failedOffline, asked, sinceFailure = Infinity }) {
  if (offline) return false;
  if (!asked) return true;
  return failedOffline && sinceFailure >= RETRY_AFTER;
}

/** The iPhone card: Safari only keeps offline data and sends reminders for a Home Screen app. */
export const IOS_HINT = "To use Dohrao offline and get reminders on iPhone, tap Share, then Add to Home Screen, and open Dohrao from there. You'll log in once more there.";

/** Whether `el`, the focused element, takes typing: a field, a list or editable text. */
export function isEditing(el) {
  if (!el) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(el.tagName).toUpperCase()) || el.isContentEditable === true;
}

/**
 * Whether the page may reload itself to switch to a new version: only on the home page, with no
 * dialog open, nothing being typed in the `focused` element and no save on its way.
 */
export function safeToReload({ view, dialogOpen, focused, sending }) {
  return view === '' && !dialogOpen && !isEditing(focused) && !sending;
}

/** How long a reload waits for the device's copy to be written. */
export const COPY_WAIT = 2000;

/** Resolves once `promise` settles or `ms` have passed, whichever is first; never rejects. */
export function settledWithin(promise, ms) {
  let timer;
  const expire = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([Promise.resolve(promise).catch(() => {}), expire]).finally(() => clearTimeout(timer));
}

/**
 * Reload into a new version once `written` (the device's copy being written) settles, waiting no
 * longer than `ms` in case the device's store hangs, and only if it is still `safe()` then.
 * Resolves to whether it reloaded.
 */
export async function reloadAfter(written, { safe, reload, ms = COPY_WAIT }) {
  await settledWithin(written, ms);
  if (!safe()) return false;
  reload();
  return true;
}

/** How often an open page looks for changes made on another device. */
export const CHECK_EVERY = 10_000;

/**
 * Whether the page may look for changes now: only in view, and never while the redraw they bring
 * could interrupt someone, with a dialog or menu open, a field being typed in, a pointer held down
 * or dragging, or a card's answer on screen.
 */
export function mayCheck({ hidden, dialogOpen, menuOpen, typing, held, answering }) {
  return !(hidden || dialogOpen || menuOpen || typing || held || answering);
}

/** Run `check` every CHECK_EVERY when it `may()`. Returns what looks at once, on the same terms. */
export function keepChecking({ may, check }) {
  const look = () => {
    if (may()) check();
  };
  setInterval(look, CHECK_EVERY);
  return look;
}

/** Whether a card's schedule differs between `before` and `after`, as when answered on another device. */
export function movedElsewhere(before, after) {
  if (!before || !after) return false;
  return ['reps', 'due', 'state'].some((key) => before[key] !== after[key]);
}
