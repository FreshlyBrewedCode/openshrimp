import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_INDEX_FILE, RELEASE_SIG_FILE } from "@openshrimp/protocol";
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
import { ReleaseChecks } from "./checks.ts";
import { statusLines } from "./cli-updates.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import { cleanEnv, installRelease } from "./install.ts";
import {
  CURRENT,
  installedReleases,
  linkedRelease,
  readLaunch,
  readTrial,
} from "./install-root.ts";
import { verifyIndex } from "./verified.ts";

// The whole way, in a temp install root: a fake GitHub with fixture keys, the installer, the
// launcher (POSIX sh) and fake hubs. A good release becomes current and proves itself; a release
// that crashes, and one that is never healthy, go back within the trial's time, and the old hub
// says why (the update state that `update status` and the phone read). Pruning keeps the newest
// two plus the running one. The trial is 3 s here (300 s for real).

const TRIAL_SECONDS = 3;
const key = fixtureKey();
const KEYS = [{ public: key.public, channels: ["stable" as const, "prerelease" as const] }];
const BUN_URL = "https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-linux-x64.zip";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-e2e-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

test("install, update, crash and go back, never healthy and go back, prune", async () => {
  const root = temp("root");
  const github = new FakeGitHub();
  github.elsewhere[BUN_URL] = zip({ "bun-linux-x64/bun": fakeBunScript("1.4.2") });
  const release = async (version: string, order: number, behavior: Behavior) => {
    const files = makeRelease({
      version,
      order,
      key,
      tarball: tarball(version, fakeReleaseFiles(version, order, behavior)),
      runtime: { url: BUN_URL, bytes: github.elsewhere[BUN_URL]! },
    });
    github.add({ version, prerelease: true, files });
    const v = await verifyIndex(files[RELEASE_INDEX_FILE]!, files[RELEASE_SIG_FILE]!, KEYS);
    if (!v.ok) throw new Error(v.message);
    const r = await installRelease({
      root,
      index: v.index,
      policy: { fetch: github.fetch },
      target: "linux-x64",
      env: cleanEnv(),
    });
    if (!r.ok) throw new Error(`${r.step}: ${r.message}`);
    return r;
  };
  /** The running hub installed an update: it exits 75 (what task K's hub does). */
  const restart = (version: string) => writeFileSync(join(root, `restart-${version}`), "");
  /** What the hub that runs says about its last update of itself. */
  const says = (version: string, order: number) =>
    new ReleaseChecks({
      configDir: temp("config"),
      stateDir: temp("state"),
      hubId: new Uint8Array(16),
      version: { version, order, kind: "release" },
      clock: { now: () => Date.now(), later: () => () => {} },
      log: () => {},
      scheduler: null,
      readOnly: "all",
      installRoot: root,
    }).state();

  // The first install, started by the launcher (as the systemd unit does).
  expect(await release("0.4.0-pre.1", 1, { mode: "healthy", afterMs: 100 })).toMatchObject({
    trial: false,
  });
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
  await until(() => hubLog(root).includes("0.4.0-pre.1 healthy"), 10_000, "pre.1 healthy");

  // A good release: installed beside the running hub, which then exits 75; it proves itself.
  expect(await release("0.4.0-pre.2", 2, { mode: "healthy", afterMs: 200 })).toMatchObject({
    trial: true,
    from: "0.4.0-pre.1",
  });
  expect(linkedRelease(root, CURRENT)).toBe("0.4.0-pre.2");
  restart("0.4.0-pre.1");
  // The launcher writes its record first and drops the trial after it: over once both are done.
  await until(() => readLaunch(root) !== null && readTrial(root) === null, 10_000, "pre.2's trial");
  expect(readLaunch(root)).toMatchObject({ outcome: "updated", version: "0.4.0-pre.2" });
  expect(says("0.4.0-pre.2", 2).hubUpdate).toMatchObject({
    outcome: "updated",
    text: "Updated to 0.4.0-pre.2 from 0.4.0-pre.1; it proved itself healthy.",
  });

  // A release that crashes: started twice, then back to pre.2, which says why.
  await release("0.4.0-pre.3", 3, { mode: "crash", afterMs: 50 });
  restart("0.4.0-pre.2");
  await until(
    () => hubLog(root).filter((l) => l === "0.4.0-pre.2 start").length === 2,
    15_000,
    "pre.2 again",
  );
  expect(linkedRelease(root, CURRENT)).toBe("0.4.0-pre.2");
  const crashed = says("0.4.0-pre.2", 2);
  expect(crashed.hubUpdate).toMatchObject({
    outcome: "went-back",
    version: "0.4.0-pre.3",
    from: "0.4.0-pre.2",
    text: "Went back from 0.4.0-pre.3 to 0.4.0-pre.2: it stopped twice before it was healthy.",
  });
  expect(statusLines(crashed).some((l) => l.startsWith("Last hub update: "))).toBe(true);

  // A release that never becomes healthy: stopped when its time is up, back to pre.2.
  await release("0.4.0-pre.4", 4, { mode: "never" });
  const t0 = Date.now();
  restart("0.4.0-pre.2");
  await until(
    () => hubLog(root).filter((l) => l === "0.4.0-pre.2 start").length === 3,
    TRIAL_SECONDS * 1000 + 8000,
    "pre.2 a third time",
  );
  expect((Date.now() - t0) / 1000).toBeLessThan(TRIAL_SECONDS + 5);
  expect(says("0.4.0-pre.2", 2).hubUpdate).toMatchObject({
    outcome: "went-back",
    version: "0.4.0-pre.4",
    text: "Went back from 0.4.0-pre.4 to 0.4.0-pre.2: it was not healthy within 5 minutes.",
  });

  // Pruning: the newest two (pre.4, pre.3) and the running pre.2; pre.1 is gone.
  expect(installedReleases(root).map((r) => r.version)).toEqual([
    "0.4.0-pre.4",
    "0.4.0-pre.3",
    "0.4.0-pre.2",
  ]);
  // The next good one: then only it, pre.4 and the running pre.2 stay.
  await release("0.4.0-pre.5", 5, { mode: "healthy", afterMs: 100 });
  expect(readdirSync(join(root, "releases")).sort()).toEqual([
    "0.4.0-pre.2",
    "0.4.0-pre.4",
    "0.4.0-pre.5",
  ]);
  restart("0.4.0-pre.2");
  await until(
    () =>
      readLaunch(root) !== null &&
      (readLaunch(root) as { version: string }).version === "0.4.0-pre.5",
    10_000,
    "pre.5",
  );
  launcher.kill("SIGTERM");
  expect(await launcher.exited).toBe(0);
  // (pre.2 marks itself healthy again after each start, whenever it gets there: left out.)
  expect(hubLog(root).filter((l) => l !== "0.4.0-pre.2 healthy")).toEqual([
    "0.4.0-pre.1 start",
    "0.4.0-pre.1 healthy",
    "0.4.0-pre.1 restart",
    "0.4.0-pre.2 start",
    "0.4.0-pre.2 restart",
    "0.4.0-pre.3 start",
    "0.4.0-pre.3 crash",
    "0.4.0-pre.3 start",
    "0.4.0-pre.3 crash",
    "0.4.0-pre.2 start",
    "0.4.0-pre.2 restart",
    "0.4.0-pre.4 start",
    "0.4.0-pre.4 stopped",
    "0.4.0-pre.2 start",
    "0.4.0-pre.2 restart",
    "0.4.0-pre.5 start",
    "0.4.0-pre.5 healthy",
    "0.4.0-pre.5 stopped",
  ]);
}, 60_000);

test("launch.json that is not an object: no throw, taken as none, said once (#272 review 12)", () => {
  for (const text of ["null", "42", "[]", '"updated"'] as const) {
    const root = temp("launch");
    writeFileSync(join(root, "launch.json"), text);
    expect(readLaunch(root)).toBe(`${join(root, "launch.json")} does not read (not a JSON object)`);
    const lines: string[] = [];
    const checks = new ReleaseChecks({
      configDir: temp("config"),
      stateDir: temp("state"),
      hubId: new Uint8Array(16),
      version: { version: "0.4.0-pre.2", order: 2, kind: "release" },
      clock: { now: () => Date.now(), later: () => () => {} },
      log: (l) => lines.push(l),
      scheduler: null,
      readOnly: "all",
      installRoot: root,
    });
    expect(checks.state().hubUpdate).toBeNull();
    expect(checks.state().hubUpdate).toBeNull();
    expect(lines).toEqual([
      `updates: ${join(root, "launch.json")} does not read (not a JSON object)`,
    ]);
  }
});
