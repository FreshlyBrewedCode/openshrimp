import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hubTarballFile, RELEASE_REPOSITORY } from "@openshrimp/protocol";
import { DownloadError, downloadVerified, type FetchPolicy } from "./fetch-verify.ts";
import {
  CURRENT,
  healthMark,
  installedReleases,
  isProven,
  launchWords,
  LAUNCHER_FILE,
  LAUNCHER_IN_RELEASE,
  linkedRelease,
  pointLink,
  PREVIOUS,
  prune,
  RELEASES,
  readLaunch,
  readTrial,
  RUNTIMES,
  shellReads,
  TRIAL_FILE,
  writeAtomic,
  writeLauncherFrom,
  writeTrial,
} from "./install-root.ts";
import { hubAsset, isVerifiedIndex, runtimeAsset, type VerifiedIndex } from "./verified.ts";
import { zipEntries, zipRead } from "./zip.ts";

/**
 * Installing a verified release into an install root (docs/agents/releases.md, "Installing a
 * release"; epic #227, #236). The first install (`openshrimp hub install`) and a release hub's
 * own update take the same path. Each step either succeeds or leaves the running hub and
 * `current` as they were:
 *
 * 1. **Take a verified index.** Only a `VerifiedIndex` (verified.ts) gets in, and every file is
 *    fetched as a `VerifiedAsset` made from it: no size or hash from anywhere else.
 * 2. **Download** the tarball and, when it is not there yet, Bun for this target (`runtimes/`),
 *    each checked against the index's size and SHA-256 before anything reads it.
 * 3. **Unpack** with Bun's own archive support (`Bun.Archive`) into a new folder
 *    (`releases/.new-<version>-<random>`), never over an existing release; an entry outside the
 *    one top folder `openshrimp-hub-<version>/` refuses the whole tarball. Its stamp must be the
 *    index's version and order.
 * 4. **Install the dependencies** with the release's own Bun and exactly the flags the install
 *    test proves (`--frozen-lockfile --production --ignore-scripts --filter @openshrimp/hub`).
 * 5. **`selfcheck`** with that Bun: every part in place, and a release.
 * 6. **Switch:** the folder becomes `releases/<version>`; the trial record is written (when a
 *    release ran before: it is the one to go back to, `previous`); the launcher is copied from
 *    the new release; `current` is pointed at it with a rename (atomic). Then the newest two
 *    releases are kept, plus `current` and `previous`.
 *
 * The caller then exits 75 (a hub under the launcher: "start the new current"), or tells the
 * owner how to start it. Going back is the launcher's (launcher.sh).
 */

export type InstallStep =
  | "check"
  | "lock"
  | "download"
  | "runtime"
  | "unpack"
  | "dependencies"
  | "selfcheck"
  | "switch";

export type InstallResult =
  | {
      ok: true;
      version: string;
      /** The release it replaced as `current` (null for the first install). */
      from: string | null;
      /** A release ran before: the new one is on trial (the launcher goes back if it fails). */
      trial: boolean;
      removed: string[];
    }
  | { ok: false; step: InstallStep; message: string };

export interface InstallOptions {
  root: string;
  index: VerifiedIndex;
  /** How files are fetched (tests: a fake GitHub; `--dev --from`: a folder or an address). */
  policy?: FetchPolicy;
  repo?: string;
  /** The runtime's target (`linux-x64`); default this machine's (`runtimeTarget`). */
  target?: string | null;
  /** `OPENSHRIMP_BUN`: a Bun of the release's version to use instead of the index's. */
  bun?: string;
  /** The environment of `bun install` and `selfcheck` (default this process's, minus OPENSHRIMP_*). */
  env?: Record<string, string>;
  log?: (line: string) => void;
  /** How long `bun install` may take (default 15 minutes). */
  installTimeoutMs?: number;
  /** How long one download may take, the body included (default 10 minutes). */
  downloadTimeoutMs?: number;
  /** Tests: runs after a stale lock was judged stale, before it is removed (another install's turn). */
  onStaleLock?: () => void;
}

