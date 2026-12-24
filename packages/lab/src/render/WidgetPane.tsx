import type { Checklist } from "./checklist.ts";
import {
  resolveWidget,
  type PaneName,
  type SurfaceName,
  type WidgetSpec,
} from "@openshrimp/schema";
import { useMemo, type CSSProperties } from "react";
import type { Draw, TextDraw } from "./draw.ts";
import { FONT_FAMILY } from "./fonts.ts";
import { Glyph } from "./Glyph.tsx";
import {
  layoutWidget,
  normalizeCorners,
  type Corners,
  type Hit,
  type Layout,
  type Size,
} from "./layout.ts";
import { canvasMeasure, type Measure } from "./measure.ts";
import { Qr, qrModules } from "./Qr.tsx";

export interface WidgetPaneProps {
  /** A validated widget spec; bindings and time values are resolved at `now`. */
  widget: WidgetSpec;
  /** Pane size in design units (the 240 square is 240 × 240). Any size, not only the steps. */
  size: Size;
  /** The clock, in ms since the epoch. */
  now: number;
  /** Corner radii the pane sits in (the OS knows); default square. */
  corners?: number | Corners;
  /** The surface the OS gives the pane, e.g. calm 2 in an alternating stack. */
  surface?: SurfaceName;
  /** Force one step's rules (catalog pages only). */
  step?: PaneName;
  measure?: Measure;
  checklist?: Checklist;
  className?: string;
  /** Touch: called with the target (a Choice button, a Toggle) when one is clicked. */
  onInput?: (hit: Hit) => void;
}

/**
 * Draws one widget in one pane. Pure: the same widget, size and clock always give the same
 * picture. Layout (what shows, where) is `layoutWidget`; this only paints its display list.
 */
export function WidgetPane({
  widget,
  size,
  now,
  corners,
  surface,
  step,
  measure = canvasMeasure,
  checklist,
  className,
  onInput,
}: WidgetPaneProps) {
  const resolved = useMemo(() => resolveWidget(widget, now), [widget, now]);
  const layout = layoutWidget(resolved, size, { measure, corners, surface, step, checklist });
  return <LayoutPane {...{ layout, size, corners, className, onInput }} />;
}

/** Paint an already laid out pane, including host-only display inputs. */
export function LayoutPane({
  layout,
  size,
  corners,
  className,
  onInput,
}: Pick<WidgetPaneProps, "size" | "corners" | "className" | "onInput"> & { layout: Layout }) {
  const c = normalizeCorners(corners);
  const style: CSSProperties = {
    position: "relative",
    width: size.w,
    height: size.h,
    flex: "none",
    overflow: "hidden",
    background: layout.colors.background,
    borderRadius: `${c.tl}px ${c.tr}px ${c.br}px ${c.bl}px`,
    fontFamily: `"${FONT_FAMILY}", sans-serif`,
  };
  return (
    <div
      className={className}
      style={style}
      data-step={layout.step}
      data-arrangement={layout.arrangement}
      data-shown={layout.shown.map((s) => `${s.type}:${s.form}`).join(" ")}
    >
      {layout.draws.map((d, i) => (
        <Paint key={i} draw={d} size={size} />
      ))}
      {onInput &&
        layout.hits.map((h, i) => <HitButton key={`hit${i}`} hit={h} onHit={() => onInput(h)} />)}
    </div>
  );
}

/** A touch target (a Choice button, a Toggle): a transparent button over its rectangle. */
export function HitButton({ hit: h, onHit }: { hit: Hit; onHit: () => void }) {
  return (
    <button
      type="button"
      aria-label={`${h.event} ${String(h.value)}`}
      onClick={(e) => {
        e.stopPropagation();
        onHit();
      }}
      style={{
        position: "absolute",
        left: h.x,
        top: h.y,
        width: h.w,
        height: h.h,
        padding: 0,
        border: 0,
        background: "transparent",
        cursor: "pointer",
      }}
    />
  );
}

/** Paints one draw of a display list (`size`: the pane's, for the edge gauge). */
export function Paint({ draw: d, size }: { draw: Draw; size: Size }) {
  switch (d.kind) {
    case "text":
      return <Text draw={d} />;
    case "rect":
      return (
        <div
          style={{
            position: "absolute",
            left: d.x,
            top: d.y,
            width: d.w,
            height: d.h,
            borderRadius: d.r,
            background: d.fill,
            boxSizing: "border-box",
            border: d.stroke ? `${d.strokeWidth ?? 1}px solid ${d.stroke}` : undefined,
            transform: d.rotate ? `rotate(${d.rotate}deg)` : undefined,
          }}
        />
      );
    case "glyph":
      return (
        <Glyph
          name={d.glyph}
          colors={d.colors}
          width={d.w}
          height={d.h}
          style={{
            position: "absolute",
            left: d.x,
            top: d.y,
            transform: d.rotate ? `rotate(${d.rotate}deg)` : undefined,
          }}
        />
      );
    case "qr": {
      const n = qrModules(d.data);
      const pad = d.background ? (d.size / n) * d.quiet : 0;
      return (
        <div
          style={{
            position: "absolute",
            left: d.x - pad,
            top: d.y - pad,
            padding: pad,
            background: d.background,
            lineHeight: 0,
          }}
        >
          <Qr data={d.data} size={d.size} color={d.color} />
        </div>
      );
    }
    case "gauge": {
      const s = d.stroke;
      const rx = Math.max(0, d.radius - s / 2);
      const rect = { x: s / 2, y: s / 2, width: size.w - s, height: size.h - s, rx };
      return (
        <svg
          width={size.w}
          height={size.h}
          style={{ position: "absolute", left: 0, top: 0 }}
          fill="none"
          strokeWidth={s}
          aria-hidden="true"
        >
          <rect {...rect} stroke={d.track} />
          {d.value > 0 && (
            <rect
              {...rect}
              pathLength={100}
              stroke={d.fill}
              strokeDasharray={`${d.value * 100} 100`}
              strokeLinecap="round"
            />
          )}
        </svg>
      );
    }
  }
}

function Text({ draw: d }: { draw: TextDraw }) {
  return (
    <div
      style={{
        position: "absolute",
        left: d.x,
        top: d.y,
        width: d.w,
        textAlign: d.align,
        whiteSpace: "pre",
      }}
    >
      {d.lines.map((line, i) => (
        <div key={i} style={{ height: d.lineHeight, lineHeight: `${d.lineHeight}px` }}>
          {line.map((r, j) => (
            <span
              key={j}
              style={{
                fontSize: r.size,
                fontWeight: r.weight,
                letterSpacing: `${r.letterSpacing}em`,
                color: r.color,
              }}
            >
              {r.text}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
