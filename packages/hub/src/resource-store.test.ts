import { afterEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Resource } from "@openshrimp/schema";
import { BRAIN_OWNER as brain } from "./brain/index.ts";
import { openData } from "./data.ts";
import type { Clock } from "./hub.ts";
import { ResourceStore } from "./resource-store.ts";
import { ManualClock } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

const week = 7 * 24 * 60 * 60 * 1000;
const list = { requestId: "private-request", kind: "list", rows: ["Private", "Private"] };
const timer = (at: number, requestId = "timer") => ({
  requestId,
  kind: "countdown",
  deadline: new Date(at).toISOString(),
});
const version = ({ resourceId, generation, revision }: Resource) => ({
  resourceId,
  generation,
  revision,
});
function ended(timer: Resource, status: "cancelled" | "completed"): Resource {
  if (timer.kind !== "countdown") throw new Error("expected countdown");
  return { ...timer, revision: 2, status };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "osh-resources-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "resources", "state.json");
  const text = () => readFileSync(file, "utf8");
  const clock = new ManualClock();
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const changes: Resource[] = [];
  const open = (
    opts: { clock?: Clock; flush?: () => void; listener?: (r: Resource) => void } = {},
  ) => {
    const store = new ResourceStore(dir, opts.clock ?? clock, log, opts.flush);
    cleanups.push(() => store.close());
    store.start(opts.listener ?? ((r) => changes.push(r)));
    return store;
  };
  return { dir, file, text, clock, lines, changes, open };
}

test("hub-issued identities, strict input and credential-scoped retries across restart", () => {
  const { dir, file, text, open, lines, clock, changes } = setup();
  const store = open();
  const tokens = new TokenStore(join(dir, "config"));
  const sender = () => tokens.create("private-name", { grants: ["compose"] }).record;
  const first = sender();
  expect(() => store.create(tokens.create("watched").record, list)).toThrow(/refused/);
  for (const bad of [
    { ...list, sender: brain },
    { ...list, owner: brain },
    { ...list, generation: randomUUID() },
    { ...list, rows: [{ rowId: randomUUID(), text: "Private" }] },
    { ...list, rows: [] },
    { ...list, rows: ["<script>"] },
    { ...list, requestId: "" },
    { ...timer(clock.now() + 1), status: "running" },
    timer(clock.now()),
  ])
    expect(() => store.create(brain, bad)).toThrow(/invalid/);
  expect(existsSync(file)).toBe(false);
  const a = store.create(brain, list).resource;
  const b = store.create(first, list).resource;
  tokens.revoke(first.id);
  const second = sender();
  const c = store.create(second, list).resource;
  expect(new Set([a.resourceId, b.resourceId, c.resourceId]).size).toBe(3);
  expect(store.get(second, b)).toBeNull();
  expect(store.get(first, a)).toBeNull();
  expect(store.get(brain, { resourceId: a.resourceId, generation: c.generation })).toBeNull();
  expect(() => store.edit(second, { ...version(b), op: "retire" })).toThrow(/stale/);
  expect(statSync(join(dir, "resources")).mode & 0o777).toBe(0o700);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  for (const secret of [list.requestId, first.hash, second.hash, first.name])
    expect(text()).not.toContain(secret);
  store.close();
  const again = open();
  expect(again.create(second, list)).toEqual({ resource: c, duplicate: true });
  expect(() => again.create(second, { ...list, rows: ["Other"] })).toThrow(/conflict/);
  expect(changes).toEqual([a, b, c]);
  expect(lines).toEqual([]);
});

test("two same-revision writes have one winner, published copies cannot change the snapshot", async () => {
  const { open, changes, text } = setup();
  const store = open();
  const initial = store.create(brain, list).resource;
  if (initial.kind !== "list") throw new Error("expected list");
  const before = structuredClone(initial);
  expect(initial.rows[0]!.rowId).not.toBe(initial.rows[1]!.rowId);
  initial.rows[0]!.text = "mutated";
  changes[0]!.revision = 50;
  store.get(brain, initial)!.revision = 75;
  expect(store.get(brain, initial)).toEqual(before);
  const writes = before.rows.map(({ rowId }) =>
    Promise.resolve().then(() =>
      store.edit(brain, { ...version(before), op: "set", rowId, done: true }),
    ),
  );
  const results = await Promise.allSettled(writes);
  expect(results[1]).toMatchObject({ status: "rejected", reason: { code: "stale" } });
  const expected = {
    ...before,
    revision: 2,
    rows: [{ ...before.rows[0]!, done: true }, before.rows[1]!],
  };
  expect(results[0]).toEqual({ status: "fulfilled", value: expected });
  expect(changes.slice(1)).toEqual([expected]);
  expect(JSON.parse(text()).entries[0].resource).toEqual(expected);
  store.close();
  const again = open();
  expect(again.create(brain, list)).toEqual({ duplicate: true, resource: expected });
  expect(again.get(brain, before)).toEqual(expected);
});

