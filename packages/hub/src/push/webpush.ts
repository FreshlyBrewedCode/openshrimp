import { createECDH } from "node:crypto";
import { fromBase64url, toBase64url } from "@openshrimp/protocol";

/**
 * Standard Web Push, the hub's side (#292, ADR 0014's amendment): the message encryption of
 * RFC 8291 (`aes128gcm`, RFC 8188) and the application server's identification of RFC 8292
 * (VAPID: an ES256 JWT and the key in the `Authorization` header). WebCrypto only (ECDH and
 * ECDSA on P-256, HKDF, AES-GCM, all in Bun): no dependency. Tested against RFC 8291's
 * Appendix A vectors (`webpush.test.ts`).
 *
 * Nothing here sends: `push/sender.ts` does, under its address rules.
 */

const subtle = globalThis.crypto.subtle;
/** WebCrypto's types want an `ArrayBuffer` behind the view (never a shared one): ours are. */
const b = (u: Uint8Array) => u as Uint8Array<ArrayBuffer>;
const enc = new TextEncoder();

/** An uncompressed P-256 point: 0x04, x, y. */
export const P256_PUBLIC_BYTES = 65;
/** The subscription's authentication secret (RFC 8291, section 3.2). */
export const AUTH_SECRET_BYTES = 16;
/** The record size this hub writes: one record holds every message it sends. */
export const RECORD_SIZE = 4096;
/** The header: salt (16), rs (4), idlen (1), keyid (the server's public key, 65). */
export const HEADER_BYTES = 16 + 4 + 1 + P256_PUBLIC_BYTES;
/**
 * The longest plaintext in one record: the record (4096) less the header, the padding
 * delimiter (1) and AES-GCM's tag (16). RFC 8291 section 4: push services take at least 4096
 * octets of body.
 */
export const MAX_PLAINTEXT = RECORD_SIZE - HEADER_BYTES - 1 - 16;

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** A P-256 key pair as raw bytes: the private scalar (32) and the uncompressed public point (65). */
export interface P256Pair {
  d: Uint8Array;
  pub: Uint8Array;
}

/** The public point of a private scalar (node's ECDH: WebCrypto can't import `d` alone). */
export function p256PairFrom(d: Uint8Array): P256Pair {
  if (d.length !== 32) throw new Error("a P-256 private key is 32 bytes");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  return { d, pub: new Uint8Array(ecdh.getPublicKey()) };
}

export function newP256Pair(): P256Pair {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  // getPrivateKey drops leading zeros: pad back to 32.
  const raw = new Uint8Array(ecdh.getPrivateKey());
  const d = new Uint8Array(32);
  d.set(raw, 32 - raw.length);
  return { d, pub: new Uint8Array(ecdh.getPublicKey()) };
}

const jwkOf = (p: P256Pair, withD: boolean): JsonWebKey => ({
  kty: "EC",
  crv: "P-256",
  x: toBase64url(p.pub.slice(1, 33)),
  y: toBase64url(p.pub.slice(33, 65)),
  ...(withD ? { d: toBase64url(p.d) } : {}),
  ext: true,
});

/** Whether these bytes are a point on P-256 (the subscription's `p256dh`): WebCrypto checks. */
export async function isP256Public(raw: Uint8Array): Promise<boolean> {
  if (raw.length !== P256_PUBLIC_BYTES || raw[0] !== 4) return false;
  try {
    await subtle.importKey("raw", b(raw), { name: "ECDH", namedCurve: "P-256" }, false, []);
    return true;
  } catch {
    return false;
  }
}

async function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  bytes: number,
): Promise<Uint8Array> {
  const key = await subtle.importKey("raw", b(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: b(salt), info: b(info) },
      key,
      bytes * 8,
    ),
  );
}

export interface EncryptInput {
  /** The subscription's `p256dh`: the user agent's public key. */
  uaPublic: Uint8Array;
  /** The subscription's `auth`. */
  authSecret: Uint8Array;
  plaintext: Uint8Array;
  /**
   * Pad the plaintext with zeros to this many bytes (at most `MAX_PLAINTEXT`), so the push
   * service can't tell one kind of message from another by its length. Default: no padding.
   */
  padTo?: number;
  /** Tests (RFC 8291's vectors): the server's one-time key and the salt. Default: fresh. */
  fixed?: { asKey: P256Pair; salt: Uint8Array };
}

/**
 * The body of a push message (RFC 8291 section 3 and 4, RFC 8188's `aes128gcm`): the header
 * (salt, record size, the server's one-time public key) and one record, encrypted for the
 * subscription. Send it with `Content-Encoding: aes128gcm`.
 */
