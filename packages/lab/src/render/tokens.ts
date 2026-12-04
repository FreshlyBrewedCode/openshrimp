import {
  color,
  PANE_NAMES,
  profile,
  tokens,
  type PaneName,
  type Status,
  type SurfaceName,
} from "@openshrimp/schema";

/**
 * Typed access to `tokens.json` for the renderer. Every size, colour and gap the renderer uses
 * comes through here, so the Rust core can read the same numbers from the same file.
 */

export const P = profile("square-240");

export interface SurfaceColors {
  background: string;
  text: string;
  dim: string;
  fill: string;
  track: string;
  accent: string;
  muted: string;
}

/** A surface's colour roles, resolved to hex. */
export function surfaceColors(name: SurfaceName): SurfaceColors {
  const s = tokens.surfaces[name];
  if (!s) throw new Error(`tokens.json has no surface "${name}"`);
  return {
    background: color(s.background),
    text: color(s.text),
    dim: color(s.dim),
    fill: color(s.fill),
    track: color(s.track),
    accent: color(s.accent),
    muted: color(s.muted),
  };
}

export function statusSurface(status: Status): SurfaceName {
  return tokens.statusSurfaces[status];
}

/** Pane steps with their heights, largest first. */
export const STEPS: { name: PaneName; size: number }[] = PANE_NAMES.map((name) => {
  const p = P.panes.find((x) => x.name === name);
  if (!p) throw new Error(`tokens.json has no pane "${name}"`);
  return { name, size: p.size };
});

/**
 * The step whose rules apply to a pane of this size: the largest step not taller than it (the
 * strip below that). The gaps of a full stack count towards the pane, so four equal panes
 * (58.5 units each) are quarters. Columns of a horizontal stack go by their width.
 */
export function stepFor(size: { w: number; h: number }): PaneName {
  const s = Math.min(size.w, size.h) + P.paneGap * (P.stack.maxEqualPanes - 1);
  for (const step of STEPS) if (s >= step.size) return step.name;
  return "strip";
}

type MetricValue = number | Partial<Record<PaneName, number>> | number[];

function rawMetric(element: string, key: string): MetricValue | undefined {
  return P.metrics[element]?.[key];
}

/** A number from `metrics`, resolved for a step when it varies by pane. */
export function metric(element: string, key: string, step?: PaneName): number {
  const v = rawMetric(element, key);
  if (typeof v === "number") return v;
  if (v && !Array.isArray(v) && step && typeof v[step] === "number") return v[step];
  throw new Error(`tokens.json has no metric ${element}.${key}${step ? ` for ${step}` : ""}`);
}

/** Like `metric`, but undefined where it is not set for this step. */
export function metricAt(element: string, key: string, step: PaneName): number | undefined {
  const v = rawMetric(element, key);
  if (typeof v === "number") return v;
  if (v && !Array.isArray(v)) return v[step];
  return undefined;
}

export function metricList(element: string, key: string): number[] {
  const v = rawMetric(element, key);
  if (!Array.isArray(v)) throw new Error(`tokens.json metric ${element}.${key} is not a list`);
  return v;
}

export type TypeName =
  | "value"
  | "unit"
  | "label"
  | "overline"
  | "detail"
  | "listRow"
  | "button"
  | "shortCode";

export interface TypeSpec {
  weight: number;
  letterSpacing: number;
  lineHeight: number;
  uppercase: boolean;
}

export function typeSpec(name: TypeName): TypeSpec {
  const t = P.type[name];
  if (!t) throw new Error(`tokens.json has no type style "${name}"`);
  return {
    weight: t.weight,
    letterSpacing: t.letterSpacing,
    lineHeight: t.lineHeight,
    uppercase: t.uppercase,
  };
}

/** Candidate sizes of a type style at a step, largest first ([] where it has none). */
export function typeSizes(name: TypeName, step: PaneName): number[] {
  return P.type[name]?.sizes[step] ?? [];
}

/** The form an element takes at a step (drop table), or null where it drops out. */
export function formAt(type: string, step: PaneName): string | null {
  return P.drop[type]?.[step] ?? null;
}
