/**
 * Text measurement for layout. The layout is pure and takes a `Measure`, so tests can run
 * without a browser and the Rust core can plug in its baked font metrics.
 */
export type Measure = (text: string, size: number, weight: number, letterSpacing: number) => number;

/**
 * A rough estimate (average Space Grotesk advance ≈ 0.56 em, narrow glyphs less). Good enough
 * for tests about which elements show; the lab measures real glyphs in the browser.
 */
export const estimateMeasure: Measure = (text, size, _weight, letterSpacing) => {
  let em = 0;
  for (const ch of text) {
    if (" .,:;'·|!il1".includes(ch)) em += 0.3;
    else if ("mwMW".includes(ch)) em += 0.8;
    else if (ch >= "A" && ch <= "Z") em += 0.62;
    else em += 0.55;
  }
  return (em + letterSpacing * [...text].length) * size;
};

let ctx: CanvasRenderingContext2D | null = null;
const cache = new Map<string, number>();

/** Measures with the real font on a canvas. Call after the font has loaded (see fonts.ts). */
export const canvasMeasure: Measure = (text, size, weight, letterSpacing) => {
  const key = `${weight}|${size}|${letterSpacing}|${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return estimateMeasure(text, size, weight, letterSpacing);
  ctx.font = `${weight} ${size}px "Space Grotesk"`;
  // CSS letter-spacing adds after every character, the last one included.
  const w = ctx.measureText(text).width + letterSpacing * size * [...text].length;
  cache.set(key, w);
  return w;
};
