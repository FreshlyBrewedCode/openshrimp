import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import {
  BOARD_C6,
  decodeManifest,
  encodeManifest,
  FIRMWARE_NAME,
  fromBase64url,
  isUnsigned,
  LAYOUT_OTA_7M,
  manifestSignedBytes,
  toBase64url,
  type FirmwareManifest,
} from "@openshrimp/protocol";
import type { SecretStore } from "../secrets/store.ts";
import type { FirmwareImage } from "./image.ts";

/**
 * Signing firmware images (spike #155, ADR 0015, "Signed images"): the manifest
 * (`@openshrimp/protocol` manifest.ts, `crates/shrimp-manifest`) made for an image and signed
 * with Ed25519, and checked against the keys the hub knows.
 *
 * - **The owner's key** lives in the hub's secret store (ADR 0013) under [`OWNER_KEY_SECRET`]:
 *   32 random bytes, base64url, made by `openshrimp firmware key --create`. Its own key, for this
 *   one purpose: not the hub's link key (X25519, Noise), not a device's sign-in key.
 * - **The release keys** are the project's: their public halves are compiled into the firmware
 *   and listed here ([`RELEASE_KEYS`]); the private halves never touch a hub (an offline key
 *   signs a release: `firmware sign --key-file`). None exists yet: the list is empty until the
 *   first release.
 */

export const OWNER_KEY_SECRET = "firmware-owner-key";

/** The project's release keys (public, hex), as the firmware compiles them in. Empty for now. */
export const RELEASE_KEYS: readonly string[] = [];

/** The board name and partition layout an image is made for, by its chip. */
export const BOARDS: Record<string, { board: string; layout: string; chip: number }> = {
  esp32c6: { board: BOARD_C6, layout: LAYOUT_OTA_7M, chip: 13 },
};

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const privateKey = (seed: Uint8Array) =>
  createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
const publicKeyObject = (raw: Uint8Array) =>
  createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: "der", type: "spki" });

/** The raw 32-byte public key of a seed. */
export const publicOf = (seed: Uint8Array): Uint8Array =>
  new Uint8Array(
    createPublicKey(privateKey(seed)).export({ format: "der", type: "spki" }).subarray(12),
  );

/** A key id: the first 8 bytes of SHA-256(public key), hex. */
export const keyIdOf = (pub: Uint8Array): string =>
  createHash("sha256").update(pub).digest("hex").slice(0, 16);

export interface SigningKey {
  seed: Uint8Array;
  public: Uint8Array;
  id: string;
}

const keyOf = (seed: Uint8Array): SigningKey => {
  const pub = publicOf(seed);
  return { seed, public: pub, id: keyIdOf(pub) };
};

/** The owner's key from the secret store; with `create`, made when there is none. */
export async function ownerKey(store: SecretStore, create = false): Promise<SigningKey | null> {
  const kept = await store.get(OWNER_KEY_SECRET);
  if (kept) {
    const seed = fromBase64url(kept);
    if (!seed || seed.length !== 32) throw new Error(`${OWNER_KEY_SECRET} is not a 32-byte key`);
    return keyOf(seed);
  }
  if (!create) return null;
  const seed = new Uint8Array(randomBytes(32));
  await store.set(OWNER_KEY_SECRET, toBase64url(seed));
  return keyOf(seed);
}

/** A key from a file of 32 bytes in hex or base64url (an offline release key). */
export function keyFromText(text: string): SigningKey {
  const t = text.trim();
  const seed = /^[0-9a-f]{64}$/i.test(t) ? new Uint8Array(Buffer.from(t, "hex")) : fromBase64url(t);
  if (!seed || seed.length !== 32) throw new Error("not a 32-byte key (hex or base64url)");
  return keyOf(seed);
}

export interface ManifestOptions {
  epoch?: number;
  replaces?: string;
}

/** The manifest for an image (unsigned: zeros for the key id and signature). */
export function manifestFor(image: FirmwareImage, o: ManifestOptions = {}): FirmwareManifest {
  const b = BOARDS[image.chip];
  if (!b) throw new Error(`no board for chip ${image.chip}`);
  return {
    name: FIRMWARE_NAME,
    version: image.version,
    replaces: o.replaces ?? "",
    board: b.board,
    layout: b.layout,
    chip: b.chip,
    epoch: o.epoch ?? 1,
    size: image.size,
    sha256: new Uint8Array(Buffer.from(image.sha256, "hex")),
    keyId: new Uint8Array(8),
    signature: new Uint8Array(64),
  };
}

/** Signs a manifest: its key id, then Ed25519 over the first 192 bytes. */
export function signManifest(m: FirmwareManifest, key: SigningKey): Uint8Array {
  const draft = encodeManifest({
    ...m,
    keyId: new Uint8Array(Buffer.from(key.id, "hex")),
    signature: new Uint8Array(64),
  });
  const sig = sign(null, manifestSignedBytes(draft), privateKey(key.seed));
  return encodeManifest({ ...decodeManifest(draft)!, signature: new Uint8Array(sig) });
}

export type Checked =
  | {
      ok: true;
      manifest: FirmwareManifest;
      signer: "release" | "owner" | "unsigned" | "unknown";
      keyId: string | null;
    }
  | { ok: false; error: string };

/**
 * Checks a manifest against its image and the keys known here: the bytes are a manifest, its
 * size and SHA-256 are the image's, its version and chip the image's own, and its signature is
 * by a known key (release or owner) or it is unsigned (the device decides whether it takes that).
 */
export function checkManifest(
  bytes: Uint8Array,
  image: FirmwareImage,
  keys: { release: readonly Uint8Array[]; owner: readonly Uint8Array[] },
  /** False: a signature by a key not known here is reported (`unknown`), not refused. */
  requireKnown = true,
): Checked {
  const fail = (error: string): Checked => ({ ok: false, error });
  const m = decodeManifest(bytes);
  if (!m) return fail("not a firmware manifest (256 bytes, openshrimp/fw-v1)");
  if (m.name !== FIRMWARE_NAME) return fail(`the manifest is for "${m.name}", not ShrimpOS`);
  if (m.size !== image.size || Buffer.from(m.sha256).toString("hex") !== image.sha256)
    return fail("the manifest is for another image (its size or SHA-256 differs)");
  if (m.version !== image.version)
    return fail(`the manifest says ${m.version}, the image ${image.version}`);
  const b = BOARDS[image.chip];
  if (!b || m.chip !== b.chip) return fail("the manifest is for another chip");
  if (isUnsigned(m)) return { ok: true, manifest: m, signer: "unsigned", keyId: null };
  const keyId = Buffer.from(m.keyId).toString("hex");
  const signed = manifestSignedBytes(bytes);
  for (const [signer, list] of [
    ["release", keys.release],
    ["owner", keys.owner],
  ] as const)
    for (const pub of list)
      if (keyIdOf(pub) === keyId && verify(null, signed, publicKeyObject(pub), m.signature))
        return { ok: true, manifest: m, signer, keyId };
  if (!requireKnown) return { ok: true, manifest: m, signer: "unknown", keyId };
  return fail(`the signature (key ${keyId}) is not by a key this hub knows, or it does not verify`);
}

/** The release keys as bytes. */
export const releaseKeys = (): Uint8Array[] =>
  RELEASE_KEYS.map((h) => new Uint8Array(Buffer.from(h, "hex")));
