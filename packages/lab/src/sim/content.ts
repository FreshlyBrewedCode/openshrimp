import { resolveWidget, type SurfaceName, type WidgetSpec } from "@openshrimp/schema";
import {
  interpolateContent,
  moveDraw,
  snapshot,
  type ContentEnd,
  type ContentMotion,
  type Item,
} from "../render/interpolate.ts";
import { layoutWidget, type Hit, type Size } from "../render/layout.ts";
import type { Measure } from "../render/measure.ts";
import { cornersOf, type FramePane, type PaneEnd, type Rect } from "./frame.ts";
import type { ContentLayer, Drawn } from "./motion.ts";

/**
 * What a pane's content draws in one frame, as data: the items and the touch targets, in pane
 * coordinates. Pure (the text measure is injected), so tests can check every transition of
 * every scenario without a browser; `SceneView` draws it. Two ways, as the frame says:
 *
 * - **Layout** (at rest, snapping content, a pane that arrives or leaves): the widget laid out
 *   at one size (`layout`, else the pane's) with its end's corners, centred in the pane, and
 *   while its spec changes the spec before under it (`restContent`).
 * - **Items** (`drawsItems`: cross-fade and morph, while the pane moves or its content
 *   changes): the two ends laid out and interpolated (`render/interpolate.ts`); when the move
 *   interrupted another one, its old end is the snapshot of what the pane showed then
 *   (`ContentLayer.start`), so nothing jumps back to a layout (`movingContent`).
 *
 * The content's opacity (`FramePane.content`) and the pane's (`opacity`) apply on top.
 */
export interface PaneContent {
  items: Item[];
  hits: Hit[];
}

const sizeOf = (r: Rect): Size => ({ w: r.w, h: r.h });
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** Whether a pane's content is between two layouts: it moves, changes, or changes colour. */
export function inMotion(p: FramePane, layer: ContentLayer): boolean {
  return moves(p, layer) || layer.previous !== undefined || (p.from !== undefined && p.mix < 1);
}

/** The pane's two ends differ, or it starts from a picture in motion (an interrupted move). */
function moves(p: FramePane, layer: ContentLayer): boolean {
  const e = p.ends;
  if (!e) return false;
  const c = (x: PaneEnd) => `${x.corners.tl},${x.corners.tr},${x.corners.br},${x.corners.bl}`;
  return (
    layer.start !== undefined ||
    !sameRect(e.from.rect, e.to.rect) ||
    e.from.size.w !== e.to.size.w ||
    e.from.size.h !== e.to.size.h ||
    c(e.from) !== c(e.to)
  );
}

/** Whether `SceneView` draws the pane as items (else as its layout, `restContent`). */
export const drawsItems = (p: FramePane, layer: ContentLayer, mode: ContentMotion) =>
  mode !== "snap" && inMotion(p, layer);

/**
 * How far a pane's content drawn as items has come (0…1): the move's eased progress, or in
 * place a new spec's (on the content's clock), else a new surface's (on the surface's).
 * Undefined when the pane is not between two layouts.
 */
export function progressOf(p: FramePane, layer: ContentLayer): number | undefined {
  if (p.ends && moves(p, layer)) return p.ends.k;
  if (layer.previous) return layer.mix;
  if (p.from !== undefined && p.mix < 1) return p.mix;
  return undefined;
}

/** What a pane draws, either way (`SceneView` paints the layout way with `WidgetPane`). */
export function paneContent(
  p: FramePane,
  layer: ContentLayer,
  now: number,
  mode: ContentMotion,
  measure: Measure,
): PaneContent {
  return mode !== "snap" && drawsItems(p, layer, mode)
    ? movingContent(p, layer, now, mode, measure)
    : restContent(p, layer, now, measure);
}

/** The surface the old end's content is laid out on (a surface cross-fade's start). */
const fromSurfaceOf = (p: FramePane): SurfaceName =>
  p.from !== undefined && p.mix < 1 ? p.from : p.surface;

/**
 * The pane drawn as its layout: the spec (at the cross-fade's opacity) over the spec before,
 * each at `layout` (else the pane's size) with the corners it is laid out for, centred.
 */
export function restContent(
  p: FramePane,
  layer: ContentLayer,
  now: number,
  measure: Measure,
): PaneContent {
  const size = p.layout ?? sizeOf(p.rect);
  const corners = p.corners ?? cornersOf(p.rect);
  const fadingSurface = p.from !== undefined && p.mix < 1;
  const top = fadingSurface ? p.mix : layer.previous !== undefined ? layer.mix : 1;
  const dx = (p.rect.w - size.w) / 2;
  const dy = (p.rect.h - size.h) / 2;
  const lay = (spec: WidgetSpec, surface: SurfaceName) =>
    layoutWidget(resolveWidget(spec, now), size, { measure, corners, surface });
  const items: Item[] = [];
  const put = (draws: ReturnType<typeof lay>["draws"], opacity: number, tag = "") => {
    for (const d of draws)
      items.push({ key: (d.key ?? d.kind) + tag, draw: moveDraw(d, dx, dy), opacity, scale: 1 });
  };
  const under = layer.previous ?? layer.spec;
  if (top < 1) put(lay(under, fadingSurface ? p.from! : p.surface).draws, 1, "~out");
  const main = lay(layer.spec, p.surface);
  if (top > 0) put(main.draws, top);
  return { items, hits: main.hits.map((h) => ({ ...h, x: h.x + dx, y: h.y + dy })) };
}

