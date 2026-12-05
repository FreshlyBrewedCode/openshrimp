/**
 * The display list: flat draw commands in pane coordinates (design units, origin top left).
 * `layoutWidget` produces it, `WidgetPane` paints it. It mirrors what the Rust core will emit,
 * so nothing about placement is left to CSS.
 *
 * Every draw carries a `key`: the element it belongs to and its part (`value`, `shrimp/body`,
 * `bar/fill`, `list/row:Tests/dot`), unique within one display list and the same at every pane
 * size. Motion matches draws by it: the same key in two layouts is the same thing in two places.
 */

/** What every draw has: its stable key (see above). */
interface Keyed {
  key?: string;
}

/** A run of text with one style. Runs on a line share a baseline. */
export interface Run {
  text: string;
  size: number;
  weight: number;
  /** In em. */
  letterSpacing: number;
  color: string;
}

export interface TextDraw extends Keyed {
  kind: "text";
  x: number;
  /** Top of the first line box. */
  y: number;
  w: number;
  align: "left" | "right" | "center";
  /** Line box height in design units; glyphs are centred vertically in it. */
  lineHeight: number;
  lines: Run[][];
}

export interface RectDraw extends Keyed {
  kind: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  fill?: string;
  /** Drawn inside the bounds, like a border. */
  stroke?: string;
  strokeWidth?: number;
  rotate?: number;
}

export interface GlyphDraw extends Keyed {
  kind: "glyph";
  /** A key of `glyphs.json`. */
  glyph: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Colour per role used by the glyph's parts. */
  colors: Record<string, string>;
  rotate?: number;
}

export interface QrDraw extends Keyed {
  kind: "qr";
  x: number;
  y: number;
  size: number;
  data: string;
  color: string;
  /** Painted behind the modules (with the quiet zone) when the surface is not white. */
  background?: string;
  /** Quiet zone in modules. */
  quiet: number;
}

/** The pane's border as a gauge: a stroke inset by half its width, following the corners. */
export interface GaugeDraw extends Keyed {
  kind: "gauge";
  value: number;
  stroke: number;
  radius: number;
  track: string;
  fill: string;
}

export type Draw = TextDraw | RectDraw | GlyphDraw | QrDraw | GaugeDraw;
