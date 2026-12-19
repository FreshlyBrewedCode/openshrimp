import { PAGE_ROWS, ROW_HEIGHT, ROW_TOP, type Checklist } from "./checklist.ts";
import { OPENED_NAME, openedSpec } from "../sim/grid.ts";
import {
  color,
  glyphs,
  timeShape,
  type ElementType,
  type Kind,
  type Mark,
  type PaneName,
  type Status,
  type SurfaceName,
  type WidgetSpec,
} from "@openshrimp/schema";
import type { Draw, Run, TextDraw } from "./draw.ts";
import type { Measure } from "./measure.ts";
import {
  formAt,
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
 * in which form (the drop table, then the space left), how large the hero can be, and where
 * each element goes by its type. Pure: text widths come from the injected `measure`.
 *
 * Every pane says, in order (round 5, `docs/design/README.md`): the surface; the kind icon with
 * its state badge; the headline or the value; the name and the time (the byline, drawn here
 * from the root's `kind`, `mark` and `since` and the Label); the detail at full screen. The
 * drop order is the same everywhere: the detail, the seconds of the time, the time, the
 * headline steps down its sizes, the headline is cut, the name is cut. Every number is a token.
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
  /**
   * The grid's pointer (#215): the index of the item the hero shows and the bar sits under.
   * Device state, never in the spec. Default: the first item.
   */
  pointer?: number;
  /** Applied only to a negotiated checklist at rest in focus. */
  checklist?: Checklist;
}

export type Arrangement =
  | "column"
  | "row"
  | "outcome"
  | "ask"
  | "narrow"
  | "celebrate"
  | "scan"
  | "entities";

/** The forms of an ask by its room (round 5): full, an opened pane, a half, a third. */
export type AskForm = "full" | "opened" | "half" | "third";

/** A badge on the kind icon: a mark the widget set, or the question the OS adds to an ask. */
export type BadgeMark = Mark | "question";

/** An element that keeps a place, and the form it takes. */
export interface Shown {
  key: string;
  type: ElementType;
  form: string;
}

export interface Layout {
  step: PaneName;
  arrangement: Arrangement;
  /** The ask's form, when the arrangement is `ask`. */
  ask?: AskForm;
  /** The badge on the kind icon, if any. */
  badge?: BadgeMark;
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
  /** The root's props the OS draws: the kind icon, its badge, the byline's time. */
  root: { kind: Kind; badge?: BadgeMark; since?: string };
  /** Set by the ask layout. */
  askForm?: AskForm;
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

/**
 * The OS's question badge: a widget that needs you, sets no mark of its own and asks a
 * question (its Headline, or Value, ends in "?") with a Choice or PhoneOption. A reminder's
 * "Take the trash out" with Later / Done asks no question: no badge (R5bMixed).
 */
export function asksAQuestion(widget: WidgetSpec, status: Status | undefined): boolean {
  if (status !== "needs-you") return false;
  const els = Object.values(widget.elements);
  const choice = els.some((e) => e.type === "Choice" || e.type === "PhoneOption");
  const q = els.find((e) => e.type === "Headline") ?? els.find((e) => e.type === "Value");
  const text = q ? String((q.props as { text?: unknown }).text ?? "") : "";
  return choice && text.trim().endsWith("?");
}

export function widgetSurface(widget: WidgetSpec): SurfaceName {
  const root = widget.elements[widget.root];
  const props = (root?.props ?? {}) as { status?: Status; surface?: SurfaceName };
  return props.surface ?? statusSurface(props.status ?? "calm");
}

function shiftFor(corners: Corners, size: Size) {
  const top = corners.tl > 0 || corners.tr > 0;
  const bottom = corners.bl > 0 || corners.br > 0;
  // A pane rounded on one side only moves its content away from that edge. A strip moves less
  // (#94): centred between its divider and the corner's safe line at the content's edge (the
  // 46 corner is 2.9 deep 30 in), never pressed against the divider.
  const cornerShift =
    metric("Pane", stepFor(size) === "strip" ? "stripCornerShift" : "cornerShift") / 2;
  return top && !bottom ? cornerShift : bottom && !top ? -cornerShift : 0;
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
  const rootEl = widget.elements[widget.root];
  const rootProps = (rootEl?.type === "Widget" ? rootEl.props : {}) as {
    status?: Status;
    kind?: Kind;
    mark?: Mark;
    since?: unknown;
  };
  const since = typeof rootProps.since === "string" ? rootProps.since : undefined;
  const times = [...(widget.times ?? [])];
  // A ticking time keeps its widest form in its short form too (`2m 14s` and `2m`).
  if (since && times.includes(since)) times.push(...timeForms(since).slice(1));
  const ctx: Ctx = {
    step,
    size,
    corners,
    colors,
    measure: opts.measure,
    padX: P.padding.x,
    // Padding follows the pane's real size, also when a catalog page forces a step.
    padY: metric("Pane", "paddingY", stepFor(size)),
    shift: shiftFor(corners, size),
    hits: [],
    times: [...new Set(times)].sort((a, b) => b.length - a.length),
    root: {
      kind: rootProps.kind ?? "app",
      badge: rootProps.mark ?? (asksAQuestion(widget, rootProps.status) ? "question" : undefined),
      since,
    },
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
  const choice = els.find((e) => e.type === "Choice" || e.type === "PhoneOption");
  const hero = has("Headline") || has("Value");
  const grid = els.find((e) => e.type === "Entities");
  // A grid that stands for one agent where it would be the count line (#316): drawn as that agent's own
  // widget there, on the grid's surface, not "1 agent". Not the shelf (`roster`), not a column.
  const gridItems = (grid?.props.items ?? []) as EntityItem[];
  if (
    grid &&
    gridItems.length === 1 &&
    (gridCount(grid.props.count)?.n ?? 1) === 1 &&
    grid.props.roster !== true &&
    grid.form !== "roster" &&
    entityColumnCols(ctx) === undefined
  ) {
    const one = layoutWidget(openedSpec(widget, gridItems[0]!, grid.key), size, {
      ...opts,
      surface,
    });
    // Keyed and shown as the grid's element: the item's name as the grid's `name` (the core's
    // `Part::Name`), so the device and the lab pair the same draws.
    for (const d of one.draws)
      if (d.key === OPENED_NAME || d.key?.startsWith(`${OPENED_NAME}/`)) d.key = `${grid.key}/name`;
    return { ...one, shown: [{ key: grid.key, type: grid.type, form: grid.form }] };
  }
  let result: { arrangement: Arrangement; shown: El[]; draws: Draw[] };
  // The pointer: the option, else the device state the simulator draws with (`sim/grid.ts`).
  const checklist =
    opts.checklist && step === "full" && els.find((e) => e.type === "List" && e.key === "list");
  if (checklist && opts.checklist)
    result = layoutChecklist(
      ctx,
      checklist,
      els.find((e) => e.type === "Label"),
      opts.checklist,
    );
  else if (grid) result = layoutEntities(ctx, grid, opts.pointer ?? pointerProp(grid));
  else if (narrow) result = layoutNarrow(ctx, els);
  else if (step === "full" && has("Celebrate")) result = layoutCelebrate(ctx, els);
  else if (step === "full" && has("ScanCode")) result = layoutScan(ctx, els);
  else if (choice && (hero || step === "third")) result = layoutAsk(ctx, els, choice);
  else if (isOutcome(ctx, els)) result = layoutOutcome(ctx, els);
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
    ...(ctx.askForm ? { ask: ctx.askForm } : {}),
    ...(ctx.root.badge ? { badge: ctx.root.badge } : {}),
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
  const color = ctx.colors.text;
  return run("unit", size, color, symbol ? text : ` ${text}`);
}

// ---------------------------------------------------------------------------------------------
// The kind icon and its badge

/** The glyph of a kind icon at a size: the shrimp takes its heavier cut below `heavyBelow`. */
function kindGlyph(kind: Kind, size: number): string {
  if (kind === "agent") return size < metric("Icon", "heavyBelow") ? "kindAgent" : "kindAgentLarge";
  return `kind${kind[0]!.toUpperCase()}${kind.slice(1)}`;
}

const BADGE_GLYPH: Record<BadgeMark, string> = {
  check: "badgeCheck",
  cross: "badgeCross",
  warning: "badgeWarning",
  info: "badgeInfo",
  question: "badgeQuestion",
};

/**
 * The kind icon at (x, y) with its state badge at its lower right, as two draws keyed
 * `byline/icon` and `byline/badge` (the same keys at every size, so they morph). The badge
 * is ringed in the surface colour and overhangs the icon's box by `Badge.right` and
 * `Badge.below`; the large icon (the full-screen outcome) takes the large badge. With a cross
 * the icon is pale (the dim colour): it did not make it. All fills are opaque.
 */
function iconDraws(ctx: Ctx, x: number, y: number, large = false): Draw[] {
  const c = ctx.colors;
  const size = large ? metric("Icon", "large") : metric("Icon", "size");
  const mark = ctx.root.badge;
  const out: Draw[] = [
    {
      kind: "glyph",
      key: "icon",
      glyph: kindGlyph(ctx.root.kind, size),
      x,
      y,
      w: size,
      h: size,
      colors: { body: mark === "cross" ? c.dim : c.text, cut: c.background },
    },
  ];
  if (mark) {
    const b = large ? metric("Badge", "large") : metric("Badge", "size");
    const right = large ? metric("Badge", "largeRight") : metric("Badge", "right");
    const below = large ? metric("Badge", "largeBelow") : metric("Badge", "below", ctx.step);
    // The glyph is the badge's core (48) with its ring (6 a side) around it: 60 / 48.
    const ring = (b * 6) / 48;
    // The cross, and the question off the orange surface (a grid's opened item that asks,
    // #222), take the orange disc, as in the grid's roster (`byline.rs`).
    const loud = mark === "cross" || (mark === "question" && c.accent !== c.background);
    out.push({
      kind: "glyph",
      key: "badge",
      glyph: BADGE_GLYPH[mark],
      x: x + size + right - b - ring,
      y: y + size + below - b - ring,
      w: b + 2 * ring,
      h: b + 2 * ring,
      colors: {
        ring: c.background,
        badge: loud ? c.accent : c.text,
        ink: loud ? c.onAccent : c.background,
      },
    });
  }
  return own("byline", out);
}

/** The phone mark (a Handoff in a row). */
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

/** A check in a disc (all Steps done, the celebration): the check badge without its ring. */
function checkDraw(x: number, y: number, size: number, fill: string, ink: string): Draw {
  const ring = (size * 6) / 48;
  return {
    kind: "glyph",
    key: "check",
    glyph: "badgeCheck",
    x: x - ring,
    y: y - ring,
    w: size + 2 * ring,
    h: size + 2 * ring,
    colors: { ring: ink, badge: fill, ink },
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
  if (check) out.push(checkDraw(x + count * (segW + gap), y, check, c.fill, c.background));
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
// The byline: [icon + badge] name … time

/** The time's forms, longest first: `2m 14s`, then its minutes `2m`. */
function timeForms(time: string | undefined): string[] {
  if (!time) return [];
  const short = /^(\d+[a-z]+) \d+[a-z]+$/.exec(time)?.[1];
  return short ? [time, short] : [time];
}

interface BylineFit {
  name?: Run;
  time?: Run;
  /** The name had to be cut. */
  cut: boolean;
}

/**
 * Name and time beside each other in `room`: the time takes its short form, then drops, and only
 * then the name is cut (round 5's drop order). A ticking time is measured in its widest form.
 */
function fitByline(ctx: Ctx, label: El | undefined, room: number): BylineFit {
  const c = ctx.colors;
  const nameSize = typeSizes("label", ctx.step)[0] ?? 15;
  const timeSize = typeSizes("time", ctx.step)[0] ?? 14;
  const name = label ? run("label", nameSize, c.text, str(label.props.text)) : undefined;
  const nw = name ? width(ctx, name) : 0;
  const gap = metric("Byline", "timeGap");
  for (const t of timeForms(ctx.root.since)) {
    const time = run("time", timeSize, c.dim, t);
    if (nw + (name ? gap : 0) + width(ctx, time) <= room) return { name, time, cut: false };
  }
  if (!name || nw <= room) return { name, cut: false };
  return { name: fit(ctx, name, room), cut: true };
}

/** The byline at the top of a column: icon, name, time; 22 high. */
function bylineDraws(ctx: Ctx, label: El | undefined, x: number, y: number, w: number): Draw[] {
  const icon = metric("Icon", "size");
  const gap = metric("Icon", "gap");
  const h = metric("Byline", "height");
  const f = fitByline(ctx, label, w - icon - gap);
  const out = iconDraws(ctx, x, y);
  if (f.name && label) {
    const lh = lineHeight("label", f.name.size);
    out.push(
      ...own(label.key, [
        textDraw(x + icon + gap, y + (h - lh) / 2, width(ctx, f.name) + 1, lh, [[f.name]]),
      ]),
    );
  }
  if (f.time) {
    const lh = lineHeight("time", f.time.size);
    const tw = width(ctx, f.time);
    out.push({
      ...textDraw(x + w - tw - 1, y + (h - lh) / 2, tw + 1, lh, [[f.time]], "right"),
      key: "byline/time",
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The hero: a headline (it steps down its sizes and is cut last) or a value

interface Fitted {
  lines: Run[][];
  size: number;
  lh: number;
  cut: boolean;
}

/**
 * Greedy wrap into at most `maxLines`; beyond them the last line is cut with an ellipsis, and a
 * word wider than the line is cut too. Always returns lines (for the last, smallest size).
 */
function wrapCut(ctx: Ctx, proto: Run, maxW: number, maxLines: number): string[] {
  const whole = wrap(ctx, proto, maxW, maxLines);
  if (whole) return whole;
  const words = proto.text.split(/[ \t\n]+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (!line || width(ctx, { ...proto, text: next }) <= maxW) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = lines.slice(maxLines - 1).join(" ");
  return kept.map((l, i) => {
    const r = { ...proto, text: l };
    if (width(ctx, r) <= maxW && (i < maxLines - 1 || lines.length <= maxLines)) return l;
    return fit(ctx, { ...r, text: `${l}​` }, maxW).text;
  });
}

/**
 * The largest of `sizes` (each with its line count) at which `text` fits whole; else the
 * smallest, cut at the end of its last line.
 */
function fitText(
  ctx: Ctx,
  style: TypeName,
  text: string,
  sizes: { size: number; lines: number }[],
  maxW: number,
): Fitted {
  const color = ctx.colors.text;
  for (const { size, lines } of sizes) {
    const proto = run(style, size, color, text);
    const got = wrap(ctx, proto, maxW, lines);
    if (got)
      return {
        lines: got.map((l) => [{ ...proto, text: l }]),
        size,
        lh: lineHeight(style, size),
        cut: false,
      };
  }
  const last = sizes.at(-1)!;
  const proto = run(style, last.size, color, text);
  const got = wrapCut(ctx, proto, maxW, last.lines);
  return {
    lines: got.map((l) => [{ ...proto, text: l.replace(/​/g, "") }]),
    size: last.size,
    lh: lineHeight(style, last.size),
    cut: true,
  };
}

/** Sizes of a type style at this step, each with its line count from `metrics`. */
function sized(
  style: TypeName,
  step: PaneName,
  linesOf: number[] | number,
): { size: number; lines: number }[] {
  return typeSizes(style, step).map((size, i) => ({
    size,
    lines: Array.isArray(linesOf) ? (linesOf[i] ?? linesOf.at(-1) ?? 1) : linesOf,
  }));
}

/** A one-line value (with its unit) at the largest size that fits `maxW`; else cut. */
function fitValue(
  ctx: Ctx,
  value: El,
  unit: El | undefined,
  sizes: number[],
  maxW: number,
  inRow: boolean,
) {
  const text = str(value.props.text);
  for (const vs of sizes) {
    const runs = [run("value", vs, ctx.colors.text, text)];
    if (unit) runs.push(unitRun(ctx, unit, vs, inRow));
    if (runs.reduce((s, r) => s + width(ctx, r), 0) <= maxW)
      return { runs, size: vs, lh: lineHeight("value", vs) };
  }
  const vs = sizes.at(-1) ?? 14;
  return {
    runs: [fit(ctx, run("value", vs, ctx.colors.text, text), maxW)],
    size: vs,
    lh: lineHeight("value", vs),
  };
}

// ---------------------------------------------------------------------------------------------
// Column: full and half. The byline, then the hero, then the rest by type.

interface Block {
  h: number;
  above: number;
  below: number;
  render: (y: number) => Draw[];
  /** The list's block: how many rows it shows. */
  rows?: number;
}

/**
 * Visual order of the column after the byline, by type (`columnOrder`). Keep-order decides who
 * stays, not where.
 */
const COLUMN_ORDER = P.columnOrder as ElementType[];

const isHero = (e: El) => e.type === "Headline" || e.type === "Value" || e.type === "Label";

/**
 * A List is the content wherever it shows (#95): it keeps its place like the hero, its rows take
 * the room there is, and a Headline or Value beside it is a one-line caption in the small
 * headline style (`captionSizes`) instead of the hero.
 */
const keeps = (e: El) => isHero(e) || e.type === "List";
const captionSizes = (step: PaneName) => sized("headlineSmall", step, 1);
const rowsOf = (blocks: Block[]) => blocks.find((b) => b.rows !== undefined)?.rows ?? 0;

function total(blocks: Block[]): number {
  let t = 0;
  blocks.forEach((b, i) => {
    t += b.h;
    if (i > 0) t += Math.max(blocks[i - 1]!.below, b.above);
  });
  return t;
}

function place(ctx: Ctx, blocks: Block[]): Draw[] {
  let y = (ctx.size.h - total(blocks)) / 2 + ctx.shift;
  const draws: Draw[] = [];
  blocks.forEach((b, i) => {
    if (i > 0) y += Math.max(blocks[i - 1]!.below, b.above);
    draws.push(...b.render(y));
    y += b.h;
  });
  return draws;
}

const columnOrder = (set: El[]) =>
  set.slice().sort((a, b) => COLUMN_ORDER.indexOf(a.type) - COLUMN_ORDER.indexOf(b.type));

function layoutColumn(ctx: Ctx, all: El[]) {
  const cap = metricAt("Pane", "maxElements", ctx.step) ?? all.length;
  const budget = ctx.size.h - 2 * ctx.padY;
  // Details give way first, before the hero steps down (round 5's drop order); they come back
  // only where room is left.
  const details = all.filter((e) => e.type === "Detail");
  let set = all.filter((e) => e.type !== "Detail");
  while (set.length > cap) {
    const i = set.findLastIndex((e) => !keeps(e));
    if (i < 0) break;
    set.splice(i, 1);
  }
  const heroOptions = set.some((e) => e.type === "List") ? captionSizes(ctx.step) : heroSizes(ctx);
  for (;;) {
    for (let h = 0; h < heroOptions.length; h++) {
      const blocks = columnBlocks(ctx, set, heroOptions, h);
      if (
        total(blocks) <= budget ||
        (h === heroOptions.length - 1 && !set.some((e) => !keeps(e)))
      ) {
        // Details while the room lasts (and the cap allows), never at the cost of a list row.
        const shown = set.slice();
        for (const d of details) {
          if (shown.length >= cap) break;
          const next = columnBlocks(ctx, [...shown, d], heroOptions, h);
          if (total(next) > budget || rowsOf(next) < rowsOf(blocks)) break;
          shown.push(d);
        }
        const final = columnBlocks(ctx, shown, heroOptions, h);
        return {
          arrangement: "column" as const,
          shown: columnOrder(shown),
          draws: place(ctx, final),
        };
      }
    }
    const i = set.findLastIndex((e) => !keeps(e));
    if (i < 0) break;
    set.splice(i, 1);
  }
  const blocks = columnBlocks(ctx, set, heroOptions, heroOptions.length - 1);
  return { arrangement: "column" as const, shown: columnOrder(set), draws: place(ctx, blocks) };
}

/** The headline's sizes at this step with their line counts. */
function heroSizes(ctx: Ctx): { size: number; lines: number }[] {
  return sized("headline", ctx.step, metricList("Headline", "lines", ctx.step));
}

/** The column's blocks with the headline at option `h` of `options` (cut at the last). */
function columnBlocks(
  ctx: Ctx,
  set: El[],
  options: { size: number; lines: number }[],
  h: number,
): Block[] {
  const { step, colors: c, padX } = ctx;
  const contentW = ctx.size.w - 2 * padX;
  const x = padX;
  const find = (t: ElementType) => set.find((e) => e.type === t);
  const label = find("Label");
  const headline = find("Headline");
  const value = find("Value");
  const unit = value ? find("Unit") : undefined;
  const list = find("List");
  const steps = find("Steps");
  const handoff = find("Handoff");
  const shortCode = find("ShortCode");
  const bar = find("Bar");
  const trend = find("Trend");
  const toggle = find("Toggle");
  const choice = find("Choice") ?? find("PhoneOption");
  const details = set.filter((e) => e.type === "Detail");
  const blocks: Block[] = [];

  blocks.push({
    h: metric("Byline", "height"),
    above: 0,
    below: value && !list ? metric("Value", "gapAbove", step) : metric("Byline", "gapBelow", step),
    render: (y) => bylineDraws(ctx, label, x, y, contentW),
  });

  if (steps) {
    const sh = metric("Steps", "height", step);
    const check = num(steps.props.done) >= num(steps.props.count);
    const rowH = check ? Math.max(sh, metric("Steps", "check")) : sh;
    blocks.push({
      h: rowH,
      above: 0,
      below: metric("Steps", "gapBelow"),
      render: (y) => own(steps.key, stepsDraw(ctx, steps, x, y, contentW, sh)),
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

  if (headline) {
    const f = fitText(ctx, "headline", str(headline.props.text), options.slice(h), contentW);
    blocks.push({
      h: f.lines.length * f.lh,
      above: 0,
      below: 0,
      render: (y) => own(headline.key, [textDraw(x, y, contentW, f.lh, f.lines)]),
    });
  } else if (value && list) {
    // The value as the list's caption: one line in the small headline style, its unit along.
    const runsAt = (s: number) => {
      const runs = [run("headlineSmall", s, c.text, str(value.props.text))];
      if (unit) runs.push(unitRun(ctx, unit, s, true));
      return runs;
    };
    const sizes = options.slice(h).map((o) => o.size);
    const s =
      sizes.find((s) => runsAt(s).reduce((t, r) => t + width(ctx, r), 0) <= contentW) ??
      sizes.at(-1) ??
      15;
    const runs = runsAt(s);
    const lh = lineHeight("headlineSmall", s);
    blocks.push({
      h: lh,
      above: 0,
      below: 0,
      render: (y) => own(value.key, [textDraw(x, y, contentW, lh, [runs])]),
    });
  } else if (value) {
    const sizes = typeSizes("value", step);
    // The value steps down like the headline: option h picks how far.
    const v = fitValue(
      ctx,
      value,
      unit,
      sizes.slice(Math.min(h, sizes.length - 1)),
      contentW,
      false,
    );
    blocks.push({
      h: v.lh,
      above: 0,
      below: 0,
      // The unit rides in the value's line, on its baseline.
      render: (y) => own(value.key, [textDraw(x, y, contentW, v.lh, [v.runs])]),
    });
  }

  if (bar) {
    const bh = metric("Bar", "height", step);
    const w = value ? Math.min(contentW, metric("Bar", "fullWidth")) : contentW;
    blocks.push({
      h: bh,
      above: metric("Bar", "gapAbove", step),
      below: metric("Bar", "gapBelow"),
      render: (y) => own(bar.key, barDraw(ctx, num(bar.props.value), x, y, w, bh)),
    });
  }

  for (const d of details) {
    const size = typeSizes("detail", step)[0] ?? 16;
    const lh = lineHeight("detail", size);
    const r = fit(ctx, run("detail", size, c.dim, str(d.props.text)), contentW);
    blocks.push({
      h: lh,
      above: headline ? metric("Headline", "detailGap") : metric("Detail", "gapAbove"),
      below: 0,
      render: (y) => own(d.key, [textDraw(x, y, contentW, lh, [[r]])]),
    });
  }

  let listBlock: { block: Block; at: (n: number) => Block } | undefined;
  if (list) {
    const rows = listRows(list);
    // From the first row not done, as many as the step allows; fewer when the room is short.
    // All done: the last ones (as a third and a quarter show the last row).
    const open = rows.findIndex((r) => r.state !== "done");
    const cur = open >= 0 ? open : rows.length;
    const size = typeSizes("listRow", step)[0] ?? 20;
    const lh = lineHeight("listRow", size);
    const gap = metric("List", "rowGap", step);
    const at = (n: number): Block => {
      const start = Math.max(0, Math.min(cur, rows.length - n));
      return {
        h: n * lh + (n - 1) * gap,
        above: metric("List", "gapAbove", step),
        below: 0,
        rows: n,
        render: (y) =>
          own(
            list.key,
            rows
              .slice(start, start + n)
              .flatMap((row, i) =>
                listRowDraw(ctx, row, start + i, x, y + i * (lh + gap), contentW, size),
              ),
          ),
      };
    };
    const block = at(Math.max(1, Math.min(metric("List", "rows", step), rows.length)));
    blocks.push(block);
    listBlock = { block, at };
  }

  if (trend) {
    const th = metric("Trend", "height");
    blocks.push({
      h: th,
      above: metric("Trend", "gapAbove"),
      below: 0,
      render: (y) => own(trend.key, trendDraw(ctx, trend, x, y, contentW, th)),
    });
  }

  if (toggle) {
    const th = metric("Toggle", "height");
    blocks.push({
      h: th,
      above: metric("Toggle", "gapAbove"),
      below: 0,
      render: (y) => {
        const on = !!toggle.props.on;
        const w = metric("Toggle", "width");
        ctx.hits.push({ key: toggle.key, event: "toggle", value: !on, x, y, w, h: th });
        return own(toggle.key, toggleDraw(ctx, on, x, y));
      },
    });
  }

  if (choice) {
    const bh = metric("Choice", "height", step);
    blocks.push({
      h: bh,
      above: metric("Choice", "gapAbove", step),
      below: 0,
      render: (y) => own(choice.key, choiceDraw(ctx, choice, x, y, contentW, bh)),
    });
  }

  // The list gives up rows until the column fits (one stays; the rest give way around it).
  if (listBlock) {
    const budget = ctx.size.h - 2 * ctx.padY;
    const i = blocks.indexOf(listBlock.block);
    // Right under the byline (no caption), the list first gives up its own gap above: the
    // byline's gap stays (two rows fit at half so).
    const above = i === 1 && total(blocks) > budget ? 0 : listBlock.block.above;
    blocks[i] = { ...blocks[i]!, above };
    for (let n = listBlock.block.rows! - 1; n >= 1 && total(blocks) > budget; n--)
      blocks[i] = { ...listBlock.at(n), above };
  }
  return blocks;
}

const listRows = (list: El) => (list.props.rows ?? []) as { text: string; state: string }[];

// ---------------------------------------------------------------------------------------------
// Outcome: a check, cross, warning or info at full screen takes the big icon (round 5, B's form)

/** Elements the outcome form draws; a widget with anything else keeps the ordinary column. */
const OUTCOME_ELEMENTS: ElementType[] = [
  "Label",
  "Headline",
  "Value",
  "Unit",
  "Detail",
  "EdgeGauge",
];

function isOutcome(ctx: Ctx, els: El[]): boolean {
  const m = ctx.root.badge;
  return (
    ctx.step === "full" &&
    !!m &&
    m !== "question" &&
    els.every((e) => OUTCOME_ELEMENTS.includes(e.type)) &&
    els.some((e) => e.type === "Headline" || e.type === "Value")
  );
}

function layoutOutcome(ctx: Ctx, all: El[]) {
  const c = ctx.colors;
  const x = ctx.padX;
  const W = ctx.size.w - 2 * ctx.padX;
  const budget = ctx.size.h - 2 * ctx.padY;
  const label = all.find((e) => e.type === "Label");
  const hero = all.find((e) => e.type === "Headline" || e.type === "Value")!;
  const unit = hero.type === "Value" ? all.find((e) => e.type === "Unit") : undefined;
  const detail = all.find((e) => e.type === "Detail");
  const big = metric("Icon", "large");
  const gap = metric("Icon", "largeGap");
  const nameSize = typeSizes("label", "full")[0] ?? 15;
  const nameLH = lineHeight("label", nameSize);
  const nameGap = metric("Outcome", "nameGap");
  const sizes = metricList("Outcome", "sizes");
  const lines = metricList("Outcome", "lines");
  let hf: Fitted;
  let heroRuns: Run[] | undefined;
  if (hero.type === "Headline") {
    hf = fitText(
      ctx,
      "headline",
      str(hero.props.text),
      sizes.map((size, i) => ({ size, lines: lines[i] ?? 1 })),
      W,
    );
  } else {
    const v = fitValue(ctx, hero, unit, sizes, W, false);
    heroRuns = v.runs;
    hf = { lines: [[v.runs[0]!]], size: v.size, lh: v.lh, cut: false };
  }
  const heroH = hf.lines.length * hf.lh;
  const head = big + gap + nameLH + nameGap + heroH;
  const detailLH = lineHeight("detail", typeSizes("detail", "full")[0] ?? 16);
  const withDetail = !!detail && budget - head >= metric("Outcome", "detailRoom");
  const totalH = head + (withDetail ? metric("Outcome", "detailGap") + detailLH : 0);
  let y = (ctx.size.h - totalH) / 2 + ctx.shift;
  const draws: Draw[] = iconDraws(ctx, x, y, true);
  y += big + gap;
  // The name with the time at the right: the time gives way first, then the name is cut.
  const f = fitByline(ctx, label, W);
  if (f.name && label)
    draws.push(...own(label.key, [textDraw(x, y, width(ctx, f.name) + 1, nameLH, [[f.name]])]));
  if (f.time) {
    const tw = width(ctx, f.time);
    draws.push({
      ...textDraw(x + W - tw - 1, y, tw + 1, nameLH, [[f.time]], "right"),
      key: "byline/time",
    });
  }
  y += nameLH + nameGap;
  draws.push(...own(hero.key, [textDraw(x, y, W, hf.lh, heroRuns ? [heroRuns] : hf.lines)]));
  y += heroH;
  const shown = [label, hero, unit].filter((e): e is El => !!e);
  if (withDetail && detail) {
    y += metric("Outcome", "detailGap");
    const r = fit(ctx, run("detail", detailLH / 1.25, c.dim, str(detail.props.text)), W);
    draws.push(...own(detail.key, [textDraw(x, y, W, detailLH, [[r]])]));
    shown.push(detail);
  }
  const gauge = all.find((e) => e.type === "EdgeGauge");
  if (gauge) shown.push(gauge);
  return { arrangement: "outcome" as const, shown: columnOrder(shown), draws };
}

// ---------------------------------------------------------------------------------------------
// Ask: the buttons never drop, down to a third (round 5)

/** The question an ask asks: its Headline, else its Value, else its Label. */
const questionOf = (els: El[]) =>
  els.find((e) => e.type === "Headline") ??
  els.find((e) => e.type === "Value") ??
  els.find((e) => e.type === "Label");

function layoutAsk(ctx: Ctx, all: El[], choice: El) {
  const { step } = ctx;
  const x = ctx.padX;
  const W = ctx.size.w - 2 * ctx.padX;
  const usable = ctx.size.h - 2 * ctx.padY;
  const label = all.find((e) => e.type === "Label");
  const question = questionOf(all);
  const qText = question ? str(question.props.text) : "";
  const blocks: Block[] = [];
  const shown: El[] = [choice];
  const questionBlock = (f: Fitted, qx: number, qw: number): Block => ({
    h: f.lines.length * f.lh,
    above: 0,
    below: 0,
    render: (y) => own(question!.key, [textDraw(qx, y, qw, f.lh, f.lines)]),
  });
  const buttons = (bh: number, above: number): Block => ({
    h: bh,
    above,
    below: 0,
    render: (y) => own(choice.key, choiceDraw(ctx, choice, x, y, W, bh)),
  });
  let form: "full" | "opened" | "half" | "third";
  if (step === "full" || usable >= metric("Ask", "openedMin")) {
    form = step === "full" ? "full" : "opened";
    const byline: Block = {
      h: metric("Byline", "height"),
      above: 0,
      below: metric("Ask", form === "full" ? "gapFull" : "gapOpened"),
      render: (y) => bylineDraws(ctx, label, x, y, W),
    };
    blocks.push(byline);
    if (label) shown.push(label);
    let bh = metric("Choice", "height", form === "full" ? "full" : "half");
    let gap = metric("Ask", form === "full" ? "buttonsGapFull" : "buttonsGapOpened");
    if (question && question !== label) {
      const sizes = metricList("Ask", form === "full" ? "fullSizes" : "openedSizes");
      const lines =
        form === "full"
          ? metricList("Ask", "fullLines")
          : sizes.map(() => metric("Ask", "openedLines"));
      let f = fitText(
        ctx,
        "headline",
        qText,
        sizes.map((size, i) => ({ size, lines: lines[i] ?? 1 })),
        W,
      );
      if (f.cut && form === "full") {
        // A question still cut takes the smallest size on more lines and the shorter buttons.
        f = fitText(
          ctx,
          "headline",
          qText,
          [{ size: f.size, lines: metric("Ask", "cutLines") }],
          W,
        );
        bh = metric("Choice", "heightCut");
        gap = metric("Ask", "buttonsGapCut");
      }
      blocks.push(questionBlock(f, x, W));
      shown.push(question);
    }
    blocks.push(buttons(bh, gap));
  } else {
    // Compact: no name, no time; the icon and beside it the question.
    form = step === "third" ? "third" : "half";
    const icon = metric("Icon", "size");
    const qx = x + icon + metric("Ask", "compactGap");
    const qw = W - (qx - x);
    const lines = form === "half" ? metric("Ask", "compactLines") : 1;
    const f = fitText(ctx, "headlineSmall", qText, sized("headlineSmall", step, lines), qw);
    const rowH = form === "half" ? metric("Ask", "compactHeight") : icon;
    blocks.push({
      h: rowH,
      above: 0,
      below: metric("Ask", form === "half" ? "buttonsGapHalf" : "buttonsGapThird"),
      render: (y) => [
        ...iconDraws(ctx, x, y + (rowH - icon) / 2),
        ...(question
          ? own(question.key, [
              textDraw(qx, y + (rowH - f.lines.length * f.lh) / 2, qw, f.lh, f.lines),
            ])
          : []),
      ],
    });
    if (question) shown.push(question);
    blocks.push(buttons(metric("Choice", "height", step), 0));
  }
  ctx.askForm = form;
  return { arrangement: "ask" as const, shown: columnOrder(shown), draws: place(ctx, blocks) };
}

/**
 * The two buttons. Labels are 17 (15 in a third); when the longer one does not fit its button
 * with `labelPad` each side, both step down. Answered (`chosen`, a draw-only prop:
 * `render/answered.ts`), the chosen one is filled and wears a check before its label (the check
 * alone when both do not fit), the other one is dimmed to the surface's opaque `off` colour, and
 * neither takes touches any more: the "got it" while the OS holds the widget a moment.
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
  const gap = metric("Choice", "gap", ctx.step);
  const border = metric("Choice", "border");
  const bw = (w - gap) / 2;
  const inner = bw - 2 * border - 2 * metric("Choice", "labelPad");
  const sizes = typeSizes("button", ctx.step);
  const size =
    sizes.find((s) =>
      options.every((o) => width(ctx, run("button", s, c.text, o.label)) <= inner),
    ) ??
    sizes.at(-1) ??
    15;
  const lh = lineHeight("button", size);
  const icon = Math.min(metric("Choice", "icon"), Math.round(size * 1.05));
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
      stroke: isPrimary ? c.accent : dimmed ? c.off : c.text,
      strokeWidth: border,
    });
    const color = isPrimary ? c.background : dimmed ? c.off : c.text;
    const r = run("button", size, color, o.label);
    const mark = answered && isPrimary ? "check" : o.phone ? "phone" : undefined;
    const tw = width(ctx, r);
    const alone = mark === "check" && icon + ig + tw > inner;
    if (mark) {
      const gx = bx + (bw - (alone ? icon : icon + ig + tw)) / 2;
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
      if (!alone)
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
// Row: third and quarter (the byline over one line) and the strip (one row)

function layoutRow(ctx: Ctx, all: El[]) {
  const { step, colors: c, padX } = ctx;
  const W = ctx.size.w - 2 * padX;
  const x = padX;
  const find = (t: ElementType) => all.find((e) => e.type === t);
  const label = find("Label");
  const headline = find("Headline");
  const value = find("Value");
  const unit = value ? find("Unit") : undefined;
  const toggle = find("Toggle");
  const list = find("List");
  const handoff = find("Handoff");
  const bar = find("Bar");
  const steps = find("Steps");
  const icon = metric("Icon", "size");
  const iconGap = metric("Icon", "gap");
  const shown: El[] = [];
  const draws: Draw[] = [];
  const show = (e: El | undefined) => e && !shown.includes(e) && shown.push(e);

  const below = bar && bar.form === "thin" ? bar : steps ? steps : undefined;
  const belowH = below
    ? below.type === "Bar"
      ? metric("Bar", "height", step)
      : metric("Steps", "height", step)
    : 0;
  const belowGap = below ? metric("Bar", "gapAbove", step) : 0;
  // The next row: the first not done, else the last.
  const rows = list ? listRows(list) : [];
  const open = rows.findIndex((r) => r.state !== "done");
  const nextIndex = open >= 0 ? open : rows.length - 1;
  const nextRow = rows[nextIndex];

  // A value (or the toggle's words) rides at the row's right end, beside icon and name; beside
  // a list the next row takes the second line and the value or headline is its caption (#95).
  const rightValue = nextRow ? undefined : (value ?? (toggle && !headline ? toggle : undefined));
  const twoLines = step !== "strip" && !rightValue && (!!headline || !!nextRow);

  if (twoLines) {
    // The byline over the headline (or the next list row).
    const gap = metric("Byline", "gapBelow", step);
    const usable = ctx.size.h - 2 * ctx.padY;
    let second: { h: number; render: (y: number) => Draw[] };
    let fitted: Fitted | undefined;
    if (headline && !nextRow) {
      const style: TypeName = step === "third" ? "headline" : "headlineSmall";
      const room = usable - metric("Byline", "height") - gap - (below ? belowGap + belowH : 0);
      const sizes = sized(style, step, 1).filter(
        (o, i, a) => i === a.length - 1 || lineHeight(style, o.size) <= room,
      );
      fitted = fitText(ctx, style, str(headline.props.text), sizes, W);
      const f = fitted;
      second = {
        h: f.lh,
        render: (y) => own(headline.key, [textDraw(x, y, W, f.lh, f.lines)]),
      };
      show(headline);
    } else {
      const size = typeSizes("listRow", step)[0] ?? 17;
      const lh = lineHeight("listRow", size);
      // The caption at the row's right end, while the row's text shows whole beside it.
      const hero = value ?? headline;
      const cs = typeSizes("headlineSmall", step)[0] ?? 15;
      const cap = hero ? [run("headlineSmall", cs, c.text, str(hero.props.text))] : [];
      if (hero === value && unit) cap.push(unitRun(ctx, unit, cs, true));
      const capW = cap.reduce((s, r) => s + width(ctx, r), 0);
      const rowW =
        metric("List", "dot") +
        metric("List", "dotGap") +
        width(ctx, run("listRow", size, c.text, nextRow!.text));
      const withCap = !!hero && rowW + metric("Pane", "rowGap") + capW <= W;
      second = {
        h: lh,
        render: (y) => {
          const out = own(list!.key, listRowDraw(ctx, nextRow!, nextIndex, x, y, W, size));
          if (withCap) {
            const clh = lineHeight("headlineSmall", cs);
            out.push(...own(hero.key, [textDraw(x, y + (lh - clh) / 2, W, clh, [cap], "right")]));
          }
          return out;
        },
      };
      show(list);
      if (withCap) {
        show(hero);
        if (hero === value && unit) show(unit);
      }
    }
    const bh = metric("Byline", "height");
    const groupH = bh + gap + second.h + (below ? belowGap + belowH : 0);
    let y = (ctx.size.h - groupH) / 2 + ctx.shift;
    draws.push(...bylineDraws(ctx, label, x, y, handoff ? W - phoneSize(step) - iconGap : W));
    if (handoff) {
      const ps = phoneSize(step);
      draws.push(...own(handoff.key, [phoneDraw(x + W - ps, y + (bh - ps) / 2, ps, c.accent)]));
      show(handoff);
    }
    show(label);
    y += bh + gap;
    draws.push(...second.render(y));
    y += second.h;
    if (below) {
      y += belowGap;
      if (below.type === "Bar")
        draws.push(...own(below.key, barDraw(ctx, num(below.props.value), x, y, W, belowH)));
      else draws.push(...own(below.key, stepsDraw(ctx, below, x, y, W, belowH)));
      show(below);
    }
  } else {
    // One row: icon, name … the right slot.
    const room = W - icon - iconGap;
    let right: Run[] = [];
    let rightKey: string | undefined;
    let name = label
      ? run("label", typeSizes("label", step)[0] ?? 15, c.text, str(label.props.text))
      : undefined;
    const nw = name ? width(ctx, name) : 0;
    if (rightValue) {
      // The value is the hero: it shrinks to the strip's sizes before the name is cut.
      const sizes = [
        ...typeSizes("value", step),
        ...typeSizes("value", "strip").filter((s) => s < Math.min(...typeSizes("value", step))),
      ];
      const text = value ? str(value.props.text) : toggle!.props.on ? "on" : "off";
      const runsAt = (vs: number) => {
        const runs = [run("value", vs, c.text, text)];
        // In a strip the unit rides at the value's size; above it, smaller.
        if (unit) runs.push(unitRun(ctx, unit, vs, step === "strip"));
        return runs;
      };
      const rw = (runs: Run[]) => runs.reduce((s, r) => s + width(ctx, r), 0);
      const gap = metric("Pane", "rowGap");
      right =
        sizes.map(runsAt).find((runs) => nw + gap + rw(runs) <= room) ?? runsAt(sizes.at(-1)!);
      rightKey = (value ?? toggle)!.key;
      if (name && nw + gap + rw(right) > room)
        name = fit(ctx, name, Math.max(0, room - gap - rw(right)));
      show(rightValue);
      if (unit && right.length > 1) show(unit);
    } else if (step === "strip") {
      // The headline stays while at least `stripMinChars` of it show beside the whole name;
      // else the time takes its place; else the badge alone says the state.
      if (name && nw > room) name = fit(ctx, name, room);
      const left = room - Math.min(nw, room) - metric("Headline", "stripGap");
      if (headline) {
        const size = typeSizes("headlineSmall", "strip")[0] ?? 15;
        const r = run("headlineSmall", size, c.text, str(headline.props.text));
        const cut = width(ctx, r) <= left ? r : left > 0 ? fit(ctx, r, left) : undefined;
        const kept = cut ? [...cut.text].length - (cut === r ? 0 : 1) : 0;
        if (
          cut &&
          width(ctx, cut) <= left &&
          (cut === r || kept >= metric("Headline", "stripMinChars"))
        ) {
          right = [cut];
          rightKey = headline.key;
          show(headline);
        }
      }
      if (!right.length) {
        const t = timeForms(ctx.root.since).at(-1);
        const tr = t ? run("time", typeSizes("time", "strip")[0] ?? 14, c.dim, t) : undefined;
        if (tr && width(ctx, tr) <= left) {
          right = [tr];
          rightKey = "byline/time";
        }
      }
    } else if (name && nw > room) name = fit(ctx, name, room);
    const rowH = Math.max(
      icon,
      right.length ? lineHeight(right[0]!.weight === 500 ? "time" : "value", right[0]!.size) : 0,
    );
    const groupH = rowH + (below ? belowGap + belowH : 0);
    const y0 = (ctx.size.h - groupH) / 2 + ctx.shift;
    const cy = y0 + rowH / 2;
    draws.push(...iconDraws(ctx, x, cy - icon / 2));
    if (name && label) {
      const lh = lineHeight("label", name.size);
      draws.push(
        ...own(label.key, [
          textDraw(x + icon + iconGap, cy - lh / 2, width(ctx, name) + 1, lh, [[name]]),
        ]),
      );
      show(label);
    }
    if (right.length && rightKey) {
      const rw = right.reduce((s, r) => s + width(ctx, r), 0);
      const lh =
        rightKey === "byline/time"
          ? lineHeight("time", right[0]!.size)
          : lineHeight(rightKey === headline?.key ? "headlineSmall" : "value", right[0]!.size);
      const d = textDraw(x + W - rw - 1, cy - lh / 2, rw + 1, lh, [right], "right");
      draws.push(...(rightKey === "byline/time" ? [{ ...d, key: rightKey }] : own(rightKey, [d])));
    }
    if (below) {
      const by = y0 + rowH + belowGap;
      if (below.type === "Bar")
        draws.push(...own(below.key, barDraw(ctx, num(below.props.value), x, by, W, belowH)));
      else draws.push(...own(below.key, stepsDraw(ctx, below, x, by, W, belowH)));
      show(below);
    }
  }
  if (bar && bar.form === "edge") {
    draws.push(...own(bar.key, [edgeDraw(ctx, num(bar.props.value))]));
    show(bar);
  }
  const gauge = find("EdgeGauge");
  if (gauge) show(gauge);
  return { arrangement: "row" as const, shown: columnOrder(shown), draws };
}

const phoneSize = (step: PaneName) => metricAt("Handoff", "phoneMark", step) ?? 16;

function listRowDraw(
  ctx: Ctx,
  row: { text: string; state: string },
  index: number,
  x: number,
  y: number,
  w: number,
  size: number,
): Draw[] {
  const c = ctx.colors;
  const dot = metric("List", "dot");
  const lh = lineHeight("listRow", size);
  const done = row.state === "done";
  const part = `row${index}`;
  const out = [listDot(ctx, row.state, index, x, y + lh / 2)];
  const tx = x + dot + metric("List", "dotGap");
  const r = fit(ctx, run("listRow", size, done ? c.dim : c.text, row.text), w - (tx - x));
  out.push({ ...textDraw(tx, y, w - (tx - x), lh, [[r]]), key: `${part}/text` });
  return out;
}

function listDot(ctx: Ctx, state: string, index: number, x: number, cy: number): Draw {
  const dot = metric("List", "dot");
  const mark = {
    kind: "rect" as const,
    key: `row${index}/dot`,
    x,
    y: cy - dot / 2,
    w: dot,
    h: dot,
    r: dot / 2,
  };
  return state === "done"
    ? { ...mark, fill: ctx.colors.dim }
    : {
        ...mark,
        stroke: state === "current" ? ctx.colors.accent : ctx.colors.muted,
        strokeWidth: metric("List", "ring"),
      };
}

/** shrimp-core/layout/checklist.rs. Keep the range and the four slots even on a short page. */
function layoutChecklist(
  ctx: Ctx,
  list: El,
  label: El | undefined,
  { first, feedback }: Checklist,
) {
  const rows = listRows(list);
  const end = Math.min(rows.length, first + PAGE_ROWS);
  const x = ctx.padX;
  const w = ctx.size.w - 2 * x;
  const size = typeSizes("time", "full")[0]!;
  const lh = lineHeight("time", size);
  const draws: Draw[] = [];
  ctx.times = [];
  ctx.root.since = undefined;
  if (feedback) {
    const lines = feedback.map((text) => [run("time", size, ctx.colors.text, text)]);
    draws.push(textDraw(x, ROW_TOP / 2 - lh, w, lh, lines, "center"));
  } else {
    const range =
      first + 1 === end ? `${end}/${rows.length}` : `${first + 1}–${end}/${rows.length}`;
    const time = run("time", size, ctx.colors.dim, range);
    const tw = width(ctx, time);
    const h = metric("Byline", "height");
    const y = ROW_TOP - h - metric("Byline", "gapBelow", "full");
    draws.push(...bylineDraws(ctx, label, x, y, w - tw - metric("Byline", "timeGap")), {
      ...textDraw(x + w - tw - 1, y + (h - lh) / 2, tw + 1, lh, [[time]], "right"),
      key: "byline/time",
    });
  }
  const tx = x + metric("List", "dot") + metric("List", "dotGap");
  const room = w - (tx - x);
  const sizes = [
    { size: typeSizes("listRow", "full")[0]!, lines: 1 },
    { size: typeSizes("listRow", "quarter")[0]!, lines: 1 },
    { size: typeSizes("label", "full")[0]!, lines: 2 },
  ];
  for (let i = first; i < end; i++) {
    const row = rows[i]!;
    const cy = ROW_TOP + (i - first + 0.5) * ROW_HEIGHT;
    const f = fitText(ctx, "listRow", row.text, sizes, room);
    if (f.cut) {
      const chars = [...row.text];
      const mid = Math.ceil(chars.length / 2);
      const halves = [chars.slice(0, mid), chars.slice(mid)].map((a) =>
        run("listRow", f.size, ctx.colors.text, a.join("")),
      );
      if (halves.every((r) => width(ctx, r) <= room)) f.lines = halves.map((r) => [r]);
    }
    if (row.state === "done") for (const r of f.lines.flat()) r.color = ctx.colors.dim;
    const y = cy - (f.lines.length * f.lh) / 2;
    draws.push(
      ...own(list.key, [
        listDot(ctx, row.state, i, x, cy),
        { ...textDraw(tx, y, room, f.lh, f.lines), key: `row${i}/text` },
      ]),
    );
  }
  return { arrangement: "column" as const, shown: label ? [list, label] : [list], draws };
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

// ---------------------------------------------------------------------------------------------
// Narrow: a column of a horizontal stack. Value over label, centred; nothing else.

function layoutNarrow(ctx: Ctx, all: El[]) {
  const c = ctx.colors;
  const value = all.find((e) => e.type === "Value") ?? all.find((e) => e.type === "Headline");
  const unit = value?.type === "Value" ? all.find((e) => e.type === "Unit") : undefined;
  const label = all.find((e) => e.type === "Label");
  const w = ctx.size.w;
  const inner = w - 2 * P.narrow.inset;
  const draws: Draw[] = [];
  const shown: El[] = [];
  let vh = 0;
  let runs: Run[] = [];
  if (value) {
    const text = str(value.props.text);
    const sizes = value.type === "Headline" ? P.narrow.label : P.narrow.value;
    for (const vs of sizes) {
      runs = [run("value", vs, c.text, text)];
      if (unit) runs.push(run("value", vs, c.text, str(unit.props.text)));
      if (runs.reduce((s, r) => s + width(ctx, r), 0) <= inner) break;
    }
    if (runs.length === 1) runs = [fit(ctx, runs[0]!, inner)];
    vh = lineHeight("value", runs[0]!.size);
    shown.push(value);
    if (unit) shown.push(unit);
  }
  let lr: Run | undefined;
  if (label) {
    const size = P.narrow.label[0] ?? 14;
    lr = fit(ctx, run("label", size, c.dim, str(label.props.text)), inner);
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
  const value = all.find((e) => e.type === "Headline") ?? all.find((e) => e.type === "Value");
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
  // The badge: a check in a disc ringed in the background colour, placed relative to the shrimp.
  const k = size / full;
  const badge = metric("Celebrate", "badge") * k;
  const bx = shrimpX + (metric("Celebrate", "badgeX") - metric("Celebrate", "shrimpX")) * k;
  const by = shrimpY + (metric("Celebrate", "badgeY") - metric("Celebrate", "shrimpY")) * k;
  // The glyph's ring is 6 / 60 of its size: `badge` is its outer size, ring included.
  draws.push(
    ...own(cel.key, [
      {
        kind: "glyph",
        key: "badge",
        glyph: "badgeCheck",
        x: bx,
        y: by,
        w: badge,
        h: badge,
        colors: { ring: c.background, badge: c.fill, ink: c.background },
      },
    ]),
  );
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
  const value = all.find((e) => e.type === "Headline") ?? all.find((e) => e.type === "Value");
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

// ---------------------------------------------------------------------------------------------
// Entities: the multi-entity grid (#215; round 5, G2 · Hero and roster). The core's
// `layout/entities.rs` is a port: text rows up to `textUpTo`, else the hero and the roster at
// full and half, the count below. Every number is a token (`metrics.Entities`).

/** One item of an Entities element, as the props carry it (resolved). */
interface EntityItem {
  id: string;
  name: string;
  headline: string;
  status: Status;
  mark?: Mark;
  since?: string;
  kind?: Kind;
}

const E = (key: string, step?: PaneName) => metric("Entities", key, step);
const EL = (key: string) => metricList("Entities", key);

/** The badge an item wears: its mark, or the question of one that needs you. */
function entityBadge(item: EntityItem): BadgeMark | undefined {
  return item.mark ?? (item.status === "needs-you" ? "question" : undefined);
}

/** An item's ink: asks orange, failed dim, quiet muted, else the text colour; its badge's. */
function entityInk(ctx: Ctx, item: EntityItem) {
  const c = ctx.colors;
  const badge = entityBadge(item);
  const body =
    item.status === "needs-you"
      ? c.accent
      : badge === "cross"
        ? c.dim
        : item.status === "calm"
          ? c.muted
          : c.text;
  const loud = badge === "question" || badge === "cross";
  return {
    kind: item.kind ?? ctx.root.kind,
    body,
    badge,
    fill: loud ? c.accent : c.text,
    ink: loud ? c.onAccent : c.background,
  };
}

/** A badge's glyph: the core `b` at (x, y) with its ring around it. */
function entityBadgeDraw(
  ctx: Ctx,
  key: string,
  mark: BadgeMark,
  fill: string,
  ink: string,
  b: number,
  x: number,
  y: number,
): Draw {
  const ring = (b * 6) / 48;
  return {
    kind: "glyph",
    key,
    glyph: BADGE_GLYPH[mark],
    x: x - ring,
    y: y - ring,
    w: b + 2 * ring,
    h: b + 2 * ring,
    colors: { ring: ctx.colors.background, badge: fill, ink },
  };
}

/** An item's kind icon in its ink, the badge at its lower right, keyed as given. */
function entityIcon(
  ctx: Ctx,
  i: ReturnType<typeof entityInk>,
  x: number,
  y: number,
  size: number,
  badge: number,
  keys: [string, string],
): Draw[] {
  const out: Draw[] = [
    {
      kind: "glyph",
      key: keys[0],
      glyph: kindGlyph(i.kind, size),
      x,
      y,
      w: size,
      h: size,
      colors: { body: i.body, cut: ctx.colors.background },
    },
  ];
  if (i.badge) {
    const below = metric("Badge", "below", ctx.step);
    const right = metric("Badge", "right");
    out.push(
      entityBadgeDraw(
        ctx,
        keys[1],
        i.badge,
        i.fill,
        i.ink,
        badge,
        x + size + right - badge,
        y + size + below - badge,
      ),
    );
  }
  return out;
}

/**
 * The count line's words with a title (#316, `titled_count`): "openshrimp 2"; too long, the
 * title is cut with "…" (by characters), down to one character; past that the number alone, cut.
 */
function titledCount(ctx: Ctx, words: Run, title: string, n: number, room: number): Run {
  const whole = { ...words, text: `${title} ${n}` };
  if (width(ctx, whole) <= room) return whole;
  const chars = Array.from(title);
  for (let k = chars.length - 1; k >= 1; k--) {
    const r = { ...words, text: `${chars.slice(0, k).join("")}… ${n}` };
    if (width(ctx, r) <= room) return r;
  }
  return fit(ctx, { ...words, text: String(n) }, room);
}

function countWords(kind: Kind, n: number): string {
  const word =
    kind === "agent" ? "agent" : kind === "device" || kind === "battery" ? "device" : "item";
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The simulator's pointer on a grid as drawn (`POINTER_PROP` in `sim/grid.ts`), else 0. */
function pointerProp(el: El): number {
  const p = el.props["~pointer"];
  return typeof p === "number" ? p : 0;
}

function layoutEntities(ctx: Ctx, el: El, pointer: number) {
  const items = (el.props.items ?? []) as EntityItem[];
  const n = items.length;
  const p = Math.max(0, Math.min(pointer, n - 1));
  // The pointed item's time ticks: measured in its widest form, its short form too.
  const since = items[p]?.since;
  if (since && ctx.times.includes(since)) {
    ctx.times = [...new Set([...ctx.times, ...timeForms(since).slice(1)])].sort(
      (a, b) => b.length - a.length,
    );
  }
  let draws: Draw[];
  const roster = el.props.roster === true;
  const title = typeof el.props.title === "string" && el.props.title ? el.props.title : null;
  const name = typeof el.props.name === "string" && el.props.name ? el.props.name : null;
  const cols = entityColumnCols(ctx);
  if (cols !== undefined) draws = entityColumnRoster(ctx, el.key, items, cols);
  else if (el.form === "roster") {
    // A `roster` grid (the shelf, round 9 point 5): the hero and the roster from the first item.
    const upTo = roster ? 0 : E("textUpTo", ctx.step);
    draws = n <= upTo ? entityRows(ctx, el.key, items) : entityRoster(ctx, el.key, items, p, title);
  } else draws = entityCount(ctx, el.key, items, roster ? null : name, gridCount(el.props.count));
  return { arrangement: "entities" as const, shown: [el], draws };
}

/**
 * The state shrimp of an agent (`shrimpStates`' bodies and eyes), or another kind's icon at
 * 0.62 of the box (at most `Icon.large`), centred; the badge in the box's lower right corner.
 */
function entityBigIcon(
  ctx: Ctx,
  key: string,
  item: EntityItem,
  x: number,
  y: number,
  size: number,
): Draw[] {
  const c = ctx.colors;
  const i = entityInk(ctx, item);
  const kind = item.kind ?? ctx.root.kind;
  const out: Draw[] = [];
  let g = { x, y, s: size };
  if (kind === "agent") {
    const [body, eye] =
      item.status === "needs-you"
        ? [c.accent, "shrimpEyeAsks"]
        : i.badge === "cross"
          ? [c.dim, "shrimpEyeOpen"]
          : i.badge === "check"
            ? [c.text, "shrimpEyeHappy"]
            : item.status === "calm"
              ? [c.muted, "shrimpEyeAsleep"]
              : [c.text, "shrimpEyeOpen"];
    out.push(
      {
        kind: "glyph",
        key: `${key}/icon`,
        glyph: "shrimp",
        x,
        y,
        w: size,
        h: size,
        colors: { body },
      },
      {
        kind: "glyph",
        key: `${key}/eye`,
        glyph: eye,
        x,
        y,
        w: size,
        h: size,
        colors: { eye: c.background },
      },
    );
  } else {
    const s = Math.min(metric("Icon", "large"), Math.round(size * 0.62));
    g = { x: x + (size - s) / 2, y: y + (size - s) / 2, s };
    out.push({
      kind: "glyph",
      key: `${key}/icon`,
      glyph: kindGlyph(kind, s),
      x: g.x,
      y: g.y,
      w: s,
      h: s,
      colors: { body: i.body, cut: c.background },
    });
  }
  if (i.badge) {
    const large = metric("Badge", "large");
    // In the icon's box (its lower right corner), so it never reaches the text beside it.
    const core = Math.min(large, Math.round((g.s * large) / metric("Icon", "large")));
    out.push(
      entityBadgeDraw(
        ctx,
        `${key}/badge`,
        i.badge,
        i.fill,
        i.ink,
        core,
        g.x + g.s - core,
        g.y + g.s - core,
      ),
    );
  }
  return out;
}

/** The name (one line, cut) and the dim headline (its lines, the last cut) of text form `f`. */
function entityTexts(ctx: Ctx, item: EntityItem, f: number) {
  const width = EL("textWidth")[f]!;
  const name = fit(ctx, run("entityName", EL("textName")[f]!, ctx.colors.text, item.name), width);
  const size = EL("textHeadline")[f]!;
  const got = fitText(
    ctx,
    "entityText",
    item.headline,
    [{ size, lines: EL("textHeadlineLines")[f]! }],
    width,
  );
  const lines = got.lines.map((l) => l.map((r) => ({ ...r, color: ctx.colors.dim })));
  return { name, lines, nlh: lineHeight("entityName", name.size), hlh: got.lh, width };
}

function entityRows(ctx: Ctx, key: string, items: EntityItem[]): Draw[] {
  const n = items.length;
  const x = ctx.padX;
  // At full screen by the count; in a half one takes the two-row size, two the half's own.
  const f = ctx.step === "full" ? n - 1 : n === 1 ? 1 : 3;
  const size = EL("textIcon")[f]!;
  const blocks: Block[] = [];
  if (f === 0) {
    const item = items[0]!;
    const t = entityTexts(ctx, item, f);
    blocks.push(
      {
        h: size,
        above: 0,
        below: 0,
        render: (y) => entityBigIcon(ctx, `${key}/item0`, item, x, y, size),
      },
      {
        h: t.nlh,
        above: E("textNameGap"),
        below: 0,
        render: (y) => [
          { ...textDraw(x, y, t.width, t.nlh, [[t.name]]), key: `${key}/item0/name` },
        ],
      },
      {
        h: t.hlh * t.lines.length,
        above: E("textHeadlineGap"),
        below: 0,
        render: (y) => [{ ...textDraw(x, y, t.width, t.hlh, t.lines), key: `${key}/item0/text` }],
      },
    );
  } else {
    const tx = x + size + E("textIconGap");
    items.forEach((item, i) => {
      const t = entityTexts(ctx, item, f);
      const th = t.nlh + t.hlh * t.lines.length;
      const h = Math.max(size, th);
      const ty = (h - th) / 2;
      blocks.push({
        h,
        above: EL("textRowGap")[f]!,
        below: 0,
        render: (y) => [
          ...entityBigIcon(ctx, `${key}/item${i}`, item, x, y + (h - size) / 2, size),
          { ...textDraw(tx, y + ty, t.width, t.nlh, [[t.name]]), key: `${key}/item${i}/name` },
          { ...textDraw(tx, y + ty + t.nlh, t.width, t.hlh, t.lines), key: `${key}/item${i}/text` },
        ],
      });
    });
  }
  return place(ctx, blocks);
}

/**
 * The hero's byline for `item`: its icon (keyed as the byline's), its name and its time (the
 * short form, then none; the name cut last). `strip`: the headline after the name when ten of
 * its characters show, else the time.
 */
function entityByline(
  ctx: Ctx,
  key: string,
  item: EntityItem,
  y: number,
  h: number,
  strip: boolean,
): Draw[] {
  const c = ctx.colors;
  const x = ctx.padX;
  const w = ctx.size.w - 2 * ctx.padX;
  const isz = metric("Icon", "size");
  const gap = metric("Icon", "gap");
  const out = entityIcon(
    ctx,
    entityInk(ctx, item),
    x,
    y + (h - isz) / 2,
    isz,
    metric("Badge", "size"),
    ["byline/icon", "byline/badge"],
  );
  const room = w - isz - gap;
  let name = run("label", typeSizes("label", ctx.step)[0] ?? 15, c.text, item.name);
  const nw = width(ctx, name);
  let tail: { r: Run; key: string } | undefined;
  if (nw > room) name = fit(ctx, name, room);
  else {
    const left = room - nw;
    if (strip) {
      const head = run("headlineSmall", 15, c.text, item.headline);
      const l2 = left - metric("Headline", "stripGap");
      const cut = fit(ctx, head, l2);
      if (width(ctx, head) <= l2 || cut.text.length > metric("Headline", "stripMinChars"))
        tail = { r: cut, key };
    }
    if (!tail) {
      const tg = metric("Byline", "timeGap");
      for (const t of timeForms(item.since)) {
        const r = run("time", typeSizes("time", ctx.step)[0] ?? 14, c.dim, t);
        if (width(ctx, r) + tg <= left) {
          tail = { r, key: "byline/time" };
          break;
        }
      }
    }
  }
  const lh = lineHeight("label", name.size);
  out.push({
    ...textDraw(x + isz + gap, y + (h - lh) / 2, width(ctx, name) + 1, lh, [[name]]),
    key: `${key}/name`,
  });
  if (tail) {
    const tlh = Math.round(
      tail.r.size * (tail.key === key ? typeSpec("headlineSmall") : typeSpec("time")).lineHeight,
    );
    const tw = width(ctx, tail.r);
    out.push({
      ...textDraw(x + w - tw - 1, y + (h - tlh) / 2, tw + 1, tlh, [[tail.r]], "right"),
      key: tail.key,
    });
  }
  return out;
}

/** The hero: the byline, then the headline at the first size it fits whole (each size at most
 * as many lines as fit the hero's height), else cut at the last. */
function entityHero(
  ctx: Ctx,
  key: string,
  item: EntityItem,
  h: number,
  gap: number,
  sizes: number[],
  lines: number,
) {
  const bh = metric("Byline", "height");
  const room = h - bh - gap;
  const w = ctx.size.w - 2 * ctx.padX;
  const f = fitText(
    ctx,
    "headline",
    item.headline,
    sizes.map((size) => ({
      size,
      lines: Math.max(1, Math.min(lines, Math.floor(room / lineHeight("headline", size)))),
    })),
    w,
  );
  return (y: number): Draw[] => [
    ...entityByline(ctx, key, item, y, bh, false),
    { ...textDraw(ctx.padX, y + bh + gap, w, f.lh, f.lines), key },
  ];
}

function entityRoster(
  ctx: Ctx,
  key: string,
  items: EntityItem[],
  pointer: number,
  title: string | null = null,
): Draw[] {
  const n = items.length;
  const places = E("places", ctx.step);
  const perRow = E("perRow");
  const item = items[pointer]!;
  const gapBelow = (s: PaneName) => metric("Byline", "gapBelow", s);
  let head: Block;
  if (ctx.step === "full") {
    const rows = Math.ceil(Math.min(n, places) / perRow);
    const lines = E("heroLines", "full");
    if (rows >= 3) {
      const sizes = EL("heroSizesThreeRows");
      const h =
        metric("Byline", "height") +
        gapBelow("half") +
        lines * lineHeight("headline", sizes.at(-1)!);
      head = {
        h,
        above: 0,
        below: 0,
        render: entityHero(ctx, key, item, h, gapBelow("half"), sizes, lines),
      };
    } else {
      const h = E("heroHeight", "full");
      const sizes = metricList("Entities", "heroSizes", "full");
      head = {
        h,
        above: 0,
        below: 0,
        render: entityHero(ctx, key, item, h, gapBelow("half"), sizes, lines),
      };
    }
  } else if (n <= E("halfHeadlineUpTo")) {
    const h = E("heroHeight", "half");
    const sizes = metricList("Entities", "heroSizes", "half");
    head = {
      h,
      above: 0,
      below: 0,
      render: entityHero(ctx, key, item, h, gapBelow("third"), sizes, E("heroLines", "half")),
    };
  } else {
    const h = E("heroStripHeight");
    head = { h, above: 0, below: 0, render: (y) => entityByline(ctx, key, item, y, h, true) };
  }
  const roster = entityRosterBlock(
    ctx,
    key,
    items.map((item) => entityInk(ctx, item)),
    pointer,
    places,
    perRow,
    ctx.padX,
  );
  if (!title) return place(ctx, [head, roster]);
  // The caption stands at the top whatever the count (round 9); hero and roster are centred
  // in the room below it.
  const top = ctx.padY + ctx.shift;
  const cap = entityCaption(ctx, key, title);
  const free = top + cap.h + cap.below;
  const bottom = ctx.size.h - ctx.padY + ctx.shift;
  const h = total([head, roster]);
  const at = free + Math.max(0, (bottom - free - h) / 2);
  const dy = at - ((ctx.size.h - h) / 2 + ctx.shift);
  return [...cap.render(top), ...place({ ...ctx, shift: ctx.shift + dy }, [head, roster])];
}

/**
 * The caption over the hero (the shelf's "Shelf"): the label's type, dim, centred, at the
 * pane's top padding; the hero keeps `titleGap` below it.
 */
function entityCaption(ctx: Ctx, key: string, title: string): Block {
  const w = ctx.size.w - 2 * ctx.padX;
  const r = fit(ctx, run("label", typeSizes("label", ctx.step)[0] ?? 15, ctx.colors.dim, title), w);
  const lh = lineHeight("label", r.size);
  return {
    h: lh,
    above: 0,
    below: E("titleGap"),
    render: (y) => [{ ...textDraw(ctx.padX, y, w, lh, [[r]], "center"), key: `${key}/title` }],
  };
}

/**
 * The roster: up to `places` cells, `perRow` to a row from `x0`, an icon per item, "+N" in the
 * last place when more come; with a `pointer`, the bar under the pointed one (under "+N" for an
 * item without an icon). Without a pointer the rows are a column apart (square cells).
 */
function entityRosterBlock(
  ctx: Ctx,
  key: string,
  items: ReturnType<typeof entityInk>[],
  pointer: number | undefined,
  places: number,
  perRow: number,
  x0: number,
): Block {
  const n = items.length;
  const more = n > places;
  const icons = more ? places - 1 : n;
  const cells = more ? places : n;
  const rows = Math.ceil(cells / perRow);
  const icon = E("icon");
  const col = E("column");
  const [rowH, rowGap] =
    pointer === undefined
      ? [icon, col - icon]
      : [icon + E("pointerGap") + E("pointerHeight"), E("rowGap")];
  const cell = (i: number, y: number) => ({
    x: x0 + (i % perRow) * col,
    y: y + Math.floor(i / perRow) * (rowH + rowGap),
  });
  return {
    h: rows * rowH + Math.max(0, rows - 1) * rowGap,
    // Under the hero; the column form has none.
    above: pointer === undefined ? 0 : E("rosterGap", ctx.step),
    below: 0,
    render: (y) => {
      const out: Draw[] = [];
      items.slice(0, icons).forEach((it, i) => {
        const c = cell(i, y);
        out.push(
          ...entityIcon(ctx, it, c.x + (col - icon) / 2, c.y, icon, E("badge"), [
            `${key}/item${i}/icon`,
            `${key}/item${i}/badge`,
          ]),
        );
      });
      if (more) {
        const c = cell(places - 1, y);
        const r = run("entityMore", E("more"), ctx.colors.dim, `+${n - icons}`);
        const lh = lineHeight("entityMore", r.size);
        out.push({
          ...textDraw(c.x, c.y + (icon - lh) / 2, col, lh, [[r]], "center"),
          key: `${key}/more`,
        });
      }
      if (pointer !== undefined) {
        const c = cell(Math.min(pointer, cells - 1), y);
        out.push({
          kind: "rect",
          key: `${key}/pointer`,
          x: c.x + (col - E("pointerWidth")) / 2,
          y: c.y + icon + E("pointerGap"),
          w: E("pointerWidth"),
          h: E("pointerHeight"),
          r: E("pointerRadius"),
          fill: ctx.colors.text,
        });
      }
      return out;
    },
  };
}

/**
 * How many roster cells a row has in a column (a pane taller than wide that a row of six does
 * not fit): as many as fit (the last cell's trailing gap may reach into the padding), at least
 * one. Undefined for any other pane.
 */
function entityColumnCols(ctx: Ctx): number | undefined {
  const inner = ctx.size.w - 2 * ctx.padX;
  const cols = Math.max(1, Math.floor((inner + E("column") - E("icon")) / E("column")));
  return ctx.size.w < ctx.size.h && cols < E("perRow") ? cols : undefined;
}

/**
 * A grid in a column of a horizontal stack: the roster alone, `cols` to a row, centred, as many
 * rows as the column holds, "+N" in the last place; no hero, no words, no bar.
 */
function entityColumnRoster(ctx: Ctx, key: string, items: EntityItem[], cols: number): Draw[] {
  const innerH = ctx.size.h - 2 * ctx.padY;
  const rows = Math.max(1, Math.floor(Math.max(0, innerH - E("icon")) / E("column")) + 1);
  const innerW = ctx.size.w - 2 * ctx.padX;
  const x0 = ctx.padX + (innerW - cols * E("column")) / 2;
  return place(ctx, [
    entityRosterBlock(
      ctx,
      key,
      items.map((item) => entityInk(ctx, item)),
      undefined,
      rows * cols,
      cols,
      x0,
    ),
  ]);
}

/** Below a half: the kind icon, "N agents", a badge with a number per state that matters. */
/** What a grid stands for (`count`, #316's review: the hub's shared cap may send fewer items). */
interface GridCount {
  n: number;
  question: number;
  cross: number;
  check: number;
}

/** The `count` prop as the core reads it (`GridCount`): absent unless an object with n ≥ 1. */
function gridCount(v: unknown): GridCount | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const int = (x: unknown) =>
    typeof x === "number" && Number.isInteger(x) && x >= 0 ? Math.min(x, 65535) : null;
  const n = int(o.n);
  if (n === null || n < 1) return null;
  const part = (k: string) => (o[k] === undefined ? 0 : int(o[k]));
  const [question, cross, check] = [part("question"), part("cross"), part("check")];
  if (question === null || cross === null || check === null) return null;
  return { n, question, cross, check };
}

function entityCount(
  ctx: Ctx,
  key: string,
  items: EntityItem[],
  title: string | null,
  total: GridCount | null,
): Draw[] {
  // What the grid stands for: the hub's count, else the items.
  const count = total?.n ?? items.length;
  const c = ctx.colors;
  const x = ctx.padX;
  const w = ctx.size.w - 2 * ctx.padX;
  const isz = metric("Icon", "size");
  const y = (ctx.size.h - isz) / 2 + ctx.shift;
  const out: Draw[] = [
    {
      kind: "glyph",
      key: "byline/icon",
      glyph: kindGlyph(ctx.root.kind, isz),
      x,
      y,
      w: isz,
      h: isz,
      colors: { body: c.text, cut: c.background },
    },
  ];
  const states: [BadgeMark, string, string][] = [
    ["question", c.accent, c.onAccent],
    ["cross", c.accent, c.onAccent],
    ["check", c.text, c.background],
  ];
  const pairs = states
    .map(([b, fill, ink]) => ({
      b,
      fill,
      ink,
      k: total
        ? total[b as "question" | "cross" | "check"]
        : items.filter((i) => entityBadge(i) === b).length,
    }))
    .filter((p) => p.k > 0)
    .map((p) => ({ ...p, r: run("headlineSmall", E("countNumber"), c.text, String(p.k)) }));
  const cb = E("countBadge");
  const ring = (cb * 6) / 48;
  const pairW = (r: Run) => cb + ring + E("countPairGap") + width(ctx, r);
  const all =
    pairs.reduce((s, p) => s + pairW(p.r), 0) + Math.max(0, pairs.length - 1) * E("countGap");
  let px = x + w - all;
  pairs.forEach((p, i) => {
    out.push(
      entityBadgeDraw(
        ctx,
        `${key}/count${i}/badge`,
        p.b,
        p.fill,
        p.ink,
        cb,
        px,
        y + (isz - cb) / 2,
      ),
    );
    const nx = px + cb + ring + E("countPairGap");
    const lh = lineHeight("headlineSmall", p.r.size);
    const nw = width(ctx, p.r);
    out.push({
      ...textDraw(nx, y + (isz - lh) / 2, nw + 1, lh, [[p.r]]),
      key: `${key}/count${i}/number`,
    });
    px = nx + nw + E("countGap");
  });
  const nx = x + isz + metric("Icon", "gap");
  const room = x + w - all - (pairs.length ? E("countGap") : 0) - nx;
  const words = run(
    "label",
    typeSizes("label", ctx.step)[0] ?? 15,
    c.text,
    countWords(ctx.root.kind, count),
  );
  const name =
    // "openshrimp 2" (#316): which grid first, cut to make room, the number never cut.
    title !== null
      ? titledCount(ctx, words, title, count, room)
      : // "6 agents"; where that does not fit beside the badges, the number alone, then cut.
        width(ctx, words) <= room
        ? words
        : fit(ctx, { ...words, text: String(count) }, room);
  const lh = lineHeight("label", name.size);
  out.push({
    ...textDraw(nx, y + (isz - lh) / 2, width(ctx, name) + 1, lh, [[name]]),
    key: `${key}/count`,
  });
  return out;
}

// Round 12 B. A host snapshot, deliberately separate from WidgetSpec and its props.
export interface GridAgent {
  /** Attention includes permissions. Only an explicit asking agent counts. */
  state: "asking" | "deferred" | "failed" | "done" | "working" | "quiet" | "attention";
  /** Short display line only. */
  headline: string;
  since: string;
}

export interface QuestionGrid {
  project: string;
  /** Visible agents in reading order, oldest question first. */
  agents: readonly GridAgent[];
  /** Index in this snapshot. Defaults to the first waiting agent. */
  pointer?: number;
}

const Q = (key: string) => metric("QuestionGrid", key);
const QL = (key: string) => metricList("QuestionGrid", key);
// Round 12 A changes the roster palette only. No sender option.
const WHOLE_ORANGE = false;

function questionInk(ctx: Ctx, state: GridAgent["state"]): ReturnType<typeof entityInk> {
  const c = ctx.colors;
  const badge =
    state === "asking" || state === "deferred"
      ? "question"
      : state === "done"
        ? "check"
        : state === "failed"
          ? "cross"
          : undefined;
  const loud = state === "asking" || state === "failed";
  const body =
    state === "asking" || state === "attention"
      ? c.accent
      : state === "failed"
        ? c.dim
        : state === "quiet"
          ? c.muted
          : c.text;
  return {
    kind: "agent",
    body,
    badge,
    fill: loud ? c.accent : c.text,
    ink: loud ? c.onAccent : c.background,
  };
}

/** Only the orange question head opens the pointed ask. The roster has its own hit map. */
export interface QuestionGridLayout extends Layout {
  questionHead?: Size & { x: number; y: number };
}

/** The pane surface is the bottom colour. For roster taps use rosterIn on the returned layout. */
export function layoutQuestionGrid(
  grid: QuestionGrid,
  size: Size,
  opts: Pick<LayoutOptions, "measure" | "corners">,
): QuestionGridLayout | undefined {
  const { agents } = grid;
  if (!agents.length || agents.length > E("places", "half")) return;
  const waiting = (a: GridAgent) => a.state === "asking";
  const count = agents.filter(waiting).length;
  const pointer = grid.pointer ?? Math.max(0, agents.findIndex(waiting));
  const agent = agents[pointer];
  if (!agent) return;
  const surface = waiting(agent) ? "orange" : "black";
  const step = stepFor(size);
  const corners = normalizeCorners(opts.corners);
  const ctx: Ctx = {
    step,
    size,
    corners,
    colors: surfaceColors(surface),
    measure: opts.measure,
    padX: P.padding.x,
    padY: metric("Pane", "paddingY", step),
    shift: shiftFor(corners, size),
    root: { kind: "agent" },
    hits: [],
    times: [],
  };
  const tail =
    waiting(agent) && count > 1
      ? step === "strip"
        ? `${count} ask`
        : `${agents.slice(0, pointer + 1).filter(waiting).length} of ${count}`
      : agent.since;
  let base: SurfaceName = surface;
  let head = size.h;
  let shift = ctx.shift;
  const draws: Draw[] = [];
  const perRow = E("perRow");
  const wide = size.w >= E("column") * perRow;
  const fitsRoster = size.w - 2 * ctx.padX >= E("column") * perRow;
  const open = size.h > Q("openAbove");
  if (fitsRoster && agents.length > 1 && (step === "full" || step === "half")) {
    const two = Number(agents.length > perRow);
    let inset: number;
    let places: number;
    if (step === "full") {
      head = QL("headHeight")[two]!;
      shift = QL("headInset")[two]! / 2;
      inset = QL("rosterInset")[two]!;
      places = 2 * perRow;
    } else {
      // Keep space for the question. A crowded half uses the existing +N cell.
      const height = Q(open ? "openRoster" : "halfRoster");
      inset = Q(open ? "openInset" : "halfInset");
      const extra = (E("icon") + E("pointerGap") + E("pointerHeight") + E("rowGap")) * two;
      const second = size.h - height - extra >= E("heroHeight", "full");
      head = size.h - height - P.paneGap - (second ? extra : 0);
      shift = Math.max(shift, 0);
      places = second ? 2 * perRow : perRow;
    }
    base = WHOLE_ORANGE ? surface : "black";
    const roster = { ...ctx, colors: surfaceColors(base) };
    if (base !== surface)
      draws.push({
        kind: "rect",
        key: "agents/fill",
        x: 0,
        y: 0,
        w: size.w,
        h: head,
        r: 0,
        fill: ctx.colors.background,
      });
    const icons = agents.map(({ state }) => {
      const i = questionInk(roster, state);
      if (base === "orange" && state !== "asking") {
        i.body = i.fill = color(state === "quiet" ? "track" : "orangeHalf");
      }
      return i;
    });
    draws.push(
      ...entityRosterBlock(roster, "agents", icons, pointer, places, perRow, ctx.padX).render(
        head + P.paneGap + inset,
      ),
    );
  }
  draws.push(...questionHero(ctx, grid.project, agent, tail, head, shift, wide));
  return {
    step,
    arrangement: "entities",
    questionHead: waiting(agent) ? { x: 0, y: 0, w: size.w, h: head } : undefined,
    badge: questionInk(ctx, agent.state).badge,
    surface: base,
    colors: surfaceColors(base),
    shown: [],
    draws,
    hits: [],
  };
}

function questionHero(
  ctx: Ctx,
  project: string,
  agent: GridAgent,
  tail: string,
  head: number,
  shift: number,
  wide: boolean,
): Draw[] {
  const { size, step } = ctx;
  const ic = metric("Icon", "size");
  const bh = metric("Byline", "height");
  const byline = (x: number, y: number) =>
    entityIcon(ctx, questionInk(ctx, agent.state), x, y, ic, metric("Badge", "size"), [
      "byline/icon",
      "byline/badge",
    ]);
  if (!wide) {
    const overhang = metric("Badge", "right") + (metric("Badge", "size") * 6) / 48;
    return byline((size.w - ic - overhang) / 2, (size.h - ic) / 2);
  }
  const x = ctx.padX;
  const w = size.w - 2 * x;
  const large = size.h > Q("openAbove");
  const gap = metric("Byline", "gapBelow", large ? "half" : "third");
  let fitted: Fitted | undefined;
  if (step !== "strip") {
    const sizes = sized(
      "headline",
      large ? "half" : "third",
      large ? QL("headLines") : metricList("Headline", "lines", "third"),
    ).filter(({ size: s, lines }) => lineHeight("headline", s) * lines <= head - bh - gap);
    if (sizes.length && step !== "quarter")
      fitted = fitText(ctx, "headline", agent.headline, sizes, w);
    if (!fitted || fitted.cut)
      fitted = fitText(
        ctx,
        "headlineSmall",
        agent.headline,
        [{ size: Q("smallSize"), lines: step === "quarter" ? 1 : Q("smallLines") }],
        w,
      );
  }
  // wrapCut can pad a single clipped word with an empty last line. Centre just the ink.
  if (fitted?.cut) fitted.lines = fitted.lines.filter((line) => line.some((r) => r.text));
  const height = bh + (fitted ? gap + fitted.lh * fitted.lines.length : 0);
  const free = (head - height) / 2;
  const y = free + Math.max(-free, Math.min(free, shift));
  const out = byline(x, y);
  questionLabel(ctx, out, project, tail, y);
  if (fitted) out.push({ ...textDraw(x, y + bh + gap, w, fitted.lh, fitted.lines), key: "agents" });
  return out;
}

function questionLabel(ctx: Ctx, out: Draw[], project: string, tail: string, y: number) {
  const { step, colors: c, padX: x } = ctx;
  const w = ctx.size.w - 2 * x;
  const ic = metric("Icon", "size");
  const bh = metric("Byline", "height");
  const nx = x + ic + metric("Icon", "gap");
  let room = x + w - nx;
  if (tail) {
    const r = run("time", typeSizes("time", step)[0] ?? 14, c.dim, tail);
    const tw = width(ctx, r);
    const tg = metric("Byline", "timeGap");
    if (tw + tg + ic <= room) {
      room -= tw + tg;
      out.push({ ...textDraw(x + w - tw, y, tw, bh, [[r]], "right"), key: "byline/time" });
    }
  }
  const name = fit(ctx, run("label", typeSizes("label", step)[0] ?? 15, c.text, project), room);
  out.push({ ...textDraw(nx, y, room, bh, [[name]]), key: "agents/name" });
}

// Round 12, R12Answer's first version. Only the trusted reader supplies these words.
// No WidgetSpec, option hits or reply route. The reader owns both pill actions.
export type QuestionCard =
  | { kind: "gone"; project: string }
  | {
      kind: "reading";
      project: string;
      task: string;
      position: string;
      text: string;
      options: readonly string[];
      multiple: boolean;
      hold: number;
    };

const cardMetric = (key: string) => metric("QuestionCard", key);
const pillH = metric("Overlay", "pillH");
const laterWidth = cardMetric("laterWidth");
const backWidth = metric("Overlay", "moreW");
const pillY = metric("Overlay", "pillTop");
export const questionPills = {
  later: {
    x: metricList("Overlay", "pillX")[0]! - laterWidth / 2,
    y: pillY,
    w: laterWidth,
    h: pillH,
  },
  back: { x: (P.canvas.width - backWidth) / 2, y: pillY, w: backWidth, h: pillH },
};

// Cut only between words, including when a single token would run off the screen.
function cardLines(ctx: Ctx, r: Run, w: number, limit: number) {
  const lines: string[] = [];
  const fits = (text: string) => width(ctx, { ...r, text }) <= w;
  for (const word of r.text.trim().split(/\s+/)) {
    const last = lines.at(-1);
    if (last && fits(last + " " + word)) lines[lines.length - 1] += " " + word;
    else if (lines.length < limit && fits(word)) lines.push(word);
    else {
      const end = (lines.pop() ?? "").split(" ");
      while (end.length && !fits(end.join(" ") + "…")) end.pop();
      lines.push(end.join(" ") + "…");
      break;
    }
  }
  return lines.map((text) => [{ ...r, text }]);
}

export function layoutQuestionCard(card: QuestionCard, measure: Measure): Layout {
  const reading = card.kind === "reading";
  const surface = reading ? "orange" : "black";
  const c = surfaceColors(surface);
  const x = P.padding.x;
  const size = { w: P.canvas.width, h: P.canvas.height };
  const w = size.w - 2 * x;
  const badge = reading ? "question" : undefined;
  const ctx: Ctx = {
    step: "full",
    size,
    colors: c,
    measure,
    corners: normalizeCorners(P.canvas.cornerRadius),
    padX: x,
    padY: metric("Pane", "paddingY", "full"),
    shift: 0,
    times: [],
    hits: [],
    root: { kind: "agent", badge },
  };
  const small = (text: string) => run("time", typeSizes("time", "full")[0]!, c.dim, text);
  const lh = lineHeight("time", small("").size);
  const gap = cardMetric("optionsGap");
  const bh = metric("Byline", "height");
  const below = metric("Byline", "gapBelow", "full");
  const goneSize = typeSizes("headline", "full")[1]!;
  const goneH = lineHeight("headline", goneSize);
  let y = reading ? cardMetric("top") : (size.h - bh - below - goneH - gap - lh) / 2;
  const draws = iconDraws(ctx, x, y);
  questionLabel(ctx, draws, card.project, reading ? card.position : "", y);
  y += bh;
  function block(key: string, height: number, lines: Run[][]) {
    draws.push({ ...textDraw(x, y, w, height, lines), key });
    y += height * lines.length;
  }
  if (!reading) {
    y += below;
    block("gone", goneH, [[run("headline", goneSize, c.text, "It went on")]]);
    y += gap;
    block("detail", lh, [[small("Nothing left to answer")]]);
  } else {
    const { later, back } = questionPills;
    const strokeWidth = metric("Overlay", "pillBorder");
    draws.push(
      { kind: "rect", key: "later", ...later, r: pillH / 2, stroke: c.text, strokeWidth },
      {
        ...textDraw(
          later.x,
          pillY,
          later.w,
          pillH,
          [[run("button", cardMetric("pillText"), c.text, "Later")]],
          "center",
        ),
        key: "later/label",
      },
      {
        kind: "rect",
        key: "back",
        ...back,
        r: pillH / 2,
        stroke: color("orangeHalf"),
        strokeWidth,
      },
    );
    const s = cardMetric("backSize");
    draws.push({
      kind: "glyph",
      key: "back/arrow",
      glyph: "holdBack",
      colors: { back: c.text },
      x: (size.w - s) / 2,
      y: pillY + (pillH - s) / 2,
      w: s,
      h: s,
    });
    if (card.hold > 0)
      draws.push({
        kind: "rect",
        key: "later/progress",
        x: later.x + pillH / 2,
        y: pillY + pillH - 3 * strokeWidth,
        w: (later.w - pillH) * card.hold,
        h: strokeWidth,
        r: strokeWidth / 2,
        fill: c.text,
      });
    block("task", lh, cardLines(ctx, small(card.task), w, 1));
    y += cardMetric("taskGap");

    // Keep a label together and carry "or" onto its line (R12Answer).
    const options: Run[][] = [];
    for (const [i, label] of card.options.entries()) {
      const last = i > 0 && i === card.options.length - 1 && !card.multiple;
      const previous = options.at(-1)?.[0];
      const next = (last ? "or " : "") + label.trim().replace(/\s+/g, " ");
      const joined = previous && previous.text + (last ? " " : " · ") + next;
      if (previous && joined && width(ctx, small(joined)) <= w) previous.text = joined;
      else options.push(...cardLines(ctx, small(next), w, 1));
    }
    const room = size.h - ctx.padY - y - (options.length ? gap + options.length * lh : 0);
    const sizes = metricList("QuestionCard", "sizes");
    const text = card.text.trim().replace(/\s+/g, " ");
    for (const [i, sz] of sizes.entries()) {
      const height = metricList("QuestionCard", "lineHeights")[i]!;
      const max = Math.min(metricList("QuestionCard", "lines")[i]!, Math.floor(room / height));
      const r = run(i === sizes.length - 1 ? "label" : "headline", sz, c.text, text);
      const full = wrap(ctx, r, w, max);
      if (!full && i < sizes.length - 1) continue;
      block(
        "question",
        height,
        full ? full.map((text) => [{ ...r, text }]) : cardLines(ctx, r, w, max),
      );
      break;
    }
    if (options.length) {
      y += gap;
      block("options", lh, options);
    }
  }
  return {
    step: "full",
    arrangement: reading ? "ask" : "outcome",
    surface,
    colors: c,
    badge,
    shown: [],
    hits: [],
    draws,
  };
}
