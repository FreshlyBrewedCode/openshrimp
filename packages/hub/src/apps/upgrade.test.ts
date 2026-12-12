import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openData } from "../data.ts";
import { Hub } from "../hub.ts";
import { FakeDevice, hello, ManualClock } from "../test-kit.ts";
import { installBuiltins } from "./builtins.ts";
import { AppRuntime } from "./runtime.ts";

// The upgrade to catalog version 2 on a real data dir: `fixtures/main-data` was written by the
// hub on `main` before the Headline epic (catalog version 1): Reminders release 2 with four items
// (r1 done, its done card showing; r2 due, its card showing; r3 repeating; r4 next week) and a
// kept user app, countdown, whose template is version 1 and whose card is on screen. The
// script that wrote it is in the PR of #67; the files are as that build left them.

const FIXTURE = join(import.meta.dir, "fixtures/main-data");
// The fixture was written at Monday 2026-12-07 18:25 in Berlin; the hub restarts a minute later.
const RESTART = Date.UTC(2026, 11, 7, 17, 26);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function restartOnMainsData() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-upgrade-"));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  const clock = new ManualClock(RESTART);
  const logs: string[] = [];
  const log = (l: string) => logs.push(l);
  const hub = new Hub({ dev: true, clock, log });
  const data = openData(dir, { clock, log, timeZone: "Europe/Berlin" });
  const apps = new AppRuntime({ hub, data, clock, log, builtins: ["reminders"] });
  apps.start();
  data.schedules.start();
  await installBuiltins(apps, log);
  for (let i = 0; i < 5; i++) {
    clock.advance(0);
    await data.schedules.idle();
    await apps.idle();
  }
  const device = new FakeDevice(hub);
  device.send(hello());
  return {
    hub,
    data,
    apps,
    logs,
    device,
    async stop() {
      await data.schedules.stop();
      await apps.stop();
      hub.close();
    },
  };
}

describe("a data dir written by main's build (catalog version 1)", () => {
  test("Reminders upgrades in place: items, schedules and the cards on screen survive, in version 2", async () => {
    const w = await restartOnMainsData();
    expect(w.logs).toContain("app reminders: built-in release 3 installed over release 2");
    const app = w.apps.get("reminders")!;
    expect(app.version).toBe(2);
    const items = app.store.items as { id: string; text: string }[];
    expect(items.map((i) => `${i.id} ${i.text}`)).toEqual([
      "r2 Water the plants",
      "r3 Standup",
      "r4 Dentist",
    ]);
    expect(
      w.data.schedules
        .list("app:reminders")
        .map((s) => s.id)
        .sort(),
    ).toEqual(["r1.clear", "r3", "r4"]);
    // The two cards are back, drawn from release 3's templates.
    for (const id of ["reminders.due.r2", "reminders.done.r1"]) {
      const spec = w.hub.get(id)!.spec;
      expect(spec.schemaVersion).toBe(2);
      expect(spec.elements.widget!.props).toMatchObject({ kind: "reminder" });
    }
    expect(w.hub.get("reminders.done.r1")!.spec.elements.widget!.props).toMatchObject({
      status: "notice",
      mark: "check",
    });
    // The device gets them as version-2 defines.
    const defines = w.device.of("define").map((d) => d.id);
    expect(defines).toEqual(expect.arrayContaining(["reminders.due.r2", "reminders.done.r1"]));
    await w.stop();
  });

  test("a kept version-1 app is broken, with errors a model can fix through app_edit; the hub runs on", async () => {
    const w = await restartOnMainsData();
    const info = w.apps.list().find((a) => a.id === "countdown")!;
    expect(info.state).toBe("broken");
    expect(info.errors!.join("\n")).toContain("schemaVersion is 1");
    // Its card is not on screen, its store and schedule wait.
    expect(w.hub.has("countdown.card.main")).toBe(false);
    expect(w.data.stores.get("countdown")).toMatchObject({ label: "Weekend" });
    // Reminders runs next to it.
    expect(w.apps.list().find((a) => a.id === "reminders")!.state).toBe("running");

    // The fix a model makes from the errors: the template in version 2.
    const fixed = await w.apps.edit("countdown", {
      widgets: {
        card: {
          schemaVersion: 2,
          root: "widget",
          elements: {
            widget: {
              type: "Widget",
              props: { status: "calm", kind: "timer" },
              children: ["value", "label"],
            },
            value: { type: "Value", props: { text: { $state: "/when" } } },
            label: { type: "Label", props: { text: { $state: "/label" } } },
          },
        },
      },
    });
    expect(fixed.ok).toBe(true);
    expect(w.apps.list().find((a) => a.id === "countdown")!.state).toBe("running");
    expect(w.data.stores.get("countdown")).toMatchObject({ label: "Weekend" });
    await w.stop();
  });
});
