import type { Scene } from "@openshrimp/os";
import { color, tokens, type SurfaceName, type WidgetSpec } from "@openshrimp/schema";
import { useState, type ReactNode } from "react";
import { FONT_FAMILY } from "../render/fonts.ts";
import type { ContentMotion, Item } from "../render/interpolate.ts";
import type { Hit, Size } from "../render/layout.ts";
import { canvasMeasure } from "../render/measure.ts";
import { P, surfaceColors } from "../render/tokens.ts";
import { HitButton, Paint, WidgetPane } from "../render/WidgetPane.tsx";
import { drawsItems, movingContent } from "./content.ts";
import { dotsAt, type DotDraw } from "./dots.ts";
import { cornersOf, paneKey, separatorsOf, type Frame, type FramePane } from "./frame.ts";
import { shelfHint } from "./shelf.ts";
import {
  follow,
  frameAt,
  layersAt,
  startMotion,
  type ContentLayer,
  type Motion,
} from "./motion.ts";

/**
 * The simulator's seam: a scene and the widget specs it names, from whatever source (the local
 * reducer playing a scenario now, the hub over WebSocket later), drawn and animated. Touches
 * on a pane go out through `onInput`; where they end up is the source's business.
 */
export interface SceneViewProps {
  scene: Scene;
  /** Widget specs by instance id; every pane's widget should be here. */
  widgets: Record<string, WidgetSpec>;
  /** The clock time values in widgets show (ms since the epoch). */
  now: number;
  /** The animation clock (ms, never going backwards); transitions run on it. */
  time: number;
  /** Cut instead of moving (prefers-reduced-motion). */
  reducedMotion?: boolean;
  /** Design units → CSS px. Default 2: the panel's 480 × 480 pixels. */
  scale?: number;
  /** How pane content moves between layouts (`render/interpolate.ts`). Default `morph`. */
  contentMotion?: ContentMotion;
  onInput?: (input: WidgetInput) => void;
}

/** A touch on a widget's element, as the reducer's `input` and the protocol's `event` take it. */
export interface WidgetInput {
  widget: string;
  element: string;
  event: "choose" | "toggle";
  value: string | boolean;
}

/** A scene, animated from the one before; see `SceneViewProps`. */
export function SceneView({
  scene,
  widgets,
  now,
  time,
  reducedMotion = false,
  scale,
  contentMotion = "morph",
  onInput,
}: SceneViewProps) {
  const motion = useMotion(scene, widgets, time, reducedMotion);
  const frame = frameAt(motion.transition, time);
  return (
    <FrameView
      frame={frame}
      dots={dotsAt(motion.dots, frame, time)}
      layers={layersAt(motion, time, reducedMotion, contentMotion !== "snap")}
      now={now}
      scale={scale}
      contentMotion={contentMotion}
      onInput={onInput}
    />
  );
}

/**
 * The view's memory of earlier scenes (`motion.ts`), kept as state and moved on during render
 * whenever the scene or the specs change (React's "information from previous renders").
 */
export function useMotion(
  scene: Scene,
  widgets: Record<string, WidgetSpec>,
  time: number,
  reducedMotion = false,
): Motion {
  const [motion, setMotion] = useState(() => startMotion(scene, widgets, time));
  const next = follow(motion, scene, widgets, time, reducedMotion);
  if (next !== motion) setMotion(next);
  return next;
}

/**
 * Draws one frame on the screen: panes (in up to two layers while they cross-fade), lines, and
 * over them the position dots (`dots.ts`) and the shelf's hint (`shelf.ts`).
 */
