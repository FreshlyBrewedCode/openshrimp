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
import { MAX_INBOX_PAGES } from "@openshrimp/protocol";
import type { Resource } from "@openshrimp/schema";
import { BRAIN_OWNER as brain } from "./brain/index.ts";
import { openData } from "./data.ts";
import { PageInbox } from "./pages.ts";
import { ResourceStore } from "./resource-store.ts";
import { ManualClock } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

const week = 7 * 24 * 60 * 60 * 1000;
const text = (id: string) => ({ id, type: "Text" as const, markdown: "Private fallback" });
const draft = (requestId = "private-request", series?: string) => ({
  requestId,
  series,
  page: { schemaVersion: 1 as const, title: "Private", parts: [text("list"), text("timer")] },
});
const list = { requestId: "list", kind: "list", rows: ["One", "Two", "Three"] };
const ref = ({ resourceId, generation }: Resource) => ({ resourceId, generation });
const read = (file: string) => readFileSync(file, "utf8");

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "osh-bindings-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "pages", "bindings.json");
  const inbox = join(dir, "pages", "inbox.json");
  const state = join(dir, "resources", "state.json");
  const clock = new ManualClock();
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const open = (flushDirectory?: () => void) => {
    const resources = new ResourceStore(dir, clock, log);
    const pages = new PageInbox(dir, clock, log, { resources, flushDirectory });
    resources.start();
    cleanups.push(() => {
      pages.close();
      resources.close();
    });
    return { pages, resources };
  };
  const { pages, resources } = openData(dir, { clock, log, timeZone: "UTC" });
  resources.start();
  const close = () => {
    pages.close();
    resources.close();
  };
  cleanups.push(close);
  const source = resources.create(brain, list).resource;
  if (source.kind !== "list") throw new Error("expected list");
  const rowId = source.rows[0]!.rowId;
  const rows = {
    partId: "list",
    ...ref(source),
    kind: "list",
    rowIds: [source.rows[2]!.rowId, rowId],
  };
  const tap = (pageId: string) => ({ pageId, partId: "list", rowId, revision: 1, done: true });
  return {
    dir,
    file,
    inbox,
    state,
    clock,
    lines,
    open,
    close,
    pages,
    resources,
    source,
    rows,
    tap,
  };
}

