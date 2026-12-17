import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENTITIES_MAX, validateWidget, type EntityItem } from "@openshrimp/schema";
import { compile } from "./compile.ts";
import { NOTICE_CALM_MS } from "@openshrimp/os";
import {
  AGENT_TTL_MS,
  Agents,
  type AgentsView,
  DONE_AFTER_MS,
  entityId,
  GRID_SHOWN_MAX,
  projectGridId,
  gridWidget,
} from "./agents.ts";
import { agentsView } from "./config.ts";
import { MAX_AGENT_BYTES } from "./data.ts";
import { Hub } from "./hub.ts";
import type { WidgetOrder } from "./order.ts";
import { linkSync } from "@openshrimp/link/bun";
import { DocStore } from "./store.ts";
import { cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";

const cpu = cpuSpec();
/** The grid these tests look at: one project's (each grid on its own, #307). */
const GRID_ID = projectGridId("openshrimp");

// One grid for all agents (`--agents-view grid`, #215): the widget spec the hub sends (the
// device's drawing is layer 2's), the order, the asks beside it, the agents' rules, restarts in
// both views and across a switch.

const MIN = 60_000;
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup(
  opts: { doneAfterMs?: number; order?: WidgetOrder; view?: AgentsView; store?: string } = {},
  clock = new ManualClock(),
) {
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const hub = new Hub({ dev: true, clock, log });
  const store = opts.store
    ? new DocStore(join(opts.store, "agents"), { maxBytes: MAX_AGENT_BYTES, log })
    : undefined;
  const agents = new Agents(hub, clock, {
    log,
    view: opts.view ?? "grid",
    ...(opts.doneAfterMs !== undefined ? { doneAfterMs: opts.doneAfterMs } : {}),
    ...(opts.order ? { order: opts.order } : {}),
    ...(store ? { store } : {}),
  });
  const d = new FakeDevice(hub);
  d.send(hello());
  const stop = () => (agents.close(), hub.close());
  return { clock, hub, agents, lines, d, stop };
}

const ok = <T>(r: ({ ok: true } & T) | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r;
};

type Spec = { elements: Record<string, { type: string; props: Record<string, unknown> }> };
const items = (hub: Hub, grid = GRID_ID): EntityItem[] =>
  ((hub.get(grid)?.spec as Spec | undefined)?.elements.agents?.props.items as EntityItem[]) ?? [];
const gridStatus = (hub: Hub) => (hub.get(GRID_ID)!.spec as Spec).elements.widget!.props.status;
const order = (hub: Hub) => items(hub).map((i) => i.id);
const asks = (hub: Hub) => hub.ids().filter((id) => id.startsWith("agent-"));
const quiet = (hub: Hub, id: string) => hub.snapshot().widgets.find((w) => w.id === id)?.quiet;
/** The grid as a device gets it: valid by the catalog, Entities its only element. */
function expectValid(hub: Hub) {
  const spec = hub.get(GRID_ID)!.spec;
  const v = validateWidget(spec);
  expect(v.issues.filter((i) => i.severity === "error")).toEqual([]);
  expect(v.ok).toBe(true);
}

const work = (headline: string, project = "openshrimp") => ({
  project,
  state: "working",
  headline,
});

describe("the grid", () => {
  test("one agent: a grid of one item, from the first report to the last", () => {
    const { hub, agents, clock, d } = setup();
    d.take();
    const t0 = clock.now();
    expect(ok(agents.report("s1", work("Fix the login redirect"))).widget).toBe(GRID_ID);
    expect(hub.ids()).toEqual([GRID_ID]);
    expect(items(hub)).toEqual([
      {
        id: "s1",
        name: "openshrimp",
        headline: "Fix the login redirect",
        status: "working",
        since: { $elapsed: new Date(t0).toISOString().replace(".000Z", "Z") },
      },
    ]);
    expect(gridStatus(hub)).toBe("working");
    expectValid(hub);
    // What the device got: one define, the root without a mark, a since or a surface, and the
    // Entities element with the items, the project as its name and the count (#316, the line in
    // a third; new props an older device ignores).
    const define = d.of("define").at(-1)!;
    expect(define).toMatchObject({ id: GRID_ID, status: "working", kind: "agent" });
    expect(define).not.toHaveProperty("since");
    expect(define.elements).toEqual([
      {
        key: "agents",
        type: "Entities",
        props: { items: items(hub), name: "openshrimp", count: { n: 1 } },
      },
    ]);
    expect(agents.status("s1")).toMatchObject({ widget: GRID_ID, state: "working", shown: true });
    expect(agents.remove("s1")).toBe(true);
    expect(hub.ids()).toEqual([]);
  });

  test("four agents: asks, failed, done, at work; the ask beside the grid", () => {
    const { hub, agents, clock } = setup();
    ok(agents.report("w", work("Write the docs")));
    clock.advance(1000);
    ok(agents.report("d", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    clock.advance(1000);
    ok(agents.report("f", { project: "openshrimp", state: "failed", headline: "Deploy stopped" }));
    clock.advance(1000);
    ok(
      agents.report("a", {
        project: "openshrimp",
        state: "needs-you",
        question: "Delete the dist folder?",
        choices: ["Delete", "Keep"],
      }),
    );
    expect(order(hub)).toEqual(["a", "f", "d", "w"]);
    expect(items(hub).map((i) => [i.status, i.mark])).toEqual([
      ["needs-you", undefined],
      ["notice", "cross"],
      ["notice", "check"],
      ["working", undefined],
    ]);
    expect(items(hub)[0]!.headline).toBe("Delete the dist folder?");
    expect(gridStatus(hub)).toBe("notice");
    expectValid(hub);
    // The ask is its own widget, the same as with one widget per agent.
    expect(asks(hub)).toEqual(["agent-a"]);
    const ask = hub.get("agent-a")!.spec as Spec;
    expect(ask.elements.widget!.props.status).toBe("needs-you");
    expect(ask.elements.choice!.props.options).toEqual([
      { label: "Delete", value: "0" },
      { label: "Keep", value: "1" },
    ]);
    expect(agents.status("a")!.widget).toBe("agent-a");
    expect(agents.status("w")!.widget).toBe(GRID_ID);
  });

  test("eighteen agents: the 12 that need the user most, in the order; among equals the older first", () => {
    expect(GRID_SHOWN_MAX).toBe(12);
    expect(GRID_SHOWN_MAX).toBeLessThanOrEqual(ENTITIES_MAX);
    const { hub, agents, clock } = setup();
    for (let i = 0; i < 18; i++) {
      const state = ["working", "done", "failed", "needs-you"][i % 4]!;
      ok(agents.report(`s${i}`, { project: "openshrimp", state, headline: `Task number ${i}` }));
      clock.advance(1000);
    }
    const by = (s: number) =>
      Array.from({ length: 18 }, (_, i) => i)
        .filter((i) => i % 4 === s)
        .map((i) => `s${i}`);
    // 4 asks, 4 failed, 5 done, 5 at work: the newest done and every working agent wait.
    expect(order(hub)).toEqual([...by(3), ...by(2), ...by(1).slice(0, 4)]);
    expect(agents.status("s17")).toMatchObject({ state: "done", shown: false });
    expect(agents.status("s0")).toMatchObject({ state: "working", shown: false });
    // Every ask shows, in the grid or not.
    expect(asks(hub)).toHaveLength(by(3).length);
    expectValid(hub);
  });

  test("thirteen agents: 12 shown, the 13th waits and moves in as a place frees up", () => {
    const { hub, agents, clock } = setup({ doneAfterMs: MIN });
    for (let i = 0; i < 13; i++) {
      ok(agents.report(`s${i}`, work(`Task number ${i}`)));
      clock.advance(1000);
    }
    // All at work: the older first, so the newest waits.
    expect(order(hub)).toEqual(Array.from({ length: 12 }, (_, i) => `s${i}`));
    expect(agents.status("s11")).toMatchObject({ widget: GRID_ID, shown: true });
    expect(agents.status("s12")).toMatchObject({ widget: GRID_ID, shown: false });
    // The 13th finishes: done ranks above at work, so it moves in and the 12th oldest waits.
    ok(agents.report("s12", { project: "openshrimp", state: "done" }));
    expect(order(hub)[0]).toBe("s12");
    expect(order(hub)).not.toContain("s11");
    expect(agents.status("s11")).toMatchObject({ shown: false });
    expectValid(hub);
    // It leaves after its minute: s11 is back.
    clock.advance(MIN);
    expect(order(hub)).not.toContain("s12");
    expect(order(hub).at(-1)).toBe("s11");
    expect(agents.status("s11")).toMatchObject({ shown: true });
  });

  test("forty agents: 12 shown; the others move in as places free up", () => {
    const { hub, agents, clock } = setup();
    for (let i = 0; i < 40; i++) {
      ok(agents.report(`s${i}`, work(`Task number ${i}`)));
      clock.advance(1000);
    }
    expect(items(hub)).toHaveLength(GRID_SHOWN_MAX);
    // One of the waiting ones asks: it moves in at the top, its ask beside the grid.
    ok(agents.report("s39", { project: "openshrimp", state: "needs-you", question: "Go on?" }));
    expect(order(hub)[0]).toBe("s39");
    expect(asks(hub)).toEqual(["agent-s39"]);
    // Thirty go: everybody left has a place.
    for (let i = 0; i < 30; i++) agents.remove(`s${i}`);
    expect(order(hub)).toEqual(["s39", ...Array.from({ length: 9 }, (_, i) => `s${i + 30}`)]);
    expectValid(hub);
  });

  test("the grid dismissed with more than 12: only the shown ones are put away", () => {
    const { hub, agents, clock } = setup();
    for (let i = 0; i < 14; i++) {
      ok(agents.report(`s${i}`, work(`Task number ${i}`)));
      clock.advance(1000);
    }
    // An assistant dismisses it (a working grid is not flicked away on the device).
    ok(hub.dismiss(GRID_ID, { owner: "assistant", compose: true }));
    // The two that waited were never seen: they come in now.
    expect(order(hub)).toEqual(["s12", "s13"]);
    expect(agents.status("s0")).toMatchObject({ shown: false });
    expect(agents.status("s13")).toMatchObject({ shown: true });
  });

  test("a full grid's define, in the longest texts, fits the link's message", () => {
    const { hub, agents, clock } = setup();
    const grid = projectGridId("漢".repeat(30));
    for (let i = 0; i < GRID_SHOWN_MAX; i++) {
      const id = `${String(i).padStart(2, "0")}${"a".repeat(34)}`; // 36: the longest item id
      // Three bytes a character (the longest the texts take: CJK), every field at its limit.
      ok(
        agents.report(id, {
          project: "漢".repeat(30),
          state: "working",
          headline: "字".repeat(60),
        }),
      );
      clock.advance(1000);
    }
    expect(items(hub, grid)).toHaveLength(GRID_SHOWN_MAX);
    // What a device that connects now gets: the whole grid in one define.
    const late = new FakeDevice(hub);
    late.send(hello());
    const define = late.of("define").find((m) => m.id === grid)!;
    const size = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;
    expect(size(define)).toBeGreaterThan(3_500);
    expect(size(define)).toBeLessThan(6 * 1024);
    // At the element's 32 (once the firmware patches in place): about 10.5 KB, still well
    // inside the link's message.
    const all = items(hub, grid);
    const full = Array.from({ length: ENTITIES_MAX }, (_, i) => ({
      ...all[i % all.length]!,
      id: `${String(i).padStart(2, "0")}${"b".repeat(34)}`,
    }));
    const compiled = compile(gridWidget(full, "working"), {});
    expect(size(compiled)).toBeGreaterThan(10_000);
    expect(size(compiled)).toBeLessThan(linkSync().maxBody());
  });

  test("a change of state re-sorts; working agents never swap among themselves", () => {
    const { hub, agents, clock } = setup();
    for (const id of ["a", "b", "c"]) {
      ok(agents.report(id, work(`Task ${id}`)));
      clock.advance(1000);
    }
    expect(order(hub)).toEqual(["a", "b", "c"]);
    // A new headline moves nothing.
    ok(agents.report("a", work("Something else entirely")));
    expect(order(hub)).toEqual(["a", "b", "c"]);
    ok(agents.report("c", { project: "openshrimp", state: "done" }));
    expect(order(hub)).toEqual(["c", "a", "b"]);
    ok(agents.report("b", { project: "openshrimp", state: "needs-you" }));
    expect(order(hub)).toEqual(["b", "c", "a"]);
    expect(asks(hub)).toEqual(["agent-b"]);
    // Back to work: the ask closes, the item moves back by when its state began (newest).
    clock.advance(1000);
    ok(agents.report("b", work("Task b")));
    expect(asks(hub)).toEqual([]);
    expect(order(hub)).toEqual(["c", "a", "b"]);
  });

  test("--agents-order fixed: the items by arrival", () => {
    const { hub, agents, clock } = setup({ order: "fixed" });
    for (const id of ["a", "b", "c"]) {
      ok(agents.report(id, work(`Task ${id}`)));
      clock.advance(1000);
    }
    ok(agents.report("c", { project: "openshrimp", state: "needs-you" }));
    expect(order(hub)).toEqual(["a", "b", "c"]);
  });

  test("an id the element can't take gets a stable digest of its own", () => {
    expect(entityId("8c1f2e8a-4b0e-4d6a-9f3e-2a1b3c4d5e6f")).toBe(
      "8c1f2e8a-4b0e-4d6a-9f3e-2a1b3c4d5e6f",
    );
    const long = "a".repeat(57);
    expect(entityId(long)).toMatch(/^x-[0-9a-f]{34}$/);
    expect(entityId(long)).toBe(entityId(long));
    expect(entityId("my.session")).not.toBe(entityId("my_session"));
    const { hub, agents } = setup();
    ok(agents.report("my.session", work("Dots in the id")));
    ok(agents.report(long, work("A long id")));
    expect(order(hub)).toEqual([entityId("my.session"), entityId(long)]);
    expectValid(hub);
  });
});

describe("asks beside the grid", () => {
  test("answered on the device: the agent's poll gets it, the ask closes, the item says the choice", () => {
    const { hub, agents, clock, d } = setup({ doneAfterMs: 5 * MIN });
    ok(agents.report("w", work("Write the docs")));
    ok(
      agents.report("q", {
        project: "openshrimp",
        state: "needs-you",
        question: "Push to main?",
        choices: ["Push", "Wait"],
      }),
    );
    expect(asks(hub)).toEqual(["agent-q"]);
    d.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value: "0" });
    expect(agents.status("q")!.answer).toEqual({ value: "Push", label: "Push", choice: 0 });
    // The got-it beat on the ask, then it closes; the item: done, the choice with the check,
    // ranked with the quiet ones, not news for the grid.
    clock.advance(1000);
    expect(asks(hub)).toEqual([]);
    expect(items(hub).map((i) => [i.id, i.status, i.mark, i.headline])).toEqual([
      ["w", "working", undefined, "Write the docs"],
      ["q", "notice", "check", "Push"],
    ]);
    expect(gridStatus(hub)).toBe("working");
    expectValid(hub);
    // The same ask reported again keeps its answer and opens nothing.
    ok(
      agents.report("q", {
        project: "openshrimp",
        state: "needs-you",
        question: "Push to main?",
        choices: ["Push", "Wait"],
      }),
    );
    expect(asks(hub)).toEqual([]);
    // It leaves like a finished agent.
    clock.advance(5 * MIN);
    expect(order(hub)).toEqual(["w"]);
  });

  test("an ask without a question (a permission prompt) gets its widget too", () => {
    const { hub, agents } = setup();
    ok(agents.report("p", { project: "openshrimp", state: "needs-you", detail: "Bash" }));
    expect(asks(hub)).toEqual(["agent-p"]);
    expect(items(hub)[0]).toMatchObject({
      status: "needs-you",
      headline: "Waiting for your answer",
    });
    expect(gridStatus(hub)).toBe("working");
  });

  test("the grid dismissed: its agents leave until they report again; an open ask stays", () => {
    const { hub, agents } = setup();
    ok(agents.report("done", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    ok(agents.report("work", work("Write the docs")));
    ok(agents.report("ask", { project: "openshrimp", state: "needs-you", question: "Go on?" }));
    // Dismissed outright (the hub's own dismiss; putting it away hides it, below).
    ok(hub.dismiss(GRID_ID, { owner: "assistant", compose: true }));
    expect(order(hub)).toEqual(["ask"]);
    expect(asks(hub)).toEqual(["agent-ask"]);
    // A finished agent stays away for another "done"; a working one comes back with its report.
    ok(agents.report("done", { project: "openshrimp", state: "done" }));
    ok(agents.report("work", work("Write the docs")));
    expect(order(hub)).toEqual(["ask", "work"]);
  });
});

describe("the grid put away (ADR 0017)", () => {
  const assistant = { owner: "token:assistant", compose: true };
  const shelf = (hub: Hub) => hub.snapshot().scene.shelf ?? 0;

  test("one done, three working: cleared, the grid goes to the shelf and the done one leaves", () => {
    const { hub, agents, clock } = setup();
    for (const id of ["w1", "w2", "w3"]) {
      ok(agents.report(id, work(`Task ${id}`)));
      clock.advance(1000);
    }
    ok(agents.report("d", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    expect(gridStatus(hub)).toBe("notice");
    // "Clear the screen": every widget, a sweep.
    const r = hub.putAway(hub.ids(), assistant);
    expect(r).toMatchObject({ hidden: [GRID_ID], dismissed: [], spared: [] });
    expect(hub.where(GRID_ID)).toBe("shelf");
    expect(shelf(hub)).toBe(1);
    expect(hub.snapshot().scene.panes).toEqual([]);
    // On the shelf: the agents at work, never a finished one.
    expect(order(hub)).toEqual(["w1", "w2", "w3"]);
    expect(gridStatus(hub)).toBe("working");
    expect(agents.status("d")).toMatchObject({ shown: false });
    expect(agents.status("w1")).toMatchObject({ shown: true });
    // The done agent starts a turn: it joins the grid, which stays on the shelf.
    ok(agents.report("d", work("Next task")));
    expect(order(hub)).toContain("d");
    expect(hub.where(GRID_ID)).toBe("shelf");
    // bring_back returns it.
    expect(ok(hub.bringBack(GRID_ID, assistant))).toMatchObject({ was: "shelf", now: "screen" });
    expect(hub.snapshot().scene.panes.map((p) => p.widget)).toEqual([GRID_ID]);
  });

  test("on the shelf: an agent asking brings its ask; one finishing brings the grid", () => {
    const { hub, agents } = setup();
    ok(agents.report("w1", work("One")));
    ok(agents.report("w2", work("Two")));
    hub.putAway([GRID_ID], assistant, { named: true });
    expect(hub.where(GRID_ID)).toBe("shelf");
    // An ask: its own widget comes as always; the grid (working) stays on the shelf.
    ok(agents.report("w2", { project: "openshrimp", state: "needs-you", question: "Go on?" }));
    expect(hub.where("agent-w2")).toBe("screen");
    expect(hub.where(GRID_ID)).toBe("shelf");
    // A finish is news: the grid comes back.
    ok(agents.report("w1", { project: "openshrimp", state: "done", headline: "Done" }));
    expect(hub.where(GRID_ID)).toBe("screen");
  });

  test("flicked away on the device with a finished agent in it: hidden too", () => {
    const { hub, agents, d } = setup();
    ok(agents.report("done", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    ok(agents.report("work", work("Write the docs")));
    d.send({ t: "event", kind: "dismiss", widget: GRID_ID });
    expect(hub.where(GRID_ID)).toBe("shelf");
    expect(order(hub)).toEqual(["work"]);
  });

  test("a grid of only finished agents is dismissed, as any finished widget", () => {
    const { hub, agents } = setup();
    ok(agents.report("d1", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    ok(agents.report("d2", { project: "openshrimp", state: "failed", headline: "Build broke" }));
    expect(hub.putAway([GRID_ID], assistant)).toMatchObject({ dismissed: [GRID_ID] });
    expect(hub.has(GRID_ID)).toBe(false);
    expect(hub.snapshot().scene.shelf).toBeUndefined();
  });
});

describe("an ask again inside the got-it second", () => {
  const ask = (question: string) => ({
    project: "openshrimp",
    state: "needs-you",
    question,
    choices: ["Push", "Wait"],
  });
  for (const view of ["each", "grid"] as const)
    for (const again of ["Push to main?", "Push the tags too?"])
      test(`${view}: answered, working inside the second, then ${again === "Push to main?" ? "the same" : "another"} question`, () => {
        const { hub, agents, clock, d } = setup({ view });
        ok(agents.report("q", ask("Push to main?")));
        const rev = hub.get("agent-q")!.rev;
        d.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value: "0" });
        clock.advance(300);
        ok(agents.report("q", { project: "openshrimp", state: "working", headline: "Pushing" }));
        clock.advance(300);
        d.take();
        ok(agents.report("q", ask(again)));
        expect(agents.status("q")!.answer).toBeUndefined();
        clock.advance(2000);
        expect(hub.has("agent-q")).toBe(true);
        // Asked anew: a new rev went to the device (the answered look of the old one is gone),
        // and an answer to it counts.
        expect(hub.get("agent-q")!.rev).toBeGreaterThan(rev);
        expect(d.of("define").some((m) => m.id === "agent-q")).toBe(true);
        d.send({
          t: "event",
          kind: "choose",
          widget: "agent-q",
          element: "choice",
          value: "1",
          rev: hub.get("agent-q")!.rev,
        } as never);
        expect(agents.status("q")!.answer).toMatchObject({ value: "Wait", choice: 1 });
        if (view === "grid") expect(items(hub)[0]).toMatchObject({ id: "q", status: "needs-you" });
      });
});

describe("the agents' rules in the grid", () => {
  test("done and failed leave after the configured time, silent ones after the TTL; the grid with the last", () => {
    const { hub, agents, clock } = setup();
    ok(agents.report("d", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    ok(agents.report("w", work("Write the docs")));
    clock.advance(DONE_AFTER_MS);
    expect(order(hub)).toEqual(["w"]);
    expect(agents.status("d")).toMatchObject({ shown: false });
    // Another "done" from the same turn keeps it away.
    ok(agents.report("d", { project: "openshrimp", state: "done" }));
    expect(order(hub)).toEqual(["w"]);
    clock.advance(AGENT_TTL_MS);
    expect(hub.ids()).toEqual([]);
    expect(agents.status("w")).toBeNull();
  });

  test("full screen: a finished agent leaves the grid on time, unless it is the last", () => {
    const { hub, agents, clock } = setup({ doneAfterMs: MIN });
    ok(agents.report("d", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    ok(agents.report("w", work("Write the docs")));
    expect(hub.fullScreen()).toBe(GRID_ID);
    clock.advance(MIN);
    expect(order(hub)).toEqual(["w"]);
    ok(agents.report("w", { project: "openshrimp", state: "done" }));
    clock.advance(10 * MIN);
    expect(hub.fullScreen()).toBe(GRID_ID);
    expect(order(hub)).toEqual(["w"]);
    hub.show({ ...cpu }, { id: "cpu" }); // the screen splits: they moved on
    clock.advance(1000);
    expect(hub.has(GRID_ID)).toBe(false);
  });

  test("waking: only a newly finished agent is news; a headline or a newcomer is not", () => {
    const { hub, agents, clock } = setup();
    ok(agents.report("d", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    ok(agents.report("w", work("Write the docs")));
    expect(quiet(hub, GRID_ID)).toBe(false);
    clock.advance(NOTICE_CALM_MS);
    expect(quiet(hub, GRID_ID)).toBe(true);
    // Work goes on: the quiet notice stays quiet.
    ok(agents.report("w", work("Write the changelog")));
    ok(agents.report("n", work("A newcomer")));
    ok(agents.report("n", { project: "openshrimp", state: "failed" }));
    // ...until an agent finishes: that wakes it (once).
    expect(quiet(hub, GRID_ID)).toBe(false);
    clock.advance(NOTICE_CALM_MS);
    expect(quiet(hub, GRID_ID)).toBe(true);
    // A new headline for the failed one changes the grid, and is no news either.
    const before = JSON.stringify(items(hub));
    ok(agents.report("n", { project: "openshrimp", state: "failed", headline: "Exit code one" }));
    expect(JSON.stringify(items(hub))).not.toBe(before);
    expect(quiet(hub, GRID_ID)).toBe(true);
  });
});

describe("restarts and switching the view", () => {
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "openshrimp-grid-"));
    cleanups.push(() => rmSync(d, { recursive: true, force: true }));
    return d;
  };

  /** Three agents (at work, done, asking) under `view`, then the hub stops. */
  function seed(store: string, clock: ManualClock, view: AgentsView) {
    const a = setup({ store, view }, clock);
    ok(a.agents.report("work", work("Build the thing")));
    clock.advance(MIN);
    ok(a.agents.report("done", { project: "openshrimp", state: "done", headline: "Tests pass" }));
    clock.advance(MIN);
    ok(
      a.agents.report("ask", {
        project: "openshrimp",
        state: "needs-you",
        question: "Push to main?",
        choices: ["Push", "Wait"],
      }),
    );
    const out = { ids: a.hub.ids(), items: items(a.hub) };
    a.stop();
    return out;
  }

  test("grid, then grid again: the same grid and ask, with their ages", () => {
    const store = dir();
    const clock = new ManualClock();
    const before = seed(store, clock, "grid");
    expect(before.ids.sort()).toEqual(["agent-ask", GRID_ID]);
    clock.advance(2 * MIN);
    const b = setup({ store }, clock);
    cleanups.push(b.stop);
    expect(b.hub.ids().sort()).toEqual(["agent-ask", GRID_ID]);
    expect(items(b.hub)).toEqual(before.items);
    expect(b.lines.some((l) => l.includes("3 back on the screen"))).toBe(true);
    // The done agent keeps its remaining time across the restart.
    // It finished at 1 min; the hub restarted at 4: it leaves at 1 + 10.
    b.clock.advance(DONE_AFTER_MS - 3 * MIN - 1);
    expect(order(b.hub)).toEqual(["ask", "done", "work"]);
    b.clock.advance(1);
    expect(order(b.hub)).toEqual(["ask", "work"]);
  });

  test("each → grid → each: no orphan widget either way", () => {
    const store = dir();
    const clock = new ManualClock();
    const before = seed(store, clock, "each");
    expect(before.ids.sort()).toEqual(["agent-ask", "agent-done", "agent-work"]);
    const g = setup({ store }, clock);
    expect(g.hub.ids().sort()).toEqual(["agent-ask", GRID_ID]);
    expect(order(g.hub)).toEqual(["ask", "done", "work"]);
    expectValid(g.hub);
    g.stop();
    const e = setup({ store, view: "each" }, clock);
    cleanups.push(e.stop);
    expect(e.hub.ids().sort()).toEqual(["agent-ask", "agent-done", "agent-work"]);
    expect(readdirSync(join(store, "agents")).sort()).toEqual([
      "agent-ask.json",
      "agent-done.json",
      "agent-work.json",
    ]);
  });

  test("an answered ask comes back as its item, without an ask widget", () => {
    const store = dir();
    const clock = new ManualClock();
    const a = setup({ store }, clock);
    ok(
      a.agents.report("q", {
        project: "openshrimp",
        state: "needs-you",
        question: "Push to main?",
        choices: ["Push", "Wait"],
      }),
    );
    a.d.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value: "1" });
    a.stop();
    const b = setup({ store }, clock);
    cleanups.push(b.stop);
    expect(b.hub.ids()).toEqual([GRID_ID]);
    expect(items(b.hub)[0]).toMatchObject({ status: "notice", mark: "check", headline: "Wait" });
  });
});

describe("the setting", () => {
  test("each by default; grid from the flag or OPENSHRIMP_AGENTS_VIEW; anything else refused", () => {
    expect(agentsView(undefined, {})).toBe("each");
    expect(agentsView("grid", {})).toBe("grid");
    expect(agentsView(undefined, { OPENSHRIMP_AGENTS_VIEW: " grid " })).toBe("grid");
    expect(agentsView("each", { OPENSHRIMP_AGENTS_VIEW: "grid" })).toBe("each");
    expect(() => agentsView("tiles", {})).toThrow(
      '--agents-view: "tiles" is not each (one widget per agent, the default) or grid (one grid per project)',
    );
    expect(() => agentsView(undefined, { OPENSHRIMP_AGENTS_VIEW: "gird" })).toThrow(
      'OPENSHRIMP_AGENTS_VIEW: "gird" is not each',
    );
    expect(() => agentsView("grid-per-project", {})).toThrow('"grid-per-project" is "grid" now');
    expect(() => agentsView("", {})).toThrow('--agents-view: "" is not each');
  });
});
