import { describe, expect, test } from "bun:test";
import {
  ELEMENT_TYPES,
  HEADLINE_MAX,
  validateWidget,
  type EntityItem,
  type ElementType,
  type WidgetSpec,
} from "@openshrimp/schema";
import { createState, reduce, shelfSpec } from "./index.ts";

/** Half way from `START` to `T`. */
const NOW = "2026-12-14T11:45:00Z";

type El = [ElementType, Record<string, unknown>];

/** A widget of `els`, in this order, under a root with `props`. */
function widget(props: Record<string, unknown>, els: El[], state?: object): WidgetSpec {
  const elements: Record<string, unknown> = {
    w: {
      type: "Widget",
      props: { status: "working", ...props },
      children: els.map((_, i) => `e${i}`),
    },
  };
  for (const [i, [type, p]] of els.entries()) elements[`e${i}`] = { type, props: p };
  const spec = { schemaVersion: 2, root: "w", elements, ...(state ? { state } : {}) };
  const checked = validateWidget(spec);
  if (!checked.ok) throw Error(JSON.stringify(checked.issues));
  return checked.widget!;
}

/**
 * The shelf item `spec` folds to, at `now` on a shelf one hour east of UTC; the shelf itself is
 * valid.
 */
function item(spec: WidgetSpec, now = NOW): EntityItem {
  const { status } = spec.elements.w!.props as { status: "working" | "calm" };
  let s = createState();
  s = reduce(s, { type: "add", widget: "a", status }, 0);
  s = reduce(s, { type: "put-away", widget: "a" }, 1);
  const shelf = shelfSpec(
    s,
    () => spec,
    Date.parse(now),
    () => 60,
  )!;
  expect(validateWidget(shelf).issues).toEqual([]);
  return (shelf.elements.items!.props as { items: EntityItem[] }).items[0]!;
}

const label = (text: string): El => ["Label", { text }];
const T = "2026-12-14T12:00:00Z";
const START = "2026-12-14T11:30:00Z";
const options = [
  { label: "No", value: "no" },
  { label: "Yes", value: "yes" },
];

