import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSWERED_MS } from "@openshrimp/os";
import { openData, type Data } from "../data.ts";
import { Hub } from "../hub.ts";
import { FakeDevice, hello, ManualClock, waitFor } from "../test-kit.ts";
import { createQuickJsRunner } from "./quickjs.ts";
import { AppRuntime } from "./runtime.ts";
import type { Runner } from "./sandbox.ts";
import { POMODORO_EXAMPLE } from "./guide.ts";
import { lampApp, remindersApp } from "./test-apps.ts";

// 2026-12-07 18:00 in Berlin (CET, UTC+1).
const START = Date.UTC(2026, 11, 7, 17, 0);
const MIN = 60_000;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A hub with a data dir, the apps runtime and a device, on a manual clock; `restart` keeps the dir and the clock. */
function world(
  dir = mkdtempSync(join(tmpdir(), "openshrimp-apps-")),
  clock = new ManualClock(START),
  opts: { runner?: Runner } = {},
) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const logs: string[] = [];
  const log = (l: string) => logs.push(l);
  const hub = new Hub({ dev: true, clock, log });
  const data: Data = openData(dir, { clock, log, timeZone: "Europe/Berlin" });
  const apps = new AppRuntime({ hub, data, clock, log, runner: opts.runner });
  apps.start();
  data.schedules.start();
  const device = new FakeDevice(hub);
  device.send(hello());
  // Let the scheduler and the runs finish, firing timers that came due meanwhile.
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
    device,
    logs,
    settle,
    /** Move the clock from one timer to the next, letting each run. */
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
    async restart() {
      await this.stop();
      const next = world(dir, clock);
      await next.settle();
      return next;
    },
  };
}

const choose = (d: FakeDevice, widget: string, value: string) =>
  d.send({ t: "event", kind: "choose", widget, element: "choice", value });

/** The texts a device was sent for a widget (its last define, with later patches applied). */
function drawn(d: FakeDevice, id: string): Record<string, unknown> | null {
  let props: Record<string, Record<string, unknown>> | null = null;
  for (const m of d.received) {
    if (m.t === "define" && m.id === id)
      props = Object.fromEntries(m.elements.map((el) => [el.key, { ...el.props }]));
    if (m.t === "patch" && m.id === id && props)
      for (const [k, set] of Object.entries(m.set)) props[k] = { ...props[k], ...set };
    if (m.t === "forget" && m.id === id) props = null;
  }
  return props;
}

