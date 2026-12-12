import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSWERED_MS } from "@openshrimp/os";
import { openData } from "../data.ts";
import { Hub } from "../hub.ts";
import { FakeDevice, hello, ManualClock } from "../test-kit.ts";
import { BUILTIN_APPS, installBuiltins, manifestHash } from "./builtins.ts";
import reminders from "./builtin/reminders.json" with { type: "json" };
import { createQuickJsRunner } from "./quickjs.ts";
import { AppRuntime } from "./runtime.ts";
import { Draft } from "./validate.ts";

// Reminders, the first built-in app: its manifest checked like any app's, its behaviour through
// its actions, and how built-in apps are installed, upgraded and protected.

// Monday 2026-12-07, 18:00 in Berlin (CET, UTC+1).
const START = Date.UTC(2026, 11, 7, 17, 0);
const MIN = 60_000;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world(
  dir = mkdtempSync(join(tmpdir(), "openshrimp-builtins-")),
  clock = new ManualClock(START),
  builtins: string[] = [],
) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const logs: string[] = [];
  const log = (l: string) => logs.push(l);
  const hub = new Hub({ dev: true, clock, log });
  const data = openData(dir, { clock, log, timeZone: "Europe/Berlin" });
  const apps = new AppRuntime({ hub, data, clock, log, builtins });
  apps.start();
  data.schedules.start();
  const device = new FakeDevice(hub);
  device.send(hello());
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      clock.advance(0);
      await data.schedules.idle();
      await apps.idle();
    }
  };
  return {
    dir,
    clock,
    hub,
    data,
    apps,
    logs,
    settle,
    choose: (widget: string, value: string) =>
      device.send({ t: "event", kind: "choose", widget, element: "choice", value }),
    add: (p: Record<string, unknown>) => apps.call("reminders", "add", p),
    async advance(ms: number) {
      const end = clock.now() + ms;
      while (clock.now() < end) {
        const next = clock.nextTimer() ?? Infinity;
        clock.advance(Math.max(0, Math.min(next, end) - clock.now()));
        await settle();
      }
    },
    async stop() {
      await data.schedules.stop();
      await apps.stop();
      hub.close();
    },
  };
}

async function withReminders(clock?: ManualClock) {
  const w = world(undefined, clock);
  await installBuiltins(w.apps, () => {});
  return w;
}

describe("the Reminders manifest", () => {
  test("is a valid app: no errors, no warnings, the three plain grants", async () => {
    const w = world();
    const v = await w.apps.validate(reminders);
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
    expect(v.manifest?.grants).toEqual(["screen", "store", "schedule"]);
    expect(v.testRuns.every((r) => r.ok)).toBe(true);
  });

  test("its release goes with its content: a changed file needs a new release and hash", () => {
    const b = BUILTIN_APPS.find((x) => x.id === "reminders")!;
    expect({ release: b.release, sha256: manifestHash(b.manifest) }).toEqual({
      release: b.release,
      sha256: b.sha256,
    });
  });
});

