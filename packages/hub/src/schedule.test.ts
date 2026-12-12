import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "./hub.ts";
import {
  MAX_ENTRIES_PER_OWNER,
  MAX_OWNER_BYTES,
  MAX_RUNS_PER_MINUTE,
  MAX_SLEEP_MS,
  Scheduler,
  type Firing,
  type ScheduleEntry,
  type ScheduleNotice,
} from "./schedule.ts";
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
/** The hub is killed: the scheduler is dropped as it is (no stop, nothing settles). */
const drop = (r: { s: Scheduler }) => open.splice(open.indexOf(r.s), 1);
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
    dir,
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

const ownerFile = (dir: string, owner = OWNER) =>
  join(dir, "schedules", `${owner.replace(":", ".")}.json`);
const stored = (dir: string, owner = OWNER) =>
  existsSync(ownerFile(dir, owner))
    ? (JSON.parse(readFileSync(ownerFile(dir, owner), "utf8")) as { entries: ScheduleEntry[] })
    : { entries: [] };

test("at 19:00 fires once at 19:00 in the hub's zone, then is gone", async () => {
  const r = scheduler();
  const e = r.s.add({ owner: OWNER, id: "r1", target: "fire", params: { id: "r1" }, at: "19:00" });
  expect(e.next).toBe(utc("2026-12-04T18:00:00Z"));
  await r.pass(9 * 3_600_000 - 1);
  expect(r.fired).toHaveLength(0);
  await r.pass(1);
  expect(r.fired).toHaveLength(1);
  expect(r.fired[0]!.entry).toMatchObject({ id: "r1", target: "fire", params: { id: "r1" } });
  expect(r.fired[0]!.fire).toEqual({
    due: utc("2026-12-04T18:00:00Z"),
    late: false,
    retry: false,
    tries: 1,
  });
  expect(r.s.list()).toEqual([]);
  expect(stored(r.dir).entries).toEqual([]);
  await r.pass(2 * 86_400_000);
  expect(r.fired).toHaveLength(1);
});

test("a time from now: more than nothing, a year at most, its units largest first and once", () => {
  const r = scheduler();
  const add = (at: string) => r.s.add({ owner: OWNER, target: "f", at });
  const now = r.clock.now();
  const NOT_A_FORM = 'at is epoch ms, an ISO time, "+30m" / "+1h30m" or "19:00"';
  const OUT_OF_RANGE = "a time from now is more than 0 and at most a year";
  // Spaces between the parts, around them, after the "+".
  expect(add("  +1h 30m ").next).toBe(now + 5_400_000);
  expect(add("+ 2d 3h 4m 5s").next).toBe(now + ((2 * 24 + 3) * 60 * 60 + 4 * 60 + 5) * 1000);
  expect(add("+90m").next).toBe(now + 5_400_000); // a part may overflow the next unit
  // Zero, in any spelling, is not a time from now.
  for (const at of ["+0m", "+0s", "+0h0m", "+0d 0s"]) expect(() => add(at)).toThrow(OUT_OF_RANGE);
  // A year at most (366 days, as `every`).
  expect(add("+366d").next).toBe(now + 366 * 86_400_000);
  for (const at of ["+367d", "+366d1s", "+8785h", "+9999999m"])
    expect(() => add(at)).toThrow(OUT_OF_RANGE);
  // Mixed order, a unit twice, a sign, nothing after the "+", spaces inside a number.
  for (const at of [
    "+30m1h",
    "+1s1m",
    "+1h1h",
    "+30m30m",
    "+-5m",
    "-5m",
    "+",
    "+ ",
    "+1 0m",
    "+1.5h",
  ])
    expect(() => add(at)).toThrow(NOT_A_FORM);
  expect(r.s.list()).toHaveLength(4); // only the four good ones were added;
});

