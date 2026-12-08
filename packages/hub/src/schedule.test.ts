import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "./hub.ts";
import {
  MAX_ENTRIES_PER_OWNER,
  MAX_SLEEP_MS,
  Scheduler,
  type Firing,
  type ScheduleEntry,
} from "./schedule.ts";
import { DocStore } from "./store.ts";
import { ManualClock } from "./test-kit.ts";

// A manual clock (Friday 2026-12-04, 09:00 UTC = 10:00 in Berlin) and temp dirs: no real waiting.

const ZONE = "Europe/Berlin";
const OWNER = "app:reminders";
const utc = (iso: string) => Date.parse(iso);

const dirs: string[] = [];
const open: Scheduler[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-schedule-"));
  dirs.push(d);
  return d;
};

/** A ManualClock that also counts its pending timers. */
class CountingClock extends ManualClock {
  pending = 0;
  constructor() {
    super();
    const base = this.later;
    this.later = (ms: number, fn: () => void) => {
      this.pending++;
      let live = true;
      const cancel = base(ms, () => {
        live = false;
        this.pending--;
        fn();
      });
      return () => {
        if (live) this.pending--;
        live = false;
        cancel();
      };
    };
  }
}

interface Run {
  dir: string;
  clock: ManualClock;
  s: Scheduler;
  fired: { entry: ScheduleEntry; fire: Firing; now: number }[];
  log: string[];
  /** Move the clock by `ms`, letting every handler finish along the way. */
  pass(ms: number): Promise<void>;
}

function scheduler(
  opts: { dir?: string; clock?: ManualClock; handle?: boolean; start?: boolean } = {},
): Run {
  const dir = opts.dir ?? tempDir();
  const clock = opts.clock ?? new ManualClock();
  const log: string[] = [];
  const s = new Scheduler({
    docs: new DocStore(dir, { maxBytes: 1024 * 1024, log: (l) => log.push(l) }),
    clock,
    log: (l) => log.push(l),
    timeZone: ZONE,
  });
  open.push(s);
  const fired: Run["fired"] = [];
  if (opts.handle !== false)
    s.handle(OWNER, (entry, fire) => void fired.push({ entry, fire, now: clock.now() }));
  if (opts.start !== false) s.start();
  return {
    dir,
    clock,
    s,
    fired,
    log,
    async pass(ms: number) {
      await s.idle();
      const end = clock.now() + ms;
      while (clock.now() < end) {
        clock.advance(Math.min(MAX_SLEEP_MS, end - clock.now()));
        await s.idle();
      }
    },
  };
}

const stored = (dir: string) =>
  JSON.parse(readFileSync(join(dir, "schedules.json"), "utf8")) as { entries: ScheduleEntry[] };

test("at 19:00 fires once at 19:00 in the hub's zone, then is gone", async () => {
  const r = scheduler();
  const e = r.s.add({ owner: OWNER, id: "r1", target: "fire", params: { id: "r1" }, at: "19:00" });
  expect(e.next).toBe(utc("2026-12-04T18:00:00Z"));
  await r.pass(9 * 3_600_000 - 1);
  expect(r.fired).toHaveLength(0);
  await r.pass(1);
  expect(r.fired).toHaveLength(1);
  expect(r.fired[0]!.entry).toMatchObject({ id: "r1", target: "fire", params: { id: "r1" } });
  expect(r.fired[0]!.fire).toEqual({ due: utc("2026-12-04T18:00:00Z"), late: false });
  expect(r.s.list()).toEqual([]);
  expect(stored(r.dir).entries).toEqual([]);
  await r.pass(2 * 86_400_000);
  expect(r.fired).toHaveLength(1);
});

test("the forms of at and every", () => {
  const r = scheduler();
  const add = (x: object) => r.s.add({ owner: OWNER, target: "f", ...x });
  const now = r.clock.now();
  expect(add({ at: now + 5000 }).next).toBe(now + 5000);
  expect(add({ at: "+30m" }).next).toBe(now + 1_800_000);
  expect(add({ at: "+2d" }).next).toBe(now + 2 * 86_400_000);
  expect(add({ at: "2026-12-08T19:00:00Z" }).next).toBe(utc("2026-12-08T19:00:00Z"));
  expect(add({ at: "2026-12-08T19:00+01:00" }).next).toBe(utc("2026-12-08T18:00:00Z"));
  // Without an offset: wall-clock time in the hub's zone.
  expect(add({ at: "2026-12-08T19:00" }).next).toBe(utc("2026-12-08T18:00:00Z"));
  expect(add({ at: "09:00" }).next).toBe(utc("2026-12-05T08:00:00Z"));
  const daily = add({ at: "19:00", repeat: "daily" });
  expect(daily).toMatchObject({ at: "19:00", repeat: "daily", next: utc("2026-12-04T18:00:00Z") });
  expect(add({ at: "09:00", repeat: "weekdays" }).next).toBe(utc("2026-12-07T08:00:00Z"));
  expect(add({ every: 300 })).toMatchObject({ every: 300, next: now + 300_000 });
  expect(add({ every: "5m" }).every).toBe(300);
  expect(add({ every: "2h" }).every).toBe(7200);
});

