import { SHELF_WIDGET } from "@openshrimp/protocol";
import type { Status, WidgetSpec } from "@openshrimp/schema";
import type { Frame, FramePane } from "./frame.ts";
import { entitiesOf } from "./grid.ts";

/**
 * The hold of left on the widget you look at, as the device does it (design round 9, ADR 0017,
 * #251; `shrimp_core::press` and `shrimp_core::shelf`): putting away is the first step of a
 * ladder. From 0.3 s the mark shows under the button with its glyph (the check for "Dismiss", the
 * arrow down for "Hide") and the word stands in the byline's time slot; at 0.8 s it is armed (the
 * ring whole, the word stays) and **letting go** puts the widget away (the device sends
 * `dismiss`). Let go before 0.8 s: nothing; before 0.3 s: a short press. A question's holds are
 * its answers and still act at 0.8 s while held (`now`). With something on the shelf the hold is
 * the whole ladder (`ladder`, #252): from 0.8 s the ring runs a second time (the word stays, and
 * letting go still puts away), and at 1.6 s the shelf opens while held. Where nothing is looked
 * at (an even split, the empty screen) a hold of left opens the shelf at 0.8 s (`shelf`).
 */

/** From here a hold shows (the mark), and a release is no short press any more. */
export const MARK_MS = 300;
/** Left or right act here (`shrimp_core::press::SIDE_MS`). */
export const SIDE_MS = 800;
/** The hub's shelf level from which a `dismiss` on a living widget hides it (`welcome`'s `shelf`). */
export const HUB_HIDES = 1;
/** The ladder's second step: the shelf opens (`shrimp_core::press::SHELF_MS`). */
export const SHELF_MS = 2 * SIDE_MS;
/** The hub's shelf level from which the device's `shelf` opens the shelf (#252). */
export const HUB_OPENS = 2;

/** What putting away does: finished is dismissed, alive is hidden (`shelf::PutAway`). */
export type PutAway = "dismiss" | "hide";

/** The hold's word (`control::HOLD_WORD`, `control::HIDE_WORD`). */
export const HOLD_WORDS: Record<PutAway, string> = { dismiss: "Dismiss", hide: "Hide" };
/** The mark's glyph (`PutAway::glyph`). */
export const HOLD_GLYPHS: Record<PutAway, "markCheck" | "holdHide"> = {
  dismiss: "markCheck",
  hide: "holdHide",
};

/** What a hold of left or right means where it goes down (`press::Hold`). */
export type HoldKind = "no" | "now" | "release" | "ladder" | "shelf";

/** Whether a hold of this kind is a ladder of left: no `long` while held, its release decides. */
export function onRelease(kind: HoldKind): boolean {
  return kind === "release" || kind === "ladder" || kind === "shelf";
}

/**
 * Whether the shelf opens from `frame` (`shelf::opens`): the hub opens it (level `HUB_OPENS`),
 * something is on it, and it is not open already.
 */
export function shelfOpens(frame: Frame, level: number): boolean {
  return (
    level >= HUB_OPENS && frame.shelf > 0 && !frame.panes.some((p) => p.widget === SHELF_WIDGET)
  );
}

/**
 * What a hold of left means on `frame` (`shelf::left_hold`), given what putting away the widget
 * looked at would do: the ladder where the shelf opens, else its first step; with nothing looked
 * at, the shelf at 0.8 s where it opens; else nothing.
 */
export function leftHold(frame: Frame, how: PutAway | null, level: number): HoldKind {
  const opens = shelfOpens(frame, level);
  if (how) return opens ? "ladder" : "release";
  return opens && lookedAt(frame) === null ? "shelf" : "no";
}

/** When a hold of left opens the shelf while held (ms after it went down), if it does. */
export function shelfAt(kind: HoldKind): number | null {
  return kind === "ladder" ? SHELF_MS : kind === "shelf" ? SIDE_MS : null;
}

function rootStatus(spec: WidgetSpec): Status {
  const root = spec.elements[spec.root];
  return ((root?.props as { status?: Status } | undefined)?.status ?? "calm") as Status;
}

/**
 * What putting `spec` away does for a hub at shelf level `shelf` (`shelf::put_away`): a notice is
 * dismissed, calm or working is hidden, a grid is alive while one of its items is not done, an
 * open question is neither. An older hub (level 0) is sent only the dismissal of a notice.
 * `status`: the widget's status where the caller knows better than the spec (the local OS).
 */
