import { describe, expect, test } from "bun:test";
import { AGENT_TTL_MS, Agents, agentWidget, FALLBACK_HEADLINE } from "./agents.ts";
import { Hub, PATCH_INTERVAL_MS } from "./hub.ts";
import { ANSWERED_MS } from "@openshrimp/os";
import { agentSpec, cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";

function setup() {
  const clock = new ManualClock();
  const lines: string[] = [];
  const hub = new Hub({ clock, log: (l) => lines.push(l) });
  return { clock, hub, lines };
}

function ready(hub: Hub, extra = {}) {
  const d = new FakeDevice(hub);
  d.send(hello(extra));
  return d;
}

const ok = <T>(r: ({ ok: true } & T) | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe("show", () => {
  test("a device gets define, then the scene with the widget full screen", () => {
    const { hub } = setup();
    const d = ready(hub);
    expect(d.take().map((m) => m.t)).toEqual(["welcome", "scene"]);
    const { id } = ok(hub.show(agentSpec()));
    const [define, scene] = d.take();
    expect(define).toMatchObject({ t: "define", id, rev: 0, status: "working" });
    expect(scene).toMatchObject({
      t: "scene",
      scene: { layout: "focus", panes: [{ widget: id, size: "full", surface: "grey" }] },
    });
  });

  test("errors are the readable validation text", () => {
    const { hub } = setup();
    const r = hub.show({ ...agentSpec(), root: "nope" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("Error at /root");
  });

  test("a $state binding the state lacks is refused", () => {
    const { hub } = setup();
    const r = hub.show({ ...cpuSpec(), state: {} });
    expect(!r.ok && r.error).toContain("binds /cpu");
  });
});

describe("patches", () => {
  test("state changes become patches, at most two a second, last value wins", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(cpuSpec(10)));
    d.take();
    // Right after the define: the first change waits for the interval.
    for (let cpu = 11; cpu <= 20; cpu++) {
      ok(hub.update(id, { state: { cpu } }));
      clock.advance(20);
    }
    expect(d.take()).toEqual([]);
    clock.advance(PATCH_INTERVAL_MS);
    expect(d.take()).toEqual([{ t: "patch", id, rev: 0, set: { value: { text: 20 } } }]);
    // Quiet for a while: the next change goes out at once.
    clock.advance(2000);
    ok(hub.update(id, { state: { cpu: 21 } }));
    expect(d.of("patch")).toHaveLength(1);
    d.take();
    // Over 3 s of changes every 50 ms: about 2 patches a second.
    for (let i = 0; i < 60; i++) {
      ok(hub.update(id, { state: { cpu: 30 + i } }));
      clock.advance(50);
    }
    clock.advance(PATCH_INTERVAL_MS);
    const patches = d.of("patch");
    expect(patches.length).toBeGreaterThanOrEqual(6);
    expect(patches.length).toBeLessThanOrEqual(7);
    expect(patches.at(-1)!.set).toEqual({ value: { text: 89 } });
  });

  test("an unchanged value sends nothing; a new spec of the same shape is a patch", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(agentSpec()));
    d.take();
    clock.advance(1000);
    ok(hub.update(id, { widget: agentSpec() }));
    expect(d.take()).toEqual([]);
    const next = agentSpec();
    next.elements.detail.props.text = ["Edit auth.ts", { $elapsed: "2026-12-04T09:01:00Z" }];
    ok(hub.update(id, { widget: next }));
    expect(d.take()).toEqual([
      { t: "patch", id, rev: 0, set: { detail: { text: next.elements.detail.props.text } } },
    ]);
  });

  test("a status change is a new rev: define and scene at once", () => {
    const { hub } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(agentSpec()));
    d.take();
    const next = agentSpec();
    next.elements.widget.props.status = "needs-you";
    ok(hub.update(id, { widget: next }));
    const msgs = d.take();
    expect(msgs[0]).toMatchObject({ t: "define", id, rev: 1, status: "needs-you" });
    expect(msgs[1]).toMatchObject({ t: "scene", scene: { panes: [{ surface: "orange" }] } });
  });
});

