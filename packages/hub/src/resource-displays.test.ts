import { afterEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hello } from "@openshrimp/protocol";
import type { Resource } from "@openshrimp/schema";
import { BRAIN_OWNER as brain } from "./brain/index.ts";
import { DeviceStore } from "./devices.ts";
import { Hub, noteMs, PATCH_INTERVAL_MS } from "./hub.ts";
import { DisplayFull, ResourceDisplays, resourceWidget } from "./resource-displays.ts";
import { ResourceStore } from "./resource-store.ts";
import { deviceKey, FakeDevice, ManualClock, signedHelloV3 } from "./test-kit.ts";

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
  const devices = new DeviceStore(dir);
  const file = join(dir, "resources", "displays.json");
  const state = join(dir, "resources", "state.json");
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  function open(flush?: () => void, resourceFlush?: () => void) {
    const hub = new Hub({ clock, log, devices, dev: true, signInFailDelayMs: 0 });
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
  return { open, clock, file, state, lines, devices };
}

function checklist(resourceFlush?: () => void) {
  const { open, clock, devices, state, lines } = setup();
  const { hub, store, displays } = open(undefined, resourceFlush);
  const key = deviceKey();
  devices.add("first", key.key, new Date(clock.now()));
  const hash = new Uint8Array(32);
  const screen = (extra: Partial<Hello>, k = key, advertised = true) => {
    const d = new FakeDevice(hub, { secure: { hash, rowEdits: advertised ? true : undefined } });
    d.send(signedHelloV3(k, hub.hubId, hash, extra));
    return d;
  };
  const device = screen({ rowEdits: true });
  const list = store.create(brain, draft).resource;
  if (list.kind !== "list") throw Error("expected list");
  const id = displays.change("show", version(list)).display!.widget!;
  const offered = () => device.of("scene").at(-1)?.rowOffer;
  let n = 0;
  const press = (offer: string, row = 0, done = true) => {
    device.send({ t: "event", kind: "set-row", offer, row, done, n: ++n });
    return device.of("ack").at(-1)?.rowResult;
  };
  return {
    clock,
    devices,
    state,
    lines,
    hub,
    store,
    displays,
    list,
    key,
    id,
    device,
    screen,
    offered,
    press,
  };
}

test("a temporary error on one screen restores input with a fresh offer", () => {
  const { hub, clock, offered, press } = checklist();
  const first = offered()!;
  const message = "Try again.";
  hub.talkErrorTo(1, message); // The only connection in this fixture.
  expect(offered()).toBeUndefined();
  clock.advance(noteMs(message));
  const next = offered()!;
  expect(next?.drawing).toBe(first.drawing);
  expect(press(first.offer)).toBe("stale");
  expect(press(next.offer)).toBe("saved");
});

test("a press needs the current uninterrupted focus, sharing and pairing", () => {
  const { hub, store, displays, device, devices, key, list, id, offered, press } = checklist();
  const first = offered()!;
  hub.setTalk({ t: "talk", state: "thinking" });
  expect(offered()).toBeUndefined();
  hub.setTalk({ t: "talk", state: "idle" });
  const before = offered()!;
  expect(press(first.offer)).toBe("stale");
  hub.putAway([id]);
  expect(offered()).toBeUndefined();
  hub.bringBack(id);
  expect(offered()?.drawing).toBe(before.drawing);
  expect(press(before.offer)).toBe("stale");
  const back = offered()!;
  const ordinary = hub.show(resourceWidget(list));
  if (!ordinary.ok) throw Error(ordinary.error);
  hub.bringBack(ordinary.id);
  expect(hub.fullScreen()).toBe(ordinary.id);
  expect(offered()).toBeUndefined();
  hub.bringBack(id);
  expect(press(back.offer)).toBe("stale");
  const original = offered()!;
  displays.change("stop", { ...version(list), displayRevision: 1 });
  const replacement = displays.change("show", { ...version(list), displayRevision: 2 }).display!
    .widget!;
  hub.bringBack(replacement);
  expect(offered()?.drawing).not.toBe(original.drawing);
  expect(press(original.offer)).toBe("stale");
  const latest = offered()!;
  devices.remove("first");
  // Even remove + add of the same key before the directory watch fires invalidates the press.
  devices.add("first", key.key);
  expect(press(latest.offer)).toBe("stale");
  expect(offered()).toBeUndefined();
  device.handle.closed();
  press(latest.offer);
  expect(store.get(brain, list)).toEqual(list);
});

