import { z } from "zod";

/**
 * Firmware updates over the air (spike #155, ADR 0015, proposed). Protocol version 3 only: the
 * offer, the image and the device's answers travel inside the encrypted link, so they reach only
 * the hub the device pinned at pairing, and only a device the hub paired. Additive: a device that
 * does not know `update` ignores it (the Rust core reads it as an unknown message), and a hub
 * that does not know `update-state` answers it with an `invalid` error (not fatal).
 *
 *   hub → device   update {id, manifest, chunk, origin}             the offer, with the signed manifest
 *   device → hub   update-state {id, state: "pull", offset, credit} send me `credit` chunks from `offset`
 *   hub → device   (binary) 0x02 · id · offset · bytes             one chunk of the image
 *   device → hub   update-state {id, state: "done"}                 written and checked; restarting
 *   device → hub   update-state {state: "proven", firmware}         after the restart: the new image
 *                                                                   reached its hub and is kept
 *   device → hub   update-state {state: "rolled-back", firmware}    or: it did not, the slot before runs
 *
 * **Flow control is the device's**: the hub sends only what a `pull` asked for, so a device that
 * writes flash slowly is never flooded; a `pull` names the first byte the device does not have,
 * so a pull after a reconnect is the resume. The hub sends a chunk at most once per connection.
 */

/** The binary frame kind of an image chunk (hub → device; byte 0). `0x01` is audio (device → hub). */
export const IMAGE_CHUNK = 0x02;
/** Bytes before a chunk's data: the kind, the offer's id (u32 LE), the offset (u32 LE). */
export const IMAGE_CHUNK_HEADER_BYTES = 9;
/** The chunk size the hub offers: one flash sector. */
export const IMAGE_CHUNK_BYTES = 4096;
/** Chunk sizes a device may be offered. */
export const IMAGE_CHUNK_MIN = 512;
export const IMAGE_CHUNK_MAX = 16384;
/** At most this many chunks may be outstanding for one `pull`. */
export const IMAGE_CREDIT_MAX = 32;
/** The largest image (the board's app slot is 7 MB; 16 MB is the flash). */
export const IMAGE_MAX_BYTES = 16 * 1024 * 1024;

/** A firmware version: semver core, then `+` and the build (the commit), e.g. `0.1.0+99cd132`. */
export const FirmwareVersion = z
  .string()
  .max(31)
  .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(\+[0-9A-Za-z.-]{1,20})?$/);

/** Who offers it: the owner's command, or the hub by itself (an automatic update from a release). */
export const UPDATE_ORIGINS = ["owner", "auto"] as const;

/**
 * The offer (hub → device). `id` names this offer; a resent offer with the same id resumes it.
 * Everything about the image is in its signed manifest (manifest.ts): the device checks the
 * signature, the board, the layout, the version and the epoch before it writes a byte, and the
 * image's SHA-256 before it makes the slot bootable.
 */
export const UpdateOffer = z.strictObject({
  t: z.literal("update"),
  id: z.number().int().min(1).max(0xffffffff),
  /** The 256-byte manifest, base64url (342 characters). */
  manifest: z.string().regex(/^[A-Za-z0-9_-]{342}$/),
  chunk: z.number().int().min(IMAGE_CHUNK_MIN).max(IMAGE_CHUNK_MAX),
  origin: z.enum(UPDATE_ORIGINS),
  /** The owner allowed an older version (`device update --allow-downgrade`). */
  downgrade: z.literal(true).optional(),
});
export type UpdateOffer = z.infer<typeof UpdateOffer>;

/** Withdraw an offer (hub → device): the device stops writing and forgets what it wrote. */
export const UpdateCancel = z.strictObject({
  t: z.literal("update-cancel"),
  id: z.number().int().min(1).max(0xffffffff),
});
export type UpdateCancel = z.infer<typeof UpdateCancel>;

