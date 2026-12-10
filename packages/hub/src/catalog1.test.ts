import { describe, expect, test } from "bun:test";
import { encode, type HubMessage } from "@openshrimp/protocol";
import { agentWidget } from "./agents.ts";
import reminders from "./apps/builtin/reminders.json" with { type: "json" };
import { Hub } from "./hub.ts";
import { cpuSpec, hello, ManualClock } from "./test-kit.ts";

// The board on the desk speaks catalog version 1 until its firmware follows (#68): the hub
// serves it version-2 widgets compiled down, so landing the hub never blanks it. What a
// version-1 firmware announces (crates/shrimp-core on main): these seven elements.
const V1_ELEMENTS = ["Label", "Value", "Detail", "Bar", "Choice", "Shrimp", "Result"] as const;
// Version 1's limits (packages/schema on main): what its firmware parses.
const V1_TYPES = new Set([
  ...["Label", "Value", "Unit", "Detail", "Bar", "EdgeGauge", "Steps", "List", "Toggle"],
  ...["Choice", "Shrimp", "Trend", "Result", "Celebrate", "ScanCode", "ShortCode", "Handoff"],
  "PhoneOption",
]);

function boardOnCatalog1(elements: readonly string[] | undefined = V1_ELEMENTS) {
  const clock = new ManualClock(Date.UTC(2026, 11, 8, 9, 0));
  const lines: string[] = [];
  const hub = new Hub({ dev: true, clock, log: (l) => lines.push(l) });
  const received: Record<string, unknown>[] = [];
  const handle = hub.connect({
    send: (text) => received.push(JSON.parse(text)),
    close: () => {},
    remote: "test",
  });
  handle.receive(encode({ ...hello({ catalog: 1 }), ...(elements ? { elements } : {}) } as never));
  const defines = () =>
    received.filter((m) => m.t === "define") as unknown as (Omit<
      Extract<HubMessage, { t: "define" }>,
      "elements"
    > & {
      elements: { key: string; type: string; props: Record<string, unknown> }[];
    })[];
  const last = (id: string) => defines().findLast((d) => d.id === id)!;
  return { hub, clock, lines, received, defines, last };
}

/** What a version-1 firmware checks: known types, one of each, no version-2 root props. */
function expectVersion1(d: ReturnType<ReturnType<typeof boardOnCatalog1>["last"]>) {
  expect(Object.keys(d).sort()).toEqual(
    ["t", "id", "rev", "status", "elements", ...(d.surface ? ["surface"] : [])].sort(),
  );
  const types = d.elements.map((e) => e.type);
  for (const t of types) expect(V1_TYPES.has(t)).toBe(true);
  expect(new Set(types).size).toBe(types.length);
  for (const e of d.elements) {
    if (e.type === "Value" && typeof e.props.text === "string")
      expect(e.props.text.length).toBeLessThanOrEqual(40);
    if (e.type === "Label") expect(String(e.props.text).length).toBeLessThanOrEqual(24);
  }
}

describe("a device on catalog version 1", () => {
  test("is served, not refused; the log says why it works", () => {
    const b = boardOnCatalog1();
    expect(b.received.find((m) => m.t !== "challenge")).toMatchObject({ t: "welcome" });
    expect(b.lines.some((l) => l.includes("speaks catalog version 1"))).toBe(true);
  });

  test("an agent: the headline as its Value, the project as its Label, a Shrimp, the detail and the time as its Detail", () => {
    const b = boardOnCatalog1();
    const since = Date.UTC(2026, 11, 8, 8, 58);
    const show = (spec: ReturnType<typeof agentWidget>) =>
      expect(b.hub.show(spec, { id: "agent-s1" }).ok).toBe(true);
    show(
      agentWidget({
        state: "working",
        project: "openshrimp",
        headline: "Fix the login redirect",
        detail: "Bash · bun test",
        since,
      }),
    );
    let d = b.last("agent-s1");
    expectVersion1(d);
    expect(d.status).toBe("working");
    expect(d.elements).toEqual([
      { key: "headline", type: "Value", props: { text: "Fix the login redirect" } },
      { key: "name", type: "Label", props: { text: "openshrimp" } },
      { key: "shrimp", type: "Shrimp", props: { state: "working" } },
      {
        key: "detail",
        type: "Detail",
        props: { text: ["Bash · bun test", { $elapsed: "2026-12-08T08:58:00Z" }] },
      },
    ]);

    show(agentWidget({ state: "done", project: "openshrimp", headline: "Fix it", since }));
    d = b.last("agent-s1");
    expectVersion1(d);
    expect(d.status).toBe("notice");
    expect(d.elements.map((e) => [e.type, e.props.text ?? e.props.state ?? e.props.mark])).toEqual([
      ["Value", "Fix it"],
      ["Result", "check"],
      ["Label", "openshrimp"],
      ["Shrimp", "idle"],
      ["Detail", [{ $elapsed: "2026-12-08T08:58:00Z" }]],
    ]);

    show(agentWidget({ state: "failed", project: "shop", headline: "Deploy", since }));
    d = b.last("agent-s1");
    expectVersion1(d);
    expect(d).toMatchObject({ status: "notice", surface: "black" });
    expect(d.elements.find((e) => e.type === "Result")!.props).toEqual({ mark: "cross" });

    show(
      agentWidget({
        state: "needs-you",
        project: "openshrimp",
        question: "Push the fix to main?",
        choices: ["Not now", "Push"],
        since,
      }),
    );
    d = b.last("agent-s1");
    expectVersion1(d);
    expect(d.elements.map((e) => e.type)).toEqual(["Value", "Choice", "Label", "Shrimp", "Detail"]);
    expect(d.elements[0]!.props.text).toBe("Push the fix to main?");
    expect(d.elements[3]!.props.state).toBe("asks");
  });

  test("Reminders' cards: the text as its Value, the check as a Result", () => {
    const b = boardOnCatalog1();
    for (const [name, template] of Object.entries(reminders.widgets)) {
      expect(
        b.hub.show({ ...template, state: { text: "Take out the trash" } }, { id: `r.${name}` }).ok,
      ).toBe(true);
      const d = b.last(`r.${name}`);
      expectVersion1(d);
      expect(d.elements[0]).toMatchObject({ type: "Value", props: { text: "Take out the trash" } });
    }
    expect(b.last("r.done").elements.map((e) => e.type)).toEqual(["Value", "Result", "Label"]);
    // Its `since: "now"` rides in the Detail, as the version-1 agent's time did.
    expect(b.last("r.due").elements.map((e) => e.type)).toEqual([
      "Value",
      "Choice",
      "Label",
      "Detail",
    ]);
    expect(b.last("r.due").elements[3]!.props.text).toEqual(["now"]);
  });

  test("a widget with a Value keeps it; patches still flow; elements it did not announce are left out", () => {
    const b = boardOnCatalog1();
    expect(b.hub.show(cpuSpec(10), { id: "cpu" }).ok).toBe(true);
    expectVersion1(b.last("cpu"));
    const before = b.received.length;
    b.hub.update("cpu", { state: { cpu: 55 } });
    b.clock.advance(1000);
    expect(b.received.slice(before).some((m) => m.t === "patch")).toBe(true);

    // Announcing no Shrimp: the agent comes without one.
    const plain = boardOnCatalog1(["Label", "Value", "Detail"]);
    plain.hub.show(agentWidget({ state: "done", project: "p", headline: "Fix it", since: 0 }), {
      id: "a",
    });
    expect(plain.last("a").elements.map((e) => e.type)).toEqual(["Value", "Label", "Detail"]);
  });
});
