import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOARD_C6,
  BOARD_S3,
  CHIP_C6,
  CHIP_S3,
  firmwareFiles,
  readManifest,
  type SystemUpdateEvent,
} from "@openshrimp/protocol";
import { MemorySecretStore } from "../secrets/memory.ts";
import { ManualClock } from "../test-kit.ts";
import type { HubVersion } from "../version.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import type { InstallResult } from "./install.ts";
import { LAUNCH_FILE, RELEASES, writeHealthMark } from "./install-root.ts";
import { saveSettings, STATE_DIR, STATE_FILE, StateFile } from "./settings.ts";
import { promoteFirmware, stagedDir } from "./stage.ts";
import {
  hubRig,
  settle,
  shrimp,
  trustAll,
  waitFor,
  type HubRig,
  type Shrimp,
} from "./system-kit.ts";
import { nextLocalDay, PROOF_LIMIT_MS, PROOF_POLL_MS, RETRY_MS, retryDelay } from "./system.ts";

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

function world(shrimps: Shrimp[], o: { automatic?: boolean; mixed?: boolean } = {}) {
  const key = fixtureKey();
  const keys = { stable: [], prerelease: [key.public] };
  const github = new FakeGitHub();
  const files: Record<string, Record<string, Uint8Array>> = {};
  const publish = (v: { version: string; order: number }) => {
    files[v.version] = makeRelease({
      ...v,
      key,
      ...(o.mixed && v !== N
        ? {
            images: [
              { chip: CHIP_C6, ...N },
              { chip: CHIP_S3, ...v },
            ],
          }
        : {}),
    });
    github.add({ version: v.version, prerelease: true, files: files[v.version]! });
  };
  const sha = (version: string, board: string = BOARD_C6) => {
    const m = readManifest(files[version]![firmwareFiles(board).manifest]!);
    if (!m.ok) throw new Error("manifest");
    return Buffer.from(m.manifest.sha256).toString("hex");
  };
  publish(N);
  publish(N1);
  for (const s of shrimps) {
    s.rx.running = {
      order: N.order,
      sha256: s.rx.board === BOARD_C6 ? sha(N.version) : "f".repeat(64),
    };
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
  const start = async (
    version: HubVersion,
    o2: { root?: string | null; keyRead?: Promise<void> } = {},
  ) => {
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
      ...(o2.keyRead ? { keyRead: o2.keyRead } : {}),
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
    files,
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
  test("a reused C6 image cannot suppress the S3 update at a newer order", async () => {
    const c6 = shrimp("first");
    const s3 = shrimp("second", { board: BOARD_S3, chip: CHIP_S3 });
    const w = world([c6, s3], { mixed: true });
    const hub = await w.start(release(N1));
    await trustAll(hub, [c6, s3]);
    await hub.system.approve({ version: N1.version, by: "owner", who: "test" });
    await waitFor(() => hub.system.state().run?.phase === "done", "both boards");
    expect(steps(hub)).toEqual(["first current", "second updated"]);
    expect(c6.offers).toHaveLength(0);
    expect(s3.offers).toHaveLength(1);
    expect(s3.image).toBe(w.sha(N1.version, BOARD_S3));
  });

  test("a refused C6 offer never tries the S3 image or prevents the S3 update", async () => {
    const c6 = shrimp("first");
    const s3 = shrimp("second", { board: BOARD_S3, chip: CHIP_S3 });
    const unknown = shrimp("third", { board: "unknown" });
    const w = world([c6, s3, unknown], { mixed: true });
    c6.rx.running = { order: 0, sha256: "a".repeat(64) };
    const hub = await w.start(release(N1));
    await trustAll(hub, [c6, s3, unknown]);
    // The device rejects an offer even if its hello claimed to be a C6.
    c6.rx.board = BOARD_S3;
    await hub.system.approve({ version: N1.version, by: "owner", who: "test" });
    await waitFor(() => hub.system.state().run?.phase === "done", "all boards");
    expect(steps(hub)).toEqual(["first failed", "second updated", "third skipped"]);
    expect(c6.offers).toHaveLength(1);
    expect(c6.image).toBe("a".repeat(64));
    expect(s3.offers).toHaveLength(1);
    expect(s3.image).toBe(w.sha(N1.version, BOARD_S3));
    expect(unknown.offers).toHaveLength(0);
    expect(hub.system.state().run?.shrimps[2]?.text).toBe(
      "unknown model board: cannot choose between firmware images",
    );
  });

  test("a C6-only release skips the S3 and updates the C6", async () => {
    const s3 = shrimp("first", { board: BOARD_S3, chip: CHIP_S3 });
    const c6 = shrimp("second");
    const { hub } = await onN1([s3, c6]);
    await hub.system.approve({ version: N1.version, by: "owner", who: "test" });
    await waitFor(() => ended(hub), "C6 updated");
    expect(steps(hub)).toEqual(["first skipped", "second updated"]);
    expect(hub.system.state().run?.shrimps[0]?.text).toBe(
      `${N1.version} carries no firmware for ${BOARD_S3}`,
    );
    expect(s3.offers).toHaveLength(0);
    expect(c6.offers).toHaveLength(1);
  });

  test("an image lost after staging is still a failure", async () => {
    const c6 = shrimp("first");
    const { w, hub } = await onN1([c6]);
    c6.off = true;
    c6.drop();
    await hub.system.approve({ version: N1.version, by: "owner", who: "test" });
    await waitFor(() => hub.system.state().run?.phase === "waiting", "waiting for device");
    rmSync(join(w.dirs.data, "firmware", `${BOARD_C6}.bin`));
    c6.off = false;
    c6.connect(hub.hub);
    await waitFor(() => ended(hub), "missing firmware");
    expect(steps(hub)).toEqual(["first failed"]);
    expect(hub.system.state().run?.shrimps[0]?.text).toContain("no longer has");
    expect(c6.offers).toHaveLength(0);
  });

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
    const yes = await hub.system.approve({ version: N1.version, by: "owner", who: "test" });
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
    await hub.system.approve({ version: N1.version, by: "owner", who: "test" });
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
    expect((await hub.system.approve({ version: N1.version, by: "owner", who: "a" })).ok).toBe(
      true,
    );
    // During the hub's step, from anyone (automatic updates included).
    const second = await hub.system.approve({ version: N1.version, by: "automatic", who: "b" });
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
    expect(await hub1.system.approve({ version: N1.version, by: "owner", who: "d" })).toMatchObject(
      {
        ok: false,
        code: "refused",
      },
    );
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
    expect((await hub1.system.approve({ version: N2.version, by: "owner", who: "e" })).ok).toBe(
      true,
    );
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
      const r = await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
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
    expect(await hub.system.approve({ version: N1.version, by: "owner", who: "t" })).toMatchObject({
      ok: false,
      code: "unavailable",
    });
  });
});

