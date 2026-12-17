import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHELF_WIDGET } from "@openshrimp/protocol";
import type { EntityItem } from "@openshrimp/schema";
import {
  Agents,
  type AgentsView,
  allot,
  DONE_AFTER_MS,
  GRID_ID,
  GRID_SHOWN_MAX,
  gridWidget,
  projectGridId,
  STOPPED_MAX,
  STOPPED_MS,
  VIEW_TTL_MS,
  VIEWS_MAX,
  viewId,
} from "./agents.ts";
import { MAX_AGENT_BYTES } from "./data.ts";
import { Hub } from "./hub.ts";
import { callTool } from "./mcp.ts";
import { DocStore } from "./store.ts";
import { FakeDevice, hello, ManualClock } from "./test-kit.ts";

// #307: a grid is a filter. The view `grid` shows one grid per project, each an ordinary
// widget; an assistant can ask for a view by filter (`showView`). All grids together hold at most
// GRID_SHOWN_MAX agents (the device's memory).

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup(opts: { view?: AgentsView; store?: string } = {}, clock = new ManualClock()) {
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const hub = new Hub({ dev: true, clock, log });
  const store = opts.store
    ? new DocStore(join(opts.store, "agents"), { maxBytes: MAX_AGENT_BYTES, log })
    : undefined;
  const agents = new Agents(hub, clock, {
    log,
    view: opts.view ?? "grid",
    ...(store ? { store } : {}),
  });
  const d = new FakeDevice(hub);
  d.send(hello());
  const stop = () => (agents.close(), hub.close());
  cleanups.push(stop);
  return { clock, hub, agents, lines, d, stop };
}
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-views-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const ok = <T>(r: ({ ok: true } & T) | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r;
};
type Spec = { elements: Record<string, { type: string; props: Record<string, unknown> }> };
const items = (hub: Hub, id: string): EntityItem[] =>
  ((hub.get(id)?.spec as Spec | undefined)?.elements.agents?.props.items as EntityItem[]) ?? [];
const ids = (hub: Hub, id: string) => items(hub, id).map((i) => i.id);
const status = (hub: Hub, id: string) => (hub.get(id)!.spec as Spec).elements.widget!.props.status;
const grids = (hub: Hub) => hub.ids().filter((id) => id.startsWith("agents-"));
const work = (project: string, headline = "On a task") => ({ project, state: "working", headline });
const done = (project: string, headline = "Tests pass") => ({ project, state: "done", headline });
const assistant = { owner: "token:assistant", compose: true };

const A = projectGridId("openshrimp");
const B = projectGridId("api");

