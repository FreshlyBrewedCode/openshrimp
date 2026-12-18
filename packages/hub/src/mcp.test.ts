import { describe, expect, test } from "bun:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  BRIEF_SKIPS,
  catalog,
  ELEMENT_TYPES,
  SCHEMA_VERSION,
  widgetBrief,
  widgetGuide,
} from "@openshrimp/schema";
import { Agents } from "./agents.ts";
import { Hub, mayChange, type Actor } from "./hub.ts";
import { callTool, COMPOSE_TOOLS, GUIDE_POINTER, toolList } from "./mcp.ts";
import { agentSpec, cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";

// Grants, owners and the `list` tool at the level of a tool call (no HTTP; e2e.test.ts has that).

function setup() {
  const clock = new ManualClock();
  const hub = new Hub({ dev: true, clock });
  const device = new FakeDevice(hub);
  device.send(hello());
  return { clock, hub, device, agents: new Agents(hub, clock) };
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
  test("without an inbox neither send_page nor its guide is available", async () => {
    const { hub } = setup();
    expect((await call(hub, "send_page", {}, alice)).isError).toBe(true);
    expect((await call(hub, "guide", { topic: "page" }, alice)).isError).toBe(true);
  });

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
    // An assistant changes or puts away any widget, also one it did not make.
    expect((await call(hub, "update", { id, state: { x: 1 } }, bob)).isError).toBeUndefined();
    expect(textOf(await call(hub, "put_away", { ids: ["agent-s1"] }, bob))).toBe(
      'Hidden (alive, on the shelf; they run on): "agent-s1".',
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

  test("putting away a widget that is gone is not an error", async () => {
    const { hub } = setup();
    const r = await call(hub, "put_away", { ids: ["w-gone"] }, alice);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("already gone");
  });

  test("a token without compose may put away only its own", () => {
    const { hub } = setup();
    const id = hub.show(cpuSpec(), { owner: "token:alice" });
    if (!id.ok) throw new Error(id.error);
    const r = hub.putAway([id.id], watched);
    expect(r.refused[0]?.error).toContain("belongs to token:alice");
    expect(hub.where(id.id)).toBe("screen");
    expect(hub.bringBack(id.id, watched).ok).toBe(false);
  });
});

describe("the shelf: put_away and bring_back (ADR 0017)", () => {
  const status = (st: string, extra: Record<string, unknown> = {}) => ({
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: { status: st, ...extra },
        children: ["value"],
      },
      value: { type: "Value", props: { text: "12:40" } },
    },
  });
  const shown = (hub: Hub, spec: unknown, id: string) => {
    const r = hub.show(spec, { id, owner: "token:alice" });
    if (!r.ok) throw new Error(r.error);
  };

  test("private widgets: compose cannot read, replace or put away, even in a mixed sweep", async () => {
    const { hub, device } = setup();
    const brain = { owner: "brain", compose: true };
    const external = { owner: "token:brain", compose: true };
    const spec = status("working", { kind: "timer", since: "canary" });
    const timer = {
      ...spec,
      elements: {
        ...spec.elements,
        value: { type: "Value", props: { text: { $countdown: { $state: "/end" } } } },
      },
      state: { source: "canary-source", end: "2030-01-02T12:40:00Z" },
    };
    const r = hub.showPrivate(timer);
    if (!r.ok) throw Error(r.error);
    const { id } = r;
    expect(id).toMatch(/^w-[0-9a-f]{32}$/);
    for (const by of [external, brain]) {
      for (const args of [{}, { id }]) {
        const listing = textOf(await call(hub, "list", args, by));
        expect(listing).toContain(id);
        expect(listing).toContain("Private widget");
        expect(listing).not.toMatch(/canary|12:40|timer/);
      }
      expect(hub.show(cpuSpec(), { id, ...by }).ok).toBe(false);
      expect(hub.dismiss(id, by).ok).toBe(false);
      for (const change of [{ state: { source: "other" } }, { widget: cpuSpec() }])
        expect((await call(hub, "update", { id, ...change }, by)).isError).toBe(true);
    }
    expect(hub.update(id, { widget: cpuSpec() }).ok).toBe(false);
    expect(hub.showPrivate({ ...timer, root: "canary-key" }, id)).toEqual({
      ok: false,
      error: "Invalid private widget.",
    });
    expect(hub.showPrivate(status("needs-you"), id).ok).toBe(false);
    expect(
      hub.showPrivate(
        {
          ...spec,
          elements: {
            ...spec.elements,
            widget: { ...spec.elements.widget, children: ["value", "switch"] },
            switch: { type: "Toggle", props: { on: true } },
          },
        },
        id,
      ).ok,
    ).toBe(false);
    expect((await call(hub, "dismiss", { id }, external)).isError).toBe(true);
    expect((await call(hub, "put_away", { ids: [id] }, external)).isError).toBe(true);
    shown(hub, cpuSpec(), "normal");
    await call(hub, "put_away", { all: true }, external);
    expect(hub.where("normal")).toBe("shelf");
    expect(hub.where(id)).toBe("screen");
    await call(hub, "put_away", { all: true, kind: "timer" }, brain);
    expect(hub.where(id)).toBe("shelf");
    expect((await call(hub, "bring_back", { id }, external)).isError).toBe(true);
    expect(hub.where(id)).toBe("shelf");
    await call(hub, "bring_back", { id }, brain);
    expect(hub.fullScreen()).toBe(id);
    expect(hub.showPrivate(status("notice"), id)).toEqual(r);
    await call(hub, "put_away", { all: true, only: "finished" }, external);
    expect(hub.has(id)).toBe(true);
    await call(hub, "put_away", { ids: [id] }, brain);
    expect(hub.has(id)).toBe(false);
    expect(hub.showPrivate(timer, id).ok).toBe(false);
    expect(hub.showPrivate(timer, "normal").ok).toBe(false);
    expect(JSON.stringify(device.take())).not.toContain("canary");
  });

  test("one call: the finished are dismissed, the living hidden, a question spared", async () => {
    const { hub, device } = setup();
    shown(hub, status("notice"), "done");
    shown(hub, status("working", { kind: "timer" }), "timer");
    shown(hub, status("needs-you"), "ask");
    const r = await call(hub, "put_away", { all: true }, bob);
    expect(textOf(r).split("\n")).toEqual([
      'Dismissed (finished, gone): "done".',
      'Hidden (alive, on the shelf; they run on): "timer".',
      'Spared (open questions wait for an answer): "ask".',
    ]);
    expect(hub.ids()).toEqual(["timer", "ask"]);
    expect(hub.where("timer")).toBe("shelf");
    // The device's scene says what is on the shelf; the hidden widget stays defined.
    const scene = device.of("scene").at(-1)!.scene;
    expect(scene.shelf).toBe(1);
    expect(scene.panes.map((p) => p.widget)).toEqual(["ask"]);
    expect(device.of("forget").map((m) => m.id)).toEqual(["done"]);
    const listed = JSON.parse(textOf(await call(hub, "list", {}, bob)));
    expect(listed.scene.shelf).toEqual(["timer"]);
    expect(listed.widgets.map((w: { where: string }) => w.where)).toEqual(["shelf", "screen"]);
  });

  test("all narrowed by only and kind", async () => {
    const { hub } = setup();
    shown(hub, status("notice"), "done");
    shown(hub, status("working", { kind: "agent" }), "agent");
    shown(hub, status("working", { kind: "timer" }), "timer");
    expect(textOf(await call(hub, "put_away", { all: true, kind: "agent" }, bob))).toBe(
      'Hidden (alive, on the shelf; they run on): "agent".',
    );
    expect(textOf(await call(hub, "put_away", { all: true, only: "finished" }, bob))).toBe(
      'Dismissed (finished, gone): "done".',
    );
    expect(textOf(await call(hub, "put_away", { all: true, only: "finished" }, bob))).toBe(
      "Nothing to put away.",
    );
    expect(hub.where("timer")).toBe("screen");
  });

  test("the selection is ids or all, never both or neither", async () => {
    const { hub } = setup();
    for (const args of [{}, { ids: ["a"], all: true }, { ids: ["a"], only: "alive" }])
      expect((await call(hub, "put_away", args, bob)).isError).toBe(true);
  });

  test("bring_back: full screen; a widget gone is an error", async () => {
    const { hub } = setup();
    shown(hub, status("calm"), "a");
    shown(hub, status("working"), "timer");
    await call(hub, "put_away", { ids: ["timer"] }, bob);
    expect(textOf(await call(hub, "bring_back", { id: "timer" }, bob))).toBe(
      'Brought "timer" back, full screen.',
    );
    expect(hub.where("timer")).toBe("screen");
    expect(hub.fullScreen()).toBe("timer");
    expect((await call(hub, "bring_back", { id: "gone" }, bob)).isError).toBe(true);
  });

  test("an owner naming its own question withdraws it; a sweep or another caller spares it", async () => {
    const { hub } = setup();
    shown(hub, status("needs-you"), "ask");
    // A sweep spares it, even for its owner.
    expect(textOf(await call(hub, "put_away", { all: true }, alice))).toContain("Spared");
    // Another caller (compose) naming it: spared.
    expect(textOf(await call(hub, "put_away", { ids: ["ask"] }, bob))).toContain("Spared");
    expect(hub.where("ask")).toBe("screen");
    // Its owner naming it: withdrawn, as dismiss did before the shelf.
    expect(textOf(await call(hub, "put_away", { ids: ["ask"] }, alice))).toBe(
      'Withdrawn (your open questions, unanswered): "ask".',
    );
    expect(hub.has("ask")).toBe(false);
    // The old name, by its owner: the same.
    shown(hub, status("needs-you"), "ask2");
    expect(textOf(await call(hub, "dismiss", { id: "ask2" }, alice))).toContain("Withdrawn");
    expect(hub.has("ask2")).toBe(false);
  });

  test("the selection goes by the hub's rules: kind defaults to app, previews are finished", async () => {
    const { hub } = setup();
    shown(hub, status("working"), "plain");
    shown(hub, status("working", { kind: "timer" }), "timer");
    const preview = hub.show(status("working"), { id: "preview", owner: "app:x", finished: true });
    if (!preview.ok) throw new Error(preview.error);
    // A widget without kind is an app's.
    expect(
      textOf(await call(hub, "put_away", { all: true, kind: "app", only: "alive" }, bob)),
    ).toBe('Hidden (alive, on the shelf; they run on): "plain".');
    // The preview is working, but over from the start: finished.
    expect(textOf(await call(hub, "put_away", { all: true, only: "finished" }, bob))).toBe(
      'Dismissed (finished, gone): "preview".',
    );
    expect(hub.where("timer")).toBe("screen");
  });

  test("bring_back onto a screen of questions: it waits, and the answer says so", async () => {
    const { hub } = setup();
    shown(hub, status("working"), "timer");
    await call(hub, "put_away", { ids: ["timer"] }, bob);
    for (const id of ["q1", "q2", "q3", "q4", "q5", "q6"]) shown(hub, status("needs-you"), id);
    expect(textOf(await call(hub, "bring_back", { id: "timer" }, bob))).toContain(
      '"timer" waits for room',
    );
    expect(hub.where("timer")).toBe("waiting");
    expect(hub.snapshot().scene.panes.map((p) => p.widget)).not.toContain("timer");
  });

  test("show's answer and description name the tools that exist", async () => {
    const { hub } = setup();
    const r = textOf(await call(hub, "show", { widget: status("working") }, bob));
    expect(r).toContain("Pass this id to update, put_away or bring_back.");
    expect(r).not.toContain("dismiss");
  });

  test("dismiss, the old name, puts one widget away", async () => {
    const { hub } = setup();
    shown(hub, status("working"), "timer");
    expect(textOf(await call(hub, "dismiss", { id: "timer" }, bob))).toContain("on the shelf");
    expect(hub.where("timer")).toBe("shelf");
  });

  test("the device's dismiss: a notice goes and its owner hears; a living widget is hidden (its owner hears `hidden`)", () => {
    const { hub, device } = setup();
    const heard: string[] = [];
    hub.onWidgetEvent((e) => heard.push(`${e.kind}:${e.id}`));
    shown(hub, status("notice"), "done");
    shown(hub, status("working"), "timer");
    shown(hub, status("needs-you"), "ask");
    device.send({ t: "event", kind: "dismiss", widget: "timer" });
    device.send({ t: "event", kind: "dismiss", widget: "done" });
    expect(hub.where("timer")).toBe("shelf");
    expect(hub.has("done")).toBe(false);
    expect(heard).toEqual(["hidden:timer", "dismiss:done", "gone:done"]);
    device.take();
    device.send({ t: "event", kind: "dismiss", widget: "ask" });
    expect(device.of("error")[0]?.message).toContain("never put away");
    expect(hub.where("ask")).toBe("screen");
  });

  test("a hidden widget comes back by itself when it finishes", () => {
    const { hub } = setup();
    shown(hub, status("calm"), "a");
    shown(hub, status("working"), "agent");
    hub.putAway(["agent"]);
    expect(hub.update("agent", { widget: status("working") }).ok).toBe(true);
    expect(hub.where("agent")).toBe("shelf");
    expect(hub.update("agent", { widget: status("notice") }).ok).toBe(true);
    expect(hub.where("agent")).toBe("screen");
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
      shelf: [],
    });
    expect(listed.widgets[0]).toEqual({
      id: cpu,
      owner: "token:alice",
      where: "screen",
      status: "calm",
      elements: [
        { key: "value", type: "Value", text: 42 },
        { key: "label", type: "Label", text: "CPU" },
      ],
    });
    expect(listed.widgets[1]).toMatchObject({ id: "agent-s1", owner: "agents", status: "working" });
    expect(listed.widgets[1]).toMatchObject({ kind: "agent" });
    expect(listed.widgets[1].elements.map((e: { type: string }) => e.type)).toEqual([
      "Headline",
      "Label",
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

  test("ask: a wrong primary says it takes 0 or 1, and the schema says the same", async () => {
    const { hub } = setup();
    const options = [
      { label: "No", value: "n" },
      { label: "Yes", value: "y" },
    ];
    for (const primary of ["y", "Yes", 2, -1, 1.5]) {
      const r = await call(hub, "ask", { question: "Push?", options, primary }, alice);
      expect(r.isError).toBe(true);
      const msg = textOf(r);
      expect(msg).toContain("Error at primary:");
      expect(msg).toContain("primary is 0 or 1");
      expect(msg).toContain("index of the option to emphasise");
    }
    const ask = toolList(true).find((t) => t.name === "ask")!;
    const described = (ask.inputSchema as { properties: { primary: { description: string } } })
      .properties.primary.description;
    expect(described).toContain("0 or 1");
    expect(described).toContain("index");
    hub.close();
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

describe("show's brief and the guide", () => {
  type Schema = { properties: Record<string, Record<string, unknown>> };
  const tool = (name: string, tools = toolList(true)) => {
    const t = tools.find((x) => x.name === name)!;
    return { ...t, inputSchema: t.inputSchema as unknown as Schema };
  };
  const tooLong = () => {
    const w = notice("x");
    w.elements.value = { type: "Headline", props: { text: "a".repeat(41) } } as never;
    return w;
  };

  test("show takes a loose widget; its description is the brief, naming every element", () => {
    const show = tool("show");
    expect(show.inputSchema.properties.widget as unknown).toEqual({
      type: "object",
      description: "The widget, as above.",
    });
    expect(show.description).toContain(widgetBrief());
    for (const t of ELEMENT_TYPES)
      if (!BRIEF_SKIPS.includes(t)) expect(show.description).toContain(`${t}{`);
    // Version 2 names the root's props (kind, mark, since) too: 1836 bytes (1800 before).
    expect(JSON.stringify(show).length).toBeLessThan(1900);
  });

  test("the full schema up front, on request", () => {
    const show = tool("show", toolList(true, null, { fullSchema: true }));
    expect(show.description).toContain(catalog.prompt());
    expect(JSON.stringify(show.inputSchema.properties.widget)).toContain('"anyOf"');
    // The rest of the list is the same.
    expect(toolList(true, null, { fullSchema: true }).map((t) => t.name)).toEqual([
      ...COMPOSE_TOOLS,
    ]);
  });

  test("guide: the widget manual; the app topic only on a hub with apps", async () => {
    const { hub } = setup();
    expect(tool("guide").inputSchema.properties.topic?.enum).toEqual(["widget"]);
    expect(textOf(await call(hub, "guide", { topic: "widget" }, alice))).toBe(widgetGuide());
    const app = await call(hub, "guide", { topic: "app" }, alice);
    expect(app.isError).toBe(true);
    expect(textOf(app)).toContain("runs no apps");
    // app_guide, the old name, is answered the same way.
    expect(textOf(await call(hub, "app_guide", {}, alice))).toContain("runs no apps");
    expect((await call(hub, "guide", { topic: "apps" }, alice)).isError).toBe(true);
  });

  test("widget errors point at the guide until the caller has read it", async () => {
    const { hub } = setup();
    const first = await call(hub, "show", { widget: tooLong() }, alice);
    expect(first.isError).toBe(true);
    expect(textOf(first)).toContain("the limit is 40");
    expect(textOf(first)).toEndWith(GUIDE_POINTER);
    await call(hub, "guide", { topic: "widget" }, alice);
    const again = await call(hub, "show", { widget: tooLong() }, alice);
    expect(textOf(again)).toContain("the limit is 40");
    expect(textOf(again)).not.toContain(GUIDE_POINTER);
    // Someone else has not read it.
    expect(textOf(await call(hub, "show", { widget: tooLong() }, bob))).toEndWith(GUIDE_POINTER);
    // update's errors too.
    const id = idOf(await call(hub, "show", { widget: notice("ok") }, bob));
    const u = await call(hub, "update", { id, widget: tooLong() }, bob);
    expect(textOf(u)).toStartWith("The widget was not changed.");
    expect(textOf(u)).toEndWith(GUIDE_POINTER);
  });
});
