import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/os";
import { scenarios, validateScenario, type WidgetSpec } from "@openshrimp/schema";
import { estimateMeasure } from "../render/measure.ts";
import { movingContent, paneContent, restContent } from "./content.ts";
import { cornersOf, frameOf, interpolate, type Frame } from "./frame.ts";
import { follow, frameAt, layersAt, startMotion } from "./motion.ts";

const measure = estimateMeasure;
const outcomes = validateScenario(scenarios.outcomes).scenario!;
/** An error that needs you: a Choice with two buttons. */
const ask = outcomes.widgets["deploy-failed"] as WidgetSpec;
const other = outcomes.widgets.sent as WidgetSpec;

const focus: Scene = {
  profile: "square-240",
  layout: "focus",
  panes: [{ widget: "ask", size: "full", length: 240, surface: "orange" }],
};
const split: Scene = {
  profile: "square-240",
  layout: "stack",
  direction: "vertical",
  panes: [
    { widget: "other", size: "half", length: 119, surface: "black" },
    { widget: "ask", size: "half", length: 119, surface: "orange" },
  ],
};
const layer = { spec: ask, mix: 1 };
const pane = (s: Scene, t: number) =>
  interpolate(frameOf(focus), frameOf(s), t).panes.find((p) => p.widget === "ask")!;

describe("touch targets in motion", () => {
  test("a pane can be touched all through its move; targets travel with their buttons", () => {
    const rest = restContent(frameOf(focus).panes[0]!, layer, 0, measure).hits;
    const end = restContent(frameOf(split).panes[1]!, layer, 0, measure).hits;
    expect(rest.length).toBe(2);
    expect(end.length).toBe(2);
    const start = movingContent(pane(split, 0), layer, 0, "morph", measure).hits;
    expect(start).toEqual(rest);
    let last = start[0]!.y;
    for (const t of [0.2, 0.4, 0.6, 0.8, 0.99]) {
      const hits = movingContent(pane(split, t), layer, 0, "morph", measure).hits;
      expect(hits.map((h) => h.value)).toEqual(rest.map((h) => h.value));
      // In pane coordinates, between the two ends.
      const y = hits[0]!.y;
      const [lo, hi] = [Math.min(rest[0]!.y, end[0]!.y), Math.max(rest[0]!.y, end[0]!.y)];
      expect(y).toBeGreaterThanOrEqual(lo - 1e-9);
      expect(y).toBeLessThanOrEqual(hi + 1e-9);
      last = y;
    }
    expect(last).toBeCloseTo(end[0]!.y, 0);
  });
});

describe("corners in motion", () => {
  test("a pane that arrives or leaves lays out its content for its rest corners", () => {
    const a = frameOf(focus);
    const b = frameOf({ ...focus, panes: [{ ...focus.panes[0]!, widget: "other" }] });
    const mid = interpolate(a, b, 0.3);
    const leaving = mid.panes.find((p) => p.widget === "ask")!;
    // The pane is no longer the full screen, its content is still laid out for it.
    expect(cornersOf(leaving.rect)).not.toEqual(cornersOf(a.panes[0]!.rect));
    expect(leaving.corners).toEqual(cornersOf(a.panes[0]!.rect));
    const drawn = restContent(leaving, layer, 0, measure).items;
    const atRest = restContent(a.panes[0]!, layer, 0, measure).items;
    const dy = (leaving.rect.h - 240) / 2;
    expect(drawn.map((i) => ("y" in i.draw ? i.draw.y - dy : 0))).toEqual(
      atRest.map((i) => ("y" in i.draw ? i.draw.y : 0)),
    );
  });
});

describe("a move that interrupts another", () => {
  test("starts from what the pane showed, not from a layout", () => {
    const widgets = { ask, other };
    let m = startMotion(focus, widgets, 0);
    m = follow(m, split, widgets, 1000);
    const mid = 1000 + m.transition.ms * 0.4;
    const ask0 = (f: Frame) => f.panes.find((x) => x.widget === "ask")!;
    const shown = paneContent(
      ask0(frameAt(m.transition, mid)),
      layersAt(m, mid, false, true).get("ask")!,
      0,
      "morph",
      measure,
    );
    m = follow(m, focus, widgets, mid);
    const l = layersAt(m, mid, false, true).get("ask")!;
    expect(l.start).toBeDefined();
    const next = movingContent(ask0(frameAt(m.transition, mid)), l, 0, "morph", measure);
    const visible = (items: typeof next.items) =>
      items.filter((i) => i.opacity > 0).map((i) => [i.key.replace(/~.*$/, ""), i.opacity]);
    expect(visible(next.items)).toEqual(visible(shown.items));
    // Its touch targets are where they were too.
    expect(next.hits).toEqual(shown.hits);
  });
});
