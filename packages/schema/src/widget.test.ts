import { describe, expect, test } from "bun:test";
import { formatIssues, validateWidget, WidgetSpecSchema } from "./widget.ts";

type Elements = Record<string, Record<string, unknown>>;

/** A minimal valid widget; `extra` adds elements (appended to children in order). */
interface TestWidget {
  schemaVersion?: number;
  root: string;
  elements: Elements & { widget: { children: string[] } & Record<string, unknown> };
}
function widget(
  extra: Elements = {},
  rootProps: Record<string, unknown> = { status: "calm" },
): TestWidget {
  return {
    schemaVersion: 1,
    root: "widget",
    elements: {
      widget: { type: "Widget", props: rootProps, children: ["value", ...Object.keys(extra)] },
      value: { type: "Value", props: { text: "12:40" } },
      ...extra,
    },
  };
}

const errors = (input: unknown) =>
  validateWidget(input).issues.filter((i) => i.severity === "error");

function expectError(input: unknown, path: string, fragment: string) {
  const errs = errors(input);
  const hit = errs.find((e) => e.path === path && e.message.includes(fragment));
  if (!hit)
    throw new Error(`expected an error at ${path} with "${fragment}", got:\n${formatIssues(errs)}`);
}

describe("good widgets", () => {
  test("the agent widget from the ladder", () => {
    const agent = {
      schemaVersion: 1,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "working" },
          children: ["state", "name", "shrimp", "detail"],
        },
        state: { type: "Value", props: { text: "Working" } },
        name: { type: "Label", props: { text: "fix-auth" } },
        shrimp: { type: "Shrimp", props: { state: "working" } },
        detail: {
          type: "Detail",
          props: { text: ["npm test", { $elapsed: "2026-12-04T09:12:30Z" }] },
        },
      },
    };
    const r = validateWidget(agent);
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.widget?.root).toBe("widget");
    expect(WidgetSpecSchema.safeParse(agent).success).toBe(true);
  });

  test("time values and $state bindings", () => {
    const r = validateWidget({
      ...widget({
        bar: {
          type: "Bar",
          props: { value: { $progress: "2026-12-04T09:00:00Z", to: "2026-12-04T10:20:00+01:00" } },
        },
        label: { type: "Label", props: { text: { $state: "/name" } } },
      }),
      state: { name: "Pasta" },
    });
    expect(r.issues).toEqual([]);
  });

  test("every element type in some valid widget", () => {
    const parts: Elements[] = [
      {
        unit: { type: "Unit", props: { text: "min" } },
        label: { type: "Label", props: { text: "Pasta" } },
      },
      {
        gauge: { type: "EdgeGauge", props: { value: 0.4 } },
        steps: { type: "Steps", props: { count: 7, done: 7 } },
      },
      {
        list: {
          type: "List",
          props: {
            rows: [
              { text: "Keys", state: "current" },
              { text: "Tickets", state: "todo" },
            ],
          },
        },
        toggle: { type: "Toggle", props: { on: true } },
      },
      {
        trend: {
          type: "Trend",
          props: { values: [1, 2, 3, 2, 5, 4, 3, 2, 3, 1, 2, 4], highlight: 4 },
        },
        result: { type: "Result", props: { mark: "cross" } },
        celebrate: { type: "Celebrate", props: {} },
      },
      {
        scan: { type: "ScanCode", props: { data: "openshrimp://pair/7K2-94Q" } },
        code: { type: "ShortCode", props: { code: "7K2" } },
        handoff: { type: "Handoff", props: {} },
      },
      {
        choice: {
          type: "Choice",
          props: {
            options: [
              { label: "No", value: "no" },
              { label: "Yes", value: "yes" },
            ],
            primary: 1,
          },
        },
        shrimp: { type: "Shrimp", props: { state: "asleep" } },
      },
      {
        phone: {
          type: "PhoneOption",
          props: {
            options: [
              { label: "Later", value: "later" },
              { label: "Phone", value: "phone", phone: true },
            ],
          },
        },
      },
    ];
    for (const extra of parts) {
      const r = validateWidget(widget(extra));
      expect(formatIssues(r.issues)).toBe("");
    }
  });

  test("a long question with a short form validates without a warning", () => {
    const w = widget({}, { status: "needs-you" });
    w.elements.value = {
      type: "Value",
      props: { text: "Run the migration on staging?", short: "asks" },
    };
    expect(validateWidget(w).issues).toEqual([]);
  });
});

