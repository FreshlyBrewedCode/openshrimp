import { resolveWidget, type Status, type WidgetSpec } from "@openshrimp/schema";
import { layoutWidget, type Hit } from "../render/layout.ts";
import type { Measure } from "../render/measure.ts";
import { metric, P } from "../render/tokens.ts";
import { cornersOf, type Frame, type FramePane, type Rect } from "./frame.ts";
import { entitiesOf, type GridTouch } from "./grid.ts";
import { SHELF_WIDGET } from "@openshrimp/protocol";
import { HUB_OPENS, putAwayOf, shelfOpens } from "./hold.ts";

/**
 * Touch (#145, design round 7's "B · direct, as flicks") as the simulator does it: the device's
 * recogniser (`shrimp_core::touch`), what a point hits and the rule set for the scene, on the
 * same numbers (`metrics.Touch`) and the same gesture traces
 * (`packages/schema/touch-gestures.json`, played by both sides' tests). The mouse and touch
 * events of the screen feed it (`TouchSurface` in `parts.tsx`).
 *
 * Coordinates are design units (the 240 square), times ms.
 */

type Num =
  | "tapTravel"
  | "tapMs"
  | "flickTravel"
  | "flickMs"
  | "straight"
  | "palmQuietMs"
  | "edgeBand"
  | "shelfBand"
  | "liveMs"
  | "target"
  | "navigate"
  | "pillHitW"
  | "pillHitH"
  | "tileCell";
export const T = P.metrics.Touch as Record<Num, number>;
export const TAP_TRAVEL = T.tapTravel;
export const TAP_MS = T.tapMs;
export const FLICK_TRAVEL = T.flickTravel;
export const FLICK_MS = T.flickMs;
export const PALM_QUIET_MS = T.palmQuietMs;
export const EDGE_BAND = T.edgeBand;
/** A rightward flick that began this close to the left edge opens the shelf (#252). */
export const SHELF_BAND = T.shelfBand;
export const LIVE_MS = T.liveMs;
export const TARGET = T.target;

export interface Sample {
  contacts: number;
  x: number;
  y: number;
}
export type Dir = "up" | "down" | "left" | "right";
export type Gesture =
  | { kind: "tap"; x: number; y: number }
  | { kind: "flick"; dir: Dir; x: number; y: number; edge: boolean };
/** Every `down` is followed by exactly one gesture or `cancel`. */
export type Touch = { kind: "down"; x: number; y: number } | { kind: "cancel" } | Gesture;

type State =
  | { s: "idle" }
  | { s: "down"; x: number; y: number; t: number; lx: number; ly: number }
  | { s: "spent"; quiet: number }
  | { s: "palm" }
  | { s: "quiet"; until: number };

const sq = (dx: number, dy: number) => dx * dx + dy * dy;

/** One contact at a time to at most one gesture (`shrimp_core::touch::Recogniser`). */
export class Recogniser {
  private st: State = { s: "idle" };

  feed(sample: Sample, t: number): Touch | null {
    const due = this.poll(t);
    if (due) {
      this.feed(sample, t);
      return due;
    }
    const st = this.st;
    const n = sample.contacts;
    if (st.s === "quiet" && t < st.until) {
      if (n === 1) this.st = { s: "spent", quiet: st.until };
      else if (n >= 2) this.st = { s: "palm" };
      return null;
    }
    switch (st.s) {
      case "quiet": // over
      case "idle":
        if (n === 0) {
          this.st = { s: "idle" };
          return null;
        }
        if (n === 1) {
          this.st = { s: "down", x: sample.x, y: sample.y, t, lx: sample.x, ly: sample.y };
          return { kind: "down", x: sample.x, y: sample.y };
        }
        this.st = { s: "palm" };
        return null;
      case "down": {
        if (n >= 2) {
          this.st = { s: "palm" };
          return { kind: "cancel" };
        }
        if (n === 0) {
          this.st = { s: "idle" };
          return t - st.t < TAP_MS && sq(st.lx - st.x, st.ly - st.y) < TAP_TRAVEL * TAP_TRAVEL
            ? { kind: "tap", x: st.x, y: st.y }
            : { kind: "cancel" };
        }
        const dx = sample.x - st.x;
        const dy = sample.y - st.y;
        this.st = { ...st, lx: sample.x, ly: sample.y };
        if (sq(dx, dy) < FLICK_TRAVEL * FLICK_TRAVEL) return null;
        this.st = { s: "spent", quiet: 0 };
        const ax = Math.abs(dx);
        const ay = Math.abs(dy);
        const straight = Math.max(ax, ay) >= T.straight * Math.min(ax, ay);
        if (t - st.t > FLICK_MS || !straight) return { kind: "cancel" };
        const dir: Dir = ay >= ax ? (dy < 0 ? "up" : "down") : dx < 0 ? "left" : "right";
        return { kind: "flick", dir, x: st.x, y: st.y, edge: st.y < EDGE_BAND };
      }
      case "spent":
        if (n === 0) this.st = t < st.quiet ? { s: "quiet", until: st.quiet } : { s: "idle" };
        else if (n >= 2) this.st = { s: "palm" };
        return null;
      case "palm":
        if (n === 0) this.st = { s: "quiet", until: t + PALM_QUIET_MS };
        return null;
    }
  }

