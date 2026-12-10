/**
 * The pairing address a shrimp's QR code carries (#147, `shrimp_link::address`, the protocol
 * README's "The pairing address"):
 *
 *     openshrimp:pair?v=1&k=<the device's Ed25519 public key>&s=<the QR secret>
 *
 * Both unpadded base64url (43 and 22 characters), exactly in this order and nothing else: 90
 * characters. This is the reader's side, with the Rust `parse`'s rules: one spelling per value
 * (the unused low bits of the last character are zero), anything else is not a shrimp's code.
 */

export const PREFIX = "openshrimp:pair?v=1&k=";
export const KEY_LEN = 32;
export const SECRET_LEN = 16;
export const ADDRESS_LEN = 90;

export interface PairingAddress {
  /** The address as scanned, for the hub. */
  address: string;
  /** The device's public key (32 bytes). */
  key: Uint8Array;
  /** The QR secret (16 bytes): the PAKE's password of the QR path. */
  secret: Uint8Array;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function unb64url(s: string, n: number): Uint8Array | null {
  if (s.length !== Math.ceil((n * 4) / 3)) return null;
  const out = new Uint8Array(n);
  let acc = 0;
  let bits = 0;
  let i = 0;
  for (const c of s) {
    const v = B64.indexOf(c);
    if (v < 0) return null;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (i === n) return null;
      out[i++] = (acc >> bits) & 0xff;
    }
  }
  return i === n && (acc & ((1 << bits) - 1)) === 0 ? out : null;
}

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const chunk = bytes.subarray(i, i + 3);
    let n = 0;
    chunk.forEach((b, j) => (n |= b << (16 - 8 * j)));
    for (let j = 0; j <= chunk.length; j++) s += B64[(n >> (18 - 6 * j)) & 63];
  }
  return s;
}

/** The key and the secret of an address, if it is one of version 1 spelled exactly so. */
export function parsePairingAddress(a: string): PairingAddress | null {
  if (!a.startsWith(PREFIX)) return null;
  const rest = a.slice(PREFIX.length);
  const at = rest.indexOf("&s=");
  if (at < 0) return null;
  const key = unb64url(rest.slice(0, at), KEY_LEN);
  const secret = unb64url(rest.slice(at + 3), SECRET_LEN);
  return key && secret ? { address: a, key, secret } : null;
}

/** The address for a key and a secret (the device's side; here for tests and the mock). */
export function pairingAddress(key: Uint8Array, secret: Uint8Array): string {
  return `${PREFIX}${b64url(key)}&s=${b64url(secret)}`;
}