describe("one grid per project", () => {
  test("two projects, two grids; an ask beside its project's grid; each comes and goes with its agents", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", work("openshrimp")));
    ok(agents.report("s2", work("api")));
    ok(agents.report("s3", work("openshrimp")));
    expect(grids(hub)).toEqual([A, B]);
    expect(ids(hub, A)).toEqual(["s1", "s3"]);
    expect(ids(hub, B)).toEqual(["s2"]);
    expect(agents.status("s2")).toMatchObject({ widget: B, shown: true });
    // An ask: its own widget, beside its project's grid.
    ok(agents.report("s2", { project: "api", state: "needs-you", question: "Push now?" }));
    expect(hub.ids()).toContain("agent-s2");
    expect(ids(hub, B)).toEqual(["s2"]);
    // The project's last agent goes: its grid with it; the other stays as it was.
    agents.remove("s2");
    expect(grids(hub)).toEqual([A]);
    expect(hub.ids()).not.toContain("agent-s2");
    expect(ids(hub, A)).toEqual(["s1", "s3"]);
  });

  test("one agent alone in its project: a grid of one item", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", work("openshrimp", "Fix the login")));
    expect(items(hub, A)).toEqual([
      expect.objectContaining({ id: "s1", name: "openshrimp", headline: "Fix the login" }),
    ]);
  });

  test("ids: stable, safe and distinct for any project name; never the name itself", () => {
    const names = [
      "openshrimp",
      "OpenShrimp",
      "a/b c?d#e",
      "漢字のプロジェクト",
      "x".repeat(200),
      `${"x".repeat(199)}y`,
      "my-project-with-a-long-name-1",
      "my-project-with-a-long-name-2",
      "",
    ];
    const got = names.map(projectGridId);
    expect(new Set(got).size).toBe(names.length);
    for (const id of got) expect(id).toMatch(/^agents-p-[0-9a-f]{16}$/);
    expect(projectGridId("openshrimp")).toBe(A);
    // Two projects that share their first 24 characters (the byline cuts there): two grids.
    const { hub, agents } = setup();
    ok(agents.report("s1", work(names[5]!)));
    ok(agents.report("s2", work(names[6]!)));
    ok(agents.report("s3", work(names[7]!)));
    expect(grids(hub)).toHaveLength(3);
    // An asked view's id is of its filter, and never a project's.
    expect(viewId({ project: "openshrimp" })).toMatch(/^agents-v-[0-9a-f]{16}$/);
    expect(viewId({ project: "openshrimp" })).toBe(viewId({ project: "openshrimp" }));
    expect(viewId({ project: "a", source: "b" })).not.toBe(viewId({ project: "b", source: "a" }));
  });

  test("waking and status per grid: a finish is news for its own grid only", () => {
    const { hub, agents, clock, d } = setup();
    ok(agents.report("s1", work("openshrimp")));
    ok(agents.report("s2", work("api")));
    d.take();
    ok(agents.report("s1", done("openshrimp")));
    expect(status(hub, A)).toBe("notice");
    expect(status(hub, B)).toBe("working");
    // B changing (a new headline) is no news: its define/patch goes out, the scene keeps A first.
    clock.advance(1000);
    ok(agents.report("s2", work("api", "Another task")));
    const sceneB = hub.snapshot().widgets.find((w) => w.id === B)!;
    expect(sceneB.quiet).toBe(false);
    expect(hub.snapshot().widgets.map((w) => w.id)).toEqual([A, B]);
  });

  test("put away and dismissed: each grid on its own", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", work("openshrimp")));
    ok(agents.report("s2", work("api")));
    ok(agents.report("s3", done("api")));
    // Put away A (alive): to the shelf; B stays.
    expect(hub.putAway([A], assistant, { named: true })).toMatchObject({ hidden: [A] });
    expect(hub.where(A)).toBe("shelf");
    expect(hub.where(B)).toBe("screen");
    // A comes back by itself when its agent finishes.
    ok(agents.report("s1", done("openshrimp")));
    expect(hub.where(A)).toBe("screen");
    // B dismissed: its agents leave until they report again; A's stay.
    ok(hub.dismiss(B, assistant));
    expect(grids(hub)).toEqual([A]);
    expect(agents.status("s2")).toMatchObject({ shown: false });
    expect(agents.status("s1")).toMatchObject({ shown: true });
    ok(agents.report("s2", work("api")));
    expect(ids(hub, B)).toEqual(["s2"]);
  });

  test("full screen: a project's last finished agent waits, though other projects have agents", () => {
    const { hub, agents, clock, d } = setup();
    ok(agents.report("s1", done("openshrimp")));
    ok(agents.report("s2", work("api")));
    // Open A full screen (middle on the first pane).
    d.send({ t: "event", kind: "button", button: "middle", widget: A } as never);
    if (hub.fullScreen() !== A) hub.bringBack(A);
    expect(hub.fullScreen()).toBe(A);
    clock.advance(DONE_AFTER_MS);
    expect(ids(hub, A)).toEqual(["s1"]);
    // The user moves on: it leaves.
    ok(agents.report("s2", work("api")));
    hub.bringBack(B);
    clock.advance(2000);
    expect(hub.has(A)).toBe(false);
  });

  test("the single grid from before #307 is taken away; switching the view leaves nothing over", () => {
    const store = dir();
    const clock = new ManualClock();
    const a = setup({ store, view: "each" }, clock);
    ok(a.agents.report("s1", work("openshrimp")));
    ok(a.agents.report("s2", work("api")));
    a.stop();
    // A hub with the old grid on its screen (as one started before this change would draw it).
    const hub = new Hub({ dev: true, clock });
    cleanups.push(() => hub.close());
    ok(
      hub.show(
        gridWidget(
          [{ id: "s1", name: "openshrimp", headline: "On a task", status: "working" }],
          "working",
        ),
        { id: GRID_ID, owner: "agents", alive: true },
      ),
    );
    const agents = new Agents(hub, clock, {
      view: "grid",
      store: new DocStore(join(store, "agents"), { maxBytes: MAX_AGENT_BYTES }),
    });
    cleanups.push(() => agents.close());
    expect(hub.ids().sort()).toEqual([A, B].sort());
    agents.close();
    // And back to one widget each: no grid left.
    const c = setup({ store, view: "each" }, clock);
    expect(c.hub.ids().sort()).toEqual(["agent-s1", "agent-s2"]);
  });

  test("a restart brings each project's grid back, with its asks", () => {
    const store = dir();
    const clock = new ManualClock();
    const a = setup({ store }, clock);
    ok(a.agents.report("s1", work("openshrimp")));
    ok(a.agents.report("s2", { project: "api", state: "needs-you", question: "Go on?" }));
    a.stop();
    const b = setup({ store }, clock);
    expect(b.hub.ids().sort()).toEqual([A, B, "agent-s2"].sort());
    expect(ids(b.hub, B)).toEqual(["s2"]);
  });
});