test("the forms of at and every", () => {
  const r = scheduler();
  const add = (x: object) => r.s.add({ owner: OWNER, target: "f", ...x });
  const now = r.clock.now();
  expect(add({ at: now + 5000 }).next).toBe(now + 5000);
  expect(add({ at: "+30m" }).next).toBe(now + 1_800_000);
  expect(add({ at: "+2d" }).next).toBe(now + 2 * 86_400_000);
  // A duration as said ("in an hour and a half"): its parts add up.
  expect(add({ at: "+1h30m" }).next).toBe(now + 5_400_000);
  expect(add({ at: "+ 1h 30m" }).next).toBe(now + 5_400_000);
  expect(() => add({ at: "+1x" })).toThrow('"+30m" / "+1h30m"');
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

// Honestly slow by design: fills an owner's entries to the cap, each add saved to disk (about
// 1.5 s on an idle machine); bun's default 5 s is too close for a loaded CI runner.
test("a cap on entries per owner", () => {
  const r = scheduler();
  for (let i = 0; i < MAX_ENTRIES_PER_OWNER; i++)
    r.s.add({ owner: OWNER, id: `r${i}`, target: "f", at: "+1h" });
  expect(() => r.s.add({ owner: OWNER, target: "f", at: "+1h" })).toThrow(/the most allowed/);
  // Replacing one is fine.
  r.s.add({ owner: OWNER, id: "r0", target: "f", at: "+2h" });
}, 20_000);

// Honestly slow by design: three days of firings every 10 minutes, each one saved to disk
// (about 2.5 s on an idle machine); bun's default 5 s is too close for a loaded CI runner.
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
}, 20_000);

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

test("a handler that throws is retried after 30 s and 2 min; a repeating entry then goes on, with the miss recorded", async () => {
  const r = scheduler({ handle: false });
  const calls: Firing[] = [];
  r.s.handle(OWNER, (_e, fire) => {
    calls.push(fire);
    throw new Error("boom");
  });
  const t0 = r.clock.now();
  r.s.add({ owner: OWNER, id: "x", target: "fire", every: 600 });
  await r.pass(600_000);
  expect(calls).toHaveLength(1);
  expect(r.log.some((l) => l.includes("fire (x) failed (try 1 of 3): boom"))).toBe(true);
  expect(r.s.get(OWNER, "x")).toMatchObject({
    next: t0 + 630_000,
    attempt: { due: t0 + 600_000, tries: 1, error: "boom" },
  });
  await r.pass(30_000);
  await r.pass(120_000);
  expect(calls.map((c) => [c.tries, c.retry, c.due])).toEqual([
    [1, false, t0 + 600_000],
    [2, true, t0 + 600_000],
    [3, true, t0 + 600_000],
  ]);
  const x = r.s.get(OWNER, "x")!;
  expect(x.attempt).toBeUndefined();
  expect(x.parked).toBeUndefined();
  expect(x.missed).toMatchObject({ due: t0 + 600_000, tries: 3, error: "boom" });
  expect(x.next).toBeGreaterThan(r.clock.now());
  expect(r.log.some((l) => l.includes("missed its firing after 3 tries: boom"))).toBe(true);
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
  mkdirSync(join(dir, "schedules"));
  writeFileSync(ownerFile(dir), "{ nope");
  const a = scheduler({ dir });
  expect(a.s.list()).toEqual([]);
  expect(a.log[0]).toContain("set aside");
  expect(readdirSync(join(dir, "schedules")).some((f) => f.includes(".json.corrupt-"))).toBe(true);

  const good = { id: "ok", owner: OWNER, target: "f", at: 1, next: 1, created: 0 };
  const other = { ...good, id: "theirs", owner: "app:other" };
  writeFileSync(
    ownerFile(dir),
    JSON.stringify({ version: 1, owner: OWNER, entries: [good, { id: "bad" }, other] }),
  );
  const b = scheduler({ dir, handle: false });
  expect(b.s.list().map((e) => e.id)).toEqual(["ok"]);
  expect(b.log.filter((l) => l.includes("dropped an unreadable entry"))).toHaveLength(2);

  // A legacy file that is not a schedule file is set aside too.
  writeFileSync(join(dir, "schedules.json"), JSON.stringify({ version: 7 }));
  const c = scheduler({ dir, handle: false });
  expect(c.s.list().map((e) => e.id)).toEqual(["ok"]);
  expect(readdirSync(dir).some((f) => f.startsWith("schedules.json.corrupt-"))).toBe(true);
});

