import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import {
  encodeManifest,
  manifestSignedBytes,
  readManifest,
  type FirmwareManifest,
  type ManifestError,
} from "@openshrimp/protocol";
import { verifyEd25519 } from "../device-auth.ts";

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