  /** The clock alone: a contact that rested `TAP_MS` is a grip. */
  poll(now: number): Touch | null {
    if (this.st.s === "down" && now - this.st.t >= TAP_MS) {
      this.st = { s: "spent", quiet: 0 };
      return { kind: "cancel" };
    }
    return null;
  }

  /** When `poll` has something to say next. */
  nextAt(): number | null {
    return this.st.s === "down" ? this.st.t + TAP_MS : null;
  }
}

/** A touch as the shared traces write it ("down 120 120", "flick up 120 180 edge"). */
export function describe(t: Touch): string {
  switch (t.kind) {
    case "down":
      return `down ${t.x} ${t.y}`;
    case "cancel":
      return "cancel";
    case "tap":
      return `tap ${t.x} ${t.y}`;
    case "flick":
      return `flick ${t.dir} ${t.x} ${t.y}${t.edge ? " edge" : ""}`;
  }
}

// ---------- what a point hits ----------

export const contains = (r: Rect, x: number, y: number) =>
  x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/**
 * An ask's two buttons' hit areas in their pane (`shrimp_core::touch::target::option_areas`):
 * a button at least `TARGET` high as drawn; lower ones reach into the padding to the pane's
 * bottom (at least its lower `TARGET`) and share its width, split in the middle of their gap.
 */
export function optionAreas(buttons: [Rect, Rect], pane: Rect): [Rect, Rect] {
  if (buttons.every((b) => b.h >= TARGET)) return buttons;
  const bottom = pane.y + pane.h;
  const top = Math.max(pane.y, Math.min(...buttons.map((b) => b.y), bottom - TARGET));
  const [first, second] = buttons;
  const lr = first.x <= second.x;
  const mid = lr ? (first.x + first.w + second.x) / 2 : (second.x + second.w + first.x) / 2;
  const left = { x: pane.x, y: top, w: mid - pane.x, h: bottom - top };
  const right = { x: mid, y: top, w: pane.x + pane.w - mid, h: bottom - top };
  return lr ? [left, right] : [right, left];
}

export type Target =
  | { kind: "option"; widget: string; hit: Hit; index: number }
  | { kind: "pane"; widget: string; peek: boolean }
  | { kind: "nothing" };

/** The two Choice buttons a pane shows (unanswered: an answered Choice has no hits). */
function options(
  p: FramePane,
  spec: WidgetSpec,
  now: number,
  measure: Measure,
): { hits: [Hit, Hit]; areas: [Rect, Rect] } | null {
  const size = p.layout ?? { w: p.rect.w, h: p.rect.h };
  const corners = p.corners ?? cornersOf(p.rect);
  const l = layoutWidget(resolveWidget(spec, now), size, {
    measure,
    corners,
    surface: p.surface,
  });
  const choose = l.hits.filter((h) => h.event === "choose");
  const first = choose[0];
  if (!first) return null;
  const pair = choose.filter((h) => h.key === first.key).sort((a, b) => a.y - b.y || a.x - b.x);
  if (pair.length !== 2) return null;
  const dx = p.rect.x + (p.rect.w - size.w) / 2;
  const dy = p.rect.y + (p.rect.h - size.h) / 2;
  const at = (h: Hit): Rect => ({ x: h.x + dx, y: h.y + dy, w: h.w, h: h.h });
  return {
    hits: [pair[0]!, pair[1]!],
    areas: optionAreas([at(pair[0]!), at(pair[1]!)], p.rect),
  };
}

const gapTo = (r: Rect, x: number, y: number) =>
  Math.max(r.x - x, x - (r.x + r.w), 0, Math.max(r.y - y, y - (r.y + r.h), 0));

/** What `(x, y)` hits: an option, else the pane under it (a peek first), else nothing. */
export function targetAt(
  frame: Frame,
  widgets: Record<string, WidgetSpec>,
  now: number,
  measure: Measure,
  x: number,
  y: number,
): Target {
  const shown = frame.panes.filter((p) => p.rect.w >= 0.5 && p.rect.h >= 0.5 && p.opacity > 0);
  const flat = shown.filter((p) => !p.peek);
  const pane =
    [...shown.filter((p) => p.peek), ...flat].find((p) => contains(p.rect, x, y)) ??
    flat
      .map((p) => [gapTo(p.rect, x, y), p] as const)
      .filter(([d]) => d <= 3)
      .sort((a, b) => a[0] - b[0])[0]?.[1];
  if (!pane) return { kind: "nothing" };
  const spec = widgets[pane.widget];
  const opts = spec && options(pane, spec, now, measure);
  if (opts) {
    const index = opts.areas.findIndex((a) => contains(a, x, y));
    if (index >= 0) return { kind: "option", widget: pane.widget, hit: opts.hits[index]!, index };
  }
  return { kind: "pane", widget: pane.widget, peek: pane.peek !== undefined };
}

