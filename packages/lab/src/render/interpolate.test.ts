import { describe, expect, test } from "bun:test";
import { resolveWidget, type WidgetSpec } from "@openshrimp/schema";
import { ease } from "../sim/frame.ts";
import { agentWidget } from "../sim/sandbox.ts";
import type { Draw, TextDraw } from "./draw.ts";
import {
  fadeIn,
  fadeOut,
  interpolateContent,
  mixColor,
  similar,
  type ContentEnd,
  type Item,
} from "./interpolate.ts";
import { layoutWidget, type Size } from "./layout.ts";
import { estimateMeasure } from "./measure.ts";

const measure = estimateMeasure;

function end(spec: WidgetSpec, size: Size): ContentEnd {
  const draws = layoutWidget(resolveWidget(spec, 0), size, { measure }).draws;
  return { draws, size, pane: size };
}

const working = agentWidget("api", "working", 0);
const full = end(working, { w: 240, h: 240 });
const half = end(working, { w: 240, h: 119 });
const lerpSize = (a: Size, b: Size, k: number) => ({
  w: a.w + (b.w - a.w) * k,
  h: a.h + (b.h - a.h) * k,
});
const at = (a: ContentEnd, b: ContentEnd, k: number, mode: "morph" | "fade" = "morph") =>
  interpolateContent(a, b, lerpSize(a.pane, b.pane, k), k, { mode, measure });
const draws = (items: Item[]) => items.map((i) => i.draw);

/** Where a text item's first line is drawn now (its box after the scale). */
function box(it: Item) {
  const d = it.draw as TextDraw;
  const o = it.origin ?? { x: d.x, y: d.y };
  const ink = Math.max(
    ...d.lines.map((l) =>
      l.reduce((s, r) => s + measure(r.text, r.size, r.weight, r.letterSpacing), 0),
    ),
  );
  const x0 =
    d.align === "left" ? d.x : d.align === "right" ? d.x + d.w - ink : d.x + (d.w - ink) / 2;
  return {
    x: o.x + (x0 - o.x) * it.scale,
    y: o.y + (d.y - o.y) * it.scale,
    w: ink * it.scale,
    size: (d.lines[0]?.[0]?.size ?? 0) * it.scale,
  };
}

describe("display list keys", () => {
  test("every draw has a key, unique in its list", () => {
    for (const status of ["working", "notice", "needs-you", "calm"] as const) {
      for (const h of [240, 119, 79, 59, 34]) {
        const list = end(agentWidget("api", status, 0), { w: 240, h }).draws;
        const keys = list.map((d) => d.key);
        expect(keys.every((k) => typeof k === "string" && k.length > 0)).toBe(true);
        expect(new Set(keys).size).toBe(keys.length);
      }
    }
  });

  test("the same element keeps its key at every size", () => {
    const keys = (h: number) => new Set(end(working, { w: 240, h }).draws.map((d) => d.key));
    for (const k of ["name", "headline", "byline/icon", "byline/time"]) {
      expect(keys(240).has(k)).toBe(true);
      expect(keys(119).has(k)).toBe(true);
    }
  });
});