describe("the reminders test app, end to end, no model", () => {
  test("fires on a schedule, shows, an answer changes the store; again after a restart", async () => {
    let w = world();
    const kept = await w.apps.keep(remindersApp());
    expect(kept).toMatchObject({ ok: true, id: "reminders", version: 1 });
    if (!kept.ok) return;
    expect(kept.validation.manifest?.grants).toEqual(["screen", "store", "schedule"]);

    // "Remind me at 7 to take out the trash" is one action call.
    const added = await w.apps.call("reminders", "add", {
      text: "Take out the trash",
      at: "19:00",
    });
    expect(added).toMatchObject({ ok: true, result: { id: "r1" } });
    expect(w.data.schedules.get("app:reminders", "r1")?.next).toBe(Date.UTC(2026, 11, 7, 18, 0));
    expect(w.hub.ids()).toEqual([]);

    // 19:00: the card appears, owned by the app, drawn on the device.
    await w.advance(60 * MIN);
    expect(w.hub.ids()).toEqual(["reminders.due.r1"]);
    expect(w.hub.get("reminders.due.r1")?.owner).toBe("app:reminders");
    expect(drawn(w.device, "reminders.due.r1")?.text).toMatchObject({ text: "Take out the trash" });

    // Done on the device: the store changes, the check shows, the card goes.
    choose(w.device, "reminders.due.r1", "done");
    await w.settle();
    // The answered card stays a moment for its "got it" beat, then goes.
    await w.advance(ANSWERED_MS);
    expect(w.apps.get("reminders")?.store.items).toEqual([
      {
        id: "r1",
        text: "Take out the trash",
        at: "19:00",
        repeat: null,
        done: 1,
        last: START + 60 * MIN,
      },
    ]);
    expect(w.hub.ids()).toEqual(["reminders.done.r1"]);
    expect(w.apps.runs("reminders").at(-1)).toMatchObject({
      fn: "answer",
      via: "event",
      ok: true,
      result: "done",
      logs: ["one-off r1 done"],
    });

    // A restart: the check comes back (the screen starts empty otherwise), the store is the same.
    w = await w.restart();
    expect(w.hub.ids()).toEqual(["reminders.done.r1"]);
    expect(w.apps.get("reminders")?.store.items).toHaveLength(1);
    expect(w.logs.some((l) => /no readable store/.test(l))).toBe(false);

    // Ten minutes after "done" the check clears itself.
    await w.advance(10 * MIN);
    expect(w.hub.ids()).toEqual([]);
    expect(w.apps.get("reminders")?.showing).toEqual([]);

    // A daily one, after the restart: fires tomorrow at 19:00, "Later" snoozes 30 minutes.
    await w.apps.call("reminders", "add", { text: "Water plants", at: "19:00", repeat: "daily" });
    await w.advance((23 * 60 + 50) * MIN);
    expect(w.hub.ids()).toEqual(["reminders.due.r2"]);
    choose(w.device, "reminders.due.r2", "later");
    await w.settle();
    await w.advance(ANSWERED_MS);
    expect(w.hub.ids()).toEqual([]);
    await w.advance(30 * MIN);
    expect(w.hub.ids()).toEqual(["reminders.due.r2"]);

    // And once more after another restart: the open card is back and still answers.
    w = await w.restart();
    expect(w.hub.ids()).toEqual(["reminders.due.r2"]);
    choose(w.device, "reminders.due.r2", "done");
    await w.settle();
    const items = w.apps.get("reminders")!.store.items as unknown[];
    expect(items[1]).toMatchObject({ id: "r2", done: 1 });
    expect(w.data.schedules.get("app:reminders", "r2")?.repeat).toBe("daily");
    await w.stop();
  });

  test("two reminders due at once are two cards; showing the same key again updates in place", async () => {
    const w = world();
    await w.apps.keep(remindersApp());
    await w.apps.call("reminders", "add", { text: "Trash", at: "19:00" });
    await w.apps.call("reminders", "add", { text: "Call mum", at: "19:00" });
    await w.advance(60 * MIN);
    expect(w.hub.ids().sort()).toEqual(["reminders.due.r1", "reminders.due.r2"]);

    // The same key again: the same widget, a patch, not a second card.
    const before = w.device.of("define").length;
    const r = await w.apps.testRun("reminders", "fire", { id: "r1" });
    expect(r.ok && r.run.effects).toEqual([
      {
        kind: "show",
        id: "reminders.due.r1",
        template: "due",
        key: "r1",
        state: { text: "Trash" },
      },
    ]);
    await w.apps.edit("reminders", {
      functions: {
        fire: {
          code: `const item = (await tools.store.get("/items")).find((i) => i.id === params.id);\nawait tools.screen.show("due", { key: item.id, state: { text: item.text + "!" } });`,
        },
      },
    });
    await w.apps.call("reminders", "remove", { id: "nothing" });
    w.data.schedules.add({
      owner: "app:reminders",
      id: "x",
      target: "fire",
      params: { id: "r1" },
      at: "+1m",
    });
    await w.advance(MIN);
    expect(w.hub.ids().sort()).toEqual(["reminders.due.r1", "reminders.due.r2"]);
    // In place: the same card, defined again with its next rev (an ask's widget is defined anew
    // with every change, so an answer names what it answered, #100), no second card.
    const again = w.device.of("define").slice(before);
    expect(again.map((d) => d.id)).toEqual(["reminders.due.r1"]);
    expect(drawn(w.device, "reminders.due.r1")?.text).toMatchObject({ text: "Trash!" });
    await w.stop();
  });

  test("an answered card shown again during its got-it beat stays (Later and Done)", async () => {
    const w = world();
    await w.apps.keep(remindersApp());
    await w.apps.call("reminders", "add", { text: "Trash", at: "19:00" });
    await w.advance(60 * MIN);
    const showing = () =>
      w.apps
        .get("reminders")!
        .showing.map((x) => x.id)
        .sort();
    // The same reminder fires again at once, while its answered card is still held.
    const again = () =>
      w.data.schedules.add({
        owner: "app:reminders",
        id: "again",
        target: "fire",
        params: { id: "r1" },
        at: 0, // a time long past: at once (a second after it was added)
      });

    for (const answer of ["later", "done"]) {
      choose(w.device, "reminders.due.r1", answer);
      await w.settle();
      expect(w.hub.ids()).toContain("reminders.due.r1"); // held for its "got it"
      expect(showing()).not.toContain("reminders.due.r1");
      again();
      await w.settle();
      // Past the beat (and a while longer): the card shown again stays, and the app still has it.
      await w.advance(ANSWERED_MS);
      await w.advance(MIN);
      expect(w.hub.ids()).toContain("reminders.due.r1");
      expect(showing()).toContain("reminders.due.r1");
      expect(drawn(w.device, "reminders.due.r1")?.text).toMatchObject({ text: "Trash" });
    }
    expect(w.hub.ids().sort()).toEqual(["reminders.done.r1", "reminders.due.r1"]);

    // And it still answers.
    choose(w.device, "reminders.due.r1", "done");
    await w.settle();
    await w.advance(ANSWERED_MS);
    expect(w.hub.ids()).toEqual(["reminders.done.r1"]);
    expect(w.apps.get("reminders")!.store.items).toMatchObject([{ id: "r1", done: 2 }]);
    await w.stop();
  });

  test("a reminder that came due while the hub was down fires once, late, after the restart", async () => {
    let w = world();
    await w.apps.keep(remindersApp());
    await w.apps.call("reminders", "add", { text: "Trash", at: "19:00" });
    await w.stop();
    w.clock.t += 3 * 60 * MIN; // the hub is down from 18:00 to 21:00
    w = world(w.dir, w.clock);
    await w.settle();
    expect(w.hub.ids()).toEqual(["reminders.due.r1"]);
    const run = w.apps.runs("reminders").at(-1);
    expect(run).toMatchObject({ fn: "fire", via: "schedule", ok: true });
    await w.stop();
  });
});