test("the zone can be pinned; an unknown zone is refused", () => {
  const clock: Clock = new ManualClock();
  const dir = tempDir();
  const s = new Scheduler({ dir, clock, timeZone: "UTC" });
  expect(s.add({ owner: OWNER, target: "f", at: "19:00" }).next).toBe(utc("2026-12-04T19:00:00Z"));
  expect(() => new Scheduler({ dir, clock, timeZone: "Mars/Olympus" })).toThrow();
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
  const before = readFileSync(ownerFile(dir), "utf8");
  expect(() =>
    s.batch([
      { cancel: "a", owner: OWNER },
      { add: { owner: OWNER, id: "c", target: "fire", at: "never" } },
    ]),
  ).toThrow(/at is epoch ms/);
  expect(s.list(OWNER).map((e) => e.id)).toEqual(["a"]);
  expect(readFileSync(ownerFile(dir), "utf8")).toBe(before);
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
  mkdirSync(join(dir, "schedules"));
  writeFileSync(
    ownerFile(dir),
    JSON.stringify({
      version: 1,
      owner: OWNER,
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

// ---------- #55: budgets per app, at least once, the floor and the rate budget ----------

test("each app has its own budget: one that fills its schedules does not stop another's", () => {
  const r = scheduler();
  const big = { blob: "x".repeat(3900) };
  let added = 0;
  expect(() => {
    for (; added < MAX_ENTRIES_PER_OWNER; added++)
      r.s.add({ owner: "app:hog", id: `h${added}`, target: "f", params: big, at: "+1h" });
  }).toThrow(/the schedules of app:hog are full \(\d+ bytes, at most 262144\); cancel some first/);
  expect(added).toBeGreaterThan(50);
  expect(r.s.list("app:hog")).toHaveLength(added);
  // Reminders does not notice.
  for (let i = 0; i < 200; i++)
    r.s.add({ owner: OWNER, id: `r${i}`, target: "fire", params: { id: `r${i}` }, at: "+2h" });
  expect(r.s.list(OWNER)).toHaveLength(200);
  // A batch over the budget changes nothing, for any owner.
  expect(() =>
    r.s.batch([
      { add: { owner: OWNER, id: "r-new", target: "fire", at: "+3h" } },
      { add: { owner: "app:hog", id: "h-new", target: "f", params: big, at: "+1h" } },
    ]),
  ).toThrow(/are full/);
  expect(r.s.get(OWNER, "r-new")).toBeUndefined();
  // The hog's file is its own; cancelling makes room again.
  expect(readFileSync(ownerFile(r.dir, "app:hog")).length).toBeLessThanOrEqual(MAX_OWNER_BYTES);
  r.s.cancel("app:hog", "h0");
  r.s.add({ owner: "app:hog", id: "h-new", target: "f", params: big, at: "+1h" });
});

/** A data dir as an older hub left it: one schedules.json, every app's entries in it. */
function legacyDir(entries: object[]) {
  const dir = tempDir();
  writeFileSync(
    join(dir, "schedules.json"),
    JSON.stringify({ version: 1, entries }, null, 2) + "\n",
  );
  return dir;
}

test("an old schedules.json moves into one file per app, nothing lost, and the old file is kept", async () => {
  const base = { target: "fire", created: Date.UTC(2026, 11, 1) };
  const old = [
    {
      ...base,
      id: "r1",
      owner: OWNER,
      params: { id: "r1" },
      at: utc("2026-12-04T18:00:00Z"),
      next: utc("2026-12-04T18:00:00Z"),
    },
    {
      ...base,
      id: "r2",
      owner: OWNER,
      params: { id: "r2" },
      at: "19:00",
      repeat: "daily",
      next: utc("2026-12-04T18:00:00Z"),
    },
    // Due while the hub was down: fires late after the migration.
    {
      ...base,
      id: "r3.later",
      owner: OWNER,
      params: { id: "r3" },
      at: utc("2026-12-04T08:30:00Z"),
      next: utc("2026-12-04T08:30:00Z"),
    },
    // Another app with more than its new budget (the old one was shared): moved all the same.
    ...Array.from({ length: 80 }, (_, i) => ({
      ...base,
      id: `t${i}`,
      owner: "app:big",
      target: "tick",
      params: { blob: "y".repeat(4000) },
      every: 600,
      next: utc("2026-12-04T12:00:00Z"),
    })),
    { id: "bad" },
  ];
  const dir = legacyDir(old);
  const a = scheduler({ dir });
  await a.s.idle();
  expect(a.log.some((l) => l.includes("moved 83 entries of 2 apps from schedules.json"))).toBe(
    true,
  );
  expect(a.log.some((l) => l.includes("dropped an unreadable entry"))).toBe(true);
  expect(a.fired.map((f) => [f.entry.id, f.fire.late])).toEqual([["r3.later", true]]);
  expect(
    a.s
      .list(OWNER)
      .map((e) => e.id)
      .sort(),
  ).toEqual(["r1", "r2"]);
  expect(a.s.list("app:big")).toHaveLength(80);
  expect(readFileSync(ownerFile(dir, "app:big")).length).toBeGreaterThan(MAX_OWNER_BYTES);
  expect(existsSync(join(dir, "schedules.json"))).toBe(false);
  expect(readdirSync(dir).filter((f) => f.startsWith("schedules.json.migrated-"))).toHaveLength(1);
  // Over its budget an app may only shrink: an add is refused, a cancel works.
  expect(() => a.s.add({ owner: "app:big", id: "t80", target: "tick", every: 600 })).toThrow(
    /are full/,
  );
  expect(a.s.cancel("app:big", "t0")).toBe(true);
  await a.s.stop();

  // Opened again: nothing to migrate, everything still there.
  const b = scheduler({ dir, handle: false });
  expect(b.log.some((l) => l.includes("moved"))).toBe(false);
  expect(
    b.s
      .list(OWNER)
      .map((e) => e.id)
      .sort(),
  ).toEqual(["r1", "r2"]);
  expect(b.s.list("app:big")).toHaveLength(79);
});

test("a migration cut short runs again; what it already wrote wins", () => {
  const e = {
    target: "fire",
    created: 0,
    at: utc("2026-12-04T18:00:00Z"),
    next: utc("2026-12-04T18:00:00Z"),
  };
  const dir = legacyDir([
    { ...e, id: "r1", owner: OWNER },
    { ...e, id: "o1", owner: "app:other" },
  ]);
  // The first run wrote Reminders' file (with r1 already advanced), then died.
  mkdirSync(join(dir, "schedules"));
  writeFileSync(
    ownerFile(dir),
    JSON.stringify({
      version: 1,
      owner: OWNER,
      entries: [{ ...e, id: "r1", owner: OWNER, next: 42 }],
    }),
  );
  const r = scheduler({ dir, start: false });
  expect(r.s.get(OWNER, "r1")!.next).toBe(42);
  expect(r.s.get("app:other", "o1")).toBeDefined();
  expect(existsSync(join(dir, "schedules.json"))).toBe(false);
});

test("at least once: an entry is marked as firing before its run and fires again (late, retry) if the run never settled", async () => {
  const dir = tempDir();
  const clock = new ManualClock();
  const a = scheduler({ dir, clock, handle: false });
  let started = 0;
  // The run starts and never ends: the hub is killed during it.
  a.s.handle(OWNER, () => {
    started++;
    return new Promise<void>(() => {});
  });
  a.s.add({ owner: OWNER, id: "r1", target: "fire", params: { id: "r1" }, at: "+1m" });
  a.s.add({ owner: OWNER, id: "eve", target: "fire", at: "10:01", repeat: "daily" });
  await a.s.idle();
  clock.advance(60_000);
  await Bun.sleep(0);
  expect(started).toBe(2);
  const onDisk = stored(dir).entries;
  expect(onDisk.find((x) => x.id === "r1")!.attempt).toEqual({
    due: clock.now(),
    tries: 1,
    firing: true,
  });
  expect(onDisk.find((x) => x.id === "eve")!.attempt?.firing).toBe(true);
  // No stop(), no settle: the object is dropped, as a kill would. The data dir is opened again.
  drop(a);
  clock.advance(5 * 60_000);
  const b = scheduler({ dir, clock });
  await b.s.idle();
  expect(b.fired.map((f) => [f.entry.id, f.fire.late, f.fire.retry, f.fire.tries]).sort()).toEqual([
    ["eve", true, true, 2],
    ["r1", true, true, 2],
  ]);
  // Settled this time: the one-off is gone, the daily one moved on.
  expect(b.s.get(OWNER, "r1")).toBeUndefined();
  expect(b.s.get(OWNER, "eve")).toMatchObject({ next: utc("2026-12-05T09:01:00Z") });
  expect(b.s.get(OWNER, "eve")!.attempt).toBeUndefined();
  expect(stored(dir).entries.map((x) => x.id)).toEqual(["eve"]);
});

test("a run that kills the hub each time is given up after three tries, not fired forever", async () => {
  const dir = tempDir();
  const clock = new ManualClock();
  const hang = () => new Promise<void>(() => {});
  const first = scheduler({ dir, clock, handle: false });
  first.s.handle(OWNER, hang);
  first.s.add({ owner: OWNER, id: "r1", target: "fire", at: "+1m" });
  await Bun.sleep(0);
  clock.advance(60_000);
  await Bun.sleep(0);
  drop(first);
  for (let i = 0; i < 2; i++) {
    const again = scheduler({ dir, clock, handle: false });
    again.s.handle(OWNER, hang);
    await Bun.sleep(0);
    drop(again);
  }
  expect(stored(dir).entries[0]!.attempt).toMatchObject({ tries: 3, firing: true });
  const last = scheduler({ dir, clock });
  await last.s.idle();
  expect(last.fired).toHaveLength(0);
  expect(last.s.get(OWNER, "r1")).toMatchObject({
    parked: true,
    missed: { tries: 3, error: "the hub stopped during its run 3 times" },
  });
});

test("a one-off whose run keeps failing is parked after three tries, never dropped; unpark tries it again", async () => {
  const r = scheduler({ handle: false });
  const notices: ScheduleNotice[] = [];
  let fail = true;
  const seen: Firing[] = [];
  r.s.handle(
    OWNER,
    async (_e, fire) => {
      seen.push(fire);
      return fail ? { ok: false, error: "ran longer than 5000 ms" } : { ok: true };
    },
    (n) => notices.push(n),
  );
  r.s.add({ owner: OWNER, id: "r1", target: "fire", at: "+1m" });
  await r.pass(60_000);
  await r.pass(30_000);
  await r.pass(120_000);
  await r.pass(3_600_000);
  expect(seen.map((f) => f.tries)).toEqual([1, 2, 3]);
  expect(notices.map((n) => n.kind)).toEqual(["retry", "retry", "missed"]);
  expect(r.s.get(OWNER, "r1")).toMatchObject({
    parked: true,
    missed: { tries: 3, error: "ran longer than 5000 ms" },
  });
  expect(stored(r.dir).entries[0]!.parked).toBe(true);
  // Parked survives a restart and does not fire.
  await r.s.stop();
  const b = scheduler({ dir: r.dir, clock: r.clock, handle: false });
  const fired: Firing[] = [];
  b.s.handle(OWNER, (_e, f) => void fired.push(f));
  await b.pass(3_600_000);
  expect(fired).toHaveLength(0);
  // Repaired: it fires again with fresh tries, and succeeds.
  fail = false;
  expect(b.s.unpark(OWNER)).toBe(1);
  await b.s.idle();
  expect(fired.map((f) => [f.tries, f.retry, f.late])).toEqual([[1, false, true]]);
  expect(b.s.get(OWNER, "r1")).toBeUndefined();
});

test("a run that replaces its own entry keeps the new one; one that cancels it leaves it gone", async () => {
  const r = scheduler({ handle: false });
  let n = 0;
  r.s.handle(OWNER, (e) => {
    n++;
    if (e.id === "tick" && n < 3) r.s.add({ owner: OWNER, id: "tick", target: "tick", at: "+1m" });
    if (e.id === "self-cancel") r.s.cancel(OWNER, "self-cancel");
  });
  r.s.add({ owner: OWNER, id: "tick", target: "tick", at: "+1m" });
  await r.pass(10 * 60_000);
  expect(n).toBe(3);
  expect(r.s.list(OWNER)).toEqual([]);
});

test("a one-off fires at least a second after it was added: a self-schedule for a past time runs once a second", async () => {
  const r = scheduler({ handle: false });
  let runs = 0;
  r.s.handle(OWNER, (e) => {
    runs++;
    if (e.id === "loop") r.s.add({ owner: OWNER, id: "loop", target: "loop", at: 0 });
  });
  r.s.add({ owner: OWNER, id: "loop", target: "loop", at: 0 });
  // In the past works the same: due now, but not before a second has passed.
  r.s.add({ owner: OWNER, id: "past", target: "once", at: r.clock.now() - 3_600_000 });
  await r.s.idle();
  expect(runs).toBe(0);
  for (let i = 0; i < 10; i++) {
    r.clock.advance(1000);
    await r.s.idle();
  }
  expect(runs).toBe(11); // ten loops and the one in the past
});

test("each app starts at most 60 firings a minute; the rest wait (not dropped) and the app hears it once", async () => {
  const r = scheduler({ handle: false });
  const fired: string[] = [];
  const notices: ScheduleNotice[] = [];
  r.s.handle(
    OWNER,
    (e) => void fired.push(e.id),
    (n) => notices.push(n),
  );
  const other: string[] = [];
  r.s.handle("app:other", (e) => void other.push(e.id));
  r.s.batch(
    Array.from({ length: 150 }, (_, i) => ({
      add: { owner: OWNER, id: `x${i}`, target: "f", at: "+1m" },
    })),
  );
  r.s.add({ owner: "app:other", id: "o1", target: "f", at: "+1m" });
  await r.pass(60_000);
  expect(fired).toHaveLength(MAX_RUNS_PER_MINUTE);
  expect(other).toEqual(["o1"]);
  expect(notices).toEqual([{ kind: "delayed", until: r.clock.now() + 60_000 }]);
  await r.pass(60_000);
  expect(fired).toHaveLength(120);
  await r.pass(60_000);
  expect(fired).toHaveLength(150);
  expect(new Set(fired).size).toBe(150);
  expect(notices).toHaveLength(1);
  expect(r.log.filter((l) => l.includes("the next ones wait"))).toHaveLength(1);
});