test("only the offered rows and timer project. Retries preserve the exact delivery across restart", () => {
  const { pages, resources, clock, file, inbox, rows, source, open, close, tap } = setup();
  const deadline = new Date(clock.now() + 100).toISOString();
  const timer = resources.create(brain, {
    requestId: "timer",
    kind: "countdown",
    deadline,
  }).resource;
  const countdown = { partId: "timer", ...ref(timer), kind: "countdown" };
  const sent: string[] = [];
  pages.onDelivery = ({ id }) => sent.push(id);
  const args = draft();
  const { id } = pages.deliverBound(brain, args, [rows, countdown]);
  const expected = { kind: "list" as const, revision: 1, rows: [source.rows[0]!, source.rows[2]!] };
  expect(pages.project(id, "list")).toEqual(expected);
  expect(pages.project(id, "timer")).toEqual({
    kind: "countdown",
    deadline,
    status: "running",
    revision: 1,
  });
  expect(pages.open(id)).toMatchObject({ page: args.page, summary: { readAt: null } });
  expect(pages.project(id, "other")).toBeNull();
  expect(
    pages.deliverBound(brain, args, [countdown, { ...rows, rowIds: rows.rowIds.toReversed() }]),
  ).toEqual({ id, duplicate: true });
  expect(sent).toEqual([id]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(read(file)).not.toContain("Private");
  expect(read(file)).not.toContain(args.requestId);
  expect(read(file)).not.toContain("One");
  expect(read(inbox)).not.toContain(source.resourceId);
  const saved = JSON.parse(read(inbox));
  expect(saved.v).toBe(1);
  expect(Object.keys(saved.items[0]).sort()).toEqual([
    "id",
    "kept",
    "page",
    "readAt",
    "request",
    "sender",
    "sentAt",
    "series",
    "superseded",
  ]);
  const projection = pages.project(id, "list");
  if (projection?.kind !== "list") throw new Error("expected list");
  projection.rows[0]!.done = true;
  expect(pages.project(id, "list")).toEqual(expected);
  for (const change of [
    { rowId: source.rows[1]!.rowId },
    { rowId: randomUUID() },
    { partId: "timer" },
    { op: "retire" },
    { ...ref(source) },
    { done: undefined },
    { done: "true" },
    { revision: 2 },
    { done: false },
    { sender: brain },
  ])
    expect(() => pages.setRow({ ...tap(id), ...change })).toThrow();
  expect(resources.get(brain, source)).toEqual(source);
  pages.setRow(tap(id));
  close();
  clock.advance(100);
  const again = open().pages;
  expect(again.project(id, "timer")).toEqual({
    kind: "countdown",
    deadline,
    status: "completed",
    revision: 2,
  });
  expect(again.project(id, "list")).toMatchObject({
    revision: 2,
    rows: [{ done: true }, { done: false }],
  });
  expect(() => again.setRow({ ...tap(id), rowId: source.rows[2]!.rowId })).toThrow(/stale/);
  again.setRow({ ...tap(id), revision: 2, done: false });
  expect(again.deliverBound(brain, args, [rows, countdown])).toEqual({ id, duplicate: true });
  for (const changed of [
    [rows],
    [rows, { ...countdown, generation: randomUUID() }],
    [{ ...rows, rowIds: [tap(id).rowId] }, countdown],
  ])
    expect(() => again.deliverBound(brain, args, changed)).toThrow(/new ID/);
  expect(() => again.deliver(brain, args)).toThrow(/new ID/);
});

test("strict Text targets, no external senders, private pointers, foreign sources or retroactive binding", () => {
  const { dir, pages, resources, rows, file, tap } = setup();
  const sender = new TokenStore(join(dir, "config")).create("writer", {
    grants: ["compose"],
  }).record;
  const foreign = resources.create(sender, list).resource;
  if (foreign.kind !== "list") throw new Error("expected list");
  const theirs = { ...rows, ...ref(foreign), rowIds: [foreign.rows[0]!.rowId] };
  const args = draft("shared", "shared");
  expect(() => pages.deliverBound(sender, args, [theirs])).toThrow(/refused/);
  expect(() => pages.deliverBound(sender, args, [rows])).toThrow(/refused/);
  expect(() => pages.deliver(brain, { ...args, bindings: [rows] })).toThrow();
  for (const bad of [
    [],
    [rows, rows],
    [theirs],
    [{ ...rows, owner: brain }],
    [{ ...rows, partId: "missing" }],
    [{ ...rows, generation: randomUUID() }],
    [{ ...rows, rowIds: [] }],
    [{ ...rows, rowIds: [randomUUID()] }],
    [{ ...rows, rowIds: [...rows.rowIds, ...rows.rowIds] }],
    [{ ...rows, path: "private" }],
    [{ ...ref(foreign), partId: "list", kind: "countdown" }],
  ])
    expect(() => pages.deliverBound(brain, args, bad)).toThrow();
  const figure = {
    type: "Trend",
    id: "list",
    title: "Trend",
    caption: "Time",
    unit: "m",
    samples: [
      { label: "A", value: 1 },
      { label: "B", value: 2 },
    ],
  };
  expect(() =>
    pages.deliverBound(brain, { ...args, page: { ...args.page, parts: [figure] } }, [rows]),
  ).toThrow(/refused/);
  expect(existsSync(file)).toBe(false);
  const external = pages.deliver(sender, args);
  const own = pages.deliverBound(brain, args, [rows]);
  expect(pages.project(external.id, "list")).toBeNull();
  expect(() => pages.setRow(tap(external.id))).toThrow();
  expect(pages.project(own.id, "list")).toMatchObject({ revision: 1 });
  const unbound = draft("static");
  pages.deliver(brain, unbound);
  expect(() => pages.deliverBound(brain, unbound, [rows])).toThrow(/new ID/);
  expect(pages.deliver(sender, args)).toEqual({ ...external, duplicate: true });
});

test("Keep preserves the exact edition. Release, replacement and expiry cut off stale taps", () => {
  const { pages, rows, source, tap, clock, open, close } = setup();
  const send = (request: string) => pages.deliverBound(brain, draft(request, "daily"), [rows]).id;
  const kept = send("kept");
  pages.markRead(kept);
  pages.setKept(kept, true);
  const replaced = send("old");
  const newest = send("new");
  expect(pages.project(replaced, "list")).toBeNull();
  expect(() => pages.setRow(tap(replaced))).toThrow(/replaced/);
  expect(() => send("old")).toThrow(/replaced/);
  expect(() => pages.deliver(brain, draft("old", "daily"))).toThrow(/replaced/);
  close();
  const again = open();
  expect(again.pages.project(kept, "list")).toMatchObject({ revision: 1 });
  expect(again.pages.setKept(kept, false)).toBeNull();
  expect(() => again.pages.setRow(tap(kept))).toThrow(/replaced/);
  expect(again.pages.project(kept, "list")).toBeNull();
  again.pages.markRead(newest);
  clock.t += week;
  expect(() => again.pages.setRow(tap(newest))).toThrow(/expired/);
  expect(again.pages.project(newest, "list")).toBeNull();
  expect(() => again.pages.deliverBound(brain, draft("new", "daily"), [rows])).toThrow(/expired/);
  expect(again.resources.get(brain, source)).toEqual(source);
  clock.t += week;
  const fresh = again.pages.deliverBound(brain, draft("new", "daily"), [rows]);
  expect(fresh.id).not.toBe(newest);
  expect(again.pages.project(newest, "list")).toBeNull();
  expect(() => again.pages.setRow(tap(newest))).toThrow(/expired/);
});

test("expiry cleanup failure blocks edits until cleanup succeeds, including after a long Keep", () => {
  const { pages, rows, tap, source, resources, inbox, clock } = setup();
  const kept = pages.deliverBound(brain, draft("kept"), [rows]).id;
  const due = pages.deliverBound(brain, draft("due"), [rows]).id;
  pages.markRead(kept);
  pages.setKept(kept, true);
  pages.markRead(due);
  mkdirSync(inbox + ".tmp");
  clock.t += week;
  expect(() => pages.setRow(tap(due))).toThrow(/unavailable/);
  expect(() => pages.project(due, "list")).toThrow(/unavailable/);
  rmSync(inbox + ".tmp", { recursive: true });
  clock.t += 60_000;
  expect(pages.project(due, "list")).toBeNull();
  expect(pages.project(kept, "list")).toMatchObject({ revision: 1 });
  expect(pages.setKept(kept, false)).toBeNull();
  expect(() => pages.setRow(tap(kept))).toThrow(/expired/);
  expect(resources.get(brain, source)).toEqual(source);
});

test("retirement keeps the text and retry receipt even after recreation with identical content", () => {
  const { pages, rows, resources, source, tap, clock } = setup();
  const { id } = pages.deliverBound(brain, draft(), [rows]);
  resources.edit(brain, { ...ref(source), revision: 1, op: "retire" });
  expect(pages.project(id, "list")).toBeNull();
  expect(() => pages.setRow(tap(id))).toThrow();
  expect(() => pages.deliverBound(brain, draft("fresh"), [rows])).toThrow();
  clock.advance(week);
  const fresh = resources.create(brain, list).resource;
  expect(fresh.resourceId).not.toBe(source.resourceId);
  expect(pages.deliverBound(brain, draft(), [rows])).toEqual({ id, duplicate: true });
  expect(pages.project(id, "list")).toBeNull();
  expect(() => pages.setRow(tap(id))).toThrow();
  expect(pages.open(id)?.page).toEqual(draft().page);
});

test("failed stages and failed inbox writes preserve the predecessor. Retry collects the orphan", () => {
  const { pages, open, close, rows, inbox, file, lines } = setup();
  const first = pages.deliverBound(brain, draft("first", "daily"), [rows]);
  const next = draft("next", "daily");
  const original = read(inbox);
  const notified: string[] = [];
  pages.onDelivery = ({ id }) => notified.push(id);
  for (const blocked of [file, inbox]) {
    mkdirSync(blocked + ".tmp");
    expect(() => pages.deliverBound(brain, next, [rows])).toThrow(/unavailable/);
    rmSync(blocked + ".tmp", { recursive: true });
    expect(read(inbox)).toBe(original);
    expect(pages.project(first.id, "list")).toMatchObject({ revision: 1 });
  }
  expect(notified).toEqual([]);
  const orphan = JSON.parse(read(file)).entries[1].id;
  close();
  writeFileSync(file + ".tmp", "partial");
  const again = open().pages;
  expect(existsSync(file + ".tmp")).toBe(false);
  expect(again.project(orphan, "list")).toBeNull();
  again.onDelivery = ({ id }) => notified.push(id);
  const sent = again.deliverBound(brain, next, [rows]);
  expect(sent.id).not.toBe(orphan);
  expect(read(file)).not.toContain(orphan);
  expect(again.deliverBound(brain, next, [rows])).toEqual({ ...sent, duplicate: true });
  expect(notified).toEqual([sent.id]);
  expect(again.project(first.id, "list")).toBeNull();
  expect(lines.join(" ")).not.toContain("Private");
});

for (const failed of ["bindings", "inbox"]) {
  test(
    "uncertain " + failed + " rename requires restart and resolves to at most one delivery",
    () => {
      const { close, open, rows, file, lines } = setup();
      close();
      let calls = 0;
      const broken = open(() => {
        // Parent then directory flush for each snapshot, in write order.
        if (++calls === (failed === "bindings" ? 2 : 4)) throw new Error("disk");
      });
      const send = (pages: PageInbox) => pages.deliverBound(brain, draft(), [rows]);
      expect(() => send(broken.pages)).toThrow(/unavailable/);
      expect(() => send(broken.pages)).toThrow(/unavailable/);
      expect(lines.join(" ")).toContain("restart");
      const staged = JSON.parse(read(file)).entries[0].id;
      broken.pages.close();
      broken.resources.close();
      const again = open().pages;
      expect(again.list()).toHaveLength(failed === "bindings" ? 0 : 1);
      const sent = send(again);
      expect(sent.duplicate).toBe(failed === "inbox");
      expect(sent.id === staged).toBe(failed === "inbox");
      expect(again.project(sent.id, "list")).toMatchObject({ revision: 1 });
      expect(again.list()).toHaveLength(1);
    },
  );
}

test("missing, damaged or newer snapshots cannot attach or expose a source. Static reads survive", () => {
  const { pages, rows, file, state, inbox, tap, close, open, lines } = setup();
  const { id } = pages.deliverBound(brain, draft(), [rows]);
  close();
  const saved = read(file);
  const { entries } = JSON.parse(saved);
  const duplicate = [...entries, ...entries];
  const checksum = createHash("sha256").update(JSON.stringify(duplicate)).digest("hex");
  for (const bad of [
    saved.slice(0, -1),
    saved.replace(rows.resourceId, randomUUID()),
    JSON.stringify({ v: 2, entries: [], writtenBy: "Private" }),
    JSON.stringify({ v: 1, entries: duplicate, checksum }),
    "x".repeat(192 * 1024 + 1),
  ]) {
    writeFileSync(file, bad);
    const again = open();
    expect(again.pages.open(id)?.page).toEqual(draft().page);
    expect(() => again.pages.project(id, "list")).toThrow(/unavailable/);
    expect(() => again.pages.setRow(tap(id))).toThrow(/unavailable/);
    expect(() => again.pages.deliverBound(brain, draft("new"), [rows])).toThrow(/unavailable/);
    const plain = again.pages.deliver(brain, draft(randomUUID()));
    expect(again.pages.open(plain.id)?.page).toEqual(draft().page);
    expect(read(file)).toBe(bad);
    again.pages.close();
    again.resources.close();
  }
  rmSync(file);
  const missing = open();
  expect(missing.pages.project(id, "list")).toBeNull();
  expect(() => missing.pages.deliverBound(brain, draft(), [rows])).toThrow(/new ID/);
  expect(() => missing.pages.deliver(brain, draft())).toThrow(/new ID/);
  const plain = draft("still-static");
  const originalStatic = missing.pages.deliver(brain, plain);
  expect(() => missing.pages.deliverBound(brain, plain, [rows])).toThrow(/new ID/);
  expect(missing.pages.deliver(brain, plain)).toEqual({ ...originalStatic, duplicate: true });
  expect(() => missing.pages.setRow(tap(id))).toThrow();
  expect(missing.pages.open(id)?.page).toEqual(draft().page);
  missing.pages.close();
  missing.resources.close();
  writeFileSync(file, saved);
  const original = read(inbox);
  for (const change of [
    { sender: "Client writer" },
    { request: "0".repeat(64) },
    { sentAt: 0 },
    { page: { ...draft().page, parts: [text("other"), text("timer")] } },
  ]) {
    const snapshot = JSON.parse(original);
    Object.assign(
      snapshot.items.find((item: { id: string }) => item.id === id),
      change,
    );
    writeFileSync(inbox, JSON.stringify(snapshot));
    const mismatch = open();
    expect(() => mismatch.pages.project(id, "list")).toThrow(/unavailable/);
    expect(() => mismatch.pages.setRow(tap(id))).toThrow();
    mismatch.pages.close();
    mismatch.resources.close();
  }
  writeFileSync(inbox, original);
  writeFileSync(state, "Private");
  const damaged = open();
  expect(() => damaged.pages.project(id, "list")).toThrow(/unavailable/);
  expect(() => damaged.pages.setRow(tap(id))).toThrow(/unavailable/);
  expect(damaged.pages.markRead(id)?.title).toBe("Private");
  damaged.pages.close();
  damaged.resources.close();
  rmSync(state);
  const empty = open();
  expect(empty.pages.project(id, "list")).toBeNull();
  expect(() => empty.pages.setRow(tap(id))).toThrow();
  expect(empty.pages.open(id)?.page).toEqual(draft().page);
  expect(lines.join(" ")).not.toContain("Private");
});

test("maximum-size bindings fit a full inbox plus one staged replacement, even after restart", () => {
  const { pages, resources, close, open, file, inbox } = setup();
  const full = resources.create(brain, {
    ...list,
    requestId: "full",
    rows: Array(8).fill("Row"),
  }).resource;
  if (full.kind !== "list") throw new Error("expected list");
  const parts = Array.from({ length: 5 }, (_, i) => text("a".repeat(23) + i));
  const bindings = parts.map(({ id }) => ({
    ...ref(full),
    partId: id,
    kind: "list",
    rowIds: full.rows.map((r) => r.rowId),
  }));
  const args = (n: number) => ({
    ...draft(String(n), n ? "series" + n : "daily"),
    page: { ...draft().page, parts },
  });
  expect(() => pages.deliverBound(brain, args(0), bindings)).toThrow(/invalid/);
  bindings.pop();
  const first = pages.deliverBound(brain, args(0), bindings);
  for (let n = 1; n < MAX_INBOX_PAGES; n++) {
    const { id } = pages.deliverBound(brain, args(n), bindings);
    pages.markRead(id);
  }
  expect(() => pages.deliverBound(brain, args(100), bindings)).toThrow(/full/);
  const replace = { ...args(0), requestId: "replace" };
  mkdirSync(inbox + ".tmp");
  expect(() => pages.deliverBound(brain, replace, bindings)).toThrow(/unavailable/);
  rmSync(inbox + ".tmp", { recursive: true });
  expect(JSON.parse(read(file)).entries).toHaveLength(MAX_INBOX_PAGES + 1);
  expect(statSync(file).size).toBeLessThan(192 * 1024);
  close();
  const again = open().pages;
  expect(again.project(first.id, parts[0]!.id)).toMatchObject({ revision: 1 });
  const next = again.deliverBound(brain, replace, bindings);
  expect(again.project(first.id, parts[0]!.id)).toBeNull();
  expect(again.project(next.id, parts[0]!.id)).toMatchObject({ revision: 1 });
});