describe("all grids together: at most 12 agents", () => {
  test("each grid its most urgent first, the rest by attention; the others wait and move in", () => {
    const { hub, agents, clock } = setup();
    for (const p of ["a", "b", "c"])
      for (let i = 0; i < 6; i++) {
        ok(agents.report(`${p}${i}`, work(p)));
        clock.advance(1000);
      }
    const all = grids(hub).flatMap((g) => ids(hub, g));
    expect(all).toHaveLength(GRID_SHOWN_MAX);
    // Every grid gets its most urgent first, then the places left go to the oldest working.
    expect(ids(hub, projectGridId("a"))).toEqual(["a0", "a1", "a2", "a3", "a4", "a5"]);
    expect(ids(hub, projectGridId("b"))).toEqual(["b0", "b1", "b2", "b3", "b4"]);
    expect(ids(hub, projectGridId("c"))).toEqual(["c0"]);
    expect(agents.status("c5")).toMatchObject({ shown: false });
    // c5 finishes: it is c's most urgent now and takes c's first place; c0 waits.
    ok(agents.report("c5", done("c")));
    expect(ids(hub, projectGridId("c"))).toEqual(["c5"]);
    expect(agents.status("c0")).toMatchObject({ shown: false });
    expect(grids(hub).flatMap((g) => ids(hub, g))).toHaveLength(GRID_SHOWN_MAX);
    expect(ids(hub, projectGridId("b"))).toEqual(["b0", "b1", "b2", "b3", "b4"]);
  });

  test("more projects than places: the most urgent grids show, the rest wait", () => {
    const { hub, agents, clock } = setup();
    for (let i = 0; i < 14; i++) {
      ok(agents.report(`s${i}`, work(`p${i}`)));
      clock.advance(1000);
    }
    expect(grids(hub)).toHaveLength(GRID_SHOWN_MAX);
    ok(agents.report("s13", done("p13")));
    expect(hub.has(projectGridId("p13"))).toBe(true);
    expect(hub.has(projectGridId("p12"))).toBe(false);
  });

  test("allot: an asked view gets its first place before the projects", () => {
    const e = (id: string, state: "working" | "done", since: number) => ({
      id,
      a: { state, project: "p", since, place: since },
      item: { id, name: "p", headline: "x", status: state === "done" ? "notice" : "working" },
    });
    const wanted = [
      { g: { id: "p1", by: "project" }, all: [e("x1", "done", 1)] },
      { g: { id: "v1", by: "asked" }, all: [e("y1", "working", 2)] },
    ] as never;
    const out = allot(wanted);
    expect([...out.keys()]).toEqual(["v1", "p1"]);
  });

  test("several projects never push a question or a fresh notice off the screen", () => {
    const { hub, agents, clock } = setup();
    for (let i = 0; i < 8; i++) {
      ok(agents.report(`s${i}`, work(`p${i}`)));
      clock.advance(1000);
    }
    ok(agents.report("q", { project: "p0", state: "needs-you", question: "Merge it?" }));
    ok(agents.report("s7", done("p7")));
    expect(hub.where("agent-q")).toBe("screen");
    expect(hub.where(projectGridId("p7"))).toBe("screen");
    // The grids with only working agents are the ones that wait.
    const waiting = grids(hub).filter((g) => hub.where(g) === "waiting");
    expect(waiting.length).toBeGreaterThan(0);
    for (const g of waiting) expect(status(hub, g)).toBe("working");
  });
});