describe("runs", () => {
  test("a run is all or nothing: a failure leaves the store, screen and schedules as they were", async () => {
    const w = world();
    const app = remindersApp();
    app.actions.add.code = app.actions.add.code.replace(
      "return { id };",
      `if (params.text === "boom") throw new Error("no such thing");\nreturn { id };`,
    );
    expect((await w.apps.keep(app)).ok).toBe(true);
    const r = await w.apps.call("reminders", "add", { text: "boom", at: "19:00" });
    expect(r).toEqual({ ok: false, error: "add failed: Error: no such thing (line 6, column 39)" });
    expect(w.apps.get("reminders")?.store).toEqual({ items: [], next: 1 });
    expect(w.data.schedules.list("app:reminders")).toEqual([]);
    expect(
      w.logs.some((l) => l.includes("app reminders: add (action) failed: Error: no such thing")),
    ).toBe(true);
    await w.stop();
  });

  test("action params are checked against their types before anything runs", async () => {
    const w = world();
    await w.apps.keep(remindersApp());
    expect(await w.apps.call("reminders", "constructor")).toEqual({
      ok: false,
      error: 'The app "reminders" has no action "constructor" (it has add, remove, list).',
    });
    expect(await w.apps.call("reminders", "add", { text: 3 })).toEqual({
      ok: false,
      error: "add: text is 3; it must be a string. at is missing (string).",
    });
    expect(
      await w.apps.call("reminders", "add", { text: "x", at: "19:00", repeat: "hourly" }),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('repeat is "hourly"; use one of "daily", "weekdays"'),
    });
    expect(await w.apps.call("reminders", "nope")).toMatchObject({ ok: false });
    expect(await w.apps.call("nope", "add")).toEqual({
      ok: false,
      error: 'There is no app "nope".',
    });
    await w.stop();
  });

  test("tool errors reach the function with a line it can fix", async () => {
    const w = world();
    await w.apps.keep(remindersApp());
    const bad = await w.apps.testRun("reminders", "fire", { id: "r1" });
    expect(bad.ok && bad.run.ok).toBe(true); // no such item: "gone"
    const app = remindersApp();
    const cases: [string, string][] = [
      [
        `await tools.screen.show("nope", { key: "a" });`,
        `tools.screen.show failed: there is no template "nope" (the app has due, done)`,
      ],
      [`await tools.screen.show("due", { key: "a" });`, "tools.screen.show failed:"],
      [
        `await tools.screen.show("due", { key: "a b", state: { text: "x" } });`,
        "a key is 1 to 64 letters",
      ],
      [
        `await tools.schedule.at("7pm", "fire");`,
        `at is epoch ms, an ISO time, "+30m" / "+1h30m" or "19:00", not "7pm"`,
      ],
      [`await tools.schedule.at("19:00", "fyre");`, `"fyre" is not a function of this app`],
      [`await tools.schedule.once("+5m", "fire", {}, { id: "trigger.1" });`, "the manifest's own"],
      [`await tools.store.set("/next/x", 1);`, "/next is 1, not an object or array"],
      [`await tools.store.set("/big", "x".repeat(70000));`, "more than the 65536 allowed"],
    ];
    for (const [code, message] of cases) {
      const r = await w.apps.testRun(
        { ...app, functions: { ...app.functions, probe: { code: `\n${code}` } } },
        "probe",
      );
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.run.ok).toBe(false);
      expect(r.run.error?.message).toContain(message);
      expect(r.run.error?.line).toBe(2);
    }
    await w.stop();
  });

  test("tools.call runs another function in the same transaction; actions get their params checked", async () => {
    const w = world();
    const app = remindersApp();
    const probe = {
      code: [
        `const { id } = await tools.call("add", { text: "Via call", at: "+1h" });`,
        `await tools.call("fire", { id });`,
        `try { await tools.call("add", { text: 1 }); } catch (e) { console.log(e.message); }`,
        `return id;`,
      ].join("\n"),
    };
    expect((await w.apps.keep({ ...app, functions: { ...app.functions, probe } })).ok).toBe(true);
    const r = await w.apps.testRun("reminders", "probe");
    expect(r.ok && r.run).toMatchObject({
      ok: true,
      result: "r1",
      logs: ["tools.call failed: add: text is 1; it must be a string. at is missing (string)."],
    });
    expect(r.ok && r.store.items).toHaveLength(1);
    expect(r.ok && r.run.effects.map((e) => e.kind)).toEqual(["schedule", "show"]);
    // A test run touched nothing real.
    expect(w.apps.get("reminders")?.store.items).toEqual([]);
    expect(w.hub.ids()).toEqual([]);
    await w.stop();
  });

  test("tools.call runs share one CPU budget and take turns, so calls cannot multiply a run's limit", async () => {
    const w = world();
    const app = {
      manifestVersion: 1,
      id: "fan",
      title: "Fan",
      description: "Calls a busy function many times at once.",
      state: { n: 0 },
      functions: {
        hog: { code: "if (params.spin) for (;;) {}\nreturn 1;" },
        bump: { code: `await tools.store.set("/n", (await tools.store.get("/n")) + 1);` },
        run: {
          code: `return await Promise.all(Array.from({ length: 10 }, () => tools.call("hog", { spin: true }).then(() => "ok", (e) => e.message)));`,
        },
        pair: { code: `await Promise.all([tools.call("bump"), tools.call("bump")]);` },
        early: {
          code: `const p = tools.call("bump");\nawait tools.store.get("/n");\nawait tools.store.set("/n", 10);\nawait p;`,
        },
      },
    };
    // Counted in the main thread's CPU time, not on the wall clock: a loaded machine pauses
    // the process for longer than the margin, but a pause burns no CPU.
    const t0 = process.threadCpuUsage();
    const r = await w.apps.testRun(app, "run");
    const used = process.threadCpuUsage(t0);
    // Ten busy calls used to compute 50 ms each: half a second for one run.
    expect((used.user + used.system) / 1000).toBeLessThan(300);
    const spins = (r.ok && r.run.ok ? r.run.result : []) as string[];
    const cut = spins.filter((m) => /computed for more than \d+ ms in all/.test(m));
    expect(cut.length).toBeGreaterThanOrEqual(8);
    // Two calls at once both count: the second starts from the store the first left.
    const pair = await w.apps.testRun(app, "pair");
    expect(pair.ok && pair.store.n).toBe(2);
    // Writing the store while a call runs would be undone when the call ends: refused.
    const early = await w.apps.testRun(app, "early");
    expect(early.ok && early.run.ok).toBe(false);
    expect(early.ok && early.run.error?.message).toContain("await the call first");
    await w.stop();
  });

  test("one app that fills its schedules does not stop another's; its own full schedules fail its run and keep, whole", async () => {
    const w = world();
    expect((await w.apps.keep(remindersApp())).ok).toBe(true);
    // Another app fills its own schedules, as an app with big params could.
    const pad = "x".repeat(4000);
    // Big entries first, then small ones into what is left.
    const fill = (who: string) => {
      for (const [p, params] of [
        ["p", { pad }],
        ["s", {}],
      ] as const)
        for (let i = 0; ; i++)
          try {
            w.data.schedules.add({
              owner: who,
              id: `${p}${i}`,
              target: "fire",
              params,
              at: "+300d",
            });
          } catch (e) {
            expect((e as Error).message).toMatch(/are full|the most allowed/);
            break;
          }
    };
    fill("app:other");
    // Reminders does not notice (before #55 all apps shared one 1 MiB file: its adds failed).
    const ok = await w.apps.call("reminders", "add", { text: "Pay rent", at: "19:00" });
    expect(ok.ok).toBe(true);
    expect(w.data.schedules.get("app:reminders", "r1")).toBeDefined();

    // Its own schedules full: the run fails with a clear error and nothing is stored.
    fill("app:reminders");
    const before = w.data.schedules.list("app:reminders").length;
    const r = await w.apps.call("reminders", "add", { text: "Water plants", at: "20:00" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(
      /add failed: could not save: the schedules of app:reminders are full \(\d+ bytes, at most 262144\); cancel some first/,
    );
    expect(w.apps.get("reminders")?.store.items).toMatchObject([{ id: "r1" }]);
    expect(w.data.schedules.list("app:reminders")).toHaveLength(before);
    // A new version with a trigger is not half kept.
    const app = remindersApp();
    const k = await w.apps.keep({
      ...app,
      triggers: [{ run: "fire", at: "08:00", repeat: "daily" }],
    });
    expect(k.ok).toBe(false);
    expect(!k.ok && k.error).toContain("are full");
    expect(w.apps.get("reminders")?.version).toBe(1);
    expect(w.data.apps.versions("reminders")).toEqual([1]);
    // Others keep and add as before.
    expect((await w.apps.keep(lampApp())).ok).toBe(true);
    await w.stop();
  });

  test("an app shows at most 8 widgets", async () => {
    const w = world();
    const app = remindersApp();
    const many = {
      code: `for (let i = 0; i < 9; i++) await tools.screen.show("due", { key: "k" + i, state: { text: "x" } });`,
    };
    expect((await w.apps.keep({ ...app, functions: { ...app.functions, many } })).ok).toBe(false);
    await w.stop();
  });

  test("a store that is corrupt starts again from the manifest's state, and says so", async () => {
    let w = world();
    await w.apps.keep(remindersApp());
    await w.apps.call("reminders", "add", { text: "Trash", at: "19:00" });
    await w.stop();
    writeFileSync(join(w.dir, "stores", "reminders.json"), "{ not json");
    w = world(w.dir, w.clock);
    expect(w.apps.get("reminders")?.store).toEqual({ items: [], next: 1 });
    expect(w.logs.some((l) => /reminders\.json not valid JSON; set aside/.test(l))).toBe(true);
    expect(w.logs).toContain(
      "app reminders: no readable store; it starts again from the manifest's initial state",
    );
    expect(readdirSync(join(w.dir, "stores")).some((f) => f.includes(".corrupt-"))).toBe(true);
    await w.stop();
  });
});

