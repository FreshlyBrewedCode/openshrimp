import type { Draw, GaugeDraw, GlyphDraw, QrDraw, RectDraw, Run, TextDraw } from "./draw.ts";
import type { Size } from "./layout.ts";
import type { Measure } from "./measure.ts";

/**
 * A pane's content between two layouts, as data: what a renderer draws in one frame while a
 * pane moves (or its widget changes in place). Pure; the Rust core will follow it.
 *
 * The two ends are display lists (`layoutWidget`) laid out at the pane's two end sizes. The
 * result is a flat list of **items**: a draw placed in pane coordinates for this frame, an
 * opacity, and for text a scale about an origin. A renderer that bakes its fonts at fixed sizes
 * draws a text item with the glyphs of its run size, scaled; at rest every scale is 1, so the
 * crisp baked size is what shows.
 *
 * Modes (the simulator's "Content motion" picker; "snap" never comes here):
 * - `fade`: the old layout fades out over the first part of the move, the new one fades in over
 *   the last part, each at its own size, centred in the moving pane.
 * - `morph`: draws with the same key in both lists are one thing in two places: it moves and
 *   scales from its old box to its new one (text: the line's anchor travels in a straight line
 *   and the glyphs scale with the line's width, so the size changes continuously). Where a text
 *   reads differently at the two ends (another string, a short form, other line breaks) the two
 *   versions cross-fade in place inside the moving box. Draws in only one list fade out or in.
 */

export type ContentMotion = "snap" | "fade" | "morph";

export interface ContentEnd {
  draws: Draw[];
  /** The size the draws were laid out at. */
  size: Size;
  /** The pane's size at that end; the layout sits centred in it. */
  pane: Size;
  /**
   * A snapshot instead of a layout: what a pane drew mid-move (its items, in pane coordinates
   * of a pane of `size`), when a new scene interrupts the move. The next move starts from it,
   * so nothing jumps back to a layout. `draws` are then the items' draws. See `snapshot`.
   */
  items?: Item[];
}

/** An end that is what a pane drew at one moment (`interpolateContent`'s items), at `pane`. */
export function snapshot(items: Item[], pane: Size): ContentEnd {
  return { draws: items.map((i) => i.draw), size: pane, pane, items };
}

export interface Item {
  key: string;
  /** Placed in pane coordinates for this frame. */
  draw: Draw;
  opacity: number;
  /** Text only: the glyphs drawn `scale` times their run sizes, about `origin`. Else 1. */
  scale: number;
  origin?: { x: number; y: number };
}

export interface InterpolateOptions {
  mode: "fade" | "morph";
  measure: Measure;
  /** Progress of colour changes (a surface cross-fading on its own clock); default `k`. */
  colorK?: number;
  /** How much of the move a fade takes; see `FADE`. */
  fade?: number;
}

/**
 * How much of the move (in eased progress) a fade takes: the old content is gone by `FADE`, the
 * new one starts at `1 - FADE`. Above 0.5 the two overlap a little around the middle (each
 * under a third), so text never reads as a double image and the pane is never empty. Proposed:
 * it becomes a token once the user has played with it.
 */
export const FADE = 0.55;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** Exact at both ends (a + (b - a) · 1 is not always b in floating point). */
const lerp = (a: number, b: number, t: number) => (t <= 0 ? a : t >= 1 ? b : a + (b - a) * t);
export const fadeOut = (k: number, w = FADE) => clamp01(1 - k / w);
export const fadeIn = (k: number, w = FADE) => clamp01((k - (1 - w)) / w);

/** Where a layout of `end.size` sits in a pane of `pane`: centred. */
const offsetIn = (size: Size, pane: Size) => ({
  x: (pane.w - size.w) / 2,
  y: (pane.h - size.h) / 2,
});

