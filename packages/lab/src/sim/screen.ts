// Who holds the screen when more than one thing wants it (`shrimp_core::screen`, ADR 0015 with
// design round 8): the order, and whether the shrimp overlay can be seen. The core's vectors
// (`overlay-vectors.json`, `covers` and `order`) keep the two the same.

/** What may want the screen, highest first (`shrimp_core::screen::Layer::ORDER`). */
export const LAYERS = [
  "safe",
  "updating",
  "approval",
  "trust",
  "older",
  "talk",
  "after",
  "question",
  "widgets",
] as const;
export type Layer = (typeof LAYERS)[number];

/** Which of the layers that want the screen takes it: the first in `LAYERS`. */
export const firstLayer = (wanted: readonly Layer[]): Layer | null =>
  LAYERS.find((l) => wanted.includes(l)) ?? null;

/** A card above approvals: an approval under it says `unshown` (`why`). */
export type Above = "safe" | "update";
/** Whether the overlay can be seen: drawn, hidden (it waits), or under a card above approvals. */
export type Cover = "seen" | "hidden" | Above;

/** The splash's cards by name (`shrimp_core::splash::Card`, snake case). */
export type CardName =
  | "boot"
  | "wifi"
  | "connecting"
  | "connected"
  | "not_set_up"
  | "ready_to_pair"
  | "asleep"
  | "too_old"
  | "low_battery"
  | "safe"
  | "question"
  | "plug_in"
  | "updating"
  | "checking"
  | "restarting"
  | "told"
  | "older";

/** What the panel shows this round besides the overlay (`shrimp_core::screen::Panel`). */
export interface Panel {
  card?: CardName | null;
  pairing?: boolean;
  control?: boolean;
  hold?: boolean;
  preview?: boolean;
  lit: boolean;
}

/** Whether the overlay can be seen with `p` on the panel (`shrimp_core::screen::cover`). */
export function screenCover(p: Panel): Cover {
  if (p.card === "safe") return "safe";
  if (p.card === "updating" || p.card === "checking" || p.card === "restarting") return "update";
  return p.card || p.pairing || p.control || p.hold || p.preview || !p.lit ? "hidden" : "seen";
}