describe("bad widgets: readable, actionable errors", () => {
  test("steps with 9 segments", () => {
    expectError(
      widget({ steps: { type: "Steps", props: { count: 9, done: 2 } } }),
      "/elements/steps/props/count",
      '"steps" (Steps): count is 9; the limit is 7. Steps has at most 7 segments; for more, use a Bar.',
    );
  });

  test("a trend of 13 bars", () => {
    expectError(
      widget({
        trend: { type: "Trend", props: { values: Array.from({ length: 13 }, (_, i) => i) } },
      }),
      "/elements/trend/props/values",
      "values has 13 items; the limit is 12.",
    );
  });

  test("a short code of 7 characters", () => {
    expectError(
      widget({ code: { type: "ShortCode", props: { code: "1234567" } } }),
      "/elements/code/props/code",
      "a short code is 1 to 6 digits or capital letters",
    );
  });

  test("an unknown shrimp state", () => {
    expectError(
      widget({ shrimp: { type: "Shrimp", props: { state: "dancing" } } }),
      "/elements/shrimp/props/state",
      'state is "dancing"; use one of: "idle", "working", "asleep", "asks".',
    );
  });

  test("list rows: too many and two current", () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({ text: `Item ${i}`, state: "todo" }));
    expectError(
      widget({ list: { type: "List", props: { rows } } }),
      "/elements/list/props/rows",
      "rows has 9 items; the limit is 8.",
    );
    expectError(
      widget({
        list: {
          type: "List",
          props: {
            rows: [
              { text: "A", state: "current" },
              { text: "B", state: "current" },
            ],
          },
        },
      }),
      "/elements/list/props/rows",
      "2 rows are current; at most one row is current",
    );
  });

  test("nesting is rejected", () => {
    expectError(
      widget({
        group: { type: "Label", props: { text: "x" }, children: ["value"] },
      }),
      "/elements/group/children",
      "only the root Widget has children: widgets are flat",
    );
    const nested = widget({ inner: { type: "Widget", props: { status: "calm" }, children: [] } });
    expectError(nested, "/elements/inner/type", "only the root may be one: widgets don't nest");
  });

  test("the root must be a Widget", () => {
    const w = widget();
    w.root = "value";
    expectError(w, "/elements/value/type", "the root must be a Widget");
  });

  test("unknown element type lists the catalog", () => {
    expectError(
      widget({ card: { type: "Card", props: {} } }),
      "/elements/card/type",
      "not in the device catalog. Use one of: Label, Value",
    );
  });

  test("web-UI fields are rejected with a reason", () => {
    expectError(
      widget({ label: { type: "Label", props: { text: "x" }, visible: { $state: "/a" } } }),
      "/elements/label/visible",
      "the device has no conditional elements",
    );
    expectError(
      widget({
        choice: {
          type: "Choice",
          props: {
            options: [
              { label: "a", value: "a" },
              { label: "b", value: "b" },
            ],
          },
          on: {},
        },
      }),
      "/elements/choice/on",
      "reports its events itself",
    );
  });

  test("expressions the device cannot evaluate", () => {
    expectError(
      widget({ label: { type: "Label", props: { text: { $template: "Hi ${/name}" } } } }),
      "/elements/label/props/text",
      "uses $template, which the device cannot evaluate",
    );
  });

  test("time values in the wrong place or malformed", () => {
    expectError(
      widget({ bar: { type: "Bar", props: { value: { $countdown: "2026-12-04T09:00:00Z" } } } }),
      "/elements/bar/props/value",
      "cannot take $countdown. In a Bar, time values go in value ($progress).",
    );
    expectError(
      widget({ label: { type: "Label", props: { text: { $elapsed: "2026-12-04T09:00:00Z" } } } }),
      "/elements/label/props/text",
      "A Label takes no time values",
    );
    const w = widget();
    w.elements.value = { type: "Value", props: { text: { $countdown: "tomorrow" } } };
    expectError(w, "/elements/value/props/text/$countdown", "must be an ISO 8601 time with a zone");
    // Seconds instead of a moment: the error says what the time value wants.
    w.elements.value = { type: "Value", props: { text: { $countdown: 600 } } };
    expectError(w, "/elements/value/props/text/$countdown", "is 600; it must be an ISO 8601 time");
    expectError(
      widget({
        bar: {
          type: "Bar",
          props: { value: { $progress: "2026-12-04T10:00:00Z", to: "2026-12-04T09:00:00Z" } },
        },
      }),
      "/elements/bar/props/value",
      '"to" must be later than "$progress"',
    );
  });

  test("$state is checked against the widget's state", () => {
    const w = {
      ...widget({ steps: { type: "Steps", props: { count: { $state: "/n" }, done: 1 } } }),
      state: { n: 12 },
    };
    expectError(w, "/elements/steps/props/count", "count is 12; the limit is 7.");
    const missing = validateWidget(
      widget({ steps: { type: "Steps", props: { count: { $state: "/n" }, done: 1 } } }),
    );
    expect(missing.ok).toBe(true);
    expect(missing.issues[0]?.message).toContain(
      "binds /n, which the widget's state does not hold",
    );
  });

  test("graph rules: orphans, duplicates, dangling children, too many", () => {
    const orphan = widget();
    (orphan.elements as Elements).stray = { type: "Label", props: { text: "x" } };
    expectError(orphan, "/elements/stray", "defined but not in the root's children");

    const dup = widget({ label: { type: "Label", props: { text: "x" } } });
    dup.elements.widget.children.push("label");
    expectError(dup, "/elements/widget/children/2", '"label" is listed twice');

    const dangling = widget();
    dangling.elements.widget.children.push("ghost");
    expectError(
      dangling,
      "/elements/widget/children",
      'references child "ghost" which does not exist',
    );

    const many: Elements = {};
    for (let i = 0; i < 8; i++) many[`d${i}`] = { type: "Detail", props: { text: "x" } };
    expectError(
      widget(many),
      "/elements/widget/children",
      "The widget has 9 elements; the limit is 8.",
    );
    expectError(widget(many), "/elements/widget/children", "8 Detail elements; the limit is 2.");
  });

  test("composition rules", () => {
    const noName = widget();
    noName.elements.value = { type: "Shrimp", props: { state: "idle" } };
    expectError(noName, "/elements/widget/children", "no Label and no Value");

    const unit = widget({ unit: { type: "Unit", props: { text: "°" } } });
    unit.elements.value = { type: "Label", props: { text: "x" } };
    expectError(unit, "/elements/widget/children", "The Unit rides on a Value");

    expectError(
      widget({
        toggle: { type: "Toggle", props: { on: true } },
        choice: {
          type: "Choice",
          props: {
            options: [
              { label: "a", value: "a" },
              { label: "b", value: "b" },
            ],
          },
        },
      }),
      "/elements/widget/children",
      "asks one thing at a time",
    );

    expectError(
      widget({
        phone: {
          type: "PhoneOption",
          props: {
            options: [
              { label: "a", value: "a" },
              { label: "b", value: "b" },
            ],
          },
        },
      }),
      "/elements/phone/props/options",
      "0 options have phone: true; exactly one must",
    );
    expectError(
      widget({ steps: { type: "Steps", props: { count: 3, done: 4 } } }),
      "/elements/steps/props/done",
      "done is 4 but count is 3",
    );
  });

  test("status and surface", () => {
    expectError(
      widget({}, { status: "calm", surface: "orange" }),
      "/elements/widget/props/surface",
      'reserved for status "needs-you"',
    );
    expectError(
      widget({}, { status: "busy" }),
      "/elements/widget/props/status",
      'status is "busy"; use one of: "calm", "working", "notice", "needs-you".',
    );
    expectError(
      widget({}, { status: "calm", surface: "calm2" }),
      "/elements/widget/props/surface",
      "use one of",
    );
    const white = validateWidget(widget({}, { status: "calm", surface: "white" }));
    expect(white.ok).toBe(true);
    expect(white.issues[0]?.message).toContain("White means news");
  });

  test("props: missing, unknown, wrong type", () => {
    expectError(
      widget({ label: { type: "Label", props: {} } }),
      "/elements/label/props/text",
      "text is missing; it must be a string.",
    );
    expectError(
      widget({ label: { type: "Label", props: { text: "x", color: "red" } } }),
      "/elements/label/props",
      'unknown prop "color"; this element takes: "text", "short". There are no colours or styles to set: the widget\'s status (on the Widget) sets the surface and every colour, and the OS sizes and places the elements.',
    );
    expectError(
      widget({ label: { type: "Label", props: { text: "x", fontSize: 12 } } }),
      "/elements/label/props",
      'unknown prop "fontSize"; this element takes: "text", "short". There are no colours',
    );
    // Not styling: no hint.
    expect(
      errors(widget({ label: { type: "Label", props: { text: "x", note: "y" } } }))[0]?.message,
    ).toBe('"label" (Label): unknown prop "note"; this element takes: "text", "short".');
    expectError(
      widget({ toggle: { type: "Toggle", props: { on: "yes" } } }),
      "/elements/toggle/props/on",
      'on is "yes"; it must be a boolean.',
    );
  });

  test("envelope: schemaVersion, keys, top-level fields", () => {
    const { schemaVersion: _, ...noVersion } = widget();
    expectError(noVersion, "/schemaVersion", 'add "schemaVersion": 1');
    expectError(
      { ...widget(), schemaVersion: 2 },
      "/schemaVersion",
      "this catalog reads schemaVersion 1",
    );
    expectError(
      { ...widget(), layout: "grid" },
      "/layout",
      "a widget has only schemaVersion, root, elements and state",
    );
    expectError(
      widget({ "Big Label": { type: "Label", props: { text: "x" } } }),
      "/elements/Big Label",
      "is not allowed",
    );
    expectError(42, "", "A widget is a JSON object");
    expectError("hello", "", "The widget is a string; pass the JSON object itself");
  });

  test("a long value without a short form is a warning, not an error", () => {
    const w = widget();
    w.elements.value = { type: "Value", props: { text: "Review 12 changed files?" } };
    const r = validateWidget(w);
    expect(r.ok).toBe(true);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]?.severity).toBe("warning");
  });
});