describe("lifecycle", () => {
  test("versions, edit, pause and resume, remove", async () => {
    let w = world();
    await w.apps.keep(remindersApp());
    await w.apps.call("reminders", "add", { text: "Trash", at: "+1m" });
    await w.advance(MIN);
    expect(w.hub.ids()).toEqual(["reminders.due.r1"]);

    // An edit is a new version; the store is kept, new top-level state keys are added.
    const edited = await w.apps.edit("reminders", {
      title: "My reminders",
      state: { settings: { snooze: 30 } },
    });
    expect(edited).toMatchObject({ ok: true, version: 2 });
    expect(w.apps.get("reminders")).toMatchObject({
      version: 2,
      versions: [1, 2],
      manifest: { title: "My reminders" },
      store: { next: 2, settings: { snooze: 30 } },
    });
    const broken = await w.apps.edit("reminders", { functions: { fire: { code: "return (" } } });
    expect(broken.ok).toBe(false);
    expect(!broken.ok && broken.error).toContain("/functions/fire/code: SyntaxError");
    expect(w.apps.get("reminders")?.version).toBe(2);
    expect((await w.apps.edit("reminders", { id: "other" })).ok).toBe(false);

    // Pause: the card goes (and is remembered), schedules wait, actions are refused.
    await w.apps.call("reminders", "add", { text: "Later one", at: "+5m" });
    expect(await w.apps.pause("reminders")).toEqual({ ok: true });
    expect(w.hub.ids()).toEqual([]);
    expect(await w.apps.call("reminders", "list")).toMatchObject({
      ok: false,
      error: expect.stringContaining("paused"),
    });
    await w.advance(10 * MIN);
    expect(w.hub.ids()).toEqual([]);
    w = await w.restart();
    expect(w.apps.list()[0]).toMatchObject({ id: "reminders", paused: true, version: 2 });
    expect(w.hub.ids()).toEqual([]);

    // Resume: the card comes back, the missed one fires (late).
    expect(await w.apps.resume("reminders")).toEqual({ ok: true });
    await w.settle();
    expect(w.hub.ids().sort()).toEqual(["reminders.due.r1", "reminders.due.r2"]);

    // Remove: everything goes.
    expect(await w.apps.remove("reminders")).toEqual({ ok: true });
    expect(w.hub.ids()).toEqual([]);
    expect(w.apps.list()).toEqual([]);
    expect(w.data.schedules.list("app:reminders")).toEqual([]);
    expect(w.data.apps.names()).toEqual([]);
    expect(w.data.stores.has("reminders")).toBe(false);
    w = await w.restart();
    expect(w.apps.list()).toEqual([]);
    await w.stop();
  });

  test("an app whose manifest no longer checks at start stays listed as broken; its store and schedules wait; app_edit repairs it", async () => {
    let w = world();
    expect((await w.apps.keep(remindersApp())).ok).toBe(true);
    expect((await w.apps.call("reminders", "add", { text: "Trash", at: "19:00" })).ok).toBe(true);
    await w.stop();
    // Written under rules a hub upgrade has since tightened (here: a template that no longer checks).
    const v1 = JSON.parse(readFileSync(join(w.dir, "apps", "reminders", "1.json"), "utf8"));
    const broken = structuredClone(v1);
    broken.widgets.due.elements.widget.props.status = "shouting";
    writeFileSync(join(w.dir, "apps", "reminders", "1.json"), JSON.stringify(broken));
    w = world(w.dir, w.clock);
    expect(w.apps.has("reminders")).toBe(true);
    expect(
      w.logs.some((l) =>
        l.startsWith(
          "app reminders: version 1 does not check any more, so it does not run until it is repaired (app_edit)",
        ),
      ),
    ).toBe(true);
    const [info] = w.apps.list();
    expect(info).toMatchObject({
      id: "reminders",
      title: "Reminders",
      state: "broken",
      schedules: 1,
      actions: [],
    });
    expect(info!.errors!.join("\n")).toContain("/widgets/due");
    // Nothing runs: actions are refused with what to do, and its schedule waits (not fired, not dropped).
    const call = await w.apps.call("reminders", "list", {});
    expect(!call.ok && call.error).toMatch(/is broken and does not run.*Repair it with app_edit/);
    await w.advance(2 * 3_600_000);
    expect(w.hub.has("reminders.due.r1")).toBe(false);
    expect(w.data.schedules.get("app:reminders", "r1")).toBeDefined();
    expect(
      JSON.parse(readFileSync(join(w.dir, "stores", "reminders.json"), "utf8")).items,
    ).toHaveLength(1);
    // Repaired through the model: a merge patch on the stored version.
    const fixed = await w.apps.edit("reminders", {
      widgets: { due: { elements: { widget: { props: { status: "needs-you" } } } } },
    });
    expect(fixed.ok).toBe(true);
    expect(w.apps.list()[0]).toMatchObject({ state: "running", version: 2 });
    expect(w.apps.get("reminders")?.store.items).toMatchObject([{ id: "r1", text: "Trash" }]);
    // What came due while it was broken fires now, late.
    await w.settle();
    expect(w.hub.has("reminders.due.r1")).toBe(true);
    await w.stop();
  });

  test("list shows each app with its actions as tools", async () => {
    const w = world();
    await w.apps.keep(remindersApp());
    const [info] = w.apps.list();
    expect(info).toMatchObject({
      id: "reminders",
      title: "Reminders",
      version: 1,
      paused: false,
      showing: 0,
    });
    expect(info?.actions.map((a) => a.name)).toEqual(["add", "remove", "list"]);
    expect(info?.actions[0]?.inputSchema).toEqual({
      type: "object",
      properties: {
        text: { type: "string", description: "What to remind of.", maxLength: 40 },
        at: { type: "string", description: '"19:00", "+30m" or an ISO 8601 time.' },
        repeat: { type: "string", enum: ["daily", "weekdays"] },
      },
      required: ["text", "at"],
      additionalProperties: false,
    });
    await w.stop();
  });

  test("the assistant (compose) may update and dismiss an app's widget; a dismissed one is forgotten", async () => {
    const w = world();
    await w.apps.keep(remindersApp());
    await w.apps.call("reminders", "add", { text: "Trash", at: "+1m" });
    await w.advance(MIN);
    const assistant = { owner: "token:claude-code", compose: true };
    const other = { owner: "token:other", compose: false };
    expect(w.hub.update("reminders.due.r1", { state: { text: "Trash!" } }, assistant).ok).toBe(
      true,
    );
    expect(w.hub.dismiss("reminders.due.r1", other).ok).toBe(false);
    expect(w.hub.snapshot().widgets.map((x) => x.owner)).toEqual(["app:reminders"]);
    expect(w.hub.dismiss("reminders.due.r1", assistant).ok).toBe(true);
    expect(w.apps.get("reminders")?.showing).toEqual([]);
    const next = await w.restart();
    expect(next.hub.ids()).toEqual([]);
    await next.stop();
  });
});