describe("a view an assistant asks for (#307)", () => {
  test("shown by filter, kept current, leaves like any widget; agents untouched", () => {
    const { hub, agents } = setup({ view: "each" });
    ok(agents.report("s1", { ...work("openshrimp"), source: "claude-code" }));
    ok(agents.report("s2", work("api")));
    const v = ok(agents.showView({ project: "openshrimp" }));
    expect(v).toEqual({ ok: true, id: viewId({ project: "openshrimp" }), agents: 1 });
    expect(ids(hub, v.id)).toEqual(["s1"]);
    // Kept current without anyone asking again.
    ok(agents.report("s3", work("openshrimp")));
    expect(ids(hub, v.id)).toEqual(["s1", "s3"]);
    ok(agents.report("s3", done("openshrimp")));
    expect(ids(hub, v.id)).toEqual(["s3", "s1"]);
    // The same filter again: the same widget.
    expect(ok(agents.showView({ project: " openshrimp " })).id).toBe(v.id);
    // By source.
    const bySource = ok(agents.showView({ source: "claude-code" }));
    expect(ids(hub, bySource.id)).toEqual(["s1"]);
    // Dismissed: over; the agents keep their widgets.
    ok(hub.dismiss(v.id, assistant));
    expect(hub.has(v.id)).toBe(false);
    expect(hub.has("agent-s1")).toBe(true);
    ok(agents.report("s1", work("openshrimp")));
    expect(hub.has(v.id)).toBe(false);
  });

  test("put away, it stays on the shelf when its agents finish, until brought back", () => {
    const { hub, agents } = setup({ view: "each" });
    ok(agents.report("s1", work("openshrimp")));
    const v = ok(agents.showView({ project: "openshrimp" }));
    expect(hub.putAway([v.id], assistant, { named: true })).toMatchObject({ hidden: [v.id] });
    ok(agents.report("s1", done("openshrimp")));
    expect(hub.where(v.id)).toBe("shelf");
    expect(ids(hub, v.id)).toEqual(["s1"]);
    // Brought back on purpose: a view on the screen again, with its news.
    ok(hub.bringBack(v.id, assistant));
    expect(hub.where(v.id)).toBe("screen");
    ok(agents.report("s2", done("openshrimp")));
    expect(status(hub, v.id)).toBe("notice");
  });

  test("its last agent gone, the view is over", () => {
    const { hub, agents } = setup({ view: "each" });
    ok(agents.report("s1", work("openshrimp")));
    const v = ok(agents.showView({ project: "openshrimp" }));
    agents.remove("s1");
    expect(hub.has(v.id)).toBe(false);
    ok(agents.report("s1", work("openshrimp")));
    expect(hub.has(v.id)).toBe(false);
  });

  test("an empty or misspelled filter: an honest answer that names the projects; case forgiven", () => {
    const { agents } = setup({ view: "each" });
    expect(agents.showView({ project: "openshrimp" })).toEqual({
      ok: false,
      error: 'No agent matches project "openshrimp". No agent is on the screen now.',
    });
    ok(agents.report("s1", work("openshrimp")));
    ok(agents.report("s2", work("api")));
    expect(agents.showView({ project: "openshrimpp" })).toEqual({
      ok: false,
      error:
        'No agent matches project "openshrimpp". Projects with agents on the screen: api, openshrimp.',
    });
    // One widget per agent: all of them in one view is a view worth asking for.
    expect(agents.showView({})).toMatchObject({ ok: true, agents: 2 });
    // A field of blanks is never a filter.
    expect(agents.showView({ project: "  " })).toEqual({
      ok: false,
      error: "project: only blanks; name one or leave it out",
    });
    expect(agents.showView({ source: "" }).ok).toBe(false);
    expect(ok(agents.showView({ project: "OpenShrimp" })).id).toBe(
      viewId({ project: "openshrimp" }),
    );
  });

  test("a session's subagents by parent; with the view grid a project alone is its own grid", () => {
    const { hub, agents } = setup();
    ok(agents.report("s1", work("openshrimp")));
    ok(agents.report("a1", { parent: "s1", state: "working", headline: "Explore" }));
    ok(agents.report("a2", { parent: "s1", state: "working", headline: "Plan" }));
    const v = ok(agents.showView({ parent: "s1" }));
    expect(ids(hub, v.id)).toEqual(["a1", "a2"]);
    expect(items(hub, v.id)[0]).toMatchObject({ headline: "Explore", name: "openshrimp" });
    agents.remove("a1");
    expect(ids(hub, v.id)).toEqual(["a2"]);
    // The view grid: a project's own grid, brought back if it was put away; not a second one.
    hub.putAway([A], assistant, { named: true });
    expect(ok(agents.showView({ project: "openshrimp" }))).toMatchObject({ id: A });
    expect(hub.where(A)).toBe("screen");
  });

  test("kept across a restart; its document is no agent for an older hub", () => {
    const store = dir();
    const clock = new ManualClock();
    const a = setup({ store, view: "each" }, clock);
    ok(a.agents.report("s1", work("openshrimp")));
    const v = ok(a.agents.showView({ project: "openshrimp" }));
    a.stop();
    expect(readdirSync(join(store, "agents")).sort()).toEqual(
      ["agent-s1.json", `${v.id}.json`].sort(),
    );
    // A release before #307 reads only `agent-…` documents.
    expect(`${v.id}.json`.startsWith("agent-")).toBe(false);
    const b = setup({ store, view: "each" }, clock);
    expect(ids(b.hub, v.id)).toEqual(["s1"]);
    ok(b.hub.dismiss(v.id, assistant));
    expect(readdirSync(join(store, "agents"))).toEqual(["agent-s1.json"]);
  });

  test("the assistant's tool: show_agents, its answer and its refusal", async () => {
    const { hub, agents } = setup({ view: "each" });
    ok(agents.report("s1", work("openshrimp")));
    const ctx = { owner: "token:assistant", compose: true, agents };
    const call = async (args: unknown) => {
      const r = await callTool(hub, "show_agents", args, ctx);
      return { error: r.isError === true, text: (r.content[0] as { text: string }).text };
    };
    expect(await call({ project: "openshrimp" })).toEqual({
      error: false,
      text: `Showing 1 agent as "${viewId({ project: "openshrimp" })}"; the hub keeps it current.`,
    });
    expect(await call({ project: "nope" })).toEqual({
      error: true,
      text: 'No agent matches project "nope". Projects with agents on the screen: openshrimp.',
    });
    expect((await call({ project: 3 })).error).toBe(true);
    expect((await call({ tags: ["x"] })).error).toBe(true);
    // A watched token has no tools at all.
    const r = await callTool(hub, "show_agents", {}, { owner: "token:w", compose: false, agents });
    expect(r.isError).toBe(true);
  });
});

