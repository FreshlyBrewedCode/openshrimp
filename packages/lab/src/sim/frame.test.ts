import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/os";
import { tokens } from "@openshrimp/schema";
import {
  cornersOf,
  cubicBezier,
  ease,
  frameOf,
  interpolate,
  paneKey,
  separatorsOf,
  transitionMs,
  type Frame,
  type FramePane,
} from "./frame.ts";

const focus = (widget: string, surface: Scene["panes"][0]["surface"] = "black"): Scene => ({
  profile: "square-240",
  layout: "focus",
  panes: [{ widget, size: "full", length: 240, surface }],
});
const peeking: Scene = {
  ...focus("pasta"),
  peek: { widget: "ask", edge: "bottom", size: "strip", length: 34, surface: "orange" },
};
const split: Scene = {
  profile: "square-240",
  layout: "stack",
  direction: "vertical",
  panes: [
    { widget: "pasta", size: "half", length: 119, surface: "black" },
    { widget: "ask", size: "half", length: 119, surface: "orange" },
  ],
};
const thirds: Scene = {
  profile: "square-240",
  layout: "stack",
  direction: "vertical",
  panes: [
    { widget: "pasta", size: "third", length: 79, surface: "black" },
    { widget: "ask", size: "third", length: 79, surface: "orange" },
    { widget: "door", size: "third", length: 78, surface: "white" },
  ],
};
const accordion: Scene = {
  profile: "square-240",
  layout: "accordion",
  direction: "vertical",
  panes: [
    { widget: "pasta", size: "strip", length: 34, surface: "black" },
    { widget: "api", size: "half", length: 132, surface: "white", open: true },
    { widget: "web", size: "strip", length: 34, surface: "grey" },
    { widget: "docs", size: "strip", length: 34, surface: "grey" },
  ],
};
const quarters: Scene = {
  ...accordion,
  layout: "stack",
  panes: accordion.panes.map((p, i) => {
    const { open: _, ...rest } = p;
    return { ...rest, size: "quarter" as const, length: i < 2 ? 59 : 58 };
  }),
};
const empty: Scene = { profile: "square-240", layout: "focus", panes: [] };

const pane = (f: Frame, id: string): FramePane => {
  const p = f.panes.find((x) => x.widget === id);
  if (!p) throw new Error(`no pane ${id}`);
  return p;
};

/** Panes along the vertical axis tile the canvas: no holes, no overlaps (peeks aside). */
function expectTiled(f: Frame) {
  const rects = f.panes
    .filter((p) => !p.peek)
    .map((p) => p.rect)
    .sort((a, b) => a.y - b.y);
  expect(rects[0]!.y).toBeCloseTo(0, 6);
  for (let i = 0; i + 1 < rects.length; i++) {
    const gap = rects[i + 1]!.y - (rects[i]!.y + rects[i]!.h);
    expect(gap).toBeGreaterThanOrEqual(-1e-9);
    expect(gap).toBeLessThanOrEqual(2 + 1e-9);
  }
  const last = rects.at(-1)!;
  expect(last.y + last.h).toBeCloseTo(240, 6);
}