/** A run that reached the hub's restart (N → N+1), its state written; the hub stopped. */
async function toRestart(shrimps: Shrimp[], o: { automatic?: boolean; mixed?: boolean } = {}) {
  const w = world(shrimps, o);
  const hub = await w.start(release(N));
  await trustAll(hub, shrimps);
  await hub.checks.check("test");
  await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
  await waitFor(() => w.restarted.length === 1, "the restart");
  await hub.stop();
  return w;
}

/** A hub that runs N+1 already, its shrimps trusting its key: a firmware-only run. */
async function onN1(shrimps: Shrimp[], o: { automatic?: boolean } = {}) {
  const w = world(shrimps, o);
  const hub = await w.start(release(N1));
  await trustAll(
    hub,
    shrimps.filter((s) => s.handle),
  );
  return { w, hub };
}

const ended = (r: HubRig) => !!r.system.state().run?.ended;

describe("a restart at every step resumes the run or ends it in words", () => {
  test("a saved board index from an older hub cannot steer an S3 to the C6 image", async () => {
    const s3 = shrimp("first", { board: BOARD_S3, chip: CHIP_S3 });
    const w = await toRestart([s3], { mixed: true });
    w.editRun((run) => {
      (run.shrimps as Record<string, unknown>[])[0]!.board = 0;
    });
    writeHealthMark(w.root, N1.version, Date.now());
    const hub = await w.start(release(N1));
    await waitFor(() => ended(hub), "legacy run resumes");
    expect(steps(hub)).toEqual(["first updated"]);
    expect(s3.offers).toHaveLength(1);
    expect(s3.image).toBe(w.sha(N1.version, BOARD_S3));
  });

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
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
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
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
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

describe("the channel rule: a pre-release only while the hub follows the pre-release channel", () => {
  test("found on pre-release, then switched to stable: a Yes for the pre-release installs nothing", async () => {
    const w = world([]);
    const hub = await w.start(release(N));
    await hub.checks.check("t");
    hub.checks.change({ channel: "stable" }, "t");
    expect((await hub.system.approve({ version: N1.version, by: "owner", who: "t" })).ok).toBe(
      true,
    );
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run).toMatchObject({ phase: "failed" });
    expect(w.installs).toEqual([]);
    expect(existsSync(stagedDir(join(w.dirs.data, "firmware"), N1.version))).toBe(false);
  });

  test("the settings file changed by hand: what was found is not used (firmware only)", async () => {
    const desk = shrimp("desk");
    const { w, hub } = await onN1([desk]);
    await hub.checks.check("t");
    saveSettings(w.dirs.config, { channel: "stable" });
    expect("index" in (await hub.checks.indexFor(N1.version, "t"))).toBe(false);
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run?.phase).toBe("failed");
    expect(desk.offers).toEqual([]);
    expect(existsSync(join(w.dirs.data, "firmware", `${BOARD_C6}.manifest`))).toBe(false);
  });

  test("switched to stable while the firmware downloads: nothing is installed", async () => {
    const w = world([]);
    const fetch = w.github.fetch;
    w.github.fetch = async (input, init) => {
      if (String(input).endsWith(".bin")) saveSettings(w.dirs.config, { channel: "stable" });
      return fetch(input, init);
    };
    const hub = await w.start(release(N));
    await hub.checks.check("t");
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run?.text).toContain(
      "is a pre-release, and this hub follows the stable channel now",
    );
    expect(w.installs).toEqual([]);
  });

  test("a switch of channel forgets what was found, and a Later", async () => {
    const w = world([]);
    const hub = await w.start(release(N));
    await hub.checks.check("t");
    expect(hub.system.later({ version: N1.version, who: "t" }).ok).toBe(true);
    hub.checks.change({ channel: "stable" }, "t");
    hub.checks.change({ channel: "prerelease" }, "t");
    expect(hub.system.state().later).toBeNull();
    const before = w.github.requests.length;
    expect("index" in (await hub.checks.indexFor(N1.version, "t"))).toBe(true);
    expect(w.github.requests.length).toBeGreaterThan(before);
  });

  test("a check that finds nothing newer forgets the last find", async () => {
    const w = world([]);
    const hub = await w.start(release(N));
    await hub.checks.check("t");
    w.github.releases.splice(0, w.github.releases.length);
    w.clock.advance(60_000);
    await hub.checks.check("t");
    expect("index" in (await hub.checks.indexFor(N1.version, "t"))).toBe(false);
  });
});