/** Bun's target for this machine, as a release index names it, or null when there is none. */
export function runtimeTarget(platform = process.platform, arch = process.arch): string | null {
  if (platform !== "linux") return null;
  return arch === "x64" ? "linux-x64" : arch === "arm64" ? "linux-arm64" : null;
}

/** The exact flags a release's dependencies are installed with (the install test's). */
export const INSTALL_ARGS = [
  "install",
  "--frozen-lockfile",
  "--production",
  "--ignore-scripts",
  "--filter",
  "@openshrimp/hub",
];

/** The most a tarball may unpack to, and the most entries (a release is about 5 MB, 230 files). */
export const UNPACK_MAX_BYTES = 256 * 1024 * 1024;
export const UNPACK_MAX_FILES = 20_000;
/** The most Bun's binary may be. */
const RUNTIME_BIN_MAX = 512 * 1024 * 1024;

class Refused extends Error {
  constructor(
    readonly step: InstallStep,
    message: string,
  ) {
    super(message);
  }
}

/** The environment for a release's own processes: this one's, without the hub's settings. */
export function cleanEnv(env: Record<string, string | undefined> = process.env) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env))
    if (v !== undefined && !k.startsWith("OPENSHRIMP_")) out[k] = v;
  return out;
}

/** Runs a command; its exit code and its output (both streams, the end of it), with a time-out. */
async function run(
  cmd: string[],
  o: { cwd?: string; env: Record<string, string>; timeoutMs: number },
): Promise<{ code: number | null; out: string }> {
  let p: ReturnType<typeof Bun.spawn>;
  try {
    p = Bun.spawn(cmd, {
      ...(o.cwd ? { cwd: o.cwd } : {}),
      env: o.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (e) {
    return { code: null, out: (e as Error).message };
  }
  const timer = setTimeout(() => p.kill("SIGKILL"), o.timeoutMs);
  try {
    const [out, err] = await Promise.all([
      new Response(p.stdout as ReadableStream).text(),
      new Response(p.stderr as ReadableStream).text(),
      p.exited,
    ]);
    return { code: p.exitCode, out: `${out}${err}`.trim().slice(-4000) };
  } finally {
    clearTimeout(timer);
  }
}

/** A runtime's `--version`, or null when it does not run. */
export async function bunVersionOf(bun: string): Promise<string | null> {
  const r = await run([bun, "--version"], { env: cleanEnv(), timeoutMs: 30_000 });
  return r.code === 0 ? r.out.trim() : null;
}

/** Whether the process a lock file names runs still. */
function lockAlive(text: string): boolean {
  const pid = Number(text.trim().split(/\s+/)[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * One install at a time per root: `install.lock` names the process (and a token of this take).
 * A dead process's lock is taken over only while it still says what was judged stale, and a
 * lock is ours only if it still says our token once made: two installs that find the same stale
 * lock cannot both go on.
 */
function lock(root: string, onStale?: () => void): () => void {
  const file = join(root, "install.lock");
  const mine = `${process.pid} ${randomBytes(6).toString("hex")}\n`;
  const read = () => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx", 0o644);
      writeSync(fd, mine);
      closeSync(fd);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const seen = read();
      if (seen === null) continue;
      if (lockAlive(seen))
        throw new Refused(
          "lock",
          `another install runs in ${root} (process ${seen.trim().split(/\s+/)[0]}); if none does, delete ${file}`,
        );
      onStale?.();
      // Removed only while it says what was judged stale (another install may have taken it).
      if (read() === seen) rmSync(file, { force: true });
      continue;
    }
    if (read() !== mine)
      throw new Refused(
        "lock",
        `another install took ${file} at the same time; nothing was changed`,
      );
    return () => {
      if (read() === mine) rmSync(file, { force: true });
    };
  }
  const other = read();
  if (other !== null && lockAlive(other))
    throw new Refused(
      "lock",
      `another install runs in ${root} (process ${other.trim().split(/\s+/)[0]}); if none does, delete ${file}`,
    );
  throw new Refused("lock", `${file} could not be taken`);
}

/** A tarball entry's path inside the top folder, or why it is refused. */
export function entryPath(name: string, top: string): string | null {
  if (!name.startsWith(`${top}/`)) return null;
  const rest = name.slice(top.length + 1);
  if (!rest || rest.includes("\\") || rest.includes("\0")) return null;
  const parts = rest.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  return rest;
}

/**
 * Unpacks a release's tarball into `into` (which must not exist): every entry under the one top
 * folder `openshrimp-hub-<version>/`, files only, written by this code (never by an extraction
 * that could follow a link or leave the folder).
 */
export async function unpackRelease(
  tarball: Uint8Array,
  version: string,
  into: string,
): Promise<number> {
  let files: Map<string, Blob>;
  try {
    files = (await new Bun.Archive(tarball).files()) as Map<string, Blob>;
  } catch (e) {
    throw new Refused("unpack", `the tarball does not read: ${(e as Error).message}`);
  }
  const top = `openshrimp-hub-${version}`;
  if (files.size === 0) throw new Refused("unpack", "the tarball is empty");
  if (files.size > UNPACK_MAX_FILES)
    throw new Refused("unpack", `the tarball holds ${files.size} files, more than a release has`);
  let bytes = 0;
  const plan: [string, Blob][] = [];
  for (const [name, blob] of files) {
    const rest = entryPath(name, top);
    if (rest === null)
      throw new Refused(
        "unpack",
        `the tarball has an entry outside ${top}/ ("${name.slice(0, 120)}"): refused, nothing unpacked`,
      );
    bytes += blob.size;
    if (bytes > UNPACK_MAX_BYTES)
      throw new Refused("unpack", "the tarball unpacks to more than a release may be");
    plan.push([rest, blob]);
  }
  mkdirSync(into, { mode: 0o755 });
  for (const [rest, blob] of plan) {
    const file = join(into, rest);
    mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
    writeFileSync(file, new Uint8Array(await blob.arrayBuffer()), { mode: 0o644, flag: "wx" });
  }
  return plan.length;
}

/** The release's stamp in an unpacked folder, checked against the index. */
function checkStamp(dir: string, index: VerifiedIndex): void {
  let s: { version?: unknown; order?: unknown; runtime?: { bun?: unknown } };
  try {
    s = JSON.parse(readFileSync(join(dir, "RELEASE.json"), "utf8")) as typeof s;
  } catch {
    throw new Refused("unpack", "the tarball holds no RELEASE.json that reads");
  }
  if (s.version !== index.version || s.order !== index.order)
    throw new Refused(
      "unpack",
      `the tarball's RELEASE.json says ${String(s.version)} (order ${String(s.order)}), not the index's ${index.version} (order ${index.order})`,
    );
  if (s.runtime?.bun !== index.runtime.bun)
    throw new Refused(
      "unpack",
      `the tarball is made for Bun ${String(s.runtime?.bun)}, the index names Bun ${index.runtime.bun}`,
    );
}

/** Bun for the release: `runtimes/bun-<v>/bun`, downloaded and checked when it is not there. */
async function runtime(
  o: InstallOptions,
  policy: FetchPolicy,
  log: (l: string) => void,
  made: string[],
) {
  const want = o.index.runtime.bun;
  if (o.bun) {
    const have = await bunVersionOf(o.bun);
    if (have !== want)
      throw new Refused(
        "runtime",
        have === null
          ? `OPENSHRIMP_BUN (${o.bun}) does not run`
          : `OPENSHRIMP_BUN (${o.bun}) is Bun ${have}, but ${o.index.version} is made for Bun ${want}`,
      );
    return o.bun;
  }
  if (!/^\d+\.\d+\.\d+$/.test(want)) throw new Refused("runtime", `"${want}" is not a Bun version`);
  const dir = join(o.root, RUNTIMES, `bun-${want}`);
  const bin = join(dir, "bun");
  if (existsSync(bin)) {
    const have = await bunVersionOf(bin);
    if (have === want) return bin;
    throw new Refused(
      "runtime",
      have === null
        ? `${bin} does not run here (on NixOS without nix-ld, set OPENSHRIMP_BUN to a Bun ${want} from Nix)`
        : `${bin} is Bun ${have}, not ${want}: remove ${dir} and install again`,
    );
  }
  const target = o.target === undefined ? runtimeTarget() : o.target;
  if (!target)
    throw new Refused(
      "runtime",
      `no Bun for ${process.platform}-${process.arch} in any release yet`,
    );
  const asset = runtimeAsset(o.index, target);
  if (!asset) throw new Refused("runtime", `${o.index.version} names no Bun for ${target}`);
  mkdirSync(join(o.root, "downloads"), { recursive: true });
  const zipFile = join(o.root, "downloads", `bun-${want}-${target}.zip`);
  made.push(zipFile);
  log(`downloading Bun ${want} for ${target} (${(asset.size / 1e6).toFixed(1)} MB)`);
  try {
    await downloadVerified(asset, zipFile, policy);
  } catch (e) {
    throw new Refused("runtime", (e as Error).message);
  }
  const zip = new Uint8Array(readFileSync(zipFile));
  let binBytes: Uint8Array;
  try {
    const entries = zipEntries(zip).filter((e) => /^[^/]+\/bun$/.test(e.name));
    if (entries.length !== 1)
      throw new Error(`the zip holds ${entries.length} files named <folder>/bun, not one`);
    binBytes = zipRead(zip, entries[0]!, RUNTIME_BIN_MAX);
  } catch (e) {
    throw new Refused("runtime", `Bun's zip does not read: ${(e as Error).message}`);
  } finally {
    rmSync(zipFile, { force: true });
  }
  const staging = join(o.root, RUNTIMES, `.new-bun-${want}-${randomBytes(4).toString("hex")}`);
  made.push(staging);
  mkdirSync(staging, { recursive: true, mode: 0o755 });
  try {
    writeFileSync(join(staging, "bun"), binBytes, { mode: 0o755 });
    chmodSync(join(staging, "bun"), 0o755);
    const have = await bunVersionOf(join(staging, "bun"));
    if (have !== want)
      throw new Refused(
        "runtime",
        have === null
          ? `Bun ${want} for ${target} does not run here (on NixOS without nix-ld, set OPENSHRIMP_BUN to a Bun ${want} from Nix)`
          : `the Bun in the zip says it is ${have}, not ${want}`,
      );
    renameSync(staging, dir);
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw e;
  }
  return bin;
}

/** Installs a verified release into `o.root` and switches `current` to it (see above). */
export async function installRelease(o: InstallOptions): Promise<InstallResult> {
  const log = o.log ?? (() => {});
  const policy: FetchPolicy = {
    ...o.policy,
    timeoutMs: o.downloadTimeoutMs ?? o.policy?.timeoutMs ?? 10 * 60_000,
  };
  const index = o.index;
  let unlock: (() => void) | null = null;
  let staging: string | null = null;
  let step: InstallStep = "check";
  // What this install made (removed again when it stops short): never anything it did not make,
  // so a refused install leaves another's files alone.
  const made: string[] = [];
  let emptyDirs: string | null = null;
  let madeDownloads = false;
  try {
    if (!isVerifiedIndex(index))
      throw new Refused(
        "check",
        "not a verified index: only a release whose signature checked out is installed",
      );
    const version = index.version;
    mkdirSync(join(o.root, RELEASES), { recursive: true, mode: 0o755 });
    step = "lock";
    unlock = lock(o.root, o.onStaleLock);
    step = "check";
    const current = linkedRelease(o.root, CURRENT);
    const installed = installedReleases(o.root);
    const running = installed.find((r) => r.version === current) ?? null;
    if (current === version)
      throw new Refused("check", `${version} is already the current release in ${o.root}`);
    // One release at a time: the way back must be a release that proved itself, and the
    // release that runs must stay. So no install while a release is on trial, and none while
    // `current` has not proved itself (installed, but not run under the launcher yet).
    const trial = readTrial(o.root);
    // A release that failed its trial with nothing to go back to: the launcher starts it no
    // more, and an install over it is how the owner gets out (with no trial: nothing proven to
    // go back to, as at a first install).
    const failed = trial !== null && trial.version === current && Boolean(trial.failed);
    if (trial && trial.version === current && !failed)
      throw new Refused(
        "check",
        `${current} is on trial (installed over ${trial.from ?? "nothing"}): it must prove itself healthy, or the launcher goes back, before another release is installed. Restart the hub to start its trial`,
      );
    if (failed)
      log(
        `${current} failed its trial (${trial.failed}) with nothing to go back to: installing over it`,
      );
    else if (trial || existsSync(join(o.root, TRIAL_FILE))) {
      // A trial record for a release that is not current, found under the install lock: an
      // install that was cut short before its switch. It names nothing to try.
      rmSync(join(o.root, TRIAL_FILE), { force: true });
      log("removed a trial record an earlier install left behind");
    }
    if (current && !failed && !isProven(o.root, current))
      throw new Refused(
        "check",
        `${current} is current but has not proved itself yet (no health mark: it has not run under the launcher for 2 minutes). Start it first (the unit, or ${join(o.root, LAUNCHER_FILE)} serve); then install the next release`,
      );
    const there = join(o.root, RELEASES, version);
    if (existsSync(there)) {
      // Not current (checked above). Either it went back (it stays until pruned, and is not
      // installed again: it failed here), or an install was cut short at its switch. Which one,
      // launch.json says when it was the last trial.
      const last = readLaunch(o.root);
      const back =
        last !== null &&
        typeof last !== "string" &&
        last.version === version &&
        last.outcome !== "updated"
          ? last
          : null;
      throw new Refused(
        "check",
        back
          ? `${version} went back here on ${new Date(back.at).toISOString()} (${launchWords(back)}); it stays in ${there} and is not installed again. To try it once more, delete that folder`
          : `${there} is there, but ${version} is not current and never proved itself: an install was cut short at its switch, or it went back before the last update. A release is never installed over a folder: delete ${there} to install it again`,
      );
    }
    if (running && index.order <= running.order)
      throw new Refused(
        "check",
        `${version} (order ${index.order}) is not newer than the current ${running.version} (order ${running.order})`,
      );
    if (running && running.order < index.minHubOrder)
      throw new Refused(
        "check",
        `${version} may be installed only over a hub of order ${index.minHubOrder} or newer; ${running.version} is ${running.order}: install the releases between first`,
      );

    step = "download";
    // 2. Download, check.
    madeDownloads = !existsSync(join(o.root, "downloads"));
    mkdirSync(join(o.root, "downloads"), { recursive: true, mode: 0o755 });
    const tarFile = join(o.root, "downloads", hubTarballFile(version));
    made.push(tarFile);
    log(`downloading ${hubTarballFile(version)} (${(index.hub.size / 1e6).toFixed(1)} MB)`);
    try {
      await downloadVerified(hubAsset(index, o.repo ?? RELEASE_REPOSITORY), tarFile, policy);
    } catch (e) {
      if (e instanceof DownloadError) throw new Refused("download", e.message);
      throw e;
    }
    step = "runtime";
    const bun = await runtime(o, policy, log, made);

    step = "unpack";
    // 3. Unpack into a new folder.
    staging = join(o.root, RELEASES, `.new-${version}-${randomBytes(4).toString("hex")}`);
    const n = await unpackRelease(new Uint8Array(readFileSync(tarFile)), version, staging);
    rmSync(tarFile, { force: true });
    checkStamp(staging, index);
    log(`unpacked ${n} files`);

    step = "dependencies";
    // 4. Dependencies, with the release's Bun. The release's own processes see no config, data
    // or state dir of this machine: new code meets the real ones only once it is on trial.
    emptyDirs = mkdtempSync(join(tmpdir(), "openshrimp-install-"));
    const env = {
      ...(o.env ?? cleanEnv()),
      OPENSHRIMP_CONFIG_DIR: join(emptyDirs, "config"),
      OPENSHRIMP_DATA_DIR: join(emptyDirs, "data"),
      OPENSHRIMP_STATE_DIR: join(emptyDirs, "state"),
    };
    log("installing the dependencies (bun install, from the release's lockfile)");
    const t0 = Date.now();
    const inst = await run([bun, ...INSTALL_ARGS], {
      cwd: staging,
      env,
      timeoutMs: o.installTimeoutMs ?? 15 * 60_000,
    });
    if (inst.code !== 0)
      throw new Refused(
        "dependencies",
        `bun install failed (${inst.code === null ? "it was stopped" : `exit ${inst.code}`}): ${lastLines(inst.out)}`,
      );
    log(`dependencies installed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

    step = "selfcheck";
    // 5. selfcheck, with that Bun.
    const check = await run([bun, join(staging, "packages/hub/src/cli.ts"), "selfcheck"], {
      cwd: staging,
      env,
      timeoutMs: 120_000,
    });
    if (check.code !== 0 || !check.out.includes("(release)"))
      throw new Refused("selfcheck", `selfcheck failed: ${lastLines(check.out)}`);
    log(lastLines(check.out, 1));
    const launcher = join(staging, LAUNCHER_IN_RELEASE);
    if (!existsSync(launcher) || !statSync(launcher).isFile())
      throw new Refused("selfcheck", `the release has no launcher (${LAUNCHER_IN_RELEASE})`);
    const unread = shellReads(launcher);
    if (unread !== null)
      throw new Refused("selfcheck", `the release's launcher does not read (sh -n: ${unread})`);

    step = "switch";
    // 6. Switch.
    const dir = join(o.root, RELEASES, version);
    renameSync(staging, dir);
    staging = null;
    try {
      rmSync(healthMark(o.root, version), { force: true });
      if (current && !failed) {
        // `current` proved itself (checked above): the way back.
        writeTrial(o.root, { version, from: current, crashes: 0 });
        pointLink(o.root, PREVIOUS, current);
      } else if (failed) {
        // Its record goes with it; `previous` stays what it was.
        rmSync(join(o.root, TRIAL_FILE), { force: true });
      }
      // The launcher of the first install; later ones bring theirs once they proved themselves
      // (adoptLauncher, by the hub): the launcher that can go back is never replaced by one
      // that is on trial.
      if (!existsSync(join(o.root, LAUNCHER_FILE))) {
        writeAtomic(
          join(o.root, LAUNCHER_FILE),
          readFileSync(join(dir, LAUNCHER_IN_RELEASE)),
          0o755,
        );
        chmodSync(join(o.root, LAUNCHER_FILE), 0o755);
        writeLauncherFrom(o.root, version, index.order);
      }
      pointLink(o.root, CURRENT, version);
    } catch (e) {
      // `current` was not switched: the folder goes, and so does the trial record for it.
      if (linkedRelease(o.root, CURRENT) !== version) {
        if (readTrial(o.root)?.version === version)
          rmSync(join(o.root, TRIAL_FILE), { force: true });
        rmSync(dir, { recursive: true, force: true });
      }
      throw new Refused("switch", `the switch to ${version} failed: ${(e as Error).message}`);
    }
    // `current` switched: whatever the pruning meets, the install is done.
    let removed: string[] = [];
    try {
      removed = prune(o.root);
    } catch (e) {
      log(
        `${version} is installed, but removing what is no longer needed stopped: ${(e as Error).message} (the next install tries again)`,
      );
    }
    log(
      current && !failed
        ? `${version} is current (from ${current}); it is on trial until it is healthy`
        : `${version} is current`,
    );
    return { ok: true, version, from: current, trial: current !== null && !failed, removed };
  } catch (e) {
    if (staging) rmSync(staging, { recursive: true, force: true });
    for (const f of made) rmSync(f, { recursive: true, force: true });
    // The downloads folder, when this install made it and nothing else is in it.
    if (madeDownloads)
      try {
        rmdirSync(join(o.root, "downloads"));
      } catch {
        // Not empty, or not there.
      }
    if (e instanceof Refused) return { ok: false, step: e.step, message: e.message };
    return { ok: false, step, message: (e as Error).message };
  } finally {
    if (emptyDirs) rmSync(emptyDirs, { recursive: true, force: true });
    unlock?.();
  }
}

/** The last lines of a command's output, on one line. */
function lastLines(out: string, n = 6): string {
  const lines = out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.slice(-n).join(" / ") || "(no output)";
}
