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
 * "Update?" in the simulator (design round 10, moment 1): `shrimp_core::update::ask`'s
 * `Question`, case for case. The core's cases are exported as vectors
 * (`crates/shrimp-core/src/update/ask-vectors.json`) and `update.test.ts` replays them here.
 * The hub's own offer (`origin` `auto`, `openshrimp device update --ask`) asks on the screen;
 * nothing goes to the hub while it asks; Later is `refused` `approval` at once.
 *
 * What the simulator does not have, and so does not mirror: the power rule ("Plug me in", the
 * `pull` of no chunks), the panel's dark (`unseen` is never called; the page calls `seen` as it
 * opens it, its screen always lit), the local day (Later holds for {@link LATER_MS}), and the
 * firmware: once Update is due the client answers `refused` `slot`, as a shrimp without a
 * second slot says it (`due`, then `started`).
 */

export const QUIET_MS = 60_000;
export const GOT_IT_MS = 1_000;
export const LATER_MS = 24 * 60 * 60_000;
export const AGAIN_MS = 30_000;
export const GUARD_MS = QUESTION_GUARD_MS;
/** The ordinary "Update?" takes a tap, Update too (round 10). */
export const YES_BY_TAP = true;
/** Each pill answers from its half of the top band, 120 × 46 (`R10Build`). */
export const TAP_BAND = 46;

/** The pill a tap at (`x`, `y`) answers (`Choice::at`). */
export const choiceAt = (x: number, y: number): Choice | null =>
  y < TAP_BAND ? (x < 120 ? "later" : "update") : null;

/** Where the question stands (`ask::Stage`). */
export type Stage =
  | { kind: "waiting" }
  /** On screen; `seen`: since when on a lit screen (the guard counts from there). */
  | { kind: "shown"; seen: number | null }
  | { kind: "chosen"; choice: Choice; at: number }
  | { kind: "approved" };

export interface Asked {
  id: number;
  /** The offer's manifest as it came (base64url): the same offer is the same id and manifest. */
  manifest: string;
  /** The image's SHA-256 (hex): what Later and the Yes hold for. */
  image: string;
  /** The version the card names. */
  version: string;
  stage: Stage;
  /** The hub is there for it (false from a dropped link until it offers it again). */
  here: boolean;
  /** Shown once already. */
  told: boolean;
  /** Hidden by a dropped link and the link back since: offered again by AGAIN_MS, or it goes. */
  backAt: number | null;
}

export interface UpdateAsk {
  asked: Asked | null;
  later: { image: string; at: number } | null;
  /** When it last closed unanswered: the quiet minute counts from here too. */
  steppedBack: number | null;
  /** The Yes of a transfer that started: the same offer again goes on as approved. */
  yes: { id: number; image: string } | null;
}

export const NO_ASK: UpdateAsk = { asked: null, later: null, steppedBack: null, yes: null };

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** What an offer comes to (`ask::Offered`). */
export type Offered =
  | { kind: "not-mine" }
  | { kind: "asking" }
  | { kind: "again" }
  /** Said at once: Later holds for this image (`refused` `approval`). */
  | { kind: "answer"; reply: UpdateState }
  /** The same offer the person said Update to: held approved, it starts as an Update given. */
  | { kind: "approved" };

/**
 * The hub's `update` (`Question::offered`): only an `auto` offer is the question's; any other
 * replaces what is held. The simulator answers no other offer (the hub then says it did not
 * answer).
 */