describe("easing", () => {
  test("is the boards' curve from tokens.json, monotone, 0 and 1 at the ends", () => {
    expect(tokens.motion.easing).toEqual([0.65, 0, 0.2, 1]);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    let last = 0;
    for (let i = 1; i <= 100; i++) {
      const v = ease(i / 100);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
    // A slow start and a long soft landing.
    expect(ease(0.25)).toBeLessThan(0.15);
    expect(ease(0.75)).toBeGreaterThan(0.9);
  });

  test("matches a linear curve when the control points lie on the diagonal", () => {
    const linear = cubicBezier(0.25, 0.25, 0.75, 0.75);
    for (const x of [0.1, 0.33, 0.5, 0.9]) expect(linear(x)).toBeCloseTo(x, 5);
  });
});

describe("frameOf", () => {
  test("stacks panes along the axis with the pane gap", () => {
    const f = frameOf(thirds);
    expect(f.panes.map((p) => p.rect)).toEqual([
      { x: 0, y: 0, w: 240, h: 79 },
      { x: 0, y: 81, w: 240, h: 79 },
      { x: 0, y: 162, w: 240, h: 78 },
    ]);
    expect(separatorsOf(f)).toEqual([
      { x: 0, y: 79, w: 240, h: 2 },
      { x: 0, y: 160, w: 240, h: 2 },
    ]);
  });

  test("puts a peek over the focused pane's bottom edge, last", () => {
    const f = frameOf(peeking);
    expect(f.panes.map((p) => p.widget)).toEqual(["pasta", "ask"]);
    expect(pane(f, "ask")).toMatchObject({ peek: "bottom", rect: { x: 0, y: 206, w: 240, h: 34 } });
    expect(separatorsOf(f)).toEqual([]);
  });

  test("horizontal stacks run left to right", () => {
    const f = frameOf({ ...split, direction: "horizontal" });
    expect(pane(f, "ask").rect).toEqual({ x: 121, y: 0, w: 119, h: 240 });
  });

  test("the empty screen has no panes", () => {
    expect(frameOf(empty)).toMatchObject({ layout: "empty", panes: [] });
  });
});

describe("cornersOf", () => {
  test("rounds only the corners a pane reaches", () => {
    expect(cornersOf({ x: 0, y: 0, w: 240, h: 240 })).toEqual({ tl: 46, tr: 46, br: 46, bl: 46 });
    expect(cornersOf({ x: 0, y: 0, w: 240, h: 79 })).toEqual({ tl: 46, tr: 46, br: 0, bl: 0 });
    expect(cornersOf({ x: 0, y: 81, w: 240, h: 79 })).toEqual({ tl: 0, tr: 0, br: 0, bl: 0 });
    expect(cornersOf({ x: 121, y: 0, w: 119, h: 240 })).toEqual({ tl: 0, tr: 46, br: 46, bl: 0 });
  });
});

describe("interpolate", () => {
  test("is the start at 0 and the end at 1", () => {
    const a = frameOf(split);
    const b = frameOf(thirds);
    expect(interpolate(a, b, 1)).toBe(b);
    const start = interpolate(a, b, 0);
    expect(pane(start, "pasta").rect).toEqual(pane(a, "pasta").rect);
    expect(pane(start, "ask").rect).toEqual(pane(a, "ask").rect);
  });

  test("the peek rises from the bottom edge at its own length", () => {
    const a = frameOf(focus("pasta"));
    const b = frameOf(peeking);
    const rect = (t: number) => pane(interpolate(a, b, t), "ask").rect;
    expect(rect(0)).toEqual({ x: 0, y: 240, w: 240, h: 34 });
    expect(rect(0.5).h).toBe(34);
    expect(rect(0.5).y).toBeGreaterThan(206);
    expect(rect(0.5).y).toBeLessThan(240);
    // The focused pane stays put under it.
    expect(pane(interpolate(a, b, 0.5), "pasta").rect).toEqual({ x: 0, y: 0, w: 240, h: 240 });
  });

  test("a settling peek moves into its half, over the shrinking focus pane", () => {
    const a = frameOf(peeking);
    const b = frameOf(split);
    const mid = interpolate(a, b, 0.5);
    const ask = pane(mid, "ask");
    expect(ask.peek).toBe("bottom");
    expect(mid.panes.at(-1)!.widget).toBe("ask");
    expect(ask.rect.y).toBeLessThan(206);
    expect(ask.rect.y).toBeGreaterThan(121);
    expect(ask.rect.y + ask.rect.h).toBeCloseTo(240, 6);
    expect(pane(mid, "pasta").rect.h).toBeLessThan(240);
    // Its surface travels with it: no cross-fade.
    expect(ask.from).toBeUndefined();
  });

  test("a third pane grows from the bottom edge while the split makes room", () => {
    const a = frameOf(split);
    const b = frameOf(thirds);
    expect(pane(interpolate(a, b, 0), "door").rect).toEqual({ x: 0, y: 240, w: 240, h: 0 });
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) expectTiled(interpolate(a, b, t));
  });

  test("a pane grows to focus keeping its surface; the others shrink to the edges", () => {
    const a = frameOf(accordion);
    const b = frameOf(focus("api", "white"));
    expect(pane(interpolate(a, b, 0.999), "pasta").rect.h).toBeLessThan(0.1);
    for (const t of [0.2, 0.5, 0.8]) {
      const f = interpolate(a, b, t);
      expectTiled(f);
      expect(pane(f, "api").surface).toBe("white");
      expect(pane(f, "api").from).toBeUndefined();
    }
    // Panes above shrink into the top edge, panes below into the bottom edge.
    const end = interpolate(a, b, 0.9999);
    expect(pane(end, "pasta").rect.y).toBeCloseTo(0, 2);
    expect(pane(end, "docs").rect.y).toBeCloseTo(240, 2);
  });

  test("the accordion opens: equal panes fold to strips, the open pane takes the rest", () => {
    const a = frameOf(quarters);
    const b = frameOf(accordion);
    expect(transitionMs(a, b)).toBe(tokens.motion.durations.accordion);
    let last = 0;
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const f = interpolate(a, b, t);
      expectTiled(f);
      const h = pane(f, "api").rect.h;
      expect(h).toBeGreaterThan(last);
      last = h;
    }
  });

  test("dismissing the last widget shrinks it into the bottom edge; the first one grows from it", () => {
    const a = frameOf(focus("pasta"));
    const b = frameOf(empty);
    expect(pane(interpolate(a, b, 0.999), "pasta").rect.y).toBeGreaterThan(239);
    expect(pane(interpolate(b, a, 0), "pasta").rect).toEqual({ x: 0, y: 240, w: 240, h: 0 });
  });

  test("a surface change cross-fades over motion.durations.surface", () => {
    const a = frameOf(quarters);
    const b = frameOf({
      ...quarters,
      panes: quarters.panes.map((p) => (p.widget === "docs" ? { ...p, surface: "orange" } : p)),
    });
    const ms = transitionMs(a, b);
    const docs = (t: number) => pane(interpolate(a, b, t, ms), "docs");
    expect(docs(0)).toMatchObject({ from: "grey", surface: "orange", mix: 0 });
    expect(docs(0.5).mix).toBeGreaterThan(0);
    expect(docs(tokens.motion.durations.surface / ms).mix).toBe(1);
    expect(pane(interpolate(a, b, 0.5), "pasta").from).toBeUndefined();
  });

  test("restarting from a frame in motion continues from where the panes are", () => {
    const a = frameOf(split);
    const b = frameOf(thirds);
    const mid = interpolate(a, b, 0.4);
    const back = interpolate(mid, frameOf(split), 0);
    expect(pane(back, "door").rect).toEqual(pane(mid, "door").rect);
    expect(pane(back, "pasta").rect).toEqual(pane(mid, "pasta").rect);
    // The door, now leaving, shrinks back into the bottom edge.
    const end = interpolate(mid, frameOf(split), 0.9999);
    expect(pane(end, "door").rect.h).toBeLessThan(0.01);
  });

  test("an axis change cross-fades the two frames", () => {
    const a = frameOf({ ...quarters, direction: "horizontal" });
    const b = frameOf(accordion);
    const mid = interpolate(a, b, 0.5);
    expect(mid.panes).toHaveLength(8);
    const sum = mid.panes.filter((p) => p.widget === "api").reduce((s, p) => s + p.opacity, 0);
    expect(sum).toBeCloseTo(1, 6);
  });

  test("is pure: the same inputs give the same frame", () => {
    const a = frameOf(peeking);
    const b = frameOf(split);
    expect(interpolate(a, b, 0.37)).toEqual(interpolate(a, b, 0.37));
  });
});

