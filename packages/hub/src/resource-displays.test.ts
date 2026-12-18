import { afterEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Resource } from "@openshrimp/schema";
import { BRAIN_OWNER as brain } from "./brain/index.ts";
import { Hub } from "./hub.ts";
import { DisplayFull, ResourceDisplays } from "./resource-displays.ts";
import { ResourceStore } from "./resource-store.ts";
import { ManualClock } from "./test-kit.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

const version = ({ resourceId, generation, revision }: Resource) => ({
  resourceId,
  generation,
  revision,
});
const draft = { kind: "list", requestId: "pack", rows: ["Private towel"] };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "osh-displays-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const clock = new ManualClock();
  const file = join(dir, "resources", "displays.json");
  const state = join(dir, "resources", "state.json");
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  function open(flush?: () => void, resourceFlush?: () => void) {
    const hub = new Hub({ clock, log });
    const store = new ResourceStore(dir, clock, log, resourceFlush);
    const displays = new ResourceDisplays(dir, store, hub, log, flush);
    displays.start();
    const close = () => {
      store.close();
      hub.close();
    };
    cleanup.push(close);
    return { hub, store, displays, close };
  }
  return { open, clock, file, state, lines };
}

test("all checked is still alive, edits leave the shelf alone and stop survives restart", () => {
  const { open, file, state } = setup();
  const { hub, store, displays, close } = open();
  const list = store.create(brain, draft).resource;
  if (list.kind !== "list") throw new Error("expected list");
  const { rowId } = list.rows[0]!;
  const { display } = displays.change("show", version(list));
  const id = display!.widget!;
  const check = (r: Resource, done: boolean) =>
    store.edit(brain, { op: "set", ...version(r), rowId, done });
  writeFileSync(state + ".tmp", "");
  expect(() => check(list, true)).toThrow(/unavailable/);
  expect(store.get(brain, list)).toEqual(list);
  rmSync(state + ".tmp");
  const all = check(list, true);
  expect(hub.putAway([id]).hidden).toEqual([id]);
  const undone = check(all, false);
  expect(hub.where(id)).toBe("shelf");
  const stop = { ...version(undone), displayRevision: 1 };
  writeFileSync(file + ".tmp", "");
  expect(() => displays.change("stop", stop)).toThrow(/unavailable/);
  expect(hub.where(id)).toBe("shelf");
  rmSync(file + ".tmp");
  displays.change("stop", stop);
  expect(hub.ids()).toEqual([]);
  expect(store.get(brain, list)).toEqual(undone);
  close();
  const next = open();
  expect(next.hub.ids()).toEqual([]);
  expect(() => next.displays.change("show", version(undone))).toThrow(/stale/);
  expect(
    next.displays.change("show", { ...version(undone), displayRevision: 2 }).display?.where,
  ).toBe("screen");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  for (const secret of [rowId, "Private towel", id])
    expect(readFileSync(file, "utf8")).not.toContain(secret);
});

test("cancel and completion during downtime each produce a single dismissible outcome", () => {
  const { open, clock } = setup();
  const first = open();
  const timer = (requestId: string) =>
    first.store.create(brain, {
      kind: "countdown",
      requestId,
      deadline: new Date(clock.now() + 1000).toISOString(),
    }).resource;
  const a = timer("a"),
    b = timer("b");
  const id = first.displays.change("show", version(a)).display!.widget!;
  first.displays.change("show", version(b));
  first.hub.putAway([id]);
  first.store.edit(brain, { ...version(a), op: "cancel" });
  expect(first.hub.where(id)).toBe("screen");
  expect(first.hub.putAway([id]).dismissed).toEqual([id]);
  first.close();
  clock.advance(2000);
  const second = open();
  expect(second.hub.ids()).toHaveLength(1);
  expect(second.displays.describe(a)).toBeUndefined();
  expect(second.displays.describe(b)?.where).toBe("screen");
  expect(second.hub.putAway(second.hub.ids()).dismissed).toHaveLength(1);
  second.close();
  expect(open().hub.ids()).toEqual([]);
});