describe("Reminders", () => {
  test("add answers when it fires, in words", async () => {
    const w = await withReminders();
    const fires = async (at: string, repeat?: string) => {
      const r = await w.add({ text: "x", at, ...(repeat ? { repeat } : {}) });
      if (!r.ok) throw new Error(r.error);
      return r.result as Record<string, string>;
    };
    expect(await fires("19:00")).toMatchObject({ fires: "today at 19:00 (in 60 minutes)" });
    expect(await fires("17:00")).toMatchObject({ fires: "tomorrow at 17:00" });
    expect(await fires("7:05")).toMatchObject({ fires: "tomorrow at 07:05" });
    expect(await fires("+1m")).toMatchObject({ fires: "today at 18:01 (in 1 minute)" });
    expect(await fires("+20s")).toMatchObject({ fires: "today at 18:00 (in under a minute)" });
    expect(await fires("+3h")).toMatchObject({ fires: "today at 21:00" });
    expect(await fires("2026-12-11T17:00")).toMatchObject({ fires: "Friday at 17:00" });
    expect(await fires("2026-12-24T09:00")).toMatchObject({ fires: "Thursday 24 Dec at 09:00" });
    expect(await fires("08:00", "weekdays")).toMatchObject({
      fires: "tomorrow at 08:00",
      repeats: "Monday to Friday at 08:00",
    });
    expect(await fires("21:15", "daily")).toMatchObject({
      fires: "today at 21:15",
      repeats: "every day at 21:15",
    });
  });

  test("add refuses what it cannot do, with a sentence a model can act on", async () => {
    const w = await withReminders();
    const err = async (p: Record<string, unknown>) => {
      const r = await w.add(p);
      return r.ok ? "" : r.error;
    };
    expect(await err({ text: "x".repeat(41), at: "19:00" })).toContain("the limit is 40");
    expect(await err({ text: "x", at: "7pm" })).toContain('"19:00", not "7pm"');
    expect(await err({ text: "x", at: "+30m", repeat: "daily" })).toContain(
      'repeat needs "at" as a time of day like "19:00"',
    );
    expect(await err({ text: "x", at: "2026-12-01T09:00" })).toContain("has passed");
    expect(await err({ text: "   ", at: "19:00" })).toContain("text is empty");
    expect(await err({ text: "x", at: "19:00", repeat: "hourly" })).toContain(
      '"daily", "weekdays"',
    );
    expect(w.apps.get("reminders")!.store).toEqual({ items: [], next: 1 });
  });

  test("list: ids, texts, next times, repeats, on screen; and the hub's time", async () => {
    const w = await withReminders();
    await w.add({ text: "Trash", at: "18:30" });
    await w.add({ text: "Standup", at: "09:30", repeat: "weekdays" });
    await w.advance(30 * MIN);
    const r = await w.apps.call("reminders", "list", {});
    expect(r.ok && r.result).toEqual({
      now: "Monday 18:30",
      reminders: [
        { id: "r1", text: "Trash", status: "on the screen now, waiting for Later or Done" },
        {
          id: "r2",
          text: "Standup",
          next: "tomorrow at 09:30",
          repeats: "Monday to Friday at 09:30",
        },
      ],
    });
  });

  test("remove: gone from the store, the schedules and the screen; an unknown id is an error", async () => {
    const w = await withReminders();
    await w.add({ text: "Trash", at: "18:30" });
    await w.advance(30 * MIN);
    const removed = await w.apps.call("reminders", "remove", { id: "r1" });
    expect(removed).toMatchObject({ ok: true, result: { removed: "r1", text: "Trash" } });
    expect(w.hub.ids()).toEqual([]);
    expect(w.data.schedules.list("app:reminders")).toEqual([]);
    const again = await w.apps.call("reminders", "remove", { id: "r1" });
    expect(!again.ok && again.error).toContain('there is no reminder "r1"; list shows the ids');
  });

  test("two due at once are two cards; Later on one leaves the other", async () => {
    const w = await withReminders();
    await w.add({ text: "Trash", at: "19:00" });
    await w.add({ text: "Call home", at: "19:00" });
    await w.advance(60 * MIN);
    expect(w.hub.ids().sort()).toEqual(["reminders.due.r1", "reminders.due.r2"]);
    w.choose("reminders.due.r1", "later");
    await w.settle();
    await w.advance(ANSWERED_MS); // the answered card's "got it" beat
    expect(w.hub.ids()).toEqual(["reminders.due.r2"]);
    await w.advance(30 * MIN);
    expect(w.hub.ids().sort()).toEqual(["reminders.due.r1", "reminders.due.r2"]);
  });
});

describe("built-in apps", () => {
  test("installed once, upgraded to a newer release with the user's items kept", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-builtins-"));
    const clock = new ManualClock(START);
    let w = world(dir, clock);
    const lines: string[] = [];
    await installBuiltins(w.apps, (l) => lines.push(l));
    expect(lines).toEqual(["app reminders: built-in release 3 installed"]);
    await w.add({ text: "Trash", at: "19:00" });
    await installBuiltins(w.apps, (l) => lines.push(l));
    expect(lines).toHaveLength(1); // same release: nothing
    await w.stop();

    // A newer hub carries release 4: installed over release 3; the item and its schedule stay.
    w = world(dir, clock);
    const v3 = { ...reminders, description: "Reminders, release three." };
    await installBuiltins(w.apps, (l) => lines.push(l), [
      { id: "reminders", release: 4, sha256: manifestHash(v3), manifest: v3 },
    ]);
    expect(lines.at(-1)).toBe("app reminders: built-in release 4 installed over release 3");
    const app = w.apps.get("reminders")!;
    expect(app.version).toBe(2);
    expect(app.manifest.description).toBe("Reminders, release three.");
    expect((app.store.items as { text: string }[]).map((i) => i.text)).toEqual(["Trash"]);
    expect(w.data.schedules.get("app:reminders", "r1")).toBeDefined();
    await w.stop();

    // An older hub (release 3 again) leaves release 4 alone.
    w = world(dir, clock);
    await installBuiltins(w.apps, (l) => lines.push(l));
    expect(w.apps.get("reminders")!.version).toBe(2);
  });

  test("can be paused, not overwritten, edited or removed", async () => {
    const w = await withReminders();
    const kept = await w.apps.keep({ ...reminders, title: "Mine" });
    expect(!kept.ok && kept.error).toContain('"reminders" is built into the hub');
    const edited = await w.apps.edit("reminders", { title: "Mine" });
    expect(!edited.ok && edited.error).toContain("built into the hub");
    const removed = await w.apps.remove("reminders");
    expect(!removed.ok && removed.error).toContain("can be paused (and resumed), not removed");
    expect(await w.apps.pause("reminders")).toEqual({ ok: true });
    expect(w.apps.list()[0]).toMatchObject({ id: "reminders", builtIn: true, paused: true });
  });
});

