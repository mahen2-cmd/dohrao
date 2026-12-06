// Web Push: encrypts messages for a browser (RFC 8291, aes128gcm per RFC 8188)
// and signs requests to its push service with VAPID (RFC 8292). Only node:crypto.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const RECORD_SIZE = 4096;
const TTL_SECONDS = 12 * 3600;
// How long a push service keeps a message for an offline device: two hours, so a reminder
// does not turn up the next morning.
const MESSAGE_TTL_SECONDS = 2 * 3600;

const hkdf = (salt, ikm, info, length) => Buffer.from(hkdfSync('sha256', ikm, salt, info, length));
const b64url = (data) => Buffer.from(data).toString('base64url');

/** The 65-byte uncompressed point (0x04 || X || Y) of an EC JWK, base64url. */
const rawPublicKey = (jwk) => b64url(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));

/**
 * The server's VAPID key pair. It is made on the first call and kept in
 * <dataDir>/vapid.json (mode 600) as a JWK, so it survives restarts.
 */
export function loadVapid(dataDir) {
  const file = join(dataDir, 'vapid.json');
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    writeFileSync(file, JSON.stringify(privateKey.export({ format: 'jwk' })), { mode: 0o600, flag: 'wx' });
  }
  const jwk = JSON.parse(readFileSync(file, 'utf8'));
  return { publicKey: rawPublicKey(jwk), privateKey: createPrivateKey({ key: jwk, format: 'jwk' }) };
}

/**
 * Encrypts a payload for one browser subscription and returns the whole
 * aes128gcm body: salt, record size, our public key, then one record.
 * The salt and our key pair (raw 32-byte privateKey) are random unless given.
 */
export function encrypt(payload, { p256dh, auth }, { salt = randomBytes(16), localKeys } = {}) {
  if (payload.length + 1 + 16 > RECORD_SIZE) throw new Error('Push payload is too large');
  const uaPublic = Buffer.from(p256dh, 'base64url');
  const ecdh = createECDH('prime256v1');
  if (localKeys) ecdh.setPrivateKey(localKeys.privateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(Buffer.from(auth, 'base64url'), ecdhSecret, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const record = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, record]);
}

/** The Authorization header for a push service: a VAPID JWT valid for 12 hours. */
export function vapidAuth(endpoint, vapid, subject, now) {
  const head = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + TTL_SECONDS, sub: subject,
  }));
  const signature = sign('sha256', Buffer.from(`${head}.${claims}`), { key: vapid.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64url(signature)}, k=${vapid.publicKey}`;
}

/** Sends one message to a subscription and returns the push service's status. */
export async function sendPush(sub, payload, { vapid, subject, now, fetch = globalThis.fetch }) {
  const body = encrypt(Buffer.from(JSON.stringify(payload)), sub);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    // The endpoint is the user's to choose, so never follow it to another address.
    redirect: 'error',
    headers: {
      TTL: String(MESSAGE_TTL_SECONDS),
      Urgency: 'normal',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: vapidAuth(sub.endpoint, vapid, subject, now),
    },
    body,
  });
  return res.status;
}