export function offered(
  s: UpdateAsk,
  m: UpdateOffer,
  now: number,
): { next: UpdateAsk; out: Offered } {
  if (s.asked && s.asked.id === m.id && s.asked.manifest === m.manifest)
    return {
      next: { ...s, asked: { ...s.asked, here: true, backAt: null } },
      out: { kind: "again" },
    };
  const bytes = fromBase64url(m.manifest, MANIFEST_BYTES);
  const read = bytes ? readManifest(bytes) : null;
  if (updateOrigin(m.origin) !== "auto" || !read?.ok)
    return { next: { ...s, asked: null }, out: { kind: "not-mine" } };
  const image = hex(read.manifest.sha256);
  const version = read.manifest.version || image.slice(0, 7);
  const held = (stage: Stage): Asked => ({
    id: m.id,
    manifest: m.manifest,
    image,
    version,
    stage,
    here: true,
    told: stage.kind === "approved",
    backAt: null,
  });
  // The same id and the same image: the Yes holds, it is held approved (it starts as an Update
  // given does). Another image under the same id asks.
  if (s.yes?.id === m.id && s.yes.image === image)
    return { next: { ...s, asked: held({ kind: "approved" }) }, out: { kind: "approved" } };
  const base = { ...s, asked: null, yes: null };
  if (s.later?.image === image && now - s.later.at < LATER_MS)
    return { next: base, out: { kind: "answer", reply: refused(m.id, "approval") } };
  return { next: { ...base, asked: held({ kind: "waiting" }) }, out: { kind: "asking" } };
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

/** It may open: one waits, its hub is there, the shrimp is `calm`, and quiet since `quietSince`
 * (the last input) for a minute, nor did it step back for as long. */
export const mayOpen = (s: UpdateAsk, now: number, calm: boolean, quietSince: number): boolean =>
  s.asked !== null &&
  s.asked.here &&
  s.asked.stage.kind === "waiting" &&
  calm &&
  now - Math.max(quietSince, s.steppedBack ?? Number.NEGATIVE_INFINITY) >= QUIET_MS;

/** It opens; `first`: its first showing (the board wakes a dark screen for it). */
export function open(s: UpdateAsk): { next: UpdateAsk; first: boolean } {
  const a = s.asked;
  if (!a || a.stage.kind !== "waiting") return { next: s, first: false };
  return {
    next: { ...s, asked: { ...a, stage: { kind: "shown", seen: null }, told: true } },
    first: !a.told,
  };
}

/** On a lit screen from `at`: the guard counts from here (the first call until it reopens). */
export function seen(s: UpdateAsk, at: number): UpdateAsk {
  const a = s.asked;
  if (a?.stage.kind !== "shown" || a.stage.seen !== null) return s;
  return { ...s, asked: { ...a, stage: { kind: "shown", seen: at } } };
}

/** The panel went dark under it: seen again once it is lit. */
export function unseen(s: UpdateAsk): UpdateAsk {
  const a = s.asked;
  if (a?.stage.kind !== "shown") return s;
  return { ...s, asked: { ...a, stage: { kind: "shown", seen: null } } };
}

/** Whether a press or a touch that began at `began` may answer it. */
export const accepts = (s: UpdateAsk, began: number): boolean =>
  s.asked?.stage.kind === "shown" &&
  s.asked.stage.seen !== null &&
  began >= s.asked.stage.seen + GUARD_MS;

/** Something else takes the screen: it closes unanswered (never a No). */
export function close(s: UpdateAsk, now: number): UpdateAsk {
  const a = s.asked;
  if (a?.stage.kind !== "shown") return s;
  return { ...s, asked: { ...a, stage: { kind: "waiting" } }, steppedBack: now };
}

/** The chosen pill, while it wears its check. */
export function chosen(s: UpdateAsk, now: number): Choice | null {
  const st = s.asked?.stage;
  return st?.kind === "chosen" && now < st.at + GOT_IT_MS ? st.choice : null;
}

/** On screen: to be answered, or wearing its check. */
export const onScreen = (s: UpdateAsk, now: number): boolean =>
  s.asked?.stage.kind === "shown" || chosen(s, now) !== null;

/**
 * The person answers with a hold or a tap that began at `began` (`Question::answer`). Null
 * unless it is on screen and accepts the press. Later: `refused` `approval` at once (`reply`).
 */
export function answer(
  s: UpdateAsk,
  choice: Choice,
  began: number,
  by: "hold" | "tap",
  now: number,
): { next: UpdateAsk; reply: UpdateState | null } | null {
  const a = s.asked;
  if (!a || !accepts(s, began) || (by === "tap" && choice === "update" && !YES_BY_TAP)) return null;
  const stage: Stage = { kind: "chosen", choice, at: now };
  const next = { ...s, asked: { ...a, stage } };
  if (choice === "later")
    return {
      next: { ...next, later: { image: a.image, at: now } },
      reply: refused(a.id, "approval"),
    };
  return { next, reply: null };
}

/**
 * Every tick (`Question::tick`): after its check Later's card goes and Update's waits to start;
 * one hidden by a dropped link that the hub did not offer again by {@link AGAIN_MS} after the
 * link came back goes. `changed`: something changed.
 */
export function tick(s: UpdateAsk, now: number): { next: UpdateAsk; changed: boolean } {
  const a = s.asked;
  if (!a) return { next: s, changed: false };
  if (a.backAt !== null && now - a.backAt >= AGAIN_MS)
    return { next: { ...s, asked: null }, changed: true };
  if (a.stage.kind !== "chosen" || now < a.stage.at + GOT_IT_MS) return { next: s, changed: false };
  return {
    next:
      a.stage.choice === "later"
        ? { ...s, asked: null }
        : { ...s, asked: { ...a, stage: { kind: "approved" } } },
    changed: true,
  };
}

/** Update was chosen and its hub is there: the offer's id, to start. */
export const due = (s: UpdateAsk): number | null =>
  s.asked?.here && s.asked.stage.kind === "approved" ? s.asked.id : null;

/** The start was made (or answered): the question is done; its Yes is kept. */
export function started(s: UpdateAsk): UpdateAsk {
  const a = s.asked;
  if (!a) return s;
  return {
    ...s,
    asked: null,
    yes: a.stage.kind === "approved" ? { id: a.id, image: a.image } : s.yes,
  };
}

/** The link dropped: it waits, hidden, for the same offer again. */
export function linkLost(s: UpdateAsk, now: number): UpdateAsk {
  const c = close(s, now);
  return c.asked ? { ...c, asked: { ...c.asked, here: false, backAt: null } } : c;
}

/** The link is back: a hidden question waits {@link AGAIN_MS} for its offer again. */
export function linkBack(s: UpdateAsk, now: number): UpdateAsk {
  const a = s.asked;
  if (!a || a.here || a.backAt !== null) return s;
  return { ...s, asked: { ...a, backAt: now } };
}

/** The hub withdrew offer `id` (`update-cancel`): the question goes, and a Yes kept for it. */
export function cancel(s: UpdateAsk, id: number): { next: UpdateAsk; dropped: boolean } {
  const yes = s.yes?.id === id ? null : s.yes;
  if (s.asked?.id === id) return { next: { ...s, asked: null, yes }, dropped: true };
  return { next: yes === s.yes ? s : { ...s, yes }, dropped: false };
}

/** The stage's name in the vectors. */
export function stageName(s: UpdateAsk): string {
  const st = s.asked?.stage;
  if (!st) return "none";
  if (st.kind === "shown") return st.seen === null ? "shown" : "seen";
  if (st.kind === "chosen") return `chosen-${st.choice}`;
  return st.kind;
}

/**
 * The simulator's tick: the question's own ({@link tick}), then an Update that is due is
 * answered `refused` `slot` (no firmware here) and the question is done ({@link started}).
 */
export function simulatorTick(
  s: UpdateAsk,
  now: number,
): { next: UpdateAsk; reply: UpdateState | null } {
  const t = tick(s, now);
  const id = due(t.next);
  if (id === null) return { next: t.next, reply: null };
  return { next: started(t.next), reply: refused(id, "slot") };
}