describe("what a widget says on the shelf (#327)", () => {
  const rows = [
    { text: "Passport", state: "done" },
    { text: "Keys", state: "current" },
    { text: "Tickets", state: "todo" },
  ];
  const forms: [string, WidgetSpec, name: string, headline: string][] = [
    [
      "a headline",
      widget({ kind: "agent" }, [["Headline", { text: "Fixing the login" }], label("api")]),
      "api",
      "Fixing the login",
    ],
    [
      "a headline without a label",
      widget({ kind: "mail" }, [["Headline", { text: "3 unread" }]]),
      "Mail",
      "3 unread",
    ],
    ["a value", widget({}, [["Value", { text: "open" }], label("Back door")]), "Back door", "open"],
    [
      "a value with its unit",
      widget({}, [["Value", { text: 21 }], ["Unit", { text: "°C" }], label("Office")]),
      "Office",
      "21 °C",
    ],
    [
      "a countdown",
      widget({ kind: "timer" }, [
        ["Value", { text: { $countdown: T } }],
        ["Detail", { text: "of 20 min" }],
      ]),
      "Timer",
      "until 13:00",
    ],
    [
      "an elapsed time",
      widget(
        {},
        [
          ["Value", { text: { $elapsed: { $state: "/start" } } }],
          label("Run"),
          ["Detail", { text: "5 km" }],
        ],
        { start: START },
      ),
      "Run",
      "since 12:30",
    ],
    [
      "a countdown whose end is not known yet: never its detail",
      widget({}, [
        ["Value", { text: { $countdown: { $state: "/end" } } }],
        label("Tea"),
        ["Detail", { text: "of 20 min" }],
      ]),
      "Tea",
      "Tea",
    ],
    [
      "a detail",
      widget({}, [label("Heating"), ["Detail", { text: ["Living room", "to 22°"] }]]),
      "Heating",
      "Living room · to 22°",
    ],
    [
      "a detail with a time in it",
      widget({}, [label("Oven"), ["Detail", { text: ["Bread", { $countdown: T }] }]]),
      "Oven",
      "Bread · until 13:00",
    ],
    [
      "a detail that repeats the name, and one that does not",
      widget({}, [
        label("Oven"),
        ["Detail", { text: "Oven" }],
        ["Detail", { text: "Bread inside" }],
      ]),
      "Oven",
      "Bread inside",
    ],
    ["a list", widget({}, [["List", { rows }], label("Packing")]), "Packing", "1 of 3 done"],
    [
      "a list with its caption",
      widget({}, [["List", { rows }], ["Headline", { text: "2 to pack" }], label("Packing")]),
      "Packing",
      "2 to pack",
    ],
    [
      "steps",
      widget({}, [["Steps", { count: 5, done: 2 }], label("Setup")]),
      "Setup",
      "2 of 5 done",
    ],
    ["a bar", widget({}, [["Bar", { value: 0.6 }], label("Backup")]), "Backup", "60%"],
    [
      "a bar over time",
      widget({}, [["Bar", { value: { $progress: START, to: T } }], label("Laundry")]),
      "Laundry",
      "until 13:00",
    ],
    [
      "an edge gauge",
      widget({}, [["EdgeGauge", { value: { $state: "/v" } }], label("Tank")], { v: 0.255 }),
      "Tank",
      "26%",
    ],
    ["a toggle on", widget({}, [["Toggle", { on: true }], label("Lamp")]), "Lamp", "On"],
    ["a toggle off", widget({}, [["Toggle", { on: false }], label("Lamp")]), "Lamp", "Off"],
    [
      "a trend: its latest",
      widget({}, [["Trend", { values: [3, 5, 4.126] }], label("Load")]),
      "Load",
      "4.13",
    ],
    [
      "a choice",
      widget({}, [label("Lights out?"), ["Choice", { options }]]),
      "Lights out?",
      "No / Yes",
    ],
    [
      "a choice for the phone",
      widget({}, [
        label("Review"),
        [
          "PhoneOption",
          {
            options: [
              { label: "Later", value: "later" },
              { label: "Phone", value: "phone", phone: true },
            ],
          },
        ],
      ]),
      "Review",
      "Later / Phone",
    ],
    [
      "a short code",
      widget({}, [
        ["ShortCode", { code: "4815" }],
        label("Same on your phone?"),
        ["Choice", { options }],
      ]),
      "Same on your phone?",
      "4815",
    ],
    [
      "a code to scan",
      widget({}, [["ScanCode", { data: "x" }], label("Scan to pair")]),
      "Scan to pair",
      "Code to scan",
    ],
    ["a handoff", widget({}, [["Handoff", {}], label("docs")]), "docs", "On your phone"],
    ["a label alone", widget({}, [label("Standup")]), "Standup", "Standup"],
    ["a celebration", widget({}, [["Celebrate", {}], label("Merged")]), "Merged", "Merged"],
    [
      "a headline that only repeats the name",
      widget({}, [label("Backup"), ["Headline", { text: "Backup" }], ["Bar", { value: 0.6 }]]),
      "Backup",
      "60%",
    ],
  ];
  test.each(forms)("%s", (_, spec, name, headline) => {
    expect(item(spec)).toMatchObject({ name, headline });
  });

  test("every element of the catalog is in the table (the grid: below)", () => {
    const seen = new Set(forms.flatMap(([, s]) => Object.values(s.elements).map((e) => e.type)));
    expect(ELEMENT_TYPES.filter((t) => !seen.has(t))).toEqual(["Entities"]);
  });

  test("100% only when all of it is there, 0% only when nothing is", () => {
    const says = (value: number) =>
      item(widget({}, [["Bar", { value }], label("Backup")])).headline;
    expect([0, 0.001, 0.004, 0.5, 0.995, 0.999, 1].map(says)).toEqual([
      ...["0%", "1%", "1%", "50%", "99%", "99%", "100%"],
    ]);
  });

  describe("a clock time only where it means one moment", () => {
    const countdown = (more: El[] = []) =>
      widget({}, [["Value", { text: { $countdown: T } }], label("Tea"), ...more]);
    const elapsed = (more: El[] = []) =>
      widget({}, [["Value", { text: { $elapsed: T } }], label("Run"), ...more]);
    const bar = widget({}, [["Bar", { value: { $progress: START, to: T } }], label("Laundry")]);
    const detail = widget({}, [label("Oven"), ["Detail", { text: ["Bread", { $countdown: T }] }]]);

    test("an end that has passed is not said", () => {
      expect(item(countdown(), "2026-12-14T11:59:59Z").headline).toBe("until 13:00");
      expect(item(countdown(), T).headline).toBe("Tea");
      expect(item(countdown([["Toggle", { on: true }]]), T).headline).toBe("On");
      expect(item(bar, T).headline).toBe("Laundry");
      expect(item(detail, T).headline).toBe("Bread");
    });

    test("nor an end a day or more ahead", () => {
      expect(item(countdown(), "2026-12-13T12:00:01Z").headline).toBe("until 13:00");
      expect(item(countdown(), "2026-12-13T12:00:00Z").headline).toBe("Tea");
    });

    test("nor a start a day or more ago, or still to come; the byline runs on", () => {
      expect(item(elapsed(), "2026-12-15T11:59:59Z").headline).toBe("since 13:00");
      const old = item(elapsed(), "2026-12-15T12:00:00Z");
      expect(old).toMatchObject({ headline: "Run", since: { $elapsed: T } });
      expect(item(elapsed([["Bar", { value: 0.4 }]]), "2026-12-17T12:00:00Z").headline).toBe("40%");
      expect(item(elapsed(), NOW).headline).toBe("Run");
    });
  });

  test("an elapsed value runs on in the byline, unless the widget has a time of its own", () => {
    const run = (props: object) =>
      item(widget({ ...props }, [["Value", { text: { $elapsed: T } }]]));
    expect(run({}).since).toEqual({ $elapsed: T });
    expect(run({ since: "now" }).since).toBe("now");
  });
});

