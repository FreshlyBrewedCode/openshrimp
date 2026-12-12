import { z } from "zod";

/**
 * The device sign-in (ADR 0009): the bytes a device signs with its Ed25519 key, the encodings
 * and the key fingerprint. Pure (no crypto library): the hub verifies with `node:crypto`, the
 * firmware with an Ed25519 crate. Byte-exact description and a test vector: README, "Sign-in".
 *
 *   payload = "openshrimp/device-sign-in" 0x00   26 bytes, the domain separator
 *             protocol version                    4 bytes, unsigned big-endian (`hello.v`)
 *             hub id                             16 bytes (`challenge.hubId`)
 *             nonce                              32 bytes (`challenge.nonce`)
 *             device public key                  32 bytes (`hello.key`)
 *
 * Every field after the separator has a fixed length, so no two different inputs give the same
 * bytes. The signature is plain Ed25519 (RFC 8032, not prehashed, no context) over `payload`.
 */

/** The domain separator: ASCII, followed by one zero byte in the payload. */
export const SIGN_IN_CONTEXT = "openshrimp/device-sign-in";
/** Version 3, pair mode: the separator of the `pair` message's signature (25 bytes too). */
export const PAIRING_CONTEXT = "openshrimp/device-pairing";
/**
 * Version 3: the Noise handshake hash `h` (SHA-256), which takes the nonce's place in the
 * payload (README, "The signed payload, version 3").
 */
export const HANDSHAKE_HASH_BYTES = 32;
export const KEY_BYTES = 32;
export const SIGNATURE_BYTES = 64;
export const NONCE_BYTES = 32;
export const HUB_ID_BYTES = 16;
/** Length of the signed payload. */
export const SIGN_IN_PAYLOAD_BYTES =
  SIGN_IN_CONTEXT.length + 1 + 4 + HUB_ID_BYTES + NONCE_BYTES + KEY_BYTES;

/** Unpadded base64url (RFC 4648 §5): `A-Z a-z 0-9 - _`, no `=`. */
export function toBase64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The bytes of an unpadded base64url string, or null when it is not one (or not `length` bytes). */
export function fromBase64url(text: string, length?: number): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (length !== undefined && bytes.length !== length) return null;
  // Canonical only: one string per byte string (no stray bits in the last character).
  if (toBase64url(bytes) !== text) return null;
  return bytes;
}

/** A base64url field holding exactly `bytes` bytes. */
export const Base64url = (bytes: number) =>
  z
    .string()
    .length(Math.ceil((bytes * 4) / 3))
    .regex(/^[A-Za-z0-9_-]+$/)
    .refine((s) => fromBase64url(s, bytes) !== null, `${bytes} bytes as unpadded base64url`);

/** What the device signs (see the comment at the top). Throws when a field has the wrong length. */
export function signInPayload(input: {
  v: number;
  hubId: Uint8Array;
  /** Version 2: the challenge's nonce. Version 3: the handshake hash `h` (32 bytes too). */
  nonce: Uint8Array;
  key: Uint8Array;
  /** The separator: the sign-in (default) or, in version 3's pair mode, the pairing's. */
  context?: typeof SIGN_IN_CONTEXT | typeof PAIRING_CONTEXT;
}): Uint8Array {
  const { v, hubId, nonce, key, context = SIGN_IN_CONTEXT } = input;
  if (!Number.isInteger(v) || v < 0 || v > 0xffff_ffff) throw new Error("bad protocol version");
  if (hubId.length !== HUB_ID_BYTES) throw new Error(`the hub id is ${HUB_ID_BYTES} bytes`);
  if (nonce.length !== NONCE_BYTES) throw new Error(`the nonce is ${NONCE_BYTES} bytes`);
  if (key.length !== KEY_BYTES) throw new Error(`the key is ${KEY_BYTES} bytes`);
  const out = new Uint8Array(SIGN_IN_PAYLOAD_BYTES);
  let at = 0;
  for (const c of context) out[at++] = c.charCodeAt(0);
  out[at++] = 0;
  new DataView(out.buffer).setUint32(at, v, false);
  at += 4;
  out.set(hubId, at);
  at += HUB_ID_BYTES;
  out.set(nonce, at);
  at += NONCE_BYTES;
  out.set(key, at);
  return out;
}

/**
 * A key's fingerprint, for people: the first 6 bytes of SHA-256(public key, the 32 raw bytes) as
 * lower-case hex in three groups of four, e.g. `3f2a-91c0-7be4`. Shown by the CLI, in the hub's
 * logs and on a device's "not paired" screen. It names a key; it is not what the hub checks (the
 * hub stores and compares the whole key).
 */
export function formatFingerprint(sha256: Uint8Array): string {
  if (sha256.length < 6) throw new Error("a SHA-256 digest is 32 bytes");
  const hex = [...sha256.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}
