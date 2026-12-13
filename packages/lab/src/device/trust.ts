import { fromBase64url, type Define, type FirmwareTrust, type Scene } from "@openshrimp/protocol";

/**
 * Trusting the pinned hub's firmware key, the simulator's side (ADR 0015, section 2; epic #174's
 * task 4): the same rules as the device core (`crates/shrimp-core/src/update/trust.rs`; the
 * tests play the core's recorded exchange, `trust-exchange.json`, through these functions), and
 * the same question (`shrimp_core::control::trust_widget`, a test compares them). The simulator
 * takes no firmware, but it shows and answers the question as a board does, so the flow is the
 * same end to end.
 *
 * - Only the pinned hub is heard: `paired`'s `fwkey` (inside the pairing channel) or
 *   `firmware-key` on the `NK` link to the hub it pinned. Anything else does nothing.
 * - Only a press on the simulator's buttons (or a tap on No) answers; nothing the hub sends can,
 *   a tap never says Yes ({@link QUESTION_YES_BY_TAP}), and a press or touch that began before the
 *   question appeared (plus {@link QUESTION_GUARD_MS}) does nothing on it ({@link accepts}). The
 *   simulator draws the question at once, so it counts as seen when it is offered (the board
 *   counts from its first lit frame).
 * - A key that differs from the one kept asks again ("Trust the new firmware key … from
 *   <hub>?"); No changes nothing. A key kept already is answered `trusted` at once.
 * - After a No the hub is not asked again until the simulator reloads (its restart) or pairs
 *   again: `declined-earlier`.
 * - The key is kept with the pin (secure.ts `Pin.fwkey`): forgetting the hub drops it.
 */

/** The OS's question's id (`shrimp_core::control::TRUST`). */
export const TRUST_ID = "~trust-firmware";

/** `shrimp_core::control::QUESTION_GUARD_MS`. */
export const QUESTION_GUARD_MS = 500;

/** `shrimp_core::control::QUESTION_YES_BY_TAP` (the driver's decision on #194, reversible): a tap
 * may say No on the trust question but never Yes; Yes is the right button's whole hold. */
export const QUESTION_YES_BY_TAP = false;

export type TrustVia = "pairing" | "pinned" | "other";

/** The question on screen: which hub offered which key (base64url), and when it appeared
 * (`shown`, on the caller's clock). `fingerprint`: the key's ({@link keyFingerprint}), once
 * computed (the browser's SHA-256 is asynchronous). */
export interface TrustQuestion {
  hubId: string;
  hub: string;
  key: string;
  changed: boolean;
  shown: number;
  fingerprint?: string;
}

/** The pinned hub now: its id and name, and the firmware key kept for it (base64url). */
export interface TrustBound {
  hubId: string;
  hub: string;
  kept: string | null;
}

type State = FirmwareTrust["state"];
const reply = (key: string, state: State): FirmwareTrust => ({ t: "firmware-trust", key, state });

/** Where the simulator stands: the question on screen, and the hub it said No to (this load). */
export interface TrustState {
  question: TrustQuestion | null;
  declined: string | null;
}

/** An offer (the core's `Trust::offer`) at `now`: the next state and what to answer, if anything. */
export function offerKey(
  t: TrustState,
  via: TrustVia,
  bound: TrustBound | null,
  key: string,
  now: number,
): TrustState & { reply: FirmwareTrust | null } {
  if (!bound || via === "other") return { ...t, reply: null };
  if (bound.kept === key) return { ...t, reply: reply(key, "trusted") };
  // A pairing is the person's own act: it asks again. Over the link a No holds.
  const declined = via === "pairing" ? null : t.declined;
  const { question } = t;
  if (question)
    return {
      question,
      declined,
      reply: reply(key, question.key === key && question.hubId === bound.hubId ? "asking" : "busy"),
    };
  if (declined === bound.hubId)
    return { question, declined, reply: reply(key, "declined-earlier") };
  return {
    question: {
      hubId: bound.hubId,
      hub: bound.hub,
      key,
      changed: bound.kept !== null,
      shown: now,
    },
    declined,
    reply: reply(key, "asking"),
  };
}

