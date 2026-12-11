import test from 'node:test';
import assert from 'node:assert/strict';

import { pushState, workerVersion } from '../js/push.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0';

/** A fake navigator and window; `push` and `worker` say what the browser has. */
function fakes({ userAgent, push = true, worker = true, standalone = false, permission = 'default', navStandalone } = {}) {
  const nav = { userAgent, maxTouchPoints: 0, standalone: navStandalone, ...(worker && { serviceWorker: {} }) };
  const win = {
    matchMedia: () => ({ matches: standalone }),
    Notification: { permission },
    ...(push && { PushManager: class {} }),
  };
  return { nav, win };
}

test('Android Chrome with push support is ready', () => {
  assert.equal(pushState(fakes({ userAgent: ANDROID })), 'ready');
});

test('iPhone Safari outside the home screen must install the app first', () => {
  assert.equal(pushState(fakes({ userAgent: IPHONE, push: false })), 'ios-install');
});

test('an iPad reporting as a Mac with touch also must install first', () => {
  const f = fakes({ userAgent: FIREFOX.replace('X11; Linux x86_64', 'Macintosh; Intel Mac OS X 10_15_7'), push: false });
  f.nav.maxTouchPoints = 5;
  assert.equal(pushState(f), 'ios-install');
});

test('an iPhone app on the home screen with push support is ready', () => {
  assert.equal(pushState(fakes({ userAgent: IPHONE, standalone: true })), 'ready');
  assert.equal(pushState(fakes({ userAgent: IPHONE, navStandalone: true })), 'ready');
});

test('desktop Firefox with notifications blocked is denied', () => {
  assert.equal(pushState(fakes({ userAgent: FIREFOX, permission: 'denied' })), 'denied');
});

test('an old browser without a service worker is unsupported', () => {
  assert.equal(pushState(fakes({ userAgent: FIREFOX, worker: false })), 'unsupported');
});

test('a desktop browser without push is unsupported', () => {
  assert.equal(pushState(fakes({ userAgent: FIREFOX, push: false })), 'unsupported');
});

test('workerVersion asks the controlling worker which version this page runs', async () => {
  const seen = [];
  const controller = {
    postMessage(message, [port]) {
      seen.push(message);
      port.postMessage({ type: 'version', version: 'abc123' });
    },
  };
  assert.equal(await workerVersion({ serviceWorker: { controller } }), 'abc123');
  assert.deepEqual(seen, [{ type: 'version?' }]);
});

test('workerVersion is null without a controlling worker or an answer', async () => {
  assert.equal(await workerVersion({ serviceWorker: { controller: null } }), null);
  assert.equal(await workerVersion({}), null);
  assert.equal(await workerVersion({ serviceWorker: { controller: { postMessage() {} } } }, 20), null);
});
