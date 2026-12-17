import { describe, expect, test } from "bun:test";
import { Define } from "@openshrimp/protocol";
import {
  ELEMENT_TYPES,
  SCHEMA_VERSION,
  validateWidget,
  type ElementType,
  type WidgetSpec,
} from "@openshrimp/schema";
import { compile, diff, missingBindings, setPointer, shapeOf, type Support } from "./compile.ts";
import { agentSpec, cpuSpec } from "./test-kit.ts";

const spec = (input: unknown): WidgetSpec => {
  const r = validateWidget(input);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  const { state: _, ...rest } = r.widget!;
  return rest as WidgetSpec;
};

const without = (...types: ElementType[]): Support =>
  new Set(ELEMENT_TYPES.filter((t) => !types.includes(t)));

/** A one-element widget (plus a Label so it validates). */
const one = (type: string, props: object, status = "calm") =>
  spec({
    schemaVersion: SCHEMA_VERSION,
    root: "w",
    elements: {
      w: { type: "Widget", props: { status }, children: ["x", "name"] },
      x: { type, props },
      name: { type: "Label", props: { text: "Name" } },
    },
  });

/** The define as the device would parse it: the protocol schema accepts it. */
const asDefine = (c: object) => Define.parse({ t: "define", id: "w", rev: 0, ...c });

describe("compile", () => {
  test("keeps the keep-order and leaves time bindings for the device", () => {
    const c = compile(spec(agentSpec()), {});
    expect(c.status).toBe("working");
    expect(c.elements.map((e) => e.key)).toEqual(["state", "name", "detail"]);
    expect(c.elements[2]!.props.text).toEqual(["npm test", { $elapsed: "2026-12-04T09:00:00Z" }]);
    asDefine(c);
  });

  test("resolves $state, in props and Detail parts", () => {
    const s = spec({
      ...cpuSpec(),
      elements: {
        ...cpuSpec().elements,
        widget: { type: "Widget", props: { status: "calm" }, children: ["value", "label", "d"] },
        d: { type: "Detail", props: { text: [{ $state: "/host" }, { $state: "/n" }] } },
      },
      state: { cpu: 42, host: "nas", n: "3 calls" },
    });
    const c = compile(s, { cpu: 42, host: "nas", n: "3 calls" });
    expect(c.elements[0]!.props.text).toBe(42);
    expect(c.elements[2]!.props.text).toEqual(["nas", "3 calls"]);
    asDefine(c);
  });

  test("a lone time binding in a Detail becomes a one-part list", () => {
    const c = compile(one("Detail", { text: { $elapsed: "2026-12-04T09:00:00Z" } }), {});
    expect(c.elements[0]!.props.text).toEqual([{ $elapsed: "2026-12-04T09:00:00Z" }]);
    asDefine(c);
  });
});

describe("fallbacks", () => {
  const cases: [string, object, ElementType[], string, object][] = [
    ["Steps", { count: 4, done: 1 }, ["Steps"], "Bar", { value: 0.25 }],
    ["EdgeGauge", { value: 0.5 }, ["EdgeGauge"], "Bar", { value: 0.5 }],
    [
      "List",
      {
        rows: [
          { text: "Passport", state: "done" },
          { text: "Keys", state: "current" },
          { text: "Tickets", state: "todo" },
        ],
      },
      ["List"],
      "Detail",
      { text: ["Keys", "1/3"] },
    ],
    ["Toggle", { on: true }, ["Toggle"], "Value", { text: "On" }],
    ["ShortCode", { code: "4815" }, ["ShortCode"], "Value", { text: "4815" }],
    [
      "PhoneOption",
      {
        options: [
          { label: "Later", value: "later" },
          { label: "Phone", value: "phone", phone: true },
        ],
      },
      ["PhoneOption"],
      "Choice",
      {
        options: [
          { label: "Later", value: "later" },
          { label: "Phone", value: "phone" },
        ],
      },
    ],
  ];
  for (const [from, props, lacks, to, expected] of cases)
    test(`${from} → ${to}`, () => {
      const c = compile(one(from, props), {}, without(...lacks));
      expect(c.elements[0]).toEqual({
        key: "x",
        type: to as ElementType,
        props: expected as never,
      });
      asDefine(c);
    });

  test("Celebrate has no fallback in version 2: a device without it keeps the headline", () => {
    const s = spec({
      schemaVersion: SCHEMA_VERSION,
      root: "w",
      elements: {
        w: { type: "Widget", props: { status: "notice", mark: "check" }, children: ["v", "c"] },
        v: { type: "Headline", props: { text: "Merged" } },
        c: { type: "Celebrate", props: {} },
      },
    });
    const c = compile(s, {}, without("Celebrate"));
    expect(c.elements.map((e) => e.key)).toEqual(["v"]);
    expect(c.mark).toBe("check");
  });

  test("the root's kind, mark and since travel with the define", () => {
    const s = agentSpec();
    s.elements.widget.props = {
      status: "notice",
      kind: "agent",
      mark: "check",
      since: { $elapsed: "2026-12-04T09:00:00Z" },
    } as never;
    expect(compile(spec(s), {})).toMatchObject({
      status: "notice",
      kind: "agent",
      mark: "check",
      since: { $elapsed: "2026-12-04T09:00:00Z" },
    });
  });

  test("a fallback that would be a second Bar is dropped", () => {
    const s = spec({
      schemaVersion: SCHEMA_VERSION,
      root: "w",
      elements: {
        w: { type: "Widget", props: { status: "calm" }, children: ["v", "bar", "steps"] },
        v: { type: "Value", props: { text: "Build" } },
        bar: { type: "Bar", props: { value: 0.5 } },
        steps: { type: "Steps", props: { count: 3, done: 1 } },
      },
    });
    expect(compile(s, {}, without("Steps")).elements.map((e) => e.type)).toEqual(["Value", "Bar"]);
  });

  test("an element without a fallback is dropped", () => {
    const c = compile(spec(agentSpec()), {}, without("Detail"));
    expect(c.elements.map((e) => e.key)).toEqual(["state", "name"]);
  });
});