test("bad schedules are refused with a readable error and nothing stored", () => {
  const r = scheduler();
  const bad = (x: object, msg: RegExp) =>
    expect(() => r.s.add({ owner: OWNER, target: "f", ...x })).toThrow(msg);
  bad({}, /exactly one of at and every/);
  bad({ at: "+1h", every: 60 }, /exactly one of at and every/);
  bad({ at: "7pm" }, /not "7pm"/);
  bad({ at: "25:00" }, /not "25:00"/);
  bad({ at: "2026-02-30T10:00" }, /not "2026-02-30T10:00"/);
  bad({ at: "+1h", repeat: "daily" }, /repeat needs a wall-clock time/);
  bad({ at: "19:00", repeat: "hourly" }, /"daily" or "weekdays"/);
  bad({ every: 60, repeat: "daily" }, /repeat goes with at/);
  bad({ every: 5 }, /10 seconds to a year/);
  bad({ every: "1d" }, /every is seconds/);
  bad({ at: "+1h", target: "../x" }, /not a target name/);
  bad({ at: "+1h", id: "a b" }, /a schedule id/);
  bad({ at: "+1h", params: { s: "x".repeat(5000) } }, /more than 4096/);
  expect(r.s.list()).toEqual([]);
});

test("ids are the owner's: the same id replaces, cancel removes, other owners are apart", async () => {
  const r = scheduler();
  r.s.add({ owner: OWNER, id: "r1", target: "fire", at: "+1h" });
  r.s.add({ owner: OWNER, id: "r1", target: "fire", at: "+2h" });
  r.s.add({ owner: "app:other", id: "r1", target: "tick", at: "+1h" });
  expect(r.s.list(OWNER)).toHaveLength(1);
  expect(r.s.get(OWNER, "r1")!.next).toBe(r.clock.now() + 7_200_000);
  expect(r.s.cancel(OWNER, "r1")).toBe(true);
  expect(r.s.cancel(OWNER, "r1")).toBe(false);
  expect(r.s.list().map((e) => e.owner)).toEqual(["app:other"]);
  const gen = r.s.add({ owner: OWNER, target: "f", at: "+1h" });
  expect(gen.id).toMatch(/^s-[0-9a-f]{8}$/);
  r.s.add({ owner: OWNER, target: "f", at: "+1h" });
  expect(r.s.cancelAll(OWNER)).toBe(2);
  await r.pass(3 * 3_600_000);
  expect(r.fired).toHaveLength(0);
});

test("a cap on entries per owner", () => {
  const r = scheduler();
  for (let i = 0; i < MAX_ENTRIES_PER_OWNER; i++)
    r.s.add({ owner: OWNER, id: `r${i}`, target: "f", at: "+1h" });
  expect(() => r.s.add({ owner: OWNER, target: "f", at: "+1h" })).toThrow(/the most allowed/);
  // Replacing one is fine.
  r.s.add({ owner: OWNER, id: "r0", target: "f", at: "+2h" });
});

test("every repeats from its last time; daily keeps its wall time; weekdays skip the weekend", async () => {
  const r = scheduler();
  r.s.add({ owner: OWNER, id: "poll", target: "load", every: "10m" });
  r.s.add({ owner: OWNER, id: "eve", target: "fire", at: "19:00", repeat: "daily" });
  r.s.add({ owner: OWNER, id: "work", target: "fire", at: "09:00", repeat: "weekdays" });
  await r.pass(3 * 86_400_000); // Friday 10:00 to Monday 10:00
  const by = (id: string) => r.fired.filter((f) => f.entry.id === id).map((f) => f.now);
  expect(by("poll")).toHaveLength(3 * 24 * 6);
  expect(by("eve")).toEqual([
    utc("2026-12-04T18:00:00Z"),
    utc("2026-12-05T18:00:00Z"),
    utc("2026-12-06T18:00:00Z"),
  ]);
  expect(by("work")).toEqual([utc("2026-12-07T08:00:00Z")]);
  expect(r.fired.every((f) => !f.fire.late)).toBe(true);
});

