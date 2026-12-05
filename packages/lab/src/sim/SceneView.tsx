import type { Scene } from "@openshrimp/os";
import {
  color,
  resolveWidget,
  tokens,
  type SurfaceName,
  type WidgetSpec,
} from "@openshrimp/schema";
import { useState } from "react";
import { FONT_FAMILY } from "../render/fonts.ts";
import {
  interpolateContent,
  type ContentEnd,
  type ContentMotion,
  type Item,
} from "../render/interpolate.ts";
import { layoutWidget, type Hit, type Size } from "../render/layout.ts";
import { canvasMeasure } from "../render/measure.ts";
import { P, surfaceColors } from "../render/tokens.ts";
import { Paint, WidgetPane } from "../render/WidgetPane.tsx";
import { cornersOf, separatorsOf, type Frame, type FramePane, type Rect } from "./frame.ts";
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
  /** How pane content moves between layouts (`render/interpolate.ts`). Default `snap`. */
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
  contentMotion = "snap",
  onInput,
}: SceneViewProps) {
  const motion = useMotion(scene, widgets, time, reducedMotion);
  return (
    <FrameView
      frame={frameAt(motion.transition, time)}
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

/** Draws one frame on the screen: panes (in up to two layers while they cross-fade), lines. */
export function FrameView({
  frame,
  layers,
  now,
  scale = P.canvas.pixelScale,
  contentMotion = "snap",
  onInput,
}: {
  frame: Frame;
  layers: Map<string, ContentLayer>;
  now: number;
  scale?: number;
  contentMotion?: ContentMotion;
  onInput?: (input: WidgetInput) => void;
}) {
  const { width, height, cornerRadius } = P.canvas;
  const gapColor = color(P.paneGapColor);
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
            // Two copies of a pane only while two frames cross-fade (an axis change).
            key={p.opacity < 1 ? `${p.widget}:${i}` : p.widget}
            pane={p}
            layer={layers.get(p.widget)}
            now={now}
            contentMotion={contentMotion}
            onInput={onInput}
          />
        ))}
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
  if (contentMotion !== "snap" && inMotion(p, layer))
    return <MovingPaneView pane={p} layer={layer} now={now} mode={contentMotion} />;
  const corners = cornersOf(p.rect);
  const size = p.layout ?? { w, h };
  const fadingSurface = p.from !== undefined && p.mix < 1;
  const fadingContent = layer.previous !== undefined;
  const top = fadingSurface ? p.mix : fadingContent ? layer.mix : 1;
  const pane = (spec: WidgetSpec, surface: SurfaceName, input: boolean) => (
    <WidgetPane
      widget={spec}
      size={size}
      now={now}
      corners={corners}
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
        left: x,
        top: y,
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
          left: (w - size.w) / 2,
          top: (h - size.h) / 2,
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

const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** A pane whose content is between two layouts: it moves, changes in place, or changes colour. */
function inMotion(p: FramePane, layer: ContentLayer): boolean {
  const moving =
    p.ends !== undefined &&
    !(
      sameRect(p.ends.from.rect, p.ends.to.rect) &&
      p.ends.from.size.w === p.ends.to.size.w &&
      p.ends.from.size.h === p.ends.to.size.h
    );
  return moving || layer.previous !== undefined || (p.from !== undefined && p.mix < 1);
}

/**
 * A pane in motion drawn as items (`interpolateContent`): its content laid out at both ends and
 * cross-faded or morphed between them. At the end of the move the items are exactly the target
 * layout, and the pane goes back to `WidgetPane` at rest.
 */
function MovingPaneView({
  pane: p,
  layer,
  now,
  mode,
}: {
  pane: FramePane;
  layer: ContentLayer;
  now: number;
  mode: "fade" | "morph";
}) {
  const { x, y, w, h } = p.rect;
  const fadingSurface = p.from !== undefined && p.mix < 1;
  const fromSurface = fadingSurface ? p.from! : p.surface;
  const here: Size = { w, h };
  const moving = p.ends && inMotion({ ...p, from: undefined }, { ...layer, previous: undefined });
  const end = (spec: WidgetSpec, size: Size, rect: Rect, surface: SurfaceName): ContentEnd => ({
    draws: layoutWidget(resolveWidget(spec, now), size, {
      measure: canvasMeasure,
      corners: cornersOf(rect),
      surface,
    }).draws,
    size,
    pane: { w: rect.w, h: rect.h },
  });
  let a: ContentEnd;
  let b: ContentEnd;
  let k: number;
  if (moving && p.ends) {
    a = end(layer.previous ?? layer.spec, p.ends.from.size, p.ends.from.rect, fromSurface);
    b = end(layer.spec, p.ends.to.size, p.ends.to.rect, p.surface);
    k = p.ends.k;
  } else {
    const size = p.layout ?? here;
    a = end(layer.previous ?? layer.spec, size, p.rect, fromSurface);
    b = end(layer.spec, size, p.rect, p.surface);
    a.pane = b.pane = here;
    k = layer.previous ? layer.mix : 1;
  }
  const items = interpolateContent(a, b, here, k, {
    mode,
    measure: canvasMeasure,
    colorK: fadingSurface ? p.mix : k,
  });
  const corners = cornersOf(p.rect);
  return (
    <div
      data-widget={p.widget}
      data-motion={mode}
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: w,
        height: h,
        opacity: p.opacity,
        overflow: "hidden",
        borderRadius: `${corners.tl}px ${corners.tr}px ${corners.br}px ${corners.bl}px`,
        background: surfaceColors(fromSurface).background,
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
    </div>
  );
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
