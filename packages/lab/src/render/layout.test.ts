import { describe, expect, test } from "bun:test";
import {
  resolveWidget,
  scenarios,
  validateScenario,
  type Scenario,
  type WidgetSpec,
} from "@openshrimp/schema";
import type { RectDraw } from "./draw.ts";
import { layoutWidget, type Size } from "./layout.ts";
import { estimateMeasure } from "./measure.ts";
import { stepFor, STEPS } from "./tokens.ts";

/**
 * Collapse: which elements keep a place, in which form, at each pane size. Not pixels: text
 * widths come from a rough estimate, so these tests pin the rules, not the looks.
 */

function ladder(id: string, key: string): { widget: WidgetSpec; now: number } {
  const s = validateScenario(scenarios[id]).scenario as Scenario;
  return { widget: s.widgets[key]!, now: Date.parse(s.start) };
}

function layout(id: string, key: string, size: Size, corners = 0) {
  const { widget, now } = ladder(id, key);
  return layoutWidget(resolveWidget(widget, now), size, { measure: estimateMeasure, corners });
}

/** "Type:form" of every element that shows, sorted, per step of the ladder (240 wide). */
function shownPerStep(id: string, key: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const s of STEPS) {
    out[s.name] = layout(id, key, { w: 240, h: s.size })
      .shown.map((e) => `${e.type}:${e.form}`)
      .sort();
  }
  return out;
}

describe("the collapse ladder (R3Ladder)", () => {
  test("timer: value, label, bar, detail", () => {
    expect(shownPerStep("ladder-timer", "pasta")).toEqual({
      full: ["Bar:bar", "Detail:show", "Label:show", "Value:show"],
      half: ["Bar:bar", "Label:show", "Value:show"],
      third: ["Bar:thin", "Label:show", "Value:show"],
      quarter: ["Bar:edge", "Label:show", "Value:show"],
      strip: ["Bar:edge", "Label:show", "Value:show"],
    });
  });

  test("agent: state, name, shrimp, detail", () => {
    expect(shownPerStep("ladder-agent", "fix-auth")).toEqual({
      full: ["Detail:show", "Label:show", "Shrimp:show", "Value:show"],
      half: ["Label:show", "Shrimp:show", "Value:show"],
      third: ["Label:show", "Shrimp:show", "Value:show"],
      quarter: ["Label:show", "Value:show"],
      strip: ["Label:show", "Value:show"],
    });
  });

  test("checklist: the list, the count, the label", () => {
    expect(shownPerStep("ladder-checklist", "packing")).toEqual({
      full: ["Label:show", "List:rows", "Value:show"],
      half: ["Label:show", "List:rows", "Value:show"],
      // The next row takes the label's place; the label comes back when the list drops.
      third: ["List:next", "Value:show"],
      quarter: ["List:next", "Value:show"],
      strip: ["Label:show", "Value:show"],
    });
  });

  test("temperature: value and unit, label, detail", () => {
    expect(shownPerStep("ladder-temperature", "living-room")).toEqual({
      full: ["Detail:show", "Label:show", "Unit:show", "Value:show"],
      half: ["Label:show", "Unit:show", "Value:show"],
      third: ["Label:show", "Unit:show", "Value:show"],
      quarter: ["Label:show", "Unit:show", "Value:show"],
      strip: ["Label:show", "Value:show"],
    });
  });

  test("label above value at full and half, side by side below", () => {
    const arr = STEPS.map(
      (s) => layout("ladder-timer", "pasta", { w: 240, h: s.size }).arrangement,
    );
    expect(arr).toEqual(["column", "column", "row", "row", "row"]);
  });

  test("the strip uses the label's short form", () => {
    const l = layout("ladder-temperature", "living-room", { w: 240, h: 34 });
    const texts = l.draws.flatMap((d) =>
      d.kind === "text" ? d.lines.flat().map((r) => r.text) : [],
    );
    expect(texts).toContain("Living");
    expect(texts).not.toContain("Living room");
  });

  test("the checklist shows four rows at full, two at half, from the current one", () => {
    const rows = (h: number) =>
      layout("ladder-checklist", "packing", { w: 240, h })
        .draws.flatMap((d) => (d.kind === "text" ? d.lines.flat().map((r) => r.text) : []))
        .filter((t) => ["Passport", "Charger", "Keys", "Tickets"].includes(t));
    expect(rows(240)).toEqual(["Passport", "Charger", "Keys", "Tickets"]);
    expect(rows(120)).toEqual(["Keys", "Tickets"]);
    expect(rows(80)).toEqual(["Keys"]);
  });
});

describe("pane sizes", () => {
  test("a size takes the largest step it reaches, stack gaps included", () => {
    expect(stepFor({ w: 240, h: 240 })).toBe("full");
    expect(stepFor({ w: 240, h: 200 })).toBe("half");
    expect(stepFor({ w: 240, h: 119 })).toBe("half"); // two panes and a gap
    expect(stepFor({ w: 240, h: 78.67 })).toBe("third");
    expect(stepFor({ w: 240, h: 58.5 })).toBe("quarter"); // four panes and three gaps
    expect(stepFor({ w: 240, h: 34 })).toBe("strip");
    expect(stepFor({ w: 240, h: 20 })).toBe("strip");
  });

  test("in-between heights render with the step below them", () => {
    for (const h of [100, 150, 200, 45]) {
      const l = layout("ladder-timer", "pasta", { w: 240, h });
      expect(l.step).toBe(stepFor({ w: 240, h }));
      expect(l.shown.some((e) => e.type === "Value")).toBe(true);
    }
  });

  test("the value never drops, even in a pane too small for anything", () => {
    for (const id of ["ladder-timer", "ladder-agent", "ladder-checklist", "ladder-temperature"]) {
      const key = Object.keys((validateScenario(scenarios[id]).scenario as Scenario).widgets)[0]!;
      for (const h of [12, 34, 70, 110]) {
        expect(layout(id, key, { w: 240, h }).shown.some((e) => e.type === "Value")).toBe(true);
      }
    }
  });

  test("a narrow column keeps only value and label", () => {
    const l = layout("ladder-temperature", "living-room", { w: 58, h: 240 });
    expect(l.arrangement).toBe("narrow");
    expect(l.shown.map((e) => e.type).sort()).toEqual(["Label", "Unit", "Value"]);
  });
});

describe("the bar as the bottom edge", () => {
  test("runs between the corner radii, never under a rounded corner", () => {
    for (const [h, r] of [
      [60, 18],
      [34, 12],
      [58.5, 46],
    ] as const) {
      const l = layout("ladder-timer", "pasta", { w: 240, h }, r);
      const edge = l.draws.find(
        (d): d is RectDraw => d.kind === "rect" && d.y + d.h === h && d.r === 0,
      );
      expect(edge).toBeDefined();
      expect(edge!.x).toBe(r);
      expect(edge!.x + edge!.w).toBeLessThanOrEqual(240 - r);
    }
  });

  test("square corners (a middle pane) give the full width", () => {
    const l = layout("ladder-timer", "pasta", { w: 240, h: 60 });
    const edge = l.draws.find((d): d is RectDraw => d.kind === "rect" && d.y + d.h === 60);
    expect(edge!.x).toBe(0);
  });
});