test("restart: missed entries fire once, late; repeating ones go on from now; cancelled ones never", async () => {
  const a = scheduler();
  a.s.add({ owner: OWNER, id: "once", target: "fire", at: "+1h" });
  a.s.add({ owner: OWNER, id: "eve", target: "fire", at: "19:00", repeat: "daily" });
  a.s.add({ owner: OWNER, id: "poll", target: "load", every: "5m" });
  a.s.add({ owner: OWNER, id: "gone", target: "fire", at: "+2h" });
  a.s.add({ owner: OWNER, id: "later", target: "fire", at: "2026-12-10T12:00:00Z" });
  a.s.cancel(OWNER, "gone");
  await a.s.stop(); // the hub goes down for three days

  const clock = new ManualClock(a.clock.now() + 3 * 86_400_000 + 3_600_000); // Mon 11:00 Berlin
  const b = scheduler({ dir: a.dir, clock });
  await b.s.idle();
  const ids = b.fired.map((f) => f.entry.id).sort();
  expect(ids).toEqual(["eve", "once", "poll"]);
  expect(b.fired.every((f) => f.fire.late)).toBe(true);
  expect(b.fired.find((f) => f.entry.id === "eve")!.fire.due).toBe(utc("2026-12-04T18:00:00Z"));
  expect(b.s.get(OWNER, "once")).toBeUndefined();
  expect(b.s.get(OWNER, "eve")!.next).toBe(utc("2026-12-07T18:00:00Z"));
  expect(b.s.get(OWNER, "poll")!.next).toBe(clock.now() + 300_000);
  expect(b.s.get(OWNER, "later")!.next).toBe(utc("2026-12-10T12:00:00Z"));
  // Saved as advanced: a second restart fires nothing again.
  await b.s.stop();
  const c = scheduler({ dir: a.dir, clock });
  await c.s.idle();
  expect(c.fired).toHaveLength(0);
  await c.pass(300_000);
  expect(c.fired.map((f) => f.entry.id)).toEqual(["poll"]);
  expect(c.fired[0]!.fire.late).toBe(false);
});

test("an entry whose owner has no handler stays stored and fires once one is registered", async () => {
  const r = scheduler({ handle: false });
  r.s.add({ owner: OWNER, id: "r1", target: "fire", at: "+1m" });
  await r.pass(3_600_000);
  expect(r.s.list()).toHaveLength(1);
  const fired: string[] = [];
  const off = r.s.handle(OWNER, (e) => void fired.push(e.id));
  await r.s.idle();
  expect(fired).toEqual(["r1"]);
  off();
  r.s.add({ owner: OWNER, id: "r2", target: "fire", at: "+1m" });
  await r.pass(120_000);
  expect(fired).toEqual(["r1"]);
  expect(r.s.list().map((e) => e.id)).toEqual(["r2"]);
});

test("nothing fires before start", async () => {
  const r = scheduler({ start: false });
  r.s.add({ owner: OWNER, target: "fire", at: "+1m" });
  await r.pass(120_000);
  expect(r.fired).toHaveLength(0);
  r.s.start();
  await r.s.idle();
  expect(r.fired).toHaveLength(1);
});

test("one timer at a time, for the next entry with a handler (none when idle)", async () => {
  const clock = new CountingClock();
  const r = scheduler({ clock });
  expect(clock.pending).toBe(0);
  r.s.add({ owner: OWNER, target: "f", at: "+3h" });
  r.s.add({ owner: OWNER, target: "f", at: "+1h" });
  r.s.add({ owner: "app:unloaded", target: "f", at: "+1m" });
  await r.s.idle();
  expect(clock.pending).toBe(1);
  await r.pass(4 * 3_600_000);
  expect(r.fired).toHaveLength(2);
  expect(clock.pending).toBe(0); // only the unloaded app's entry is left
});

test("a handler that throws is logged; the entry is advanced all the same", async () => {
  const r = scheduler({ handle: false });
  let calls = 0;
  r.s.handle(OWNER, () => {
    calls++;
    throw new Error("boom");
  });
  r.s.add({ owner: OWNER, id: "x", target: "fire", every: 60 });
  await r.pass(60_000);
  expect(calls).toBe(1);
  expect(r.log.some((l) => l.includes("fire (x) failed: boom"))).toBe(true);
  expect(r.s.get(OWNER, "x")!.next).toBe(r.clock.now() + 60_000);
});

