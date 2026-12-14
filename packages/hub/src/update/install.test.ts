import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hubTarballFile, RELEASE_INDEX_FILE, RELEASE_SIG_FILE } from "@openshrimp/protocol";
import {
  fakeBunScript,
  fakeRelease,
  fakeReleaseFiles,
  type Behavior,
  tarball,
  zip,
} from "../../launcher/fake-root.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import {
  cleanEnv,
  entryPath,
  installRelease,
  runtimeTarget,
  type InstallOptions,
} from "./install.ts";
import {
  CURRENT,
  healthMark,
  installedReleases,
  linkedRelease,
  PREVIOUS,
  pointLink,
  prune,
  readTrial,
  writeHealthMark,
} from "./install-root.ts";
import { verifyIndex, type VerifiedIndex } from "./verified.ts";

// Installing a release into a temp install root, from a fake GitHub (fixture keys, no network):
// a fake release's tarball (as pack-hub.ts packs one) and a fake Bun in a real zip, which answers
// `--version`, stands in for `bun install` and runs the fake release's `selfcheck` with the Bun
// that runs the tests. Every failure leaves `current` as it was.

const key = fixtureKey();
const KEYS = [{ public: key.public, channels: ["stable" as const, "prerelease" as const] }];
const BUN_URL = "https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-linux-x64.zip";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
function temp(what: string) {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-install-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

const bunZip = (o: { installFails?: boolean; says?: string } = {}) =>
  zip({
    "bun-linux-x64/": "",
    "bun-linux-x64/bun": fakeBunScript(o.says ?? "1.4.2", o),
  });

/** A fake GitHub with Bun's zip at Bun's address. */
function world(o: { installFails?: boolean } = {}) {
  const github = new FakeGitHub();
  const zipBytes = bunZip(o);
  github.elsewhere[BUN_URL] = zipBytes;
  return { github, zipBytes, root: temp("root") };
}

/** Publishes a fake release; its verified index. */
async function publish(
  w: ReturnType<typeof world>,
  version: string,
  order: number,
  o: {
    behavior?: Behavior;
    selfcheck?: "ok" | "fail";
    tar?: Uint8Array;
    served?: Record<string, Uint8Array>;
    runtimeBytes?: Uint8Array;
  } = {},
): Promise<VerifiedIndex> {
  const tb =
    o.tar ??
    tarball(
      version,
      fakeReleaseFiles(version, order, o.behavior ?? { mode: "healthy" }, {
        ...(o.selfcheck ? { selfcheck: o.selfcheck } : {}),
      }),
    );
  const files = makeRelease({
    version,
    order,
    key,
    tarball: tb,
    runtime: { url: BUN_URL, bytes: o.runtimeBytes ?? w.zipBytes },
    ...(o.served ? { served: o.served } : {}),
  });
  w.github.add({ version, prerelease: true, files });
  const v = await verifyIndex(files[RELEASE_INDEX_FILE]!, files[RELEASE_SIG_FILE]!, KEYS);
  if (!v.ok) throw new Error(v.message);
  return v.index;
}

const install = (
  w: ReturnType<typeof world>,
  index: VerifiedIndex,
  o: Partial<InstallOptions> = {},
) =>
  installRelease({
    root: w.root,
    index,
    policy: { fetch: w.github.fetch },
    target: "linux-x64",
    env: cleanEnv(),
    ...o,
  });

/** What the launcher and the hub do for a release that proved itself: the mark, no trial. */
function proved(root: string, version: string) {
  writeHealthMark(root, version, 1);
  if (readTrial(root)?.version === version) rmSync(join(root, "trial"));
}

/** What an install that failed must leave: `current` as it was, nothing half-made. */
function untouched(root: string, current: string | null) {
  expect(linkedRelease(root, CURRENT)).toBe(current);
  const rel = existsSync(join(root, "releases")) ? readdirSync(join(root, "releases")) : [];
  expect(rel.filter((n) => n.startsWith("."))).toEqual([]);
  expect(existsSync(join(root, "downloads"))).toBe(false);
  expect(existsSync(join(root, "install.lock"))).toBe(false);
}

describe("installing a release", () => {
  test("the first install: current, the runtime, the launcher, the exact install flags", async () => {
    const w = world();
    const index = await publish(w, "0.4.0-pre.1", 1);
    const lines: string[] = [];
    const r = await install(w, index, { log: (l) => lines.push(l) });
    expect(r).toEqual({
      ok: true,
      version: "0.4.0-pre.1",
      from: null,
      trial: false,
      removed: [],
    });
    expect(linkedRelease(w.root, CURRENT)).toBe("0.4.0-pre.1");
    expect(linkedRelease(w.root, PREVIOUS)).toBeNull();
    expect(readTrial(w.root)).toBeNull();
    const rel = join(w.root, "releases", "0.4.0-pre.1");
    expect(readFileSync(join(rel, "node_modules", ".installed-with"), "utf8").trim()).toBe(
      "install --frozen-lockfile --production --ignore-scripts --filter @openshrimp/hub",
    );
    expect(statSync(join(w.root, "launcher")).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(w.root, "launcher"), "utf8")).toStartWith("#!/bin/sh");
    // Where it came from: a later rollback never brings an older launcher back.
    expect(readFileSync(join(w.root, "launcher.from"), "utf8")).toBe("0.4.0-pre.1 1\n");
    expect(statSync(join(w.root, "runtimes", "bun-1.4.2", "bun")).mode & 0o111).toBeTruthy();
    expect(lines.some((l) => l.includes("(release): all 10 parts are in place"))).toBe(true);
    untouched(w.root, "0.4.0-pre.1");
  });

  test("an update: on trial, previous is the one that ran, Bun is not fetched again", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    proved(w.root, "0.4.0-pre.1");
    writeHealthMark(w.root, "0.4.0-pre.2", 1);
    const zips = () => w.github.requests.filter((u) => u === BUN_URL).length;
    expect(zips()).toBe(1);
    const r = await install(w, await publish(w, "0.4.0-pre.2", 2));
    expect(r).toMatchObject({ ok: true, version: "0.4.0-pre.2", from: "0.4.0-pre.1", trial: true });
    expect(zips()).toBe(1);
    expect(linkedRelease(w.root, CURRENT)).toBe("0.4.0-pre.2");
    expect(linkedRelease(w.root, PREVIOUS)).toBe("0.4.0-pre.1");
    expect(readTrial(w.root)).toEqual({
      version: "0.4.0-pre.2",
      from: "0.4.0-pre.1",
      crashes: 0,
    });
    // A mark left from before is not taken for this trial's.
    expect(existsSync(healthMark(w.root, "0.4.0-pre.2"))).toBe(false);
  });

  test("a tampered tarball: refused before anything is unpacked; current untouched", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    proved(w.root, "0.4.0-pre.1");
    const good = tarball("0.4.0-pre.2", fakeReleaseFiles("0.4.0-pre.2", 2, { mode: "healthy" }));
    const bad = new Uint8Array(good);
    bad[bad.length - 30]! ^= 1;
    const r = await install(
      w,
      await publish(w, "0.4.0-pre.2", 2, {
        tar: good,
        served: { [hubTarballFile("0.4.0-pre.2")]: bad },
      }),
    );
    expect(r).toEqual({
      ok: false,
      step: "download",
      message: "the hub's tarball does not match the release's SHA-256: thrown away",
    });
    untouched(w.root, "0.4.0-pre.1");
    expect(readTrial(w.root)).toBeNull();
    expect(readdirSync(join(w.root, "releases"))).toEqual(["0.4.0-pre.1"]);
  });

  test("a tampered runtime: refused, nothing unpacked; current untouched", async () => {
    const w = world();
    const index = await publish(w, "0.4.0-pre.1", 1);
    const bad = new Uint8Array(w.zipBytes);
    bad[40]! ^= 1;
    w.github.elsewhere[BUN_URL] = bad;
    const r = await install(w, index);
    expect(r).toEqual({
      ok: false,
      step: "runtime",
      message: "Bun 1.4.2 for linux-x64 does not match the release's SHA-256: thrown away",
    });
    untouched(w.root, null);
    expect(existsSync(join(w.root, "runtimes"))).toBe(false);
  });

  test("a failing install of the dependencies: current untouched, the new folder gone", async () => {
    const w = world({ installFails: true });
    const r = await install(w, await publish(w, "0.4.0-pre.1", 1));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.step).toBe("dependencies");
    expect(r.message).toContain("bun install failed (exit 1)");
    expect(r.message).toContain("registry.npmjs.org");
    untouched(w.root, null);
    expect(readdirSync(join(w.root, "releases"))).toEqual([]);
  });

  test("a failing selfcheck: current untouched", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    proved(w.root, "0.4.0-pre.1");
    const r = await install(w, await publish(w, "0.4.0-pre.2", 2, { selfcheck: "fail" }));
    expect(r).toMatchObject({ ok: false, step: "selfcheck" });
    if (!r.ok) expect(r.message).toContain("The speech addon is missing.");
    untouched(w.root, "0.4.0-pre.1");
    expect(readTrial(w.root)).toBeNull();
    expect(readdirSync(join(w.root, "releases"))).toEqual(["0.4.0-pre.1"]);
  });

  test("an entry outside the top folder, or a stamp of another release: nothing unpacked", async () => {
    const w = world();
    const files = fakeReleaseFiles("0.4.0-pre.1", 1, { mode: "healthy" });
    const escape = tarball("0.4.0-pre.1", files, {
      raw: [{ path: "openshrimp-hub-0.4.0-pre.1/../escaped.txt", data: new Uint8Array([1]) }],
    });
    const r = await install(w, await publish(w, "0.4.0-pre.1", 1, { tar: escape }));
    expect(r).toMatchObject({ ok: false, step: "unpack" });
    if (!r.ok) expect(r.message).toContain("an entry outside openshrimp-hub-0.4.0-pre.1/");
    expect(existsSync(join(w.root, "releases", "escaped.txt"))).toBe(false);
    expect(existsSync(join(w.root, "escaped.txt"))).toBe(false);
    untouched(w.root, null);
    // Another release's top folder.
    const other = tarball("0.4.0-pre.2", fakeReleaseFiles("0.4.0-pre.2", 2, { mode: "healthy" }), {
      top: "openshrimp-hub-0.4.0-pre.9",
    });
    const r2 = await install(w, await publish(w, "0.4.0-pre.2", 2, { tar: other }));
    expect(r2).toMatchObject({ ok: false, step: "unpack" });
    if (!r2.ok) expect(r2.message).toContain("an entry outside openshrimp-hub-0.4.0-pre.2/");
    untouched(w.root, null);
    const stamp = tarball("0.4.0-pre.3", fakeReleaseFiles("0.4.0-pre.9", 9, { mode: "healthy" }));
    const r3 = await install(w, await publish(w, "0.4.0-pre.3", 3, { tar: stamp }));
    expect(r3).toEqual({
      ok: false,
      step: "unpack",
      message:
        "the tarball's RELEASE.json says 0.4.0-pre.9 (order 9), not the index's 0.4.0-pre.3 (order 3)",
    });
    untouched(w.root, null);
  });

  test("not newer, already there, or not verified: refused before any download", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.2", 2));
    proved(w.root, "0.4.0-pre.2");
    const before = w.github.requests.length;
    const older = await install(w, await publish(w, "0.4.0-pre.1", 1));
    expect(older).toEqual({
      ok: false,
      step: "check",
      message: "0.4.0-pre.1 (order 1) is not newer than the current 0.4.0-pre.2 (order 2)",
    });
    const again = await install(w, (await publish(w, "0.4.0-pre.3", 3)) as VerifiedIndex);
    expect(again.ok).toBe(true);
    proved(w.root, "0.4.0-pre.3");
    // pre.2 is now previous and kept: installing it again is refused, never done over it.
    const files = makeRelease({ version: "0.4.0-pre.2", order: 2, key });
    const plain = JSON.parse(new TextDecoder().decode(files[RELEASE_INDEX_FILE]!)) as VerifiedIndex;
    const n = w.github.requests.length;
    expect(await install(w, plain)).toEqual({
      ok: false,
      step: "check",
      message: "not a verified index: only a release whose signature checked out is installed",
    });
    expect(w.github.requests.length).toBe(n);
    expect(before).toBeGreaterThan(0);
  });

  test("OPENSHRIMP_BUN of another version: refused in words", async () => {
    const w = world();
    const other = join(temp("bun"), "bun");
    writeFileSync(other, fakeBunScript("1.3.0"), { mode: 0o755 });
    const r = await install(w, await publish(w, "0.4.0-pre.1", 1), { bun: other });
    expect(r).toEqual({
      ok: false,
      step: "runtime",
      message: `OPENSHRIMP_BUN (${other}) is Bun 1.3.0, but 0.4.0-pre.1 is made for Bun 1.4.2`,
    });
    untouched(w.root, null);
  });

  test("another install running: refused; a dead one's lock is taken over", async () => {
    const w = world();
    const index = await publish(w, "0.4.0-pre.1", 1);
    mkdirSync(join(w.root, "releases"), { recursive: true });
    writeFileSync(join(w.root, "install.lock"), `${process.ppid}\n`);
    // The other install's download, under way.
    mkdirSync(join(w.root, "downloads"));
    writeFileSync(join(w.root, "downloads", "openshrimp-hub-0.4.0-pre.7.tar.gz"), "half");
    const r = await install(w, index);
    expect(r).toMatchObject({ ok: false, step: "lock" });
    // Refused: what another install made is not this one's to clean up (#272 review 7).
    expect(readdirSync(join(w.root, "downloads"))).toEqual(["openshrimp-hub-0.4.0-pre.7.tar.gz"]);
    rmSync(join(w.root, "downloads"), { recursive: true });
    writeFileSync(join(w.root, "install.lock"), `${2 ** 22 + 1}\n`);
    expect((await install(w, index)).ok).toBe(true);
  });
  test("one release at a time: no install over a release on trial or not yet proven (#272 review 1)", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    // Installed, never run: not the way back for anything yet.
    const n0 = w.github.requests.length;
    const early = await install(w, await publish(w, "0.4.0-pre.2", 2));
    expect(early).toMatchObject({ ok: false, step: "check" });
    if (!early.ok)
      expect(early.message).toStartWith("0.4.0-pre.1 is current but has not proved itself yet");
    expect(w.github.requests.length).toBe(n0);
    proved(w.root, "0.4.0-pre.1");
    expect((await install(w, await publish(w, "0.4.0-pre.2", 2))).ok).toBe(true);
    // pre.2 on trial (pre.1 still runs): pre.3 is refused, and nothing of the way back changes.
    const n = w.github.requests.length;
    const r = await install(w, await publish(w, "0.4.0-pre.3", 3));
    expect(r).toMatchObject({ ok: false, step: "check" });
    if (!r.ok)
      expect(r.message).toStartWith("0.4.0-pre.2 is on trial (installed over 0.4.0-pre.1)");
    expect(w.github.requests.length).toBe(n);
    expect(readTrial(w.root)).toEqual({ version: "0.4.0-pre.2", from: "0.4.0-pre.1", crashes: 0 });
    expect(linkedRelease(w.root, PREVIOUS)).toBe("0.4.0-pre.1");
    expect(readdirSync(join(w.root, "releases")).sort()).toEqual(["0.4.0-pre.1", "0.4.0-pre.2"]);
    // Once pre.2 proved itself, pre.3 comes; previous is pre.2, the one that proved itself.
    proved(w.root, "0.4.0-pre.2");
    expect((await install(w, await publish(w, "0.4.0-pre.3", 3))).ok).toBe(true);
    expect(linkedRelease(w.root, PREVIOUS)).toBe("0.4.0-pre.2");
  });

  test("a trial record an install cut short left behind: cleared under the lock", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    proved(w.root, "0.4.0-pre.1");
    // Written for pre.9, never switched to.
    writeFileSync(join(w.root, "trial"), "version=0.4.0-pre.9\nfrom=0.4.0-pre.1\ncrashes=0\n");
    const lines: string[] = [];
    const r = await install(w, await publish(w, "0.4.0-pre.2", 2), { log: (l) => lines.push(l) });
    expect(r.ok).toBe(true);
    expect(lines).toContain("removed a trial record an earlier install left behind");
    expect(readTrial(w.root)?.version).toBe("0.4.0-pre.2");
  });

  test("the release's processes see no config, data or state dir of this machine (#272 review 11)", async () => {
    const w = world();
    const env = {
      ...cleanEnv(),
      OPENSHRIMP_CONFIG_DIR: "/nonexistent/real-config",
      OPENSHRIMP_DATA_DIR: "/nonexistent/real-data",
      OPENSHRIMP_STATE_DIR: "/nonexistent/real-state",
    };
    expect((await install(w, await publish(w, "0.4.0-pre.1", 1), { env })).ok).toBe(true);
    const rel = join(w.root, "releases", "0.4.0-pre.1");
    const seen = readFileSync(join(rel, "node_modules", ".env-seen"), "utf8");
    const check = JSON.parse(readFileSync(join(rel, "selfcheck-env.json"), "utf8")) as Record<
      string,
      string
    >;
    for (const name of ["OPENSHRIMP_CONFIG_DIR", "OPENSHRIMP_DATA_DIR", "OPENSHRIMP_STATE_DIR"]) {
      const inInstall = new RegExp(`^${name}=(.*)$`, "m").exec(seen)?.[1];
      expect(inInstall).toStartWith(join(tmpdir(), "openshrimp-install-"));
      expect(check[name]).toBe(inInstall!);
      // Gone again after the install.
      expect(existsSync(inInstall!)).toBe(false);
    }
    expect(seen).not.toContain("/nonexistent/");
  });

  test("the launcher: the first install's; never replaced by a release on trial (#272 review 5)", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    proved(w.root, "0.4.0-pre.1");
    const first = readFileSync(join(w.root, "launcher"), "utf8");
    // pre.2 brings another launcher: the one that can go back stays until pre.2 proved itself.
    const files = fakeReleaseFiles("0.4.0-pre.2", 2, { mode: "healthy" });
    files["packages/hub/launcher/launcher.sh"] = `${first}\n# pre.2's change\n`;
    expect(
      (await install(w, await publish(w, "0.4.0-pre.2", 2, { tar: tarball("0.4.0-pre.2", files) })))
        .ok,
    ).toBe(true);
    expect(readFileSync(join(w.root, "launcher"), "utf8")).toBe(first);
    // A release whose launcher the shell cannot read is refused before the switch.
    proved(w.root, "0.4.0-pre.2");
    const broken = fakeReleaseFiles("0.4.0-pre.3", 3, { mode: "healthy" });
    broken["packages/hub/launcher/launcher.sh"] = "#!/bin/sh\nif then fi (\n";
    const r = await install(
      w,
      await publish(w, "0.4.0-pre.3", 3, { tar: tarball("0.4.0-pre.3", broken) }),
    );
    expect(r).toMatchObject({ ok: false, step: "selfcheck" });
    if (!r.ok) expect(r.message).toStartWith("the release's launcher does not read (sh -n:");
    untouched(w.root, "0.4.0-pre.2");
  });
});