test("overdue timers commit together at startup, even a lost reply or listener failure cannot replay them", () => {
  const { open, clock, text, lines, changes } = setup();
  const store = open();
  const draft = timer(clock.now() + 5);
  const a = store.create(brain, draft).resource;
  const b = store.create(brain, timer(clock.now() + 10, "b")).resource;
  expect(store.create(brain, draft)).toEqual({ duplicate: true, resource: a });
  expect(() => store.create(brain, timer(clock.now() + 6))).toThrow(/conflict/);
  store.close();
  clock.advance(10);
  const observed: Resource[] = [];
  const snapshots: string[] = [];
  const again = open({
    listener: (r) => {
      observed.push(r);
      snapshots.push(text());
      throw new Error("Private");
    },
  });
  const finished = [ended(a, "completed"), ended(b, "completed")];
  expect(observed).toEqual(finished);
  for (const s of snapshots)
    expect(JSON.parse(s).entries.map((x: { resource: Resource }) => x.resource)).toEqual(finished);
  expect(again.create(brain, draft)).toEqual({ resource: finished[0]!, duplicate: true });
  expect(() => again.edit(brain, { ...version(a), op: "cancel" })).toThrow(/stale/);
  expect(clock.nextTimer()).toBeUndefined();
  again.close();
  clock.t -= 50;
  expect(open().get(brain, a)).toEqual(finished[0]!);
  clock.advance(100);
  expect(changes).toEqual([a, b]);
  expect(lines).toHaveLength(2);
  expect(lines.join(" ")).not.toContain("Private");
});

test("a late cancellation beats a delayed callback, closing also disarms queued work", () => {
  const { clock, open, changes, text } = setup();
  const pending: (() => void)[] = [];
  const store = open({
    clock: {
      now: clock.now,
      later(ms, fn) {
        pending.push(fn);
        return clock.later(ms, fn);
      },
    },
  });
  const a = store.create(brain, timer(clock.now() + 10)).resource;
  const command = version(a);
  clock.t += 20;
  // Even a well-formed completion cannot enter through the edit path.
  expect(() => store.edit(brain, { ...command, op: "complete" } as never)).toThrow(/invalid/);
  const cancelled = store.edit(brain, { ...command, op: "cancel" });
  expect(cancelled).toEqual(ended(a, "cancelled"));
  pending[0]!();
  const b = store.create(brain, timer(clock.now() + 5, "b")).resource;
  const saved = text();
  store.close();
  expect(clock.nextTimer()).toBeUndefined();
  clock.advance(5);
  for (const fn of pending) fn();
  expect(text()).toBe(saved);
  expect(() => store.get(brain, b)).toThrow(/unavailable/);
  expect(changes).toEqual([a, cancelled, b]);
  const again = open();
  expect(again.get(brain, a)).toEqual(cancelled);
  expect(changes.slice(3)).toEqual([ended(b, "completed")]);
});

test("wall clock jumps both ways, never complete early or revive after reversal", () => {
  const { clock, open, changes } = setup();
  let offset = 0;
  const wall = { now: () => clock.now() + offset, later: clock.later };
  const store = open({ clock: wall });
  const a = store.create(brain, timer(wall.now() + 10)).resource;
  offset = -20;
  clock.advance(29);
  expect(store.get(brain, a)).toEqual(a);
  clock.advance(1);
  expect(store.get(brain, a)).toMatchObject({ status: "completed" });
  const b = store.create(brain, timer(wall.now() + week, "b")).resource;
  offset = week;
  clock.advance(60_000);
  expect(store.get(brain, b)).toMatchObject({ status: "completed" });
  offset = -week;
  clock.advance(60_000);
  expect(clock.nextTimer()).toBeUndefined();
  expect(changes).toHaveLength(4);
});