describe("a release that went back or failed here is remembered", () => {
  test("not asked about again, nor installed automatically, until a newer release; by hand it may be", async () => {
    const w = await toRestart([], { automatic: true });
    const hub = await w.start(release(N));
    expect(hub.system.state().run?.phase).toBe("went-back");
    await hub.checks.check("t");
    const st = hub.system.state();
    expect(st.question).toBeNull();
    expect(st.held).toMatchObject({ version: N1.version });
    expect(st.held!.text).toContain(`openshrimp update install ${N1.version} tries it once more`);
    hub.system.afterDailyCheck();
    await settle();
    expect(hub.system.state().run?.phase).toBe("went-back");
    expect(w.installs).toEqual([N1.version]);
    // Its folder is still there (the installer never installs over it): said before fetching.
    mkdirSync(join(w.root, RELEASES, N1.version), { recursive: true });
    const before = w.github.requests.length;
    const r = await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    expect(r.ok ? r.text : "").toContain("went back here before: trying it once more");
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run?.text).toContain("it is not installed again");
    expect(w.github.requests.slice(before).filter((u) => u.endsWith(".bin"))).toEqual([]);
    expect(w.installs).toEqual([N1.version]);
    // A newer release is asked about.
    w.publish(N2);
    w.clock.advance(60_000);
    await hub.checks.check("t");
    expect(hub.system.state().question?.version).toBe(N2.version);
  });
});