describe("interpolateContent", () => {
  test("at 0 it is the start's list, at 1 the end's, exactly", () => {
    for (const mode of ["morph", "fade"] as const) {
      expect(draws(at(full, half, 0, mode))).toEqual(full.draws);
      expect(draws(at(full, half, 1, mode))).toEqual(half.draws);
      expect(at(full, half, 1, mode).every((i) => i.opacity === 1 && i.scale === 1)).toBe(true);
    }
  });

  test("a layout centred in a larger pane is offset at both ends", () => {
    const a = { ...full, pane: { w: 240, h: 260 } };
    const items = interpolateContent(a, half, { w: 240, h: 260 }, 0, { mode: "morph", measure });
    expect(items.map((i) => (i.draw as { y: number }).y)).toEqual(
      full.draws.map((d) => (d as { y: number }).y + 10),
    );
  });

  test("morph: a text in both moves and scales continuously, its size monotonic", () => {
    // A value that reads the same at both ends: 72 at full, 48 at half.
    const timer = {
      schemaVersion: 2,
      root: "w",
      elements: {
        w: { type: "Widget", props: { status: "calm", kind: "timer" }, children: ["state", "n"] },
        state: { type: "Value", props: { text: "12:40" } },
        n: { type: "Label", props: { text: "Pasta" } },
      },
    } as WidgetSpec;
    const full = end(timer, { w: 240, h: 240 });
    const half = end(timer, { w: 240, h: 119 });
    const frames = 30;
    let prev: ReturnType<typeof box> | undefined;
    const sizes: number[] = [];
    for (let i = 0; i <= frames; i++) {
      const k = ease(i / frames);
      const item = at(full, half, k).find((it) => it.key === "state")!;
      expect(item.opacity).toBe(1);
      const b = box(item);
      sizes.push(b.size);
      if (prev) {
        const dk = k - ease((i - 1) / frames);
        // No jump: each frame moves at most what the eased progress allows (plus rounding).
        const start = box(at(full, half, 0).find((it) => it.key === "state")!);
        const stop = box(at(full, half, 1).find((it) => it.key === "state")!);
        expect(Math.abs(b.x - prev.x)).toBeLessThanOrEqual(Math.abs(stop.x - start.x) * dk + 0.5);
        expect(Math.abs(b.y - prev.y)).toBeLessThanOrEqual(Math.abs(stop.y - start.y) * dk + 2);
        expect(Math.abs(b.w - prev.w)).toBeLessThanOrEqual(Math.abs(stop.w - start.w) * dk + 0.5);
      }
      prev = b;
    }
    const down = sizes.every((s, i) => i === 0 || s <= sizes[i - 1]! + 1e-9);
    const up = sizes.every((s, i) => i === 0 || s >= sizes[i - 1]! - 1e-9);
    expect(down || up).toBe(true);
    expect(sizes[0]).toBeGreaterThan(sizes.at(-1)!);
  });

  test("morph: shapes and glyphs in both move between their boxes", () => {
    const mid = at(full, half, 0.5).find((i) => i.key === "byline/icon")!.draw as Draw & {
      x: number;
      w: number;
    };
    const a = full.draws.find((d) => d.key === "byline/icon") as typeof mid;
    const b = half.draws.find((d) => d.key === "byline/icon") as typeof mid;
    expect(mid.x).toBeCloseTo((a.x + b.x) / 2, 6);
    expect(mid.w).toBeCloseTo((a.w + b.w) / 2, 6);
  });

  test("morph: what only one end has fades out or in", () => {
    // The detail shows at full only.
    expect(half.draws.some((d) => d.key === "detail")).toBe(false);
    const detail = (k: number) => at(full, half, k).find((i) => i.key === "detail");
    expect(detail(0)!.opacity).toBe(1);
    expect(detail(0.25)!.opacity).toBeCloseTo(fadeOut(0.25), 9);
    expect(detail(0.7)).toBeUndefined();
  });

  test("morph: a text that reads differently cross-fades in place, scaled alike", () => {
    const ask = agentWidget("api", "needs-you", 0);
    const a = end(ask, { w: 240, h: 34 }); // the strip: the question on one line, small
    const b = end(ask, { w: 240, h: 240 }); // full: the question on two lines
    const ta = a.draws.find((d) => d.key === "headline") as TextDraw;
    const tb = b.draws.find((d) => d.key === "headline") as TextDraw;
    expect(ta.lines[0]![0]!.text).not.toBe(tb.lines[0]![0]!.text);
    const k = 0.5;
    const items = at(a, b, k).filter((i) => i.key.startsWith("headline"));
    expect(items.map((i) => i.key).sort()).toEqual(["headline", "headline~out"]);
    const [out, inn] = [
      items.find((i) => i.key === "headline~out")!,
      items.find((i) => i.key === "headline")!,
    ];
    expect(out.opacity).toBeCloseTo(fadeOut(k), 9);
    expect(inn.opacity).toBeCloseTo(fadeIn(k), 9);
    // Both are drawn at the same in-between size, about the same point.
    expect(box(out).size).toBeCloseTo(box(inn).size, 9);
    expect(out.origin).toEqual(inn.origin!);
  });

  test("fade: the old list fades out over the first part, the new in over the last", () => {
    const k = 0.3;
    const items = at(full, half, k, "fade");
    expect(items.filter((i) => i.key.endsWith("~out")).every((i) => i.opacity === fadeOut(k))).toBe(
      true,
    );
    expect(items.some((i) => !i.key.endsWith("~out"))).toBe(fadeIn(k) > 0);
    expect(fadeOut(0.5) + fadeIn(0.5)).toBeLessThan(0.5);
  });

  test("a content change in place: what did not change stays put, at full opacity", () => {
    const a = end(agentWidget("api", "working", 0), { w: 240, h: 79 });
    const b = end(agentWidget("api", "notice", 0), { w: 240, h: 79 });
    const label = at(a, b, 0.5).filter((i) => i.key === "name");
    expect(label).toHaveLength(1);
    expect(label[0]!.opacity).toBe(1);
  });

  test("colours mix in sRGB; texts that mostly agree are similar", () => {
    expect(mixColor("#000000", "#FFFFFF", 0.5)).toBe("#808080");
    expect(mixColor("#123456", "#abcdef", 0)).toBe("#123456");
    expect(mixColor("#123456", "#abcdef", 1)).toBe("#abcdef");
    expect(similar("12 files changed · tests…", "12 files changed · tes…")).toBe(true);
    expect(similar("asks", "Run migration?")).toBe(false);
  });
});
