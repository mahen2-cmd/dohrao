import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicKey, verify } from 'node:crypto';

import { loadVapid, encrypt, vapidAuth, sendPush } from '../server/push.js';

const b64 = (text) => Buffer.from(text.replace(/\s+/g, ''), 'base64url');
const NOW = 1_700_000_000_000;

/** A P-256 public key object from its 65-byte uncompressed point. */
function publicKeyFromRaw(raw) {
  return createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') },
    format: 'jwk',
  });
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'push-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

// Values copied verbatim from RFC 8291, Section 5 and Appendix A.
test('encrypts RFC 8291 Appendix A exactly', () => {
  const plaintext = b64('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24');
  assert.equal(plaintext.toString(), 'When I grow up, I want to be a watermelon');
  const asPublic = b64(`BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIg
      Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8`);
  const asPrivate = b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
  const uaPublic = `BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-
      JvLexhqUzORcx aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4`.replace(/\s+/g, '');
  const salt = b64('DGv6ra1nlYgDCS1FRnbzlw');
  const authSecret = 'BTBZMqHH6r4Tts7J_aSIgg';
  const expected = b64(`DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
   mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
   pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`);

  const body = encrypt(plaintext, { p256dh: uaPublic, auth: authSecret },
    { salt, localKeys: { privateKey: asPrivate } });
  assert.equal(body.length, 86 + 41 + 1 + 16); // The RFC's example says Content-Length: 145, but its body is 144 bytes.
  assert.deepEqual(body.subarray(21, 86), asPublic);
  assert.deepEqual(body, expected);
});

test('encrypts with fresh keys and salt when none are given', () => {
  const uaPublic = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
  const keys = { p256dh: uaPublic, auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const a = encrypt(Buffer.from('hi'), keys);
  const b = encrypt(Buffer.from('hi'), keys);
  assert.equal(a.length, 86 + 2 + 1 + 16);
  assert.equal(a.readUInt32BE(16), 4096);
  assert.equal(a[20], 65);
  assert.notDeepEqual(a, b);
});

test('the VAPID token verifies with the public key', async () => {
  await withTempDir(async (dir) => {
    const vapid = loadVapid(dir);
    const header = vapidAuth('https://fcm.googleapis.com/fcm/send/abc:def', vapid, 'https://dohrao.example', NOW);
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    assert.ok(match, header);
    const [, jwt, k] = match;
    assert.equal(k, vapid.publicKey);

    const [head, claims, sig] = jwt.split('.');
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { typ: 'JWT', alg: 'ES256' });
    const body = JSON.parse(Buffer.from(claims, 'base64url'));
    assert.equal(body.aud, 'https://fcm.googleapis.com');
    assert.equal(body.exp, NOW / 1000 + 12 * 3600);
    assert.equal(body.sub, 'https://dohrao.example');

    const key = publicKeyFromRaw(Buffer.from(k, 'base64url'));
    const ok = verify('sha256', Buffer.from(`${head}.${claims}`),
      { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
    assert.equal(ok, true);
  });
});

test('keys are made once and kept', async () => {
  await withTempDir(async (dir) => {
    const first = loadVapid(dir);
    const second = loadVapid(dir);
    assert.equal(first.publicKey, second.publicKey);
    assert.equal(first.publicKey.length, 87);
    assert.equal(Buffer.from(first.publicKey, 'base64url')[0], 0x04);
    assert.equal((await stat(join(dir, 'vapid.json'))).mode & 0o777, 0o600);
  });
});

test('sendPush posts the encrypted body', async () => {
  await withTempDir(async (dir) => {
    const vapid = loadVapid(dir);
    const sub = {
      endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/xyz',
      p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
      auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    };
    const calls = [];
    const fetch = async (url, init) => { calls.push({ url, init }); return { status: 201 }; };
    const payload = { title: 'Dohrao', body: '12 cards today' };
    const status = await sendPush(sub, payload, { vapid, subject: 'https://dohrao.example', now: NOW, fetch });

    assert.equal(status, 201);
    assert.equal(calls.length, 1);
    const { url, init } = calls[0];
    assert.equal(url, sub.endpoint);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.TTL, '7200');
    assert.equal(init.headers.Urgency, 'normal');
    assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
    assert.equal(init.headers['Content-Type'], 'application/octet-stream');
    assert.match(init.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
    assert.ok(init.headers.Authorization.endsWith(`, k=${vapid.publicKey}`));
    const json = Buffer.from(JSON.stringify(payload));
    assert.equal(init.body.length, 86 + json.length + 1 + 16);
  });
});