/**
 * The content of a pane at eased progress `k` (0…1) from `a` to `b`, in a pane of size `now`.
 * At `k` = 0 it is `a`'s list, at 1 `b`'s, exactly (items at opacity 0 are left out). Either end
 * may be missing (a pane only one of them has): its items then simply fade.
 */
export function interpolateContent(
  a: ContentEnd | null,
  b: ContentEnd | null,
  now: Size,
  k: number,
  opts: InterpolateOptions,
): Item[] {
  const w = opts.fade ?? FADE;
  const ck = opts.colorK ?? k;
  const out: Item[] = [];
  const push = (it: Item) => {
    if (it.opacity > 0) out.push(it);
  };
  const ea = a && entriesOf(a);
  // The ends are the two lists as they are, in their own order.
  if (k <= 0 && a && (ck <= 0 || !b)) return placeAll(ea!, offsetIn(a.size, now));
  if (k >= 1 && b && (ck >= 1 || !a)) return b.draws.map((d) => item(d, offsetIn(b.size, now)));
  const outA = a ? (k <= 0 ? 1 : k >= 1 ? 0 : fadeOut(k, w)) : 0;
  const inB = b ? (k >= 1 ? 1 : k <= 0 ? 0 : fadeIn(k, w)) : 0;
  const offNowA = a && offsetIn(a.size, now);
  const offNowB = b && offsetIn(b.size, now);

  if (opts.mode === "fade" || !a || !b) {
    const tag = b ? "~out" : "";
    if (ea)
      for (const e of ea) {
        const it = shifted(e, offNowA!);
        push({ ...it, key: e.key + tag, opacity: e.opacity * outA });
      }
    if (b) for (const d of b.draws) push(item(d, offNowB!, inB));
    return unique(out);
  }

  const offA = offsetIn(a.size, a.pane);
  const offB = offsetIn(b.size, b.pane);
  const inA = new Map(ea!.map((e) => [e.key, e]));
  const keysB = new Set(b.draws.map(keyOf));
  const matched = new Map<string, Item>();
  for (const d of b.draws) {
    const ia = inA.get(keyOf(d));
    if (ia && compatible(ia.draw, d)) matched.set(keyOf(d), ia);
  }
  // What only the old end has, and old texts that read differently: they fade out, under.
  for (const e of ea!) {
    if (matched.get(e.key) === e) continue;
    const tag = keysB.has(e.key) ? "~out" : "";
    push({ ...shifted(e, offNowA!), key: e.key + tag, opacity: e.opacity * outA });
  }
  const later: Item[] = [];
  for (const d of b.draws) {
    const key = keyOf(d);
    const ia = matched.get(key);
    if (!ia) {
      later.push(item(d, offNowB!, inB));
      continue;
    }
    // A snapshot's item that was fading comes up to full on the way.
    const was = lerp(ia.opacity, 1, k);
    if (ia.draw.kind === "text" && d.kind === "text") {
      for (const it of morphText(ia, offA, d, offB, k, ck, w, opts.measure)) {
        const o = it.opacity * was;
        if (o < 1) out.push({ ...it, opacity: o });
        else later.push(it);
      }
    } else push({ key, draw: morphShape(ia.draw, offA, d, offB, k, ck), opacity: was, scale: 1 });
  }
  // Fading-out versions first, then the new layout's order (a disc's mark over its disc).
  out.push(...later.filter((i) => i.opacity > 0));
  return unique(out);
}

/** An end's draws as items: a layout's as they are, a snapshot's as they were drawn. */
const entriesOf = (e: ContentEnd): Item[] => e.items ?? e.draws.map((d) => item(d, ZERO));
const ZERO = { x: 0, y: 0 };

/** An item moved by `off` (its scale origin with it). */
function shifted(it: Item, off: { x: number; y: number }): Item {
  if (off.x === 0 && off.y === 0) return it;
  const draw = moveDraw(it.draw, off.x, off.y);
  return it.origin
    ? { ...it, draw, origin: { x: it.origin.x + off.x, y: it.origin.y + off.y } }
    : { ...it, draw };
}
const placeAll = (items: Item[], off: { x: number; y: number }) =>
  items.filter((i) => i.opacity > 0).map((i) => shifted(i, off));

