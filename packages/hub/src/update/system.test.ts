import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOARD_C6,
  firmwareFiles,
  readManifest,
  type SystemUpdateEvent,
} from "@openshrimp/protocol";
import { MemorySecretStore } from "../secrets/memory.ts";
import { ManualClock } from "../test-kit.ts";
import type { HubVersion } from "../version.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import type { InstallResult } from "./install.ts";
import { LAUNCH_FILE, writeHealthMark } from "./install-root.ts";
import { saveSettings, STATE_DIR, STATE_FILE, StateFile } from "./settings.ts";
import { promoteFirmware } from "./stage.ts";
import {
  hubRig,
  settle,
  shrimp,
  trustAll,
  waitFor,
  type HubRig,
  type Shrimp,
} from "./system-kit.ts";
import { nextLocalDay, PROOF_POLL_MS, RETRY_MS } from "./system.ts";

// The system update's rules (#237), without the launcher: the install is a stand-in (its own
// steps are install.test.ts's and the e2e's), the shrimps run the fake receiver against a real
// hub core, and a "restart" is a new hub on the same dirs. The whole way under the launcher is
// system-e2e.test.ts.

const N = { version: "0.4.0-pre.1", order: 1 };
const N1 = { version: "0.4.0-pre.2", order: 2 };
const N2 = { version: "0.4.0-pre.3", order: 3 };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-sys-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const release = (v: { version: string; order: number }): HubVersion => ({ ...v, kind: "release" });

function world(shrimps: Shrimp[], o: { automatic?: boolean } = {}) {
  const key = fixtureKey();
  const keys = { stable: [], prerelease: [key.public] };
  const github = new FakeGitHub();
  const files: Record<string, Record<string, Uint8Array>> = {};
  const publish = (v: { version: string; order: number }) => {
    files[v.version] = makeRelease({ ...v, key });
    github.add({ version: v.version, prerelease: true, files: files[v.version]! });
  };
  const sha = (version: string) => {
    const m = readManifest(files[version]![firmwareFiles(BOARD_C6).manifest]!);
    if (!m.ok) throw new Error("manifest");
    return Buffer.from(m.manifest.sha256).toString("hex");
  };
  publish(N);
  publish(N1);
  for (const s of shrimps) {
    s.rx.running = { order: N.order, sha256: sha(N.version) };
    s.rx.runningRelease = N.version;
  }
  const root = temp("root");
  const dirs = { config: temp("config"), data: temp("data"), state: temp("state") };
  saveSettings(dirs.config, { channel: "prerelease", ...(o.automatic ? { automatic: true } : {}) });
  const clock = new ManualClock(Date.now());
  const store = new MemorySecretStore();
  const log: string[] = [];
  const events: SystemUpdateEvent[] = [];
  const installs: string[] = [];
  const restarted: string[] = [];
  let installer: (v: string) => Promise<InstallResult> = async (v) => ({
    ok: true,
    version: v,
    from: null,
    trial: true,
    removed: [],
  });
  const start = async (version: HubVersion, o2: { root?: string | null } = {}) => {
    const r: HubRig = await hubRig({
      version,
      dirs,
      root: o2.root === undefined ? root : o2.root,
      clock,
      shrimps,
      store,
      github,
      keys,
      install: async (ix) => {
        installs.push(ix.version);
        return installer(ix.version);
      },
      restart: () => restarted.push(version.version),
      log,
      events,
    });
    cleanups.push(() => r.stop());
    for (const s of shrimps) s.connect(r.hub);
    return r;
  };
  const stateFile = join(dirs.state, STATE_DIR, STATE_FILE);
  return {
    github,
    publish,
    sha,
    root,
    dirs,
    clock,
    log,
    events,
    installs,
    restarted,
    start,
    stateFile,
    setInstaller: (f: typeof installer) => {
      installer = f;
    },
    /** Edits the system update's part of state.json (what a crash at that point left). */
    editRun: (f: (run: Record<string, unknown>) => void) => {
      const j = JSON.parse(readFileSync(stateFile, "utf8")) as {
        system: { run: Record<string, unknown> };
      };
      f(j.system.run);
      writeFileSync(stateFile, JSON.stringify(j));
    },
  };
}

const steps = (r: HubRig) => r.system.state().run?.shrimps.map((s) => `${s.name} ${s.step}`) ?? [];

