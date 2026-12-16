import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOARD_C6,
  BOARD_S3,
  CHIP_C6,
  CHIP_S3,
  firmwareFiles,
  RELEASE_INDEX_FILE,
  RELEASE_SIG_FILE,
  readManifest,
  type SystemUpdateEvent,
} from "@openshrimp/protocol";
import {
  fakeBunScript,
  fakeReleaseFiles,
  hubLog,
  LAUNCHER,
  tarball,
  until,
  zip,
  type Behavior,
} from "../../launcher/fake-root.ts";
import { Scheduler } from "../schedule.ts";
import { MemorySecretStore } from "../secrets/memory.ts";
import { ManualClock } from "../test-kit.ts";
import type { HubVersion } from "../version.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import { cleanEnv, installRelease } from "./install.ts";
import { CURRENT, linkedRelease, readLaunch } from "./install-root.ts";
import { saveSettings } from "./settings.ts";
import { hubRig, shrimp, trustAll, waitFor, type HubRig, type Shrimp } from "./system-kit.ts";
import { verifyIndex } from "./verified.ts";

// The system update end to end (#237), on a temp install root: a fake GitHub with a pre-release
// key made here, the installer, the launcher (POSIX sh) running fake hubs, and in this process
// the hub's update code (a hub made again on the same dirs for each start) with shrimps that run
// the fake receiver. One Yes takes the hub from N to N+1 under its launcher, then each shrimp;
// a shrimp that goes back stops the rest; a hub that goes back touches no shrimp; automatic
// updates run at the daily check's time. The launcher's trial is 3 s here (300 s for real).

const TRIAL_SECONDS = 3;
const N = { version: "0.4.0-pre.1", order: 1 };
const N1 = { version: "0.4.0-pre.2", order: 2 };
const BUN_URL = "https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-linux-x64.zip";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-system-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const release = (v: { version: string; order: number }): HubVersion => ({
  ...v,
  kind: "release",
});

