import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSWERED_MS, ORDER_CALM_MS, PEEK_MS } from "@openshrimp/os";
import { Agents, type AgentState } from "./agents.ts";
import { agentsOrder } from "./config.ts";
import { MAX_AGENT_BYTES } from "./data.ts";
import { Hub } from "./hub.ts";
import { AttentionOrder, attentionTier, type WidgetOrder } from "./order.ts";
import { DocStore } from "./store.ts";
import { cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";

// The attention order (#86, ADR 0011; the agents' default since the user's playtest): the agents
// domain orders its widgets by what needs the user, at the hub's scene policy; everything else
// keeps its place.

function setup(mode?: WidgetOrder) {
  const clock = new ManualClock();
  const hub = new Hub({ dev: true, clock, ...(mode ? { order: { agents: mode } } : {}) });
  const agents = new Agents(hub, clock, { doneAfterMs: 0 });
  const d = new FakeDevice(hub);
  d.send(hello());
  d.take();
  const report = (id: string, state: AgentState, extra: Record<string, unknown> = {}) => {
    const r = agents.report(id, { project: id, state, ...extra });
    if (!r.ok) throw new Error(r.error);
    clock.advance(10);
  };
  /** The stack order, agent ids without the `agent-` prefix. */
  const order = () => hub.ids().map((id) => id.replace(/^agent-/, ""));
  const scene = () => d.of("scene").at(-1)!.scene;
  const press = (button: "top" | "middle" | "bottom") =>
    d.send({ t: "event", kind: "button", button, press: "short" });
  return { clock, hub, agents, d, report, order, scene, press };
}

describe("the attention order", () => {
  test("tiers: an ask, failed news, other news, working, calm; a quiet notice keeps its tier", () => {
    const t = (status: "calm" | "working" | "notice" | "needs-you", mark?: string) =>
      attentionTier({ id: "x", status, ...(mark ? { mark } : {}) });
    expect([
      t("needs-you"),
      t("notice", "cross"),
      t("notice", "check"),
      t("working"),
      t("calm"),
    ]).toEqual([0, 1, 2, 3, 4]);
    // An answered ask (a notice settled from the start) goes back down with the calm ones.
    expect(attentionTier({ id: "x", status: "notice", mark: "check", settled: true })).toBe(4);
  });

  test("asks oldest first, news newest first, working and calm as they are", () => {
    const o = new AttentionOrder();
    const w = (id: string, status: "calm" | "working" | "notice" | "needs-you", mark?: string) => ({
      id,
      status,
      ...(mark ? { mark } : {}),
    });
    o.order([w("a", "working"), w("b", "working"), w("c", "working"), w("d", "calm")], 0);
    // At 10 c asks, at 20 a asks: c stays first. At 30 b is done; d stays calm last.
    o.order([w("a", "working"), w("b", "working"), w("c", "needs-you"), w("d", "calm")], 10);
    expect(
      o.order(
        [w("a", "needs-you"), w("b", "notice", "check"), w("c", "needs-you"), w("d", "calm")],
        30,
      ),
    ).toEqual(["c", "a", "b", "d"]);
    // Two more finish: the newest news first, failed above done.
    o.order([w("e", "notice", "check"), w("b", "notice", "check")], 40);
    expect(
      o.order(
        [w("b", "notice", "check"), w("e", "notice", "check"), w("f", "notice", "cross")],
        50,
      ),
    ).toEqual(["f", "e", "b"]);
  });

  test("the setting: attention by default, fixed when asked for", () => {
    expect(agentsOrder(undefined, {})).toBe("attention");
    expect(agentsOrder("fixed", {})).toBe("fixed");
    expect(agentsOrder(undefined, { OPENSHRIMP_AGENTS_ORDER: "fixed" })).toBe("fixed");
    expect(agentsOrder("attention", { OPENSHRIMP_AGENTS_ORDER: "fixed" })).toBe("attention");
  });

  test("a bad flag refuses to start; a bad environment value falls back to attention with a warning", () => {
    expect(() => agentsOrder("urgent", {})).toThrow(
      '--agents-order: "urgent" is not fixed or attention',
    );
    const warned: string[] = [];
    expect(agentsOrder(undefined, { OPENSHRIMP_AGENTS_ORDER: "fixd" }, (l) => warned.push(l))).toBe(
      "attention",
    );
    expect(warned).toEqual([
      'OPENSHRIMP_AGENTS_ORDER: "fixd" is not fixed or attention; the agents are ordered by attention',
    ]);
  });

  test("an ask's own `since` orders the asks (it survives a restart); ties fall back to when seen", () => {
    const o = new AttentionOrder();
    const ask = (id: string, since?: number) => ({
      id,
      status: "needs-you" as const,
      ...(since !== undefined ? { since } : {}),
    });
    // Seen at the same moment (a restart), listed newest first: the oldest `since` goes first.
    expect(o.order([ask("new", 5000), ask("old", 1000), ask("mid", 3000)], 9000)).toEqual([
      "old",
      "mid",
      "new",
    ]);
    // Without a `since`, when the order saw it.
    expect(o.order([ask("x"), ask("old", 1000)], 9500)).toEqual(["old", "x"]);
  });
});

describe("agents ordered by attention in the hub", () => {
  test("fixed: nothing moves when an agent asks", () => {
    const { report, order } = setup("fixed");
    report("a", "working");
    report("b", "working");
    report("b", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    expect(order()).toEqual(["a", "b"]);
  });

  test("attention is the hub's default for the agents", () => {
    const { hub, report, order } = setup();
    report("a", "working");
    expect(hub.show(cpuSpec(), { id: "cpu", owner: "token:x" }).ok).toBe(true);
    report("b", "working");
    report("b", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    expect(order()).toEqual(["b", "cpu", "a"]);
  });

  test("working → ask jumps to the top; done arrives above the working; the oldest ask stays first", () => {
    const { report, order, scene } = setup("attention");
    report("a", "working");
    report("b", "working");
    report("c", "working");
    report("c", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    expect(order()).toEqual(["c", "a", "b"]);
    // The move arrives in the same scene as the ask: the ask is on top and open.
    expect(scene().panes.map((p) => `${p.widget}${p.open ? "*" : ""}`)).toEqual([
      "agent-c*",
      "agent-a",
      "agent-b",
    ]);
    report("b", "done");
    expect(order()).toEqual(["c", "b", "a"]);
    // A second ask queues below the first, which stays open.
    report("a", "needs-you", { question: "Delete it?", choices: ["Yes", "No"] });
    expect(order()).toEqual(["c", "a", "b"]);
    expect(scene().panes.find((p) => p.open)?.widget).toBe("agent-c");
    // Failed news goes above done.
    report("d", "failed");
    expect(order()).toEqual(["c", "a", "d", "b"]);
  });

  test("ask answered → working: it moves down, below the news, in the scene that drops the ask", () => {
    const { report, order, d, clock } = setup("attention");
    report("a", "working");
    report("b", "done");
    report("c", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    // b's news rose as a peek over a, alone full screen: the order waits until it settles.
    expect(order()).toEqual(["a", "b", "c"]);
    clock.advance(PEEK_MS);
    expect(order()).toEqual(["c", "b", "a"]);
    d.send({ t: "event", kind: "choose", widget: "agent-c", element: "choice", value: "0" });
    report("c", "working");
    expect(order()).toEqual(["b", "c", "a"]);
    // Ties keep their order: c went working before a in the list and stays there.
    clock.advance(60_000);
    report("a", "working", { detail: "Edit · hub.ts" });
    expect(order()).toEqual(["b", "c", "a"]);
  });

  test("by default an answered ask settles to the bottom, below working, before the agent reports (#94, #99)", () => {
    const { report, order, d, clock } = setup();
    report("a", "working");
    report("b", "done");
    report("c", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    clock.advance(PEEK_MS);
    expect(order()).toEqual(["c", "b", "a"]);
    d.send({ t: "event", kind: "choose", widget: "agent-c", element: "choice", value: "0" });
    // The got-it beat, then the settled notice ranks with the calm ones: under the working agent.
    clock.advance(ANSWERED_MS + ORDER_CALM_MS);
    expect(order()).toEqual(["b", "a", "c"]);
  });

  test("other owners' widgets keep their places; the agents move among theirs", () => {
    const { hub, report, order } = setup("attention");
    report("a", "working");
    expect(hub.show(cpuSpec(), { id: "cpu", owner: "token:x" }).ok).toBe(true);
    report("b", "working");
    report("b", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    expect(order()).toEqual(["b", "cpu", "a"]);
  });

  test("not under a widget full screen: the order waits, the dots keep stepping order, then it lands", () => {
    const { report, order, scene, press } = setup("attention");
    report("a", "working");
    report("b", "working");
    press("middle");
    expect(scene().layout).toBe("focus");
    expect(scene().panes[0]!.widget).toBe("agent-a");
    report("b", "done");
    // b's news peeks over a and settles into a split two seconds later; until then nothing moves.
    expect(scene().peek?.widget).toBe("agent-b");
    expect(order()).toEqual(["a", "b"]);
    expect(scene().dots).toMatchObject({ at: 0, statuses: ["working", "notice"] });
  });

  test("the peek settles: the order lands with the split", () => {
    const { report, order, scene, clock, press } = setup("attention");
    report("a", "working");
    report("b", "working");
    press("middle");
    report("b", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    expect(order()).toEqual(["a", "b"]);
    clock.advance(2000);
    expect(scene().layout).toBe("stack");
    expect(order()).toEqual(["b", "a"]);
  });

  test("full screen by the user: left / right page in the stepping order; leaving lands the order", () => {
    const { report, order, scene, press } = setup("attention");
    report("a", "working");
    report("b", "working");
    report("c", "working");
    press("middle");
    const focused = scene().panes[0]!.widget;
    expect(focused).toBe("agent-a");
    report("c", "done");
    // The news peeks; looking at it focuses it, still in arrival order.
    press("middle");
    expect(scene().panes[0]!.widget).toBe("agent-c");
    expect(order()).toEqual(["a", "b", "c"]);
    expect(scene().dots).toMatchObject({ at: 2 });
    // Back to the stack: the pane looked at stays open (the user's), so the order still waits.
    press("middle");
    expect(order()).toEqual(["a", "b", "c"]);
    // Up past the first pane closes it: the order lands.
    press("top");
    press("top");
    press("top");
    expect(scene().panes.some((p) => p.open)).toBe(false);
    expect(order()).toEqual(["c", "a", "b"]);
  });

  test("the got-it beat: a choice holds the order for a moment, then it lands by itself", () => {
    const { hub, report, order, d, clock } = setup("attention");
    report("a", "working");
    // An MCP ask (not an agent): answered, it stays an ask; the agents move around it after the beat.
    expect(
      hub.show(
        {
          schemaVersion: 2,
          root: "w",
          elements: {
            w: { type: "Widget", props: { status: "needs-you" }, children: ["h", "c"] },
            h: { type: "Headline", props: { text: "Ship it?" } },
            c: {
              type: "Choice",
              props: {
                options: [
                  { label: "Yes", value: "y" },
                  { label: "No", value: "n" },
                ],
              },
            },
          },
        },
        { id: "q", owner: "token:x" },
      ).ok,
    ).toBe(true);
    report("b", "working");
    expect(order()).toEqual(["a", "q", "b"]);
    d.send({ t: "event", kind: "choose", widget: "q", element: "c", value: "y" });
    report("b", "done");
    expect(order()).toEqual(["a", "q", "b"]);
    clock.advance(ANSWERED_MS);
    expect(order()).toEqual(["b", "q", "a"]);
  });
});

describe("the calm period and restarts (#87's review)", () => {
  test("a full screen nobody touches holds the order for a minute after the last press, no longer", () => {
    const { report, order, press, clock, scene, d } = setup("attention");
    report("a", "working");
    report("b", "working");
    report("c", "done");
    clock.advance(PEEK_MS);
    report("a", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    expect(order()).toEqual(["a", "c", "b"]);
    // The user pages to b full screen and walks away.
    press("middle");
    press("bottom");
    press("bottom");
    expect(scene().layout).toBe("focus");
    expect(scene().panes[0]!.widget).toBe("agent-b");
    const lastPress = clock.now();
    // a's ask is answered in the terminal: no touch on the board.
    clock.advance(5000);
    report("a", "working");
    expect(order()).toEqual(["a", "c", "b"]);
    const scenes = d.of("scene").length;
    clock.advance(lastPress + ORDER_CALM_MS - clock.now() - 1);
    expect(order()).toEqual(["a", "c", "b"]);
    clock.advance(1);
    // The order lands by itself, in a scene of its own; b stays full screen.
    expect(order()).toEqual(["c", "a", "b"]);
    expect(d.of("scene").length).toBe(scenes + 1);
    expect(scene().panes[0]!.widget).toBe("agent-b");
  });

  test("with the order fixed the calm period changes nothing", () => {
    const { report, order, press, clock } = setup("fixed");
    report("a", "working");
    report("b", "working");
    report("b", "needs-you", { question: "Run it?", choices: ["Yes", "No"] });
    press("middle");
    clock.advance(ORDER_CALM_MS * 2);
    report("b", "working");
    expect(order()).toEqual(["a", "b"]);
  });

  test("after a restart the asks are ordered by when they began asking", () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-order-"));
    try {
      const clock = new ManualClock();
      const run = () => {
        const hub = new Hub({ dev: true, clock, order: { agents: "attention" } });
        const store = new DocStore(join(dir, "agents"), { maxBytes: MAX_AGENT_BYTES });
        const agents = new Agents(hub, clock, { store, doneAfterMs: 0 });
        const order = () => hub.ids().map((id) => id.replace(/^agent-/, ""));
        return { hub, agents, order, stop: () => (agents.close(), hub.close()) };
      };
      const a = run();
      const ask = (id: string) =>
        a.agents.report(id, { project: id, state: "needs-you", question: `${id}?` });
      a.agents.report("x", { project: "x", state: "working" });
      a.agents.report("y", { project: "y", state: "working" });
      a.agents.report("z", { project: "z", state: "working" });
      clock.advance(5000);
      ask("z");
      clock.advance(5000);
      ask("x");
      clock.advance(5000);
      ask("y");
      clock.advance(PEEK_MS * 3);
      expect(a.order()).toEqual(["z", "x", "y"]);
      a.stop();
      clock.advance(60_000);
      // The documents keep the places the widgets were added in (x, y, z); the asks' `since`
      // puts the oldest first again once the restored asks' peeks have settled.
      const b = run();
      clock.advance(PEEK_MS * 3);
      expect(b.order()).toEqual(["z", "x", "y"]);
      b.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
