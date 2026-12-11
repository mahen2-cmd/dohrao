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

let registering = null;

/** Register the service worker, resolving to null when this browser cannot. */
export function registerWorker() {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null);
  registering = navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => null);
  return registering;
}

/**
 * The version of the app's files this page was served, as the worker that serves them reports it;
 * null when no worker controls the page or it does not answer within `wait` ms.
 */
export function workerVersion(nav = navigator, wait = 3000) {
  const worker = nav.serviceWorker?.controller;
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => done(null), wait);
    function done(version) {
      clearTimeout(timer);
      channel.port1.close();
      resolve(version);
    }
    channel.port1.onmessage = (event) => done(event.data?.version ?? null);
    worker.postMessage({ type: 'version?' }, [channel.port2]);
  });
}

/** Turn the server's base64url public key into the bytes the push service wants. */
function keyBytes(publicKey) {
  const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(publicKey.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/**
 * Ask permission and subscribe this device, resolving to the subscription as JSON (`endpoint` and
 * `keys`). Call it straight from a tap, since browsers only show the prompt then.
 * Throws Error('permission-denied') or Error('no-worker').
 */
export async function subscribe(publicKey) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('permission-denied');
  // `ready` never settles when registration failed, so check that first and try once more.
  let worker = await (registering ?? registerWorker());
  if (!worker) worker = await registerWorker();
  if (!worker) throw new Error('no-worker');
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