/**
 * What a tap at `(x, y)` picks in the roster of grid `spec` drawn in pane `p`
 * (`shrimp_core::touch::target::roster_at`, #223; round 7: "the nearest icon wins"): the place
 * whose centre is nearest, if the point is in the roster's area (each place's cell, a column
 * wide, from half a row gap above the icon to half one below its pointer bar). A place is an
 * item's index: the icons are the first items, "+N" holds the first item without one. Null
 * outside the roster.
 */
export function rosterAt(
  p: FramePane,
  spec: WidgetSpec,
  now: number,
  measure: Measure,
  x: number,
  y: number,
): number | null {
  const size = p.layout ?? { w: p.rect.w, h: p.rect.h };
  const l = layoutWidget(resolveWidget(spec, now), size, {
    measure,
    corners: p.corners ?? cornersOf(p.rect),
    surface: p.surface,
  });
  const places: { i: number; x: number; y: number }[] = [];
  for (const d of l.draws) {
    const m = /\/item(\d+)\/icon$/.exec(d.key ?? "");
    if (m && d.kind === "glyph")
      places.push({ i: Number(m[1]), x: d.x + d.w / 2, y: d.y + d.h / 2 });
  }
  const icons = places.length;
  for (const d of l.draws)
    if (d.kind === "text" && d.key?.endsWith("/more"))
      places.push({ i: icons, x: d.x + d.w / 2, y: d.y + d.lineHeight / 2 });
  if (places.length === 0) return null;
  const E = (k: string) => metric("Entities", k);
  const above = E("icon") / 2 + E("rowGap") / 2;
  const below = E("icon") / 2 + E("pointerGap") + E("pointerHeight") + E("rowGap") / 2;
  const half = E("column") / 2;
  const px = x - (p.rect.x + (p.rect.w - size.w) / 2);
  const py = y - (p.rect.y + (p.rect.h - size.h) / 2);
  const inside =
    px >= Math.min(...places.map((c) => c.x - half)) &&
    px < Math.max(...places.map((c) => c.x + half)) &&
    py >= Math.min(...places.map((c) => c.y - above)) &&
    py < Math.max(...places.map((c) => c.y + below));
  if (!inside) return null;
  const d = (c: { x: number; y: number }) => (c.x - px) ** 2 + (c.y - py) ** 2;
  return places.reduce((a, b) => (d(b) < d(a) ? b : a)).i;
}

/** The last place of a full screen roster of `n` items ("+N" when more come than places). */
const rosterLast = (n: number) => Math.min(n, metric("Entities", "places", "full")) - 1;

// ---------- the rule set ----------

export type Action =
  | { kind: "none" }
  | { kind: "tap"; widget: string }
  | { kind: "list-check"; widget: string; element: string; index: number; done: boolean }
  | { kind: "answer"; widget: string; element: string; value: string }
  | { kind: "step"; button: "top" | "bottom" }
  /** A sideways flick on what can be put away: `dismiss` to the hub (it dismisses or hides). */
  | { kind: "dismiss"; widget: string }
  | { kind: "tiles" }
  /** A tap on a roster place of the grid alone full screen: point at that item (#223). */
  | { kind: "point"; index: number }
  /** A tap on the pointed place, or on the opened item: the grid's middle press. */
  | { kind: "open" }
  /** A rightward flick from the left edge's band where the shelf opens (#252): `shelf`. */
  | { kind: "shelf" }
  /** A tap on the shelf's hero or pointed icon: that widget comes back (`choose`, #252). */
  | { kind: "bring" };

function statusOf(spec: WidgetSpec | undefined): Status | undefined {
  const root = spec?.elements[spec.root];
  return root?.type === "Widget" ? (root.props as { status?: Status }).status : undefined;
}

/**
 * A gesture on the scene (`shrimp_core::touch::rules::scene`): a tap on a pane goes to the OS
 * (`tap`), a tap on a live option answers, flick up / down step (right / left), a sideways
 * flick puts away what is not a question (round 9, #251: a notice is dismissed, what is alive
 * hidden; to a hub older than the shelf, `shelf` 0, only a notice), a flick down from the top edge opens the tiles (on the device; the
 * simulator has no control centre). `live`: the scene at rest for `LIVE_MS`. `grid`: the grid
 * alone full screen with a pointer (`gridTouch`), whose roster takes taps: a tap on an icon
 * points at it, on the pointed one opens it, on the opened item goes back (#223).
 */
