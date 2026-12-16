import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import {
  BOARD_C6,
  BOARD_S3,
  CHIP_C6,
  CHIP_S3,
  encodeManifest,
  FIRMWARE_NAME,
  LAYOUT_OTA_7M,
  manifestSignedBytes,
  PROTOCOL_VERSION,
  readManifest,
  type FirmwareManifest,
  type ManifestError,
} from "@openshrimp/protocol";
import { verifyEd25519 } from "../device-auth.ts";
import { HUB_ROOT, isCheckout } from "../version.ts";
import type { FirmwareImage } from "./image.ts";
import { STABLE_RELEASE_KEYS } from "./release-keys.ts";

/**
 * Making and checking firmware manifests on the hub (ADR 0015, section 3): the encoding is
 * `@openshrimp/protocol`'s (the twin of `crates/shrimp-manifest`), Ed25519 is `node:crypto`'s.
 * Checked against the crate's test vectors (`manifest.test.ts`).
 *
 * The device is the authority on what it installs (`shrimp_core::update`, with `verify_strict`);
 * the hub checks a manifest so a wrong file never leaves it, and says why in words. Like the
 * device, it refuses small-order keys (`verifyEd25519`).
 */

/** The fields a signer fills in; the key id and the signature come from the key. */
export type ManifestFields = Omit<FirmwareManifest, "keyId" | "signature">;

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const privateKeyOf = (seed: Uint8Array) =>
  createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });

/** The raw 32-byte public key of a 32-byte Ed25519 seed. */
export const publicKeyOf = (seed: Uint8Array): Uint8Array =>
  new Uint8Array(
    createPublicKey(privateKeyOf(seed)).export({ format: "der", type: "spki" }).subarray(12),
  );

/** A key id: the first 8 bytes of SHA-256(public key). */
export const keyIdOf = (pub: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(pub).digest().subarray(0, 8));

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** Signs: the key id, then Ed25519 over the first 192 bytes. Returns the 256 bytes. */
export function signManifest(fields: ManifestFields, seed: Uint8Array): Uint8Array {
  if (seed.length !== 32) throw new Error("an Ed25519 seed is 32 bytes");
  const draft = encodeManifest({
    ...fields,
    keyId: keyIdOf(publicKeyOf(seed)),
    signature: new Uint8Array(64),
  });
  const sig = sign(null, manifestSignedBytes(draft), privateKeyOf(seed));
  const out = new Uint8Array(draft);
  out.set(sig, 192);
  return out;
}

/** Whether `pub` signed these bytes (its key id must be the manifest's). */
export function verifyManifest(bytes: Uint8Array, pub: Uint8Array): boolean {
  const r = readManifest(bytes);
  if (!r.ok || hex(r.manifest.keyId) !== hex(keyIdOf(pub))) return false;
  return verifyEd25519(manifestSignedBytes(bytes), pub, r.manifest.signature);
}

/** The keys a manifest may be signed by, as the hub knows them. */
export interface ManifestKeys {
  /** The project's release keys (public halves). */
  release: readonly Uint8Array[];
  /** This hub's firmware key (public half). */
  hub?: Uint8Array | null;
}

export type ManifestCheck =
  | { ok: true; manifest: FirmwareManifest; signer: "release" | "hub" }
  | { ok: false; error: ManifestError | "signature"; message: string };

const NOT_A_MANIFEST: Record<ManifestError, string> = {
  length: "a firmware manifest is 256 bytes",
  context: "not a firmware manifest (it does not start openshrimp/fw-v1)",
  text: "the manifest is damaged (a text field is not text)",
  reserved: "the manifest is of a later format, or damaged",
};

/** Reads a manifest and finds who signed it among `keys`; the message is a sentence for people. */
export function checkManifest(bytes: Uint8Array, keys: ManifestKeys): ManifestCheck {
  const r = readManifest(bytes);
  if (!r.ok) return { ok: false, error: r.error, message: NOT_A_MANIFEST[r.error] };
  for (const pub of keys.release)
    if (verifyManifest(bytes, pub)) return { ok: true, manifest: r.manifest, signer: "release" };
  if (keys.hub && verifyManifest(bytes, keys.hub))
    return { ok: true, manifest: r.manifest, signer: "hub" };
  return {
    ok: false,
    error: "signature",
    message: r.manifest.signature.every((b) => b === 0)
      ? "the manifest is not signed"
      : `the manifest is signed by key ${hex(r.manifest.keyId)}, which is neither a release key nor this hub's, or the signature does not verify`,
  };
}