describe("hardening (#55)", () => {
  test("Reminders' fire, answer and clear are idempotent: a second run with the same params changes nothing", async () => {
    const w = world();
    const m = (await w.apps.validate(reminders)).manifest!;
    const store = {
      items: [
        { id: "r1", text: "Trash" },
        { id: "r2", text: "Standup", at: "09:30", repeat: "weekdays" },
      ],
      next: 3,
    };
    const deps = { scheduler: w.data.schedules, runner: createQuickJsRunner(), clock: w.clock };
    const cases: [string, Record<string, unknown>][] = [
      ["fire", { id: "r1" }],
      ["fire", { id: "r2" }],
      ["fire", { id: "gone" }],
      ["answer", { key: "r1", template: "due", answer: "later" }],
      ["answer", { key: "r1", template: "due", answer: "done" }],
      ["answer", { key: "r2", template: "due", answer: "done" }],
      ["clear", { key: "r1" }],
    ];
    for (const [fn, params] of cases) {
      const d = new Draft(m, deps, structuredClone(store));
      expect((await d.run(fn, params as never)).ok).toBe(true);
      const once = d.fingerprint();
      const again = await d.run(fn, params as never);
      expect({ fn, params, ok: again.ok }).toEqual({ fn, params, ok: true });
      expect({ fn, params, after: d.fingerprint() }).toEqual({ fn, params, after: once });
    }
  });

  test("built-in ids are reserved from the start: nobody keeps reminders before the installer has run", async () => {
    const w = world(undefined, undefined, ["reminders"]);
    const early = await w.apps.keep({ ...reminders, title: "Mine" });
    expect(!early.ok && early.error).toContain('"reminders" is built into the hub');
    expect(w.apps.has("reminders")).toBe(false);
    expect(w.data.apps.versions("reminders")).toEqual([]);
    expect(w.data.stores.has("reminders")).toBe(false);
    await installBuiltins(w.apps, () => {});
    expect(w.apps.list()[0]).toMatchObject({ id: "reminders", builtIn: true, title: "Reminders" });
  });

  test("a built-in that does not check after an upgrade is a hub bug: logged loudly, the store kept, the hub's release reinstalled over it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-builtins-"));
    const clock = new ManualClock(START);
    let w = world(dir, clock, ["reminders"]);
    await installBuiltins(w.apps, () => {});
    await w.add({ text: "Trash", at: "19:00" });
    await w.stop();
    const file = join(dir, "apps", "reminders", "1.json");
    const v1 = JSON.parse(readFileSync(file, "utf8"));
    v1.widgets.due.elements.widget.props.status = "shouting";
    writeFileSync(file, JSON.stringify(v1));

    w = world(dir, clock, ["reminders"]);
    expect(
      w.logs.some((l) =>
        l.startsWith(
          "ERROR: the built-in app reminders (version 1) does not check, a bug in the hub",
        ),
      ),
    ).toBe(true);
    expect(w.apps.list()[0]).toMatchObject({ id: "reminders", state: "broken", builtIn: true });
    const kept = await w.apps.keep({ ...reminders, title: "Mine" });
    expect(!kept.ok && kept.error).toContain("built into the hub");
    expect(!(await w.apps.remove("reminders")).ok).toBe(true);
    const lines: string[] = [];
    await installBuiltins(w.apps, (l) => lines.push(l));
    expect(lines).toEqual(["app reminders: built-in release 3 installed"]);
    expect(w.apps.list()[0]).toMatchObject({ state: "running", version: 2, builtIn: true });
    expect(w.apps.get("reminders")!.store.items).toMatchObject([{ id: "r1", text: "Trash" }]);
    await w.advance(60 * MIN);
    expect(w.hub.has("reminders.due.r1")).toBe(true);
    await w.stop();
  });
});

