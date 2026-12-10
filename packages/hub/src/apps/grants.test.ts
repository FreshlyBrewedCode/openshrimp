import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppGrant } from "@openshrimp/schema";
import { openData } from "../data.ts";
import { Hub } from "../hub.ts";
import { ManualClock } from "../test-kit.ts";
import { AppRuntime, grantWords } from "./runtime.ts";
import { countdownApp } from "./test-apps.ts";

// Grants at keep (wave 1): screen, store and schedule are approved automatically; anything else
// waits for `openshrimp app approve`. No other grant exists yet, so the tests narrow the
// automatic set to see the waiting path.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world(autoApprove?: AppGrant[], dir = mkdtempSync(join(tmpdir(), "openshrimp-grants-"))) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const clock = new ManualClock(Date.UTC(2026, 11, 7, 17, 0));
  const hub = new Hub({ dev: true, clock });
  const data = openData(dir, { clock, timeZone: "Europe/Berlin" });
  const apps = new AppRuntime({ hub, data, clock, ...(autoApprove ? { autoApprove } : {}) });
  apps.start();
  data.schedules.start();
  return {
    dir,
    hub,
    data,
    apps,
    async stop() {
      await data.schedules.stop();
      await apps.stop();
      hub.close();
    },
  };
}

describe("grants at keep", () => {
  test("screen, store and schedule are approved on keep: the app runs", async () => {
    const w = world();
    const kept = await w.apps.keep(countdownApp());
    expect(kept).toMatchObject({ ok: true, grants: ["screen", "store", "schedule"], pending: [] });
    expect(await w.apps.call("countdown", "set", { to: "+2h", label: "Tea" })).toMatchObject({
      ok: true,
    });
    expect(w.hub.ids()).toEqual(["countdown.card.main"]);
  });

  test("a grant outside the automatic set waits for approval; then the app runs, across restarts", async () => {
    let w = world(["store"]);
    const kept = await w.apps.keep(countdownApp());
    expect(kept).toMatchObject({ ok: true, pending: ["screen", "schedule"] });
    expect(w.apps.list()[0]).toMatchObject({ id: "countdown", pending: ["screen", "schedule"] });
    const refused = await w.apps.call("countdown", "set", { to: "+2h", label: "Tea" });
    expect(!refused.ok && refused.error).toBe(
      'The app "countdown" waits for the user to approve what it may do (screen, schedule): openshrimp app approve countdown.',
    );

    // Still waiting after a restart; approved, it runs; approval survives the next restart.
    await w.stop();
    w = world(["store"], w.dir);
    expect(w.apps.list()[0]!.pending).toEqual(["screen", "schedule"]);
    expect(await w.apps.approve("countdown")).toEqual({
      ok: true,
      grants: ["screen", "store", "schedule"],
    });
    expect(w.apps.list()[0]!.pending).toEqual([]);
    expect(await w.apps.call("countdown", "set", { to: "+2h", label: "Tea" })).toMatchObject({
      ok: true,
    });
    await w.stop();
    w = world(["store"], w.dir);
    expect(w.apps.get("countdown")).toMatchObject({
      pending: [],
      approved: ["schedule", "screen", "store"],
    });
    expect(w.hub.ids()).toEqual(["countdown.card.main"]);

    // A new version with the same grants needs no new approval.
    const edited = await w.apps.edit("countdown", {
      actions: { clear: { code: 'await tools.call("over");\nreturn "cleared";' } },
    });
    expect(edited).toMatchObject({ ok: true, pending: [] });
  });

  test("grants in words, for the user", () => {
    expect(grantWords(["screen", "store", "schedule"])).toBe(
      "show its own widgets on the screen, keep its own small store of data and run its functions at times it sets",
    );
    expect(grantWords(["store"])).toBe("keep its own small store of data");
    expect(grantWords([])).toBe("nothing beyond running its own code when called");
  });
});

describe("tools.schedule.get and list", () => {
  test("see the app's schedules, including this run's own changes", async () => {
    const w = world();
    const app = {
      manifestVersion: 1,
      id: "peek",
      title: "Peek",
      description: "Looks at its schedules.",
      actions: {
        go: {
          description: "Schedule two and read them back.",
          code: [
            'await tools.schedule.at("19:00", "noop", { n: 1 }, { id: "a", repeat: "daily" });',
            'await tools.schedule.once("+30m", "noop", {}, { id: "b" });',
            'await tools.schedule.every("2h", "noop", {}, { id: "c" });',
            'await tools.schedule.cancel("c");',
            'return { a: await tools.schedule.get("a"), c: await tools.schedule.get("c"), all: (await tools.schedule.list()).map((s) => s.id) };',
          ].join("\n"),
        },
      },
      functions: { noop: { code: "return 1;" } },
    };
    expect(await w.apps.keep(app)).toMatchObject({ ok: true });
    const r = await w.apps.call("peek", "go", {});
    expect(r.ok && r.result).toEqual({
      a: {
        id: "a",
        fn: "noop",
        next: Date.UTC(2026, 11, 7, 18, 0),
        at: "19:00",
        repeat: "daily",
        params: { n: 1 },
      },
      c: null,
      all: ["b", "a"],
    });
  });
});