describe("the shrimps, one at a time", () => {
  test("away or below the power rule: it waits at the back, the others go on, and it is offered again when it can", async () => {
    const low = shrimp("low", { usb: false, battery: 30 });
    const away = shrimp("away");
    const fine = shrimp("fine");
    const w = world([low, away, fine]);
    // The hub runs N+1 already (installed by hand): the run is the shrimps' only.
    const hub = await w.start(release(N1));
    await trustAll(hub, [low, away, fine]);
    away.off = true;
    away.drop();
    const yes = hub.system.approve({ version: N1.version, by: "owner", who: "test" });
    expect(yes.ok).toBe(true);
    await waitFor(() => hub.system.state().run?.phase === "waiting", "waiting");
    expect(w.installs).toEqual([]);
    expect(hub.system.state().run?.hub).toBe("skipped");
    expect(steps(hub)).toEqual(["low waiting", "away waiting", "fine updated"]);
    expect(hub.system.state().run?.shrimps[0]?.text).toBe(
      "below its power rule: it starts on USB power or above 50 %",
    );
    expect(hub.system.state().run?.text).toBe(
      `The update to ${N1.version} waits for low (below its power rule), away (away).`,
    );
    expect(fine.image).toBe(w.sha(N1.version));
    // Plugged in: offered again at the next retry.
    low.rx.usb = true;
    w.clock.advance(RETRY_MS);
    await waitFor(() => steps(hub)[0] === "low updated", "low updated");
    expect(hub.system.state().run?.phase).toBe("waiting");
    expect(low.image).toBe(w.sha(N1.version));
    // Back on: offered when it signs in.
    away.off = false;
    away.connect(hub.hub);
    await waitFor(() => hub.system.state().run?.phase === "done", "done");
    expect(steps(hub)).toEqual(["low updated", "away updated", "fine updated"]);
    expect(away.image).toBe(w.sha(N1.version));
  }, 30_000);

  test("a shrimp that does not trust the hub's key is not updated, in words; the others are", async () => {
    const wary = shrimp("wary");
    const fine = shrimp("fine");
    const w = world([wary, fine]);
    const hub = await w.start(release(N1));
    await trustAll(hub, [fine]);
    hub.system.approve({ version: N1.version, by: "owner", who: "test" });
    await waitFor(() => hub.system.state().run?.phase === "done", "done");
    expect(steps(hub)).toEqual(["wary failed", "fine updated"]);
    expect(hub.system.state().run?.shrimps[0]?.text).toContain(
      "openshrimp device trust-firmware wary",
    );
    expect(hub.system.state().run?.text).toContain("wary was not updated:");
  });
});

describe("one run at a time", () => {
  test("a second Yes while one runs is refused; a newer release replaces a run that only waits", async () => {
    const away = shrimp("away");
    away.off = true;
    const w = world([away]);
    let release1: () => void = () => {};
    w.setInstaller(
      (v) =>
        new Promise((resolve) => {
          release1 = () =>
            resolve({ ok: true, version: v, from: N.version, trial: true, removed: [] });
        }),
    );
    const hub = await w.start(release(N));
    await hub.checks.check("test");
    expect(hub.system.approve({ version: N1.version, by: "owner", who: "a" }).ok).toBe(true);
    // During the hub's step, from anyone (automatic updates included).
    const second = hub.system.approve({ version: N1.version, by: "automatic", who: "b" });
    expect(second).toMatchObject({ ok: false, code: "refused" });
    expect(second.ok ? "" : second.text).toContain("runs already");
    expect(hub.system.cancel("c")).toMatchObject({ ok: false, code: "refused" });
    await waitFor(() => w.installs.length === 1, "the install");
    release1();
    await waitFor(() => w.restarted.length === 1, "the restart");
    await hub.stop();

    // N+1 runs and proved itself; the one shrimp is away: the run waits.
    writeHealthMark(w.root, N1.version, Date.now());
    const hub1 = await w.start(release(N1));
    await waitFor(() => hub1.system.state().run?.phase === "waiting", "waiting");
    expect(hub1.system.approve({ version: N1.version, by: "owner", who: "d" })).toMatchObject({
      ok: false,
      code: "refused",
    });
    // A newer release: its Yes replaces the waiting run.
    w.publish(N2);
    w.clock.advance(60_000);
    await hub1.checks.check("test");
    expect(hub1.system.state().question?.version).toBe(N2.version);
    w.setInstaller(async (v) => ({
      ok: true,
      version: v,
      from: N1.version,
      trial: true,
      removed: [],
    }));
    expect(hub1.system.approve({ version: N2.version, by: "owner", who: "e" }).ok).toBe(true);
    expect(
      w.events.filter((e) => e.step === "ended").map((e) => (e as { phase: string }).phase),
    ).toEqual(["replaced"]);
    await waitFor(() => w.restarted.length === 2, "the second restart");
    expect(w.installs).toEqual([N1.version, N2.version]);
  });
});

