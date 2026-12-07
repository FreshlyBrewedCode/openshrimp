import {
  glyphs,
  timeShape,
  type ElementType,
  type PaneName,
  type Status,
  type SurfaceName,
  type WidgetSpec,
} from "@openshrimp/schema";
import type { Draw, Run, TextDraw } from "./draw.ts";
import type { Measure } from "./measure.ts";
import {
  formAt,
  STEPS,
  metric,
  metricAt,
  metricList,
  P,
  statusSurface,
  stepFor,
  surfaceColors,
  typeSizes,
  typeSpec,
  type SurfaceColors,
  type TypeName,
} from "./tokens.ts";

/**
 * Widget + pane size -> display list. The widget says what to show and in which keep-order;
 * this decides where (principle 2): which step's rules apply, which elements keep a place and
 * in which form (the drop table, then the space left), how large the value can be, and where
 * each element goes by its type. Pure: text widths come from the injected `measure`.
 */

export interface Size {
  w: number;
  h: number;
}

/** Corner radii of the pane (the OS knows where the pane sits on the screen). */
export interface Corners {
  tl: number;
  tr: number;
  br: number;
  bl: number;
}

export interface LayoutOptions {
  measure: Measure;
  /** Corner radii; a number for all four. Default 0. */
  corners?: number | Corners;
  /** Apply this step's rules whatever the size (catalog pages). Default: from the size. */
  step?: PaneName;
  /** The surface the OS gives the pane (e.g. calm 2 in an alternating stack). */
  surface?: SurfaceName;
}

export type Arrangement = "column" | "row" | "narrow" | "celebrate" | "scan";

/** An element that keeps a place, and the form it takes. */
export interface Shown {
  key: string;
  type: ElementType;
  form: string;
}

export interface Layout {
  step: PaneName;
  arrangement: Arrangement;
  surface: SurfaceName;
  colors: SurfaceColors;
  shown: Shown[];
  draws: Draw[];
  hits: Hit[];
}

interface El {
  key: string;
  type: ElementType;
  form: string;
  props: Record<string, unknown>;
}

interface Ctx {
  step: PaneName;
  size: Size;
  corners: Corners;
  colors: SurfaceColors;
  measure: Measure;
  padX: number;
  padY: number;
  /** Offset of the content centre away from a rounded edge. */
  shift: number;
  /** Touch targets collected while drawing. */
  hits: Hit[];
  /**
   * Texts that are time values this moment (`ResolvedWidget.times`), longest first. They are
   * measured in their widest form, so a ticking time keeps its size and its cut.
   */
  times: string[];
}

/**
 * A touch target in pane coordinates: touching it reports `event` with `value` for the element
 * `key` (a Choice button, a Toggle). The device hit-tests the same rectangles.
 */
export interface Hit {
  key: string;
  event: "choose" | "toggle";
  value: string | boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function normalizeCorners(c: number | Corners | undefined): Corners {
  if (c === undefined) return { tl: 0, tr: 0, br: 0, bl: 0 };
  if (typeof c === "number") return { tl: c, tr: c, br: c, bl: c };
  return c;
}

export function widgetSurface(widget: WidgetSpec): SurfaceName {
  const root = widget.elements[widget.root];
  const props = (root?.props ?? {}) as { status?: Status; surface?: SurfaceName };
  return props.surface ?? statusSurface(props.status ?? "calm");
}

export function layoutWidget(
  widget: WidgetSpec & { times?: string[] },
  size: Size,
  opts: LayoutOptions,
): Layout {
  const step = opts.step ?? stepFor(size);
  const surface = opts.surface ?? widgetSurface(widget);
  const colors = surfaceColors(surface);
  const corners = normalizeCorners(opts.corners);
  const top = corners.tl > 0 || corners.tr > 0;
  const bottom = corners.bl > 0 || corners.br > 0;
  const cornerShift = metric("Pane", "cornerShift") / 2;
  const ctx: Ctx = {
    step,
    size,
    corners,
    colors,
    measure: opts.measure,
    padX: P.padding.x,
    // Padding follows the pane's real size, also when a catalog page forces a step.
    padY: metric("Pane", "paddingY", stepFor(size)),
    shift: top && !bottom ? cornerShift : bottom && !top ? -cornerShift : 0,
    hits: [],
    times: [...new Set(widget.times ?? [])].sort((a, b) => b.length - a.length),
  };

  const root = widget.elements[widget.root];
  const els: El[] = [];
  const children = root?.type === "Widget" ? root.children : [];
  for (const key of children) {
    const el = widget.elements[key];
    if (!el || el.type === "Widget") continue;
    const form = formAt(el.type, step);
    if (form === null) continue;
    els.push({ key, type: el.type, form, props: el.props as Record<string, unknown> });
  }

  const narrow = size.w < size.h && size.w <= P.narrow.maxWidth;
  const has = (t: ElementType) => els.some((e) => e.type === t);
  let result: { arrangement: Arrangement; shown: El[]; draws: Draw[] };
  if (narrow) result = layoutNarrow(ctx, els);
  else if (step === "full" && has("Celebrate")) result = layoutCelebrate(ctx, els);
  else if (step === "full" && has("ScanCode")) result = layoutScan(ctx, els);
  else if (step === "full" || step === "half") result = layoutColumn(ctx, els);
  else result = layoutRow(ctx, els);

  const draws = result.draws;
  // The edge gauge draws on top of any arrangement, following the pane's corners.
  const gauge = result.shown.find((e) => e.type === "EdgeGauge");
  if (gauge) {
    draws.push({
      kind: "gauge",
      key: gauge.key,
      value: num(gauge.props.value),
      stroke: metric("EdgeGauge", "stroke"),
      radius: Math.max(corners.tl, corners.tr, corners.br, corners.bl),
      track: colors.track,
      fill: colors.accent,
    });
  }
  return {
    step,
    arrangement: result.arrangement,
    surface,
    colors,
    shown: result.shown.map(({ key, type, form }) => ({ key, type, form })),
    draws: uniqueKeys(draws),
    hits: ctx.hits,
  };
}

/**
 * Tags draws with the element they belong to: a draw's own part key (`body`, `fill`) becomes
 * `<element>/<part>`, a draw without one gets the element's key. Mutates and returns `draws`.
 */
function own(key: string, draws: Draw[]): Draw[] {
  for (const d of draws) d.key = d.key ? `${key}/${d.key}` : key;
  return draws;
}

/** Every draw has a key and no two share one (a repeat gets `#2`, `#3` in draw order). */
function uniqueKeys(draws: Draw[]): Draw[] {
  const seen = new Map<string, number>();
  for (const d of draws) {
    const k = d.key ?? d.kind;
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    d.key = n === 1 ? k : `${k}#${n}`;
  }
  return draws;
}

// ---------------------------------------------------------------------------------------------
// Text helpers

const str = (v: unknown): string => (v === undefined || v === null ? "" : String(v));
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v) || 0);

function run(name: TypeName, size: number, color: string, text: string): Run {
  const t = typeSpec(name);
  return {
    text: t.uppercase ? text.toUpperCase() : text,
    size,
    weight: t.weight,
    letterSpacing: t.letterSpacing,
    color,
  };
}

function width(ctx: Ctx, r: Run): number {
  return ctx.measure(widest(ctx, r), r.size, r.weight, r.letterSpacing);
}