/** Keys stay unique (a snapshot's fading text and its new version may meet). */
function unique(items: Item[]): Item[] {
  const seen = new Set<string>();
  return items.map((it) => {
    let key = it.key;
    while (seen.has(key)) key += "~";
    seen.add(key);
    return key === it.key ? it : { ...it, key };
  });
}

const keyOf = (d: Draw) => d.key ?? d.kind;
const item = (d: Draw, off: { x: number; y: number }, opacity = 1): Item => ({
  key: keyOf(d),
  draw: moveDraw(d, off.x, off.y),
  opacity,
  scale: 1,
});

function compatible(a: Draw, b: Draw): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "glyph") return a.glyph === (b as GlyphDraw).glyph;
  if (a.kind === "qr") return a.data === (b as QrDraw).data;
  return true;
}

/** A draw moved by (dx, dy). The gauge follows the pane's edge and does not move. */
export function moveDraw(d: Draw, dx: number, dy: number): Draw {
  if (d.kind === "gauge" || (dx === 0 && dy === 0)) return d;
  return { ...d, x: d.x + dx, y: d.y + dy };
}

// --- text -------------------------------------------------------------------------------

const lineText = (d: TextDraw) => d.lines.map((l) => l.map((r) => r.text).join(""));
const lineWidth = (l: Run[], m: Measure) =>
  l.reduce((s, r) => s + m(r.text, r.size, r.weight, r.letterSpacing), 0);

/** The text's ink: where its widest line starts and how wide it is. */
function ink(d: TextDraw, m: Measure): { x: number; w: number } {
  const w = Math.max(0, ...d.lines.map((l) => lineWidth(l, m)));
  const x = d.align === "left" ? d.x : d.align === "right" ? d.x + d.w - w : d.x + (d.w - w) / 2;
  return { x, w };
}

const ALIGN = { left: 0, center: 0.5, right: 1 };

/**
 * A text in both layouts. Its anchor (on its ink, at the aligned side, on the first line's
 * middle) travels in a straight line; the glyphs scale about it. The same text morphs: drawn
 * from the old layout's runs until halfway, then from the new one's, both scaled to the same
 * box, so the switch does not show. A text that reads differently cross-fades in that box.
 */