describe("only a release install updates itself", () => {
  for (const kind of ["checkout", "nix", "unknown"] as const)
    test(`a ${kind} hub: refused in words, no question, automatic updates run nothing`, async () => {
      const desk = shrimp("desk");
      const w = world([desk], { automatic: true });
      const hub = await w.start(
        { version: "0.4.0-pre.1+3.abc1234-dev", order: 0, kind },
        { root: null },
      );
      await hub.checks.check("test");
      const s = hub.system.state();
      expect(s.can.ok).toBe(false);
      expect(s.question).toBeNull();
      expect(hub.checks.state().installs).toBe(false);
      const r = hub.system.approve({ version: N1.version, by: "owner", who: "t" });
      expect(r).toMatchObject({ ok: false, code: "unavailable" });
      expect(r.ok ? "" : r.text).toContain("update it your way");
      hub.system.afterDailyCheck();
      hub.system.afterDailyCheck();
      expect(hub.system.state().run).toBeNull();
      expect(
        w.log.filter((l) => l.includes("automatic updates are on, but nothing runs")),
      ).toHaveLength(1);
      expect(desk.offers).toEqual([]);
      expect(w.installs).toEqual([]);
    });

  test("a release not under its launcher: refused too", async () => {
    const w = world([]);
    const hub = await w.start(release(N), { root: null });
    await hub.checks.check("test");
    expect(hub.system.approve({ version: N1.version, by: "owner", who: "t" })).toMatchObject({
      ok: false,
      code: "unavailable",
    });
  });
});

describe("a restart at every step resumes the run or ends it in words", () => {
  /** A run that reached the hub's restart (N → N+1), its state written; the hub stopped. */
  async function toRestart(shrimps: Shrimp[]) {
    const w = world(shrimps);
    const hub = await w.start(release(N));
    await trustAll(hub, shrimps);
    await hub.checks.check("test");
    hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => w.restarted.length === 1, "the restart");
    await hub.stop();
    return w;
  }

  test("before the switch (the old hub again): failed, nothing changed, the staged firmware gone", async () => {
    const w = await toRestart([]);
    w.editRun((r) => {
      r.phase = "hub";
      r.hub = "installing";
    });
    const hub = await w.start(release(N));
    expect(hub.system.state().run).toMatchObject({
      phase: "failed",
      text: `The hub stopped while it installed ${N1.version}, before it switched: nothing changed. Start the update again.`,
    });
  });

  test("after the switch, before the proof: on trial; no shrimp is touched until the health mark", async () => {
    const desk = shrimp("desk");
    const w = await toRestart([desk]);
    // Cut short after the switch but before "restarting" was written: the new release runs.
    w.editRun((r) => {
      r.phase = "hub";
    });
    const hub = await w.start(release(N1));
    expect(hub.system.state().run).toMatchObject({ phase: "restarting", hub: "on-trial" });
    w.clock.advance(PROOF_POLL_MS * 3);
    await settle();
    expect(hub.system.state().run?.phase).toBe("restarting");
    expect(desk.offers).toEqual([]);
    writeHealthMark(w.root, N1.version, Date.now());
    w.clock.advance(PROOF_POLL_MS);
    await waitFor(() => hub.system.state().run?.phase === "done", "done");
    expect(desk.image).toBe(w.sha(N1.version));
  });

  test("the old hub again after the restart: the launcher went back, no shrimp touched", async () => {
    const desk = shrimp("desk");
    const w = await toRestart([desk]);
    writeFileSync(
      join(w.root, LAUNCH_FILE),
      JSON.stringify({
        v: 1,
        writtenBy: "launcher",
        outcome: "went-back",
        version: N1.version,
        from: N.version,
        why: "no-health",
        at: 1,
      }),
    );
    const hub = await w.start(release(N));
    expect(hub.system.state().run).toMatchObject({
      phase: "went-back",
      text: `Went back from ${N1.version} to ${N.version}: it was not healthy within 5 minutes. No shrimp was touched.`,
    });
    expect(desk.offers).toEqual([]);
  });

  test("the old hub again, no word from the launcher: went back all the same, in plain words", async () => {
    const w = await toRestart([]);
    const hub = await w.start(release(N));
    expect(hub.system.state().run?.text).toBe(
      `The hub runs ${N.version} again, not ${N1.version}. No shrimp was touched.`,
    );
  });

  test("another hub altogether: the run ends", async () => {
    const w = await toRestart([]);
    const hub = await w.start(release(N2));
    expect(hub.system.state().run?.phase).toBe("failed");
    expect(hub.system.state().run?.text).toContain("neither");
  });

  test("mid-shrimp: the shrimp is offered again; waiting: it goes on waiting; after it ends: nothing", async () => {
    const desk = shrimp("desk");
    const hall = shrimp("hall");
    const w = await toRestart([desk, hall]);
    // The new hub proved itself, took the firmware, and restarted while desk's update ran.
    writeHealthMark(w.root, N1.version, Date.now());
    promoteFirmware(join(w.dirs.data, "firmware"), N1.version);
    w.editRun((r) => {
      r.phase = "shrimps";
      r.hub = "updated";
      const d = (r.shrimps as Record<string, unknown>[])[0]!;
      d.step = "updating";
      d.update = 7;
    });
    hall.off = true;
    const again = await w.start(release(N1));
    await waitFor(() => again.system.state().run?.phase === "waiting", "waiting for hall");
    expect(steps(again)).toEqual(["desk updated", "hall waiting"]);
    expect(desk.image).toBe(w.sha(N1.version));
    await again.stop();
    // Waiting, then a restart: it waits on, and goes on when hall is back.
    const third = await w.start(release(N1));
    expect(third.system.state().run?.phase).toBe("waiting");
    hall.off = false;
    hall.connect(third.hub);
    await waitFor(() => third.system.state().run?.phase === "done", "done");
    expect(hall.image).toBe(w.sha(N1.version));
    await third.stop();
    const ended = readFileSync(w.stateFile, "utf8");
    const fourth = await w.start(release(N1));
    await settle();
    expect(readFileSync(w.stateFile, "utf8")).toBe(ended);
    expect(fourth.system.state().run?.phase).toBe("done");
    expect(desk.offers).toHaveLength(1);
  }, 30_000);

  test("the shrimps' turn, but the hub runs the old release again: the run ends", async () => {
    const w = await toRestart([]);
    w.editRun((r) => {
      r.phase = "waiting";
    });
    const hub = await w.start(release(N));
    expect(hub.system.state().run?.phase).toBe("failed");
    expect(hub.system.state().run?.text).toContain(`The hub runs ${N.version} now`);
  });
});

