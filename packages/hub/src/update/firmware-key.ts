import { randomBytes } from "node:crypto";
import { fromBase64url, toBase64url } from "@openshrimp/protocol";
import type { SecretStore } from "../secrets/store.ts";
import { keyIdOf, publicKeyOf } from "./manifest.ts";

/**
 * The hub's firmware key (ADR 0015, section 2): an Ed25519 key of its own that signs everything
 * that is not a release (the owner's own builds, development builds included). It is a separate
 * key from the hub's link key (X25519, `hub-link.key`) and from any device's sign-in key, and it
 * lives in the secret store (ADR 0013) under [`FIRMWARE_KEY_SECRET`]: 32 random bytes,
 * base64url. Made on first use, never printed: only its public half and key id are shown.
 *
 * A shrimp trusts it once its owner said Yes on the panel (at pairing; a later task, epic #174).
 * Replacing it (a rotation, a move to another machine) is ADR 0015's open point 2: not built, so
 * an existing key is never overwritten here.
 */

export const FIRMWARE_KEY_SECRET = "hub/firmware-key";

export interface FirmwareKey {
  /** The private seed: only for signing, never shown or logged. */
  seed: Uint8Array;
  public: Uint8Array;
  /** The key id (the first 8 bytes of the public key's SHA-256), hex: what a manifest names. */
  id: string;
}

const keyOf = (seed: Uint8Array): FirmwareKey => {
  const pub = publicKeyOf(seed);
  return { seed, public: pub, id: Buffer.from(keyIdOf(pub)).toString("hex") };
};

/** The hub's firmware key; with `create`, made when there is none yet. Null when there is none. */
export async function firmwareKey(
  store: SecretStore,
  o: { create?: boolean } = {},
): Promise<{ key: FirmwareKey; created: boolean } | null> {
  const kept = await store.get(FIRMWARE_KEY_SECRET);
  if (kept !== null) {
    const seed = fromBase64url(kept, 32);
    if (!seed)
      throw new Error(
        `the secret ${FIRMWARE_KEY_SECRET} is not a 32-byte key; it was not made by this hub`,
      );
    return { key: keyOf(seed), created: false };
  }
  if (!o.create) return null;
  const seed = new Uint8Array(randomBytes(32));
  await store.set(FIRMWARE_KEY_SECRET, toBase64url(seed));
  return { key: keyOf(seed), created: true };
}

/** The public half and the key id, as `firmware key` shows them. */
export const describeKey = (k: FirmwareKey): string =>
  `key id ${k.id}, public key ${toBase64url(k.public)}`;