test("repeated hello resets the offer and a countdown never gets one", () => {
  const { hub, device, key, store, clock, displays, list, offered, press } = checklist();
  const old = offered()!;
  device.send(signedHelloV3(key, hub.hubId, new Uint8Array(32), { rowEdits: true }));
  expect(offered()?.offer).not.toBe(old.offer);
  expect(press(old.offer)).toBe("stale");
  const timer = store.create(brain, {
    kind: "countdown",
    requestId: "timer",
    deadline: new Date(clock.now() + 10000).toISOString(),
  }).resource;
  const id = displays.change("show", version(timer)).display!.widget!;
  hub.bringBack(id);
  expect(hub.fullScreen()).toBe(id);
  expect(offered()).toBeUndefined();
  expect(device.of("define").find((m) => m.id === id)?.rowDrawing).toBeUndefined();
  expect(store.get(brain, list)).toEqual(list);
});

test("a failed save consumes the offer and only a new press can retry", () => {
  const { lines, state, store, device, list, offered, press } = checklist();
  expect(press(offered()!.offer, 7)).toBe("stale");
  expect(press(offered()!.offer, 0, false)).toBe("stale");
  const old = offered()!;
  writeFileSync(state + ".tmp", "");
  expect(press(old.offer)).toBe("unavailable");
  rmSync(state + ".tmp");
  expect(press(old.offer)).toBe("stale");
  expect(store.get(brain, list)).toEqual(list);
  expect(device.of("patch")).toEqual([]);
  expect(press(offered()!.offer)).toBe("saved");
  expect(store.get(brain, list)).toMatchObject({ revision: 2, rows: [{ done: true }] });
  expect(JSON.stringify([lines, device.of("ack"), device.of("error")])).not.toMatch(
    /Private|[0-9a-f]{8}-/,
  );
});

test("an uncertain save withdraws the list and reports no success", () => {
  let fail = false;
  const { hub, id, lines, offered, press } = checklist(() => {
    if (fail) throw Error("Private towel");
  });
  const { offer } = offered()!;
  fail = true;
  expect(press(offer)).toBe("unavailable");
  expect(hub.has(id)).toBe(false);
  expect(offered()).toBeUndefined();
  expect(press(offer)).toBe("stale");
  expect(lines.join(" ")).not.toContain("Private towel");
});

test("coalescing away and back still replaces the drawing before another offer", () => {
  const { clock, store, device, list, offered, press } = checklist();
  const first = offered()!;
  const set = { ...version(list), op: "set" as const, rowId: list.rows[0]!.rowId };
  store.edit(brain, { ...set, done: true });
  store.edit(brain, { ...set, revision: 2, done: false });
  expect(offered()).toBeUndefined();
  expect(press(first.offer)).toBe("stale");
  clock.advance(PATCH_INTERVAL_MS);
  expect(device.of("patch")).toMatchObject([
    {
      rev: 0,
      rowDrawing: offered()!.drawing,
      set: { list: { rows: [{ state: "current" }] } },
    },
  ]);
  expect(offered()?.drawing).not.toBe(first.drawing);
  expect(press(first.offer)).toBe("stale");
  const fresh = offered()!;
  store.edit(brain, { ...version(list), revision: 3, op: "retire" });
  expect(press(fresh.offer)).toBe("stale");
  expect(offered()).toBeUndefined();
});

test("read-only peers cannot claim a different connection's offer, even in dev mode", () => {
  const { hub, clock, screen, store, list, devices, key, offered } = checklist();
  const { offer } = offered()!;
  const another = deviceKey();
  devices.add("legacy", another.key);
  const plain = new FakeDevice(hub);
  plain.signIn(another, { rowEdits: true });
  const guest = screen({ rowEdits: true }, deviceKey());
  for (const d of [plain, guest]) expect(JSON.stringify(d.received)).not.toContain("Private towel");
  const check = (d: FakeDevice) => {
    expect(d.of("welcome")).toHaveLength(1);
    expect(JSON.stringify(d.received)).not.toMatch(/rowDrawing|rowOffer/);
    d.send({ t: "event", kind: "set-row", n: 1, row: 0, done: true, offer });
    expect(d.of("error")).toMatchObject([{ code: "invalid" }]);
    expect(d.of("ack")).toEqual([]);
  };
  check(plain);
  check(guest);
  check(screen({ rowEdits: true }, key, false));
  check(screen({}));
  check(screen({ v: 2, rowEdits: true }));
  check(screen({ catalog: 1, rowEdits: true }));
  check(screen({ touch: false, rowEdits: true }));
  check(screen({ elements: ["Detail"], rowEdits: true }));
  devices.remove("first");
  devices.enrol("phone", key.key, { device: "phone", profile: "phone", firmware: "test" });
  const phone = screen({ rowEdits: true });
  clock.advance(0);
  expect(phone.of("error")).toMatchObject([{ code: "not-paired" }]);
  expect(store.get(brain, list)).toEqual(list);
});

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