test("a handler may schedule and cancel (an app's snooze)", async () => {
  const r = scheduler({ handle: false });
  const seen: string[] = [];
  r.s.handle(OWNER, async (e) => {
    seen.push(e.id);
    await Promise.resolve();
    if (e.id === "r1") {
      r.s.add({ owner: OWNER, id: "r1-snooze", target: "fire", at: "+30m" });
      r.s.cancel(OWNER, "r2");
    }
  });
  r.s.add({ owner: OWNER, id: "r1", target: "fire", at: "+1m" });
  r.s.add({ owner: OWNER, id: "r2", target: "fire", at: "+10m" });
  await r.pass(3_600_000);
  expect(seen).toEqual(["r1", "r1-snooze"]);
});

test("a corrupt schedule file is set aside; a bad entry is dropped; the hub goes on", () => {
  const dir = tempDir();
  writeFileSync(join(dir, "schedules.json"), "{ nope");
  const a = scheduler({ dir });
  expect(a.s.list()).toEqual([]);
  expect(a.log[0]).toContain("set aside");
  expect(readdirSync(dir).some((f) => f.startsWith("schedules.json.corrupt-"))).toBe(true);

  const good = { id: "ok", owner: OWNER, target: "f", at: 1, next: 1, created: 0 };
  writeFileSync(
    join(dir, "schedules.json"),
    JSON.stringify({ version: 1, entries: [good, { id: "bad" }] }),
  );
  const b = scheduler({ dir, handle: false });
  expect(b.s.list().map((e) => e.id)).toEqual(["ok"]);
  expect(b.log[0]).toContain("dropped an unreadable entry");
});

test("the zone can be pinned; an unknown zone is refused", () => {
  const clock: Clock = new ManualClock();
  const docs = new DocStore(tempDir(), { maxBytes: 1024 });
  const s = new Scheduler({ docs, clock, timeZone: "UTC" });
  expect(s.add({ owner: OWNER, target: "f", at: "19:00" }).next).toBe(utc("2026-12-04T19:00:00Z"));
  expect(() => new Scheduler({ docs, clock, timeZone: "Mars/Olympus" })).toThrow();
});

test("batch: adds and cancels in order, saved once, all or nothing", () => {
  const { s, dir } = scheduler();
  s.add({ owner: OWNER, id: "old", target: "fire", at: "19:00" });
  s.batch([
    { add: { owner: OWNER, id: "a", target: "fire", at: "+1h" } },
    { cancel: "old", owner: OWNER },
    { add: { owner: OWNER, id: "b", target: "fire", every: 60 } },
    { cancel: "b", owner: OWNER },
  ]);
  expect(s.list(OWNER).map((e) => e.id)).toEqual(["a"]);
  // One bad op: nothing changes, in memory or on disk.
  const before = readFileSync(join(dir, "schedules.json"), "utf8");
  expect(() =>
    s.batch([
      { cancel: "a", owner: OWNER },
      { add: { owner: OWNER, id: "c", target: "fire", at: "never" } },
    ]),
  ).toThrow(/at is epoch ms/);
  expect(s.list(OWNER).map((e) => e.id)).toEqual(["a"]);
  expect(readFileSync(join(dir, "schedules.json"), "utf8")).toBe(before);
  // The per-owner cap counts what the batch adds.
  const many = Array.from({ length: MAX_ENTRIES_PER_OWNER }, (_, i) => ({
    add: { owner: OWNER, id: `m${i}`, target: "fire", at: "+1h" },
  }));
  expect(() => s.batch(many)).toThrow(/the most allowed/);
  expect(s.list(OWNER)).toHaveLength(1);
});

test("an entry read from disk with every below the floor is dropped (it would fire in a loop)", () => {
  const dir = tempDir();
  const entry = { id: "x", owner: OWNER, target: "fire", next: 0, created: 0 };
  writeFileSync(
    join(dir, "schedules.json"),
    JSON.stringify({
      version: 1,
      entries: [
        { ...entry, every: 0 },
        { ...entry, id: "y", every: 60 },
      ],
    }),
  );
  const { s, log } = scheduler({ dir, start: false });
  expect(s.list().map((e) => e.id)).toEqual(["y"]);
  expect(log.some((l) => l.includes("dropped an unreadable entry"))).toBe(true);
});