describe("triggers, loads, toggles and dismissals", () => {
  // Honestly slow by design: 84 loads, each a sandbox run (about 1 s on an idle machine);
  // bun's default 5 s is too close for a loaded CI runner.
  test("the lamp app: a daily trigger, a load every ten minutes, a toggle and a dismiss", async () => {
    const w = world();
    const kept = await w.apps.keep(lampApp());
    expect(kept.ok).toBe(true);
    await w.settle();
    // The load ran once at start and stored its result.
    expect(w.apps.get("lamp")?.store.ticks).toBe(1);
    await w.advance(30 * MIN);
    expect(w.apps.get("lamp")?.store.ticks).toBe(4);
    expect(w.data.schedules.get("app:lamp", "trigger.0")).toMatchObject({
      at: "08:00",
      repeat: "daily",
    });

    // 08:00 tomorrow: the nudge (a notice) and the switch.
    await w.advance((14 * 60 - 30) * MIN);
    expect(w.hub.ids().sort()).toEqual(["lamp.nudge.main", "lamp.switch.main"]);
    expect(w.apps.get("lamp")?.store.nudges).toBe(1);

    // The toggle runs `flip`; the widget keeps its new state across a restart.
    w.device.send({
      t: "event",
      kind: "toggle",
      widget: "lamp.switch.main",
      element: "toggle",
      value: true,
    });
    await w.settle();
    expect(w.apps.get("lamp")?.store.on).toBe(true);
    // Dismissing the notice on the device runs `seen` and forgets the widget.
    w.device.send({ t: "event", kind: "dismiss", widget: "lamp.nudge.main" });
    await w.settle();
    expect(w.apps.get("lamp")?.store.last).toBe("seen main");
    expect(w.hub.ids()).toEqual(["lamp.switch.main"]);

    const next = await w.restart();
    expect(next.hub.ids()).toEqual(["lamp.switch.main"]);
    expect(next.hub.get("lamp.switch.main")?.state).toEqual({ on: true });

    // An unchanged keep leaves the trigger alone; a changed one replaces it.
    const before = next.data.schedules.get("app:lamp", "load.0")?.created;
    await next.apps.keep({ ...lampApp(), title: "Lamp 2" });
    expect(next.data.schedules.get("app:lamp", "load.0")?.created).toBe(before);
    await next.apps.keep({
      ...lampApp(),
      triggers: [{ at: "09:00", repeat: "weekdays", run: "nudge" }],
    });
    expect(next.data.schedules.get("app:lamp", "trigger.0")).toMatchObject({
      at: "09:00",
      repeat: "weekdays",
    });
    await next.stop();
  }, 20_000);

  test("ctx: now, the hub's zone, the firing; Date is local to the hub", async () => {
    const w = world();
    const app = {
      ...lampApp(),
      functions: {
        ...lampApp().functions,
        nudge: {
          code: `return [new Date(ctx.now).getHours(), ctx.timeZone, ctx.via, ctx.schedule ?? null];`,
        },
      },
    };
    await w.apps.keep(app);
    await w.advance(14 * 60 * MIN);
    const run = w.apps.runs("lamp").find((r) => r.fn === "nudge");
    expect(run).toMatchObject({
      ok: true,
      result: [
        8,
        "Europe/Berlin",
        "schedule",
        { id: "trigger.0", due: Date.UTC(2026, 11, 8, 7, 0), late: false },
      ],
    });
    await w.stop();
  });
});