describe("content fade", () => {
  test("a pane that arrives or leaves fades its content with its growth; a peek does not", () => {
    const a = frameOf(split);
    const b = frameOf(thirds);
    expect(pane(interpolate(a, b, 0), "door").content).toBe(0);
    expect(pane(interpolate(a, b, 0.5), "door").content).toBeCloseTo(ease(0.5), 6);
    expect(pane(interpolate(b, a, 0.5), "door").content).toBeCloseTo(1 - ease(0.5), 6);
    expect(pane(interpolate(b, a, 0.5), "pasta").content).toBeUndefined();
    expect(
      pane(interpolate(frameOf(focus("pasta")), frameOf(peeking), 0.5), "ask").content,
    ).toBeUndefined();
  });
});

describe("pane ends in motion", () => {
  test("a pane in both frames carries both ends and the eased progress of its rectangle", () => {
    const a = frameOf(focus("pasta"));
    const b = frameOf(split);
    const p = interpolate(a, b, 0.4).panes.find((x) => x.widget === "pasta")!;
    const pa = a.panes.find((x) => x.widget === "pasta")!;
    const pb = b.panes.find((x) => x.widget === "pasta")!;
    expect(p.ends).toEqual({
      from: { rect: pa.rect, size: { w: pa.rect.w, h: pa.rect.h }, corners: cornersOf(pa.rect) },
      to: { rect: pb.rect, size: { w: pb.rect.w, h: pb.rect.h }, corners: cornersOf(pb.rect) },
      k: ease(0.4),
    });
    expect(p.rect.h).toBeCloseTo(pa.rect.h + (pb.rect.h - pa.rect.h) * p.ends!.k, 9);
    expect(interpolate(a, b, 1).panes.every((x) => x.ends === undefined)).toBe(true);
  });

  test("a pane that leaves mid-move gets this move's ends, not the interrupted move's", () => {
    // focus → split, interrupted at 70 % by a scene without "pasta" (it leaves mid-move).
    const mid = interpolate(frameOf(focus("pasta")), frameOf(split), 0.7);
    const pastaMid = mid.panes.find((x) => x.widget === "pasta")!;
    expect(pastaMid.ends?.k).toBeCloseTo(ease(0.7), 9);
    const leaving = interpolate(mid, frameOf(focus("ask")), 0).panes.find(
      (x) => x.widget === "pasta",
    )!;
    expect(leaving.ends?.k).toBe(0);
    expect(leaving.ends?.from.rect).toEqual(pastaMid.rect);
    // A pane that leaves from rest has no ends (it is laid out at its own size).
    const rest = interpolate(frameOf(split), frameOf(focus("ask")), 0.3).panes.find(
      (x) => x.widget === "pasta",
    )!;
    expect(rest.ends).toBeUndefined();
  });
});