export async function encryptPayload(i: EncryptInput): Promise<Uint8Array> {
  if (i.uaPublic.length !== P256_PUBLIC_BYTES || i.uaPublic[0] !== 4)
    throw new Error("p256dh is not an uncompressed P-256 point");
  if (i.authSecret.length !== AUTH_SECRET_BYTES) throw new Error("auth is not 16 bytes");
  const pad = Math.max(i.padTo ?? 0, i.plaintext.length);
  if (pad > MAX_PLAINTEXT) throw new Error(`a push message holds at most ${MAX_PLAINTEXT} bytes`);
  const asKey = i.fixed?.asKey ?? newP256Pair();
  const salt = i.fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const priv = await subtle.importKey(
    "jwk",
    jwkOf(asKey, true),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const uaKey = await subtle.importKey(
    "raw",
    b(i.uaPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: uaKey }, priv, 256));
  // RFC 8291 section 3.4: the auth secret and both public keys go into the key.
  const keyInfo = concat(enc.encode("WebPush: info\0"), i.uaPublic, asKey.pub);
  const ikm = await hkdf(i.authSecret, ecdh, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  // One record, the last: the plaintext, the delimiter 0x02, then zeros (RFC 8188 section 2).
  const record = new Uint8Array(pad + 1);
  record.set(i.plaintext);
  record[i.plaintext.length] = 2;
  const key = await subtle.importKey("raw", b(cek), "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(
    await subtle.encrypt({ name: "AES-GCM", iv: b(nonce) }, key, record),
  );
  const header = new Uint8Array(HEADER_BYTES);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = P256_PUBLIC_BYTES;
  header.set(asKey.pub, 21);
  return concat(header, sealed);
}

/** The other way (the fake push service and the tests play the phone): the plaintext, unpadded. */
export async function decryptPayload(
  body: Uint8Array,
  ua: P256Pair,
  authSecret: Uint8Array,
): Promise<Uint8Array> {
  const salt = body.slice(0, 16);
  const idlen = body[20]!;
  const asPublic = body.slice(21, 21 + idlen);
  const sealed = body.slice(21 + idlen);
  const priv = await subtle.importKey(
    "jwk",
    jwkOf(ua, true),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const asKey = await subtle.importKey(
    "raw",
    b(asPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: asKey }, priv, 256));
  const keyInfo = concat(enc.encode("WebPush: info\0"), ua.pub, asPublic);
  const ikm = await hkdf(authSecret, ecdh, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await subtle.importKey("raw", b(cek), "AES-GCM", false, ["decrypt"]);
  const record = new Uint8Array(
    await subtle.decrypt({ name: "AES-GCM", iv: b(nonce) }, key, b(sealed)),
  );
  let end = record.length - 1;
  while (end >= 0 && record[end] === 0) end--;
  if (record[end] !== 2) throw new Error("not the last record");
  return record.slice(0, end);
}

// ---------- VAPID (RFC 8292) ----------

/** How long a VAPID token is good for: RFC 8292 caps it at 24 hours; 12 is the common choice. */
export const VAPID_TTL_S = 12 * 60 * 60;

/**
 * The `Authorization` header for one push service (RFC 8292 section 3): `vapid t=<JWT>,
 * k=<public key>`. The JWT says who sends (`sub`, a contact for the push service: an https
 * address or a mailto), for which service (`aud`, the endpoint's origin), until when (`exp`).
 */
export async function vapidAuthorization(o: {
  endpoint: string;
  key: P256Pair;
  sub: string;
  nowS: number;
}): Promise<string> {
  const header = toBase64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = toBase64url(
    enc.encode(
      JSON.stringify({
        aud: new URL(o.endpoint).origin,
        exp: o.nowS + VAPID_TTL_S,
        sub: o.sub,
      }),
    ),
  );
  const signing = `${header}.${claims}`;
  const priv = await subtle.importKey(
    "jwk",
    jwkOf(o.key, true),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  // WebCrypto's ECDSA signature is r ‖ s (64 bytes): what JWS's ES256 wants.
  const sig = new Uint8Array(
    await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, enc.encode(signing)),
  );
  return `vapid t=${signing}.${toBase64url(sig)}, k=${toBase64url(o.key.pub)}`;
}

/** Checks a VAPID header against a public key (the fake push service does what a real one does). */
export async function verifyVapid(
  authorization: string,
  endpoint: string,
  nowS: number,
): Promise<{ ok: true; key: string; sub: string } | { ok: false; why: string }> {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(authorization);
  if (!m) return { ok: false, why: "not a vapid header" };
  const pub = fromBase64url(m[4]!, P256_PUBLIC_BYTES);
  const sig = fromBase64url(m[3]!, 64);
  if (!pub || !sig) return { ok: false, why: "bad key or signature" };
  const key = await subtle.importKey("raw", b(pub), { name: "ECDSA", namedCurve: "P-256" }, false, [
    "verify",
  ]);
  const good = await subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    b(sig),
    enc.encode(`${m[1]}.${m[2]}`),
  );
  if (!good) return { ok: false, why: "bad signature" };
  const claims = JSON.parse(new TextDecoder().decode(fromBase64url(m[2]!)!)) as {
    aud?: string;
    exp?: number;
    sub?: string;
  };
  if (claims.aud !== new URL(endpoint).origin) return { ok: false, why: "wrong aud" };
  if (typeof claims.exp !== "number" || claims.exp <= nowS || claims.exp > nowS + 86_400)
    return { ok: false, why: "bad exp" };
  if (typeof claims.sub !== "string" || !/^(https:|mailto:)/.test(claims.sub))
    return { ok: false, why: "bad sub" };
  return { ok: true, key: m[4]!, sub: claims.sub };
}