describe("asked views, bounded (#307's review)", () => {
  // Twelve views once took every place and removed the project grids; the 13th was "empty".
  const many = (agents: Agents, project: string, n: number) => {
    for (let i = 0; i < n; i++) ok(agents.report(`${project}${i}`, work(project)));
  };

  test("an empty filter with the view grid: refused, the project grids show every agent", () => {
    const { agents, hub } = setup();
    ok(agents.report("s1", work("openshrimp")));
    for (const where of [{}, { project: " " }]) expect(agents.showView(where).ok).toBe(false);
    expect(agents.showView({})).toEqual({
      ok: false,
      error:
        "The project grids already show every agent. Name a project, a session (parent, for its subagents) or a source.",
    });
    expect(grids(hub)).toEqual([A]);
  });

  test("every project's grid gets its first agent before a view gets a second", () => {
    const { hub, agents } = setup();
    for (const p of ["a", "b", "c", "d", "e"])
      for (let i = 0; i < 3; i++)
        ok(agents.report(`${p}${i}`, { ...work(p), ...(p < "c" ? { source: "x" } : {}) }));
    // A view over two projects' agents: its own grid, beside the five.
    const x = ok(agents.showView({ source: "x" }));
    const shown = (id: string) => ids(hub, id).length;
    const all = [..."abcde"].map(projectGridId);
    for (const id of all) expect(shown(id)).toBeGreaterThan(0);
    expect(shown(x.id)).toBeGreaterThan(0);
    expect([...all, x.id].reduce((n, id) => n + shown(id), 0)).toBe(GRID_SHOWN_MAX);
  });

  test("allot: views first, then each project its first, then the rest; the shelf takes none", () => {
    const e = (id: string, since: number) => ({
      id,
      a: { state: "working", project: "p", since, place: since },
      item: { id, name: "p", headline: "x", status: "working" },
    });
    const list = (pre: string, n: number) =>
      Array.from({ length: n }, (_, i) => e(`${pre}${i}`, i));
    const projects = Array.from({ length: 10 }, (_, i) => ({
      g: { id: `p${i}`, by: "project" },
      all: list(`p${i}-`, 3),
    }));
    const out = allot([
      { g: { id: "v1", by: "asked" }, all: list("v1-", 12) },
      { g: { id: "v2", by: "asked" }, all: list("v2-", 12), shelved: true },
      ...projects,
    ] as never);
    // v1 one, ten projects one each: 11; one place left by attention. v2 on the shelf: its first,
    // outside the twelve.
    for (let i = 0; i < 10; i++) expect(out.get(`p${i}`)!.length).toBeGreaterThan(0);
    expect(out.get("v2")!.map((x) => x.id)).toEqual(["v2-0"]);
    const placed = [...out].filter(([k]) => k !== "v2").reduce((n, [, l]) => n + l.length, 0);
    expect(placed).toBe(GRID_SHOWN_MAX);
  });

  test("a view on the shelf takes no places from the project grids", () => {
    const { hub, agents } = setup();
    for (let i = 0; i < 6; i++) ok(agents.report(`a${i}`, { ...work("a"), source: "s" }));
    many(agents, "b", 6);
    const view = ok(agents.showView({ source: "s" }));
    expect(ids(hub, projectGridId("a")).length + ids(hub, projectGridId("b")).length).toBeLessThan(
      12,
    );
    expect(hub.putAway([view.id], assistant, { named: true })).toMatchObject({ hidden: [view.id] });
    expect(ids(hub, view.id).length).toBe(1);
    expect(ids(hub, projectGridId("a")).length).toBe(6);
    expect(ids(hub, projectGridId("b")).length).toBe(6);
    // Still on the shelf, current, never back by itself.
    ok(agents.report("a0", { ...done("a"), source: "s" }));
    expect(hub.where(view.id)).toBe("shelf");
    expect(ids(hub, view.id)).toEqual(["a0"]);
  });

  test(`at most ${VIEWS_MAX} views: a new one replaces the oldest on the shelf, never one on the screen`, async () => {
    const { hub, agents, clock } = setup({ view: "each" });
    const ps = ["p1", "p2", "p3", "p4"];
    for (const p of ps) ok(agents.report(`s-${p}`, work(p)));
    const vs = ps.slice(0, 3).map((p) => {
      clock.advance(1000);
      return ok(agents.showView({ project: p })).id;
    });
    for (const v of vs) expect(hub.where(v)).toBe("screen");
    // All three on the screen: the user may be looking at any of them, so none goes.
    expect(agents.showView({ project: "p4" })).toEqual({
      ok: false,
      error:
        '3 views are on the screen (project "p1"; project "p2"; project "p3"); put one away first.',
    });
    // Two on the shelf: the older of those goes, though p1 on the screen is older still.
    for (const v of [vs[2]!, vs[1]!])
      expect(hub.putAway([v], assistant, { named: true })).toMatchObject({ hidden: [v] });
    clock.advance(1000);
    const ctx = { owner: "token:assistant", compose: true, agents };
    const r = await callTool(hub, "show_agents", { project: "p4" }, ctx);
    expect((r.content[0] as { text: string }).text).toBe(
      `Showing 1 agent as "${viewId({ project: "p4" })}"; the hub keeps it current. It replaced the oldest view (project "p2").`,
    );
    expect(hub.has(vs[1]!)).toBe(false);
    expect(hub.where(vs[0]!)).toBe("screen");
    expect(hub.where(vs[2]!)).toBe("shelf");
    // Asked again, a view is the newest: nothing is replaced.
    expect(ok(agents.showView({ project: "p1" }))).not.toHaveProperty("replaced");
  });

  test("a session without subagents at work: the answer says it shows the session", async () => {
    const { hub, agents } = setup({ view: "each" });
    ok(agents.report("s1", work("openshrimp")));
    const ctx = { owner: "token:assistant", compose: true, agents };
    const r = await callTool(hub, "show_agents", { parent: "s1" }, ctx);
    expect((r.content[0] as { text: string }).text).toBe(
      `Showing the session (no subagent at work now) as "${viewId({ parent: "s1" })}"; the hub keeps it current.`,
    );
  });

  test("a day by the wall clock: checked hourly and on every change; a clock stepped back is no end", () => {
    const clock = new ManualClock();
    const later: number[] = [];
    const spy = {
      now: () => clock.now(),
      later: (ms: number, fn: () => void) => (later.push(ms), clock.later(ms, fn)),
    };
    const hub = new Hub({ dev: true, clock: spy, log: () => {} });
    const agents = new Agents(hub, spy, { log: () => {}, view: "each" });
    cleanups.push(() => (agents.close(), hub.close()));
    ok(agents.report("s1", work("openshrimp")));
    const before = later.length;
    const v = ok(agents.showView({ project: "openshrimp" })).id;
    // The view's timer is never longer than an hour (setTimeout holds 24.8 days at most, and
    // the clock may step).
    expect(later.length).toBeGreaterThan(before);
    expect(Math.max(...later.slice(before))).toBeLessThanOrEqual(3_600_000);
    // Stepped back 25 days: the view is not over (its start is in the future: counted from now).
    clock.t -= 25 * 24 * 3_600_000;
    ok(agents.report("s1", work("openshrimp")));
    expect(hub.has(v)).toBe(true);
    // Stepped forward past its day: over at the next change, before any timer.
    clock.t += VIEW_TTL_MS;
    ok(agents.report("s1", work("openshrimp")));
    expect(hub.has(v)).toBe(false);
  });

  test("a view ends a day after it was asked for, restart or not", () => {
    const store = dir();
    const clock = new ManualClock();
    const a = setup({ store, view: "each" }, clock);
    ok(a.agents.report("s1", work("openshrimp")));
    ok(a.agents.report("s2", work("api")));
    // The sessions go on working (they report every hour), the views have their day.
    const pass = (agents: Agents, ms: number) => {
      for (let t = 0; t < ms; t += 3_600_000) {
        clock.advance(Math.min(3_600_000, ms - t));
        ok(agents.report("s1", work("openshrimp")));
        ok(agents.report("s2", work("api")));
      }
    };
    const v1 = ok(a.agents.showView({ project: "openshrimp" })).id;
    pass(a.agents, 3_600_000);
    const v2 = ok(a.agents.showView({ project: "api" })).id;
    pass(a.agents, VIEW_TTL_MS - 3_600_000 - 1000);
    expect(a.hub.has(v1)).toBe(true);
    pass(a.agents, 1000);
    expect(a.hub.has(v1)).toBe(false);
    expect(a.hub.has(v2)).toBe(true);
    // Down for two hours (the agents are still known after): v2's day ended meanwhile.
    a.stop();
    clock.advance(2 * 3_600_000);
    const b = setup({ store, view: "each" }, clock);
    expect(b.hub.has("agent-s2")).toBe(true);
    expect(b.hub.has(v2)).toBe(false);
    expect(readdirSync(join(store, "agents")).filter((n) => n.startsWith("agents-v-"))).toEqual([]);
  });

  test("a session's subagents: between two of them the view shows the session; it ends with it", () => {
    const { hub, agents } = setup({ view: "each" });
    ok(agents.report("s1", work("openshrimp")));
    ok(agents.report("a1", { parent: "s1", state: "working", headline: "Explore" }));
    const v = ok(agents.showView({ parent: "s1" })).id;
    agents.remove("a1");
    expect(ids(hub, v)).toEqual(["s1"]);
    ok(agents.report("a2", { parent: "s1", state: "working", headline: "Plan" }));
    expect(ids(hub, v)).toEqual(["a2"]);
    agents.remove("s1");
    expect(hub.has(v)).toBe(false);
    // Asked for while none works: the session, for now.
    ok(agents.report("s2", work("api")));
    expect(ids(hub, ok(agents.showView({ parent: "s2" })).id)).toEqual(["s2"]);
  });

  test("a stop before the subagent's first report: its late reports are refused too, bounded", () => {
    const { hub, agents, clock } = setup({ view: "each" });
    const name = () => (hub.get("agent-s1")!.spec as Spec).elements.name!.props.text as string;
    ok(agents.report("s1", work("openshrimp")));
    agents.remove("a1");
    expect(agents.report("a1", { parent: "s1", state: "working", headline: "Explore" }).ok).toBe(
      false,
    );
    expect(name()).toBe("openshrimp");
    // A top-level agent of that id is not a subagent's late report: taken.
    agents.remove("s2");
    ok(agents.report("s2", work("api")));
    // Bounded: many stops of unknown ids keep at most STOPPED_MAX, the oldest go first.
    for (let i = 0; i < STOPPED_MAX + 10; i++) agents.remove(`x${i}`);
    ok(agents.report("x0", { parent: "s1", state: "working", headline: "Explore" }));
    expect(agents.report(`x${STOPPED_MAX + 9}`, { parent: "s1", state: "working" }).ok).toBe(false);
    clock.advance(STOPPED_MS);
    ok(agents.report("a1", { parent: "s1", state: "working", headline: "Explore" }));
  });

  test("a subagent's report that its stop overtook does not bring it back", () => {
    const { hub, agents, clock, lines } = setup({ view: "each" });
    const name = () => (hub.get("agent-s1")!.spec as Spec).elements.name!.props.text as string;
    ok(agents.report("s1", work("openshrimp")));
    ok(agents.report("a1", { parent: "s1", state: "working", headline: "Explore" }));
    expect(name()).toBe("openshrimp +1");
    agents.remove("a1");
    const n = lines.length;
    expect(agents.report("a1", { parent: "s1", state: "working", detail: "Read" }).ok).toBe(false);
    expect(name()).toBe("openshrimp");
    expect(lines.length).toBe(n);
    // A minute later the id is free again.
    clock.advance(STOPPED_MS);
    ok(agents.report("a1", { parent: "s1", state: "working", headline: "Explore" }));
    expect(name()).toBe("openshrimp +1");
  });
});