describe("only up", () => {
  function shrimps() {
    const same = shrimp("same");
    const quiet = shrimp("quiet");
    const newer = shrimp("newer");
    const older = shrimp("older");
    quiet.saysOrder = false;
    return { same, quiet, newer, older, all: [same, quiet, newer, older] };
  }
  /** After world(): same runs another image of N+1's order, newer one of a later order. */
  function place(s: ReturnType<typeof shrimps>) {
    s.same.rx.running = { order: N1.order, sha256: "ab".repeat(32) };
    s.newer.rx.running = { order: 5, sha256: "cd".repeat(32) };
  }

  test("automatic: never sideways, never down, and not a shrimp that does not say its order", async () => {
    const s = shrimps();
    const w = world(s.all);
    place(s);
    const hub = await w.start(release(N1));
    await trustAll(hub, s.all);
    await hub.system.approve({ version: N1.version, by: "automatic", who: "automatic updates" });
    await waitFor(() => ended(hub), "the run ends");
    const run = hub.system.state().run!;
    expect(run.shrimps.map((x) => `${x.name} ${x.step}`)).toEqual([
      "same skipped",
      "quiet skipped",
      "newer skipped",
      "older updated",
    ]);
    expect(run.shrimps[0]!.text).toContain("never replaces it sideways");
    expect(run.shrimps[1]!.text).toContain("automatic updates leave it as it is");
    expect(run.shrimps[2]!.text).toContain("not taken back");
    expect([s.same, s.quiet, s.newer].map((x) => x.offers.length)).toEqual([0, 0, 0]);
    expect(run.text).toContain("same was left as it is");
  });

  test("the owner's Yes: the shrimp that does not say its order is updated; sideways and down still not", async () => {
    const s = shrimps();
    const w = world(s.all);
    place(s);
    const hub = await w.start(release(N1));
    await trustAll(hub, s.all);
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run!.shrimps.map((x) => `${x.name} ${x.step}`)).toEqual([
      "same skipped",
      "quiet updated",
      "newer skipped",
      "older updated",
    ]);
  });
});

describe("a run that cannot go on is not left hanging", () => {
  test("the new release, not under its launcher: ended in words", async () => {
    const w = await toRestart([]);
    const hub = await w.start(release(N1), { root: null });
    expect(hub.system.state().run).toMatchObject({ phase: "failed" });
    expect(hub.system.state().run!.text).toContain("cannot prove itself here");
  });

  test("on trial: cancel ends it before any shrimp; no proof within the limit ends it too", async () => {
    const desk = shrimp("desk");
    const w = await toRestart([desk]);
    const hub = await w.start(release(N1));
    expect(hub.system.state().run?.hub).toBe("on-trial");
    const r = hub.system.cancel("t");
    expect(r.ok).toBe(true);
    expect(hub.system.state().run!.phase).toBe("cancelled");
    expect(desk.offers).toEqual([]);
    await hub.stop();

    const w2 = await toRestart([desk]);
    const again = await w2.start(release(N1));
    w2.clock.advance(PROOF_LIMIT_MS - PROOF_POLL_MS);
    expect(again.system.state().run?.phase).toBe("restarting");
    w2.clock.advance(PROOF_POLL_MS);
    expect(again.system.state().run).toMatchObject({ phase: "failed" });
    expect(again.system.state().run!.text).toContain(
      "did not prove itself healthy within 7 minutes",
    );
    await settle();
    expect(desk.offers).toEqual([]);
  });
});

describe("a shrimp went back: the others are left behind, with a way on", () => {
  test("Stopped says it; a Yes for the hub's own version updates the others, not the one that went back", async () => {
    const desk = shrimp("desk", { next: "timeout" });
    const hall = shrimp("hall");
    const { w, hub } = await onN1([desk, hall]);
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    const run = hub.system.state().run!;
    expect(run.phase).toBe("stopped");
    expect(run.text).toContain(
      `openshrimp update install ${N1.version} updates the others (firmware only, not desk)`,
    );
    expect(hub.system.state().rest).toMatchObject({ version: N1.version, shrimps: ["hall"] });
    const offers = desk.offers.length;
    expect((await hub.system.approve({ version: N1.version, by: "owner", who: "t" })).ok).toBe(
      true,
    );
    await waitFor(() => ended(hub), "the second run ends");
    expect(hub.system.state().run!.shrimps.map((x) => `${x.name} ${x.step}`)).toEqual([
      "desk skipped",
      "hall updated",
    ]);
    expect(desk.offers.length).toBe(offers);
    expect(hall.image).toBe(w.sha(N1.version));
    expect(hub.system.state().rest).toBeNull();
  }, 30_000);
});