describe("its part of updates/state.json", () => {
  test("a version field; what does not read is no run, said once; the release before keeps it", async () => {
    const w = world([]);
    const hub = await w.start(release(N));
    await hub.checks.check("test");
    hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => w.restarted.length === 1, "the restart");
    await hub.stop();
    const written = JSON.parse(readFileSync(w.stateFile, "utf8")) as Record<string, unknown>;
    expect(written.v).toBe(1);
    expect((written.system as { v: number }).v).toBe(1);
    // The release before (it knows no `system`): reads its own fields, and keeps this one.
    const before = new StateFile(w.dirs.state);
    expect(before.state.seen.prerelease?.version).toBe(N1.version);
    before.save({ ...before.state, last: null });
    expect(JSON.parse(readFileSync(w.stateFile, "utf8")).system).toEqual(written.system);

    for (const garbage of ["nonsense", { v: 1, run: { phase: "hub" } }, { v: 0 }, [1, 2]]) {
      writeFileSync(w.stateFile, JSON.stringify({ ...written, system: garbage }));
      w.log.length = 0;
      const h = await w.start(release(N1));
      h.system.state();
      h.system.state();
      expect(h.system.state().run).toBeNull();
      expect(w.log.filter((l) => l.includes("did not read; no run is resumed"))).toHaveLength(1);
      await h.stop();
    }
  });
});

describe("Later, cancel", () => {
  test("Later holds the question until the next local midnight; automatic updates wait too", async () => {
    const w = world([], { automatic: true });
    const hub = await w.start(release(N));
    await hub.checks.check("test");
    expect(hub.system.later({ version: N2.version, who: "t" })).toMatchObject({
      ok: false,
      code: "conflict",
    });
    const r = hub.system.later({ version: N1.version, who: "t" });
    expect(r).toMatchObject({ ok: true, until: nextLocalDay(w.clock.now()) });
    expect(hub.system.state().question).toBeNull();
    hub.system.afterDailyCheck();
    expect(hub.system.state().run).toBeNull();
    // Tomorrow: asked again, and automatic updates run.
    w.clock.t = nextLocalDay(w.clock.now()) + 1;
    expect(hub.system.state().question?.version).toBe(N1.version);
    hub.system.afterDailyCheck();
    expect(hub.system.state().run).toMatchObject({ by: "automatic", version: N1.version });
    await waitFor(() => w.restarted.length === 1, "the restart");
    expect(hub.system.later({ version: N1.version, who: "t" })).toMatchObject({ ok: false });
  });

  test("cancel: the shrimps not started stay as they are", async () => {
    const away = shrimp("away");
    away.off = true;
    const w = world([away]);
    const hub = await w.start(release(N1));
    expect(hub.system.cancel("t")).toMatchObject({ ok: false, text: "No update runs." });
    hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => hub.system.state().run?.phase === "waiting", "waiting");
    const r = hub.system.cancel("t");
    expect(r.ok).toBe(true);
    expect(hub.system.state().run).toMatchObject({ phase: "cancelled" });
    expect(steps(hub)).toEqual(["away not-started"]);
    away.off = false;
    away.connect(hub.hub);
    await settle();
    expect(away.offers).toEqual([]);
  });
});