describe("devices", () => {
  test("a device without Steps gets a Bar instead", () => {
    const { hub } = setup();
    const d = ready(hub, { elements: ["Label", "Value", "Bar"] });
    ok(
      hub.show({
        schemaVersion: 2,
        root: "w",
        elements: {
          w: { type: "Widget", props: { status: "calm" }, children: ["v", "s"] },
          v: { type: "Value", props: { text: "Build" } },
          s: { type: "Steps", props: { count: 4, done: 2 } },
        },
      }),
    );
    expect(d.of("define")[0]!.elements[1]).toEqual({
      key: "s",
      type: "Bar",
      props: { value: 0.5 },
    });
  });

  test("hello again (a reconnect) gets the full state again", () => {
    const { hub } = setup();
    const d = ready(hub);
    const a = ok(hub.show(agentSpec())).id;
    const b = ok(hub.show(cpuSpec())).id;
    d.take();
    d.send(hello());
    const msgs = d.take();
    expect(msgs.map((m) => m.t)).toEqual(["welcome", "define", "define", "scene"]);
    expect(msgs.filter((m) => m.t === "define").map((m) => m.id)).toEqual([a, b]);
  });

  test("several devices see the same scene", () => {
    const { hub } = setup();
    const d1 = ready(hub);
    const d2 = ready(hub);
    ok(hub.show(agentSpec()));
    expect(d1.of("scene").at(-1)).toEqual(d2.of("scene").at(-1)!);
  });

  test("wrong version, unknown profile, no hello: refused with a reason", () => {
    const { hub, clock, lines } = setup();
    const v = new FakeDevice(hub);
    v.send(hello({ v: 99 }));
    expect(v.received).toEqual([
      expect.objectContaining({ t: "error", code: "version", fatal: true }),
    ]);
    expect(v.closed?.code).toBe(4000);
    const p = new FakeDevice(hub);
    p.send(hello({ profile: "round-466" }));
    expect(p.received[0]).toMatchObject({ code: "profile" });
    // A device on catalog version 1 would draw version-2 widgets wrongly: told to update.
    const old = new FakeDevice(hub);
    old.send(hello({ catalog: 1 }));
    expect(old.received[0]).toMatchObject({
      code: "catalog",
      fatal: true,
      message: "this hub speaks catalog version 2, not 1: update the device's firmware",
    });
    const e = new FakeDevice(hub);
    e.send({ t: "event", kind: "button", button: "top", press: "short" });
    expect(e.received[0]).toMatchObject({ code: "hello-first" });
    const silent = new FakeDevice(hub);
    clock.advance(6000);
    expect(silent.received[0]).toMatchObject({ code: "hello-first" });
    expect(lines.filter((l) => l.includes("refused"))).toHaveLength(5);
  });

  test("events are acknowledged, and a re-sent event is not applied twice", () => {
    const { hub } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec()));
    ok(hub.show(cpuSpec()));
    d.take();
    d.send({ t: "event", n: 1, kind: "button", button: "bottom", press: "short" });
    const first = d.take();
    expect(first.at(-1)).toEqual({ t: "ack", n: 1 });
    expect(first.some((m) => m.t === "scene")).toBe(true);
    d.send({ t: "event", n: 1, kind: "button", button: "bottom", press: "short" });
    expect(d.take()).toEqual([{ t: "ack", n: 1 }]);
  });
});