function morphText(
  from: Item,
  offA: { x: number; y: number },
  b: TextDraw,
  offB: { x: number; y: number },
  k: number,
  ck: number,
  w: number,
  m: Measure,
): Item[] {
  const a = from.draw as TextDraw;
  const key = keyOf(b);
  const ia = ink(a, m);
  const ib = ink(b, m);
  const ax = a.align === b.align ? ALIGN[a.align] : 0.5;
  // Where the anchor is on the draw itself, and where it shows: a snapshot's text may be drawn
  // scaled about an origin (it was mid-move), and its next move starts from what showed.
  const anchorA = { x: offA.x + ia.x + ax * ia.w, y: offA.y + a.y + a.lineHeight / 2 };
  const sa = from.scale;
  const o = from.origin ? { x: from.origin.x + offA.x, y: from.origin.y + offA.y } : anchorA;
  const shownA = { x: o.x + sa * (anchorA.x - o.x), y: o.y + sa * (anchorA.y - o.y) };
  const anchorB = { x: offB.x + ib.x + ax * ib.w, y: offB.y + b.y + b.lineHeight / 2 };
  const P = { x: lerp(shownA.x, anchorB.x, k), y: lerp(shownA.y, anchorB.y, k) };
  const ta = lineText(a);
  const tb = lineText(b);
  const same =
    ta.length === tb.length &&
    ta.every((t, i) => t === tb[i]) &&
    (ta.length === 1 || a.align === b.align);
  const fa = a.lines[0]?.[0]?.size ?? 1;
  const fb = b.lines[0]?.[0]?.size ?? 1;
  const size = lerp(sa * fa, fb, k);
  const place = (d: TextDraw, anchor: { x: number; y: number }, off: { x: number; y: number }) =>
    ({ ...d, x: d.x + off.x + P.x - anchor.x, y: d.y + off.y + P.y - anchor.y }) as TextDraw;

  if (same) {
    const fromA = k < 0.5;
    // The tracking moves between the two ends' too (a headline is tighter than a small one),
    // so the glyphs keep one size across the switch from the old runs to the new.
    const src = tracked(fromA ? a : b, a, b, k);
    const srcInk = ink(src, m);
    const width = lerp(sa * ia.w, ib.w, k);
    const scale = srcInk.w > 0 ? width / srcInk.w : size / (fromA ? fa : fb);
    const draw = place(recolor(src, a, b, ck), fromA ? anchorA : anchorB, fromA ? offA : offB);
    return [{ key, draw, opacity: 1, scale: exact(scale), origin: P }];
  }
  const items: Item[] = [];
  // Texts that mostly agree (an ellipsis cut elsewhere) swap quickly mid-way with a short
  // overlap, so the glyphs they share neither dim nor thicken; texts that differ take turns
  // over the move, so they never read as a double image.
  const near = similar(ta.join("\n"), tb.join("\n"));
  const oa = k <= 0 ? 1 : near ? clamp01((0.5 + NEAR - k) / (2 * NEAR)) : fadeOut(k, w);
  const ob = k >= 1 ? 1 : near ? clamp01((k - 0.5 + NEAR) / (2 * NEAR)) : fadeIn(k, w);
  if (oa > 0)
    items.push({
      key: `${key}~out`,
      draw: place(a, anchorA, offA),
      opacity: oa,
      scale: exact(size / fa),
      origin: P,
    });
  if (ob > 0)
    items.push({
      key,
      draw: place(b, anchorB, offB),
      opacity: ob,
      scale: exact(size / fb),
      origin: P,
    });
  return items;
}

/** Half the swap between two texts that mostly agree, around the middle of the move. */
const NEAR = 0.1;

/** Two texts that share most of their start: one is the other cut shorter, or nearly. */
export function similar(a: string, b: string): boolean {
  const x = a.replace(/…$/, "");
  const y = b.replace(/…$/, "");
  const n = Math.min(x.length, y.length);
  if (n < 3) return false;
  let i = 0;
  while (i < n && x[i] === y[i]) i++;
  return i === n || i >= 0.6 * Math.max(x.length, y.length);
}

/** Scales within a rounding error of 1 are 1, so the ends draw exactly as at rest. */
const exact = (s: number) => (Math.abs(s - 1) < 1e-9 ? 1 : s);

/** The source's runs with the tracking between the two ends' (when the runs line up). */
function tracked(src: TextDraw, a: TextDraw, b: TextDraw, k: number): TextDraw {
  if (k <= 0 && src === a) return src;
  if (k >= 1 && src === b) return src;
  let changed = false;
  const lines = src.lines.map((l, i) =>
    l.map((r, j) => {
      const ra = a.lines[i]?.[j];
      const rb = b.lines[i]?.[j];
      if (!ra || !rb || ra.letterSpacing === rb.letterSpacing) return r;
      changed = true;
      return { ...r, letterSpacing: lerp(ra.letterSpacing, rb.letterSpacing, k) };
    }),
  );
  return changed ? { ...src, lines } : src;
}

/** The source's runs, coloured between the two ends' (when the runs line up). */
function recolor(src: TextDraw, a: TextDraw, b: TextDraw, ck: number): TextDraw {
  if (ck >= 1 && src === b) return src;
  if (ck <= 0 && src === a) return src;
  const lines = src.lines.map((l, i) =>
    l.map((r, j) => {
      const ra = a.lines[i]?.[j];
      const rb = b.lines[i]?.[j];
      return ra && rb ? { ...r, color: mixColor(ra.color, rb.color, ck) } : r;
    }),
  );
  return { ...src, lines };
}