/** A runner that runs as QuickJS does, unless `when` says to hang (a kill) or throw (a hub bug). */
function rigged(when: (input: { ctx: { via?: string } }) => "hang" | "throw" | undefined): Runner {
  const real = createQuickJsRunner();
  return {
    name: "rigged",
    check: (code) => real.check(code),
    run: (code, input) => {
      const what = when(input as never);
      if (what === "hang") return new Promise(() => {});
      if (what === "throw") return Promise.reject(new Error("the sandbox fell over"));
      return real.run(code, input);
    },
  };
}

/** An app with a one-off that can be made to fail, and a log of the schedule ctx it saw. */
const flakyApp = () => ({
  manifestVersion: 1,
  id: "flaky",
  title: "Flaky",
  description: "Fires a one-off that fails while /fail is set.",
  state: { fail: false, seen: [] },
  actions: {
    arm: {
      description: "Fire boom in a minute.",
      code: 'await tools.schedule.once("+1m", "boom", { n: 1 }, { id: "b1" });',
    },
    setfail: {
      description: "Make boom fail, or not.",
      params: { fail: { type: "boolean" } },
      sample: { fail: false },
      code: 'await tools.store.set("/fail", params.fail);',
    },
  },
  functions: {
    boom: {
      sample: { n: 1 },
      code: [
        'if (await tools.store.get("/fail")) throw new Error("not today");',
        "const s = ctx.schedule ?? {};",
        'await tools.store.set("/seen", [{ late: !!s.late, retry: !!s.retry }]);',
      ].join("\n"),
    },
  },
});