describe("its part of updates/state.json, written by a newer release", () => {
  test("another format: no run, said once, and left as it is until the owner starts one", async () => {
    const w = await toRestart([]);
    const written = JSON.parse(readFileSync(w.stateFile, "utf8")) as Record<string, unknown>;
    const newer = { ...(written.system as object), v: 2, more: "a newer field" };
    writeFileSync(w.stateFile, JSON.stringify({ ...written, system: newer }));
    const hub = await w.start(release(N1));
    expect(hub.system.state().run).toBeNull();
    await hub.checks.check("t");
    hub.system.state();
    expect(JSON.parse(readFileSync(w.stateFile, "utf8")).system).toEqual(newer);
    expect(w.log.filter((l) => l.includes("format 2, newer than this hub reads"))).toHaveLength(1);
  });
});

describe("putting the firmware in place, cut short", () => {
  test("its image moved, its manifest not yet: finished at the next start", async () => {
    const w = await toRestart([]);
    const fw = join(w.dirs.data, "firmware");
    const staged = stagedDir(fw, N1.version);
    const manifest = readFileSync(join(staged, `${BOARD_C6}.manifest`));
    renameSync(join(staged, `${BOARD_C6}.bin`), join(fw, `${BOARD_C6}.bin`));
    await w.start(release(N1));
    expect(readFileSync(join(fw, `${BOARD_C6}.manifest`))).toEqual(manifest);
    expect(existsSync(staged)).toBe(false);
  });
});

describe("a Yes that cannot run does not end the run that waits", () => {
  test("a release that is not there: refused, the waiting run goes on", async () => {
    const away = shrimp("away");
    away.off = true;
    const { hub } = await onN1([away]);
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => hub.system.state().run?.phase === "waiting", "waiting");
    const r = await hub.system.approve({ version: "0.4.0-pre.9", by: "owner", who: "t" });
    expect(r).toMatchObject({ ok: false, code: "refused" });
    expect(r.ok ? "" : r.text).toContain(`The update to ${N1.version} goes on waiting for away`);
    expect(hub.system.state().run).toMatchObject({ phase: "waiting", version: N1.version });
  });
});

describe("never older", () => {
  test("a hub newer than the release it is asked to install: nothing installed, in words", async () => {
    const w = world([]);
    const hub = await w.start(release(N2));
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run!.text).toBe(
      `Not updated: this hub runs ${N2.version}, newer than ${N1.version}: nothing to install.`,
    );
    expect(w.installs).toEqual([]);
  });
});

describe("a shrimp that waits is not news every 15 minutes", () => {
  test("offered again after 15 minutes, 30, 60, then hourly; its wait said once", async () => {
    const low = shrimp("low", { usb: false, battery: 30 });
    const { w, hub } = await onN1([low]);
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => hub.system.state().run?.phase === "waiting", "waiting");
    expect(low.offers).toHaveLength(1);
    const waiting = () => hub.system.state().run?.shrimps[0]?.step === "waiting";
    // Three hours, a quarter at a time: offers at 15, 45, 105 and 165 minutes.
    for (let i = 0; i < 12; i++) {
      w.clock.advance(RETRY_MS);
      await waitFor(waiting, "low waits again");
    }
    expect(low.offers).toHaveLength(5);
    expect(w.log.filter((l) => l.includes("system update: low waits"))).toHaveLength(1);
    expect(w.log.filter((l) => l.includes("low's turn"))).toHaveLength(1);
    expect([1, 2, 3, 4, 9].map(retryDelay)).toEqual([
      15 * 60_000,
      30 * 60_000,
      60 * 60_000,
      60 * 60_000,
      60 * 60_000,
    ]);
  }, 30_000);
});

describe("the hub's firmware key is read at start in the background", () => {
  test("no shrimp is offered firmware before it was read; then it is", async () => {
    const desk = shrimp("desk");
    let read: () => void = () => {};
    const keyRead = new Promise<void>((r) => {
      read = r;
    });
    const w = world([desk]);
    // Trusted with a hub whose key was read; then a start that reads it late.
    const first = await w.start(release(N1));
    await trustAll(first, [desk]);
    await first.stop();
    const hub = await w.start(release(N1), { keyRead });
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => hub.system.state().run?.phase === "shrimps", "the shrimps' turn");
    await settle();
    expect(desk.offers).toEqual([]);
    expect(hub.system.state().run!.shrimps[0]!.step).toBe("queued");
    read();
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run!.shrimps[0]!.step).toBe("updated");
  });
});