export function sceneAction(
  g: Gesture,
  frame: Frame,
  widgets: Record<string, WidgetSpec>,
  live: boolean,
  now: number,
  measure: Measure,
  /** A widget's status (default: its spec's; the local simulator asks its OS). */
  status: (id: string) => Status | undefined = (id) => statusOf(widgets[id]),
  grid: GridTouch | null = null,
  /** The hub's shelf level (`welcome`'s `shelf`); the local simulator's OS hides and opens. */
  shelf: number = HUB_OPENS,
): Action {
  if (g.kind === "flick" && g.dir === "down" && g.edge) return { kind: "tiles" };
  // From the left edge's band a flick right is the shelf's, never a put-away (`rules::scene`).
  if (g.kind === "flick" && g.dir === "right" && g.x < SHELF_BAND)
    return shelfOpens(frame, shelf) ? { kind: "shelf" } : { kind: "none" };
  if (g.kind === "flick" && g.dir === "up") return { kind: "step", button: "bottom" };
  if (g.kind === "flick" && g.dir === "down") return { kind: "step", button: "top" };
  const hit = targetAt(frame, widgets, now, measure, g.x, g.y);
  const id = hit.kind === "nothing" ? null : hit.widget;
  if (id === null || id.startsWith("~")) return { kind: "none" };
  // An item opened from the grid (#244) puts nothing away: back to the grid first.
  if (g.kind === "flick" && grid?.open && grid.id === id) return { kind: "none" };
  if (g.kind === "flick")
    return putAwayOf(widgets[id], shelf, status(id))
      ? { kind: "dismiss", widget: id }
      : { kind: "none" };
  if (hit.kind === "option")
    return live
      ? { kind: "answer", widget: id, element: hit.hit.key, value: String(hit.hit.value) }
      : { kind: "none" };
  // #313. Only the experiment's full-size list takes taps. Find rendered
  // row indices after collapse, just as rosterAt reads the drawn icons.
  const pane = frame.panes.find((p) => p.widget === id);
  const spec = widgets[id];
  if (id === "shopping" && spec && pane && pane.rect.h === 240 && pane.rect.w === 240) {
    const l = layoutWidget(resolveWidget(spec, now), pane.rect, {
      measure,
      surface: pane.surface,
      corners: pane.corners ?? cornersOf(pane.rect),
    });
    for (const draw of l.draws) {
      const match = /^(ticks[0-9]+)\/row(\d+)\/text$/.exec(draw.key ?? "");
      if (!match || draw.kind !== "text" || g.y < draw.y || g.y >= draw.y + draw.lineHeight)
        continue;
      const element = match[1]!,
        index = Number(match[2]);
      const list = spec.elements[element];
      if (list?.type !== "List") continue;
      const rows = list.props.rows as { state: string }[];
      return live
        ? { kind: "list-check", widget: id, element, index, done: rows[index]!.state !== "done" }
        : { kind: "none" };
    }
  }
  return (
    rosterTap(frame, widgets, live, now, measure, grid, id, g.x, g.y) ?? {
      kind: "tap",
      widget: id,
    }
  );
}

/** A tap on pane `id` that the grid's roster takes (`rules::roster_tap`): null for any other. */
function rosterTap(
  frame: Frame,
  widgets: Record<string, WidgetSpec>,
  live: boolean,
  now: number,
  measure: Measure,
  grid: GridTouch | null,
  id: string,
  x: number,
  y: number,
): Action | null {
  if (!grid || grid.id !== id) return null;
  const shelf = id === SHELF_WIDGET;
  // As an option: only on a scene at rest (during a move the places are the old frame's).
  if (grid.open) return live ? { kind: "open" } : { kind: "none" };
  const spec = widgets[id];
  const pane = frame.panes.find((p) => p.widget === id);
  const n = entitiesOf(spec)?.items.length ?? 0;
  const i = spec && pane ? rosterAt(pane, spec, now, measure, x, y) : null;
  // The shelf's hero (anywhere off the roster): bring the pointed widget back.
  if (i === null) return shelf ? (live ? { kind: "bring" } : { kind: "none" }) : null;
  if (!live) return { kind: "none" };
  return i === Math.min(grid.pointer, rosterLast(n))
    ? { kind: shelf ? "bring" : "open" }
    : { kind: "point", index: i };
}

/** The overlay's pills' hit areas: each half of the top band, No then Yes. */
export function pillAreas(): [Rect, Rect] {
  return [
    { x: 0, y: 0, w: T.pillHitW, h: T.pillHitH },
    { x: T.pillHitW, y: 0, w: T.pillHitW, h: T.pillHitH },
  ];
}
