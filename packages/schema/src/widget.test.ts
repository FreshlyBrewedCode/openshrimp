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
    schemaVersion: 2,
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
  test("the agent widget: a byline and a headline", () => {
    const agent = {
      schemaVersion: 2,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "working", kind: "agent", since: { $elapsed: "2026-12-04T09:12:30Z" } },
          children: ["headline", "name", "detail"],
        },
        headline: { type: "Headline", props: { text: "Fixing the login redirect" } },
        name: { type: "Label", props: { text: "fix-auth" } },
        detail: {
          type: "Detail",
          props: { text: ["npm test", { $elapsed: "2026-12-04T09:12:30Z" }] },
        },
      },
    };
    const r = validateWidget(agent);
    expect(r.issues.map((i) => i.message)).toEqual([]);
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
    expect(r.issues.map((i) => i.message)).toEqual([]);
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
    const headline = widget({}, { status: "notice", kind: "mail", mark: "check", since: "now" });
    headline.elements.value = { type: "Headline", props: { text: "Message sent" } };
    expect(formatIssues(validateWidget(headline).issues)).toBe("");
  });

  test("an ask: a question as the Headline and a Choice, no mark (the OS draws it)", () => {
    const w = widget(
      {
        name: { type: "Label", props: { text: "docs" } },
        choice: {
          type: "Choice",
          props: {
            options: [
              { label: "Keep", value: "keep" },
              { label: "Delete", value: "delete" },
            ],
          },
        },
      },
      { status: "needs-you", kind: "agent", since: { $elapsed: "2026-12-04T09:12:30Z" } },
    );
    w.elements.value = { type: "Headline", props: { text: "Delete the dist folder?" } };
    expect(validateWidget(w).issues).toEqual([]);
  });

  test("kind defaults to app; every kind validates", () => {
    for (const kind of ["agent", "timer", "reminder", "mail", "battery", "device", "app"])
      expect(validateWidget(widget({}, { status: "calm", kind })).ok).toBe(true);
    expectError(
      widget({}, { status: "calm", kind: "rocket" }),
      "/elements/widget/props/kind",
      'kind is "rocket"; use one of: "agent", "timer"',
    );
  });
});

describe("marks against statuses (round 5's table)", () => {
  const STATUSES = ["calm", "working", "notice", "needs-you"] as const;
  const TABLE: Record<string, readonly string[]> = {
    check: ["notice"],
    cross: ["notice", "needs-you"],
    warning: ["notice", "needs-you"],
    info: ["calm", "notice"],
  };
  for (const [mark, allowed] of Object.entries(TABLE))
    for (const status of STATUSES)
      test(`${mark} on ${status}: ${allowed.includes(status) ? "yes" : "rejected"}`, () => {
        const r = validateWidget(widget({}, { status, mark }));
        expect(r.ok).toBe(allowed.includes(status));
        if (!r.ok)
          expectError(
            widget({}, { status, mark }),
            "/elements/widget/props/mark",
            `mark "${mark}" does not go with status "${status}"`,
          );
      });

  test("no mark goes with every status", () => {
    for (const status of STATUSES) expect(validateWidget(widget({}, { status })).ok).toBe(true);
  });

  test("the reasons say what to do", () => {
    expectError(
      widget({}, { status: "working", mark: "check" }),
      "/elements/widget/props/mark",
      'use status "notice". A working widget wears no mark',
    );
    expectError(
      widget({}, { status: "calm", mark: "check" }),
      "/elements/widget/props/mark",
      "goes quiet (calm) by itself",
    );
    expectError(
      widget({}, { status: "needs-you", mark: "question" }),
      "/elements/widget/props/mark",
      'mark "question" is not yours to set; the OS draws it',
    );
  });

  test("failed on black: a notice with surface black and the cross", () => {
    expect(
      validateWidget(widget({}, { status: "notice", surface: "black", mark: "cross" })).ok,
    ).toBe(true);
  });
});

