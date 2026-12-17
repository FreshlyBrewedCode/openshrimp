import { expect, test } from "bun:test";
import { SHELF_WIDGET, type GridChange, type Grids } from "@openshrimp/protocol";
import type { EntityItem } from "@openshrimp/schema";
import { gridCount, gridWidget } from "./agents.ts";
import { Hub, PATCH_INTERVAL_MS } from "./hub.ts";
import { agentSpec, cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";

const item = (id: string, headline = "Check the parser"): EntityItem => ({
  id,
  headline,
  name: "Test",
  status: "working",
});
const a = item("a"),
  b = item("b"),
  c = item("c");

function setup(n = 1) {
  const clock = new ManualClock();
  const hub = new Hub({ dev: true, clock, log: () => {} });
  const old = new FakeDevice(hub);
  old.send(hello());
  const d = new FakeDevice(hub);
  d.send(hello({ gridPatches: true, device: "capable" }));
  const ids = Array.from({ length: n }, (_, i) => "grid-" + i);
  const show = (id: string, items: EntityItem[]) => {
    const result = hub.show(gridWidget(items, "working"), { id });
    if (!result.ok) throw Error(result.error);
  };
  for (const id of ids) show(id, [a, b]);
  clock.advance(PATCH_INTERVAL_MS);
  d.take();
  old.take();
  return { clock, hub, d, old, ids, show };
}

test("one change, add, remove and reorder, beside a device that still gets whole arrays", () => {
  const { clock, d, old, show } = setup();
  const changed = item("b", "Run the tests");
  const cases: [EntityItem[], Pick<GridChange, "upsert" | "order">][] = [
    [[a, changed], { upsert: [changed] }],
    [[c, a, changed], { upsert: [c], order: ["c", "a", "b"] }],
    [[c, changed], { upsert: [], order: ["c", "b"] }],
    [[changed, c], { upsert: [], order: ["b", "c"] }],
  ];
  for (const [items, delta] of cases) {
    show("grid-0", items);
    clock.advance(PATCH_INTERVAL_MS);
    expect(d.take()).toEqual([
      { t: "grids", changes: [{ id: "grid-0", rev: 0, key: "agents", ...delta }] },
    ]);
    expect(old.take()).toMatchObject([
      { t: "patch", id: "grid-0", rev: 0, set: { agents: { items } } },
    ]);
  }
});

test("four grids share a frame per flush, keeping each widget's rate limit and last value", () => {
  const { clock, d, ids, show } = setup(4);
  for (const id of ids)
    for (const text of ["First", "Second", "Last"]) show(id, [a, item("b", text)]);
  clock.advance(PATCH_INTERVAL_MS - 1);
  const batch = (text: string): Grids[] => [
    {
      t: "grids",
      changes: ids.map((id) => ({ id, rev: 0, key: "agents", upsert: [item("b", text)] })),
    },
  ];
  expect(d.take()).toEqual(batch("First"));
  clock.advance(1);
  expect(d.take()).toEqual(batch("Last"));
});

test("a forget cannot overtake the last change, and disconnect drops a pending batch", () => {
  const { clock, d, hub, show } = setup();
  show("grid-0", [a, c]);
  expect(hub.dismiss("grid-0").ok).toBe(true);
  expect(
    d
      .take()
      .map((m) => m.t)
      .slice(0, 3),
  ).toEqual(["grids", "scene", "forget"]);
  show("other", [a, b]);
  clock.advance(PATCH_INTERVAL_MS);
  d.take();
  show("other", [a, c]);
  d.handle.closed();
  clock.advance(1);
  expect(d.take()).toEqual([]);
});

test("a new hello replaces the pending batch with full state and renegotiates", () => {
  const { clock, d, show } = setup();
  show("grid-0", [a, c]);
  d.send(hello({ device: "capable" }));
  clock.advance(PATCH_INTERVAL_MS);
  expect(d.of("define")[0]?.elements[0]?.props.items).toEqual([a, c]);
  expect(d.of("grids")).toEqual([]);
  d.take();
  show("grid-0", [a, b]);
  expect(d.take()).toMatchObject([{ t: "patch", set: { agents: { items: [a, b] } } }]);
});

test("the open shelf sends only the changed hidden widget", () => {
  const { clock, hub, d } = setup(0);
  hub.show(agentSpec(), { id: "api" });
  hub.show(cpuSpec(10), { id: "cpu" });
  for (const widget of ["api", "cpu"]) d.send({ t: "event", kind: "dismiss", widget });
  d.send({ t: "event", kind: "shelf" });
  d.take();
  clock.advance(5000);
  expect(hub.update("cpu", { state: { cpu: 21 } }).ok).toBe(true);
  clock.advance(0);
  const changes = d.of("grids").flatMap((m) => m.changes);
  expect(changes).toHaveLength(1);
  expect(changes[0]?.id).toBe(SHELF_WIDGET);
  expect(changes[0]?.upsert).toHaveLength(1);
  expect(changes[0]?.order).toBeUndefined();
});

test("batch sizing counts UTF-8 bytes and preserves send order across frames", () => {
  const { clock, d, ids, show } = setup(4);
  for (const id of ids) show(id, [item("a", "画".repeat(28)), item("b", "面".repeat(28))]);
  clock.advance(0);
  const frames = d.of("grids");
  expect(frames.length).toBeGreaterThan(1);
  expect(frames.flatMap((m) => m.changes.map((c) => c.id))).toEqual(ids);
  for (const frame of frames)
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(990);
});

test("a larger change travels alone and a new revision still starts with a define", () => {
  const { clock, d, show, hub } = setup();
  const items = Array.from({ length: 12 }, (_, i) => item("session-" + i, "Compile the project"));
  show("grid-0", items);
  clock.advance(PATCH_INTERVAL_MS);
  expect(d.of("grids")[0]?.changes[0]?.upsert).toEqual(items);
  d.take();
  expect(hub.show(gridWidget(items, "notice"), { id: "grid-0" }).ok).toBe(true);
  expect(d.of("define")[0]?.rev).toBe(1);
  expect(d.of("grids")).toEqual([]);
});

test("name and count travel with changed items or alone, including additions and removals", () => {
  const { clock, hub, d, old } = setup();
  const id = "grid-0";
  const send = (items: EntityItem[], name?: string, count?: GridChange["count"]) => {
    const spec = gridWidget(items, "working", name, count ?? undefined);
    expect(hub.show(spec, { id }).ok).toBe(true);
    clock.advance(PATCH_INTERVAL_MS);
    return d.take();
  };
  const change = (patch: Partial<GridChange>): Grids[] => [
    { t: "grids", changes: [{ id, rev: 1, key: "agents", upsert: [], ...patch }] },
  ];
  expect(send([a, b], "Lib", { n: 5 })).toEqual(
    change({ rev: 0, nextRev: 1, name: "Lib", count: { n: 5 } }),
  );
  expect(old.take()).toMatchObject([
    { t: "define", rev: 1, elements: [{ props: { name: "Lib", count: { n: 5 } } }] },
  ]);
  const ask = { ...b, status: "needs-you" as const };
  const count = { n: 5, question: 1 };
  expect(send([ask, a], "App", count)).toEqual(
    change({ name: "App", count, upsert: [ask], order: ["b", "a"] }),
  );
  expect(old.take()).toMatchObject([
    { t: "patch", set: { agents: { items: [ask, a], name: "App", count } } },
  ]);
  expect(send([ask, a], "App", { n: 6, question: 1 })).toEqual(
    change({ count: { n: 6, question: 1 } }),
  );
  expect(send([ask, a], "App", { n: 6, question: 1 })).toEqual([]);
  expect(send([ask, a], "Lib", { n: 6, question: 1 })).toEqual(change({ name: "Lib" }));
  old.take();
  expect(send([ask, a])).toEqual(change({ nextRev: 2, name: null, count: null }));
  expect(old.take()).toMatchObject([
    { t: "define", rev: 2, elements: [{ props: { items: [ask, a] } }] },
  ]);
});

test("four projects change agent states and counts without resending the other agents", () => {
  const { clock, hub, d } = setup(0);
  const projects = ["App", "Lib", "Web", "Api"];
  const update = (ask: boolean) => {
    for (const id of projects) {
      const first = ask ? { ...a, status: "needs-you" as const } : a;
      const items = [first, b, c];
      expect(hub.show(gridWidget(items, "working", id, gridCount(items)), { id }).ok).toBe(true);
    }
    clock.advance(PATCH_INTERVAL_MS);
  };
  update(false);
  d.take();
  for (const ask of [true, false]) {
    update(ask);
    const frames = d.take();
    expect(frames).toEqual([
      {
        t: "grids",
        changes: projects.map((id) => ({
          id,
          rev: 0,
          key: "agents",
          upsert: [ask ? { ...a, status: "needs-you" } : a],
          count: ask ? { n: 3, question: 1 } : { n: 3 },
        })),
      },
    ]);
  }
});
