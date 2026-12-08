import { z } from "zod";
import glyphsJson from "../glyphs.json" with { type: "json" };

/**
 * Glyph geometry (`glyphs.json`), lifted from the design boards: the kind icons (`kind*`, roles
 * `body` and `cut`), the badges (`badge*`, roles `ring`, `badge`, `ink`), the shrimp and its eyes,
 * the answered check, the handoff glyph and the phone mark (`disc*` and `markCross` are version
 * 1's, kept for the Rust core until #68). Plain data so every renderer
 * draws the same shapes. Each part is painted with a colour *role* (`body`, `eye`, `mark`, …);
 * the renderer maps roles to surface colours where it uses the glyph.
 */

const Stroke = {
  stroke: z.string().optional(),
  fill: z.string().optional(),
  /** Stroke width in viewBox units. */
  width: z.number().optional(),
  cap: z.enum(["butt", "round"]).optional(),
  join: z.enum(["miter", "round"]).optional(),
};

export const GlyphPart = z.union([
  /** A circle segment: [cx, cy, r, start angle, sweep], degrees clockwise from 3 o'clock. */
  z.strictObject({
    arc: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]),
    ...Stroke,
  }),
  /** SVG path data. */
  z.strictObject({ path: z.string(), ...Stroke }),
  /** [cx, cy, r]. */
  z.strictObject({ circle: z.tuple([z.number(), z.number(), z.number()]), ...Stroke }),
  /** [x, y, width, height, corner radius]. */
  z.strictObject({
    rect: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]),
    ...Stroke,
  }),
]);
export type GlyphPart = z.infer<typeof GlyphPart>;

export const Glyph = z.strictObject({
  viewBox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  parts: z.array(GlyphPart).min(1),
});
export type Glyph = z.infer<typeof Glyph>;

export const GlyphsSchema = z.strictObject({
  glyphsVersion: z.literal(1),
  glyphs: z.record(z.string(), Glyph),
  /** Shrimp state -> body colour role (a surface colour) and eye glyph. */
  shrimpStates: z.record(z.string(), z.strictObject({ body: z.string(), eye: z.string() })),
});
export type Glyphs = z.infer<typeof GlyphsSchema>;

/** The shared glyphs (`glyphs.json`), checked at load time. */
export const glyphs: Glyphs = GlyphsSchema.parse(glyphsJson);
