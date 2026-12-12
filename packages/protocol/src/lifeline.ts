import { z } from "zod";
import { HelloHead, HubIntro, PROTOCOL_VERSION } from "./messages.ts";
import {
  FirmwareKeyOffer,
  FirmwareTrust,
  Lifeline,
  UpdateCancel,
  UpdateOffer,
  UpdateRequest,
  UpdateState,
} from "./update.ts";

/**
 * **Versions and the lifeline** (ADR 0015, section 5; epic #174's task 5).
 *
 * - **The link** (the Noise handshake, frame 1's version byte, the signed payload) is version
 *   {@link LINK_VERSION} and never changes: every hub and every shrimp from now on can open it,
 *   whatever messages they speak inside. The signed payload of the sign-in carries the link's
 *   version, not `hello.v`.
 * - **The messages** inside have their own version, `PROTOCOL_VERSION` (N). The hub announces it
 *   in its `hub` message (frame 2, before `hello`), with `lifeline`. A device speaks its own N
 *   and the one before: it says the hub's version in `hello` when that is its own N−1, else its
 *   own (`shrimp_core::protocol::hello_version`).
 * - **The hub serves N and N−1 fully** ({@link fullySpoken}). For any other version it keeps the
 *   link open for the lifeline only: it answers `hello` with a non-fatal `error` `version` and a
 *   {@link Lifeline} message, and every other message with that error; it never sends `welcome`,
 *   so an image that runs on the lifeline never proves itself and goes back by itself.
 * - **A hub that announced `lifeline`** reads the two fields `hello` gained with it, `image` and
 *   `order`. A device sends them only to such a hub: an older hub's `hello` is strict and would
 *   refuse a field it does not know (see {@link HelloHead}).
 *
 * **The frozen lifeline core** ({@link LIFELINE_MESSAGES}, with `lifeline.frozen.json` next to this
 * package's README): ADR 0015's open point 4, **not decided by the user**; this is its
 * recommendation. Each frozen message keeps its frozen fields with their meaning forever; a
 * writer may add an optional field, and every reader ignores fields it does not know. A test
 * (`lifeline.test.ts`) fails when a frozen field changes. A new handshake or sign-in comes beside
 * the old one, which the hub keeps for the lifeline indefinitely.
 */

/** The encrypted link's version: frame 1's first byte and the signed payload's version. Frozen. */
export const LINK_VERSION = 3;

/** The lifeline's own revision, announced in the `hub` message (frame 2). */
export const LIFELINE_VERSION = 1;

/** The oldest protocol version this hub serves fully (N−1). */
export const OLDEST_FULL_VERSION = PROTOCOL_VERSION - 1;

/** Whether this hub serves protocol version `v` fully (N and N−1); any other gets the lifeline. */
export const fullySpoken = (v: number): boolean =>
  v === PROTOCOL_VERSION || v === OLDEST_FULL_VERSION;

/** An `error` as a lifeline reader reads it: any code, as text. */
export const LifelineError = z.looseObject({
  t: z.literal("error"),
  code: z.string().max(64),
  message: z.string().max(200),
  fatal: z.boolean().optional(),
});

/**
 * **The frozen lifeline messages** (ADR 0015, open point 4: its recommendation, not decided):
 * each with the fields that never change. `lifeline.frozen.json` holds their JSON Schemas as
 * they were frozen; `lifeline.test.ts` compares. Besides these: the link ({@link LINK_VERSION}),
 * the sign-in's payload (`signInPayload` with the link's version), the image chunk (`0x02`) and
 * the manifest's `fw-v1` layout (`crates/shrimp-manifest`), all in the same file.
 *
 * `firmware-key` and `firmware-trust` are in the set: the hub's firmware key is what signs the
 * owner's own builds, and a hub that moved or got a new key must still be able to ask a shrimp on
 * the lifeline to trust it, or the way back to its firmware would need a release.
 */
export const LIFELINE_MESSAGES = {
  hub: { schema: HubIntro, from: "hub", frozen: ["t", "v", "hubId", "name", "lifeline"] },
  hello: {
    schema: HelloHead,
    from: "device",
    frozen: ["t", "v", "device", "firmware", "key", "sig", "image", "order"],
  },
  error: { schema: LifelineError, from: "hub", frozen: ["t", "code", "message", "fatal"] },
  lifeline: {
    schema: Lifeline,
    from: "hub",
    frozen: ["t", "v", "oldest", "hub", "firmware"],
  },
  update: { schema: UpdateOffer, from: "hub", frozen: ["t", "id", "manifest", "origin"] },
  "update-state": {
    schema: UpdateState,
    from: "device",
    frozen: ["t", "id", "state", "offset", "credit", "order", "image", "reason"],
  },
  "update-cancel": { schema: UpdateCancel, from: "hub", frozen: ["t", "id"] },
  "update-request": { schema: UpdateRequest, from: "device", frozen: ["t", "image"] },
  "firmware-key": { schema: FirmwareKeyOffer, from: "hub", frozen: ["t", "key"] },
  "firmware-trust": { schema: FirmwareTrust, from: "device", frozen: ["t", "key", "state"] },
} as const;

export type LifelineType = keyof typeof LIFELINE_MESSAGES;

/** The message types a device may send on the lifeline (besides `hello`). */
export const LIFELINE_FROM_DEVICE = ["update-state", "update-request", "firmware-trust"] as const;

/** The frozen schemas of `lifeline.frozen.json`: each message's frozen properties and required list. */
export function frozenSchemas(): Record<string, { required: string[]; properties: object }> {
  const out: Record<string, { required: string[]; properties: object }> = {};
  for (const [t, m] of Object.entries(LIFELINE_MESSAGES)) {
    const s = z.toJSONSchema(m.schema, { target: "draft-2020-12", unrepresentable: "any" }) as {
      properties: Record<string, object>;
      required?: string[];
    };
    const properties: Record<string, object> = {};
    for (const k of m.frozen) if (s.properties[k]) properties[k] = s.properties[k];
    out[t] = { required: [...(s.required ?? [])].sort(), properties };
  }
  return out;
}

/** Whether a device message's type may travel on the lifeline. */
export const lifelineFromDevice = (t: string | null): boolean =>
  t === "hello" || (LIFELINE_FROM_DEVICE as readonly string[]).includes(t ?? "");
