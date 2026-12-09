import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/os";
import { dotColor, dotRects, dotsAt, dotScale, followDots, type DotsClock } from "./dots.ts";
import { frameOf } from "./frame.ts";
import { follow, startMotion } from "./motion.ts";
import { agentWidget } from "./sandbox.ts";

const focus = (widget: string, at: number, statuses: string[], surface = "black"): Scene =>
  ({
    profile: "square-240",
    layout: "focus",
    panes: [{ widget, size: "full", length: 240, surface }],
    dots: { at, statuses },
  }) as Scene;
const split: Scene = {
  profile: "square-240",
  layout: "stack",
  direction: "vertical",
  panes: [
    { widget: "a", size: "half", length: 119, surface: "black" },
    { widget: "b", size: "half", length: 119, surface: "orange" },
  ],
};

describe("position dots (the same numbers as shrimp_core::dots)", () => {
  test("a column centred on the right edge, the one in view the long mark", () => {
    const r = dotRects({
      at: 0,
      statuses: ["working", "notice", "needs-you", "calm", "calm"],
    });
    expect(r).toHaveLength(5);
    expect(r[0]).toEqual({ x: 223, y: 82, w: 8, h: 20 });
    expect(r[1]).toEqual({ x: 223, y: 108, w: 8, h: 8 });
    expect(r[4]!.y + r[4]!.h).toBe(158);
  });

  test("colours: the one in view and news in text, an ask in accent, the rest quiet", () => {
    const d = { at: 1, statuses: ["needs-you", "calm", "notice", "working"] } as const;
    const on = (s: "black" | "white" | "orange") =>
      [0, 1, 2, 3].map((i) => dotColor({ ...d, statuses: [...d.statuses] }, i, s).toUpperCase());
    expect(on("black")).toEqual(["#FF6A3D", "#F4EFE8", "#F4EFE8", "#8A8580"]);
    expect(on("white")).toEqual(["#FF6A3D", "#000000", "#000000", "#B4AEA6"]);
    expect(on("orange")).toEqual(["#000000", "#000000", "#000000", "#C9502C"]);
  });

  test("brief: all for 2 s, shrinking in 0.2 s, then only the asks, never the one in view", () => {
    const c = followDots(undefined, focus("a", 0, ["calm", "needs-you", "notice"]), 1000)!;
    const at = (t: number) => [0, 1, 2].map((i) => dotScale(c, i, "brief", t));
    expect(at(1000)).toEqual([1, 1, 1]);
    expect(at(2999)).toEqual([1, 1, 1]);
    expect(at(3100)).toEqual([0.5, 1, 0.5]);
    expect(at(3200)).toEqual([0, 1, 0]);
    expect(dotScale(c, 2, "always", 9000)).toBe(1);
    expect(dotScale(c, 1, "off", 1000)).toBe(0);
    const onTheAsk = followDots(c, focus("b", 1, ["calm", "needs-you", "notice"]), 5000)!;
    expect([0, 1, 2].map((i) => dotScale(onTheAsk, i, "brief", 9000))).toEqual([0, 0, 0]);
  });

  test("a move and arriving in focus start the brief; an ask elsewhere does not", () => {
    let c: DotsClock | undefined = followDots(undefined, split, 0);
    expect(c).toBeUndefined();
    c = followDots(c, focus("a", 0, ["calm", "calm"]), 100);
    expect(c!.since).toBe(100);
    c = followDots(c, focus("a", 0, ["calm", "needs-you"]), 5000);
    expect(c!.since).toBe(100);
    c = followDots(c, focus("b", 1, ["calm", "needs-you"]), 6000);
    expect(c!.since).toBe(6000);
  });

  test("the simulator's memory carries the clock; dots drawn at rest leave out hidden ones", () => {
    const a = agentWidget("a", "working", 0);
    const b = agentWidget("b", "needs-you", 0);
    let m = startMotion(split, { a, b }, 0);
    expect(m.dots).toBeUndefined();
    const s = focus("a", 0, ["working", "needs-you"], "grey");
    m = follow(m, s, { a, b }, 1000);
    expect(m.dots?.since).toBe(1000);
    const frame = frameOf(s);
    expect(dotsAt(m.dots, frame, 1500)).toHaveLength(2);
    const rest = dotsAt(m.dots, frame, 9000);
    expect(rest).toHaveLength(1);
    expect(rest[0]!.color.toUpperCase()).toBe("#FF6A3D");
    expect(dotsAt(m.dots, frame, 9000, "off")).toEqual([]);
  });
});