export function FrameView({
  frame,
  dots = [],
  layers,
  now,
  scale = P.canvas.pixelScale,
  contentMotion = "morph",
  onInput,
  under,
}: {
  frame: Frame;
  dots?: DotDraw[];
  layers: Map<string, ContentLayer>;
  now: number;
  scale?: number;
  contentMotion?: ContentMotion;
  onInput?: (input: WidgetInput) => void;
  /**
   * Drawn under the panes, in design units (#147): the splash the first pane grows over, or the
   * empty state's shrimp.
   */
  under?: ReactNode;
}) {
  const { width, height, cornerRadius } = P.canvas;
  const gapColor = color(P.paneGapColor);
  const hint = shelfHint(frame);
  return (
    <div style={{ width: width * scale, height: height * scale, flex: "none" }}>
      <div
        data-layout={frame.layout}
        style={{
          width,
          height,
          position: "relative",
          overflow: "hidden",
          borderRadius: cornerRadius,
          background: color(tokens.surfaces.black.background),
          transform: `scale(${scale})`,
          transformOrigin: "0 0",
        }}
      >
        {under}
        {separatorsOf(frame).map((r, i) => (
          <div
            key={`sep${i}`}
            style={{
              position: "absolute",
              left: r.x,
              top: r.y,
              width: r.w,
              height: r.h,
              background: gapColor,
            }}
          />
        ))}
        {frame.panes.map((p, i) => (
          <PaneView
            // Two copies of a pane only while two frames cross-fade (an axis change); a pane and
            // its peek while the shelf slides between them.
            key={p.opacity < 1 ? `${p.widget}:${i}` : paneKey(p)}
            pane={p}
            layer={layers.get(paneKey(p))}
            now={now}
            contentMotion={contentMotion}
            onInput={onInput}
          />
        ))}
        {dots.map((d, i) => (
          <div
            key={`dot${i}`}
            data-dot={i}
            style={{
              position: "absolute",
              left: d.x,
              top: d.y,
              width: d.w,
              height: d.h,
              borderRadius: d.w / 2,
              background: d.color,
              pointerEvents: "none",
            }}
          />
        ))}
        {hint && (
          <div
            data-shelf-hint
            style={{
              position: "absolute",
              left: hint.x,
              top: hint.y,
              width: hint.w,
              height: hint.h,
              borderRadius: hint.w / 2,
              background: hint.color,
              pointerEvents: "none",
            }}
          />
        )}
      </div>
    </div>
  );
}

function PaneView({
  pane: p,
  layer,
  now,
  contentMotion,
  onInput,
}: {
  pane: FramePane;
  layer: ContentLayer | undefined;
  now: number;
  contentMotion: ContentMotion;
  onInput?: (input: WidgetInput) => void;
}) {
  const { x, y, w, h } = p.rect;
  if (!layer || w < 0.5 || h < 0.5) return null;
  if (drawsItems(p, layer, contentMotion))
    return (
      <MovingPaneView
        pane={p}
        layer={layer}
        now={now}
        mode={contentMotion as "fade" | "morph"}
        onInput={onInput}
      />
    );
  const corners = cornersOf(p.rect);
  // The content keeps the corners it is laid out for (its end's), the pane clips to its own.
  const contentCorners = p.corners ?? corners;
  const size = p.layout ?? { w, h };
  const fadingSurface = p.from !== undefined && p.mix < 1;
  const fadingContent = layer.previous !== undefined;
  const top = fadingSurface ? p.mix : fadingContent ? layer.mix : 1;
  const pane = (spec: WidgetSpec, surface: SurfaceName, input: boolean) => (
    <WidgetPane
      widget={spec}
      size={size}
      now={now}
      corners={contentCorners}
      surface={surface}
      onInput={
        input && onInput
          ? (hit: Hit) =>
              onInput({ widget: p.widget, element: hit.key, event: hit.event, value: hit.value })
          : undefined
      }
    />
  );
  return (
    <div
      data-widget={p.widget}
      style={{
        position: "absolute",
        ...at(x, y),
        width: w,
        height: h,
        opacity: p.opacity,
        overflow: "hidden",
        borderRadius: `${corners.tl}px ${corners.tr}px ${corners.br}px ${corners.bl}px`,
        background: surfaceColors(p.surface).background,
      }}
    >
      <div
        style={{
          position: "absolute",
          ...at((w - size.w) / 2, (h - size.h) / 2),
          width: size.w,
          height: size.h,
          opacity: p.content ?? 1,
        }}
      >
        {top < 1 && (
          <div style={{ position: "absolute", inset: 0 }}>
            {pane(layer.previous ?? layer.spec, fadingSurface ? p.from! : p.surface, false)}
          </div>
        )}
        <div style={{ position: "absolute", inset: 0, opacity: top }}>
          {pane(layer.spec, p.surface, true)}
        </div>
      </div>
    </div>
  );
}