/** The digit with the largest advance in this run's style (proportional figures differ). */
function widestDigit(ctx: Ctx, r: Run): string {
  let best = "0";
  let bestW = -1;
  for (const d of "0123456789") {
    const w = ctx.measure(d, r.size, r.weight, r.letterSpacing);
    if (w > bestW) [best, bestW] = [d, w];
  }
  return best;
}

/**
 * The text as it is measured: every time value in it (see `Ctx.times`) in its widest form, its
 * shape (`timeShape`) with every digit place at the widest digit. Everything that measures goes
 * through here, so a time decides the value's size, a cut or a drop once per shape, not per tick.
 */
function widest(ctx: Ctx, r: Run): string {
  let text = r.text;
  if (!ctx.times.length) return text;
  let digit: string | undefined;
  for (const t of ctx.times) {
    if (!text.includes(t)) continue;
    digit ??= widestDigit(ctx, r);
    text = text.split(t).join(timeShape(t).replace(/#/g, digit));
  }
  return text;
}

/** The time value a text ends with, or undefined. */
function trailingTime(ctx: Ctx, text: string): string | undefined {
  return ctx.times.find((t) => text.endsWith(t));
}

function lineHeight(name: TypeName, size: number): number {
  return Math.round(size * typeSpec(name).lineHeight);
}

/**
 * Greedy word wrap; null when a word is wider than the line or it needs more lines. A time value
 * is one word (`3m 30s` never breaks).
 */
function wrap(ctx: Ctx, proto: Run, maxW: number, maxLines: number): string[] | null {
  const NBSP = "\u00a0";
  let joined = proto.text;
  for (const t of ctx.times) joined = joined.split(t).join(t.replace(/ /g, NBSP));
  const words = joined
    .split(/[ \t\n]+/)
    .filter(Boolean)
    .map((w) => w.replace(/\u00a0/g, " "));
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (width(ctx, { ...proto, text: next }) <= maxW) {
      line = next;
      continue;
    }
    if (!line) return null;
    lines.push(line);
    line = word;
    if (width(ctx, { ...proto, text: word }) > maxW) return null;
  }
  if (line) lines.push(line);
  return lines.length <= maxLines ? lines : null;
}

/**
 * Shorten a text with an ellipsis until it fits. A time value at the end stays whole and the
 * text before it is cut ("Bash · git pu… · 3m 30s"), as long as some of that text still shows;
 * else the whole text is cut from the end.
 */
function fit(ctx: Ctx, r: Run, maxW: number): Run {
  if (width(ctx, r) <= maxW) return r;
  const time = trailingTime(ctx, r.text);
  if (time && r.text.length > time.length) {
    const before = r.text.slice(0, -time.length);
    const sep = before.endsWith(" · ") ? " · " : before.endsWith(" ") ? " " : "";
    const tail = `${sep}${time}`;
    let t = r.text.slice(0, -tail.length);
    const cut = (head: string) => ({ ...r, text: `${head.trimEnd()}…${tail}` });
    while (t.length > 1 && width(ctx, cut(t)) > maxW) t = t.slice(0, -1);
    if (t.length > 1 || width(ctx, cut(t)) <= maxW) return cut(t);
  }
  let t = r.text;
  while (t.length > 1 && width(ctx, { ...r, text: `${t}…` }) > maxW) t = t.slice(0, -1);
  return { ...r, text: `${t.trimEnd()}…` };
}

function textDraw(
  x: number,
  y: number,
  w: number,
  lh: number,
  lines: Run[][],
  align: TextDraw["align"] = "left",
): TextDraw {
  return { kind: "text", x, y, w, align, lineHeight: lh, lines };
}

/** The unit's run: a word unit rides smaller, a symbol (°, %) at the value's size. */
function unitRun(ctx: Ctx, unit: El, valueSize: number, inRow: boolean): Run {
  const text = str(unit.props.text);
  const symbol = !/[a-z]/i.test(text);
  const ratio = metric("Unit", "maxRatio");
  const sizes = typeSizes("unit", ctx.step);
  const size =
    symbol || inRow || sizes.length === 0
      ? valueSize
      : (sizes.find((s) => s <= valueSize * ratio) ?? sizes.at(-1) ?? valueSize);
  const color = inRow ? ctx.colors.text : ctx.colors.accent;
  return run("unit", size, color, symbol ? text : ` ${text}`);
}

// ---------------------------------------------------------------------------------------------
// Glyph helpers

function shrimpDraw(state: string, x: number, y: number, size: number, c: SurfaceColors): Draw[] {
  const s = glyphs.shrimpStates[state] ?? glyphs.shrimpStates.idle!;
  const body = c[s.body as keyof SurfaceColors] ?? c.text;
  return [
    { kind: "glyph", key: "body", glyph: "shrimp", x, y, w: size, h: size, colors: { body } },
    {
      kind: "glyph",
      key: s.eye,
      glyph: s.eye,
      x,
      y,
      w: size,
      h: size,
      colors: { eye: c.background },
    },
  ];
}

function discDraw(mark: string, x: number, y: number, size: number, c: SurfaceColors): Draw[] {
  const check = mark === "check";
  return [
    {
      kind: "glyph",
      key: "disc",
      glyph: "disc",
      x,
      y,
      w: size,
      h: size,
      colors: { disc: check ? c.text : c.accent },
    },
    {
      kind: "glyph",
      key: check ? "discCheck" : "discCross",
      glyph: check ? "discCheck" : "discCross",
      x,
      y,
      w: size,
      h: size,
      colors: { mark: c.background },
    },
  ];
}

function markDraw(mark: string, x: number, y: number, size: number, c: SurfaceColors): Draw {
  const check = mark === "check";
  return {
    kind: "glyph",
    key: check ? "markCheck" : "markCross",
    glyph: check ? "markCheck" : "markCross",
    x,
    y,
    w: size,
    h: size,
    colors: { mark: check ? c.text : c.accent },
  };
}

function phoneDraw(x: number, y: number, size: number, color: string): Draw {
  return {
    kind: "glyph",
    key: "phone",
    glyph: "phone",
    x,
    y,
    w: size,
    h: size,
    colors: { phone: color },
  };
}

function stepsDraw(ctx: Ctx, el: El, x: number, y: number, w: number, h: number): Draw[] {
  const count = num(el.props.count);
  const done = num(el.props.done);
  const c = ctx.colors;
  const gap = metric("Steps", "gap");
  const allDone = done >= count;
  const check = allDone && h >= metric("Steps", "height", "full") ? metric("Steps", "check") : 0;
  const segW = (w - (check ? check + gap : 0) - gap * (count - 1)) / count;
  const rowH = Math.max(h, check);
  const out: Draw[] = [];
  for (let i = 0; i < count; i++) {
    const fill = i < done ? c.fill : i === done ? c.accent : c.track;
    out.push({
      kind: "rect",
      key: `segment${i}`,
      x: x + i * (segW + gap),
      y: y + (rowH - h) / 2,
      w: segW,
      h,
      r: h / 2,
      fill,
    });
  }
  if (check) {
    const cx = x + count * (segW + gap);
    out.push(
      {
        kind: "glyph",
        key: "disc",
        glyph: "disc",
        x: cx,
        y,
        w: check,
        h: check,
        colors: { disc: c.fill },
      },
      {
        kind: "glyph",
        key: "discCheck",
        glyph: "discCheck",
        x: cx,
        y,
        w: check,
        h: check,
        colors: { mark: c.background },
      },
    );
  }
  return out;
}

function barDraw(ctx: Ctx, value: number, x: number, y: number, w: number, h: number): Draw[] {
  const v = Math.min(1, Math.max(0, value));
  const out: Draw[] = [
    { kind: "rect", key: "track", x, y, w, h, r: h / 2, fill: ctx.colors.track },
  ];
  if (v > 0)
    out.push({
      kind: "rect",
      key: "fill",
      x,
      y,
      w: Math.max(h, w * v),
      h,
      r: h / 2,
      fill: ctx.colors.fill,
    });
  return out;
}

/**
 * The bar as the pane's bottom edge. It runs along the straight part of the bottom edge,
 * between the corner radii, so a rounded corner never clips it.
 */
function edgeDraw(ctx: Ctx, value: number): Draw {
  const h = metric("Bar", "height", ctx.step);
  const { bl, br } = ctx.corners;
  const v = Math.min(1, Math.max(0, value));
  const w = (ctx.size.w - bl - br) * v;
  return { kind: "rect", key: "edge", x: bl, y: ctx.size.h - h, w, h, r: 0, fill: ctx.colors.fill };
}

// ---------------------------------------------------------------------------------------------
// Column: full and half. Elements stack top to bottom in an order set by their type.

interface Block {
  h: number;
  above: number;
  below: number;
  render: (y: number) => Draw[];
}

/** Visual order of the column, by type. Keep-order decides who stays, not where. */
const COLUMN_ORDER: ElementType[] = [
  "Steps",
  "Result",
  "Handoff",
  "Shrimp",
  "Label",
  "ShortCode",
  "Value",
  "Unit",
  "Bar",
  "Detail",
  "List",
  "Trend",
  "Toggle",
  "Choice",
  "PhoneOption",
];

function layoutColumn(ctx: Ctx, all: El[]) {
  const cap = metricAt("Pane", "maxElements", ctx.step) ?? all.length;
  const isValue = (e: El) => e.type === "Value";
  let set = all.slice();
  // Keep-order: past the cap, drop from the back (the value never drops).
  while (set.length > cap) {
    const i = set.findLastIndex((e) => !isValue(e));
    if (i < 0) break;
    set.splice(i, 1);
  }
  const budget = ctx.size.h - 2 * ctx.padY;
  const valueSizes = typeSizes("value", ctx.step);
  // A value of a word or two ("Needs you") takes a smaller size on one line before it wraps;
  // wrapping is for questions and sentences.
  const valueEl = set.find(isValue);
  const words = valueEl ? str(valueEl.props.text).split(/\s+/).filter(Boolean).length : 0;
  const passes = words > 1 && words <= metric("Value", "oneLineWords") ? [1, 0] : [0];
  for (;;) {
    const discSizes = discCandidates(ctx, set);
    const sizes = set.some(isValue) ? valueSizes : [0];
    for (const lines of passes) {
      for (const vs of sizes) {
        for (const ds of discSizes) {
          const blocks = columnBlocks(ctx, set, vs, ds, false, lines);
          if (blocks && total(blocks) <= budget) return placeColumn(ctx, set, blocks);
        }
      }
    }
    const i = set.findLastIndex((e) => !isValue(e));
    if (i < 0) break;
    set.splice(i, 1);
  }
  // Nothing fits (a tiny in-between pane): the value alone at the smallest size, clipped.
  const last = set.filter(isValue);
  const blocks = columnBlocks(ctx, last, valueSizes.at(-1) ?? 14, 0, true) ?? [];
  return placeColumn(ctx, last, blocks);
}

function discCandidates(ctx: Ctx, set: El[]): number[] {
  if (!set.some((e) => e.type === "Result" && e.form === "disc")) return [0];
  const main = metric("Result", "disc", ctx.step);
  return ctx.step === "full" ? [main, metric("Result", "discSmall")] : [main];
}

function total(blocks: Block[]): number {
  let t = 0;
  blocks.forEach((b, i) => {
    t += b.h;
    if (i > 0) t += Math.max(blocks[i - 1]!.below, b.above);
  });
  return t;
}

function placeColumn(ctx: Ctx, set: El[], blocks: Block[]) {
  const h = total(blocks);
  let y = (ctx.size.h - h) / 2 + ctx.shift;
  const draws: Draw[] = [];
  blocks.forEach((b, i) => {
    if (i > 0) y += Math.max(blocks[i - 1]!.below, b.above);
    draws.push(...b.render(y));
    y += b.h;
  });
  const order = (e: El) => COLUMN_ORDER.indexOf(e.type);
  return {
    arrangement: "column" as const,
    shown: set.slice().sort((a, b) => order(a) - order(b)),
    draws,
  };
}

/**
 * The column's blocks with the value at size `vs` (and a result disc at `ds`); null when it
 * doesn't fit that way. `lines` caps the value's lines (0: as many as the step allows).
 */
function columnBlocks(
  ctx: Ctx,
  set: El[],
  vs: number,
  ds: number,
  force = false,
  lines = 0,
): Block[] | null {
  const { step, colors: c, padX } = ctx;
  const full = step === "full";
  const contentW = ctx.size.w - 2 * padX;
  const x = padX;
  const find = (t: ElementType) => set.find((e) => e.type === t);
  const value = find("Value");
  const unit = value ? find("Unit") : undefined;
  const label = find("Label");
  const list = find("List");
  const steps = find("Steps");
  const result = find("Result");
  const shrimp = find("Shrimp");
  const handoff = find("Handoff");
  const shortCode = find("ShortCode");
  const bar = find("Bar");
  const trend = find("Trend");
  const toggle = find("Toggle");
  const choice = find("Choice") ?? find("PhoneOption");
  const details = set.filter((e) => e.type === "Detail");

  const discInline = !!result && result.form === "disc" && !full;
  const resultRow = !!result && result.form === "disc" && full;
  const listOverline = !!list && !!label;
  const gapSide = metric("Shrimp", "gapSide");

  // The value: largest size whose words fit in the lines this step allows, in `textW`.
  const valueOf = (textW: number): { lines: Run[][]; lh: number } | null => {
    if (!value || listOverline) return { lines: [], lh: 0 };
    const valueW = textW - (discInline ? ds + metric("Result", "inlineGap") : 0);
    const proto = run("value", vs, c.text, str(value.props.text));
    const uRun = unit ? unitRun(ctx, unit, vs, false) : undefined;
    const maxLines = force ? 1 : lines || metric("Value", "maxLines", step);
    let wrapped = wrap(ctx, proto, valueW, maxLines);
    if (!wrapped && force) wrapped = [proto.text];
    if (!wrapped) return null;
    if (uRun && wrapped.length === 1) {
      const w = width(ctx, { ...proto, text: wrapped[0]! }) + width(ctx, uRun);
      if (w > valueW && !force) return null;
      return { lines: [[{ ...proto, text: wrapped[0]! }, uRun]], lh: lineHeight("value", vs) };
    }
    return { lines: wrapped.map((l) => [{ ...proto, text: l }]), lh: lineHeight("value", vs) };
  };

  // The shrimp at half sits beside the text, never taking width the label (earlier in
  // keep-order) needs: beside label and value when the label fits next to it (R3Ladder's
  // half), else beside the value alone, as large as the value's lines allow (its size at this
  // step or a smaller one's), else it doesn't fit this way.
  const labelSize = typeSizes("label", step)[0] ?? 15;
  const labelW = label ? width(ctx, run("label", labelSize, c.dim, str(label.props.text))) : 0;
  let shrimpSize = shrimp ? metric("Shrimp", "size", step) : 0;
  let shrimpBy: "none" | "text" | "value" = shrimp && !full ? "text" : "none";
  let textW = contentW - (shrimpBy === "text" ? shrimpSize + gapSide : 0);
  let valueW = textW;
  let v: { lines: Run[][]; lh: number } | null;
  if (shrimpBy === "text" && labelW > textW) {
    shrimpBy = "value";
    textW = contentW;
    const fallbacks = STEPS.slice(STEPS.findIndex((s) => s.name === step))
      .map((s) => metricAt("Shrimp", "size", s.name))
      .filter((n): n is number => n !== undefined);
    v = null;
    for (const size of fallbacks) {
      const got = valueOf(contentW - size - gapSide);
      if (got && got.lines.length && got.lines.length * got.lh >= size) {
        shrimpSize = size;
        valueW = contentW - size - gapSide;
        v = got;
        break;
      }
    }
    if (!v) return null;
  } else v = valueOf(valueW);
  if (!v) return null;
  const valueLines = v.lines;
  const valueLH = v.lh;

  const overline =
    !!label && (!!list || !!steps || !!shortCode || valueLines.length > 1 || resultRow);
  const blocks: Block[] = [];

  if (steps) {
    const h = metric("Steps", "height", step);
    const check = steps.props.done !== undefined && num(steps.props.done) >= num(steps.props.count);
    const rowH = check ? Math.max(h, metric("Steps", "check")) : h;
    blocks.push({
      h: rowH,
      above: 0,
      below: metric("Steps", "gapBelow"),
      render: (y) => own(steps.key, stepsDraw(ctx, steps, x, y, contentW, h)),
    });
  }

  const overlineSize = typeSizes("overline", step)[0] ?? 12;
  const overlineRun = (text: string) => run("overline", overlineSize, c.dim, text);

  if (resultRow && result) {
    blocks.push({
      h: ds,
      above: 0,
      below: metric("Result", "gapBelow"),
      render: (y) => {
        const out = own(result.key, discDraw(str(result.props.mark), x, y, ds, c));
        if (label && overline) {
          const lh = lineHeight("overline", overlineSize);
          const lx = x + ds + metric("Result", "inlineGap");
          const r = fit(ctx, overlineRun(str(label.props.text)), contentW - (lx - x));
          out.push(
            ...own(label.key, [textDraw(lx, y + (ds - lh) / 2, contentW - (lx - x), lh, [[r]])]),
          );
        }
        return out;
      },
    });
  }

  if (handoff) {
    const gw = metric("Handoff", "glyphWidth");
    const gh = metric("Handoff", "glyphHeight");
    blocks.push({
      h: gh,
      above: 0,
      below: metric("Handoff", "gapBelow"),
      render: (y) => [
        {
          kind: "glyph",
          key: handoff.key,
          glyph: "handoff",
          x,
          y,
          w: gw,
          h: gh,
          colors: { device: c.muted, phone: c.accent },
        },
      ],
    });
  }

  // A disc without a value to sit before: it stands on its own.
  if (discInline && result && !valueLines.length) {
    blocks.push({
      h: ds,
      above: 0,
      below: metric("Result", "gapBelow"),
      render: (y) => own(result.key, discDraw(str(result.props.mark), x, y, ds, c)),
    });
  }

  if (shrimp && shrimpBy === "none") {
    blocks.push({
      h: shrimpSize,
      above: 0,
      below: metric("Shrimp", "gapBelow"),
      render: (y) => own(shrimp.key, shrimpDraw(str(shrimp.props.state), x, y, shrimpSize, c)),
    });
  }

  // Label (or overline) and value; with the shrimp beside them at half.
  const labelText = label ? str(label.props.text) : "";
  let labelBlock: { h: number; run: Run; lh: number } | undefined;
  if (label && !(resultRow && overline)) {
    if (overline) {
      const text = listOverline && value ? `${labelText} · ${str(value.props.text)}` : labelText;
      labelBlock = {
        h: lineHeight("overline", overlineSize),
        lh: lineHeight("overline", overlineSize),
        run: fit(ctx, overlineRun(text), textW),
      };
    } else {
      const size = typeSizes("label", step)[0] ?? 15;
      let r = run("label", size, c.dim, labelText);
      const short = str(label.props.short);
      if (short && width(ctx, r) > textW) r = { ...r, text: short };
      labelBlock = {
        h: lineHeight("label", size),
        lh: lineHeight("label", size),
        run: fit(ctx, r, textW),
      };
    }
  }

  const valueBlockH = valueLines.length
    ? Math.max(valueLines.length * valueLH, discInline ? ds : 0)
    : 0;
  const renderValue = (y: number): Draw[] => {
    if (!valueLines.length) return [];
    const out: Draw[] = [];
    let vx = x;
    if (discInline && result) {
      out.push(
        ...own(result.key, discDraw(str(result.props.mark), x, y + (valueBlockH - ds) / 2, ds, c)),
      );
      vx += ds + metric("Result", "inlineGap");
    }
    const vy = y + (valueBlockH - valueLines.length * valueLH) / 2;
    out.push(...own(value!.key, [textDraw(vx, vy, valueW - (vx - x), valueLH, valueLines)]));
    return out;
  };

  if (shrimpBy !== "none" && shrimp) {
    const lb = labelBlock;
    const textH = (lb?.h ?? 0) + valueBlockH;
    const h = Math.max(textH, shrimpSize);
    // Beside the text: centred on label and value. Beside the value: centred on its lines.
    const sy = (y: number) =>
      shrimpBy === "text"
        ? y + (h - shrimpSize) / 2
        : y + (h - textH) / 2 + (lb?.h ?? 0) + (valueBlockH - shrimpSize) / 2;
    blocks.push({
      h,
      above: 0,
      below: 0,
      render: (y) => {
        const ty = y + (h - textH) / 2;
        const out: Draw[] = [];
        if (lb && label) out.push(...own(label.key, [textDraw(x, ty, textW, lb.lh, [[lb.run]])]));
        out.push(...renderValue(ty + (lb?.h ?? 0)));
        out.push(
          ...own(
            shrimp.key,
            shrimpDraw(str(shrimp.props.state), x + contentW - shrimpSize, sy(y), shrimpSize, c),
          ),
        );
        return out;
      },
    });
  } else {
    if (labelBlock && label) {
      const lb = labelBlock;
      blocks.push({
        h: lb.h,
        above: metric("Label", "gapAbove"),
        below: overline ? metric("Overline", "gapBelow") : 0,
        render: (y) => own(label.key, [textDraw(x, y, textW, lb.lh, [[lb.run]])]),
      });
    }
    if (shortCode) {
      const sizes = typeSizes("shortCode", step);
      const code = str(shortCode.props.code);
      const size =
        sizes.find((s) => width(ctx, run("shortCode", s, c.text, code)) <= contentW) ??
        sizes.at(-1) ??
        28;
      const lh = lineHeight("shortCode", size);
      blocks.push({
        h: lh,
        above: 0,
        below: 0,
        render: (y) =>
          own(shortCode.key, [
            textDraw(x, y, contentW, lh, [[run("shortCode", size, c.text, code)]]),
          ]),
      });
    }
    if (valueLines.length) blocks.push({ h: valueBlockH, above: 0, below: 0, render: renderValue });
  }

  if (bar) {
    const h = metric("Bar", "height", step);
    const w = value ? Math.min(contentW, metric("Bar", "fullWidth")) : contentW;
    blocks.push({
      h,
      above: metric("Bar", "gapAbove", step),
      below: metric("Bar", "gapBelow"),
      render: (y) => own(bar.key, barDraw(ctx, num(bar.props.value), x, y, w, h)),
    });
  }

  for (const d of details) {
    const size = typeSizes("detail", step)[0] ?? 15;
    const lh = lineHeight("detail", size);
    const r = fit(ctx, run("detail", size, c.dim, str(d.props.text)), contentW);
    blocks.push({
      h: lh,
      above: metric("Detail", "gapAbove"),
      below: 0,
      render: (y) => own(d.key, [textDraw(x, y, contentW, lh, [[r]])]),
    });
  }

  if (list) {
    const rows = (list.props.rows ?? []) as { text: string; state: string }[];
    const n = metric("List", "rows", step);
    const cur = Math.max(
      0,
      rows.findIndex((r) => r.state !== "done"),
    );
    const start = Math.max(0, Math.min(cur, rows.length - n));
    const shownRows = rows.slice(start, start + n);
    const size = typeSizes("listRow", step)[0] ?? 20;
    const lh = lineHeight("listRow", size);
    const gap = metric("List", "rowGap", step);
    const h = shownRows.length * lh + (shownRows.length - 1) * gap;
    blocks.push({
      h,
      above: overline ? gap : metric("List", "gapAbove", step),
      below: 0,
      render: (y) =>
        own(
          list.key,
          shownRows.flatMap((row, i) =>
            listRowDraw(ctx, row, x, y + i * (lh + gap), contentW, size),
          ),
        ),
    });
  }

  if (trend) {
    const h = metric("Trend", "height");
    blocks.push({
      h,
      above: metric("Trend", "gapAbove"),
      below: 0,
      render: (y) => own(trend.key, trendDraw(ctx, trend, x, y, contentW, h)),
    });
  }

  if (toggle) {
    const h = metric("Toggle", "height");
    blocks.push({
      h,
      above: metric("Toggle", "gapAbove"),
      below: 0,
      render: (y) => {
        const on = !!toggle.props.on;
        const w = metric("Toggle", "width");
        ctx.hits.push({ key: toggle.key, event: "toggle", value: !on, x, y, w, h });
        return own(toggle.key, toggleDraw(ctx, on, x, y));
      },
    });
  }

  if (choice) {
    const h = metric("Choice", "height");
    blocks.push({
      h,
      above: metric("Choice", "gapAbove", step),
      below: 0,
      render: (y) => own(choice.key, choiceDraw(ctx, choice, x, y, contentW, h)),
    });
  }

  return blocks;
}

function listRowDraw(
  ctx: Ctx,
  row: { text: string; state: string },
  x: number,
  y: number,
  w: number,
  size: number,
): Draw[] {
  const c = ctx.colors;
  const dot = metric("List", "dot");
  const ring = metric("List", "ring");
  const lh = lineHeight("listRow", size);
  const dy = y + (lh - dot) / 2;
  const done = row.state === "done";
  const part = `row:${row.text}`;
  const out: Draw[] = [
    done
      ? { kind: "rect", key: `${part}/dot`, x, y: dy, w: dot, h: dot, r: dot / 2, fill: c.dim }
      : {
          kind: "rect",
          key: `${part}/dot`,
          x,
          y: dy,
          w: dot,
          h: dot,
          r: dot / 2,
          stroke: row.state === "current" ? c.accent : c.muted,
          strokeWidth: ring,
        },
  ];
  const tx = x + dot + metric("List", "dotGap");
  const r = fit(ctx, run("listRow", size, done ? c.dim : c.text, row.text), w - (tx - x));
  out.push({ ...textDraw(tx, y, w - (tx - x), lh, [[r]]), key: `${part}/text` });
  return out;
}

function listRowWidth(ctx: Ctx, text: string, size: number): number {
  return (
    metric("List", "dot") + metric("List", "dotGap") + width(ctx, run("listRow", size, "", text))
  );
}

function trendDraw(ctx: Ctx, el: El, x: number, y: number, w: number, h: number): Draw[] {
  const c = ctx.colors;
  const values = (el.props.values ?? []) as number[];
  const hi = el.props.highlight as number | undefined;
  const gap = metric("Trend", "gap");
  const bw = (w - gap * (values.length - 1)) / values.length;
  const max = Math.max(...values, 1e-9);
  const min = Math.min(0, ...values);
  return values.map((v, i) => {
    const bh = Math.max(2, ((v - min) / (max - min)) * h);
    const fill = i === hi ? c.accent : i === values.length - 1 ? c.fill : c.dim;
    return {
      kind: "rect",
      key: `bar${i}`,
      x: x + i * (bw + gap),
      y: y + h - bh,
      w: bw,
      h: bh,
      r: 0,
      fill,
    };
  });
}

function toggleDraw(ctx: Ctx, on: boolean, x: number, y: number): Draw[] {
  const c = ctx.colors;
  const w = metric("Toggle", "width");
  const h = metric("Toggle", "height");
  const knob = metric("Toggle", "knob");
  const inset = metric("Toggle", "inset");
  return [
    { kind: "rect", key: "track", x, y, w, h, r: h / 2, fill: on ? c.accent : c.track },
    {
      kind: "rect",
      key: "knob",
      x: on ? x + w - inset - knob : x + inset,
      y: y + inset,
      w: knob,
      h: knob,
      r: knob / 2,
      fill: on ? c.background : c.dim,
    },
  ];
}

/**
 * The two buttons. Answered (`chosen`, a draw-only prop: `render/answered.ts`), the chosen one is
 * drawn confirmed, filled with a check before its label, the other one dimmed, and neither
 * takes touches any more: the "got it" while the OS holds the widget a moment before it goes.
 */
function choiceDraw(ctx: Ctx, el: El, x: number, y: number, w: number, h: number): Draw[] {
  const c = ctx.colors;
  const options = (el.props.options ?? []) as { label: string; value: string; phone?: boolean }[];
  const phoneIndex = options.findIndex((o) => o.phone);
  const chosen = typeof el.props.chosen === "string" ? el.props.chosen : undefined;
  const chosenIndex = chosen === undefined ? -1 : options.findIndex((o) => o.value === chosen);
  const answered = chosenIndex >= 0;
  const primary = answered
    ? chosenIndex
    : phoneIndex >= 0
      ? phoneIndex
      : num(el.props.primary ?? 1);
  const gap = metric("Choice", "gap");
  const border = metric("Choice", "border");
  const bw = (w - gap) / 2;
  const size = typeSizes("button", ctx.step)[0] ?? 17;
  const lh = lineHeight("button", size);
  const icon = metric("Choice", "icon");
  const ig = metric("Choice", "iconGap");
  const out: Draw[] = [];
  options.forEach((o, i) => {
    const bx = x + i * (bw + gap);
    const isPrimary = i === primary;
    const dimmed = answered && !isPrimary;
    if (!answered)
      ctx.hits.push({ key: el.key, event: "choose", value: o.value, x: bx, y, w: bw, h });
    out.push({
      kind: "rect",
      key: `option${i}/button`,
      x: bx,
      y,
      w: bw,
      h,
      r: h / 2,
      fill: isPrimary ? c.accent : undefined,
      stroke: isPrimary ? c.accent : dimmed ? c.dim : c.text,
      strokeWidth: border,
    });
    const color = isPrimary ? c.background : dimmed ? c.dim : c.text;
    const r = run("button", size, color, o.label);
    const mark = answered && isPrimary ? "check" : o.phone ? "phone" : undefined;
    if (mark) {
      const tw = width(ctx, r);
      const gx = bx + (bw - (icon + ig + tw)) / 2;
      const gy = y + (h - icon) / 2;
      out.push(
        mark === "phone"
          ? { ...phoneDraw(gx, gy, icon, color), key: `option${i}/phone` }
          : {
              kind: "glyph",
              key: `option${i}/check`,
              glyph: "markCheck",
              x: gx,
              y: gy,
              w: icon,
              h: icon,
              colors: { mark: color },
            },
      );
      out.push({
        ...textDraw(gx + icon + ig, y + (h - lh) / 2, tw + 1, lh, [[r]]),
        key: `option${i}/text`,
      });
    } else
      out.push({
        ...textDraw(bx, y + (h - lh) / 2, bw, lh, [[r]], "center"),
        key: `option${i}/text`,
      });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Row: third, quarter and strip. One line: [shrimp] [label or next list row] ... [mark] value.

function layoutRow(ctx: Ctx, all: El[]) {
  const { step, colors: c, padX } = ctx;
  const W = ctx.size.w - 2 * padX;
  const find = (t: ElementType) => all.find((e) => e.type === t);
  const value = find("Value");
  const unit = value ? find("Unit") : undefined;
  const toggle = find("Toggle");
  const result = find("Result");
  const handoff = find("Handoff");
  const bar = find("Bar");
  const steps = find("Steps");
  const gap = metric("Pane", "rowGap");
  const markGap = metric("Result", "markGap");

  // The right side: a mark, then the value (or the toggle's words).
  const markSize = result
    ? metric("Result", "mark")
    : handoff
      ? metric("Handoff", "phoneMark", step)
      : 0;
  const valueText = value ? str(value.props.text) : toggle ? (toggle.props.on ? "on" : "off") : "";
  const valueShort = value ? str(value.props.short) : "";
  // In a row the value may step down through the row sizes the tokens define, to the strip's:
  // the label is what tells agents apart, a word like "Working" reads at any of them.
  const sizes = [
    ...typeSizes("value", step),
    ...typeSizes("value", "strip").filter((s) => s < Math.min(...typeSizes("value", step))),
  ];

  // Left side candidates in keep-order: the first text item (label or list row) and the shrimp.
  const leftText = all.find((e) => e.type === "Label" || e.type === "List");
  const shrimp = find("Shrimp");
  const innerH = ctx.size.h - 2 * ctx.padY;
  const shrimpSize =
    shrimp && metric("Shrimp", "size", step) <= innerH ? metric("Shrimp", "size", step) : 0;

  const labelSizes = typeSizes("label", step);
  const listSize = typeSizes("listRow", step)[0] ?? 17;
  const listRows = (leftText?.type === "List" ? leftText.props.rows : []) as {
    text: string;
    state: string;
  }[];
  const nextRow = listRows.find((r) => r.state !== "done") ?? listRows.at(-1);

  interface Plan {
    valueRuns: Run[];
    vs: number;
    left?: { kind: "label"; run: Run } | { kind: "list"; size: number; w: number };
    shrimp: boolean;
    /** How well each left element shows, in keep-order (see `rank`). */
    score: number[];
  }

  const rightWidth = (runs: Run[]) =>
    runs.reduce((s, r) => s + width(ctx, r), 0) + (markSize ? markSize + markGap : 0);

  const labelRun = (size: number, short: boolean): Run | undefined => {
    if (!leftText || leftText.type !== "Label") return undefined;
    const t = short ? str(leftText.props.short) : str(leftText.props.text);
    return t ? run("label", size, c.dim, t) : undefined;
  };

  // How well a text shows: whole (its text or its short form), cut with an ellipsis but keeping
  // enough to recognise it, cut to a stub, or not at all. Plans compare these in keep-order.
  const WHOLE = 4;
  const SHORT = 3; // whole, but in the short form where the full text was preferred
  const CUT = 2;
  const STUB = 1;
  const minChars = metric("Label", "minChars");
  const cutLevel = (full: string, cut: Run) => {
    const kept = [...cut.text].length - 1;
    // The characters kept break ties inside a level: more of the label wins.
    return (kept >= Math.min(minChars, [...full].length - 1) ? CUT : STUB) + kept / 1000;
  };

  // Keep-order of the left side: the first text item (label or list row) and the shrimp.
  const leftOrder = [leftText, shrimpSize ? shrimp : undefined]
    .filter((e): e is El => !!e)
    .sort((a, b) => all.indexOf(a) - all.indexOf(b));

  const plan = (vs: number, text: string): Plan | null => {
    const valueRuns = text ? [run("value", vs, c.text, text)] : [];
    if (text && unit && value) valueRuns.push(unitRun(ctx, unit, vs, true));
    let room = W - (text ? rightWidth(valueRuns) : 0);
    if (room < 0) return null;
    let left: Plan["left"];
    let useShrimp = false;
    const score: number[] = [];
    // Keep-order decides who gets the room first, and an element only gets room while every
    // element before it shows whole: nothing later takes the place of an earlier one.
    let open = true;
    for (const e of leftOrder) {
      let level = 0;
      const avail = room - gap;
      if (open && e.type === "Shrimp") {
        // A leading shrimp may sit in the row's left padding (the glyph is round).
        const need = shrimpSize + metric("Shrimp", "gapSide") - metric("Shrimp", "rowInset");
        if (avail >= need) {
          useShrimp = true;
          room -= need;
          level = WHOLE;
        }
      } else if (open && e.type === "List" && nextRow) {
        const need = listRowWidth(ctx, nextRow.text, listSize);
        const textRoom = avail - (need - width(ctx, run("listRow", listSize, "", nextRow.text)));
        const r = fit(ctx, run("listRow", listSize, "", nextRow.text), textRoom);
        if (need <= avail) level = WHOLE;
        else if (textRoom > 0 && width(ctx, r) <= textRoom) level = cutLevel(nextRow.text, r);
        if (level) {
          const w = Math.min(need, avail);
          left = { kind: "list", size: listSize, w };
          room -= w;
        }
      } else if (open && e.type === "Label") {
        // The short text first at the strip (not for "project · branch" labels: the full text
        // is what tells them apart, its short form only stands in when it doesn't fit), else the full text if it fits, else the short;
        // a label that fits in neither form is cut with an ellipsis, never dropped for a
        // later element.
        const preferShort =
          step === "strip" && !!str(e.props.short) && !str(e.props.text).includes(" · ");
        let chosen: Run | undefined;
        // The preferred form at any size first: the full text at the smaller size beats its
        // short form at the larger.
        for (const short of preferShort ? [true, false] : [false, true]) {
          for (const size of labelSizes) {
            const r = labelRun(size, short);
            if (r && avail >= width(ctx, r)) {
              chosen = r;
              level = short === preferShort ? WHOLE : SHORT;
              break;
            }
          }
          if (chosen) break;
        }
        if (!chosen) {
          const r0 = labelRun(labelSizes[0] ?? 15, false);
          const r = r0 && avail > 0 ? fit(ctx, r0, avail) : undefined;
          if (r0 && r && width(ctx, r) <= avail) {
            chosen = r;
            level = cutLevel(r0.text, r);
          }
        }
        if (chosen) {
          left = { kind: "label", run: chosen };
          room -= width(ctx, chosen);
        }
      }
      if (level < SHORT) open = false;
      score.push(level);
    }
    return { valueRuns, vs, left, shrimp: useShrimp, score };
  };

  /** Keep-order first: the plan whose earliest differing element shows better wins. */
  const better = (a: Plan, b: Plan) => {
    for (let i = 0; i < a.score.length; i++) {
      if (a.score[i] !== b.score[i]) return a.score[i]! > b.score[i]!;
    }
    return false;
  };

  // The value shrinks before anything on the left is cut or dropped: its sizes from the
  // largest to the strip's, then its short form (at the strip the short form comes first: a
  // question becomes "asks"). Of the plans, the best in keep-order wins: the full label, then
  // its short form, then the longest cut; on a tie, the larger value.
  let best: Plan | null = null;
  const texts = step === "strip" ? [valueShort, valueText] : [valueText, valueShort];
  for (const text of texts.filter(Boolean)) {
    for (const vs of sizes) {
      const p = plan(vs, text);
      if (p && (!best || better(p, best))) best = p;
    }
  }
  if (!valueText) best = plan(0, "");
  best ??= {
    valueRuns: [fit(ctx, run("value", sizes.at(-1) ?? 14, c.text, valueShort || valueText), W)],
    vs: sizes.at(-1) ?? 14,
    shrimp: false,
    score: [],
  };

  // Vertical: the row, and below it a thin bar or the steps at a third.
  const valueLH = best.valueRuns.length ? lineHeight("value", best.vs) : 0;
  const leftLH =
    best.left?.kind === "label"
      ? lineHeight("label", best.left.run.size)
      : best.left?.kind === "list"
        ? lineHeight("listRow", best.left.size)
        : 0;
  const rowH = Math.max(valueLH, leftLH, best.shrimp ? shrimpSize : 0, markSize);
  const below = bar && bar.form === "thin" ? bar : steps ? steps : undefined;
  const belowH = below
    ? below.type === "Bar"
      ? metric("Bar", "height", step)
      : metric("Steps", "height", step)
    : 0;
  const belowGap = below ? metric("Bar", "gapAbove", step) : 0;
  const groupH = rowH + (below ? belowGap + belowH : 0);
  const y0 = (ctx.size.h - groupH) / 2 + ctx.shift;
  const cy = y0 + rowH / 2;
  const draws: Draw[] = [];
  const shown: El[] = [];

  let lx = best.shrimp ? padX - metric("Shrimp", "rowInset") : padX;
  const order = all.filter((e) => (e === shrimp && best.shrimp) || (e === leftText && best.left));
  for (const e of order) {
    if (e === shrimp) {
      draws.push(
        ...own(e.key, shrimpDraw(str(e.props.state), lx, cy - shrimpSize / 2, shrimpSize, c)),
      );
      lx += shrimpSize + metric("Shrimp", "gapSide");
    }
  }
  if (best.left?.kind === "label" && leftText) {
    const r = best.left.run;
    draws.push(
      ...own(leftText.key, [textDraw(lx, cy - leftLH / 2, width(ctx, r) + 1, leftLH, [[r]])]),
    );
  } else if (best.left?.kind === "list" && nextRow && leftText) {
    draws.push(
      ...own(
        leftText.key,
        listRowDraw(ctx, nextRow, lx, cy - leftLH / 2, best.left.w, best.left.size),
      ),
    );
  }

  const right = padX + W;
  if (best.valueRuns.length) {
    const vw = best.valueRuns.reduce((s, r) => s + width(ctx, r), 0);
    const valueKey = (value ?? toggle)?.key ?? "value";
    draws.push(
      ...own(valueKey, [
        textDraw(right - vw - 1, cy - valueLH / 2, vw + 1, valueLH, [best.valueRuns], "right"),
      ]),
    );
    if (markSize) {
      const mx = right - vw - markGap - markSize;
      if (result)
        draws.push(
          ...own(result.key, [
            markDraw(str(result.props.mark), mx, cy - markSize / 2, markSize, c),
          ]),
        );
      else if (handoff)
        draws.push(...own(handoff.key, [phoneDraw(mx, cy - markSize / 2, markSize, c.accent)]));
    }
  }

  if (below) {
    const by = y0 + rowH + belowGap;
    if (below.type === "Bar")
      draws.push(...own(below.key, barDraw(ctx, num(below.props.value), padX, by, W, belowH)));
    else draws.push(...own(below.key, stepsDraw(ctx, below, padX, by, W, belowH)));
  }
  if (bar && bar.form === "edge")
    draws.push(...own(bar.key, [edgeDraw(ctx, num(bar.props.value))]));

  for (const e of all) {
    const keep =
      (e === value && best.valueRuns.length > 0) ||
      (e === unit && best.valueRuns.length > 1) ||
      (e === toggle && !value) ||
      (e === result && markSize > 0) ||
      (e === handoff && markSize > 0 && !result) ||
      (e === shrimp && best.shrimp) ||
      (e === leftText && !!best.left) ||
      e === bar ||
      (e === steps && below === steps) ||
      e.type === "EdgeGauge";
    if (keep) shown.push(e);
  }
  return { arrangement: "row" as const, shown, draws };
}

// ---------------------------------------------------------------------------------------------
// Narrow: a column of a horizontal stack. Value over label, centred; nothing else.

function layoutNarrow(ctx: Ctx, all: El[]) {
  const c = ctx.colors;
  const value = all.find((e) => e.type === "Value");
  const unit = value ? all.find((e) => e.type === "Unit") : undefined;
  const label = all.find((e) => e.type === "Label");
  const w = ctx.size.w;
  const inner = w - 8;
  const draws: Draw[] = [];
  const shown: El[] = [];
  let vh = 0;
  let runs: Run[] = [];
  if (value) {
    const text = str(value.props.short) || str(value.props.text);
    for (const vs of P.narrow.value) {
      runs = [run("value", vs, c.text, text)];
      if (unit) runs.push(run("value", vs, c.text, str(unit.props.text)));
      if (runs.reduce((s, r) => s + width(ctx, r), 0) <= inner) break;
    }
    vh = lineHeight("value", runs[0]!.size);
    shown.push(value);
    if (unit) shown.push(unit);
  }
  let lr: Run | undefined;
  if (label) {
    const size = P.narrow.label[0] ?? 14;
    lr = fit(
      ctx,
      run("label", size, c.dim, str(label.props.short) || str(label.props.text)),
      inner,
    );
    shown.push(label);
  }
  const lh = lr ? lineHeight("label", lr.size) : 0;
  const h = vh + (lr ? P.narrow.gap + lh : 0);
  const y = (ctx.size.h - h) / 2 + ctx.shift;
  if (runs.length && value)
    draws.push(...own(value.key, [textDraw(0, y, w, vh, [runs], "center")]));
  if (lr && label)
    draws.push(...own(label.key, [textDraw(0, y + vh + P.narrow.gap, w, lh, [[lr]], "center")]));
  return { arrangement: "narrow" as const, shown, draws };
}

// ---------------------------------------------------------------------------------------------
// Celebrate: the happy shrimp with confetti, a check badge, value and detail centred below.

function layoutCelebrate(ctx: Ctx, all: El[]) {
  const c = ctx.colors;
  const { w, h } = ctx.size;
  const cel = all.find((e) => e.type === "Celebrate")!;
  const value = all.find((e) => e.type === "Value");
  const detail = all.find((e) => e.type === "Detail");
  const sx = w / P.canvas.width;
  const sy = h / P.canvas.height;
  const draws: Draw[] = [];
  const tones = [c.fill, c.accent, c.dim];
  const xs = metricList("Celebrate", "confettiX");
  const ys = metricList("Celebrate", "confettiY");
  const ss = metricList("Celebrate", "confettiSize");
  const rs = metricList("Celebrate", "confettiRotate");
  const ts = metricList("Celebrate", "confettiTone");
  xs.forEach((cx, i) => {
    const s = ss[i] ?? 8;
    draws.push({
      kind: "rect",
      key: `${cel.key}/confetti${i}`,
      x: cx * sx,
      y: (ys[i] ?? 0) * sy,
      w: s,
      h: s,
      r: 0,
      fill: tones[ts[i] ?? 0] ?? c.fill,
      rotate: rs[i] ?? 0,
    });
  });
  const hasText = !!value || !!detail;
  const full = metric("Celebrate", "shrimp");
  const size = hasText ? full * Math.min(sx, sy) : Math.min(full, h - 2 * ctx.padY);
  const shrimpX = (w - size) / 2;
  const shrimpY = hasText ? metric("Celebrate", "shrimpY") * sy : (h - size) / 2;
  const rot = metric("Celebrate", "rotate");
  const s = glyphs.shrimpStates.celebrating!;
  draws.push(
    {
      kind: "glyph",
      key: `${cel.key}/body`,
      glyph: "shrimp",
      x: shrimpX,
      y: shrimpY,
      w: size,
      h: size,
      colors: { body: c[s.body as keyof SurfaceColors] },
      rotate: rot,
    },
    {
      kind: "glyph",
      key: `${cel.key}/${s.eye}`,
      glyph: s.eye,
      x: shrimpX,
      y: shrimpY,
      w: size,
      h: size,
      colors: { eye: c.background },
      rotate: rot,
    },
  );
  // The badge: a check disc ringed in the background colour, placed relative to the shrimp.
  const k = size / full;
  const badge = metric("Celebrate", "badge") * k;
  const bx = shrimpX + (metric("Celebrate", "badgeX") - metric("Celebrate", "shrimpX")) * k;
  const by = shrimpY + (metric("Celebrate", "badgeY") - metric("Celebrate", "shrimpY")) * k;
  const ring = badge * (5 / 58);
  draws.push({
    kind: "rect",
    key: `${cel.key}/badge`,
    x: bx,
    y: by,
    w: badge,
    h: badge,
    r: badge / 2,
    fill: c.background,
  });
  draws.push(...own(cel.key, discDraw("check", bx + ring, by + ring, badge - 2 * ring, c)));

  const shown: El[] = [cel];
  let ty = metric("Celebrate", "textY") * sy;
  if (value) {
    const vs = metric("Celebrate", "value");
    const lh = lineHeight("value", vs);
    const r = fit(
      ctx,
      { ...run("value", vs, c.text, str(value.props.text)), letterSpacing: -0.02 },
      w - 2 * ctx.padX,
    );
    draws.push(...own(value.key, [textDraw(0, ty, w, lh, [[r]], "center")]));
    ty += lh;
    shown.unshift(value);
  }
  if (detail) {
    const ds = metric("Celebrate", "detail");
    const lh = lineHeight("detail", ds);
    const r = fit(ctx, run("detail", ds, c.dim, str(detail.props.text)), w - 2 * ctx.padX);
    draws.push(...own(detail.key, [textDraw(0, ty, w, lh, [[r]], "center")]));
    shown.push(detail);
  }
  return { arrangement: "celebrate" as const, shown, draws };
}

// ---------------------------------------------------------------------------------------------
// Scan: a QR code, always black on white, with its caption below (or beside in a wide pane).

function layoutScan(ctx: Ctx, all: El[]) {
  const c = ctx.colors;
  const { w, h } = ctx.size;
  const code = all.find((e) => e.type === "ScanCode")!;
  const value = all.find((e) => e.type === "Value");
  const label = all.find((e) => e.type === "Label");
  const onWhite = ctx.colors.background === surfaceColors("white").background;
  const ink = onWhite ? c.text : surfaceColors("white").text;
  const paper = onWhite ? undefined : surfaceColors("white").background;
  const quiet = onWhite ? 0 : metric("ScanCode", "quiet");
  const draws: Draw[] = [];
  const shown: El[] = [code];
  const lines: { key: string; run: Run; lh: number }[] = [];
  if (value) {
    const vs = typeSizes("value", "full").at(-1) ?? 28;
    lines.push({
      key: value.key,
      run: run("value", vs, c.text, str(value.props.text)),
      lh: lineHeight("value", vs),
    });
    shown.push(value);
  }
  if (label) {
    const ls = typeSizes("label", "full")[0] ?? 16;
    const color = value ? c.dim : c.text;
    lines.push({
      key: label.key,
      run: run("label", ls, color, str(label.props.text)),
      lh: lineHeight("label", ls),
    });
    shown.push(label);
  }
  const textH = lines.reduce((s, l) => s + l.lh, 0);
  const gap = metric("ScanCode", "gapBelow");
  const wide = w > h * 1.6;
  if (wide) {
    const size = Math.min(metric("ScanCode", "size"), h - 2 * metric("Pane", "paddingY", "third"));
    const textW = Math.max(...lines.map((l) => width(ctx, l.run)), 0);
    const x0 = ctx.padX;
    draws.push({
      kind: "qr",
      key: code.key,
      x: x0,
      y: (h - size) / 2,
      size,
      data: str(code.props.data),
      color: ink,
      background: paper,
      quiet,
    });
    let y = (h - textH) / 2;
    for (const l of lines) {
      draws.push(...own(l.key, [textDraw(x0 + size + gap + 6, y, textW + 1, l.lh, [[l.run]])]));
      y += l.lh;
    }
  } else {
    const size = Math.min(
      metric("ScanCode", "size"),
      h - 2 * ctx.padY - (textH ? textH + gap : 0) + 2 * ctx.padY * 0.6,
    );
    const total = size + (textH ? gap + textH : 0);
    let y = (h - total) / 2;
    draws.push({
      kind: "qr",
      key: code.key,
      x: (w - size) / 2,
      y,
      size,
      data: str(code.props.data),
      color: ink,
      background: paper,
      quiet,
    });
    y += size + gap;
    for (const l of lines) {
      draws.push(
        ...own(l.key, [textDraw(0, y, w, l.lh, [[fit(ctx, l.run, w - 2 * ctx.padX)]], "center")]),
      );
      y += l.lh;
    }
  }
  return { arrangement: "scan" as const, shown, draws };
}
