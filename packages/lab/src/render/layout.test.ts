import { describe, expect, test } from "bun:test";
import { agentWidget, type AgentState } from "@openshrimp/hub";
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

/** The hub's agent widget, as the simulator gets it from Claude Code sessions. */
function agent(state: AgentState, label: string, detail?: string) {
  const now = Date.parse("2026-12-04T18:00:00Z");
  return resolveWidget(agentWidget({ label, state, detail }, now - 90_000), now);
}

function agentLayout(state: AgentState, label: string, size: Size, detail?: string) {
  return layoutWidget(agent(state, label, detail), size, { measure: estimateMeasure });
}

const texts = (l: ReturnType<typeof layoutWidget>) =>
  l.draws.flatMap((d) =>
    d.kind === "text" ? [d.lines.map((ln) => ln.map((r) => r.text).join(""))] : [],
  );
const types = (l: ReturnType<typeof layoutWidget>) => l.shown.map((e) => e.type).sort();

const LONG = "shrimp-firmware · spike"; // 23 characters, the hub allows 24

describe("stacked agents: you can tell which is which (keep-order over space)", () => {
  test("a long label at a third: the shrimp gives way, the label stays (cut if it must)", () => {
    const l = agentLayout("working", LONG, { w: 240, h: 79 }, "Bash");
    expect(types(l)).toEqual(["Label", "Value"]);
    const label = texts(l)
      .flat()
      .find((t) => t.startsWith("shrimp-f"));
    expect(label).toBeDefined();
    // Cut with an ellipsis, but enough left to recognise it (Label.minChars).
    expect(label!.replace("…", "").length).toBeGreaterThanOrEqual(8);
  });

  test("a long label at a quarter and at the strip stays", () => {
    for (const h of [58.5, 34]) {
      const l = agentLayout("working", LONG, { w: 240, h }, "Bash");
      expect(types(l)).toEqual(["Label", "Value"]);
    }
  });

  test("a short label keeps the shrimp at a third (R3Ladder)", () => {
    const l = agentLayout("working", "fix-auth", { w: 240, h: 79 });
    expect(types(l)).toEqual(["Label", "Shrimp", "Value"]);
  });

  test("never a later element while an earlier one is cut or dropped", () => {
    for (const state of ["working", "needs-you", "done"] as const) {
      for (const label of ["fix-auth", "openshrimp · main", LONG]) {
        for (const h of [79, 58.5, 34]) {
          const l = agentLayout(state, label, { w: 240, h }, "Allow Bash");
          const shown = types(l);
          expect(shown).toContain("Label");
          const cut = texts(l)
            .flat()
            .some((t) => t.endsWith("…"));
          if (cut) expect(shown).not.toContain("Shrimp");
        }
      }
    }
  });

  const valueSizeOf = (l: ReturnType<typeof layoutWidget>, text: string) => {
    for (const d of l.draws)
      if (d.kind === "text")
        for (const ln of d.lines) for (const r of ln) if (r.text === text) return r.size;
    return undefined;
  };

  test("rows: the value steps down before the label is cut (third and quarter)", () => {
    for (const h of [79, 58.5]) {
      const l = agentLayout("working", "api · fix-tests", { w: 240, h }, "Bash");
      expect(texts(l)).toContainEqual(["api · fix-tests"]);
      const big = valueSizeOf(agentLayout("working", "docs", { w: 240, h }), "Working")!;
      expect(valueSizeOf(l, "Working")!).toBeLessThan(big);
      expect(valueSizeOf(l, "Working")!).toBeGreaterThanOrEqual(14); // the strip's smallest
    }
  });

  test("rows: a label that fits keeps the big value (the boards' look)", () => {
    expect(valueSizeOf(agentLayout("working", "docs", { w: 240, h: 79 }), "Working")).toBe(28);
    expect(valueSizeOf(agentLayout("working", "docs", { w: 240, h: 58.5 }), "Working")).toBe(24);
  });

  const withShort = (text: string, short?: string) =>
    resolveWidget(
      {
        schemaVersion: 1,
        root: "w",
        elements: {
          w: { type: "Widget", props: { status: "working" }, children: ["v", "l"] },
          v: { type: "Value", props: { text: "Working" } },
          l: { type: "Label", props: { text, ...(short ? { short } : {}) } },
        },
      } as WidgetSpec,
      0,
    );

  test("rows: too long even beside the smallest value, the short form, then a cut", () => {
    const text = "a-rather-long-project · a-rather-long-branch";
    for (const h of [79, 58.5]) {
      const size = { w: 240, h };
      const s = layoutWidget(withShort(text, "a-rather-long"), size, { measure: estimateMeasure });
      expect(texts(s)).toContainEqual(["a-rather-long"]);
      // No short form: cut with an ellipsis, keeping more than minChars where the room allows.
      const cut = layoutWidget(withShort(text), size, { measure: estimateMeasure });
      const t = texts(cut)
        .flat()
        .find((x) => x.endsWith("…"))!;
      expect(t.length - 1).toBeGreaterThan(8);
      expect(valueSizeOf(cut, "Working")).toBe(15); // the most room for the label
    }
  });

  test("the hub gives an agent label its project name as the short form", () => {
    const l = agentLayout("working", "a-rather-long-project · a-rather-long-branch", {
      w: 240,
      h: 58.5,
    });
    // 24 characters of label never fit with the value: no short form past 12, so a cut.
    expect(
      texts(l)
        .flat()
        .some((t) => t.endsWith("…")),
    ).toBe(true);
    const w = agentWidget({ label: "openshrimp · feature/branch-name", state: "working" }, 0);
    const props = w.elements.name!.props as { short?: string };
    expect(props.short).toBe("openshrimp");
  });

  test("the strip shows a project · branch label whole when it fits, else the project", () => {
    const fits = agentLayout("working", "api · fix-tests", { w: 240, h: 34 });
    expect(texts(fits)).toContainEqual(["api · fix-tests"]);
    const tight = agentLayout("working", "openshrimp · feature/x", { w: 240, h: 34 });
    expect(
      texts(tight)
        .flat()
        .some((t) => t === "openshrimp" || t.includes("·")),
    ).toBe(true);
  });

  test("rows: needs you steps down too, and keeps the label", () => {
    const l = agentLayout("needs-you", "api · fix-tests", { w: 240, h: 58.5 }, "Allow");
    expect(texts(l)).toContainEqual(["api · fix-tests"]);
    expect(types(l)).toEqual(["Label", "Value"]);
  });

  test("two halves: the label gets its width, the value stays on one line", () => {
    const l = agentLayout("working", "openshrimp · main", { w: 240, h: 119 }, "Bash");
    expect(texts(l)).toContainEqual(["openshrimp · main"]);
    const value = l.draws.find((d) => d.kind === "text" && d.lines[0]![0]!.text === "Working");
    expect(value && value.kind === "text" && value.lines.length).toBe(1);
  });

  test("a half with a label that fits beside the shrimp keeps R3Ladder's look", () => {
    const l = agentLayout("working", "fix-auth", { w: 240, h: 119 }, "Bash");
    expect(types(l)).toEqual(["Label", "Shrimp", "Value"]);
  });

  test("needs you at half: label, the value on one line, and what it waits for", () => {
    const l = agentLayout("needs-you", "docs · feat/login", { w: 240, h: 119 }, "Allow Bash");
    expect(types(l)).toEqual(["Detail", "Label", "Value"]);
    expect(texts(l)).toContainEqual(["Needs you"]);
    expect(
      texts(l)
        .flat()
        .some((t) => t.startsWith("Allow Bash")),
    ).toBe(true);
  });

  test("needs you at a third: the label whole, the value in its short form", () => {
    const l = agentLayout("needs-you", "docs · feat/login", { w: 240, h: 79 }, "Allow Bash");
    expect(types(l)).toEqual(["Label", "Value"]);
    expect(texts(l)).toContainEqual(["docs · feat/login"]);
    expect(texts(l)).toContainEqual(["asks"]);
  });

  test("needs you at the strip says asks", () => {
    const l = agentLayout("needs-you", "docs", { w: 240, h: 34 });
    expect(texts(l)).toContainEqual(["asks"]);
    expect(texts(l)).toContainEqual(["docs"]);
  });

  test("a question still wraps; a word or two does not", () => {
    const q = layoutWidget(
      resolveWidget(
        {
          schemaVersion: 1,
          root: "w",
          elements: {
            w: { type: "Widget", props: { status: "needs-you" }, children: ["v", "l"] },
            v: { type: "Value", props: { text: "Run the migration on staging?" } },
            l: { type: "Label", props: { text: "docs" } },
          },
        } as WidgetSpec,
        0,
      ),
      { w: 240, h: 240 },
      { measure: estimateMeasure },
    );
    const value = q.draws.find((d) => d.kind === "text" && d.lines[0]![0]!.text.startsWith("Run"));
    expect(value && value.kind === "text" && value.lines.length).toBeGreaterThan(1);
    const full = agentLayout("needs-you", "docs", { w: 240, h: 240 });
    expect(texts(full)).toContainEqual(["Needs you"]);
  });
});
