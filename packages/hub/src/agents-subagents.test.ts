import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOTICE_CALM_MS } from "@openshrimp/os";
import type { EntityItem } from "@openshrimp/schema";
import {
  AGENT_TTL_MS,
  Agents,
  type AgentsView,
  CHILD_TTL_MS,
  DONE_AFTER_MS,
  nameOf,
  projectGridId,
} from "./agents.ts";
import { MAX_AGENT_BYTES } from "./data.ts";
import { Hub } from "./hub.ts";
import { DocStore } from "./store.ts";
import { FakeDevice, hello, ManualClock } from "./test-kit.ts";

// #306: what a report says about an agent (source, project, parent) and Claude Code's subagents:
// they belong to their parent (its count, never a widget, never news, never an ask).

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});
const MIN = 60_000;

function setup(opts: { view?: AgentsView; store?: string } = {}, clock = new ManualClock()) {
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const hub = new Hub({ dev: true, clock, log });
  const store = opts.store
    ? new DocStore(join(opts.store, "agents"), { maxBytes: MAX_AGENT_BYTES, log })
    : undefined;
  const agents = new Agents(hub, clock, {
    log,
    view: opts.view ?? "each",
    ...(store ? { store } : {}),
  });
  const d = new FakeDevice(hub);
  d.send(hello());
  d.take();
  const stop = () => (agents.close(), hub.close());
  cleanups.push(stop);
  return { clock, hub, agents, lines, d, stop, store };
}
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-subagents-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const ok = <T>(r: ({ ok: true } & T) | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r;
};
type El = { type: string; props: Record<string, unknown> };
const name = (hub: Hub, id: string) =>
  ((hub.get(`agent-${id}`)?.spec.elements as Record<string, El> | undefined)?.name?.props
    .text as string) ?? null;
const items = (hub: Hub): EntityItem[] =>
  ((hub.get(GRID_ID)?.spec.elements as Record<string, El> | undefined)?.agents?.props
    .items as EntityItem[]) ?? [];
const GRID_ID = projectGridId("openshrimp");
const quiet = (hub: Hub, id: string) => hub.snapshot().widgets.find((w) => w.id === id)?.quiet;

const session = {
  project: "openshrimp",
  state: "working",
  headline: "Fix the login",
  source: "claude-code",
};
const sub = (parent: string, state = "working") => ({
  parent,
  state,
  headline: "Explore",
  source: "claude-code",
});