describe("events", () => {
  const ask = {
    schemaVersion: 2,
    root: "w",
    elements: {
      w: { type: "Widget", props: { status: "needs-you" }, children: ["q", "c"] },
      q: { type: "Headline", props: { text: "Push?" } },
      c: {
        type: "Choice",
        props: {
          options: [
            { label: "No", value: "no" },
            { label: "Yes", value: "yes" },
          ],
        },
      },
    },
  };

  test("choose resolves a wait; unknown options are refused", async () => {
    const { hub } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(ask));
    const answer = hub.waitForChoice(id, 60_000);
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "maybe" });
    expect(d.of("error").at(-1)).toMatchObject({ code: "invalid" });
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "yes" });
    expect(await answer).toMatchObject({
      kind: "chosen",
      value: "yes",
      label: "Yes",
      by: { device: "test-device", name: null, via: "loopback" },
    });
  });

  test("an answered ask that is dismissed stays a moment (the got-it), then the hub forgets it", async () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(ask));
    const answer = hub.waitForChoice(id, 60_000);
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "yes" });
    expect(await answer).toMatchObject({ kind: "chosen" });
    hub.dismiss(id);
    const panes = () =>
      d
        .of("scene")
        .at(-1)!
        .scene.panes.map((p) => p.widget);
    expect(panes()).toContain(id);
    expect(hub.has(id)).toBe(true);
    // Nothing else happens: the hub's own tick takes it away.
    clock.advance(ANSWERED_MS);
    expect(panes()).not.toContain(id);
    expect(hub.has(id)).toBe(false);
    expect(d.of("forget").map((m) => m.id)).toContain(id);
  });

  test("a held ask shown again with its id stays after the got-it beat", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(ask, { id: "q" }));
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "yes" });
    hub.dismiss(id);
    ok(hub.show(ask, { id: "q" }));
    clock.advance(ANSWERED_MS);
    expect(hub.has(id)).toBe(true);
    expect(
      d
        .of("scene")
        .at(-1)!
        .scene.panes.map((p) => p.widget),
    ).toContain(id);
  });

  test("a wait times out, or ends when the widget is dismissed", async () => {
    const { hub, clock } = setup();
    const { id } = ok(hub.show(ask));
    const timeout = hub.waitForChoice(id, 1000);
    clock.advance(1000);
    expect(await timeout).toEqual({ kind: "timeout" });
    const gone = hub.waitForChoice(id, 60_000);
    hub.dismiss(id);
    expect(await gone).toEqual({ kind: "dismissed" });
  });

  test("toggle takes the device's value into the bound state", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(
      hub.show({
        schemaVersion: 2,
        root: "w",
        elements: {
          w: { type: "Widget", props: { status: "calm" }, children: ["l", "t"] },
          l: { type: "Label", props: { text: "Lamp" } },
          t: { type: "Toggle", props: { on: { $state: "/lamp" } } },
        },
        state: { lamp: false },
      }),
    );
    d.send({ t: "event", kind: "toggle", widget: id, element: "t", value: true });
    expect(hub.get(id)!.state).toEqual({ lamp: true });
    clock.advance(PATCH_INTERVAL_MS);
    expect(d.of("patch").at(-1)).toMatchObject({ set: { t: { on: true } } });
  });

  test("a notice dismissed on the device is gone; an ask is not dismissable there", () => {
    const { hub } = setup();
    const d = ready(hub);
    const notice = agentSpec();
    notice.elements.widget.props.status = "notice";
    const n = ok(hub.show(notice)).id;
    const a = ok(hub.show(ask)).id;
    d.take();
    d.send({ t: "event", kind: "dismiss", widget: a });
    expect(d.take()).toEqual([expect.objectContaining({ t: "error", code: "invalid" })]);
    d.send({ t: "event", kind: "dismiss", widget: n });
    const msgs = d.take();
    expect(msgs.map((m) => m.t)).toEqual(["scene", "forget"]);
    expect(hub.has(n)).toBe(false);
  });
});

describe("the scene policy runs in the hub", () => {
  test("a peek settles into a split on its own (tick from nextDeadline)", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec()));
    const notice = agentSpec();
    notice.elements.widget.props.status = "needs-you";
    ok(hub.show(notice));
    expect(d.of("scene").at(-1)!.scene.peek).toBeDefined();
    d.take();
    clock.advance(2000);
    const [scene] = d.take();
    expect(scene).toMatchObject({ t: "scene", scene: { layout: "stack" } });
  });

  test("a notice replaced with a new one is news again; new values are not", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const surface = () => d.of("scene").at(-1)!.scene.panes[0]!.surface;
    const notice = (text: string) => {
      const spec = agentSpec();
      spec.elements.widget.props.status = "notice";
      spec.elements.state.props.text = text;
      return spec;
    };
    const { id } = ok(hub.show(notice("Remind")));
    const cpu = ok(hub.show(cpuSpec(10)));
    clock.advance(4 * 60_000);
    ok(hub.update(cpu.id, { state: { cpu: 11 } }));
    ok(hub.update(id, { widget: notice("Remind") })); // the same widget: not news
    clock.advance(60_000);
    expect(surface()).not.toBe("white"); // quiet after five minutes
    ok(hub.update(id, { widget: notice("Tests pass") }));
    expect(surface()).toBe("white");
    clock.advance(4 * 60_000);
    expect(surface()).toBe("white");
    clock.advance(60_000);
    expect(surface()).not.toBe("white");
  });
});