test("retrying stop after restart preserves a cancelled countdown's off state", () => {
  const { open, clock } = setup();
  const first = open();
  const timer = first.store.create(brain, {
    kind: "countdown",
    requestId: "leave",
    deadline: new Date(clock.now() + 1000).toISOString(),
  }).resource;
  first.displays.change("show", version(timer));
  const ended = first.store.edit(brain, { ...version(timer), op: "cancel" });
  const stop = { ...version(ended), displayRevision: 1 };
  const off = { where: "off", displayRevision: 2 } as const;
  expect(first.displays.change("stop", stop)).toEqual({ display: off });
  first.close();
  const next = open();
  expect(next.hub.ids()).toEqual([]);
  expect(next.displays.describe(ended)).toEqual(off);
  expect(next.displays.change("stop", stop)).toEqual({ display: off });
  expect(next.hub.ids()).toEqual([]);
});

test("missing, mismatched, corrupt and newer bindings restore no drawing", () => {
  const { open, file, state, lines } = setup();
  const first = open();
  const list = first.store.create(brain, draft).resource;
  first.displays.change("show", version(list));
  first.close();
  const saved = readFileSync(file, "utf8");
  const raw = JSON.parse(saved);
  rmSync(file);
  const empty = open();
  expect(empty.hub.ids()).toEqual([]);
  empty.close();
  const entries = [{ ...raw.entries[0], generation: randomUUID() }];
  const checksum = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
  writeFileSync(file, JSON.stringify({ v: 1, entries, checksum }));
  const wrong = open();
  expect(wrong.hub.ids()).toEqual([]);
  wrong.close();
  for (const bad of [
    "Private towel",
    JSON.stringify({ ...raw, checksum: "bad" }),
    JSON.stringify({ v: 2 }),
  ]) {
    writeFileSync(file, bad);
    const next = open();
    expect(next.hub.ids()).toEqual([]);
    expect(next.store.get(brain, list)).toEqual(list);
    expect(() => next.displays.change("show", version(list))).toThrow(/unavailable/);
    expect(readFileSync(file, "utf8")).toBe(bad);
    next.close();
  }
  writeFileSync(file, saved);
  writeFileSync(state, "Private towel");
  const broken = open();
  expect(broken.hub.ids()).toEqual([]);
  broken.close();
  rmSync(state);
  expect(open().hub.ids()).toEqual([]);
  expect(lines.join(" ")).not.toContain("Private towel");
});

test("uncertain writes disable the projection, before publication and after a phone edit", () => {
  for (const target of ["display", "resource"]) {
    const { open, lines } = setup();
    let fail = false;
    const flush = () => {
      if (fail) throw new Error("Private towel");
    };
    const { hub, store, displays } = target === "display" ? open(flush) : open(undefined, flush);
    const list = store.create(brain, draft).resource;
    if (list.kind !== "list") throw new Error("expected list");
    displays.change("show", version(list));
    const other = store.create(brain, { ...draft, requestId: "other" }).resource;
    fail = true;
    if (target === "display")
      expect(() => displays.change("show", version(other))).toThrow(/unavailable/);
    else
      expect(() =>
        store.edit(brain, { op: "set", ...version(list), rowId: list.rows[0]!.rowId, done: true }),
      ).toThrow(/unavailable/);
    expect(hub.ids()).toEqual([]);
    expect(() => displays.change("show", version(list))).toThrow(/unavailable/);
    expect(lines.join(" ")).not.toContain("Private towel");
  }
});

test("at capacity a failed show publishes nothing and retirement frees a place", () => {
  const { open } = setup();
  const { hub, store, displays } = open();
  const sources = Array.from(
    { length: 9 },
    (_, i) => store.create(brain, { ...draft, requestId: String(i) }).resource,
  );
  for (const source of sources.slice(0, 8)) displays.change("show", version(source));
  const last = version(sources[8]!);
  expect(() => displays.change("show", last)).toThrow(DisplayFull);
  expect(hub.ids()).toHaveLength(8);
  store.edit(brain, { op: "retire", ...version(sources[0]!) });
  displays.change("show", last);
  expect(hub.ids()).toHaveLength(8);
});