describe("the channel rule after the install: a pre-release's firmware goes to no further shrimp once the hub follows stable", () => {
  const STABLE_NOW = "not started: the hub follows the stable channel now";
  const firmwareIn = (w: ReturnType<typeof world>) =>
    existsSync(join(w.dirs.data, "firmware", `${BOARD_C6}.manifest`));

  test("switched during the install: the hub still restarts into it, the run ends, no shrimp gets its firmware", async () => {
    const desk = shrimp("desk");
    const w = world([desk]);
    const hub = await w.start(release(N));
    await trustAll(hub, [desk]);
    await hub.checks.check("t");
    w.setInstaller(async (v) => {
      saveSettings(w.dirs.config, { channel: "stable" });
      return { ok: true, version: v, from: N.version, trial: true, removed: [] };
    });
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    expect(w.restarted).toEqual([N.version]);
    const run = hub.system.state().run!;
    expect(run.phase).toBe("failed");
    expect(run.text).toContain("the hub follows the stable channel now");
    expect(run.text).toContain("installed before the switch and the hub restarts into it");
    expect(run.shrimps.map((s) => `${s.name} ${s.step} ${s.text}`)).toEqual([
      `desk not-started ${STABLE_NOW}`,
    ]);
    expect(existsSync(stagedDir(join(w.dirs.data, "firmware"), N1.version))).toBe(false);
    await hub.stop();
    // The new hub proves itself: nothing is promoted, no shrimp offered, no Yes shown for it.
    const again = await w.start(release(N1));
    writeHealthMark(w.root, N1.version, Date.now());
    w.clock.advance(PROOF_POLL_MS);
    await settle();
    expect(again.system.state().run?.phase).toBe("failed");
    expect(again.system.state().rest).toBeNull();
    expect(firmwareIn(w)).toBe(false);
    expect(desk.offers).toEqual([]);
  });

  test("switched while the new hub is on trial: its firmware is not put in place, no shrimp offered", async () => {
    const desk = shrimp("desk");
    const w = await toRestart([desk]);
    const hub = await w.start(release(N1));
    expect(hub.system.state().run).toMatchObject({ phase: "restarting", hub: "on-trial" });
    // By hand (the CLI from another process): the next look for the proof sees it.
    saveSettings(w.dirs.config, { channel: "stable" });
    writeHealthMark(w.root, N1.version, Date.now());
    w.clock.advance(PROOF_POLL_MS);
    await waitFor(() => ended(hub), "the run ends");
    const run = hub.system.state().run!;
    expect(run.phase).toBe("failed");
    expect(run.shrimps.map((s) => s.text)).toEqual([STABLE_NOW]);
    expect(firmwareIn(w)).toBe(false);
    expect(existsSync(stagedDir(join(w.dirs.data, "firmware"), N1.version))).toBe(false);
    await settle();
    expect(desk.offers).toEqual([]);
    expect(hub.system.state().rest).toBeNull();
  });

  test("switched in the app while on trial: the run ends at once", async () => {
    const desk = shrimp("desk");
    const w = await toRestart([desk]);
    const hub = await w.start(release(N1));
    hub.checks.change({ channel: "stable" }, "t");
    expect(hub.system.state().run?.phase).toBe("failed");
    expect(desk.offers).toEqual([]);
  });

  test("a run that waits, the hub restarted after the switch: the away shrimp that signs in is not offered the firmware already in place", async () => {
    const desk = shrimp("desk");
    const away = shrimp("away");
    const { w, hub } = await onN1([desk, away]);
    away.off = true;
    away.drop();
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => hub.system.state().run?.phase === "waiting", "waiting for away");
    expect(firmwareIn(w)).toBe(true);
    await hub.stop();
    saveSettings(w.dirs.config, { channel: "stable" });
    const again = await w.start(release(N1));
    away.off = false;
    away.connect(again.hub);
    await settle();
    const run = again.system.state().run!;
    expect(run.phase).toBe("failed");
    expect(run.shrimps.map((s) => `${s.name} ${s.step} ${s.text}`)).toEqual([
      `desk updated ${run.shrimps[0]!.text}`,
      `away not-started ${STABLE_NOW}`,
    ]);
    expect(away.offers).toEqual([]);
    expect(again.system.state().rest).toBeNull();
    // The firmware stays: the hub runs that release, and a shrimp's own request or device update may use it.
    expect(firmwareIn(w)).toBe(true);
  }, 30_000);
});

