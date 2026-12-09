import {
  color,
  SCHEMA_VERSION,
  validateScenario,
  scenarios,
  type ElementType,
  type Kind,
  type Mark,
  type Scenario,
  type Status,
  type SurfaceName,
  type WidgetSpec,
} from "@openshrimp/schema";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { DeviceFrame } from "../render/DeviceFrame.tsx";
import { P } from "../render/tokens.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";

/** Page chrome shared by the board pages (sizes copied from the boards' own markup). */
export function Board({
  width,
  eyebrow,
  title,
  lede,
  gap = 40,
  children,
}: {
  width: number;
  eyebrow: string;
  title: string;
  lede: string;
  gap?: number;
  children: ReactNode;
}) {
  return (
    <div className="board" style={{ maxWidth: width, gap }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{lede}</p>
      </div>
      {children}
    </div>
  );
}

export function Cell({
  title,
  text,
  inline = false,
  children,
  gap = 14,
}: {
  title: string;
  text: string;
  inline?: boolean;
  children: ReactNode;
  gap?: number;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap }}>
      {children}
      <div className="cap">
        {title}
        {inline ? <span> · {text}</span> : <span className="block">{text}</span>}
      </div>
    </div>
  );
}

/** Milliseconds since the page opened; stays 0 with `?freeze` (for screenshots). */
export function useElapsed(): number {
  const frozen = new URLSearchParams(location.search).has("freeze");
  const [t0] = useState(() => Date.now());
  const [now, setNow] = useState(t0);
  useEffect(() => {
    if (frozen) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [frozen]);
  return frozen ? 0 : now - t0;
}

/** A scenario from the schema package, validated. */
export function scenario(id: string): Scenario {
  const r = validateScenario(scenarios[id]);
  if (!r.scenario) throw new Error(`scenario "${id}" does not validate`);
  return r.scenario;
}

export function scenarioWidget(id: string, key: string): { widget: WidgetSpec; start: number } {
  const s = scenario(id);
  const widget = s.widgets[key];
  if (!widget) throw new Error(`scenario "${id}" has no widget "${key}"`);
  return { widget, start: Date.parse(s.start) };
}

/** The root's props besides the status: the kind icon, the badge, the byline's time. */
export interface RootProps {
  kind?: Kind;
  mark?: Mark;
  since?: string | { $elapsed: string };
}

/**
 * A widget for a page cell: elements in keep-order as [type, props], keyed by position (a
 * Label is `name`, a Headline `headline`, a Value `value`, so they morph across sizes).
 * Specs built here are the pages' own examples; they go through the same renderer.
 */
export function widget(
  status: Status,
  elements: [ElementType, Record<string, unknown>][],
  surface?: Exclude<SurfaceName, "calm2">,
  root: RootProps = {},
): WidgetSpec {
  const NAMED: Partial<Record<ElementType, string>> = {
    Label: "name",
    Headline: "headline",
    Value: "value",
    Choice: "choice",
  };
  const keys = elements.map(([type], i) => NAMED[type] ?? `e${i}`);
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: { status, ...(surface ? { surface } : {}), ...root },
        children: keys,
      },
      ...Object.fromEntries(elements.map(([type, props], i) => [keys[i], { type, props }])),
    },
  } as unknown as WidgetSpec;
}

export interface StackPane {
  widget: WidgetSpec;
  /** Share of the screen height, or a fixed height in design units. */
  h?: number;
  surface?: SurfaceName;
  now: number;
}

/**
 * Panes stacked top to bottom inside the device frame, as the boards draw them. Only for the
 * pages: placing widgets is the OS simulator's job (next task), this just shows a fixed scene.
 */
export function DeviceStack({
  panes,
  // The boards draw the line in track (before working became track); the OS uses paneGapColor.
  gapColor = color("track"),
  gap = P.paneGap,
}: {
  panes: StackPane[];
  gapColor?: string;
  gap?: number;
}) {
  const { width, height, cornerRadius: r } = P.canvas;
  const fixed = panes.reduce((s, p) => s + (p.h ?? 0), 0);
  const flexible = panes.filter((p) => p.h === undefined).length;
  const each = (height - fixed - gap * (panes.length - 1)) / Math.max(1, flexible);
  const style: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    gap,
    background: gapColor,
    height,
  };
  return (
    <DeviceFrame>
      <div style={style}>
        {panes.map((p, i) => (
          <WidgetPane
            key={i}
            widget={p.widget}
            now={p.now}
            surface={p.surface}
            size={{ w: width, h: p.h ?? each }}
            corners={{
              tl: i === 0 ? r : 0,
              tr: i === 0 ? r : 0,
              br: i === panes.length - 1 ? r : 0,
              bl: i === panes.length - 1 ? r : 0,
            }}
          />
        ))}
      </div>
    </DeviceFrame>
  );
}

/** One widget full screen in the device frame. */
export function DeviceFocus({ widget, now }: { widget: WidgetSpec; now: number }) {
  return (
    <DeviceFrame>
      <WidgetPane
        widget={widget}
        now={now}
        size={{ w: P.canvas.width, h: P.canvas.height }}
        corners={P.canvas.cornerRadius}
      />
    </DeviceFrame>
  );
}

/** A placeholder cell for something on a board that the catalog does not have (yet). */
export function Missing({ text }: { text: string }) {
  return (
    <DeviceFrame>
      <div className="missing">{text}</div>
    </DeviceFrame>
  );
}