test("retirement erases content, retains a bounded receipt and disarms a running timer", () => {
  const { open, text, clock, changes } = setup();
  const store = open();
  const draft = timer(clock.now() + 1);
  for (const input of [list, draft]) {
    const original = store.create(brain, input).resource;
    const retired = store.edit(brain, { ...version(original), op: "retire" });
    expect(retired).toEqual({ ...version(original), kind: "retired", revision: 2 });
    expect(() => store.edit(brain, { ...version(retired), op: "retire" })).toThrow(/retired/);
  }
  expect(text()).not.toContain("Private");
  expect(text()).not.toContain(draft.deadline);
  store.close();
  const again = open();
  clock.advance(week - 1);
  expect(changes).toHaveLength(4);
  for (const input of [list, draft]) expect(() => again.create(brain, input)).toThrow(/retired/);
  clock.advance(1);
  expect(JSON.parse(text()).entries).toEqual([]);
  expect(again.create(brain, list).resource.generation).not.toBe(changes[0]!.generation);
  expect(() => again.create(brain, draft)).toThrow(/invalid/);
});

test("inbox expiry leaves the list and the running timer alone", () => {
  const { dir, clock } = setup();
  const data = openData(dir, { clock, timeZone: "UTC" });
  const { resources, pages } = data;
  resources.start();
  cleanups.push(
    () => resources.close(),
    () => pages.close(),
  );
  const a = resources.create(brain, list).resource;
  const b = resources.create(brain, timer(clock.now() + week + 1)).resource;
  const page = pages.deliver(brain, {
    requestId: list.requestId,
    page: { schemaVersion: 1, title: "Plan", parts: [{ type: "Text", id: "p", markdown: "Plan" }] },
  });
  pages.markRead(page.id);
  clock.advance(week);
  expect(pages.open(page.id)).toBeNull();
  expect(resources.get(brain, a)).toEqual(a);
  expect(resources.get(brain, b)).toEqual(b);
  clock.advance(1);
  expect(resources.get(brain, b)).toEqual(ended(b, "completed"));
});

function snapshot(entries: unknown[]) {
  const checksum = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
  return JSON.stringify({ v: 1, entries, checksum });
}

test("a full snapshot still admits retries, edits and retirement without evicting any receipt", () => {
  const { open, clock, file, text } = setup();
  const store = open();
  const input = { ...list, rows: Array(8).fill("泳".repeat(20)) };
  const source = store.create(brain, input).resource;
  store.close();
  // Fill the rest in one write instead of fsyncing hundreds of growing snapshots.
  const [first] = JSON.parse(text()).entries;
  const entries = [first];
  for (let i = 1; i < 512; i++) {
    const ids = { resourceId: randomUUID(), generation: randomUUID() };
    const resource =
      i < 128
        ? {
            ...first.resource,
            ...ids,
            rows: input.rows.map((text) => ({ text, rowId: randomUUID(), done: false })),
          }
        : { ...ids, kind: "retired", revision: 2 };
    entries.push({
      ...first,
      request: i.toString(16).padStart(64, "0"),
      resource,
      until: i < 128 ? null : clock.now() + 1,
    });
  }
  writeFileSync(file, snapshot(entries));
  const again = open();
  const extra = { ...list, requestId: "extra" };
  expect(() => again.create(brain, extra)).toThrow(/full/);
  expect(again.create(brain, input)).toEqual({ resource: source, duplicate: true });
  again.edit(brain, { ...version(source), op: "retire" });
  expect(() => again.create(brain, extra)).toThrow(/full/);
  expect(JSON.parse(text()).entries).toHaveLength(512);
  clock.advance(1);
  expect(again.create(brain, extra).duplicate).toBe(false);
  expect(() => again.create(brain, { ...extra, requestId: "overflow" })).toThrow(/full/);
  expect(statSync(file).size).toBeLessThan(512 * 1024);
});

