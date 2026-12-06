// The browser side of reminders: can this device get pushes, and subscribing to them.

/**
 * What this browser can do about reminders: 'ready' (can subscribe), 'ios-install' (an iPhone or
 * iPad that must add the app to the home screen first), 'denied' (notifications are blocked) or
 * 'unsupported'. `nav` and `win` can be swapped for tests.
 */
export function pushState({ nav = navigator, win = window } = {}) {
  if (!('serviceWorker' in nav)) return 'unsupported';
  const hasPush = 'PushManager' in win;
  // iPadOS 13+ says it is a Mac, but a Mac has no touch screen.
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
  const standalone = win.matchMedia?.('(display-mode: standalone)').matches || nav.standalone === true;
  if (ios && !standalone && !hasPush) return 'ios-install';
  if (!hasPush || !win.Notification) return 'unsupported';
  return win.Notification.permission === 'denied' ? 'denied' : 'ready';
}

/** Register the service worker, resolving to null when this browser cannot. */
export async function registerWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('sw.js', { scope: './' });
  } catch {
    return null;
  }
}

/** Turn the server's base64url public key into the bytes the push service wants. */
function keyBytes(publicKey) {
  const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(publicKey.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/**
 * Ask permission and subscribe this device, resolving to the subscription as JSON (`endpoint` and
 * `keys`). Call it straight from a tap, since browsers only show the prompt then.
 */
export async function subscribe(publicKey) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('permission-denied');
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey),
  });
  return subscription.toJSON();
}

/** This device's push endpoint, or null when it is not subscribed. */
export async function currentEndpoint() {
  if (!('serviceWorker' in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager?.getSubscription();
  return subscription?.endpoint ?? null;
}

/** Drop this device's push subscription, if it has one. */
export async function unsubscribe() {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager?.getSubscription();
  await subscription?.unsubscribe();
}