describe("hardening (#55)", () => {
  test("a kill between 'marked firing' and 'settled': the reminder fires when the hub is back, late and as a retry", async () => {
    let hang = false;
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-apps-"));
    const clock = new ManualClock(START);
    const w1 = world(dir, clock, {
      runner: rigged((i) => (hang && i.ctx.via === "schedule" ? "hang" : undefined)),
    });
    expect((await w1.apps.keep(remindersApp())).ok).toBe(true);
    expect((await w1.apps.keep(flakyApp())).ok).toBe(true);
    await w1.apps.call("reminders", "add", { text: "Trash", at: "+1m" });
    await w1.apps.call("flaky", "arm", {});
    await w1.settle();
    hang = true;
    clock.advance(MIN);
    // Both runs started and never finished; on disk they are marked as firing.
    const file = (owner: string) =>
      JSON.parse(readFileSync(join(dir, "schedules", `app.${owner}.json`), "utf8")) as {
        entries: { id: string; attempt?: { firing?: boolean; tries: number } }[];
      };
    const firing = (owner: string) => {
      try {
        return file(owner).entries.some((e) => e.attempt?.firing && e.attempt.tries === 1);
      } catch {
        return false; // not written yet
      }
    };
    await waitFor(() => firing("reminders") && firing("flaky"), "both runs marked as firing");
    expect(file("reminders").entries.find((e) => e.id === "r1")!.attempt).toMatchObject({
      firing: true,
      tries: 1,
    });
    expect(w1.hub.has("reminders.due.r1")).toBe(false);
    // The hub dies here: no stop, nothing settles. Ten minutes later it starts on the same dir.
    clock.advance(10 * MIN);
    const w2 = world(dir, clock);
    await w2.settle();
    expect(w2.hub.has("reminders.due.r1")).toBe(true);
    expect(w2.apps.get("flaky")!.store.seen).toEqual([{ late: true, retry: true }]);
    expect(w2.data.schedules.list("app:flaky")).toEqual([]);
    expect(w2.data.schedules.get("app:reminders", "r1")).toBeUndefined();
    await w2.stop();
  });

  test("a scheduled run that keeps failing is tried three times, then parked and shown as missed, never dropped; a change brings it back", async () => {
    const w = world();
    expect((await w.apps.keep(flakyApp())).ok).toBe(true);
    await w.apps.call("flaky", "setfail", { fail: true });
    await w.apps.call("flaky", "arm", {});
    await w.advance(MIN);
    await w.advance(30_000);
    await w.advance(2 * MIN);
    await w.advance(60 * MIN);
    const runs = w.apps.runs("flaky").filter((r) => r.fn === "boom");
    expect(runs.map((r) => r.ok)).toEqual([false, false, false, false]);
    expect(runs.at(-1)!.note).toContain("boom (schedule b1) missed its firing: it failed 3 times");
    const [info] = w.apps.list().filter((a) => a.id === "flaky");
    expect(info!.missed).toEqual([
      {
        id: "b1",
        fn: "boom",
        due: START + MIN,
        at: expect.any(Number),
        tries: 3,
        error: expect.stringContaining("not today"),
        parked: true,
      },
    ]);
    expect(info!.lastRun!.note).toContain("missed its firing");
    expect(w.logs.some((l) => l.includes("app flaky: boom (schedule b1) missed its firing"))).toBe(
      true,
    );
    // Kept across a restart, still parked.
    const w2 = await w.restart();
    expect(w2.apps.list().find((a) => a.id === "flaky")!.missed).toHaveLength(1);
    // Fixed (here: the data), then changed through the model: it fires again, and goes.
    await w2.apps.call("flaky", "setfail", { fail: false });
    expect((await w2.apps.edit("flaky", { description: "Fixed." })).ok).toBe(true);
    await w2.settle();
    expect(w2.apps.get("flaky")!.store.seen).toEqual([{ late: true, retry: false }]);
    expect(w2.apps.list().find((a) => a.id === "flaky")!.missed).toEqual([]);
    expect(w2.data.schedules.list("app:flaky")).toEqual([]);
    await w2.stop();
  });

  test("no tight self-rescheduling: a past time runs once a second; 60 scheduled runs a minute, the rest wait; actions are not limited", async () => {
    // Honestly slow by design: over 60 scheduled runs, each a sandbox run (about 1 s on an idle
    // machine); bun's default 5 s is too close for a loaded CI runner.
    const loop = {
      manifestVersion: 1,
      id: "loop",
      title: "Loop",
      description: "Schedules itself as fast as it can, and many at once.",
      state: { ticks: 0 },
      actions: {
        start: {
          description: "Start.",
          code: 'await tools.schedule.once(0, "tick", {}, { id: "t" });',
        },
        burst: {
          description: "Many at once.",
          code: 'for (let i = 0; i < 40; i++) await tools.schedule.once("+5s", "noop", {});',
        },
        ping: { description: "Answers.", code: "return 'pong';" },
      },
      functions: {
        tick: {
          code: [
            'await tools.store.set("/ticks", (await tools.store.get("/ticks")) + 1);',
            'if ((await tools.store.get("/ticks")) < 10) await tools.schedule.once(0, "tick", {}, { id: "t" });',
          ].join("\n"),
        },
        noop: { code: "return 1;" },
      },
    };
    const w = world();
    const kept = await w.apps.keep(loop);
    expect(kept.ok).toBe(true);
    await w.apps.call("loop", "start", {});
    await w.advance(9_000);
    // Before #55: about 110 runs a second.
    expect(w.apps.get("loop")!.store.ticks).toBe(9);
    await w.advance(1_000);
    expect(w.apps.get("loop")!.store.ticks).toBe(10);
    // Three bursts of 40: 120 due at once; with the 10 ticks, 60 run this minute, the rest wait.
    for (let i = 0; i < 3; i++) await w.apps.call("loop", "burst", {});
    await w.advance(20_000);
    expect(w.data.schedules.list("app:loop")).toHaveLength(70);
    // One line in its run log (the last 20 runs; the noops that ran since are after it) and the hub's.
    expect(w.logs.filter((l) => l.startsWith("app loop: more than 60"))).toEqual([
      "app loop: more than 60 scheduled runs within a minute: the next ones wait (none are dropped)",
    ]);
    // Actions are not limited.
    expect(await w.apps.call("loop", "ping", {})).toMatchObject({ ok: true, result: "pong" });
    await w.advance(3 * MIN);
    expect(w.data.schedules.list("app:loop")).toEqual([]);
    expect(w.logs.filter((l) => l.startsWith("app loop: more than 60"))).toHaveLength(1);
    expect(w.apps.runs("loop").filter((r) => r.fn === "noop")).toHaveLength(20);
    await w.stop();
  }, 20_000);

  test("an error outside the sandbox in an event or a fire run is recorded in the run log and logged", async () => {
    let fail = false;
    const w = world(undefined, undefined, {
      runner: rigged((i) => (fail && i.ctx.via !== "action" ? "throw" : undefined)),
    });
    expect((await w.apps.keep(remindersApp())).ok).toBe(true);
    await w.apps.call("reminders", "add", { text: "Trash", at: "+1m" });
    await w.advance(MIN);
    expect(w.hub.has("reminders.due.r1")).toBe(true);
    fail = true;
    choose(w.device, "reminders.due.r1", "done");
    await w.settle();
    const last = w.apps.runs("reminders").at(-1)!;
    expect(last).toMatchObject({ fn: "answer", via: "event", ok: false });
    expect(last.error!.message).toBe("the hub failed running it: the sandbox fell over");
    expect(w.logs).toContain(
      "app reminders: answer (event) failed: the hub failed running it: the sandbox fell over",
    );
    // A fire run: recorded, and tried again (not lost).
    await w.apps.call("reminders", "add", { text: "Water", at: "+1m" });
    await w.advance(MIN);
    expect(w.apps.runs("reminders").at(-1)).toMatchObject({
      fn: "fire",
      via: "schedule",
      ok: false,
    });
    fail = false;
    await w.advance(30_000);
    expect(w.hub.has("reminders.due.r2")).toBe(true);
    await w.stop();
  });

  test("a data dir from before #55 (every app's schedules in one schedules.json) comes up with every reminder", async () => {
    // Built the way an older hub left it: kept apps, stores, and one schedules.json.
    const w = world();
    expect((await w.apps.keep(remindersApp())).ok).toBe(true);
    expect((await w.apps.keep(lampApp())).ok).toBe(true);
    await w.apps.call("reminders", "add", { text: "Trash", at: "19:00", repeat: "daily" });
    await w.apps.call("reminders", "add", { text: "Call home", at: "+90m" });
    await w.apps.call("reminders", "add", { text: "Dentist", at: "2026-12-09T08:30" });
    const before = w.data.schedules.list();
    await w.stop();
    // Entries as the old format had them (no firing state yet).
    expect(before.every((e) => !e.attempt && !e.missed && !e.parked)).toBe(true);
    const entries = before;
    rmSync(join(w.dir, "schedules"), { recursive: true });
    writeFileSync(
      join(w.dir, "schedules.json"),
      JSON.stringify({ version: 1, entries }, null, 2) + "\n",
    );

    const w2 = world(w.dir, w.clock);
    await w2.settle();
    expect(w2.data.schedules.list()).toEqual(before);
    expect(readdirSync(join(w.dir, "schedules")).sort()).toEqual([
      "app.lamp.json",
      "app.reminders.json",
    ]);
    expect(readdirSync(w.dir).filter((f) => f.startsWith("schedules.json"))).toEqual([
      expect.stringMatching(/^schedules\.json\.migrated-/),
    ]);
    expect(w2.logs.some((l) => l.includes("moved 5 entries of 2 apps from schedules.json"))).toBe(
      true,
    );
    // And they fire.
    await w2.advance(60 * MIN);
    expect(w2.hub.has("reminders.due.r1")).toBe(true);
    await w2.advance(30 * MIN);
    expect(w2.hub.has("reminders.due.r2")).toBe(true);
    await w2.stop();
  });
});

