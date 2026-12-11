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