describe("source, project, parent (#306)", () => {
  test("kept and said by status; a report without them is a top-level agent as before", () => {
    const { agents } = setup();
    ok(agents.report("s1", session));
    ok(agents.report("old", { project: "api", state: "working", headline: "Old plugin" }));
    expect(agents.status("s1")).toMatchObject({ source: "claude-code", widget: "agent-s1" });
    expect(agents.status("s1")).not.toHaveProperty("parent");
    expect(agents.status("old")).not.toHaveProperty("source");
    // A later report that leaves them out keeps them.
    ok(agents.report("s1", { project: "openshrimp", state: "done" }));
    expect(agents.status("s1")?.source).toBe("claude-code");
    // A subagent: the parent's project when it says none.
    ok(agents.report("a1", sub("s1")));
    expect(agents.status("a1")).toMatchObject({
      parent: "s1",
      source: "claude-code",
      widget: "agent-s1",
      shown: true,
      state: "working",
    });
  });

  test("lenient source; a parent that is no id, or the agent itself, is refused", () => {
    const { agents } = setup();
    ok(agents.report("s1", { ...session, source: `  claude-code\u0007${"x".repeat(80)}` }));
    expect(agents.status("s1")!.source!.length).toBe(40);
    expect(agents.report("a1", { ...sub("s1"), parent: "no spaces allowed" }).ok).toBe(false);
    const self = agents.report("s9", { ...session, parent: "s9" });
    expect(self).toEqual({ ok: false, error: "parent: an agent is not its own parent" });
    // Without a project and without a parent: refused as before.
    expect(agents.report("x", { state: "working" }).ok).toBe(false);
  });

  test("a known agent never gains a parent: its widget stays, its removal works", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", session));
    ok(agents.report("s2", { ...session, project: "api" }));
    expect(agents.report("s2", { ...session, parent: "s1" })).toEqual({
      ok: false,
      error: 'parent: "s2" is a top-level agent; a parent is said in an agent\'s first report',
    });
    expect(agents.status("s2")).not.toHaveProperty("parent");
    expect(name(hub, "s1")).toBe("openshrimp");
    expect(agents.remove("s2")).toBe(true);
    expect(hub.ids()).toEqual(["agent-s1"]);
  });

  test("a subagent's parent does not change: both counts stay right", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", session));
    ok(agents.report("s2", { ...session, project: "api" }));
    ok(agents.report("a1", sub("s1")));
    expect(agents.report("a1", sub("s2"))).toEqual({
      ok: false,
      error: 'parent: "a1"\'s parent is "s1"; it does not change',
    });
    expect(name(hub, "s1")).toBe("openshrimp +1");
    expect(name(hub, "s2")).toBe("api");
    // The same parent again, or none (the parent is kept, so is its project): fine.
    ok(agents.report("a1", sub("s1")));
    ok(agents.report("a1", { state: "working", detail: "Reading", project: "openshrimp" }));
    expect(agents.status("a1")).toMatchObject({ parent: "s1" });
  });

  test("a parent that is a subagent is refused: removal goes one level deep", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", session));
    ok(agents.report("a1", sub("s1")));
    expect(agents.report("a2", sub("a1"))).toEqual({
      ok: false,
      error: 'parent: "a1" is a subagent; name the top-level agent ("s1")',
    });
    expect(agents.status("a2")).toBeNull();
    agents.remove("s1");
    expect(hub.ids()).toEqual([]);
    expect(agents.status("a1")).toBeNull();
  });

  test("nameOf: the project cut first, the count always whole", () => {
    expect(nameOf("openshrimp")).toBe("openshrimp");
    expect(nameOf("openshrimp", 1)).toBe("openshrimp +1");
    expect(nameOf("openshrimp", 2)).toBe("openshrimp +2");
    expect(nameOf("a-very-long-project-name-indeed", 12)).toBe("a-very-long… +12");
    expect(nameOf("a-very-long-project-name-indeed")).toBe("a-very-long-project-nam…");
  });
});

describe("subagents with one widget per agent", () => {
  test("never a widget of their own; the parent's byline counts those at work", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", session));
    expect(ok(agents.report("a1", sub("s1"))).widget).toBe("agent-s1");
    ok(agents.report("a2", sub("s1")));
    expect(hub.ids()).toEqual(["agent-s1"]);
    expect(name(hub, "s1")).toBe("openshrimp +2");
    // A stop (the plugin removes it) and a finish both leave the count.
    agents.remove("a1");
    expect(name(hub, "s1")).toBe("openshrimp +1");
    ok(agents.report("a2", sub("s1", "done")));
    expect(name(hub, "s1")).toBe("openshrimp");
    expect(hub.ids()).toEqual(["agent-s1"]);
  });

  test("a subagent never asks: its needs-you is working, its question dropped", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", session));
    ok(
      agents.report("a1", {
        parent: "s1",
        state: "needs-you",
        question: "Run the migration?",
        choices: ["Yes", "No"],
      }),
    );
    expect(agents.status("a1")?.state).toBe("working");
    expect(hub.ids()).toEqual(["agent-s1"]);
    expect(hub.snapshot().widgets[0]!.spec.elements.widget!.props).toMatchObject({
      status: "working",
    });
    expect(name(hub, "s1")).toBe("openshrimp +1");
  });

  test("a count change wakes nothing: a quiet done parent stays quiet", () => {
    const { hub, agents, clock } = setup();
    ok(agents.report("s1", { ...session, state: "done" }));
    clock.advance(NOTICE_CALM_MS);
    expect(quiet(hub, "agent-s1")).toBe(true);
    // A background subagent still at work after its session's turn ended.
    ok(agents.report("a1", sub("s1")));
    expect(name(hub, "s1")).toBe("openshrimp +1");
    expect(quiet(hub, "agent-s1")).toBe(true);
    agents.remove("a1");
    expect(name(hub, "s1")).toBe("openshrimp");
    expect(quiet(hub, "agent-s1")).toBe(true);
  });

  test("a finished parent that left does not come back for its subagents", () => {
    const { hub, agents, clock } = setup();
    // Two widgets: neither is full screen, so the finished one leaves on time.
    ok(agents.report("s9", { ...session, project: "api" }));
    ok(agents.report("s1", { ...session, state: "done" }));
    clock.advance(DONE_AFTER_MS);
    expect(hub.ids()).toEqual(["agent-s9"]);
    ok(agents.report("a1", sub("s1")));
    expect(hub.ids()).toEqual(["agent-s9"]);
    expect(agents.status("a1")).toMatchObject({ shown: false });
  });
});

