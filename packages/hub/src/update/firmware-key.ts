import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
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
 * an existing key is never overwritten here, and `openshrimp secret` neither sets nor removes
 * the hub's own secrets (`hub/…`). Two first uses at once (two `firmware sign`s) make one key:
 * it is made under a lock file, and read again inside it.
 */

export const FIRMWARE_KEY_SECRET = "hub/firmware-key";
/** The lock file's name, next to the secret store's key (the state dir). */
export const FIRMWARE_KEY_LOCK = "firmware-key.lock";
/** A lock older than this was left by a process that died: taken over. */
const STALE_LOCK_MS = 60_000;
const WAIT_LOCK_MS = 10_000;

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

async function kept(store: SecretStore): Promise<FirmwareKey | null> {
  const value = await store.get(FIRMWARE_KEY_SECRET);
  if (value === null) return null;
  const seed = fromBase64url(value, 32);
  if (!seed)
    throw new Error(
      `the secret ${FIRMWARE_KEY_SECRET} is not a 32-byte key; it was not made by this hub`,
    );
  return keyOf(seed);
}

/** Runs `fn` holding an exclusive lock file (O_EXCL); one left by a dead process is taken over. */
export async function withLockFile<T>(path: string, fn: () => Promise<T>): Promise<T> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const until = Date.now() + WAIT_LOCK_MS;
  for (;;) {
    try {
      closeSync(openSync(path, "wx", 0o600));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(path).mtimeMs > STALE_LOCK_MS) {
          rmSync(path, { force: true });
          continue;
        }
      } catch {
        continue; // gone meanwhile: try again
      }
      if (Date.now() > until)
        throw new Error(`another openshrimp holds ${path}; try again in a moment`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(path, { force: true });
  }
}

/**
 * The hub's firmware key; with `create`, made when there is none yet. Null when there is none.
 * `lock`: the lock file under which it is made (the CLI's: two first uses at once make one key).
 */
export async function firmwareKey(
  store: SecretStore,
  o: { create?: boolean; lock?: string } = {},
): Promise<{ key: FirmwareKey; created: boolean } | null> {
  const key = await kept(store);
  if (key) return { key, created: false };
  if (!o.create) return null;
  const make = async () => {
    // Read again under the lock: another process may have made it meanwhile.
    const now = await kept(store);
    if (now) return { key: now, created: false };
    const seed = new Uint8Array(randomBytes(32));
    await store.set(FIRMWARE_KEY_SECRET, toBase64url(seed));
    return { key: keyOf(seed), created: true };
  };
  return o.lock ? withLockFile(o.lock, make) : make();
}

/** The public half and the key id, as `firmware key` shows them. */
export const describeKey = (k: FirmwareKey): string =>
  `key id ${k.id}, public key ${toBase64url(k.public)}`;
