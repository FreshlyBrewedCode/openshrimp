import type { Direction, Edge, Layout, Scene } from "@openshrimp/os";
import { SHELF_WIDGET } from "@openshrimp/protocol";
import { profile, tokens, type ProfileId, type SurfaceName } from "@openshrimp/schema";
import type { Corners } from "../render/layout.ts";
import { mixColor } from "../render/interpolate.ts";
import { stepFor, surfaceColors } from "../render/tokens.ts";

/**
 * Motion between scenes, as data. A scene says what is on screen; a **frame** says where every
 * pane is drawn at one moment (rectangles in design units, surfaces, a cross-fade). The device
 * animates the same way: `frameOf(scene)` at rest, `interpolate(a, b, t)` in between. Pure and
 * renderer-agnostic, so the Rust core can follow it line by line; the timings and the easing
 * come from `tokens.json` (`motion`).
 *
 * How a transition moves:
 * - Panes are matched by widget id. A pane in both frames moves and resizes between its two
 *   rectangles and carries both `ends`, so its content can move between its two layouts on the
 *   same eased progress (`render/interpolate.ts`); `layout` is the one size snapping content
 *   uses (it switches once, where the size crosses a step).
 * - A pane that arrives grows from zero length where it will sit in the stack (after the pane
 *   before it); a pane that leaves shrinks to zero where it would sit. On an empty screen the
 *   first pane grows from the bottom edge, and the last one leaving shrinks into it.
 * - A peek slides in from its edge at its own length (it rises) and back out the same way; a
 *   peek that settles moves from its strip to its pane in the split.
 * - The shelf (`os:shelf`, ADR 0017) slides in from the left edge over what is there, as a peek
 *   at full width, and back out to the left; the panes under it stand still (`slides`).
 * - A pane that changes surface cross-fades the colours over `motion.durations.surface`.
 * - Changing the stack axis (a horizontal stack folding into the vertical accordion) cannot be
 *   tiled in between: the two frames cross-fade.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FramePane {
  widget: string;
  rect: Rect;
  surface: SurfaceName;
  /** The surface it cross-fades from, drawn under it; absent when there is none. */
  from?: SurfaceName;
  /**
   * The colour it cross-fades from, when that was itself a mix (a new scene came mid-fade): the
   * background then starts from what showed. `from` stays the surface content is laid out on.
   */
  fromBackground?: string;
  /** How far the cross-fade from `from` to `surface` has come (0…1); 1 when there is none. */
  mix: number;
  /** Drawn over the other panes (a peek, also while it rises, settles or sinks). */
  peek?: Edge;
  open?: true;
  /** 1 except while two frames cross-fade (an axis change). */
  opacity: number;
  /**
   * How much of the content shows over the pane's surface (0…1): a pane that arrives or leaves
   * fades its content in or out while it grows or shrinks, so text is never seen squashed.
   * Absent: 1.
   */
  content?: number;
  /**
   * The size the content is laid out at, centred in the pane; absent: the pane's own size. In
   * motion it is one of the two end sizes (see `layoutSize`), so the content changes once.
   */
  layout?: { w: number; h: number };
  /**
   * The corners the content is laid out for, when they differ from the pane's own
   * (`cornersOf(rect)`): a pane that arrives or leaves keeps its rest end's, snapping content
   * the end's whose size it has. The layout depends on them (content in a pane rounded at one
   * end only sits a little away from it), so content in motion takes its end's corners, never
   * the moving rectangle's: a focus pane a fraction short of the screen is not a strip.
   */
  corners?: Corners;
  /**
   * In motion, a pane in both frames: where it comes from and goes to, and how far it has come
   * (eased, the same progress as its rectangle). Content that moves smoothly between its two
   * layouts (cross-fade, morph: `render/interpolate.ts`) lays out at both ends from this;
   * `layout` is the single size the snapping content uses.
   */
  ends?: Ends;
}

export interface Ends {
  from: PaneEnd;
  to: PaneEnd;
  /** Eased progress, 0…1. */
  k: number;
}

/**
 * One end of a pane's move: its rectangle, and the size and corners its content is laid out
 * for (centred in the rectangle).
 */