describe("shape and diff", () => {
  test("a value change keeps the shape; a status change does not", () => {
    const a = spec(agentSpec());
    const b = structuredClone(a);
    (b.elements.state!.props as { text: string }).text = "Still working";
    expect(shapeOf(b)).toBe(shapeOf(a));
    const c = structuredClone(a);
    (c.elements.widget!.props as { status: string }).status = "needs-you";
    expect(shapeOf(c)).not.toBe(shapeOf(a));
  });

  test("grid metadata and items change independently", () => {
    const grid = (name: string, headline: string, n = 3) => ({
      status: "working" as const,
      elements: [
        {
          key: "agents",
          type: "Entities" as const,
          props: {
            name,
            count: { n },
            items: [{ id: "a", name: "App", headline, status: "working" }],
          },
        },
      ],
    });
    const first = grid("Project", "Read the logs");
    const renamed = grid("Service", "Read the logs");
    expect(diff(first, renamed)).toEqual({ agents: { name: "Service" } });
    expect(diff(renamed, grid("Service", "Read the logs", 4))).toEqual({
      agents: { count: { n: 4 } },
    });
    const updated = grid("Service", "Check the build");
    expect(diff(renamed, updated)).toEqual({ agents: { items: updated.elements[0]!.props.items } });
  });

  test("diff lists changed props only, or null for a new structure", () => {
    const a = compile(spec(cpuSpec()), { cpu: 10 });
    expect(diff(a, compile(spec(cpuSpec()), { cpu: 10 }))).toEqual({});
    expect(diff(a, compile(spec(cpuSpec()), { cpu: 11 }))).toEqual({ value: { text: 11 } });
    expect(diff(a, { ...a, status: "notice" })).toBeNull();
    expect(diff(a, { ...a, elements: a.elements.slice(1) })).toBeNull();
  });
});

describe("state", () => {
  test("missing bindings are named, with where to seed them", () => {
    expect(missingBindings(spec(cpuSpec()), {})).toEqual([
      'Error at /elements/value/props/text: binds /cpu, which the widget\'s state does not hold; add it to "state".',
    ]);
    expect(missingBindings(spec(cpuSpec()), { cpu: 1 })).toEqual([]);
  });
  test("a binding finds own values only, not Object.prototype's", () => {
    const base = cpuSpec();
    const value = { type: "Value", props: { text: { $state: "/constructor" } } };
    // It found Object.prototype.constructor (a function) and drew nothing.
    expect(
      missingBindings(spec({ ...base, elements: { ...base.elements, value } }), {}),
    ).toHaveLength(1);
  });
  test("setPointer writes nested paths without touching the original", () => {
    const s = { a: { b: 1 } };
    expect(setPointer(s, "/a/c", true)).toEqual({ a: { b: 1, c: true } });
    expect(s).toEqual({ a: { b: 1 } });
  });
});