describe("layout size in motion", () => {
  test("content keeps the start's layout until the pane reaches the target's step, then jumps once", () => {
    const a = frameOf(split);
    const b = frameOf(thirds);
    const sizes: string[] = [];
    for (let i = 0; i <= 50; i++) {
      const p = pane(interpolate(a, b, i / 50), "ask");
      sizes.push(JSON.stringify(p.layout ?? { w: p.rect.w, h: p.rect.h }));
    }
    const distinct = sizes.filter((v, i) => v !== sizes[i - 1]);
    expect(distinct).toEqual([
      JSON.stringify({ w: 240, h: 119 }),
      JSON.stringify({ w: 240, h: 79 }),
    ]);
  });

  test("a settling peek passing through quarter and third keeps its strip layout, then jumps once", () => {
    const a = frameOf(peeking);
    const b = frameOf(split);
    const sizes = new Set<string>();
    for (let i = 0; i <= 50; i++) {
      const p = pane(interpolate(a, b, i / 50), "ask");
      sizes.add(JSON.stringify(p.layout ?? { w: p.rect.w, h: p.rect.h }));
    }
    expect([...sizes]).toEqual([
      JSON.stringify({ w: 240, h: 34 }),
      JSON.stringify({ w: 240, h: 119 }),
    ]);
  });
});