export interface PaneEnd {
  rect: Rect;
  size: { w: number; h: number };
  corners: Corners;
}

export interface Frame {
  profile: ProfileId;
  layout: Layout | "empty";
  /** The stack axis; null for focus and the empty screen at rest (in motion: the axis panes
   * still move along). */
  direction: Direction | null;
  /** Panes in stack order; a peek last. */
  panes: FramePane[];
  /** Widgets waiting for room (the scene's `overflow`). */
  overflow: number;
  /** Widgets on the shelf (the scene's `shelf`, ADR 0017). */
  shelf: number;
}

const EPS = 0.5;

function canvasOf(id: ProfileId) {
  const p = profile(id);
  return { W: p.canvas.width, H: p.canvas.height, R: p.canvas.cornerRadius, gap: p.paneGap };
}

/** The frame a scene shows at rest. */
export function frameOf(scene: Scene): Frame {
  const { W, H, gap } = canvasOf(scene.profile);
  const direction = scene.layout === "focus" ? null : (scene.direction ?? "vertical");
  const panes: FramePane[] = [];
  let pos = 0;
  for (const p of scene.panes) {
    const rect: Rect =
      direction === "horizontal"
        ? { x: pos, y: 0, w: p.length, h: H }
        : { x: 0, y: pos, w: W, h: p.length };
    if (scene.layout === "focus") Object.assign(rect, { x: 0, y: 0, w: W, h: H });
    pos += p.length + gap;
    panes.push({
      widget: p.widget,
      rect,
      surface: p.surface,
      mix: 1,
      opacity: 1,
      ...(p.open ? { open: true as const } : {}),
    });
  }
  if (scene.peek) {
    const k = scene.peek;
    const rect: Rect =
      k.edge === "bottom"
        ? { x: 0, y: H - k.length, w: W, h: k.length }
        : k.edge === "top"
          ? { x: 0, y: 0, w: W, h: k.length }
          : k.edge === "left"
            ? { x: 0, y: 0, w: k.length, h: H }
            : { x: W - k.length, y: 0, w: k.length, h: H };
    panes.push({ widget: k.widget, rect, surface: k.surface, mix: 1, opacity: 1, peek: k.edge });
  }
  return {
    profile: scene.profile,
    layout: scene.panes.length ? scene.layout : "empty",
    direction,
    panes,
    overflow: scene.overflow ?? 0,
    shelf: scene.shelf ?? 0,
  };
}

// --- timing --------------------------------------------------------------------------------

/** How long the transition from `a` to `b` takes (ms): `accordion` if either is one. */
export function transitionMs(a: Frame, b: Frame): number {
  const d = tokens.motion.durations;
  return a.layout === "accordion" || b.layout === "accordion" ? d.accordion : d.move;
}

/** A CSS-style cubic Bézier easing (x1, y1, x2, y2): progress 0…1 → eased 0…1. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const bez = (t: number, p1: number, p2: number) =>
    3 * (1 - t) * (1 - t) * t * p1 + 3 * (1 - t) * t * t * p2 + t * t * t;
  const slope = (t: number, p1: number, p2: number) =>
    3 * (1 - t) * (1 - t) * p1 + 6 * (1 - t) * t * (p2 - p1) + 3 * t * t * (1 - p2);
  return (x: number): number => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    // Newton first, bisection where the slope is flat.
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = bez(t, x1, x2) - x;
      const d = slope(t, x1, x2);
      if (Math.abs(err) < 1e-6) return bez(t, y1, y2);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 40; i++) {
      const v = bez(t, x1, x2);
      if (Math.abs(v - x) < 1e-7) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return bez(t, y1, y2);
  };
}

const [e1, e2, e3, e4] = tokens.motion.easing;
/** The motion boards' easing, `motion.easing` in `tokens.json`. */
export const ease = cubicBezier(e1, e2, e3, e4);

// --- interpolation -------------------------------------------------------------------------

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpRect = (a: Rect, b: Rect, t: number): Rect => ({
  x: lerp(a.x, b.x, t),
  y: lerp(a.y, b.y, t),
  w: lerp(a.w, b.w, t),
  h: lerp(a.h, b.h, t),
});

