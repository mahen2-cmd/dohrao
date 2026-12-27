// Calls to the Recall server for accounts and the admin screen.

/**
 * Send one request and resolve to the parsed JSON answer (null when there is none).
 * A refusal throws `Error(code)`, with the server's error code, 'rate-limited' for too many
 * attempts, or the status when the answer names no code.
 */
async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    cache: 'no-store',
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON; only the status says what happened.
  }
  if (res.status === 429) throw new Error('rate-limited');
  if (!res.ok) throw new Error(data?.error ?? String(res.status));
  return data;
}

const part = encodeURIComponent;

/** What to tell the person when the server refuses to read something aloud. */
export function speechErrorMessage(status) {
  if (status === 429) return 'Too many audio requests. Wait a minute.';
  if (status === 400) return "That language can't be read aloud.";
  return 'Could not play audio';
}

/** The signed-in user: `{ user }`. */
export const me = () => call('GET', 'api/me');
/** When the signed-in user first answered each card: `{ cardId: at }`. */
export const firstAnswers = () => call('GET', 'api/first-answers');
/** The knowledge graphs on the person's page; for the admin, with who each is shared with. */
export const graphs = () => call('GET', 'api/graphs');
/** Skills matching `query` in those graphs: `{ total, results }`. */
export const searchGraphs = (query) => call('GET', `api/graphs/search?q=${part(query)}`);
export const logIn = (username, password) => call('POST', 'api/login', { username, password });
export const signUp = ({ code, username, name, password }) => call('POST', 'api/signup', { code, username, name, password });
/** Log out; with this device's push `endpoint`, the server also stops reminding it. */
export const logOut = (endpoint) => call('POST', 'api/logout', endpoint ? { endpoint } : undefined);

export const reminders = {
  get: (endpoint) => call('GET', `api/reminders${endpoint ? `?endpoint=${part(endpoint)}` : ''}`),
  save: (body) => call('PUT', 'api/reminders', body),
  removeDevice: (endpoint) => call('DELETE', 'api/reminders/device', { endpoint }),
  test: (endpoint) => call('POST', 'api/reminders/test', { endpoint }),
};

/** How many of your answers on a deck a fit can use: `{ usable, needed }`. */
export const fitStatus = (deckId) => call('GET', `api/decks/${part(deckId)}/fit`);
/** Fit FSRS-6 and FSRS-7 to your answers on a deck: `{ fsrs6, fsrs7, usable }`. */
export const fit = (deckId, body) => call('POST', `api/decks/${part(deckId)}/fit`, body);

export const admin = {
  users: () => call('GET', 'api/admin/users'),
  invites: () => call('GET', 'api/admin/invites'),
  createInvite: (uses) => call('POST', 'api/admin/invites', { uses }),
  revokeInvite: (code) => call('DELETE', `api/admin/invites/${part(code)}`),
  decks: () => call('GET', 'api/admin/decks'),
  assign: (deckId, userIds) => call('POST', `api/admin/decks/${part(deckId)}/assign`, { userIds }),
  unassign: (deckId, userIds) => call('POST', `api/admin/decks/${part(deckId)}/unassign`, { userIds }),
  /** Who has a folder of yours: `{ decks, people: [{ userId, decks, folder }] }`. */
  folder: (folderId) => call('GET', `api/admin/folders/${part(folderId)}`),
  giveFolder: (folderId, userIds) => call('POST', `api/admin/folders/${part(folderId)}/assign`, { userIds }),
  takeFolderBack: (folderId, userIds) => call('POST', `api/admin/folders/${part(folderId)}/unassign`, { userIds }),
  setFront: (deckId, userId, front) => call('POST', `api/admin/decks/${part(deckId)}/urdu`, { userId, front }),
  deleteUser: (userId) => call('DELETE', `api/admin/users/${part(userId)}`),
  resetPassword: (userId, password) => call('POST', `api/admin/users/${part(userId)}/password`, { password }),
  sort: (deckId) => call('POST', `api/admin/decks/${part(deckId)}/sort`),
  sortStatus: (deckId) => call('GET', `api/admin/decks/${part(deckId)}/sort`),
  propose: (deckId) => call('POST', `api/admin/decks/${part(deckId)}/propose`),
  proposal: (deckId) => call('GET', `api/admin/decks/${part(deckId)}/proposal`),
  approve: (deckId, body) => call('POST', `api/admin/decks/${part(deckId)}/proposal/approve`, body),
  shareGraph: (id, userIds) => call('PUT', `api/admin/graphs/${part(id)}/people`, { userIds }),
  progress: () => call('GET', 'api/admin/progress'),
  personProgress: (userId) => call('GET', `api/admin/progress/${part(userId)}`),
};