/**
 * **Development switch, INSECURE: trust the TEST release key (#186).** It mirrors the firmware's
 * default cargo feature `insecure-test-release-key` (`crates/shrimp-firmware/Cargo.toml`; a test
 * keeps the two the same). The key (id `5bb8534e5eeee865`) was made for the first board run of
 * the firmware's receiver; its private half is not in this repository. With it a board can take
 * a test image before its hub's own firmware key is trusted on the panel (epic #174's task 4).
 * Only a checkout trusts it, whatever the switch says ([`trustsTestKey`]).
 */
export const TEST_RELEASE_KEY_SWITCH = true;

/**
 * Whether a hub whose root is `root` trusts the TEST key: only with the switch on, and only in a
 * git checkout (`isCheckout`, the same test as the hub's version: `.git` at the root and no
 * release stamp). A release, a Nix package, a source archive, an install whose stamp went
 * missing: none of them trusts it. The pack step checks this on the tree it packs, and
 * `openshrimp selfcheck` refuses any install that trusts it and is not a checkout.
 */
export const trustsTestKey = (root: string = HUB_ROOT, testSwitch = TEST_RELEASE_KEY_SWITCH) =>
  testSwitch && isCheckout(root);

/** Whether this hub trusts the TEST key: the switch, in a checkout only. */
export const TRUST_TEST_RELEASE_KEY = trustsTestKey();

export const TEST_RELEASE_KEY = new Uint8Array(
  Buffer.from("3435780a4bf3e5a94a13fcca2a30e9af77807e8af2f408c305b10c113a1cc061", "hex"),
);

/**
 * The project's release keys (public halves), as the firmware compiles them in
 * (`crates/shrimp-firmware/src/ota.rs`, `RELEASE_KEYS`): the stable release keys
 * (`release-keys.ts`: the primary and the spare) and the TEST key, that one only with [`TRUST_TEST_RELEASE_KEY`].
 */
export const RELEASE_KEYS: readonly Uint8Array[] = [
  ...STABLE_RELEASE_KEYS,
  ...(TRUST_TEST_RELEASE_KEY ? [TEST_RELEASE_KEY] : []),
];

/** The board and partition layout an image is made for, by its chip. */
export const BOARDS: Record<number, { board: string; layout: string }> = {
  [CHIP_C6]: { board: BOARD_C6, layout: LAYOUT_OTA_7M },
  [CHIP_S3]: { board: BOARD_S3, layout: LAYOUT_OTA_7M },
};

/**
 * The order of a build that is not a release: the order of the release it is based on (ADR 0015,
 * open point 9, not decided: its recommendation). There is no release yet, so 0: a hub-signed
 * build is a sideways install over a cable-flashed image (order 0) or another build, which a
 * shrimp takes by the owner's command only.
 */
export const BUILD_ORDER = 0;

export interface ManifestOptions {
  /** The release the image belongs to (shown, never compared). */
  version: string;
  order?: number;
  minOrder?: number;
  floor?: number;
}

/** The manifest's fields for an image (to be signed), or why there are none. */
export function manifestFor(
  image: FirmwareImage,
  o: ManifestOptions,
): { ok: true; fields: ManifestFields } | { ok: false; error: string } {
  const b = BOARDS[image.chip];
  if (!b) return { ok: false, error: `no shrimp board for chip id ${image.chip} yet` };
  const order = o.order ?? BUILD_ORDER;
  const floor = o.floor ?? 0;
  if (floor > order)
    return { ok: false, error: `the floor (${floor}) is above the image's own order (${order})` };
  const fields: ManifestFields = {
    name: FIRMWARE_NAME,
    version: o.version,
    order,
    minOrder: o.minOrder ?? 0,
    floor,
    protocol: PROTOCOL_VERSION,
    chip: image.chip,
    board: b.board,
    layout: b.layout,
    size: image.size,
    sha256: new Uint8Array(Buffer.from(image.sha256, "hex")),
  };
  try {
    encodeManifest({ ...fields, keyId: new Uint8Array(8), signature: new Uint8Array(64) });
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  return { ok: true, fields };
}

/** Why a manifest is not this image's (in words), or null when it is. */
export function mismatch(m: FirmwareManifest, image: FirmwareImage): string | null {
  if (m.name !== FIRMWARE_NAME) return `the manifest is for "${m.name}", not ShrimpOS`;
  if (m.size !== image.size || hex(m.sha256) !== image.sha256)
    return "the manifest is for another image (its size or SHA-256 differs)";
  if (m.chip !== image.chip) return "the manifest is for another chip than the image";
  if (m.floor > m.order) return "the manifest's floor is above its own order";
  return null;
}