describe("version 1 widgets are refused with what to change", () => {
  test("schemaVersion 1 says what changed", () => {
    expectError(
      { ...widget(), schemaVersion: 1 },
      "/schemaVersion",
      'schemaVersion is 1; this catalog reads schemaVersion 2. Version 2 changed: a Shrimp is now kind "agent" on the Widget, a Result is mark on the Widget',
    );
  });

  test("a Shrimp and a Result", () => {
    expectError(
      widget({ shrimp: { type: "Shrimp", props: { state: "working" } } }),
      "/elements/shrimp/type",
      'Shrimp is gone in version 2: set "kind": "agent" on the Widget root',
    );
    expectError(
      widget({ result: { type: "Result", props: { mark: "check" } } }),
      "/elements/result/type",
      'Result is gone in version 2: set "mark"',
    );
  });

  test("short on a Label or a Value", () => {
    expectError(
      widget({ label: { type: "Label", props: { text: "api · fix-auth", short: "api" } } }),
      "/elements/label/props/short",
      '"short" is gone in version 2; remove it. The OS cuts a long name',
    );
    const w = widget();
    w.elements.value = { type: "Value", props: { text: "asks", short: "asks" } };
    expectError(w, "/elements/value/props/short", '"short" is gone in version 2');
  });

  test("a state word or a question as the Value", () => {
    const working = widget();
    working.elements.value = { type: "Value", props: { text: "Working" } };
    expectError(
      working,
      "/elements/value/props/text",
      '"Working" only says a state; the surface and the badge already say it. Write what is happening as a Headline',
    );
    const done = widget();
    done.elements.value = { type: "Headline", props: { text: "Done." } };
    expectError(done, "/elements/value/props/text", '"Done." only says a state');
    const question = widget();
    question.elements.value = { type: "Value", props: { text: "Run the migration on staging?" } };
    expectError(
      question,
      "/elements/value/props/text",
      "text is 29 characters; the limit is 12. A Value is a number, a time or one word; a phrase or a question goes in a Headline.",
    );
  });

  test("a Headline and a Value together; a Headline too long", () => {
    expectError(
      widget({ head: { type: "Headline", props: { text: "Pasta water boiling" } } }),
      "/elements/widget/children",
      "The widget has a Headline and a Value; it has one hero.",
    );
    const long = widget();
    long.elements.value = { type: "Headline", props: { text: "x".repeat(41) } };
    expectError(
      long,
      "/elements/value/props/text",
      "text is 41 characters; the limit is 40. A Headline is a phrase of at most 40 characters",
    );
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

  test("an unknown list row state", () => {
    expectError(
      widget({ list: { type: "List", props: { rows: [{ text: "Keys", state: "maybe" }] } } }),
      "/elements/list/props/rows/0/state",
      'rows[0].state is "maybe"; use one of: "done", "current", "todo".',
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
      "not in the device catalog. Use one of: Label, Headline, Value",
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
    noName.elements.value = { type: "Bar", props: { value: 0.5 } };
    expectError(noName, "/elements/widget/children", "no Label, Headline or Value");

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
      'unknown prop "color"; this element takes: "text". There are no colours or styles to set: the widget\'s status (on the Widget) sets the surface and every colour, and the OS sizes and places the elements.',
    );
    expectError(
      widget({ label: { type: "Label", props: { text: "x", fontSize: 12 } } }),
      "/elements/label/props",
      'unknown prop "fontSize"; this element takes: "text". There are no colours',
    );
    // Not styling: no hint.
    expect(
      errors(widget({ label: { type: "Label", props: { text: "x", note: "y" } } }))[0]?.message,
    ).toBe(
      '"label" (Label): unknown prop "note"; this element takes: "text". A Label is one name (a project, a room, an app); the OS cuts it if it must.',
    );
    expectError(
      widget({ toggle: { type: "Toggle", props: { on: "yes" } } }),
      "/elements/toggle/props/on",
      'on is "yes"; it must be a boolean.',
    );
  });

  test("envelope: schemaVersion, keys, top-level fields", () => {
    const { schemaVersion: _, ...noVersion } = widget();
    expectError(noVersion, "/schemaVersion", 'add "schemaVersion": 2');
    expectError(
      { ...widget(), schemaVersion: 3 },
      "/schemaVersion",
      "this catalog reads schemaVersion 2",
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
});

describe("time values bound to state (#96)", () => {
  const timer = (state?: Record<string, unknown>, rootProps?: Record<string, unknown>) => ({
    ...widget(
      {
        bar: {
          type: "Bar",
          props: { value: { $progress: { $state: "/start" }, to: { $state: "/end" } } },
        },
      },
      rootProps,
    ),
    elements: {
      ...widget({}, rootProps).elements,
      widget: {
        type: "Widget",
        props: rootProps ?? { status: "calm" },
        children: ["value", "bar"],
      },
      value: { type: "Value", props: { text: { $countdown: { $state: "/end" } } } },
      bar: {
        type: "Bar",
        props: { value: { $progress: { $state: "/start" }, to: { $state: "/end" } } },
      },
    },
    ...(state ? { state } : {}),
  });

  test("a template without the times yet: valid, a warning that the hub must supply them", () => {
    const r = validateWidget(timer());
    expect(r.ok).toBe(true);
    expect(r.issues.filter((i) => /the hub must supply it/.test(i.message))).toHaveLength(3);
  });

  test("with ISO times in state: valid, nothing to say", () => {
    const r = validateWidget(
      timer({ start: "2026-12-04T09:00:00Z", end: "2026-12-04T10:25:00+01:00" }),
    );
    expect(r.issues.map((i) => i.message)).toEqual([]);
  });

  test("a state value that is not a time says what to put there", () => {
    expectError(
      timer({ start: "2026-12-04T09:00:00Z", end: 1500 }),
      "/elements/value/props/text/$countdown",
      "binds /end, which is 1500; the state must hold an ISO 8601 time with a zone there, e.g. new Date(ctx.now + 25 * 60000).toISOString()",
    );
  });

  test("a whole time value through state says to bind its time instead", () => {
    const w = widget();
    w.elements.value = { type: "Value", props: { text: { $state: "/left" } } };
    expectError(
      { ...w, state: { left: { $countdown: "2026-12-04T09:25:00Z" } } },
      "/elements/value/props/text",
      'bind its time instead: "text": { "$countdown": { "$state": "/end" } }',
    );
  });

  test("the root's status bound to state says to write a template per status", () => {
    const errs = errors(widget({}, { status: { $state: "/status" } }));
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe("/elements/widget/props/status");
    expect(errs[0]!.message).toContain("Write one template (or widget) per status");
  });

  test("the root's mark or surface bound to state gives an example of its own (#96 review)", () => {
    const of = (k: string) => errors(widget({}, { status: "notice", [k]: { $state: `/${k}` } }));
    const mark = of("mark");
    expect(mark).toHaveLength(1);
    expect(mark[0]!.message).toContain(
      'per mark, e.g. "passed" with mark "check" and "failed" with mark "cross"',
    );
    const surface = of("surface");
    expect(surface).toHaveLength(1);
    expect(surface[0]!.message).toContain(
      'per surface, e.g. "day" with surface "white" and "night" with surface "black"',
    );
    for (const e of [...mark, ...surface]) expect(e.message).not.toContain('status "working"');
  });

  test("a camelCase key says the key to write", () => {
    const w = widget({ lastTool: { type: "Detail", props: { text: "Edit" } } });
    expectError(w, "/elements/lastTool", 'write "last-tool"');
  });
});

describe("Entities (the multi-agent grid, #215)", () => {
  type Item = Record<string, unknown>;
  const item = (i: number, extra: Item = {}): Item => ({
    id: `s-${i}`,
    name: `agent-${i}`,
    headline: "Running the tests",
    status: "working",
    ...extra,
  });
  const grid = (items: unknown, rootProps: Record<string, unknown> = { status: "working" }) => ({
    schemaVersion: 2,
    root: "widget",
    elements: {
      widget: { type: "Widget", props: { kind: "agent", ...rootProps }, children: ["agents"] },
      agents: { type: "Entities", props: { items } },
    },
  });

  test("the five states of the order, an elapsed time and another kind validate", () => {
    const r = validateWidget(
      grid([
        item(1, { status: "needs-you", headline: "Delete the dist folder?", since: "40s" }),
        item(2, { status: "notice", mark: "cross", headline: "Deploy stopped at migrate" }),
        item(3, { status: "notice", mark: "check", headline: "Tests pass" }),
        item(4, { since: { $elapsed: "2026-12-04T09:12:30Z" } }),
        item(5, { status: "calm", kind: "device", headline: "Off since noon" }),
      ]),
    );
    expect(formatIssues(r.issues)).toBe("");
    expect(r.ok).toBe(true);
  });

  test("up to 32 items; 33 is too many, none is too few", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => item(i));
    expect(validateWidget(grid(many(32))).ok).toBe(true);
    expectError(
      grid(many(33)),
      "/elements/agents/props/items",
      "items has 33 items; the limit is 32",
    );
    expectError(grid([]), "/elements/agents/props/items", "it needs at least 1");
  });

  test("an item: a missing id, a bad id, an unknown status, an unknown field", () => {
    const { id: _, ...noId } = item(1);
    expectError(grid([noId]), "/elements/agents/props/items/0/id", "items[0].id is missing");
    expectError(grid([item(1, { id: "a b" })]), "/elements/agents/props/items/0/id", "an id is");
    expectError(
      grid([item(1, { status: "quiet" })]),
      "/elements/agents/props/items/0/status",
      'use one of: "calm", "working", "notice", "needs-you"',
    );
    expectError(
      grid([item(1, { color: "red" })]),
      "/elements/agents/props/items/0",
      'unknown prop "color"',
    );
  });

  test("ids are unique, headlines say what happens, marks go with their status", () => {
    expectError(
      grid([item(1), item(2, { id: "s-1" })]),
      "/elements/agents/props/items/1/id",
      'items[1].id "s-1" is also the id of items[0]',
    );
    expectError(
      grid([item(1, { headline: "Done" })]),
      "/elements/agents/props/items/0/headline",
      "only says a state",
    );
    expectError(
      grid([item(1, { mark: "check" })]),
      "/elements/agents/props/items/0/mark",
      'mark "check" does not go with status "working"',
    );
  });

  test("Entities is the widget's only element", () => {
    const w = grid([item(1)]);
    (w.elements as Record<string, unknown>).name = { type: "Label", props: { text: "Agents" } };
    w.elements.widget.children.push("name");
    expectError(w, "/elements/widget/children", "Entities is the widget's only element");
  });

  test("the root never asks, and leaves mark, time and surface to the items", () => {
    expectError(
      grid([item(1)], { status: "needs-you" }),
      "/elements/widget/props/status",
      "a grid never asks",
    );
    expectError(
      grid([item(1)], { status: "notice", mark: "check" }),
      "/elements/widget/props/mark",
      "Set mark on the items instead",
    );
    expectError(
      grid([item(1)], { status: "working", since: "now" }),
      "/elements/widget/props/since",
      "Set since on the items instead",
    );
    expectError(
      grid([item(1)], { status: "calm", surface: "black" }),
      "/elements/widget/props/surface",
      "always black",
    );
  });
});