describe("installing a release (#272 review2)", () => {
  test("two installs that find the same stale lock: only one goes on (10)", async () => {
    const w = world();
    const index = await publish(w, "0.4.0-pre.1", 1);
    mkdirSync(join(w.root, "releases"), { recursive: true });
    writeFileSync(join(w.root, "install.lock"), `${2 ** 22 + 1}\n`);
    // Between this install's judging the lock stale and removing it, another took it over.
    const r = await install(w, index, {
      onStaleLock: () => writeFileSync(join(w.root, "install.lock"), `${process.ppid} other\n`),
    });
    expect(r).toMatchObject({ ok: false, step: "lock" });
    if (!r.ok) expect(r.message).toContain(`process ${process.ppid}`);
    expect(readFileSync(join(w.root, "install.lock"), "utf8")).toBe(`${process.ppid} other\n`);
    expect(linkedRelease(w.root, CURRENT)).toBeNull();
  });

  test("a folder of the release there already: the case and the folder are named (11)", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    proved(w.root, "0.4.0-pre.1");
    // A switch cut short: the folder is there, current is not it, it never proved itself.
    const there = join(w.root, "releases", "0.4.0-pre.2");
    mkdirSync(there);
    const index = await publish(w, "0.4.0-pre.2", 2);
    const cut = await install(w, index);
    expect(cut).toMatchObject({ ok: false, step: "check" });
    if (!cut.ok) {
      expect(cut.message).toContain("an install was cut short at its switch");
      expect(cut.message).toContain(`delete ${there} to install it again`);
    }
    // One that went back: launch.json says so.
    writeFileSync(
      join(w.root, "launch.json"),
      '{"v":1,"writtenBy":"launcher","outcome":"went-back","version":"0.4.0-pre.2","from":"0.4.0-pre.1","why":"crashed","at":1800000000}\n',
    );
    const back = await install(w, index);
    if (!back.ok) {
      expect(back.message).toStartWith("0.4.0-pre.2 went back here on 2027-01-15T08:00:00.000Z");
      expect(back.message).toContain("it stopped twice before it was healthy");
    } else throw new Error("installed over a release that went back");
    // Deleted by the owner: installed.
    rmSync(there, { recursive: true });
    expect((await install(w, index)).ok).toBe(true);
  });

  test("a pruning that fails after the switch: the install is done all the same (9)", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    proved(w.root, "0.4.0-pre.1");
    // Something the prune removes, and cannot.
    const junk = join(w.root, "releases", "junk", "locked");
    mkdirSync(junk, { recursive: true });
    writeFileSync(join(junk, "file"), "x");
    chmodSync(junk, 0o500);
    cleanups.push(() => chmodSync(junk, 0o755));
    const lines: string[] = [];
    const r = await install(w, await publish(w, "0.4.0-pre.2", 2), { log: (l) => lines.push(l) });
    expect(r).toMatchObject({ ok: true, version: "0.4.0-pre.2", trial: true });
    expect(linkedRelease(w.root, CURRENT)).toBe("0.4.0-pre.2");
    if (process.getuid?.() !== 0)
      expect(lines.some((l) => l.includes("removing what is no longer needed stopped"))).toBe(true);
  });

  test("over a release that failed its trial with nothing to go back to: installed, no trial (2)", async () => {
    const w = world();
    await install(w, await publish(w, "0.4.0-pre.1", 1));
    // The launcher's mark: pre.1 failed, nothing to go back to.
    writeFileSync(join(w.root, "trial"), "version=0.4.0-pre.1\nfrom=\ncrashes=2\nfailed=crashed\n");
    expect(readTrial(w.root)).toEqual({
      version: "0.4.0-pre.1",
      from: null,
      crashes: 2,
      failed: "crashed",
    });
    const lines: string[] = [];
    const r = await install(w, await publish(w, "0.4.0-pre.2", 2), { log: (l) => lines.push(l) });
    expect(r).toMatchObject({
      ok: true,
      version: "0.4.0-pre.2",
      from: "0.4.0-pre.1",
      trial: false,
    });
    expect(lines).toContain(
      "0.4.0-pre.1 failed its trial (crashed) with nothing to go back to: installing over it",
    );
    expect(readTrial(w.root)).toBeNull();
    expect(linkedRelease(w.root, PREVIOUS)).toBeNull();
    expect(linkedRelease(w.root, CURRENT)).toBe("0.4.0-pre.2");
  });
});