export function putAwayOf(
  spec: WidgetSpec | undefined,
  shelf: number,
  status: Status | undefined = spec ? rootStatus(spec) : undefined,
): PutAway | null {
  if (!spec || !status || status === "needs-you" || spec.root === "shelf") return null;
  const alive =
    status === "notice"
      ? (entitiesOf(spec)?.items.some((i) => i.status !== "notice") ?? false)
      : true;
  if (!alive) return "dismiss";
  if (shelf >= HUB_HIDES) return "hide";
  return status === "notice" ? "dismiss" : null;
}

/**
 * The pane a hold acts on (`shelf::looked_at`): the only one, or the open pane of a stack (1.2
 * times any other); an even split, a peek or nothing: null.
 */
export function lookedAt(frame: Frame): string | null {
  const panes = frame.panes.filter((p) => !p.peek);
  const area = (p: FramePane) => p.rect.w * p.rect.h;
  let big: FramePane | undefined;
  for (const p of panes) if (!big || area(p) > area(big)) big = p;
  if (!big) return null;
  return panes.every((p) => p === big || area(p) * 1.2 < area(big!)) ? big.widget : null;
}

/** A hold under way: the button, when it went down, what it means and, for a put-away, on what. */
export interface Hold {
  button: "top" | "middle" | "bottom";
  at: number;
  kind: HoldKind;
  widget?: string;
  how?: PutAway;
}

/**
 * What the screen shows of `h` at `now` (`Presses::view`): the ring's progress (0…1, null: no
 * mark), armed, and whether the ring runs towards the shelf (#252: the ladder's second run, or a
 * hold that opens it at once; the mark then carries the shelf's glyph).
 */
export function holdView(
  h: Hold,
  now: number,
): { mark: number | null; armed: boolean; shelf: boolean } {
  const t = now - h.at;
  const none = { mark: null, armed: false, shelf: false };
  if (h.kind === "no" || t < MARK_MS) return none;
  const frac = (a: number, b: number) => Math.min(1, Math.max(0, (t - a) / (b - a)));
  const acted = shelfAt(h.kind) ?? (h.kind === "now" ? SIDE_MS : Infinity);
  if (t >= acted) return none; // it acted
  // The ladder's ring runs a second time towards the shelf.
  if (h.kind === "ladder" && t >= SIDE_MS)
    return { mark: frac(SIDE_MS, SHELF_MS), armed: true, shelf: true };
  return {
    mark: frac(MARK_MS, SIDE_MS),
    armed: h.kind === "release" && t >= SIDE_MS,
    shelf: h.kind === "shelf",
  };
}

/**
 * While the open shelf's bar steps, the device tells the hub it is in use at most this often
 * (`shelf::IN_USE_EVERY_MS`, #252): its calm time then counts from the last step.
 */
export const IN_USE_EVERY_MS = 10_000;

/** The mark's glyph on a hold of left (`shelf::mark_glyph`): the shelf's on the way there. */
export function markGlyphOf(
  shelf: boolean,
  how: PutAway | undefined,
): "markCheck" | "holdHide" | "holdShelf" | null {
  if (shelf) return "holdShelf";
  return how ? HOLD_GLYPHS[how] : null;
}

/**
 * The word beside the mark (`shelf::mark_word`, #252): "Shelf" on a hold that only opens the
 * shelf (nothing looked at); null where the byline says the hold's word.
 */
export function markWordOf(shelf: boolean, how: PutAway | undefined): "Shelf" | null {
  return shelf && !how ? "Shelf" : null;
}

/**
 * What the release of `h` at `now` is (`Presses::up`): a short press, the put-away (`long`), or
 * nothing. A `now` hold acted while held (its `long` came from the timer), so its release is
 * nothing after 0.8 s.
 */
export function releaseOf(h: Hold, now: number): "short" | "long" | null {
  const t = now - h.at;
  if (h.kind === "no" || t < MARK_MS) return "short";
  const shelf = shelfAt(h.kind);
  if (shelf !== null && t >= shelf) return null; // the shelf opened while held
  if ((h.kind === "release" || h.kind === "ladder") && t >= SIDE_MS) return "long";
  return null;
}
