import { createHash } from "node:crypto";
import { CHIP_C6, CHIP_S3, FIRMWARE_NAME, IMAGE_MAX_BYTES } from "@openshrimp/protocol";

/**
 * A firmware image as a shrimp writes it into its free app slot (ADR 0015): an ESP-IDF app
 * image, the `.bin` that `espflash save-image --chip esp32c6 <elf> <bin>` makes from the build's
 * ELF. The hub checks it before it signs or offers anything, so a wrong file never reaches a
 * shrimp (the shrimp checks the header again, and ESP-IDF checks the whole image before it
 * switches slots):
 *
 * - the header: magic `0xE9`, the chip it is built for, the segments inside the file, the
 *   checksum byte (XOR of every segment byte, seeded `0xEF`) and the SHA-256 ESP-IDF appends;
 * - the app description at offset 32 (`esp_app_desc_t`): magic `0xABCD5432` and the project
 *   name (`shrimp-firmware`: a hub offers only ShrimpOS).
 *
 * The image's version is not read: an image carries none (ADR 0015, 5.4); what it is, its
 * manifest says. Format: ESP-IDF's "App Image Format" (v5.5).
 */

export const IMAGE_MAGIC = 0xe9;
export const APP_DESC_MAGIC = 0xabcd5432;
const HEADER_BYTES = 24;
const SEGMENT_HEADER_BYTES = 8;
const APP_DESC_OFFSET = HEADER_BYTES + SEGMENT_HEADER_BYTES;
const APP_DESC_BYTES = 256;
const MAX_SEGMENTS = 16;
const CHECKSUM_SEED = 0xef;
/** The app slot of the two-slot layout (`ota-7m-v1`). */
export const SLOT_BYTES = 0x700000;

/** ESP-IDF's chip ids for the chips a shrimp runs on. */
export const CHIPS: Record<number, string> = { [CHIP_S3]: "esp32s3", [CHIP_C6]: "esp32c6" };

export interface FirmwareImage {
  bytes: Uint8Array;
  size: number;
  /** SHA-256 of the whole file, lowercase hex: what the manifest binds. */
  sha256: string;
  /** ESP-IDF's chip id (`esp_chip_id_t`). */
  chip: number;
}

export type ImageCheck = { ok: true; image: FirmwareImage } | { ok: false; error: string };

const cstr = (b: Uint8Array): string => {
  const end = b.indexOf(0);
  return new TextDecoder().decode(end < 0 ? b : b.subarray(0, end));
};

