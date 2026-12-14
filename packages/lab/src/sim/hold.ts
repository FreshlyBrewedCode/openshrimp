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
 * its answers and still act at 0.8 s while held (`now`).
 */

/** From here a hold shows (the mark), and a release is no short press any more. */
export const MARK_MS = 300;
/** Left or right act here (`shrimp_core::press::SIDE_MS`). */
export const SIDE_MS = 800;
/** The hub's shelf level from which a `dismiss` on a living widget hides it (`welcome`'s `shelf`). */
export const HUB_HIDES = 1;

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
export type HoldKind = "no" | "now" | "release";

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
  if (!spec || !status || status === "needs-you") return null;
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

/** What the screen shows of `h` at `now`: the ring's progress (0…1, null: no mark) and armed. */
export function holdView(h: Hold, now: number): { mark: number | null; armed: boolean } {
  const t = now - h.at;
  if (h.kind === "no" || t < MARK_MS) return { mark: null, armed: false };
  const p = Math.min(1, Math.max(0, (t - MARK_MS) / (SIDE_MS - MARK_MS)));
  if (h.kind === "now" && t >= SIDE_MS) return { mark: null, armed: false }; // it acted
  return { mark: p, armed: h.kind === "release" && t >= SIDE_MS };
}

/**
 * What the release of `h` at `now` is (`Presses::up`): a short press, the put-away (`long`), or
 * nothing. A `now` hold acted while held (its `long` came from the timer), so its release is
 * nothing after 0.8 s.
 */
export function releaseOf(h: Hold, now: number): "short" | "long" | null {
  const t = now - h.at;
  if (h.kind === "no" || t < MARK_MS) return "short";
  if (h.kind === "release" && t >= SIDE_MS) return "long";
  return null;
}