/**
 * The pane drawn as items: its content at both ends, cross-faded (`fade`) or morphed between
 * them, and touch targets that travel with it. At the end of the move the items are exactly
 * the target layout, and the pane goes back to its layout at rest.
 */
export function movingContent(
  p: FramePane,
  layer: ContentLayer,
  now: number,
  mode: "fade" | "morph",
  measure: Measure,
): PaneContent {
  const here = sizeOf(p.rect);
  const fadingSurface = p.from !== undefined && p.mix < 1;
  const old = layer.previous ?? layer.spec;
  const colorK = (k: number) => (fadingSurface ? p.mix : k);
  if (p.ends && moves(p, layer)) {
    const { from, to } = p.ends;
    const a = layer.start
      ? snapshotOf(layer.start, now, mode, measure)
      : layEnd(old, from.size, sizeOf(from.rect), from.corners, fromSurfaceOf(p), now, measure);
    const b = layEnd(layer.spec, to.size, sizeOf(to.rect), to.corners, p.surface, now, measure);
    return between(a, b, here, p.ends.k, colorK(p.ends.k), mode, measure);
  }
  // In place: a new spec, a new surface, or both, at one size.
  const size = p.layout ?? here;
  const corners = p.corners ?? cornersOf(p.rect);
  const at = (spec: WidgetSpec, surface: SurfaceName): End =>
    layEnd(spec, size, here, corners, surface, now, measure);
  const k = progressOf(p, layer)!;
  return between(
    at(old, fromSurfaceOf(p)),
    at(layer.spec, p.surface),
    here,
    k,
    colorK(k),
    mode,
    measure,
  );
}

/** An end with its touch targets (in its own layout's coordinates). */
interface End {
  content: ContentEnd;
  hits: Hit[];
}

function layEnd(
  spec: WidgetSpec,
  size: Size,
  pane: Size,
  corners: PaneEnd["corners"],
  surface: SurfaceName,
  now: number,
  measure: Measure,
): End {
  const l = layoutWidget(resolveWidget(spec, now), size, { measure, corners, surface });
  return { content: { draws: l.draws, size, pane }, hits: l.hits };
}

/** What a pane showed (`Drawn`) as an end to move on from: its items, as a snapshot. */
function snapshotOf(d: Drawn, now: number, mode: "fade" | "morph", measure: Measure): End {
  const shown = paneContent(d.pane, d.layer, now, mode, measure);
  return { content: snapshot(shown.items, sizeOf(d.pane.rect)), hits: shown.hits };
}

function between(
  a: End,
  b: End,
  here: Size,
  k: number,
  colorK: number,
  mode: "fade" | "morph",
  measure: Measure,
): PaneContent {
  const items = interpolateContent(a.content, b.content, here, k, { mode, measure, colorK });
  return { items, hits: hitsBetween(a, b, here, k) };
}

const hitKey = (h: Hit) => `${h.key}|${h.event}|${String(h.value)}`;

/**
 * Touch targets in motion: a target both ends have travels with its element (as a matched
 * draw does); one only an end has is there while that end shows more (the first or the last
 * half). Taps land on the pane under the finger at any time.
 */
function hitsBetween(a: End, b: End, here: Size, k: number): Hit[] {
  const off = (c: ContentEnd, pane: Size) => ({
    x: (pane.w - c.size.w) / 2,
    y: (pane.h - c.size.h) / 2,
  });
  const offA = off(a.content, a.content.pane);
  const offB = off(b.content, b.content.pane);
  const nowA = off(a.content, here);
  const nowB = off(b.content, here);
  const inA = new Map(a.hits.map((h) => [hitKey(h), h]));
  const keysB = new Set(b.hits.map(hitKey));
  const lerp = (x: number, y: number) => x + (y - x) * k;
  const out: Hit[] = [];
  if (k < 0.5)
    for (const h of a.hits)
      if (!keysB.has(hitKey(h))) out.push({ ...h, x: h.x + nowA.x, y: h.y + nowA.y });
  for (const h of b.hits) {
    const ha = inA.get(hitKey(h));
    if (ha)
      out.push({
        ...h,
        x: lerp(ha.x + offA.x, h.x + offB.x),
        y: lerp(ha.y + offA.y, h.y + offB.y),
        w: lerp(ha.w, h.w),
        h: lerp(ha.h, h.h),
      });
    else if (k >= 0.5) out.push({ ...h, x: h.x + nowB.x, y: h.y + nowB.y });
  }
  return out;
}