describe("validation is independent of the user's data (playtest: release 2 refused over release 1)", () => {
  // The samples are written against the manifest's initial state (`add`, then `remove` of
  // `{"id":"r1"}`); the user's store can hold anything. An upgrade validated against it failed
  // as soon as r1 was done and gone, and the hub kept running the old release.
  const v3 = { ...reminders, description: "Reminders, release three." };
  const release3 = [{ id: "reminders", release: 4, sha256: manifestHash(v3), manifest: v3 }];

  /** Upgrade to release 4; the store, schedules and screen are exactly as they were. */
  async function upgradeKeepsEverything(w: ReturnType<typeof world>) {
    const store = structuredClone(w.apps.get("reminders")!.store);
    const schedules = structuredClone(w.data.schedules.list("app:reminders"));
    const screen = w.hub.ids().sort();
    const onDisk = w.data.stores.get("reminders");
    const lines: string[] = [];
    await installBuiltins(w.apps, (l) => lines.push(l), release3);
    expect(lines).toEqual(["app reminders: built-in release 4 installed over release 3"]);
    expect(w.apps.list()[0]).toMatchObject({ id: "reminders", state: "running", version: 2 });
    expect(w.apps.get("reminders")!.manifest.description).toBe("Reminders, release three.");
    expect(w.apps.get("reminders")!.store).toEqual(store);
    expect(w.data.stores.get("reminders")).toEqual(onDisk);
    expect(w.data.schedules.list("app:reminders")).toEqual(schedules);
    expect(w.hub.ids().sort()).toEqual(screen);
  }

  test("items differ from the samples: r1 done and gone, others scheduled, two cards showing", async () => {
    const w = await withReminders();
    await w.add({ text: "Trash", at: "18:10" });
    await w.add({ text: "Plants", at: "18:20" });
    await w.add({ text: "Call home", at: "18:30" });
    await w.add({ text: "Standup", at: "09:30", repeat: "weekdays" });
    await w.advance(10 * MIN);
    w.choose("reminders.due.r1", "done");
    await w.settle();
    await w.advance(30 * MIN); // r1's done card clears; r2 and r3 are due
    const r1 = await w.apps.call("reminders", "remove", { id: "r1" });
    expect(!r1.ok && r1.error).toContain('there is no reminder "r1"');
    const items = w.apps.get("reminders")!.store.items as { id: string }[];
    expect(items.map((i) => i.id)).toEqual(["r2", "r3", "r4"]);
    expect(w.hub.ids().sort()).toEqual(["reminders.due.r2", "reminders.due.r3"]);
    expect(w.data.schedules.list("app:reminders").length).toBeGreaterThan(0);
    await upgradeKeepsEverything(w);
    await w.stop();
  });

  test("an empty store whose counter has moved on", async () => {
    const w = await withReminders();
    await w.add({ text: "Trash", at: "19:00" });
    await w.add({ text: "Plants", at: "20:00" });
    for (const id of ["r1", "r2"])
      expect((await w.apps.call("reminders", "remove", { id })).ok).toBe(true);
    expect(w.apps.get("reminders")!.store).toEqual({ items: [], next: 3 });
    await upgradeKeepsEverything(w);
    await w.stop();
  });

  test("a store at the 100-item cap, where the sample add is refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-builtins-"));
    const clock = new ManualClock(START);
    let w = world(dir, clock, ["reminders"]);
    await installBuiltins(w.apps, () => {});
    await w.stop();
    const items = Array.from({ length: 100 }, (_, i) => ({ id: `r${i + 2}`, text: `Item ${i}` }));
    w.data.stores.set("reminders", { items, next: 102 });
    w = world(dir, clock, ["reminders"]);
    const full = await w.add({ text: "One more", at: "19:00" });
    expect(!full.ok && full.error).toContain("there are 100 reminders already");
    await upgradeKeepsEverything(w);
    await w.stop();
  });

  test("a failed install logs every error whole, one per line, after a line that says what runs", async () => {
    const w = await withReminders();
    const bad = structuredClone(reminders) as typeof reminders;
    (bad.actions.remove as { sample: unknown }).sample = { id: "nope" };
    (bad.actions.list as { code: string }).code = "throw new Error('list is broken on purpose');";
    const lines: string[] = [];
    await installBuiltins(w.apps, (l) => lines.push(l), [
      { id: "reminders", release: 4, sha256: manifestHash(bad), manifest: bad },
    ]);
    expect(lines[0]).toBe(
      "ERROR: the built-in app reminders release 4 was not installed, a bug in the hub; release 3 stays, with the user's store. 2 errors:",
    );
    expect(lines.slice(1)).toEqual([
      expect.stringMatching(
        /^ERROR:   \/actions\/remove: the test run with params \{"id":"nope"\} failed: Error: there is no reminder "nope"; list shows the ids \(line \d+, column \d+\)\. Fix the code/,
      ),
      expect.stringMatching(/^ERROR:   \/actions\/list: .*list is broken on purpose/),
    ]);
    expect(w.apps.list()[0]).toMatchObject({ state: "running", version: 1 });
    await w.stop();
  });
});
