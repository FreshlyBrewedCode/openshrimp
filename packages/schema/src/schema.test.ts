import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { DROPS_BELOW, ELEMENTS, ELEMENT_TYPES, catalog } from "./catalog.ts";
import { generatedFiles } from "./generated.ts";
import { resolveWidget } from "./resolve.ts";
import { applyStep, validateScenario, type LiveWidgets, type Scenario } from "./scenario.ts";
import { scenarios } from "./scenarios.ts";
import { bakedFontSizes, PANE_NAMES, profile, tokens, TokensSchema } from "./tokens.ts";
import { guideExamples, widgetBrief, widgetGuide } from "./prompt.ts";
import { formatIssues, validateWidget } from "./widget.ts";

const pkg = new URL("../", import.meta.url);

describe("scenarios", () => {
  test("the index lists every file in scenarios/", () => {
    const files = readdirSync(new URL("scenarios/", pkg)).filter((f) => f.endsWith(".json"));
    expect(Object.keys(scenarios).sort()).toEqual(
      files.map((f) => f.replace(/\.json$/, "")).sort(),
    );
  });

  for (const [id, scenario] of Object.entries(scenarios)) {
    test(`${id} validates, widgets included, played to the end`, () => {
      const r = validateScenario(scenario);
      expect(formatIssues(r.issues)).toBe("");
      expect(r.ok).toBe(true);
      expect(r.scenario?.id).toBe(id);
    });
  }

  test("the agent scenario walks working -> needs-you -> working -> notice", () => {
    const s = validateScenario(scenarios["ladder-agent"]).scenario as Scenario;
    let live: LiveWidgets = {};
    const statuses: string[] = [];
    for (const step of s.timeline) {
      live = applyStep(live, step, s);
      const w = live["fix-auth"];
      const root = w?.elements[w.root];
      if (root?.type === "Widget" && statuses.at(-1) !== root.props.status)
        statuses.push(root.props.status);
    }
    expect(statuses).toEqual(["working", "needs-you", "working", "notice"]);
  });

  test("a broken timeline is reported", () => {
    const s = structuredClone(scenarios["ladder-timer"]) as { timeline: unknown[] };
    s.timeline.splice(1, 0, {
      at: 100,
      type: "update",
      widget: "pasta",
      set: { bar: { value: 3 } },
    });
    s.timeline.push({ at: 1, type: "dismiss", widget: "nobody" });
    const r = validateScenario(s);
    expect(r.ok).toBe(false);
    const text = formatIssues(r.issues);
    expect(text).toContain("before the step before it");
    expect(text).toContain('widget "pasta": "bar" (Bar): value is 3; the limit is 1.');
    expect(text).toContain('widget "nobody" is not on screen');
  });

  test("resolveWidget evaluates time values and joins detail parts", () => {
    const s = validateScenario(scenarios["ladder-agent"]).scenario as Scenario;
    const w = resolveWidget(s.widgets["fix-auth"]!, Date.parse(s.start));
    expect(w.elements.detail?.props).toEqual({ text: "npm test" });
    expect(w.elements.widget?.props).toMatchObject({ since: "1m 30s" });
    expect(w.times).toEqual(["1m 30s"]);
    const t = validateScenario(scenarios["ladder-timer"]).scenario as Scenario;
    const timer = resolveWidget(t.widgets.pasta!, Date.parse(t.start));
    expect(timer.elements.value?.props).toEqual({ text: "12:40" });
    expect(timer.times).toEqual(["12:40"]);
    expect((timer.elements.bar!.props as { value: number }).value).toBeCloseTo(0.633, 3);
    const temp = validateScenario(scenarios["ladder-temperature"]).scenario as Scenario;
    expect(resolveWidget(temp.widgets["living-room"]!, 0).elements.value?.props).toEqual({
      text: "21.5",
    });
  });
});