describe("odd orders", () => {
  test("a stop without a start: nothing happens", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", session));
    expect(agents.remove("never-started")).toBe(false);
    expect(name(hub, "s1")).toBe("openshrimp");
  });

  test("a start before its parent: refused without a project; with one, counted once the parent comes", () => {
    const { hub, agents } = setup();
    expect(agents.report("a1", sub("s1"))).toEqual({
      ok: false,
      error: 'parent: no agent "s1" is known; report it first, or say the project',
    });
    expect(agents.status("a1")).toBeNull();
    ok(agents.report("a2", { ...sub("s1"), project: "openshrimp" }));
    expect(hub.ids()).toEqual([]);
    ok(agents.report("s1", session));
    expect(name(hub, "s1")).toBe("openshrimp +1");
  });

  test("the parent gone first takes its subagents; a late subagent report is refused", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", session));
    ok(agents.report("a1", sub("s1")));
    ok(agents.report("a2", sub("s1")));
    agents.remove("s1");
    expect(agents.status("a1")).toBeNull();
    expect(agents.status("a2")).toBeNull();
    expect(hub.ids()).toEqual([]);
    // A tool call of a subagent that was still on its way.
    expect(agents.report("a1", sub("s1")).ok).toBe(false);
    // Its stop after the session's end: nothing.
    expect(agents.remove("a2")).toBe(false);
  });

  test("a stop that never came: the subagent goes after its own silence", () => {
    const { hub, agents, clock } = setup();
    ok(agents.report("s1", session));
    ok(agents.report("a1", sub("s1")));
    ok(agents.report("a2", sub("s1")));
    clock.advance(CHILD_TTL_MS / 2);
    // a2 is still heard from (its tool calls); the session too.
    ok(agents.report("a2", { ...sub("s1"), detail: "Read · a.txt" }));
    ok(agents.report("s1", session));
    clock.advance(CHILD_TTL_MS / 2);
    expect(agents.status("a1")).toBeNull();
    expect(name(hub, "s1")).toBe("openshrimp +1");
    clock.advance(CHILD_TTL_MS / 2);
    expect(name(hub, "s1")).toBe("openshrimp");
  });

  test("a session that dies silent takes its subagents with it", () => {
    const { hub, agents, clock } = setup();
    ok(agents.report("s1", session));
    ok(agents.report("a1", sub("s1")));
    for (let t = 0; t < AGENT_TTL_MS; t += CHILD_TTL_MS / 2) {
      clock.advance(CHILD_TTL_MS / 2);
      if (t + CHILD_TTL_MS < AGENT_TTL_MS) ok(agents.report("a1", sub("s1")));
    }
    expect(agents.status("s1")).toBeNull();
    expect(agents.status("a1")).toBeNull();
    expect(hub.ids()).toEqual([]);
  });

  test("a finished subagent is forgotten after the done time", () => {
    const { agents, clock } = setup();
    ok(agents.report("s1", session));
    ok(agents.report("a1", sub("s1", "done")));
    expect(agents.status("a1")?.state).toBe("done");
    clock.advance(DONE_AFTER_MS);
    expect(agents.status("a1")).toBeNull();
  });
});

describe("subagents in the grid", () => {
  test("top-level agents only: the parent's item counts its subagents, no news for it", () => {
    const { hub, agents, d } = setup({ view: "grid" });
    ok(agents.report("s1", session));
    ok(agents.report("s2", { ...session, state: "done", headline: "Tests pass" }));
    d.take();
    ok(agents.report("a1", sub("s1")));
    expect(items(hub).map((i) => i.id)).toEqual(["s2", "s1"]);
    expect(items(hub).find((i) => i.id === "s1")!.name).toBe("openshrimp +1");
    expect(agents.status("a1")).toMatchObject({ widget: GRID_ID, shown: true });
    // The change went out as a patch of the items, and the scene says nothing new.
    expect(d.of("define").filter((m) => m.id === GRID_ID)).toEqual([]);
  });
});

