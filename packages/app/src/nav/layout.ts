/**
 * Which places a window shows at once (pure). A phone shows one place, as it always did. A wide
 * window (a tablet, a desktop browser) shows **the place and the place back goes to, side by
 * side**: the list on the left, what was opened from it on the right (Connections beside Mail's
 * approvals, the home stack beside an ask). The route stays the one truth: resizing the window
 * across the breakpoint changes only how many places are drawn, never the address or the
 * history. A screen added later fits by its `parentOf` alone.
 *
 * - A **flow** (pairing, the first run, a place that isn't there) is one column on its own: its
 *   steps follow each other, nothing to choose beside them.
 * - **Home** has nothing above it: it is the list, and the right side waits for a choice.
 * - A **sheet** stays a sheet over the place it was opened from (the history entry below it),
 *   so nothing behind it moves and closing it returns there; opened cold, over `under`.
 */
import { format, parentOf, under, type Route } from "./routes.ts";

/** Two places side by side from this width on (CSS px); the stylesheet's media query is the same. */
export const WIDE_MIN = 800;
export const WIDE_QUERY = `(min-width: ${WIDE_MIN}px)`;

export interface Plan {
  /** The left column: the place back goes to; null for one column. */
  list: Route | null;
  /** The opened place; null while home waits for a choice (wide only). */
  main: Route | null;
  /** A sheet over both. */
  sheet: Route | null;
}

/** Places that are steps of a flow: one column, never beside a list. */
export function isFlow(r: Route): boolean {
  return (
    r.name === "pair" ||
    r.name === "pair-code" ||
    r.name === "paired" ||
    r.name === "welcome" ||
    r.name === "missing"
  );
}

export const same = (a: Route | null, b: Route | null): boolean =>
  !!a && !!b && format(a) === format(b);

/** `below`: the place of the history entry under this one (null for a link opened cold). */
export function planOf(r: Route, wide: boolean, below: Route | null = null): Plan {
  if (!wide) return { list: null, main: r, sheet: null };
  const base = under(r);
  const sheet = base ? r : null;
  const from = below && !under(below) ? below : null;
  const place = base ? (from ?? base) : r;
  if (isFlow(place)) return { list: null, main: place, sheet };
  if (place.name === "home") return { list: place, main: null, sheet };
  return { list: parentOf(place), main: place, sheet };
}

/**
 * How a place opens. On a wide window a place beside the open one (the same list: another
 * connection, another ask, Settings while Apps is open) takes its column instead of stacking on
 * it, but only when the entry below is that very list (`below`), so back always goes to the
 * list the person saw. A sheet always stacks, so closing it returns to where it was opened. The
 * open place again does nothing. A phone always pushes.
 */
export function openHow(
  current: Route,
  target: Route,
  wide: boolean,
  below: Route | null = null,
): "push" | "replace" | "none" {
  if (!wide) return "push";
  if (same(current, target)) return "none";
  if (under(target) || under(current)) return "push";
  if (current.name === "home" || isFlow(current) || isFlow(target)) return "push";
  const list = parentOf(current);
  return same(parentOf(target), list) && same(below, list) ? "replace" : "push";
}

/** Whether this window is wide now (false without a window, as in a test's phone-sized DOM). */
export function isWide(): boolean {
  return typeof matchMedia === "function" && matchMedia(WIDE_QUERY).matches;
}