describe("validation is independent of the app's live data", () => {
  /** A user's app whose remove refuses an id it does not have (its sample is r1, made by add). */
  function strictApp() {
    const app = remindersApp();
    app.id = "chores";
    app.actions.remove.code = [
      `const items = await tools.store.get("/items");`,
      `if (!items.some((i) => i.id === params.id)) throw new Error("there is no item " + JSON.stringify(params.id));`,
      `await tools.store.set("/items", items.filter((i) => i.id !== params.id));`,
      `await tools.schedule.cancel(params.id);`,
      `await tools.screen.dismiss(params.id);`,
    ].join("\n");
    return app;
  }

  /** Kept with r1 removed, r2 due on the screen and r3 scheduled: nothing like the samples' draft. */
  async function lived() {
    const w = world();
    expect((await w.apps.keep(strictApp())).ok).toBe(true);
    for (const at of ["18:10", "18:20", "21:00"])
      expect((await w.apps.call("chores", "add", { text: "Chore", at })).ok).toBe(true);
    expect((await w.apps.call("chores", "remove", { id: "r1" })).ok).toBe(true);
    await w.advance(25 * MIN);
    expect(w.hub.ids()).toEqual(["chores.due.r2"]);
    return w;
  }

  const snapshot = (w: ReturnType<typeof world>) => ({
    store: structuredClone(w.apps.get("chores")!.store),
    onDisk: w.data.stores.get("chores"),
    schedules: structuredClone(w.data.schedules.list("app:chores")),
    screen: w.hub.ids(),
  });

  test("app_edit validates as for a new app, then keeps the store, schedules and screen", async () => {
    const w = await lived();
    const before = snapshot(w);
    expect((await w.apps.validate(strictApp())).ok).toBe(true);
    const edited = await w.apps.edit("chores", { title: "Chores" });
    expect(edited.ok && edited.version).toBe(2);
    expect(snapshot(w)).toEqual(before);
    // A key the new version's state adds is added; the rest stays.
    const more = await w.apps.edit("chores", { state: { tags: [] } });
    expect(more.ok).toBe(true);
    expect(w.apps.get("chores")!.store).toEqual({ ...before.store, tags: [] });
    await w.stop();
  });

  test("a restart with live data leaves a healthy app running, and a broken one is repaired over its data", async () => {
    let w = await lived();
    const before = snapshot(w);
    w = await w.restart();
    expect(w.apps.list()[0]).toMatchObject({ id: "chores", state: "running" });
    expect(w.logs.filter((l) => l.includes("does not check"))).toEqual([]);
    expect(snapshot(w)).toEqual(before);
    await w.stop();

    // Broken by a rule a hub upgrade tightened; the repair is validated from the manifest alone.
    const file = join(w.dir, "apps", "chores", "1.json");
    const v1 = JSON.parse(readFileSync(file, "utf8"));
    v1.widgets.due.elements.widget.props.status = "shouting";
    writeFileSync(file, JSON.stringify(v1));
    w = world(w.dir, w.clock);
    expect(w.apps.list()[0]).toMatchObject({ id: "chores", state: "broken" });
    const fixed = await w.apps.edit("chores", {
      widgets: { due: { elements: { widget: { props: { status: "needs-you" } } } } },
    });
    expect(fixed.ok).toBe(true);
    expect(w.apps.list()[0]).toMatchObject({ state: "running", version: 2 });
    expect(w.apps.get("chores")!.store).toEqual(before.store);
    expect(w.data.schedules.list("app:chores")).toEqual(before.schedules);
    await w.stop();
  });
});

describe("a countdown known only at run time (#96)", () => {
  test("the pomodoro: the device gets the times and ticks; one schedule for the end, none per minute", async () => {
    const w = world();
    expect((await w.apps.keep(POMODORO_EXAMPLE)).ok).toBe(true);
    await w.apps.call("pomodoro", "start", {});
    await w.settle();
    const end = new Date(START + 25 * MIN).toISOString();
    expect(drawn(w.device, "pomodoro.timer.main")).toEqual({
      left: { text: { $countdown: end } },
      name: { text: "Focus" },
      bar: { value: { $progress: new Date(START).toISOString(), to: end, remaining: true } },
    });
    expect(w.data.schedules.list("app:pomodoro").map((s) => s.id)).toEqual(["timer"]);
    const defines = () => w.device.received.filter((m) => m.t === "define" || m.t === "patch");
    const before = defines().length;
    await w.advance(24 * MIN);
    expect(defines().length).toBe(before);

    // At the end it asks; Go starts a five-minute break the same way.
    await w.advance(MIN);
    expect(w.hub.ids()).toEqual(["pomodoro.ask.main"]);
    choose(w.device, "pomodoro.ask.main", "go");
    await w.settle();
    const breakEnd = new Date(START + 25 * MIN + 5 * MIN).toISOString();
    expect(drawn(w.device, "pomodoro.timer.main")?.name).toEqual({ text: "Break" });
    expect(drawn(w.device, "pomodoro.timer.main")?.left).toEqual({
      text: { $countdown: breakEnd },
    });

    // Stop (#96 review): the timer goes, its schedule with it, nothing asks later.
    await w.advance(ANSWERED_MS); // the answered ask's got-it
    await w.apps.call("pomodoro", "stop", {});
    await w.settle();
    expect(w.hub.ids()).toEqual([]);
    expect(w.data.schedules.list("app:pomodoro")).toEqual([]);
    await w.advance(10 * MIN);
    expect(w.hub.ids()).toEqual([]);
    await w.stop();
  });
});
