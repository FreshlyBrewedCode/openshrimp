import { describe, expect, test } from "bun:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { Agents } from "./agents.ts";
import { Hub, mayChange, type Actor } from "./hub.ts";
import { callTool, COMPOSE_TOOLS, toolList } from "./mcp.ts";
import { agentSpec, cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";

// Grants, owners and the `list` tool at the level of a tool call (no HTTP; e2e.test.ts has that).

function setup() {
  const clock = new ManualClock();
  const hub = new Hub({ clock });
  new FakeDevice(hub).send(hello());
  return { clock, hub, agents: new Agents(hub, clock) };
}

const alice: Actor = { owner: "token:alice", compose: true };
const bob: Actor = { owner: "token:bob", compose: true };
const watched: Actor = { owner: "token:hooks", compose: false };

const call = (hub: Hub, name: string, args: unknown, by: Actor) =>
  callTool(hub, name, args, by) as Promise<CallToolResult>;
const textOf = (r: CallToolResult) => (r.content[0] as { text: string }).text;
const idOf = (r: CallToolResult) => /"(w-[0-9a-f]+)"/.exec(textOf(r))![1]!;

const notice = (text: string) => ({
  schemaVersion: SCHEMA_VERSION,
  root: "widget",
  elements: {
    widget: { type: "Widget", props: { status: "calm" }, children: ["value"] },
    value: { type: "Value", props: { text } },
  },
});

describe("grants", () => {
  test("without compose there are no tools, and every compose tool is refused", async () => {
    const { hub } = setup();
    expect(toolList(false)).toEqual([]);
    expect(toolList(true).map((t) => t.name)).toEqual([...COMPOSE_TOOLS]);
    for (const name of COMPOSE_TOOLS) {
      const r = await call(hub, name, { id: "x", widget: agentSpec() }, watched);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("needs the compose grant");
    }
    expect(hub.ids()).toEqual([]);
  });
});

describe("owners", () => {
  test("the rule: the owner, or anyone with compose", () => {
    expect(mayChange("token:alice", alice)).toBe(true);
    expect(mayChange("token:alice", bob)).toBe(true);
    expect(mayChange("token:alice", watched)).toBe(false);
    expect(mayChange("token:hooks", watched)).toBe(true);
    expect(mayChange("agents", { owner: "agents", compose: false })).toBe(true);
    expect(mayChange("app:reminders", { owner: "app:other", compose: false })).toBe(false);
  });

  test("a widget records who showed it; agent widgets belong to agents", async () => {
    const { hub, agents } = setup();
    const id = idOf(await call(hub, "show", { widget: agentSpec() }, alice));
    expect(hub.get(id)?.owner).toBe("token:alice");
    agents.report("s1", { label: "x", state: "working" });
    expect(hub.get("agent-s1")?.owner).toBe("agents");
    // An assistant changes or dismisses any widget, also one it did not make.
    expect((await call(hub, "update", { id, state: { x: 1 } }, bob)).isError).toBeUndefined();
    expect(textOf(await call(hub, "dismiss", { id: "agent-s1" }, bob))).toBe(
      'Dismissed "agent-s1".',
    );
  });

  test("anyone else is refused by the hub: update, dismiss, and a show over the id", () => {
    const { hub, agents } = setup();
    const id = hub.show(cpuSpec(), { owner: "token:alice" });
    if (!id.ok) throw new Error(id.error);
    const u = hub.update(id.id, { state: { cpu: 2 } }, watched);
    expect(!u.ok && u.error).toContain("belongs to token:alice");
    const d = hub.dismiss(id.id, watched);
    expect(!d.ok && d.error).toContain("only its owner or a token with the compose grant");
    expect(hub.show(cpuSpec(), { id: id.id, owner: "token:hooks" }).ok).toBe(false);
    expect(hub.get(id.id)?.state).toEqual({ cpu: 10 });
    // Its owner may, without compose.
    expect(hub.update(id.id, { state: { cpu: 3 } }, { owner: "token:alice", compose: false }).ok);
    // The agents API cannot take over a widget it does not own.
    hub.show(cpuSpec(), { id: "agent-x", owner: "token:alice" });
    expect(agents.report("x", { label: "x", state: "working" }).ok).toBe(false);
    expect(hub.get("agent-x")?.owner).toBe("token:alice");
    expect(agents.remove("x")).toBe(false);
    expect(hub.has("agent-x")).toBe(true);
  });

  test("dismissing a widget that is gone is not an error", async () => {
    const { hub } = setup();
    const r = await call(hub, "dismiss", { id: "w-gone" }, alice);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("already dismissed");
  });
});

describe("list", () => {
  test("ids, owners, status, the elements as shown, and the scene", async () => {
    const { hub, agents } = setup();
    const cpu = idOf(await call(hub, "show", { widget: cpuSpec(42) }, alice));
    agents.report("s1", { label: "openshrimp · main", state: "working", detail: "Bash" });
    const listed = JSON.parse(textOf(await call(hub, "list", {}, bob)));
    expect(listed.scene).toEqual({
      layout: "stack",
      direction: "vertical",
      panes: [
        { widget: cpu, size: "half", surface: "black" },
        { widget: "agent-s1", size: "half", surface: "grey" },
      ],
      waiting: [],
    });
    expect(listed.widgets[0]).toEqual({
      id: cpu,
      owner: "token:alice",
      status: "calm",
      elements: [
        { key: "value", type: "Value", text: 42 },
        { key: "label", type: "Label", text: "CPU" },
      ],
    });
    expect(listed.widgets[1]).toMatchObject({ id: "agent-s1", owner: "agents", status: "working" });
    expect(listed.widgets[1].elements.map((e: { type: string }) => e.type)).toEqual([
      "Value",
      "Label",
      "Shrimp",
      "Detail",
    ]);
  });

  test("widgets without room on the screen are listed as waiting", async () => {
    const { hub } = setup();
    const ids: string[] = [];
    for (let i = 0; i < 8; i++)
      ids.push(idOf(await call(hub, "show", { widget: notice(`n${i}`) }, alice)));
    const listed = JSON.parse(textOf(await call(hub, "list", {}, alice)));
    const onScreen = listed.scene.panes.map((p: { widget: string }) => p.widget);
    expect(listed.scene.waiting.length).toBeGreaterThan(0);
    expect([...onScreen, ...listed.scene.waiting].sort()).toEqual([...ids].sort());
    expect(listed.widgets).toHaveLength(8);
  });

  test("a peek is shown; widgets behind a focus wait", async () => {
    const { hub } = setup();
    const a = idOf(await call(hub, "show", { widget: notice("a") }, alice));
    const asking = call(
      hub,
      "ask",
      {
        question: "Push?",
        options: [
          { label: "No", value: "n" },
          { label: "Yes", value: "y" },
        ],
        timeout_seconds: 5,
      },
      alice,
    );
    const listed = JSON.parse(textOf(await call(hub, "list", {}, alice)));
    expect(listed.scene.layout).toBe("focus");
    expect(listed.scene.panes).toEqual([{ widget: a, size: "full", surface: "black" }]);
    expect(listed.scene.peek).toMatchObject({ size: "strip", surface: "orange" });
    expect(listed.widgets[1]).toMatchObject({ owner: "token:alice", status: "needs-you" });
    hub.close();
    await asking;
  });

  test("with an id: that widget's whole spec and state", async () => {
    const { hub } = setup();
    const id = idOf(await call(hub, "show", { widget: cpuSpec(7) }, alice));
    const one = JSON.parse(textOf(await call(hub, "list", { id }, bob)));
    expect(one).toEqual({ id, owner: "token:alice", widget: cpuSpec(7) });
    const missing = await call(hub, "list", { id: "w-nope" }, bob);
    expect(missing.isError).toBe(true);
  });

  test("the answer stays small", async () => {
    const { hub, agents } = setup();
    for (let i = 0; i < 6; i++)
      agents.report(`s${i}`, {
        label: `project-${i} · main`,
        state: "working",
        detail: "Bash · bun test",
      });
    const text = textOf(await call(hub, "list", {}, alice));
    expect(text.length).toBeLessThan(3000);
  });
});