describe("a grid on the shelf (#327)", () => {
  const entity = (id: string, more: Partial<EntityItem> = {}): EntityItem => ({
    id,
    name: "api",
    headline: "Fixing the login",
    status: "working",
    ...more,
  });
  const asks: Partial<EntityItem> = { status: "needs-you" };
  const failed: Partial<EntityItem> = { status: "notice", mark: "cross" };
  const done: Partial<EntityItem> = { status: "notice", mark: "check" };
  const warning: Partial<EntityItem> = { status: "notice", mark: "warning" };
  const warned: Partial<EntityItem> = { status: "needs-you", mark: "warning" };
  const quiet: Partial<EntityItem> = { status: "calm" };
  const grid = (items: Partial<EntityItem>[], props: object = {}, root: object = {}) =>
    item(
      widget({ kind: "agent", ...root }, [
        ["Entities", { items: items.map((m, i) => entity(`s${i}`, m)), ...props }],
      ]),
    );

  const lines: [string, Partial<EntityItem>[], object, name: string, headline: string][] = [
    [
      "every state, from the items",
      [asks, failed, done, done, {}, quiet],
      { name: "webapp" },
      "webapp",
      "1 asking, 1 failed, 2 done, 1 at work",
    ],
    [
      "several asking; the empty states left out",
      [asks, asks, {}],
      { name: "webapp" },
      "webapp",
      "2 asking, 1 at work",
    ],
    ["all at work", [{}, {}, {}], { name: "webapp", count: { n: 3 } }, "webapp", "3 at work"],
    ["all quiet", [quiet, quiet], { name: "webapp" }, "webapp", "2 quiet"],
    [
      "the count, with every other one sent",
      [failed, {}, quiet],
      { name: "webapp", count: { n: 3, cross: 1 } },
      "webapp",
      "1 failed, 1 at work, 1 quiet",
    ],
    [
      "the count stands for more than is sent: how the others are is not guessed",
      [failed],
      { name: "infra", count: { n: 4, cross: 1 } },
      "infra",
      "1 failed, 3 more",
    ],
    [
      "one at work is sent, three are not",
      [{}],
      { name: "infra", count: { n: 4 } },
      "infra",
      "1 at work, 3 more",
    ],
    [
      "the count knows of states not sent",
      [asks, {}],
      { name: "infra", count: { n: 9, question: 2, cross: 1, check: 3 } },
      "infra",
      "2 asking, 1 failed, 3 done, 1 at work",
    ],
    ["no name: what they are", [{}, {}], {}, "Agents", "2 at work"],
    ["an ask with a warning is an ask", [warned, {}], { name: "x" }, "x", "1 asking, 1 at work"],
    [
      "the same with a count, which takes it by its mark",
      [warned, asks, {}],
      { name: "x", count: { n: 5, question: 1 } },
      "x",
      "2 asking, 1 at work, 2 more",
    ],
    [
      "an ask with a cross has failed",
      [{ ...asks, mark: "cross" }, {}],
      { name: "x" },
      "x",
      "1 failed, 1 at work",
    ],
    ["a warning", [warning, quiet, quiet], { name: "x" }, "x", "1 warning, 2 quiet"],
    [
      "warnings, with a count: every item sent has a word",
      [done, warning, warning],
      { name: "x", count: { n: 3, check: 1 } },
      "x",
      "2 warnings, 1 done",
    ],
    [
      "a notice without a state",
      [{ status: "notice" }, { status: "notice", mark: "info" }, {}],
      { name: "x" },
      "x",
      "2 notices, 1 at work",
    ],
  ];
  test.each(lines)("%s", (_, items, props, name, headline) => {
    const it = grid(items, props);
    expect(it).toMatchObject({ name, headline, kind: "agent", status: "working" });
    expect(it.since).toBeUndefined();
    expect(it.mark).toBeUndefined();
  });

  test("the longest line drops its calmest parts, whole, and fits", () => {
    const many = { n: 65535, question: 9999, cross: 9999, check: 9999 };
    const { headline } = grid([{}, quiet], { name: "x", count: many });
    expect(headline).toBe("9999 asking, 9999 failed, 9999 done");
    expect(headline.length).toBeLessThanOrEqual(HEADLINE_MAX);
  });

  test("a grid of one is that entity: its headline, its time, its mark where it may have one", () => {
    const since = { $elapsed: START };
    expect(grid([{ since }], { name: "webapp", count: { n: 1 } })).toMatchObject({
      name: "webapp",
      headline: "Fixing the login",
      since,
      kind: "agent",
    });
    // Without a name: the entity's.
    expect(grid([{ since }]).name).toBe("api");
    expect(
      grid([{ status: "calm", mark: "info", kind: "device" }], {}, { status: "calm" }),
    ).toMatchObject({ mark: "info", kind: "device", status: "calm" });
    // A finished one in a view that is still alive: the shelf item is at work, so no check.
    expect(grid([done], { name: "webapp" })).not.toHaveProperty("mark");
  });
});