export const UPDATE_STATES = [
  /** Send `credit` chunks from `offset` (the first byte the device does not have). */
  "pull",
  /** Every byte is in; the device checks the hash and the image. */
  "verifying",
  /** Written, checked, the slot chosen for the next boot: the device restarts now. */
  "done",
  /** The device will not take this offer (`reason`). Nothing was written. */
  "refused",
  /** The transfer or the check failed (`reason`); the device keeps running what it runs. */
  "failed",
  /** After the restart: the new image proved itself (it reached this hub) and is kept. */
  "proven",
  /** After the restart: the new image (`firmware`) did not prove itself; the slot before runs. */
  "rolled-back",
] as const;
export type UpdateStateName = (typeof UPDATE_STATES)[number];

export const UPDATE_REASONS = [
  // refused
  "busy",
  "pending",
  "version",
  "same",
  "size",
  "battery",
  "slot",
  "header",
  "manifest",
  "signature",
  "unsigned",
  "board",
  "layout",
  "epoch",
  "replaces",
  "approval",
  // failed
  "write",
  "hash",
  "image",
  "cancelled",
  "link",
  // rolled-back
  "timeout",
  "reset",
] as const;
export type UpdateReason = (typeof UPDATE_REASONS)[number];

/** The device's side (device → hub). */
export const UpdateState = z.strictObject({
  t: z.literal("update-state"),
  /** The offer it answers; absent on `proven` and `rolled-back` (a new boot knows no offer). */
  id: z.number().int().min(1).max(0xffffffff).optional(),
  state: z.enum(UPDATE_STATES),
  offset: z.number().int().min(0).max(IMAGE_MAX_BYTES).optional(),
  credit: z.number().int().min(1).max(IMAGE_CREDIT_MAX).optional(),
  /** `proven`: the version now running; `rolled-back`: the version that was tried. */
  firmware: FirmwareVersion.optional(),
  reason: z.enum(UPDATE_REASONS).optional(),
});
export type UpdateState = z.infer<typeof UpdateState>;

/** One image chunk as it goes inside the link's binary kind. */
export function encodeImageChunk(id: number, offset: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(IMAGE_CHUNK_HEADER_BYTES + data.length);
  const view = new DataView(out.buffer);
  out[0] = IMAGE_CHUNK;
  view.setUint32(1, id >>> 0, true);
  view.setUint32(5, offset >>> 0, true);
  out.set(data, IMAGE_CHUNK_HEADER_BYTES);
  return out;
}

export type ImageChunk = { id: number; offset: number; data: Uint8Array };

/** Reads an image chunk back (the fake devices in tests do): null if it is not one. */
export function decodeImageChunk(frame: Uint8Array): ImageChunk | null {
  if (frame.length < IMAGE_CHUNK_HEADER_BYTES || frame[0] !== IMAGE_CHUNK) return null;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    id: view.getUint32(1, true),
    offset: view.getUint32(5, true),
    data: frame.subarray(IMAGE_CHUNK_HEADER_BYTES),
  };
}

/** A version's parts: `[major, minor, patch]` and the build; null if it is not one. */
export function parseFirmwareVersion(
  v: string,
): { core: [number, number, number]; build: string } | null {
  const m = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:\+([0-9A-Za-z.-]{1,20}))?$/.exec(v);
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], build: m[4] ?? "" };
}

/**
 * How `offered` compares with `running` by the versions' cores (the build after `+` is a commit
 * and orders nothing): 1 newer, 0 the same core (a rebuild), -1 older; null if either is not a
 * version (an old board says `0.1.0+dev`, still a version).
 */
export function compareFirmware(offered: string, running: string): -1 | 0 | 1 | null {
  const a = parseFirmwareVersion(offered);
  const b = parseFirmwareVersion(running);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) {
    if (a.core[i]! > b.core[i]!) return 1;
    if (a.core[i]! < b.core[i]!) return -1;
  }
  return 0;
}
