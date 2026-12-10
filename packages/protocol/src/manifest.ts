/**
 * The signed manifest of a firmware image (spike #155, ADR 0015), as `crates/shrimp-manifest`
 * defines it: 256 bytes, a detached file next to the ESP-IDF app image (`<image>.manifest`) and
 * the `manifest` of the hub's `update` offer (base64url). Pure encoding here (the browser imports
 * this package); signing and checking a signature are the hub's (node:crypto's Ed25519,
 * `packages/hub/src/update/signing.ts`). The test vectors are the crate's
 * (`crates/shrimp-manifest/tests/vectors.json`), checked by both.
 *
 * | Offset | Bytes | Field                                                                  |
 * | ------ | ----- | ---------------------------------------------------------------------- |
 * | 0      | 16    | the context, ASCII `openshrimp/fw-v1`                                  |
 * | 16     | 32    | name (UTF-8, NUL-padded), `shrimp-firmware`                            |
 * | 48     | 32    | version, `0.1.1+4792e6f`                                               |
 * | 80     | 32    | the oldest running version it may replace (empty: any)                 |
 * | 112    | 16    | board, `c6-amoled-2.16`                                                |
 * | 128    | 16    | partition layout, `ota-7m-v1`                                          |
 * | 144    | 2     | chip (`esp_chip_id_t`), u16 LE                                         |
 * | 146    | 2     | security epoch, u16 LE                                                 |
 * | 148    | 4     | image size, u32 LE                                                     |
 * | 152    | 32    | image SHA-256                                                          |
 * | 184    | 8     | key id: SHA-256(public key)[0..8]; zeros: unsigned                     |
 * | 192    | 64    | Ed25519 over bytes 0..191; zeros: unsigned                             |
 */

export const MANIFEST_BYTES = 256;
export const MANIFEST_SIGNED_BYTES = 192;
export const MANIFEST_CONTEXT = "openshrimp/fw-v1";
export const FIRMWARE_NAME = "shrimp-firmware";
/** The desk board and the layout its OTA firmware expects. */
export const BOARD_C6 = "c6-amoled-2.16";
export const LAYOUT_OTA_7M = "ota-7m-v1";

export interface FirmwareManifest {
  name: string;
  version: string;
  replaces: string;
  board: string;
  layout: string;
  chip: number;
  epoch: number;
  size: number;
  sha256: Uint8Array;
  keyId: Uint8Array;
  signature: Uint8Array;
}

const FIELDS = [
  ["name", 16, 32],
  ["version", 48, 32],
  ["replaces", 80, 32],
  ["board", 112, 16],
  ["layout", 128, 16],
] as const;

/** The 256 bytes (the key id and signature as given; zeros for an unsigned one). */
export function encodeManifest(m: FirmwareManifest): Uint8Array {
  const b = new Uint8Array(MANIFEST_BYTES);
  const v = new DataView(b.buffer);
  b.set(new TextEncoder().encode(MANIFEST_CONTEXT), 0);
  for (const [k, at, len] of FIELDS) {
    const t = new TextEncoder().encode(m[k]);
    if (t.length >= len || t.includes(0)) throw new Error(`manifest: ${k} is too long`);
    b.set(t, at);
  }
  v.setUint16(144, m.chip, true);
  v.setUint16(146, m.epoch, true);
  v.setUint32(148, m.size, true);
  if (m.sha256.length !== 32 || m.keyId.length !== 8 || m.signature.length !== 64)
    throw new Error("manifest: a hash, key id or signature of the wrong length");
  b.set(m.sha256, 152);
  b.set(m.keyId, 184);
  b.set(m.signature, 192);
  return b;
}

/** Reads 256 bytes; null if they are not a manifest. The signature is not checked here. */
export function decodeManifest(b: Uint8Array): FirmwareManifest | null {
  if (b.length !== MANIFEST_BYTES) return null;
  if (new TextDecoder().decode(b.subarray(0, 16)) !== MANIFEST_CONTEXT) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Record<string, string> = {};
  for (const [k, at, len] of FIELDS) {
    const f = b.subarray(at, at + len);
    const end = f.indexOf(0) < 0 ? len : f.indexOf(0);
    if (f.subarray(end).some((c) => c !== 0)) return null;
    try {
      out[k] = new TextDecoder("utf-8", { fatal: true }).decode(f.subarray(0, end));
    } catch {
      return null;
    }
  }
  return {
    name: out.name!,
    version: out.version!,
    replaces: out.replaces!,
    board: out.board!,
    layout: out.layout!,
    chip: v.getUint16(144, true),
    epoch: v.getUint16(146, true),
    size: v.getUint32(148, true),
    sha256: b.slice(152, 184),
    keyId: b.slice(184, 192),
    signature: b.slice(192, 256),
  };
}

/** The bytes the signature covers (0..191, the key id included). */
export const manifestSignedBytes = (b: Uint8Array): Uint8Array =>
  b.subarray(0, MANIFEST_SIGNED_BYTES);

export const isUnsigned = (m: FirmwareManifest): boolean =>
  m.keyId.every((x) => x === 0) && m.signature.every((x) => x === 0);
