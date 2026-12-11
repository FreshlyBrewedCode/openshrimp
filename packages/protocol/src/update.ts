import { z } from "zod";

/**
 * Firmware updates over the air (ADR 0015, section 3): **the lifeline messages**. They travel
 * only inside the encrypted link (protocol version 3), so they reach only the hub the device
 * pinned at pairing, and only a device the hub paired. A device takes nothing that a key it
 * trusts did not sign (the manifest, manifest.ts): the link says which hub offers, never what
 * the image is.
 *
 *   hub → device   update {id, manifest, origin}                    the offer, with the signed manifest
 *   device → hub   update-state {id, state: "pull", offset, credit} send me `credit` chunks from `offset`
 *   hub → device   (binary) 0x02 · id · offset · up to 4096 bytes   one chunk of the image
 *   device → hub   update-state {id, state: "verifying"}            every byte is in; checking
 *   device → hub   update-state {id, state: "done"}                 written and checked; restarting
 *   device → hub   update-state {id, state: "refused"|"failed", reason}
 *   device → hub   update-state {state: "proven", image}            after the restart: kept
 *   device → hub   update-state {state: "rolled-back", image, reason}  or: the slot before runs
 *   hub → device   update-cancel {id}                               withdraw the offer
 *
 * **The device pulls:** 8 chunks, and again after every 4 written (32 KB in memory at most). The
 * hub sends only what a `pull` asked for, at most once per connection. After a dropped link the
 * hub offers again with the same `id` and the device continues from the first byte it does not
 * have; after a restart it starts at 0.
 *
 * These messages must stay stable across every version (ADR 0015, section 5): a shrimp the hub
 * refuses for everything else must still be updated through them. Change them only additively.
 */

/** The binary frame kind of an image chunk (hub → device; byte 0). `0x01` is audio (device → hub). */
export const IMAGE_CHUNK = 0x02;
/** Bytes before a chunk's data: the kind, the offer's id (u32 LE), the offset (u32 LE). */
export const IMAGE_CHUNK_HEADER_BYTES = 9;
/** A chunk carries at most this many bytes of the image (one flash sector). */
export const IMAGE_CHUNK_BYTES = 4096;
/** One pull asks for this many chunks; the device pulls again after every half of them. */
export const IMAGE_PULL_CREDIT = 8;
/** The largest image (the board's app slot is 7 MB; 16 MB is the whole flash). */
export const IMAGE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Who asked for the image, in the hub's word (`shrimp_core::update::Origin`): `owner`, the
 * owner's own command for this image (the CLI, or an explicit Yes about this very image);
 * `approved`, the owner's Yes to a system update; `auto`, the hub by itself, not yet approved. A
 * device believes its own hub; a guest hub's offer always counts as not approved. Only `owner`
 * may downgrade or install sideways.
 */
export const UPDATE_ORIGINS = ["owner", "approved", "auto"] as const;
export type UpdateOrigin = (typeof UPDATE_ORIGINS)[number];

const OfferId = z.number().int().min(1).max(0xffffffff);

/**
 * The offer (hub → device). `id` names this offer; offered again with the same id, it
 * continues. Everything about the image is in its signed manifest.
 */
export const UpdateOffer = z.strictObject({
  t: z.literal("update"),
  id: OfferId,
  /** The 256-byte manifest, base64url (342 characters). */
  manifest: z.string().regex(/^[A-Za-z0-9_-]{342}$/),
  origin: z.enum(UPDATE_ORIGINS),
});
export type UpdateOffer = z.infer<typeof UpdateOffer>;

/** Withdraw an offer (hub → device): the device stops writing and gives up what it wrote. */
export const UpdateCancel = z.strictObject({
  t: z.literal("update-cancel"),
  id: OfferId,
});
export type UpdateCancel = z.infer<typeof UpdateCancel>;

export const UPDATE_STATES = [
  "pull",
  "verifying",
  "done",
  "refused",
  "failed",
  "proven",
  "rolled-back",
] as const;
export type UpdateStateName = (typeof UPDATE_STATES)[number];

/**
 * Why a device refuses an offer, a transfer fails, or an image went back: the names of
 * `shrimp_core::update::Reason` (a test reads the Rust list).
 */
export const UPDATE_REASONS = [
  "busy",
  "pending",
  "same",
  "size",
  "battery",
  "slot",
  "header",
  "manifest",
  "signature",
  "board",
  "chip",
  "layout",
  "floor",
  "replaces",
  "downgrade",
  "sideways",
  "approval",
  "write",
  "hash",
  "image",
  "cancelled",
  "timeout",
  "reset",
] as const;
export type UpdateReason = (typeof UPDATE_REASONS)[number];

/** An image's SHA-256, lowercase hex. */
export const ImageHash = z.string().regex(/^[0-9a-f]{64}$/);

/** The device's side (device → hub). */
export const UpdateState = z.strictObject({
  t: z.literal("update-state"),
  /** The offer it answers; absent on `proven` and `rolled-back` (a new boot knows no offer). */
  id: OfferId.optional(),
  state: z.enum(UPDATE_STATES),
  /** `pull`: the first byte the device does not have. */
  offset: z.number().int().min(0).max(IMAGE_MAX_BYTES).optional(),
  /** `pull`: how many chunks to send. */
  credit: z.number().int().min(1).max(IMAGE_PULL_CREDIT).optional(),
  /** `proven`, `rolled-back`: the SHA-256 of the image that was tried. */
  image: ImageHash.optional(),
  reason: z.enum(UPDATE_REASONS).optional(),
});
export type UpdateState = z.infer<typeof UpdateState>;

/** One image chunk as it goes inside the link's binary kind. */
export function encodeImageChunk(id: number, offset: number, data: Uint8Array): Uint8Array {
  if (data.length > IMAGE_CHUNK_BYTES) throw new Error("an image chunk is at most 4096 bytes");
  const out = new Uint8Array(IMAGE_CHUNK_HEADER_BYTES + data.length);
  const view = new DataView(out.buffer);
  out[0] = IMAGE_CHUNK;
  view.setUint32(1, id >>> 0, true);
  view.setUint32(5, offset >>> 0, true);
  out.set(data, IMAGE_CHUNK_HEADER_BYTES);
  return out;
}

export type ImageChunk = { id: number; offset: number; data: Uint8Array };

/** Reads an image chunk back (test devices do): null if it is not one. */
export function decodeImageChunk(frame: Uint8Array): ImageChunk | null {
  if (frame.length < IMAGE_CHUNK_HEADER_BYTES || frame[0] !== IMAGE_CHUNK) return null;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    id: view.getUint32(1, true),
    offset: view.getUint32(5, true),
    data: frame.subarray(IMAGE_CHUNK_HEADER_BYTES),
  };
}