test("corruption or newer data preserves the source and disables resources alone", () => {
  const { dir, clock, file, text, open, lines } = setup();
  const store = open();
  const a = store.create(brain, list).resource;
  store.close();
  const saved = text();
  const [entry] = JSON.parse(saved).entries;
  for (const bad of [
    saved.slice(0, -1),
    saved.replace("Private", "Changed"),
    JSON.stringify({ v: 2, writtenBy: "Private" }),
    "Private".repeat(80_000),
    snapshot([entry, entry]),
    snapshot([{ ...entry, until: clock.now() }]),
    snapshot([{ ...entry, resource: { ...a, rows: [] } }]),
    snapshot([{ ...entry, resource: { ...a, kind: "retired" } }]),
  ]) {
    writeFileSync(file, bad);
    const broken = open();
    expect(() => broken.get(brain, a)).toThrow(/unavailable/);
    expect(() => broken.create(brain, list)).toThrow(/unavailable/);
    expect(text()).toBe(bad);
    expect(clock.nextTimer()).toBeUndefined();
  }
  expect(lines.join(" ")).toContain("newer format");
  expect(lines.join(" ")).not.toContain("Private");
  const data = openData(dir, { clock, timeZone: "UTC" });
  data.resources.start();
  expect(() => data.resources.get(brain, a)).toThrow(/unavailable/);
  expect(data.pages.list()).toEqual([]);
  data.pages.close();
  data.resources.close();
  writeFileSync(file, saved);
  writeFileSync(file + ".tmp", "Private partial");
  expect(open().get(brain, a)).toEqual(a);
  expect(existsSync(file + ".tmp")).toBe(false);
});

test("failed writes leave the previous version and a due timer retries without spinning", () => {
  const { clock, file, open, changes, lines, text } = setup();
  const store = open();
  const a = store.create(brain, timer(clock.now() + 10)).resource;
  const saved = text();
  mkdirSync(file + ".tmp");
  expect(() => store.create(brain, list)).toThrow(/unavailable/);
  expect(() => store.edit(brain, { ...version(a), op: "cancel" })).toThrow(/unavailable/);
  clock.advance(10);
  expect(clock.nextTimer()).toBe(clock.now() + 60_000);
  expect(changes).toEqual([a]);
  expect(text()).toBe(saved);
  expect(store.get(brain, a)).toEqual(a);
  rmSync(file + ".tmp", { recursive: true });
  clock.advance(60_000);
  expect(changes).toEqual([a, ended(a, "completed")]);
  expect(lines).toHaveLength(1);
  expect(lines.join(" ")).not.toContain("Private");
  store.close();
  expect(open().get(brain, a)).toEqual(changes[1]!);
});

test("a startup completion that could not commit can still lose to a late cancellation", () => {
  const { clock, open, changes } = setup();
  const store = open();
  const a = store.create(brain, timer(clock.now() + 1)).resource;
  store.close();
  clock.advance(10);
  let blocked = true;
  const again = open({
    flush: () => {
      if (blocked) throw new Error("storage offline");
    },
  });
  expect(again.get(brain, a)).toEqual(a);
  expect(clock.nextTimer()).toBe(clock.now() + 60_000);
  blocked = false;
  again.edit(brain, { ...version(a), op: "cancel" });
  clock.advance(60_000);
  expect(changes).toEqual([a, ended(a, "cancelled")]);
  expect(clock.nextTimer()).toBeUndefined();
});

test("parent sync is retryable, an uncertain completion closes the store without signalling or replay", () => {
  const { clock, file, open, changes, lines } = setup();
  let calls = 0;
  const store = open({
    flush: () => {
      calls++;
      if (calls === 1 || calls === 4) throw Object.assign(new Error("Private"), { code: "EIO" });
    },
  });
  const draft = timer(clock.now() + 1);
  expect(() => store.create(brain, draft)).toThrow(/unavailable/);
  expect(existsSync(file)).toBe(false);
  const a = store.create(brain, draft).resource;
  expect(calls).toBe(3);
  clock.advance(1);
  expect(() => store.get(brain, a)).toThrow(/unavailable/);
  expect(() => store.create(brain, list)).toThrow(/unavailable/);
  expect(clock.nextTimer()).toBeUndefined();
  expect(lines.join(" ")).toContain("restart");
  expect(lines.join(" ")).not.toContain("Private");
  const again = open();
  expect(again.create(brain, draft)).toMatchObject({
    duplicate: true,
    resource: { status: "completed", revision: 2 },
  });
  expect(changes).toEqual([a]);
});
