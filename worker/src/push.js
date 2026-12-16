// Web Push, with no libraries: WebCrypto only, so it runs the same in a Cloudflare Worker and in Node tests.
//  - Payload encryption: RFC 8291 (aes128gcm content coding, RFC 8188).
//  - Sender identification: VAPID, RFC 8292 (an ES256 JWT signed with our private key).
// The VAPID key pair is a P-256 key. The private half is the Worker secret VAPID_PRIVATE_JWK (a JWK with d, x, y);
// the public half (base64url, uncompressed point) goes in the site's config so browsers can subscribe.

const enc = new TextEncoder();

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

// HKDF with a single output block (we never need more than 32 bytes).
const hkdfExtract = (salt, ikm) => hmac(salt, ikm);
const hkdfExpand = async (prk, info, length) => (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, length);

/** The public key to give browsers (applicationServerKey), from the private JWK. */
export function publicKeyFromJwk(jwk) {
  return b64url(concat(new Uint8Array([4]), fromB64url(jwk.x), fromB64url(jwk.y)));
}

/**
 * Encrypt a payload for one subscription (RFC 8291). `salt` and `serverKeys` can be passed in for tests.
 * Returns the request body: header (salt, record size, sender key) followed by the single encrypted record.
 */
export async function encryptPayload(subscription, payload, { salt, serverKeys } = {}) {
  const uaPublic = fromB64url(subscription.keys.p256dh);
  const authSecret = fromB64url(subscription.keys.auth);
  salt ??= crypto.getRandomValues(new Uint8Array(16));
  serverKeys ??= await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', serverKeys.publicKey));

  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, serverKeys.privateKey, 256));

  const prkKey = await hkdfExtract(authSecret, ecdhSecret);
  const ikm = await hkdfExpand(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const prk = await hkdfExtract(salt, ikm);
  const cek = await hkdfExpand(prk, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpand(prk, enc.encode('Content-Encoding: nonce\0'), 12);

  const data = typeof payload === 'string' ? enc.encode(payload) : payload;
  const plain = concat(data, new Uint8Array([2])); // 0x02 = last (and only) record, no padding
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, plain));

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/** VAPID Authorization header value for a push service endpoint. */
export async function vapidAuth(endpoint, jwk, subject, nowSec = Math.floor(Date.now() / 1000)) {
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${publicKeyFromJwk(jwk)}`;
}

/** Push services we are willing to send to (stops the Worker being used to POST to arbitrary URLs). */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
export function isPushEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/**
 * Send one notification. Returns 'ok', 'gone' (subscription expired: delete it) or throws on other errors.
 * `message` is { title, body, url, tag } and is read by the site's service worker.
 */
export async function sendPush(subscription, message, env, { fetchImpl = fetch, ttl = 4 * 3600 } = {}) {
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const body = await encryptPayload(subscription, JSON.stringify(message));
  const res = await fetchImpl(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuth(subscription.endpoint, jwk, env.VAPID_SUBJECT),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: 'high',
    },
    body,
  });
  if (res.status === 404 || res.status === 410) return 'gone';
  if (res.status >= 200 && res.status < 300) return 'ok';
  const text = await res.text().catch(() => '');
  throw new Error(`push ${res.status} ${text.slice(0, 200)}`);
}