// --- shapes -----------------------------------------------------------------------------

function morphShape(
  a: Draw,
  offA: { x: number; y: number },
  b: Draw,
  offB: { x: number; y: number },
  k: number,
  ck: number,
): Draw {
  if (k >= 1 && ck >= 1) return moveDraw(b, offB.x, offB.y);
  if (k <= 0 && ck <= 0) return moveDraw(a, offA.x, offA.y);
  const src = k < 0.5 ? a : b;
  const pos = (pa: number, oa: number, pb: number, ob: number) => lerp(pa + oa, pb + ob, k);
  switch (b.kind) {
    case "rect": {
      const ra = a as RectDraw;
      return {
        ...(src as RectDraw),
        x: pos(ra.x, offA.x, b.x, offB.x),
        y: pos(ra.y, offA.y, b.y, offB.y),
        w: lerp(ra.w, b.w, k),
        h: lerp(ra.h, b.h, k),
        r: lerp(ra.r, b.r, k),
        fill: mixOptional(ra.fill, b.fill, ck),
        stroke: mixOptional(ra.stroke, b.stroke, ck),
        ...(ra.strokeWidth !== undefined || b.strokeWidth !== undefined
          ? { strokeWidth: lerp(ra.strokeWidth ?? 1, b.strokeWidth ?? 1, k) }
          : {}),
        ...(ra.rotate !== undefined || b.rotate !== undefined
          ? { rotate: lerp(ra.rotate ?? 0, b.rotate ?? 0, k) }
          : {}),
      };
    }
    case "glyph": {
      const ga = a as GlyphDraw;
      const colors: Record<string, string> = {};
      for (const [role, c] of Object.entries(b.colors))
        colors[role] = ga.colors[role] ? mixColor(ga.colors[role], c, ck) : c;
      return {
        ...(src as GlyphDraw),
        x: pos(ga.x, offA.x, b.x, offB.x),
        y: pos(ga.y, offA.y, b.y, offB.y),
        w: lerp(ga.w, b.w, k),
        h: lerp(ga.h, b.h, k),
        colors,
        ...(ga.rotate !== undefined || b.rotate !== undefined
          ? { rotate: lerp(ga.rotate ?? 0, b.rotate ?? 0, k) }
          : {}),
      };
    }
    case "qr": {
      const qa = a as QrDraw;
      return {
        ...(src as QrDraw),
        x: pos(qa.x, offA.x, b.x, offB.x),
        y: pos(qa.y, offA.y, b.y, offB.y),
        size: lerp(qa.size, b.size, k),
      };
    }
    case "gauge": {
      const ga = a as GaugeDraw;
      return {
        ...b,
        value: lerp(ga.value, b.value, k),
        stroke: lerp(ga.stroke, b.stroke, k),
        radius: lerp(ga.radius, b.radius, k),
        track: mixColor(ga.track, b.track, ck),
        fill: mixColor(ga.fill, b.fill, ck),
      };
    }
    case "text":
      return b;
  }
}

// --- colour -----------------------------------------------------------------------------

function parseHex(c: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Two `#rrggbb` colours mixed (sRGB, as the device would); others switch halfway. */
export function mixColor(a: string, b: string, t: number): string {
  if (t <= 0 || a === b) return a;
  if (t >= 1) return b;
  const pa = parseHex(a);
  const pb = parseHex(b);
  if (!pa || !pb) return t < 0.5 ? a : b;
  const hex = pa
    .map((v, i) => Math.round(lerp(v, pb[i]!, t)))
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  return `#${hex}`;
}

function mixOptional(a: string | undefined, b: string | undefined, t: number) {
  if (a !== undefined && b !== undefined) return mixColor(a, b, t);
  return t < 0.5 ? a : b;
}