describe("subagents across a restart", () => {
  test("format 2 for a subagent, 1 for the rest; both come back, the count with them", () => {
    const store = dir();
    const clock = new ManualClock();
    const a = setup({ store }, clock);
    ok(a.agents.report("s1", session));
    ok(a.agents.report("a1", sub("s1")));
    const parentDoc = JSON.parse(readFileSync(join(store, "agents", "agent-s1.json"), "utf8"));
    const childDoc = JSON.parse(readFileSync(join(store, "agents", "agent-a1.json"), "utf8"));
    expect(parentDoc).toMatchObject({ v: 1, source: "claude-code" });
    expect(parentDoc).not.toHaveProperty("parent");
    expect(childDoc).toMatchObject({ v: 2, parent: "s1", project: "openshrimp" });
    a.stop();
    const b = setup({ store }, clock);
    expect(b.hub.ids()).toEqual(["agent-s1"]);
    expect(name(b.hub, "s1")).toBe("openshrimp +1");
    expect(b.agents.status("a1")).toMatchObject({ parent: "s1", state: "working" });
    // The log counts widgets: the subagent is neither back nor kept off.
    expect(b.lines).toContain(
      "agents: 1 back on the screen, 0 kept off it, 0 silent for too long and dropped",
    );
  });

  test("a subagent's identical reports write its document once (each view)", () => {
    const clock = new ManualClock();
    const { agents, store } = setup({ store: dir() }, clock);
    ok(agents.report("s1", session));
    const writes: string[] = [];
    const set = store!.set.bind(store!);
    store!.set = (n: string, v: unknown) => (writes.push(n), set(n, v));
    for (let i = 0; i < 5; i++) {
      ok(agents.report("a1", sub("s1")));
      clock.advance(1000);
    }
    expect(writes.filter((n) => n === "agent-a1")).toEqual(["agent-a1"]);
  });

  test("a subagent whose parent did not come back is dropped; one silent too long too", () => {
    const store = dir();
    const clock = new ManualClock();
    const a = setup({ store }, clock);
    ok(a.agents.report("s1", session));
    ok(a.agents.report("s2", { ...session, project: "api" }));
    ok(a.agents.report("orphan", sub("s1")));
    ok(a.agents.report("stale", sub("s2")));
    a.stop();
    rmSync(join(store, "agents", "agent-s1.json"));
    clock.advance(CHILD_TTL_MS);
    const b = setup({ store }, clock);
    expect(b.agents.status("orphan")).toBeNull();
    expect(b.agents.status("stale")).toBeNull();
    expect(name(b.hub, "s2")).toBe("api");
  });

  test("a document from before #306 (no source, no parent) comes back as a top-level agent", () => {
    const store = dir();
    const clock = new ManualClock();
    mkdirSync(join(store, "agents"), { recursive: true });
    const t = clock.now();
    writeFileSync(
      join(store, "agents", "agent-s1.json"),
      JSON.stringify({
        v: 1,
        state: "working",
        project: "openshrimp",
        headline: "Fix the login",
        since: t,
        left: false,
        hidden: false,
        heard: t,
        place: 0,
      }),
    );
    const b = setup({ store }, clock);
    expect(b.hub.ids()).toEqual(["agent-s1"]);
    expect(b.agents.status("s1")).toEqual({ widget: "agent-s1", state: "working", shown: true });
  });

  test("the time between two reports of a subagent is counted from its last one", () => {
    const store = dir();
    const clock = new ManualClock();
    const a = setup({ store }, clock);
    ok(a.agents.report("s1", session));
    ok(a.agents.report("a1", sub("s1")));
    clock.advance(10 * MIN);
    ok(a.agents.report("a1", { ...sub("s1"), detail: "Bash · bun test" }));
    a.stop();
    clock.advance(CHILD_TTL_MS - 10 * MIN);
    const b = setup({ store }, clock);
    // Heard 10 minutes after it started: still within its silence after the restart. (Reports
    // that change nothing are written at most every minute; this one changed the detail.)
    expect(b.agents.status("a1")).not.toBeNull();
  });
});