describe("the shelf slides in from the left and leaves to the left (#328)", () => {
  const shelf = focus("os:shelf");
  const under = { x: 0, y: 121, w: 240, h: 119 };
  const at = (f: Frame, id: string) => f.panes.find((p) => p.widget === id)!;
  const still = (f: Frame, rest: Frame) => {
    for (const p of rest.panes) {
      expect(at(f, p.widget).rect).toEqual(p.rect);
      expect(at(f, p.widget).content ?? 1).toBe(1);
    }
    expect(separatorsOf(f)).toEqual(separatorsOf(rest));
  };

  test("opening: the panes under it stand still, whole, with their line; the shelf is on top", () => {
    const a = frameOf({ ...split, shelf: 2 });
    for (const t of [0, 0.3, 0.7]) {
      const f = interpolate(a, frameOf(shelf), t);
      const k = ease(t);
      expect(f.panes.map((p) => p.widget)).toEqual(["pasta", "ask", "os:shelf"]);
      expect(f.panes.at(-1)!.rect).toEqual({ x: -240 + 240 * k, y: 0, w: 240, h: 240 });
      expect(f.panes.at(-1)!.content ?? 1).toBe(1);
      still(f, a);
      expect(f.shelf + f.overflow).toBe(0);
    }
    expect(interpolate(a, frameOf(shelf), 1)).toEqual(frameOf(shelf));
  });

  test("closing, and bringing a widget back: what comes is there whole, the shelf goes left", () => {
    for (const to of [split, focus("pasta"), quarters]) {
      const f = interpolate(frameOf(shelf), frameOf({ ...to, shelf: 1 }), 0.4);
      expect(at(f, "os:shelf").rect.x).toBeCloseTo(-240 * ease(0.4), 6);
      expect(f.panes.at(-1)!.widget).toBe("os:shelf");
      still(f, frameOf(to));
    }
  });

  test("the empty screen: the shelf over black, and off it", () => {
    const empty = frameOf({ ...focus("x"), panes: [] });
    expect(interpolate(empty, frameOf(shelf), 0.5).panes[0]!.rect.w).toBe(240);
    expect(interpolate(frameOf(shelf), empty, 0.5).panes[0]!.rect.h).toBe(240);
  });

  test("interrupted, it goes on from where it is: closed while opening, opened while closing", () => {
    const rest = frameOf(split);
    for (const [a, b] of [
      [rest, frameOf(shelf)],
      [frameOf(shelf), rest],
    ] as const) {
      const mid = interpolate(a, b, 0.4);
      const x = at(mid, "os:shelf").rect.x;
      for (const to of [rest, frameOf(shelf)]) {
        const back = interpolate(mid, to, 0);
        expect(at(back, "os:shelf").rect.x).toBeCloseTo(x, 6);
        still(back, rest);
        const later = interpolate(mid, to, 0.5);
        still(later, rest);
        expect(later.panes.at(-1)!.widget).toBe("os:shelf");
        expect(at(later, "os:shelf").rect.x > x).toBe(to !== rest);
      }
    }
  });

  test("interrupted while closing by a widget that was not there: it arrives, nothing pops", () => {
    const mid = interpolate(frameOf(shelf), frameOf(focus("pasta")), 0.4);
    const f = interpolate(mid, frameOf(split), 0);
    expect(at(f, "ask").rect.h).toBe(0);
    expect(at(f, "pasta").rect).toEqual(at(mid, "pasta").rect);
  });

  test("a question on screen that peeks over the shelf: its pane stands, its peek is new", () => {
    const peeked: Scene = { ...shelf, peek: peeking.peek };
    const L = peeking.peek!.length;
    for (const [a, b, up] of [
      [split, peeked, ease(0.5)],
      [peeked, split, 1 - ease(0.5)],
    ] as const) {
      const f = interpolate(frameOf(a), frameOf(b), 0.5);
      expect(f.panes.map(paneKey)).toEqual(["pasta", "ask", "os:shelf~peek", "ask~peek"]);
      expect(at(f, "os:shelf").rect.h).toBe(240);
      expect(at(f, "ask").rect).toEqual(under);
      expect(f.panes.at(-1)!.rect.y).toBeCloseTo(240 - up * L, 6);
    }
    // One that peeks on both sides, or comes while the shelf slides, changes nothing.
    const f = interpolate(frameOf(peeking), frameOf(peeked), 0.5);
    expect(f.panes.map((p) => p.widget)).toEqual(["pasta", "os:shelf", "ask"]);
    const g = interpolate(interpolate(frameOf(split), frameOf(shelf), 0.4), frameOf(shelf), 0.4);
    expect(at(g, "ask").rect).toEqual(under);
  });
});