describe("tokens", () => {
  test("tokens.json parses and every colour reference resolves", () => {
    expect(TokensSchema.safeParse(tokens).success).toBe(true);
    for (const surface of Object.values(tokens.surfaces))
      for (const ref of Object.values(surface)) expect(tokens.colors[ref]).toBeDefined();
  });

  /** Version-1 elements whose tokens the Rust core still reads until it follows (#68). */
  const CORE_LEGACY = ["Shrimp", "Result"];

  test("the column order names elements of the catalog, each once", () => {
    const p = profile("square-240");
    for (const t of p.columnOrder)
      expect([...ELEMENT_TYPES, ...CORE_LEGACY] as readonly string[]).toContain(t);
    expect(new Set(p.columnOrder).size).toBe(p.columnOrder.length);
  });

  test("the drop table covers every element and every pane", () => {
    const p = profile();
    expect(Object.keys(p.drop).sort()).toEqual([...ELEMENT_TYPES, ...CORE_LEGACY].sort());
    for (const row of Object.values(p.drop))
      expect(Object.keys(row).sort()).toEqual([...PANE_NAMES].sort());
    expect(p.panes.map((x) => x.name)).toEqual([...PANE_NAMES]);
  });

  test("drop points match the catalog in docs/design", () => {
    expect(DROPS_BELOW).toEqual({
      Label: "strip",
      Headline: "strip",
      Value: "strip",
      Unit: "strip",
      Detail: "full",
      Bar: "strip",
      EdgeGauge: "full",
      Steps: "third",
      List: "quarter",
      Toggle: "strip",
      Choice: "third",
      Trend: "half",
      Celebrate: "full",
      ScanCode: "full",
      ShortCode: "half",
      Handoff: "strip",
      PhoneOption: "third",
    });
  });

  test("type sizes are listed largest first and stay a small set", () => {
    for (const style of Object.values(profile().type))
      for (const sizes of Object.values(style.sizes))
        expect(sizes).toEqual([...(sizes ?? [])].sort((a, b) => b - a));
    expect(bakedFontSizes().length).toBeLessThanOrEqual(24);
  });
});

describe("catalog", () => {
  test("17 elements plus the root, each with a fallback that exists", () => {
    expect(ELEMENT_TYPES).toHaveLength(17);
    expect(catalog.componentNames).toEqual(["Widget", ...ELEMENT_TYPES]);
    for (const t of ELEMENT_TYPES) {
      const fb = ELEMENTS[t].fallback;
      if (fb) expect(ELEMENT_TYPES).toContain(fb);
    }
  });

  test("the prompt mentions every element and the keep-order rule", () => {
    const prompt = catalog.prompt();
    for (const t of ELEMENT_TYPES) expect(prompt).toContain(`- ${t}: `);
    expect(prompt).toContain("keep-order");
    expect(prompt).not.toContain("repeat field");
  });

  test("the brief (show's description) names every element with its props and text limits", () => {
    const brief = widgetBrief();
    for (const t of ELEMENT_TYPES) expect(brief).toContain(`${t}{`);
    expect(brief).toContain("Label{text≤24}");
    expect(brief).toContain("Headline{text≤40}");
    expect(brief).toContain("Widget{status, kind?: agent|timer|reminder|mail|battery|device|app");
    expect(brief).toContain("List{rows: [{text≤20, state: done|current|todo}]}");
    expect(brief).toContain("Steps{count: 2-7, done: 0-7}");
    // Its example is a valid widget, and it stays short: every assistant session carries it.
    const example = JSON.parse(/^A widget: (.*)$/m.exec(brief)![1]!);
    expect(validateWidget(example).issues).toEqual([]);
    expect(brief.length).toBeLessThan(1400);
  });

  test("the guide is the design prompt plus examples, each a valid widget", () => {
    expect(widgetGuide()).toStartWith(catalog.prompt());
    for (const e of guideExamples()) {
      expect(validateWidget(e.widget).issues).toEqual([]);
      expect(widgetGuide()).toContain(JSON.stringify(e.widget));
    }
  });

  test("a widget sent as text is answered as such", () => {
    expect(validateWidget('{"schemaVersion":1}').issues[0]!.message).toContain(
      "pass the JSON object itself",
    );
  });

  test("generated/ is up to date (run `bun run generate` in packages/schema)", () => {
    for (const [name, content] of Object.entries(generatedFiles()))
      expect(readFileSync(new URL(`generated/${name}`, pkg), "utf8")).toBe(content);
  });
});
