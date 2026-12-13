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
 *   device → hub   update-state {id?, state: "proven", order, image}   after the restart: kept
 *   device → hub   update-state {id?, state: "rolled-back", order, image, reason}  or: the slot before runs
 *   hub → device   update-cancel {id}                               withdraw the offer
 *
 * **The device pulls:** 8 chunks, and again after every 4 written (32 KB in memory at most). The
 * hub sends what a `pull` asked for, each chunk at most once per connection, every chunk 4096
 * bytes but the last. A chunk the device misses ends the transfer (`gap`); the hub then offers
 * again and the device starts at 0. After a dropped link the hub offers again with the same `id`
 * and the device continues from the first byte it does not have; after a restart it starts at 0.
 *
 * These messages must stay stable across every version (ADR 0015, section 5): a shrimp the hub
 * refuses for everything else must still be updated through them. **They change only
 * additively, and every reader is lenient:** a field it does not know is ignored; a `state` or a
 * `reason` it does not know is kept as text (the hub shows it, the device answers an offer with an
 * `origin` it does not know as `auto`); a number larger than it expects is clamped (`credit`).
 * Nothing is ever removed or renamed, and no meaning changes.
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
 * continues. Everything about the image is in its signed manifest. Lenient, as every lifeline
 * reader: another `origin` (a newer hub's) reads, and a device takes it as `auto`.
 */
export const UpdateOffer = z.looseObject({
  t: z.literal("update"),
  id: OfferId,
  /** The 256-byte manifest, base64url (342 characters). */
  manifest: z.string().regex(/^[A-Za-z0-9_-]{342}$/),
  /** One of {@link UPDATE_ORIGINS}; another reads as `auto`. */
  origin: z.string().max(64),
});
export type UpdateOffer = z.infer<typeof UpdateOffer>;

/** An offer's origin as a device takes it: one it does not know counts as `auto` (the least). */
export const updateOrigin = (o: string): UpdateOrigin =>
  (UPDATE_ORIGINS as readonly string[]).includes(o) ? (o as UpdateOrigin) : "auto";

/** Withdraw an offer (hub → device): the device stops writing and gives up what it wrote. */
export const UpdateCancel = z.looseObject({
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
 * `shrimp_core::update::Reason` (a test reads the Rust list). A newer device may say another:
 * {@link UpdateState} keeps it as text.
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
  "gap",
  "idle",
  "memory",
] as const;
export type UpdateReason = (typeof UPDATE_REASONS)[number];

/** An image's SHA-256, lowercase hex. */
export const ImageHash = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The device's side (device → hub). Lenient (the lifeline grows additively): another field is
 * ignored, another `state` or `reason` is kept as text, a larger `credit` reads (the hub sends at
 * most {@link IMAGE_PULL_CREDIT}).
 */
export const UpdateState = z.looseObject({
  t: z.literal("update-state"),
  /** The offer it answers. On `proven` and `rolled-back`, the offer that brought the image, when
   * the device kept it (a newer firmware may not have). */
  id: OfferId.optional(),
  /** One of {@link UPDATE_STATES}; another is kept, and the hub ignores it. */
  state: z.string().max(64),
  /** `pull`: the first byte the device does not have. */
  offset: z.number().int().min(0).max(0xffffffff).optional(),
  /** `pull`: how many chunks to send (the hub clamps it to {@link IMAGE_PULL_CREDIT}). */
  credit: z.number().int().min(0).max(0xffffffff).optional(),
  /** `proven`, `rolled-back`: the order of the image that was tried. */
  order: z.number().int().min(0).max(0xffffffff).optional(),
  /** `proven`, `rolled-back`: the SHA-256 of the image that was tried. */
  image: ImageHash.optional(),
  /** One of {@link UPDATE_REASONS}; another is kept as text. */
  reason: z.string().max(64).optional(),
});
export type UpdateState = z.infer<typeof UpdateState>;

/** A reason as this hub knows it, or null for one a newer device said. */
export const knownReason = (r: string | undefined): UpdateReason | null =>
  r !== undefined && (UPDATE_REASONS as readonly string[]).includes(r) ? (r as UpdateReason) : null;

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

// ---------- the hub's firmware key (ADR 0015, section 2; epic #174's task 4) ----------

/** An Ed25519 public key, unpadded base64url (32 bytes: 43 characters). */
const FirmwareKeyText = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/**
 * The hub offers its firmware key over the encrypted link to a paired device (hub → device):
 * "trust firmware this key signs?". Sent when the owner asks (`openshrimp device trust-firmware
 * <name>`): how a shrimp paired before the key existed is asked (ADR 0015, open point 1), and how
 * a hub with a new key asks again (open point 2). At pairing the key rides in `paired` instead
 * (`fwkey`, pairing.ts).
 *
 * The device hears it only on the `NK` link to the hub it pinned, and **only a press on its
 * panel answers it**: nothing the hub sends can say Yes (`shrimp_core::update::trust`). A key it
 * keeps already is answered `trusted` at once and nothing is written; another key while a
 * question is open is answered `busy`. Lenient, like the lifeline: another field is ignored.
 */
export const FirmwareKeyOffer = z.looseObject({
  t: z.literal("firmware-key"),
  /** The hub's firmware key (Ed25519 public key, 32 bytes, base64url). */
  key: FirmwareKeyText,
});
export type FirmwareKeyOffer = z.infer<typeof FirmwareKeyOffer>;

/**
 * The device's answer about a firmware key (device → hub), for the key it names: `asking` (the
 * question is on its screen), `trusted` (kept, or kept already), `declined` (the person said No,
 * or left the question: nothing changed), `busy` (another question is open), `declined-earlier`
 * (the person said No to this hub earlier this boot: not asked again until the shrimp restarts or
 * pairs again; nothing showed). A newer device may say another state: kept as text, and the hub
 * changes nothing for it.
 */
export const FIRMWARE_TRUST_STATES = [
  "asking",
  "trusted",
  "declined",
  "busy",
  "declined-earlier",
] as const;
export type FirmwareTrustState = (typeof FIRMWARE_TRUST_STATES)[number];

export const FirmwareTrust = z.looseObject({
  t: z.literal("firmware-trust"),
  /** The key the answer is about (base64url). */
  key: FirmwareKeyText,
  /** One of {@link FIRMWARE_TRUST_STATES}; another is kept as text. */
  state: z.string().max(64),
});
export type FirmwareTrust = z.infer<typeof FirmwareTrust>;

// ---------- versions: the lifeline (ADR 0015, section 5; epic #174's task 5, lifeline.ts) ----------

const U32 = z.number().int().min(0).max(0xffff_ffff);

/** One firmware image the hub can offer, as a shrimp on the lifeline sees it. */
export const LifelineImage = z.looseObject({
  /** The board it is for (`c6-amoled-2.16`). */
  board: z.string().min(1).max(32),
  /** The release it belongs to (shown, never compared). */
  version: z.string().min(1).max(24),
  /** Its order: the shrimp offers to go back only at or above its floor. */
  order: U32,
  /** Its SHA-256, lowercase hex: what `update-request` names. */
  image: ImageHash,
});
export type LifelineImage = z.infer<typeof LifelineImage>;

/** At most this many images in one `lifeline` (one per board). */
export const LIFELINE_IMAGES_MAX = 8;

/**
 * Hub → device, after a `hello` of a version the hub does not serve fully: the hub's newest
 * version `v` and its oldest full one `oldest`, its release `hub` ("0.2.0"), and the firmware it
 * can offer (`firmware`, per board; empty when it has none). A device newer than the hub shows
 * "Your hub is older (0.2.0) than this shrimp (0.3.0)" and may ask for the hub's firmware with
 * `update-request` after a Yes on its panel; a device older than the hub waits for its update.
 */
export const Lifeline = z.looseObject({
  t: z.literal("lifeline"),
  v: z.number().int().positive(),
  oldest: z.number().int().positive(),
  hub: z.string().min(1).max(32),
  firmware: z.array(LifelineImage).max(LIFELINE_IMAGES_MAX),
});
export type Lifeline = z.infer<typeof Lifeline>;

/**
 * Device → hub: the owner said Yes on the shrimp's panel to going back to the hub's firmware (the
 * image named, one of the `lifeline`'s). The hub offers it with `origin` `owner`: the Yes is the
 * owner's own command for this very image (ADR 0015, section 2, "Downgrades"); the shrimp checks
 * the manifest, the floor and everything else as for any offer.
 */
export const UpdateRequest = z.looseObject({
  t: z.literal("update-request"),
  image: ImageHash,
});
export type UpdateRequest = z.infer<typeof UpdateRequest>;