describe("a fault of this machine is not held against the release", () => {
  test("a full disk at the install: said as the machine's problem, and the release is still asked about", async () => {
    const w = world([]);
    const hub = await w.start(release(N));
    await hub.checks.check("t");
    w.setInstaller(async () => ({
      ok: false,
      step: "unpack",
      message: "ENOSPC: no space left on device, write",
    }));
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run!.text).toContain(
      `a problem of this machine, not of ${N1.version}`,
    );
    expect(hub.system.state().held).toBeNull();
    expect(hub.system.state().question?.version).toBe(N1.version);
  });

  test("a firmware folder it cannot write: said as the machine's problem, not held", async () => {
    const w = world([]);
    const hub = await w.start(release(N));
    await hub.checks.check("t");
    const fw = join(w.dirs.data, "firmware");
    mkdirSync(fw, { recursive: true });
    chmodSync(fw, 0o500);
    cleanups.push(() => chmodSync(fw, 0o700));
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    expect(hub.system.state().run!.text).toContain(
      "a problem of this machine (not of the release)",
    );
    expect(hub.system.state().run!.text).toContain("EACCES");
    expect(hub.system.state().held).toBeNull();
    expect(w.installs).toEqual([]);
  });

  test("the release's own fault: held, in neutral words", async () => {
    const w = world([]);
    const hub = await w.start(release(N));
    await hub.checks.check("t");
    w.setInstaller(async () => ({ ok: false, step: "selfcheck", message: "it did not start" }));
    await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    await waitFor(() => ended(hub), "the run ends");
    const day = new Date(w.clock.now()).toISOString().slice(0, 10);
    expect(hub.system.state().held?.text).toStartWith(
      `${N1.version} did not work here on ${day}: `,
    );
  });
});

describe("a health mark that comes after the 7 minutes", () => {
  test("the release proved itself after all: not held, and its firmware is offered for the shrimps", async () => {
    const desk = shrimp("desk");
    const w = await toRestart([desk]);
    const hub = await w.start(release(N1));
    w.clock.advance(PROOF_LIMIT_MS);
    expect(hub.system.state().run?.phase).toBe("failed");
    expect(hub.system.state().rest).toBeNull();
    const failed = () => JSON.parse(readFileSync(w.stateFile, "utf8")).system.failed as unknown[];
    expect(failed()).toHaveLength(1);
    writeHealthMark(w.root, N1.version, Date.now());
    const st = hub.system.state();
    expect(failed()).toEqual([]);
    expect(st.rest).toMatchObject({ version: N1.version, shrimps: ["desk"] });
    const r = await hub.system.approve({ version: N1.version, by: "owner", who: "t" });
    expect(r.ok ? r.text : "").not.toContain("before");
  });

  test("at the next start too", async () => {
    const w = await toRestart([]);
    const hub = await w.start(release(N1));
    w.clock.advance(PROOF_LIMIT_MS);
    await hub.stop();
    writeHealthMark(w.root, N1.version, Date.now());
    expect(JSON.parse(readFileSync(w.stateFile, "utf8")).system.failed).toHaveLength(1);
    await w.start(release(N1));
    expect(JSON.parse(readFileSync(w.stateFile, "utf8")).system.failed).toEqual([]);
  });
});

describe("cancelled on trial, then the launcher went back", () => {
  test("that release went back here all the same: remembered", async () => {
    const w = await toRestart([]);
    const hub = await w.start(release(N1));
    expect(hub.system.cancel("t").ok).toBe(true);
    await hub.stop();
    const back = await w.start(release(N));
    await back.checks.check("t");
    expect(back.system.state().held?.version).toBe(N1.version);
    expect(back.system.state().question).toBeNull();
  });
});

describe("putting the firmware in place, cut short, for another release than the one running", () => {
  test("undone: the moved image and the board's stale manifest go, nothing half is offered", async () => {
    const w = await toRestart([]);
    const fw = join(w.dirs.data, "firmware");
    const staged = stagedDir(fw, N1.version);
    writeFileSync(join(fw, `${BOARD_C6}.manifest`), "an older manifest");
    renameSync(join(staged, `${BOARD_C6}.bin`), join(fw, `${BOARD_C6}.bin`));
    await w.start(release(N));
    expect(existsSync(join(fw, `${BOARD_C6}.bin`))).toBe(false);
    expect(existsSync(join(fw, `${BOARD_C6}.manifest`))).toBe(false);
    expect(existsSync(staged)).toBe(false);
  });
});