/** Checks a file as a ShrimpOS image. The errors are sentences for the owner: they say what to do. */
export function checkImage(bytes: Uint8Array, slotBytes = SLOT_BYTES): ImageCheck {
  const fail = (error: string): ImageCheck => ({ ok: false, error });
  if (bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c)
    return fail(
      "this is the build's ELF file; make the image first: espflash save-image --chip esp32c6 <elf> <image.bin>",
    );
  if (bytes.length < APP_DESC_OFFSET + APP_DESC_BYTES)
    return fail("too short to be a firmware image");
  if (bytes.length > IMAGE_MAX_BYTES) return fail("larger than 16 MB: not a firmware image");
  if (bytes[0] !== IMAGE_MAGIC)
    return fail(`not an ESP-IDF app image (first byte 0x${bytes[0]!.toString(16)}, not 0xe9)`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const segments = bytes[1]!;
  if (segments < 1 || segments > MAX_SEGMENTS)
    return fail(`${segments} segments: not an app image`);
  const chip = view.getUint16(12, true);
  if (!CHIPS[chip]) return fail(`built for chip id ${chip}, not for a shrimp's chip`);
  const hashAppended = bytes[23] === 1;

  // Walk the segments: each must lie inside the file; the checksum covers their data.
  let at = HEADER_BYTES;
  let checksum = CHECKSUM_SEED;
  for (let i = 0; i < segments; i++) {
    if (at + SEGMENT_HEADER_BYTES > bytes.length) return fail(`segment ${i} runs past the end`);
    const len = view.getUint32(at + 4, true);
    at += SEGMENT_HEADER_BYTES;
    if (at + len > bytes.length) return fail(`segment ${i} runs past the end`);
    for (let j = at; j < at + len; j++) checksum ^= bytes[j]!;
    at += len;
  }
  // Padding to 16 bytes with the checksum as the last byte.
  at += 15 - (at % 16);
  if (at >= bytes.length) return fail("the checksum is missing (the file is cut short)");
  if (bytes[at] !== checksum) return fail("the checksum does not match: the file is damaged");
  at += 1;
  if (hashAppended) {
    if (at + 32 > bytes.length) return fail("the appended hash is missing (the file is cut short)");
    const want = createHash("sha256").update(bytes.subarray(0, at)).digest();
    if (!want.equals(bytes.subarray(at, at + 32)))
      return fail("the appended SHA-256 does not match: the file is damaged");
    at += 32;
  }
  // Nothing after the image, not even blank padding: the manifest binds the file's size and
  // SHA-256, and the shrimp hashes its running image up to the image's own end, so the two must
  // be the same bytes (review of #191). `espflash save-image` adds none.
  if (at !== bytes.length)
    return fail(
      `there are ${bytes.length - at} bytes after the end of the image; make it again with espflash save-image (no padding)`,
    );
  if (bytes.length > slotBytes)
    return fail(
      `the image is ${bytes.length} bytes; a shrimp's slot holds ${slotBytes} (${Math.round((bytes.length / slotBytes) * 100)} %)`,
    );

  const desc = bytes.subarray(APP_DESC_OFFSET, APP_DESC_OFFSET + APP_DESC_BYTES);
  const dv = new DataView(desc.buffer, desc.byteOffset, desc.byteLength);
  if (dv.getUint32(0, true) !== APP_DESC_MAGIC) return fail("the image has no app description");
  const project = cstr(desc.subarray(48, 80));
  if (project !== FIRMWARE_NAME)
    return fail(
      `the image is "${project}", not ShrimpOS (${FIRMWARE_NAME}); firmware from before updates over the air names itself otherwise and needs one USB flash`,
    );
  return {
    ok: true,
    image: {
      bytes,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      chip,
    },
  };
}

/**
 * Builds a valid image around `body` (for tests and test devices): one segment holding the app
 * description and `body`, the checksum, the appended hash.
 */
export function buildTestImage(
  o: { project?: string; chip?: number; body?: Uint8Array } = {},
): Uint8Array {
  const desc = new Uint8Array(APP_DESC_BYTES);
  const dv = new DataView(desc.buffer);
  dv.setUint32(0, APP_DESC_MAGIC, true);
  desc.set(new TextEncoder().encode(o.project ?? FIRMWARE_NAME), 48);
  desc.set(new TextEncoder().encode("v5.5.2"), 112);
  const body = o.body ?? new Uint8Array(0);
  const segLen = APP_DESC_BYTES + body.length;
  let len = HEADER_BYTES + SEGMENT_HEADER_BYTES + segLen;
  len += 15 - (len % 16) + 1;
  const out = new Uint8Array(len + 32);
  const v = new DataView(out.buffer);
  out[0] = IMAGE_MAGIC;
  out[1] = 1;
  v.setUint16(12, o.chip ?? CHIP_C6, true);
  out[23] = 1;
  v.setUint32(HEADER_BYTES, 0x42000020, true);
  v.setUint32(HEADER_BYTES + 4, segLen, true);
  out.set(desc, APP_DESC_OFFSET);
  out.set(body, APP_DESC_OFFSET + APP_DESC_BYTES);
  let checksum = CHECKSUM_SEED;
  for (let j = APP_DESC_OFFSET; j < APP_DESC_OFFSET + segLen; j++) checksum ^= out[j]!;
  out[len - 1] = checksum;
  out.set(createHash("sha256").update(out.subarray(0, len)).digest(), len);
  return out;
}