/** A world: GitHub, an install root with N installed and its launcher running, the dirs. */
async function world(o: { next: Behavior; shrimps: Shrimp[]; automaticAt?: string }) {
  const key = fixtureKey();
  const keys = { stable: [], prerelease: [key.public] };
  const github = new FakeGitHub();
  github.elsewhere[BUN_URL] = zip({ "bun-linux-x64/bun": fakeBunScript("1.4.2") });
  const files: Record<string, Record<string, Uint8Array>> = {};
  const publish = (v: { version: string; order: number }, behavior: Behavior) => {
    files[v.version] = makeRelease({
      ...v,
      key,
      ...(v === N1
        ? {
            images: [
              { chip: CHIP_C6, ...v },
              { chip: CHIP_S3, ...v },
            ],
          }
        : {}),
      tarball: tarball(v.version, fakeReleaseFiles(v.version, v.order, behavior)),
      runtime: { url: BUN_URL, bytes: github.elsewhere[BUN_URL]! },
    });
    github.add({ version: v.version, prerelease: true, files: files[v.version]! });
  };
  const root = temp("root");
  const dirs = { config: temp("config"), data: temp("data"), state: temp("state") };
  saveSettings(dirs.config, {
    channel: "prerelease",
    ...(o.automaticAt ? { automatic: true, at: o.automaticAt } : {}),
  });
  const install = (index: Parameters<typeof installRelease>[0]["index"]) =>
    installRelease({
      root,
      index,
      policy: { fetch: github.fetch },
      target: "linux-x64",
      env: cleanEnv(),
    });

  // N, installed and started by its launcher (as the systemd unit does).
  publish(N, { mode: "healthy", afterMs: 100 });
  const v = await verifyIndex(
    files[N.version]![RELEASE_INDEX_FILE]!,
    files[N.version]![RELEASE_SIG_FILE]!,
    keys.prerelease.map((k) => ({ public: k, channels: ["prerelease" as const] })),
  );
  if (!v.ok) throw new Error(v.message);
  const first = await install(v.index);
  if (!first.ok) throw new Error(first.message);
  const launcher = Bun.spawn(["sh", LAUNCHER, "serve"], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: root,
      OPENSHRIMP_HOME: root,
      OPENSHRIMP_TRIAL_SECONDS: String(TRIAL_SECONDS),
      OPENSHRIMP_STOP_SECONDS: "2",
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  cleanups.push(async () => {
    launcher.kill("SIGKILL");
    await launcher.exited;
  });
  await until(() => hubLog(root).includes(`${N.version} healthy`), 10_000, "N healthy");
  // The first release with S3 follows a C6-only release. The S3 starts on a USB build.
  publish(N1, o.next);
  const imageOf = (version: string, board: string = BOARD_C6) =>
    readManifest(files[version]![firmwareFiles(board).manifest]!);
  const nImage = imageOf(N.version);
  if (!nImage.ok) throw new Error("N's manifest");
  for (const s of o.shrimps) {
    if (s.rx.board === BOARD_S3) continue;
    s.rx.running = {
      order: N.order,
      sha256: Buffer.from(nImage.manifest.sha256).toString("hex"),
    };
    s.rx.runningRelease = N.version;
  }
  const n1Image = imageOf(N1.version);
  if (!n1Image.ok) throw new Error("N+1's manifest");

  const s3Image = imageOf(N1.version, BOARD_S3);
  if (!s3Image.ok) throw new Error("N+1's S3 manifest");
  const clock = new ManualClock(Date.now());
  const store = new MemorySecretStore();
  const log: string[] = [];
  const events: SystemUpdateEvent[] = [];
  let rig: HubRig | null = null;
  const restarted: string[] = [];
  /** One start of the hub, at `version`: what the launcher runs is a fake hub; this is its update code. */
  const start = async (version: { version: string; order: number }, scheduler = false) => {
    rig = await hubRig({
      version: release(version),
      dirs,
      root,
      clock,
      shrimps: o.shrimps,
      store,
      github,
      keys,
      install,
      // The fake hub under the launcher exits 75 when this file appears (what serve does).
      restart: () => {
        restarted.push(version.version);
        writeFileSync(join(root, `restart-${version.version}`), "");
      },
      scheduler: scheduler
        ? new Scheduler({ dir: dirs.data, clock, log: () => {}, timeZone: "UTC" })
        : null,
      log,
      events,
    });
    const r = rig;
    cleanups.push(() => r.stop());
    for (const s of o.shrimps) s.connect(r.hub);
    return r;
  };
  return {
    github,
    root,
    dirs,
    clock,
    log,
    events,
    restarted,
    start,
    s3Sha: Buffer.from(s3Image.manifest.sha256).toString("hex"),
    n1Sha: Buffer.from(n1Image.manifest.sha256).toString("hex"),
    nSha: Buffer.from(nImage.manifest.sha256).toString("hex"),
  };
}

const steps = (events: SystemUpdateEvent[]) =>
  events.map((e) =>
    "name" in e ? `${e.step} ${e.name}${"result" in e ? ` ${e.result}` : ""}` : e.step,
  );

test("one Yes: the hub from N to N+1 under its launcher, then a C6 and an S3, one after another", async () => {
  const desk = shrimp("desk");
  const kitchen = shrimp("kitchen", { board: BOARD_S3, chip: CHIP_S3 });
  const w = await world({ next: { mode: "healthy", afterMs: 100 }, shrimps: [desk, kitchen] });
  const hubN = await w.start(N);
  await trustAll(hubN, [desk, kitchen]);
  expect((await hubN.checks.check("test")).text).toContain(`Update available: ${N1.version}`);
  const q = hubN.system.state().question!;
  expect(q).toMatchObject({
    version: N1.version,
    scope: { hub: true, shrimps: ["desk", "kitchen"] },
  });

  // The one Yes.
  const yes = await hubN.system.approve({ version: N1.version, by: "owner", who: "test" });
  expect(yes.ok).toBe(true);
  // A second Yes while it runs: refused, in words.
  const again = await hubN.system.approve({ version: N1.version, by: "owner", who: "test" });
  expect(again).toMatchObject({ ok: false, code: "refused" });
  await waitFor(() => w.restarted.length === 1, "the hub's restart");
  // Hub first: switched, the firmware staged (re-signed by the hub), no shrimp touched yet.
  expect(linkedRelease(w.root, CURRENT)).toBe(N1.version);
  expect(hubN.system.state().run).toMatchObject({ phase: "restarting", hub: "restarting" });
  expect(existsSync(join(w.dirs.data, "firmware", "staged", N1.version, `${BOARD_C6}.bin`))).toBe(
    true,
  );
  expect(existsSync(join(w.dirs.data, "firmware", `${BOARD_C6}.bin`))).toBe(false);
  expect(desk.offers.length + kitchen.offers.length).toBe(0);
  await hubN.stop();

  // The launcher starts N+1 on trial; it proves itself.
  await until(
    () => (readLaunch(w.root) as { outcome?: string } | null)?.outcome === "updated",
    15_000,
    "N+1 proven",
  );
  const hubN1 = await w.start(N1);
  await waitFor(() => hubN1.system.state().run?.phase === "done", "the run's end");
  const run = hubN1.system.state().run!;
  expect(run.hub).toBe("updated");
  expect(run.shrimps.map((s) => [s.name, s.step])).toEqual([
    ["desk", "updated"],
    ["kitchen", "updated"],
  ]);
  expect(run.text).toBe(`Updated to ${N1.version}: the hub and 2 shrimps.`);
  // Each shrimp in turn, as the owner's command (no "Update?" on the shrimp), never two at once.
  expect(steps(w.events)).toEqual([
    "question",
    "started",
    "hub",
    "hub-restarting",
    "hub-updated",
    // The new hub came up before the shrimps were back: each waits until it signs in.
    "shrimp-waiting desk",
    "shrimp-waiting kitchen",
    "shrimp desk",
    "shrimp-done desk updated",
    "shrimp kitchen",
    "shrimp-done kitchen updated",
    "ended",
  ]);
  expect([...desk.offers, ...kitchen.offers].map((x) => x.origin)).toEqual(["owner", "owner"]);
  expect(desk.image).toBe(w.n1Sha);
  expect(kitchen.image).toBe(w.s3Sha);
  expect(kitchen.image).not.toBe(desk.image);
  expect(existsSync(join(w.dirs.data, "firmware", `${BOARD_S3}.bin`))).toBe(true);
  // The firmware is the hub's own now; nothing staged is left.
  expect(existsSync(join(w.dirs.data, "firmware", `${BOARD_C6}.bin`))).toBe(true);
  expect(existsSync(join(w.dirs.data, "firmware", "staged"))).toBe(false);
}, 60_000);

test("a hub that goes back touches no shrimp", async () => {
  const desk = shrimp("desk");
  const kitchen = shrimp("kitchen");
  const w = await world({ next: { mode: "crash", afterMs: 50 }, shrimps: [desk, kitchen] });
  const hubN = await w.start(N);
  await trustAll(hubN, [desk, kitchen]);
  await hubN.checks.check("test");
  expect((await hubN.system.approve({ version: N1.version, by: "owner", who: "test" })).ok).toBe(
    true,
  );
  await waitFor(() => w.restarted.length === 1, "the hub's restart");
  await hubN.stop();
  // N+1 crashes twice; the launcher goes back to N, which starts again.
  await until(
    () => (readLaunch(w.root) as { outcome?: string } | null)?.outcome === "went-back",
    15_000,
    "the launcher went back",
  );
  expect(linkedRelease(w.root, CURRENT)).toBe(N.version);
  const again = await w.start(N);
  const run = again.system.state().run!;
  expect(run.phase).toBe("went-back");
  expect(run.hub).toBe("went-back");
  expect(run.text).toBe(
    `Went back from ${N1.version} to ${N.version}: it stopped twice before it was healthy. No shrimp was touched.`,
  );
  expect(run.shrimps.every((s) => s.step === "not-started")).toBe(true);
  await new Promise((r) => setTimeout(r, 50));
  expect(desk.offers.length + kitchen.offers.length).toBe(0);
  expect(desk.image).toBe(w.nSha);
  expect(kitchen.image).toBe(w.nSha);
  expect(existsSync(join(w.dirs.data, "firmware", "staged"))).toBe(false);
  expect(existsSync(join(w.dirs.data, "firmware", `${BOARD_C6}.bin`))).toBe(false);
  expect(steps(w.events).slice(-2)).toEqual(["hub-went-back", "ended"]);
}, 60_000);

test("a shrimp that goes back stops the rest", async () => {
  const desk = shrimp("desk", { next: "timeout" });
  const kitchen = shrimp("kitchen");
  const hall = shrimp("hall");
  const w = await world({
    next: { mode: "healthy", afterMs: 100 },
    shrimps: [desk, kitchen, hall],
  });
  const hubN = await w.start(N);
  await trustAll(hubN, [desk, kitchen, hall]);
  await hubN.checks.check("test");
  expect((await hubN.system.approve({ version: N1.version, by: "owner", who: "test" })).ok).toBe(
    true,
  );
  await waitFor(() => w.restarted.length === 1, "the hub's restart");
  await hubN.stop();
  await until(
    () => (readLaunch(w.root) as { outcome?: string } | null)?.outcome === "updated",
    15_000,
    "N+1 proven",
  );
  const hubN1 = await w.start(N1);
  await waitFor(() => hubN1.system.state().run?.phase === "stopped", "the stop");
  const run = hubN1.system.state().run!;
  expect(run.shrimps.map((s) => [s.name, s.step])).toEqual([
    ["desk", "rolled-back"],
    ["kitchen", "not-started"],
    ["hall", "not-started"],
  ]);
  expect(run.text).toBe(
    `Stopped: desk went back from ${N1.version} (the new firmware did not reach this hub within two minutes); the other shrimps were not updated. The hub runs ${N1.version}; openshrimp update install ${N1.version} updates the others (firmware only, not desk).`,
  );
  expect(kitchen.offers.length + hall.offers.length).toBe(0);
  expect(kitchen.image).toBe(w.nSha);
  expect(desk.image).toBe(w.nSha);
}, 60_000);

test("automatic updates run at the daily check's time, without a Yes", async () => {
  const desk = shrimp("desk");
  const w = await world({
    next: { mode: "healthy", afterMs: 100 },
    shrimps: [desk],
    automaticAt: "05:00",
  });
  // The clock at 04:58 UTC (the scheduler's zone here), the check at 05:00.
  const d = new Date(w.clock.now());
  w.clock.t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 4, 58);
  const hubN = await w.start(N, true);
  await trustAll(hubN, [desk]);
  const before = w.github.requests.length;
  w.clock.advance(60_000);
  await new Promise((r) => setTimeout(r, 20));
  expect(hubN.system.state().run).toBeNull(); // nothing before its time
  expect(w.github.requests.slice(before)).toEqual([]);
  w.clock.advance(120_000);
  await waitFor(() => w.restarted.length === 1, "the automatic run's restart");
  expect(hubN.system.state().run).toMatchObject({ by: "automatic", who: "automatic updates" });
  await hubN.stop();
  await until(
    () => (readLaunch(w.root) as { outcome?: string } | null)?.outcome === "updated",
    15_000,
    "N+1 proven",
  );
  const hubN1 = await w.start(N1);
  await waitFor(() => hubN1.system.state().run?.phase === "done", "the run's end");
  expect(desk.image).toBe(w.n1Sha);
  // Automatic, but still the owner's standing Yes: the shrimp is not asked.
  expect(desk.offers.map((x) => x.origin)).toEqual(["owner"]);
}, 60_000);