/** The background colour a pane shows (mid-fade: the mix of its two). */
export function backgroundOf(p: FramePane): string {
  const to = surfaceColors(p.surface).background;
  if (p.from === undefined || p.mix >= 1) return to;
  return mixColor(p.fromBackground ?? surfaceColors(p.from).background, to, p.mix);
}

/** The surface a pane shows now, for starting a new transition from a frame in motion. */
const shown = (p: FramePane): SurfaceName =>
  p.from !== undefined && p.mix < 0.5 ? p.from : p.surface;

const isPane = (p: FramePane) => p.peek === undefined;
const isShelf = (p: FramePane) => p.widget === SHELF_WIDGET;

/**
 * Where a pane that is in `self` but not in `other` sits in `other`: the zero-length start of
 * its growth (or the end of its shrinking).
 */
function entryRect(p: FramePane, self: Frame, other: Frame): Rect {
  const { W, H } = canvasOf(self.profile);
  const r = p.rect;
  if (p.peek === "bottom") return { ...r, y: H };
  if (p.peek === "top") return { ...r, y: -r.h };
  if (p.peek === "left") return { ...r, x: -r.w };
  if (p.peek === "right") return { ...r, x: W };
  const others = other.panes.filter(isPane);
  if (others.length === 0) return { x: r.x, y: H, w: r.w, h: 0 };
  const axis = self.direction ?? other.direction ?? "vertical";
  const mine = self.panes.filter(isPane);
  let pos = 0;
  for (let i = mine.indexOf(p) - 1; i >= 0; i--) {
    const q = others.find((o) => o.widget === mine[i]!.widget);
    if (q) {
      pos = axis === "horizontal" ? q.rect.x + q.rect.w : q.rect.y + q.rect.h;
      break;
    }
  }
  return axis === "horizontal" ? { x: pos, y: 0, w: 0, h: H } : { x: 0, y: pos, w: W, h: 0 };
}

/**
 * A pane's own name: its widget's, but for a peek. A question that is a pane on one side and
 * peeks over the shelf on the other is both while the shelf slides.
 */
export const paneKey = (p: FramePane) => (p.peek ? `${p.widget}~peek` : p.widget);

/** Whether the shelf slides between `a` and `b`: it is in one of them, or still sliding in `a`. */
function slides(a: Frame, b: Frame): boolean {
  const from = a.panes.find(isShelf);
  const to = b.panes.some(isShelf);
  return from ? !to || !isPane(from) : to;
}

/**
 * The frame between `a` and `b` at progress `t` (0…1 of the transition, linear in time; the
 * easing is applied here). `ms` is the transition's length, which times the surface
 * cross-fade within it.
 */
