import type { Define, FirmwareTrust, Scene } from "@openshrimp/protocol";

/**
 * Trusting the pinned hub's firmware key, the simulator's side (ADR 0015, section 2; epic #174's
 * task 4): the same rules as the device core (`crates/shrimp-core/src/update/trust.rs`), and the
 * same question (`shrimp_core::control::trust_widget`, a test compares them). The simulator takes
 * no firmware, but it shows and answers the question as a board does, so the flow is the same
 * end to end.
 *
 * - Only the pinned hub is heard: `paired`'s `fwkey` (inside the pairing channel) or
 *   `firmware-key` on the `NK` link to the hub it pinned. Anything else does nothing.
 * - Only a press on the simulator's buttons (or a tap) answers; nothing the hub sends can.
 * - A key that differs from the one kept asks again ("Trust the new firmware key from <hub>?"); No
 *   changes nothing. A key kept already is answered `trusted` at once.
 * - The key is kept with the pin (secure.ts `Pin.fwkey`): forgetting the hub drops it.
 */

/** The OS's question's id (`shrimp_core::control::TRUST`). */
export const TRUST_ID = "~trust-firmware";

export type TrustVia = "pairing" | "pinned" | "other";

/** The question on screen: which hub offered which key (base64url). */
export interface TrustQuestion {
  hubId: string;
  hub: string;
  key: string;
  changed: boolean;
}

/** The pinned hub now: its id and name, and the firmware key kept for it (base64url). */
export interface TrustBound {
  hubId: string;
  hub: string;
  kept: string | null;
}

type State = FirmwareTrust["state"];
const reply = (key: string, state: State): FirmwareTrust => ({ t: "firmware-trust", key, state });

/** An offer (the core's `Trust::offer`): the next question and what to answer, if anything. */
export function offerKey(
  question: TrustQuestion | null,
  via: TrustVia,
  bound: TrustBound | null,
  key: string,
): { question: TrustQuestion | null; reply: FirmwareTrust | null } {
  if (!bound || via === "other") return { question, reply: null };
  if (bound.kept === key) return { question, reply: reply(key, "trusted") };
  if (question)
    return {
      question,
      reply: reply(key, question.key === key && question.hubId === bound.hubId ? "asking" : "busy"),
    };
  return {
    question: { hubId: bound.hubId, hub: bound.hub, key, changed: bound.kept !== null },
    reply: reply(key, "asking"),
  };
}

/** A press (the core's `Trust::answer`): the key to keep (Yes, same hub), and the answer. */
export function answerKey(
  question: TrustQuestion | null,
  yes: boolean,
  bound: TrustBound | null,
): { keep: string | null; reply: FirmwareTrust | null } {
  if (!question || !bound || bound.hubId !== question.hubId) return { keep: null, reply: null };
  return yes
    ? { keep: question.key, reply: reply(question.key, "trusted") }
    : { keep: null, reply: reply(question.key, "declined") };
}

/** A hub's name for the OS's questions (`control::plain_hub`). */
export function plainHub(hub: string): string {
  const plain = [...hub].filter((c) => /[\p{L}\p{N}\-. _]/u.test(c));
  let out = plain.slice(0, 24).join("");
  const cut = plain.slice(24).some((c) => c !== " ");
  if (cut && plain[24] !== " ") {
    const i = out.lastIndexOf(" ");
    if (i >= 0) out = out.slice(0, i);
  }
  out = out.trim();
  if (!out) return "your hub";
  return cut ? `${out}…` : out;
}

/** "Trust firmware from <hub>?" (`control::trust_widget`): No / Yes on orange. */
export function trustDefine(hub: string, changed: boolean): Define {
  const name = plainHub(hub);
  return {
    t: "define",
    id: TRUST_ID,
    rev: 1,
    status: "needs-you",
    kind: "device",
    surface: "orange",
    elements: [
      { key: "name", type: "Label", props: { text: "ShrimpOS" } },
      {
        key: "state",
        type: "Headline",
        props: {
          text: changed
            ? `Trust the new firmware key from ${name}?`
            : `Trust firmware from ${name}?`,
        },
      },
      {
        key: "pick",
        type: "Choice",
        props: {
          options: [
            { label: "No", value: "no" },
            { label: "Yes", value: "yes" },
          ],
        },
      },
    ],
  } as Define;
}

/** The question full screen (`control::confirm_frame_of`). */
export const TRUST_SCENE: Scene = {
  profile: "square-240",
  layout: "focus",
  panes: [{ widget: TRUST_ID, size: "full", length: 240, surface: "orange" }],
} as Scene;
