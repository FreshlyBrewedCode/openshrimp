import { z } from "zod";
import { DeviceId, type Parsed } from "./messages.ts";
import { Base64url, KEY_BYTES, SIGNATURE_BYTES } from "./sign-in.ts";

/**
 * Version 3's pairing messages (ADR 0010, section 3; README, "Pairing"). They travel only inside
 * a pair-mode (`NX`) link, before any `hello`: the hub's link session hands them to the pairing
 * core, never to the hub core. A connect-mode link that carries one is closed. Kept out of
 * `DeviceMessage` / `HubMessage` for that reason, as `HubIntro` is.
 *
 *   hub → device  pake-start    {via, m}        SPAKE2 side A, from the code the user typed
 *   device → hub  pake-reply    {m, mac}        side B and the device's confirmation
 *   hub → device  pake-confirm  {mac}           the hub checked the device's mac
 *   hub → device  pake-fail     {}              it did not: a wrong code (the link closes)
 *   device → hub  pair          {v, device, profile, firmware, key, sig}
 *   hub → device  paired        {name, fwkey?}  in `devices.json`: pin the hub, reconnect with NK
 */

/** The SPAKE2 message: a side byte (`A` or `B`) and a point, 33 bytes. */
export const PAKE_MESSAGE_BYTES = 33;
/** The confirmation mac (HMAC-SHA256), 32 bytes. */
export const PAKE_MAC_BYTES = 32;

export const PakeStart = z.strictObject({
  t: z.literal("pake-start"),
  /**
   * Where the secret came from: the typed code, the QR code (scanned by the phone app), or a
   * phone's own enrolment secret (`join`, ADR 0014: only on the phone's window).
   */
  via: z.enum(["code", "qr", "join"]),
  m: Base64url(PAKE_MESSAGE_BYTES),
});
export const PakeConfirm = z.strictObject({
  t: z.literal("pake-confirm"),
  mac: Base64url(PAKE_MAC_BYTES),
});
/**
 * The device's mac did not check out: the code typed was not the code shown (or someone else
 * answered). The device shows "Pairing failed", counts an attempt and waits 10 s before it asks
 * again with a new code. Sent so a device can tell a wrong code from a dropped link (spike #110).
 */
export const PakeFail = z.strictObject({ t: z.literal("pake-fail") });
export const Paired = z.strictObject({
  t: z.literal("paired"),
  /** The name the user gave the device on the hub. */
  name: z.string().min(1).max(40),
  /**
   * The hub's firmware key (Ed25519, 32 bytes; ADR 0015, section 2), offered inside the pairing
   * channel after both confirmations: the device asks "Trust firmware from <hub>?" and keeps it
   * with the hub binding only on a Yes on its panel. Absent from a hub before that (additive: a
   * device that does not know it ignores it).
   */
  fwkey: Base64url(KEY_BYTES).optional(),
});
export const PairHubMessage = z.discriminatedUnion("t", [PakeStart, PakeConfirm, PakeFail, Paired]);
export type PairHubMessage = z.infer<typeof PairHubMessage>;

export const PakeReply = z.strictObject({
  t: z.literal("pake-reply"),
  m: Base64url(PAKE_MESSAGE_BYTES),
  mac: Base64url(PAKE_MAC_BYTES),
});
/**
 * The device's identity, only after it checked the hub's mac: `sig` over the version 3 payload
 * with the pairing separator (`openshrimp/device-pairing`) and this link's `h`.
 */
export const Pair = z.strictObject({
  t: z.literal("pair"),
  v: z.number().int().positive(),
  device: DeviceId,
  profile: z.string().min(1).max(32),
  firmware: z.string().min(1).max(32),
  key: Base64url(KEY_BYTES),
  sig: Base64url(SIGNATURE_BYTES),
});
export const PairDeviceMessage = z.discriminatedUnion("t", [PakeReply, Pair]);
export type PairDeviceMessage = z.infer<typeof PairDeviceMessage>;

function parse<T>(schema: z.ZodType<T>, text: string): Parsed<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, message: r.data };
  const first = r.error.issues[0]!;
  const at = first.path.length ? first.path.join(".") : "message";
  return { ok: false, error: `${at}: ${first.message}`.slice(0, 200) };
}

export const parsePairHubMessage = (text: string): Parsed<PairHubMessage> =>
  parse(PairHubMessage, text);
export const parsePairDeviceMessage = (text: string): Parsed<PairDeviceMessage> =>
  parse(PairDeviceMessage, text);

/** Is this the `t` of a pairing message (fatal on a connect-mode link)? */
export const isPairingType = (t: unknown): boolean =>
  typeof t === "string" &&
  ["pake-start", "pake-reply", "pake-confirm", "pake-fail", "pair", "paired"].includes(t);