describe("agents", () => {
  test("working → needs-you → done → removed, elapsed since the step began", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const agents = new Agents(hub, clock);
    const t0 = clock.now();
    ok(agents.report("s1", { label: "openshrimp · main", state: "working", detail: "Bash" }));
    const def = d.of("define").at(-1)!;
    expect(def).toMatchObject({
      id: "agent-s1",
      status: "working",
      kind: "agent",
      since: { $elapsed: new Date(t0).toISOString().replace(".000Z", "Z") },
    });
    // Version 2: the detail stands in as the headline until the integration reports one (#67).
    expect(def.elements.find((e) => e.key === "headline")!.props.text).toBe("Bash");
    d.take();
    // The same report again changes nothing (hooks may repeat themselves).
    clock.advance(5000);
    ok(agents.report("s1", { label: "openshrimp · main", state: "working", detail: "Bash" }));
    expect(d.take()).toEqual([]);
    ok(agents.report("s1", { label: "openshrimp · main", state: "needs-you", detail: "git push" }));
    expect(d.of("define").at(-1)).toMatchObject({ status: "needs-you", rev: 1 });
    ok(agents.report("s1", { label: "openshrimp · main", state: "done" }));
    expect(d.of("define").at(-1)).toMatchObject({ status: "notice", mark: "check" });
    expect(d.of("scene").at(-1)!.scene.panes[0]!.surface).toBe("white");
    expect(agents.remove("s1")).toBe(true);
    expect(hub.has("agent-s1")).toBe(false);
    expect(agents.remove("s1")).toBe(false);
  });

  test("lenient: long labels are shortened, bad states are refused", () => {
    const { hub, clock } = setup();
    const agents = new Agents(hub, clock);
    ok(
      agents.report("s2", {
        label: "a-very-long-project-name-indeed · feature/branch",
        state: "working",
        extra: 1,
      }),
    );
    const spec = hub.get("agent-s2")!.spec;
    expect((spec.elements.name!.props as { text: string }).text).toHaveLength(24);
    agents.report("s3", { label: "openshrimp-hub · feature/branch-name", state: "done" });
    const p3 = hub.get("agent-s3")!.spec.elements.name!.props as { text: string };
    expect(p3).toEqual({ text: "openshrimp-hub · featur…" }); // one name: no short form
    agents.report("s4", { label: "openshrimp · feature/branch-name", state: "done" });
    const p4 = hub.get("agent-s4")!.spec.elements.name!.props as { text: string };
    expect(p4).toEqual({ text: "openshrimp · feature/br…" });
    const bad = agents.report("s2", { label: "x", state: "sleeping" });
    expect(!bad.ok && bad.error).toContain("state");
    expect(agents.report("bad id!", { label: "x", state: "done" }).ok).toBe(false);
  });

  test("a report without a detail keeps the detail while the state stays the same", () => {
    const { hub, clock } = setup();
    const agents = new Agents(hub, clock);
    const detailOf = () =>
      (hub.get("agent-s4")!.spec.elements.headline!.props as { text: string }).text;
    const report = (state: "working" | "needs-you" | "done", detail?: string) =>
      ok(agents.report("s4", { label: "x", state, detail }));
    report("needs-you", "Allow Bash");
    const before = hub.get("agent-s4")!;
    clock.advance(6000);
    report("needs-you"); // the notification, six seconds later
    expect(hub.get("agent-s4")).toEqual(before); // same detail, same elapsed start
    report("working"); // the state changed: the old detail does not follow
    expect(detailOf()).toBe(FALLBACK_HEADLINE.working); // a stand-in, never a state word
    report("working", "Thinking");
    report("working");
    expect(detailOf()).toBe("Thinking");
  });

  test("an agent the hub stops hearing from is dropped; any report keeps it alive", () => {
    const { hub, clock } = setup();
    const agents = new Agents(hub, clock);
    const report = (state: "working" | "done" = "working") =>
      ok(agents.report("s3", { label: "openshrimp · main", state, detail: "Bash" }));
    report();
    clock.advance(AGENT_TTL_MS - 1000);
    report(); // unchanged, but it was heard from
    clock.advance(AGENT_TTL_MS - 1000);
    expect(hub.has("agent-s3")).toBe(true);
    clock.advance(2000);
    expect(hub.has("agent-s3")).toBe(false);
    // Removing it by hand leaves no timer that could remove a later agent of the same id.
    report();
    agents.remove("s3");
    report("done");
    clock.advance(AGENT_TTL_MS - 1000);
    expect(hub.has("agent-s3")).toBe(true);
  });

  test("every agent widget validates", () => {
    const { hub } = setup();
    for (const state of ["working", "needs-you", "done"] as const) {
      ok(hub.show(agentWidget({ label: "x", state, detail: "y".repeat(32) }, 0)));
      ok(hub.show(agentWidget({ label: "x", state }, 0)));
    }
  });
});