describe("a grid's name and count (#316: which grid it is, in a third)", () => {
  const props = (hub: Hub, id: string) =>
    (hub.get(id)?.spec as Spec | undefined)?.elements.agents?.props ?? {};

  test("a project's grid: its project, cut to 24; a view: its project, its session's, its source", () => {
    const { hub, agents } = setup();
    const long = "a-project-name-longer-than-the-title-allows";
    ok(agents.report("s1", { ...work("openshrimp"), source: "claude-code" }));
    ok(agents.report("s2", work(long)));
    ok(agents.report("a1", { parent: "s1", state: "working", headline: "Explore" }));
    expect(props(hub, A).name).toBe("openshrimp");
    expect(props(hub, projectGridId(long)).name).toBe(`${long.slice(0, 23)}…`);
    expect(props(hub, ok(agents.showView({ parent: "s1" })).id).name).toBe("openshrimp");
    expect(props(hub, ok(agents.showView({ source: "claude-code" })).id).name).toBe("claude-code");
    // `title` stays the shelf's caption: a grid never has one.
    expect(props(hub, A)).not.toHaveProperty("title");
  });

  test("a view of every agent (one widget per agent) has no name: the count says it", () => {
    const { hub, agents } = setup({ view: "each" });
    ok(agents.report("s1", work("openshrimp")));
    ok(agents.report("s2", work("api")));
    expect(props(hub, ok(agents.showView({})).id).name).toBeUndefined();
  });

  test("the count is the project's, though the shared cap sends fewer items; its states too", () => {
    const { hub, agents, clock } = setup();
    for (let p = 0; p < 8; p++)
      for (let i = 0; i < 4; i++) {
        ok(agents.report(`p${p}-${i}`, work(`p${p}`)));
        clock.advance(1000);
      }
    ok(agents.report("p7-0", { project: "p7", state: "needs-you", question: "Merge?" }));
    ok(agents.report("p7-1", done("p7")));
    const sent = [...Array(8).keys()].map((p) => ids(hub, projectGridId(`p${p}`)).length);
    expect(sent.reduce((a, b) => a + b, 0)).toBe(GRID_SHOWN_MAX);
    expect(sent.some((n) => n < 4)).toBe(true);
    for (let p = 0; p < 8; p++)
      expect(props(hub, projectGridId(`p${p}`)).count).toEqual(
        p === 7 ? { n: 4, question: 1, check: 1 } : { n: 4 },
      );
  });

  test("the count changes alone when an agent past the cap finishes", () => {
    const { hub, agents, d } = setup();
    for (let i = 0; i < 13; i++) ok(agents.report(`s${i}`, work("openshrimp")));
    const hidden = [...Array(13).keys()].map((i) => `s${i}`).find((s) => !ids(hub, A).includes(s))!;
    d.take();
    ok(agents.report(hidden, { project: "openshrimp", state: "failed", headline: "Broke" }));
    expect(props(hub, A).count).toMatchObject({ n: 13, cross: 1 });
  });

  test("on the open shelf: the project and its counts, kept current as they change (#327)", () => {
    const { hub, agents, d, clock } = setup();
    for (let i = 0; i < 3; i++) ok(agents.report(`s${i}`, work("openshrimp")));
    d.send({ t: "event", kind: "dismiss", widget: A });
    expect(hub.where(A)).toBe("shelf");
    d.send({ t: "event", kind: "shelf" });
    const line = () => {
      clock.advance(1000);
      const items = d.take().flatMap((m) => {
        if (m.t === "define" && m.id === SHELF_WIDGET) return m.elements[0]!.props.items;
        return m.t === "patch" && m.id === SHELF_WIDGET ? m.set!.items!.items : [];
      }) as { name: string; headline: string }[];
      return items.at(-1);
    };
    expect(line()).toMatchObject({ name: "openshrimp", headline: "3 at work" });
    // One more agent, then one asks: the grid stays on the shelf and its line follows.
    ok(agents.report("s3", work("openshrimp")));
    expect(line()).toMatchObject({ headline: "4 at work" });
    ok(agents.report("s0", { project: "openshrimp", state: "needs-you", question: "Merge?" }));
    expect(hub.where(A)).toBe("shelf");
    expect(line()).toMatchObject({ headline: "1 asking, 3 at work" });
    // A change past the cap: only the count moves.
    for (let i = 4; i < 14; i++) ok(agents.report(`s${i}`, work("openshrimp")));
    expect(line()).toMatchObject({ headline: "1 asking, 11 at work, 2 more" });
    // Nothing the shelf shows changed: nothing sent.
    ok(agents.report("s1", { ...work("openshrimp"), headline: "On the next step" }));
    expect(line()).toBeUndefined();
  });
});