/**
 * A pane in motion drawn as items (`movingContent`): its content laid out at both ends and
 * cross-faded or morphed between them, with touch targets that travel with it. At the end of
 * the move the items are exactly the target layout, and the pane goes back to `WidgetPane`.
 */
function MovingPaneView({
  pane: p,
  layer,
  now,
  mode,
  onInput,
}: {
  pane: FramePane;
  layer: ContentLayer;
  now: number;
  mode: "fade" | "morph";
  onInput?: (input: WidgetInput) => void;
}) {
  const { x, y, w, h } = p.rect;
  const fadingSurface = p.from !== undefined && p.mix < 1;
  const here: Size = { w, h };
  const { items, hits } = movingContent(p, layer, now, mode, canvasMeasure);
  const corners = cornersOf(p.rect);
  return (
    <div
      data-widget={p.widget}
      data-motion={mode}
      style={{
        position: "absolute",
        ...at(x, y),
        width: w,
        height: h,
        opacity: p.opacity,
        overflow: "hidden",
        borderRadius: `${corners.tl}px ${corners.tr}px ${corners.br}px ${corners.bl}px`,
        background: fadingSurface
          ? (p.fromBackground ?? surfaceColors(p.from!).background)
          : surfaceColors(p.surface).background,
        fontFamily: `"${FONT_FAMILY}", sans-serif`,
      }}
    >
      {fadingSurface && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            opacity: p.mix,
            background: surfaceColors(p.surface).background,
          }}
        />
      )}
      <div style={{ position: "absolute", inset: 0, opacity: p.content ?? 1 }}>
        {items.map((it) => (
          <ItemView key={it.key} item={it} size={here} />
        ))}
      </div>
      {onInput &&
        hits.map((hit) => (
          <HitButton
            key={`${hit.key}|${String(hit.value)}`}
            hit={hit}
            onHit={() =>
              onInput({ widget: p.widget, element: hit.key, event: hit.event, value: hit.value })
            }
          />
        ))}
    </div>
  );
}
/**
 * Where a pane (or its content) sits: the whole units by `left` and `top`, the rest by a
 * translation. The browser snaps `left` and `top` to whole CSS pixels before the screen's
 * scale, so a pane creeping by fractions of a unit at the slow ends of a move would step by a
 * whole unit (2 panel pixels) at once; the translation moves it smoothly. At rest every place
 * is whole and nothing changes.
 */
function at(x: number, y: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  return {
    left: ix,
    top: iy,
    ...(fx || fy ? { transform: `translate(${fx}px, ${fy}px)` } : {}),
  };
}

/** One item: its draw, at its opacity, text scaled about its origin. */
function ItemView({ item: it, size }: { item: Item; size: Size }) {
  const plain = it.opacity >= 1 && it.scale === 1;
  if (plain) return <Paint draw={it.draw} size={size} />;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        opacity: it.opacity < 1 ? it.opacity : undefined,
        transform: it.scale !== 1 ? `scale(${it.scale})` : undefined,
        transformOrigin: it.origin ? `${it.origin.x}px ${it.origin.y}px` : undefined,
      }}
    >
      <Paint draw={it.draw} size={size} />
    </div>
  );
}
