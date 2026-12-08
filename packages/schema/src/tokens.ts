import { z } from "zod";
import tokensJson from "../tokens.json" with { type: "json" };

/** Pane sizes, largest first. A pane is named by its share of the 240 square. */
export const PANE_NAMES = ["full", "half", "third", "quarter", "strip"] as const;
export const PaneName = z.enum(PANE_NAMES);
export type PaneName = z.infer<typeof PaneName>;

export const STATUSES = ["calm", "working", "notice", "needs-you"] as const;
export const Status = z.enum(STATUSES);
export type Status = z.infer<typeof Status>;

export const SURFACES = ["black", "calm2", "grey", "white", "orange"] as const;
export const SurfaceName = z.enum(SURFACES);
export type SurfaceName = z.infer<typeof SurfaceName>;

const Hex = z.string().regex(/^#[0-9A-F]{6}$/, "a colour is #RRGGBB in upper case");

const perPane = <T extends z.ZodType>(value: T) => z.partialRecord(PaneName, value);

const TypeStyle = z.strictObject({
  weight: z.number().int(),
  /** In em, as in CSS letter-spacing. */
  letterSpacing: z.number(),
  /** Line box height in em; text is centred vertically in it. */
  lineHeight: z.number().positive(),
  uppercase: z.boolean(),
  /** Candidate sizes per pane, largest first; the OS takes the largest that fits. */
  sizes: perPane(z.array(z.number().int().positive()).min(1)),
});

/**
 * A number, a number per pane, a list of numbers (e.g. confetti positions), or a list per pane
 * (e.g. how many lines each headline size may take there).
 */
const Metric = z.union([
  z.number(),
  perPane(z.number()),
  z.array(z.number()),
  perPane(z.array(z.number())),
]);

const Profile = z.strictObject({
  canvas: z.strictObject({
    width: z.number().int(),
    height: z.number().int(),
    cornerRadius: z.number(),
    pixelScale: z.number().int(),
  }),
  padding: z.strictObject({ x: z.number() }),
  paneGap: z.number(),
  /**
   * Colour token of the thin line between stacked panes (R3Stack). Black: it must differ from
   * every surface two neighbours can share (two working panes are both track grey).
   */
  paneGapColor: z.string(),
  panes: z.array(z.strictObject({ name: PaneName, size: z.number().int() })),
  stack: z.strictObject({
    directions: z.array(z.enum(["vertical", "horizontal"])),
    maxEqualPanes: z.number().int(),
    maxStrips: z.number().int(),
    maxPanes: z.number().int(),
    /**
     * The smallest pane the OS leaves an unanswered ask in on its own (its buttons show down to
     * here). In an accordion the strips give way down to `minStrip` to make room for it.
     */
    askMin: PaneName,
    minStrip: z.number().int().positive(),
  }),
  type: z.record(z.string(), TypeStyle),
  /**
   * Narrow panes (columns of a horizontal stack, narrower than `maxWidth`): only the value and
   * the label show, centred, value over label, at these sizes.
   */
  narrow: z.strictObject({
    maxWidth: z.number(),
    value: z.array(z.number().int().positive()).min(1),
    label: z.array(z.number().int().positive()).min(1),
    gap: z.number(),
    /** Room kept free on each side of the text in a narrow column. */
    inset: z.number(),
  }),
  /**
   * Visual order of the column (full and half), top to bottom, by element type. Keep-order
   * decides who stays; this decides where (principle 2).
   */
  columnOrder: z.array(z.string()),
  /** Per element and pane: the form it takes there, or null where it drops out. */
  drop: z.record(z.string(), z.record(PaneName, z.string().nullable())),
  metrics: z.record(z.string(), z.record(z.string(), Metric)),
});
export type Profile = z.infer<typeof Profile>;

const SurfaceColors = z.strictObject({
  background: z.string(),
  text: z.string(),
  dim: z.string(),
  fill: z.string(),
  track: z.string(),
  accent: z.string(),
  /** Quiet strokes: an open list row, the device square of the handoff glyph. */
  muted: z.string(),
  /** The dimmed button after an answer: an opaque muted colour of this surface (no blending). */
  off: z.string(),
  /** What is drawn on the accent: the cross in the cross badge. */
  onAccent: z.string(),
  /**
   * The quiet grey of the position dots (#81): a widget that neither asks nor has news. Opaque,
   * one step quieter than the text on this surface.
   */
  quiet: z.string(),
});

/**
 * Motion between two scenes, lifted from the motion boards (R2Motion, R3Motion, R4Motion all
 * use one easing; their transitions take 6 % of a 16 s or 18 s loop). Durations in ms.
 */
const Motion = z.strictObject({
  /** A cubic Bézier (x1, y1, x2, y2), as CSS `cubic-bezier()`: slow start, long soft landing. */
  easing: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  durations: z.strictObject({
    /** Panes resize, a peek rises or settles, a pane grows to focus, panes enter or leave. */
    move: z.number().int().positive(),
    /** Any transition into, out of or within an accordion (R3Motion). */
    accordion: z.number().int().positive(),
    /** A pane's surface colour cross-fades (R4Motion's segments). */
    surface: z.number().int().positive(),
    /** A widget's content changes in place: old and new cross-fade (R4Motion's steps). */
    content: z.number().int().positive(),
  }),
});
export type Motion = z.infer<typeof Motion>;

export const TokensSchema = z.strictObject({
  tokensVersion: z.literal(1),
  font: z.strictObject({ family: z.string() }),
  colors: z.record(z.string(), Hex),
  surfaces: z.record(SurfaceName, SurfaceColors),
  statusSurfaces: z.record(Status, SurfaceName),
  calmAlternation: z.array(SurfaceName),
  motion: Motion,
  profiles: z.record(z.string(), Profile),
});
export type Tokens = z.infer<typeof TokensSchema>;

/** The shared tokens (`tokens.json`), checked at load time. */
export const tokens: Tokens = TokensSchema.parse(tokensJson);

export const PROFILE_IDS = ["square-240"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export function profile(id: ProfileId = "square-240"): Profile {
  const p = tokens.profiles[id];
  if (!p) throw new Error(`tokens.json has no profile "${id}"`);
  return p;
}

/** Resolve a colour token name (e.g. "warmWhite") to its hex value. */
export function color(name: string): string {
  const hex = tokens.colors[name];
  if (!hex) throw new Error(`tokens.json has no colour "${name}"`);
  return hex;
}

/** The smallest pane an element still shows in, or null if it shows nowhere. */
export function smallestPane(element: string, id: ProfileId = "square-240"): PaneName | null {
  const row = profile(id).drop[element];
  if (!row) return null;
  let smallest: PaneName | null = null;
  for (const pane of PANE_NAMES) if (row[pane] != null) smallest = pane;
  return smallest;
}

/**
 * Every (weight, size) the device has to bake for a profile, sorted. Fonts are rasterised at
 * exactly these sizes, so this list is the type scale's real cost on the device.
 */
export function bakedFontSizes(id: ProfileId = "square-240"): { weight: number; size: number }[] {
  const seen = new Set<string>();
  const out: { weight: number; size: number }[] = [];
  for (const style of Object.values(profile(id).type)) {
    for (const sizes of Object.values(style.sizes)) {
      for (const size of sizes ?? []) {
        const key = `${style.weight}/${size}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ weight: style.weight, size });
      }
    }
  }
  return out.sort((a, b) => a.weight - b.weight || b.size - a.size);
}
