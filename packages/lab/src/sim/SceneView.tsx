import type { Scene } from "@openshrimp/os";
import { color, tokens, type SurfaceName, type WidgetSpec } from "@openshrimp/schema";
import { useState } from "react";
import type { Hit } from "../render/layout.ts";
import { P, surfaceColors } from "../render/tokens.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { cornersOf, separatorsOf, type Frame, type FramePane } from "./frame.ts";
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
  onInput,
}: SceneViewProps) {
  const motion = useMotion(scene, widgets, time, reducedMotion);
  return (
    <FrameView
      frame={frameAt(motion.transition, time)}
      layers={layersAt(motion, time, reducedMotion)}
      now={now}
      scale={scale}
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
  onInput,
}: {
  frame: Frame;
  layers: Map<string, ContentLayer>;
  now: number;
  scale?: number;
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
  onInput,
}: {
  pane: FramePane;
  layer: ContentLayer | undefined;
  now: number;
  onInput?: (input: WidgetInput) => void;
}) {
  const { x, y, w, h } = p.rect;
  if (!layer || w < 0.5 || h < 0.5) return null;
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