describe("pruning", () => {
  test("the newest two, plus current and previous; runtimes and marks no release needs go", async () => {
    const w = world();
    for (const [v, o] of [
      ["0.4.0-pre.1", 1],
      ["0.4.0-pre.2", 2],
      ["0.4.0-pre.3", 3],
    ] as const) {
      expect((await install(w, await publish(w, v, o))).ok).toBe(true);
      proved(w.root, v);
    }
    // After three installs: the newest two (also current and previous).
    expect(installedReleases(w.root).map((r) => r.version)).toEqual(["0.4.0-pre.3", "0.4.0-pre.2"]);
    expect(readdirSync(join(w.root, "health")).sort()).toEqual([
      "0.4.0-pre.2.ok",
      "0.4.0-pre.3.ok",
    ]);
    // pre.3 went back to pre.2 (the launcher's switch), then pre.4 comes: pre.2 runs, so it stays.
    pointLink(w.root, CURRENT, "0.4.0-pre.2");
    rmSync(healthMark(w.root, "0.4.0-pre.3"));
    expect((await install(w, await publish(w, "0.4.0-pre.4", 4))).ok).toBe(true);
    expect(installedReleases(w.root).map((r) => r.version)).toEqual([
      "0.4.0-pre.4",
      "0.4.0-pre.3",
      "0.4.0-pre.2",
    ]);
    expect(linkedRelease(w.root, PREVIOUS)).toBe("0.4.0-pre.2");
    // A runtime no release names, a folder a cut-short install left: gone at the next prune.
    mkdirSync(join(w.root, "runtimes", "bun-1.3.0"), { recursive: true });
    mkdirSync(join(w.root, "releases", ".new-0.4.0-pre.5-abcd"), { recursive: true });
    expect(prune(w.root).sort()).toEqual(["releases/.new-0.4.0-pre.5-abcd", "runtimes/bun-1.3.0"]);
    expect(readdirSync(join(w.root, "runtimes"))).toEqual(["bun-1.4.2"]);
  });

  test("the newest release that proved itself is never pruned (#272 review 1)", () => {
    const root = temp("prune");
    for (const [v, o] of [
      ["0.4.0-pre.1", 1],
      ["0.4.0-pre.2", 2],
      ["0.4.0-pre.3", 3],
      ["0.4.0-pre.4", 4],
    ] as const)
      fakeRelease(root, v, o, { mode: "healthy" });
    writeHealthMark(root, "0.4.0-pre.1", 1);
    pointLink(root, PREVIOUS, "0.4.0-pre.3");
    pointLink(root, CURRENT, "0.4.0-pre.4");
    expect(prune(root)).toEqual(["releases/0.4.0-pre.2"]);
    expect(readdirSync(join(root, "health"))).toEqual(["0.4.0-pre.1.ok"]);
  });
});

test("the runtime's target, the tarball's paths", () => {
  expect(runtimeTarget("linux", "x64")).toBe("linux-x64");
  expect(runtimeTarget("linux", "arm64")).toBe("linux-arm64");
  expect(runtimeTarget("darwin", "arm64")).toBeNull();
  const top = "openshrimp-hub-0.4.0";
  expect(entryPath(`${top}/packages/hub/src/cli.ts`, top)).toBe("packages/hub/src/cli.ts");
  for (const bad of [
    `${top}/../x`,
    `${top}/a/../../x`,
    `${top}/./x`,
    `${top}//x`,
    `${top}`,
    `${top}/`,
    "/etc/passwd",
    `other/${top}/x`,
    `${top}x/y`,
    `${top}/a\\b`,
  ])
    expect(entryPath(bad, top)).toBeNull();
});