/** A press (the core's `Trust::answer`): the key to keep (Yes, same hub), the answer, the state. */
export function answerKey(
  t: TrustState,
  yes: boolean,
  bound: TrustBound | null,
): TrustState & { keep: string | null; reply: FirmwareTrust | null } {
  const q = t.question;
  if (!q) return { ...t, keep: null, reply: null };
  if (!bound || bound.hubId !== q.hubId)
    return { question: null, declined: t.declined, keep: null, reply: null };
  return yes
    ? { question: null, declined: t.declined, keep: q.key, reply: reply(q.key, "trusted") }
    : { question: null, declined: q.hubId, keep: null, reply: reply(q.key, "declined") };
}

/** Whether a press or a touch that began at `began` may answer the question
 * (`Control::accepts`): only one begun {@link QUESTION_GUARD_MS} after it appeared. */
export const accepts = (q: TrustQuestion, began: number) => began >= q.shown + QUESTION_GUARD_MS;

/** The key's short fingerprint (`shrimp_core::update::trust::fingerprint`): the first 4 bytes of
 * SHA-256 over the key, in hex, in two groups ("5bb8 534e"). */
export async function keyFingerprint(key: string): Promise<string> {
  const h = new Uint8Array(
    await crypto.subtle.digest("SHA-256", fromBase64url(key, 32) as Uint8Array<ArrayBuffer>),
  );
  const hex = [...h.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 4)} ${hex.slice(4)}`;
}

/** A hub's name for the OS's questions (`control::plain_name`), at most `max` characters. */
export function plainHub(hub: string, max = 24): string {
  const plain = [...hub].filter((c) => /[\p{L}\p{N}\-. _]/u.test(c));
  let out = plain.slice(0, max).join("");
  const cut = plain.slice(max).some((c) => c !== " ");
  if (cut && plain[max] !== " ") {
    const i = out.lastIndexOf(" ");
    if (i >= 0) out = out.slice(0, i);
  }
  out = out.trim();
  if (!out) return "your hub";
  return cut ? `${out}…` : out;
}

/** `control::TRUST_NAME_REFUSED`: a hub's name that reads like the project's releases. */
export const TRUST_NAME_REFUSED = [
  "openshrimp",
  "shrimpos",
  "release",
  "official",
  "verified",
  "signed",
  "trusted",
  "update",
];

/** `control::trust_name_char`: the characters a name may bring to the trust question. */
export const trustNameChar = (c: string) => /^[A-Za-z0-9 -]$/.test(c);

/** `control::trust_fold`: letters and digits, lower case, look-alike digits (and l) folded. */
const FOLD: Record<string, string> = {
  "0": "o",
  "1": "i",
  l: "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
};
const trustFold = (s: string) =>
  [...s]
    .filter((c) => /^[A-Za-z0-9]$/.test(c))
    .map((c) => FOLD[c.toLowerCase()] ?? c.toLowerCase())
    .join("");

/** The hub's name on the trust question (`control::trust_hub_name`): "your hub" for a name with
 * a character outside {@link trustNameChar} or one that reads like a release name. The core and
 * this both check `crates/shrimp-core/src/update/trust-vectors.json`. */
export function trustHubName(hub: string): string {
  const folded = trustFold(hub);
  return ![...hub].every(trustNameChar) ||
    TRUST_NAME_REFUSED.some((w) => folded.includes(trustFold(w)))
    ? "your hub"
    : plainHub(hub, 12);
}

/** "Trust firmware key <fingerprint> from <hub>?" (`control::trust_widget`): No / Yes on orange. */
export function trustDefine(hub: string, changed: boolean, fingerprint: string): Define {
  const name = trustHubName(hub);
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
            ? `Trust the new firmware key ${fingerprint} from ${name}?`
            : `Trust firmware key ${fingerprint} from ${name}?`,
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