export function interpolate(a: Frame, b: Frame, t: number, ms = transitionMs(a, b)): Frame {
  if (t >= 1) return b;
  const k = ease(Math.max(0, t));
  const surfaceT = ms <= 0 ? 1 : Math.min(1, (t * ms) / tokens.motion.durations.surface);
  const sk = ease(surfaceT);
  // In motion, a frame keeps the axis panes are still moving along (focus has none).
  const base = { profile: b.profile, layout: b.layout, direction: b.direction ?? a.direction };
  const slide = slides(a, b);
  // The shelf slides over its hint first and off it last: none shows while it does.
  const { overflow, shelf } = slide ? { overflow: 0, shelf: 0 } : t < 0.5 ? a : b;
  // Under the sliding shelf: what it comes over stays, and what it leaves from is there whole
  // (if it covered the screen; else a pane that arrives does so as ever).
  const { W, H } = canvasOf(b.profile);
  const stays = slide && b.panes.some(isShelf);
  const there =
    slide && a.panes.some((p) => isShelf(p) && p.rect.x >= 0 && p.rect.w >= W && p.rect.h >= H);

  if (a.direction && b.direction && a.direction !== b.direction) {
    const fade = (f: Frame, o: number) => f.panes.map((p) => ({ ...p, opacity: p.opacity * o }));
    return { ...base, overflow, shelf, panes: [...fade(a, 1 - k), ...fade(b, k)] };
  }

  const panes: FramePane[] = [];
  // Under and over the sliding shelf a widget is two: its pane and its peek, each on its own.
  const same = (p: FramePane, q: FramePane) =>
    p.widget === q.widget && (!slide || isShelf(p) || isPane(p) === isPane(q));
  const inB = (p: FramePane) => b.panes.some((q) => same(q, p));
  // While the shelf slides a pane that goes stands still under the ones that come, so they leave
  // no hole; only one that lies over a pane that remains (it was still arriving) shrinks away.
  const stands = (p: FramePane) => {
    const over = (q: FramePane) => isPane(q) && inB(q) && overlap(q.rect, p.rect);
    const below = a.panes.slice(0, a.panes.indexOf(p));
    return slide && isPane(p) && !isShelf(p) && (stays || !below.some(over));
  };
  const both = (pa: FramePane, pb: FramePane): FramePane => {
    const from = shown(pa);
    const out: FramePane = {
      widget: pb.widget,
      rect: lerpRect(pa.rect, pb.rect, k),
      surface: pb.surface,
      mix: 1,
      opacity: lerp(pa.opacity, pb.opacity, k),
    };
    const midFade = pa.from !== undefined && pa.mix < 1;
    if (from !== pb.surface || midFade) {
      out.from = from;
      out.mix = sk;
      if (midFade) out.fromBackground = backgroundOf(pa);
    }
    const start: PaneEnd = { rect: pa.rect, size: sizeOf(pa), corners: cornersIn(pa, a) };
    const end: PaneEnd = { rect: pb.rect, size: sizeOf(pb), corners: cornersIn(pb, b) };
    const size = layoutSize(start.size, end.size, out.rect);
    if (size.w !== out.rect.w || size.h !== out.rect.h) out.layout = size;
    const corners = size === end.size ? end.corners : start.corners;
    if (!sameCorners(corners, cornersOf(out.rect, b.profile))) out.corners = corners;
    out.ends = { from: start, to: end, k };
    const peek = pb.peek ?? pa.peek;
    if (peek) out.peek = peek;
    const content = lerp(pa.content ?? 1, pb.content ?? 1, k);
    if (content < 1) out.content = content;
    if (pb.open) out.open = true;
    return out;
  };
  for (const pb of b.panes) {
    const pa = a.panes.find((p) => same(p, pb));
    if (pa) panes.push(both(pa, pb));
    else if (there && isPane(pb)) panes.push(pb);
    else {
      const p: FramePane = slide && isShelf(pb) ? { ...pb, peek: "left" } : pb;
      panes.push({
        ...p,
        rect: lerpRect(entryRect(p, b, a), pb.rect, k),
        layout: sizeOf(pb),
        corners: cornersIn(pb, b),
        ...(p.peek ? {} : { content: k * (pb.content ?? 1) }),
      });
    }
  }
  for (const pa of a.panes) {
    if (inB(pa)) continue;
    const still = stands(pa);
    const to = still
      ? pa.rect
      : entryRect(slide && isShelf(pa) ? { ...pa, peek: "left" } : pa, a, b);
    const leaving: FramePane = { ...pa, rect: lerpRect(pa.rect, to, k) };
    if (slide && isShelf(pa)) leaving.peek = "left";
    if (!leaving.peek && !still) leaving.content = (1 - k) * (pa.content ?? 1);
    leaving.layout = sizeOf(pa);
    leaving.corners = cornersIn(pa, a);
    delete leaving.open;
    // Leaving in the middle of another move: its ends are this move's (from where it is drawn
    // now, at its size), never the interrupted move's, so it shrinks on from that picture.
    // With the shelf all have ends: their content may change while they show.
    delete leaving.ends;
    if (pa.ends || slide) {
      const end = { size: sizeOf(pa), corners: cornersIn(pa, a) };
      leaving.ends = {
        from: { rect: pa.rect, ...end },
        to: { rect: to, ...end },
        k,
      };
    }
    // Keep stack order: after the pane it followed in `a`.
    const i = a.panes.indexOf(pa);
    const prev = i > 0 ? panes.findIndex((p) => p.widget === a.panes[i - 1]!.widget) : -1;
    panes.splice(prev + 1, 0, leaving);
  }
  if (slide && !stays) {
    // What stands first, then the rest of `a` as it was drawn, what comes on top.
    const n = a.panes.length;
    const place = (p: FramePane) => {
      const i = a.panes.findIndex((q) => same(q, p));
      if (i < 0) return 2 * n;
      return !inB(p) && stands(a.panes[i]!) ? i : n + i;
    };
    panes.sort((x, y) => place(x) - place(y));
  }
  // Peeks (rising, settling, sinking) draw over the panes.
  panes.sort((x, y) => Number(!isPane(x)) - Number(!isPane(y)));
  return { ...base, overflow, shelf, panes };
}

