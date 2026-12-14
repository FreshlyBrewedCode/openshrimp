import {
  fromBase64url,
  MANIFEST_BYTES,
  readManifest,
  updateOrigin,
  type UpdateOffer,
  type UpdateState,
} from "@openshrimp/protocol";
import type { Choice } from "../sim/splash.ts";
import { QUESTION_GUARD_MS } from "./trust.ts";

export type { Choice };

/**
 * "Update?" in the simulator (design round 10, moment 1; `shrimp_core::update::ask`, the same
 * rules): the hub's own offer (`origin` `auto`, `openshrimp device update --ask`) asks on the
 * screen; nothing goes to the hub while it asks. Later is `refused` `approval`; the simulator
 * takes no firmware (its "firmware" is the page), so Update is `refused` `slot`, after the
 * check, as a shrimp without a second slot says it. An offer of another origin is ignored, as
 * before (the hub then says the simulator did not answer).
 *
 * - It waits for its turn: the shrimp calm (the caller says so) and nothing pressed or touched
 *   for {@link QUIET_MS} (nor did it step back for as long).
 * - On screen, only a press or a touch begun {@link GUARD_MS} after it showed answers it; a
 *   hold of left or right, or a tap on a pill ({@link choiceAt}; Update by tap too).
 * - The chosen pill wears its check for {@link GOT_IT_MS}; then the answer goes out.
 * - Later holds for the same image until {@link LATER_MS} later (the simulator has no zone).
 * Pure: the client keeps it, the page draws it (`sim/Splash.tsx` `UpdateCardView`).
 */

export const QUIET_MS = 60_000;
export const GOT_IT_MS = 1_000;
export const LATER_MS = 24 * 60 * 60_000;
export const GUARD_MS = QUESTION_GUARD_MS;
/** The ordinary "Update?" takes a tap, Update too (round 10). */
export const YES_BY_TAP = true;
/** Each pill answers from its half of the top band, 120 × 46 (`R10Build`). */
export const TAP_BAND = 46;

/** The pill a tap at (`x`, `y`) answers (`Choice::at`). */
export const choiceAt = (x: number, y: number): Choice | null =>
  y < TAP_BAND ? (x < 120 ? "later" : "update") : null;

export interface Asked {
  id: number;
  /** The image's SHA-256 (hex): what Later holds for. */
  image: string;
  /** The version the card names. */
  version: string;
  /** On screen since (`performance.now()`'s clock); null: waiting for its turn. */
  shown: number | null;
  /** Answered: the pill wears its check until `at` + {@link GOT_IT_MS}. */
  chosen: { choice: Choice; at: number } | null;
}

export interface UpdateAsk {
  asked: Asked | null;
  later: { image: string; at: number } | null;
  /** When it last closed unanswered: the quiet minute counts from here too. */
  steppedBack: number | null;
}

export const NO_ASK: UpdateAsk = { asked: null, later: null, steppedBack: null };

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * The hub's `update`: an `auto` offer the simulator asks about (null for any other: ignored).
 * `reply`: said at once (Later earlier, the same image).
 */
export function offered(
  s: UpdateAsk,
  m: UpdateOffer,
  now: number,
): { next: UpdateAsk; reply: UpdateState | null } | null {
  if (updateOrigin(m.origin) !== "auto") return null;
  const bytes = fromBase64url(m.manifest, MANIFEST_BYTES);
  const read = bytes ? readManifest(bytes) : null;
  if (!read?.ok) return { next: s, reply: refused(m.id, "manifest") };
  const image = hex(read.manifest.sha256);
  if (s.asked?.id === m.id) return { next: s, reply: null };
  if (s.later?.image === image && now - s.later.at < LATER_MS)
    return { next: { ...s, asked: null }, reply: refused(m.id, "approval") };
  const version = read.manifest.version || image.slice(0, 7);
  return {
    next: { ...s, asked: { id: m.id, image, version, shown: null, chosen: null } },
    reply: null,
  };
}

const refused = (id: number, reason: string): UpdateState => ({
  t: "update-state",
  id,
  state: "refused",
  reason,
});

/**
 * What is around the shrimp this round (`update::ask::Around`): the scene on screen with nothing
 * of the device's own over it, an ask in it, the shelf open (ADR 0017), a button down (a hold of
 * left towards the shelf), a finger on the glass (the edge swipe).
 */
export interface Around {
  scene: boolean;
  ask: boolean;
  shelf: boolean;
  held: boolean;
  touched: boolean;
}

/** Calm: one on screen stays; not calm closes it unanswered. The open shelf is not calm. */
export const calm = (a: Around): boolean => a.scene && !a.ask && !a.shelf;

/** Calm and untouched right now: only so may it open (with the quiet minute, `mayOpen`). */
export const quiet = (a: Around): boolean => calm(a) && !a.held && !a.touched;

/** It may open: one waits, the shrimp is `calm`, and quiet since `lastInput` for a minute. */
export const mayOpen = (s: UpdateAsk, now: number, calm: boolean, lastInput: number): boolean =>
  s.asked !== null &&
  s.asked.shown === null &&
  s.asked.chosen === null &&
  calm &&
  now - Math.max(lastInput, s.steppedBack ?? Number.NEGATIVE_INFINITY) >= QUIET_MS;

export const open = (s: UpdateAsk, now: number): UpdateAsk =>
  s.asked ? { ...s, asked: { ...s.asked, shown: now } } : s;

/** Something else takes the screen: it closes unanswered (never a No). */
export const close = (s: UpdateAsk, now: number): UpdateAsk =>
  s.asked?.shown != null && !s.asked.chosen
    ? { ...s, asked: { ...s.asked, shown: null }, steppedBack: now }
    : s;

/** On screen (to be answered, or wearing its check). */
export const onScreen = (s: UpdateAsk, now: number): boolean =>
  s.asked !== null &&
  (s.asked.chosen ? now < s.asked.chosen.at + GOT_IT_MS : s.asked.shown !== null);

/**
 * The person answers with a hold or a tap that began at `began`. Nothing unless it is on screen
 * and the press began a guard after it showed.
 */
export function answer(
  s: UpdateAsk,
  choice: Choice,
  began: number,
  by: "hold" | "tap",
  now: number,
): UpdateAsk | null {
  const a = s.asked;
  if (!a || a.shown === null || a.chosen || began < a.shown + GUARD_MS) return null;
  if (by === "tap" && choice === "update" && !YES_BY_TAP) return null;
  return {
    ...s,
    asked: { ...a, chosen: { choice, at: now } },
    later: choice === "later" ? { image: a.image, at: now } : s.later,
  };
}

/** After the check: what goes to the hub (Later: `approval`; Update: `slot`, no firmware here). */
export function tick(s: UpdateAsk, now: number): { next: UpdateAsk; reply: UpdateState | null } {
  const c = s.asked?.chosen;
  if (!s.asked || !c || now < c.at + GOT_IT_MS) return { next: s, reply: null };
  return {
    next: { ...s, asked: null },
    reply: refused(s.asked.id, c.choice === "later" ? "approval" : "slot"),
  };
}

/** The hub withdrew offer `id`. */
export const cancel = (s: UpdateAsk, id: number): UpdateAsk =>
  s.asked?.id === id ? { ...s, asked: null } : s;
