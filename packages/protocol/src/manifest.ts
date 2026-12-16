/**
 * The signed manifest of a firmware image (ADR 0015, section 3), the TypeScript twin of
 * `crates/shrimp-manifest`: 256 bytes, context `openshrimp/fw-v1`, detached from the image (a
 * release hosts both; the hub's `update` offer carries it, base64url). The byte layout is in the
 * crate's README. Pure encoding here (the browser imports this package); signing and checking a
 * signature are the hub's (`node:crypto`, `packages/hub/src/update/manifest.ts`). Both are
 * checked against the crate's test vectors (`crates/shrimp-manifest/tests/vectors.json`).
 *
 * There is no unsigned manifest: zeros for the key id and the signature make a draft (the bytes
 * a signer signs), and a draft never verifies.
 */

export const MANIFEST_BYTES = 256;
/** The signature covers bytes 0 to 191 (every field, the key id included). */
export const MANIFEST_SIGNED_BYTES = 192;
export const MANIFEST_CONTEXT = "openshrimp/fw-v1";
/** The name ShrimpOS's images carry (the manifest's and the app description's). */
export const FIRMWARE_NAME = "shrimp-firmware";
/** The boards, their shared partition layout with two 7 MB slots, and ESP-IDF's chip ids. */
export const BOARD_C6 = "c6-amoled-2.16";
export const BOARD_S3 = "s3-amoled-2.16";
export const LAYOUT_OTA_7M = "ota-7m-v1";
export const CHIP_C6 = 13;
export const CHIP_S3 = 9;

/** The model in ShrimpOS's signed hello selects the offer. The receiver still
 * checks the manifest's signature, board and chip before accepting it. */
export const BOARD_BY_MODEL: ReadonlyMap<string, string> = new Map([
  ["shrimp-c6", BOARD_C6],
  ["shrimp-s3", BOARD_S3],
]);

export interface FirmwareManifest {
  /** `shrimp-firmware`. */
  name: string;
  /** The release the image first shipped in (`0.3.0`): shown, never compared. */
  version: string;
  /** The order number: newer, older and downgrades are decided by it. */
  order: number;
  /** The lowest order of a running image this one may replace (0: any). */
  minOrder: number;
  /** Once this image proved itself, the device refuses any image of a lower order. */
  floor: number;
  /** The protocol version the firmware speaks. */
  protocol: number;
  /** ESP-IDF's `esp_chip_id_t`. */
  chip: number;
  board: string;
  layout: string;
  size: number;
  sha256: Uint8Array;
  keyId: Uint8Array;
  signature: Uint8Array;
}

/** Why bytes are not a manifest (the crate's `Error`). */
export type ManifestError = "length" | "context" | "text" | "reserved";

const TEXT = [
  ["name", 16, 32],
  ["version", 48, 32],
  ["board", 96, 16],
  ["layout", 112, 16],
] as const;
const U32 = [
  ["order", 80],
  ["minOrder", 84],
  ["floor", 88],
  ["size", 128],
] as const;
const U16 = [
  ["protocol", 92],
  ["chip", 94],
] as const;
const SHA_AT = 132;
const RESERVED_AT = 164;
const KEY_ID_AT = 184;
const SIG_AT = 192;

const u32 = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const u16 = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffff;

/** The 256 bytes (the key id and signature as given; zeros make a draft). Throws on a field that
 * does not fit. */
export function encodeManifest(m: FirmwareManifest): Uint8Array {
  const b = new Uint8Array(MANIFEST_BYTES);
  const v = new DataView(b.buffer);
  b.set(new TextEncoder().encode(MANIFEST_CONTEXT), 0);
  for (const [k, at, len] of TEXT) {
    const t = new TextEncoder().encode(m[k]);
    // At least one NUL at the end of every text field.
    if (t.length >= len || t.includes(0)) throw new Error(`manifest: ${k} does not fit`);
    b.set(t, at);
  }
  for (const [k, at] of U32) {
    if (!u32(m[k])) throw new Error(`manifest: ${k} is not a u32`);
    v.setUint32(at, m[k], true);
  }
  for (const [k, at] of U16) {
    if (!u16(m[k])) throw new Error(`manifest: ${k} is not a u16`);
    v.setUint16(at, m[k], true);
  }
  if (m.sha256.length !== 32 || m.keyId.length !== 8 || m.signature.length !== 64)
    throw new Error("manifest: a hash, key id or signature of the wrong length");
  b.set(m.sha256, SHA_AT);
  b.set(m.keyId, KEY_ID_AT);
  b.set(m.signature, SIG_AT);
  return b;
}

/** Reads 256 bytes, or says why they are not a manifest. The signature is not checked here. */
export function readManifest(
  b: Uint8Array,
): { ok: true; manifest: FirmwareManifest } | { ok: false; error: ManifestError } {
  const fail = (error: ManifestError) => ({ ok: false, error }) as const;
  if (b.length !== MANIFEST_BYTES) return fail("length");
  if (new TextDecoder().decode(b.subarray(0, 16)) !== MANIFEST_CONTEXT) return fail("context");
  if (b.subarray(RESERVED_AT, KEY_ID_AT).some((c) => c !== 0)) return fail("reserved");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text: Record<string, string> = {};
  for (const [k, at, len] of TEXT) {
    const f = b.subarray(at, at + len);
    // Every text field ends in a NUL: one that fills its place is refused, as the crate does.
    const end = f.indexOf(0);
    if (end < 0 || f.subarray(end).some((c) => c !== 0)) return fail("text");
    try {
      text[k] = new TextDecoder("utf-8", { fatal: true }).decode(f.subarray(0, end));
    } catch {
      return fail("text");
    }
  }
  return {
    ok: true,
    manifest: {
      name: text.name!,
      version: text.version!,
      order: v.getUint32(80, true),
      minOrder: v.getUint32(84, true),
      floor: v.getUint32(88, true),
      protocol: v.getUint16(92, true),
      chip: v.getUint16(94, true),
      board: text.board!,
      layout: text.layout!,
      size: v.getUint32(128, true),
      sha256: b.slice(SHA_AT, SHA_AT + 32),
      keyId: b.slice(KEY_ID_AT, KEY_ID_AT + 8),
      signature: b.slice(SIG_AT, SIG_AT + 64),
    },
  };
}

/** Reads 256 bytes; null if they are not a manifest. */
export function decodeManifest(b: Uint8Array): FirmwareManifest | null {
  const r = readManifest(b);
  return r.ok ? r.manifest : null;
}

/** The bytes the signature covers (0 to 191, the key id included). */
export const manifestSignedBytes = (b: Uint8Array): Uint8Array =>
  b.subarray(0, MANIFEST_SIGNED_BYTES);