const overlap = (p: Rect, q: Rect) =>
  p.y + p.h > q.y + EPS && q.y + q.h > p.y + EPS && p.x + p.w > q.x + EPS && q.x + q.w > p.x + EPS;

const sizeOf = (p: FramePane) => p.layout ?? { w: p.rect.w, h: p.rect.h };

/** The corners a pane's content is laid out for (`FramePane.corners`). */
export const cornersIn = (p: FramePane, f: Pick<Frame, "profile">): Corners =>
  p.corners ?? cornersOf(p.rect, f.profile);

const sameCorners = (a: Corners, b: Corners) =>
  a.tl === b.tl && a.tr === b.tr && a.br === b.br && a.bl === b.bl;

/**
 * The size a moving pane's content is laid out at: one of its two end sizes, whichever's step
 * (the renderer's threshold logic, `stepFor`) the pane has now; while it passes through other
 * steps on the way, the smaller one, so content never overflows the pane. The content thus
 * changes once per transition, at a threshold, with no in-between re-layouts (no value size
 * creeping down one size at a time): one small jump.
 */
export function layoutSize(
  start: { w: number; h: number },
  end: { w: number; h: number },
  now: Rect,
): { w: number; h: number } {
  const step = stepFor(now);
  if (step === stepFor(end)) return end;
  if (step === stepFor(start)) return start;
  return start.w * start.h <= end.w * end.h ? start : end;
}

// --- drawing helpers -----------------------------------------------------------------------

/**
 * The corner radii of a pane: the screen's radius where the pane reaches the screen's corner,
 * square elsewhere (the screen's own rounded clip does the rest while panes move).
 */
export function cornersOf(rect: Rect, id: ProfileId = "square-240"): Corners {
  const { W, H, R } = canvasOf(id);
  const left = rect.x <= EPS;
  const top = rect.y <= EPS;
  const right = rect.x + rect.w >= W - EPS;
  const bottom = rect.y + rect.h >= H - EPS;
  return {
    tl: top && left ? R : 0,
    tr: top && right ? R : 0,
    br: bottom && right ? R : 0,
    bl: bottom && left ? R : 0,
  };
}

/**
 * The separator lines between neighbouring panes (R3Stack): whatever lies between one pane's
 * end and the next one's start along the axis. Overlapping panes (a peek over the focused
 * pane) have none, so the line opens up as a settling peek moves into its place.
 */
export function separatorsOf(f: Frame): Rect[] {
  const horizontal = f.direction === "horizontal";
  const { W, H } = canvasOf(f.profile);
  const panes = f.panes
    .filter((p) => p.opacity >= 1 && p.rect.w > 0 && p.rect.h > 0 && !(isShelf(p) && p.peek))
    .map((p) => p.rect)
    .sort((a, b) => (horizontal ? a.x - b.x : a.y - b.y));
  const out: Rect[] = [];
  for (let i = 0; i + 1 < panes.length; i++) {
    const a = panes[i]!;
    const b = panes[i + 1]!;
    const start = horizontal ? a.x + a.w : a.y + a.h;
    const end = horizontal ? b.x : b.y;
    if (end - start > 0.01)
      out.push(
        horizontal
          ? { x: start, y: 0, w: end - start, h: H }
          : { x: 0, y: start, w: W, h: end - start },
      );
  }
  return out;
}
