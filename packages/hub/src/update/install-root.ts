import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseVersion } from "../version.ts";

/**
 * A release install's root (docs/agents/releases.md, "Installing a release"; epic #227, #236):
 *
 * ```
 * <root>/                     OPENSHRIMP_HOME, else $XDG_DATA_HOME/openshrimp-hub (~/.local/share/openshrimp-hub)
 *   launcher                  the launcher (POSIX sh): the first install's, then the newest proven release's
 *   launcher.previous         the launcher before (kept when a proven release's replaced it)
 *   launcher.pid              the launcher that runs (pid and start time; one per root)
 *   runtimes/bun-<v>/bun      Bun's official binary, once per version
 *   releases/<version>/       an unpacked release with its node_modules (the newest two kept, plus the running one)
 *   current -> releases/<v>   what the launcher runs
 *   previous -> releases/<v>  what it goes back to
 *   trial                     the release on trial (written by the hub at the switch; key=value lines)
 *   launch.json               what became of the last trial (written by the launcher)
 *   health/<version>.ok       a release's health mark (written by that hub once healthy; nothing else)
 * ```
 *
 * The config, data and state dirs are elsewhere and stay where they are: a release install uses
 * the same ones as a checkout did, so pairings, tokens, the secret store and the data move with
 * no copy.
 */

export const RELEASES = "releases";
export const RUNTIMES = "runtimes";
export const HEALTH = "health";
export const CURRENT = "current";
export const PREVIOUS = "previous";
export const TRIAL_FILE = "trial";
export const LAUNCH_FILE = "launch.json";
export const LAUNCHER_FILE = "launcher";
/** Where the launcher is in a release (and in a checkout). */
export const LAUNCHER_IN_RELEASE = "packages/hub/launcher/launcher.sh";
/** What the hub exits with to have the launcher start the new `current`. */
export const EXIT_RESTART = 75;
/** The launcher's own exit code when it has nothing it can run (the unit does not restart it). */
export const EXIT_CANNOT = 78;

/** The install root: `OPENSHRIMP_HOME`, else `$XDG_DATA_HOME/openshrimp-hub`. */
export function installRoot(env: Record<string, string | undefined> = process.env): string {
  if (env.OPENSHRIMP_HOME) return env.OPENSHRIMP_HOME;
  const data = env.XDG_DATA_HOME || join(env.HOME || homedir(), ".local", "share");
  return join(data, "openshrimp-hub");
}

/**
 * The hub runs under a launcher (it set `OPENSHRIMP_LAUNCHER=1` and `OPENSHRIMP_HOME`): the
 * install root, unresolved (Bun resolves the `current` link for `import.meta.dir`; this path does
 * not, so what is registered with it survives pruning). Null otherwise.
 */
export function launchedFrom(env: Record<string, string | undefined> = process.env): string | null {
  return env.OPENSHRIMP_LAUNCHER === "1" && env.OPENSHRIMP_HOME ? env.OPENSHRIMP_HOME : null;
}

/** A release folder's name is its version: a release version, nothing else. */
export const isReleaseName = (name: string): boolean => parseVersion(name) !== null;

/** The release a link (`current`, `previous`) points at, or null. */
export function linkedRelease(root: string, link: string): string | null {
  let target: string;
  try {
    target = readlinkSync(join(root, link));
  } catch {
    return null;
  }
  const m = /^releases\/([^/]+)$/.exec(target);
  return m && isReleaseName(m[1]!) && existsSync(join(root, RELEASES, m[1]!)) ? m[1]! : null;
}

/** Points `link` at `releases/<version>` atomically: a new link, renamed over the old one. */
export function pointLink(root: string, link: string, version: string): void {
  if (!isReleaseName(version)) throw new Error(`"${version}" is not a release version`);
  const tmp = join(root, `.${link}.${randomBytes(4).toString("hex")}`);
  symlinkSync(`${RELEASES}/${version}`, tmp);
  try {
    renameSync(tmp, join(root, link));
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Writes a file atomically (temp file, fsync, rename), mode `mode`; no temp file left behind. */
export function writeAtomic(file: string, text: string | Uint8Array, mode = 0o644): void {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = openSync(tmp, "wx", mode);
    try {
      writeSync(fd, typeof text === "string" ? Buffer.from(text) : text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

// ---------- the trial and its outcome ----------

export interface Trial {
  version: string;
  from: string | null;
  /** How often it exited before it was healthy (the launcher counts). */
  crashes: number;
  /** Why it failed its trial with nothing to go back to (the launcher's mark), or null. */
  failed?: string | null;
}

/** The trial record, or null (none, or one that does not read). */
export function readTrial(root: string): Trial | null {
  let text: string;
  try {
    text = readFileSync(join(root, TRIAL_FILE), "utf8");
  } catch {
    return null;
  }
  const f = Object.fromEntries(
    text
      .split("\n")
      .map((l) => l.split("="))
      .filter((p) => p.length === 2) as [string, string][],
  );
  if (!f.version || !isReleaseName(f.version)) return null;
  return {
    version: f.version,
    from: f.from && isReleaseName(f.from) ? f.from : null,
    crashes: /^\d+$/.test(f.crashes ?? "") ? Number(f.crashes) : 0,
    ...(f.failed && /^[a-z-]+$/.test(f.failed) ? { failed: f.failed } : {}),
  };
}

/** Writes the trial record the launcher reads (key=value lines: plain sh reads them). */
export function writeTrial(root: string, t: Trial): void {
  writeAtomic(
    join(root, TRIAL_FILE),
    `version=${t.version}\nfrom=${t.from ?? ""}\ncrashes=${t.crashes}\n${t.failed ? `failed=${t.failed}\n` : ""}`,
  );
}

export type LaunchOutcome = "updated" | "went-back" | "failed";
export type LaunchWhy = "crashed" | "no-health" | "runtime" | "record";

/** `launch.json`: what became of the last trial (the launcher writes it, the hub says it). */
export interface LaunchRecord {
  outcome: LaunchOutcome;
  /** The release that was on trial. */
  version: string;
  /** The release it was updated from (and, after going back, runs again). */
  from: string | null;
  why: LaunchWhy | null;
  /** When (ms). */
  at: number;
}

/** The format of `launch.json` this hub reads. */
export const LAUNCH_FORMAT = 1;

/** `launch.json`, or null (none), or a sentence when it is there but does not read. */
export function readLaunch(root: string): LaunchRecord | null | string {
  const file = join(root, LAUNCH_FILE);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return `${file} does not read`;
  }
  // `null`, a number, a list: not a record (taken as none, and said).
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return `${file} does not read (not a JSON object)`;
  const raw = parsed as Record<string, unknown>;
  if (typeof raw.v === "number" && raw.v > LAUNCH_FORMAT)
    return `${file} is in a newer format (${raw.v}) than this hub reads (${LAUNCH_FORMAT}): left as it is`;
  const outcome = raw.outcome;
  const why = raw.why;
  if (
    (outcome !== "updated" && outcome !== "went-back" && outcome !== "failed") ||
    typeof raw.version !== "string" ||
    !isReleaseName(raw.version) ||
    typeof raw.at !== "number"
  )
    return `${file} does not read`;
  return {
    outcome,
    version: raw.version,
    from: typeof raw.from === "string" && isReleaseName(raw.from) ? raw.from : null,
    why:
      why === "crashed" || why === "no-health" || why === "runtime" || why === "record"
        ? why
        : null,
    // The launcher writes seconds (`date +%s`).
    at: raw.at * 1000,
  };
}

const WHY_WORDS: Record<LaunchWhy, string> = {
  crashed: "it stopped twice before it was healthy",
  "no-health": "it was not healthy within 5 minutes",
  runtime: "its runtime (Bun) does not run here",
  record: "its trial record could not be written (a full disk?), so its exits could not be counted",
};

/**
 * A `current` whose trial failed with nothing to go back to (`failed=` in its record): what
 * happened and how to get out, in words (`update status`, `hub install`).
 */
export function failedWords(root: string, t: Trial): string {
  const why = WHY_WORDS[t.failed as LaunchWhy] ?? t.failed ?? "it did not prove itself healthy";
  return `${t.version} is current but failed its trial (${why}) and there was no release to go back to, so the launcher starts it no more. To get out: find why in the hub's log (journalctl --user -u openshrimp-hub), then either remove ${join(root, TRIAL_FILE)} and restart the hub to start ${t.version} once more (not on trial), or install a newer release (openshrimp hub install).`;
}

/** The last hub update in a sentence (log, `update status`, the phone). */
export function launchWords(r: LaunchRecord): string {
  if (r.outcome === "updated")
    return `Updated to ${r.version}${r.from ? ` from ${r.from}` : ""}; it proved itself healthy.`;
  const why = r.why ? WHY_WORDS[r.why] : "it did not prove itself healthy";
  if (r.outcome === "went-back")
    return `Went back from ${r.version} to ${r.from ?? "the release before"}: ${why}.`;
  return `${r.version} failed its trial (${why}) and there was no release to go back to.`;
}

// ---------- the health mark ----------

/** Where a release's health mark is. */
export const healthMark = (root: string, version: string) => join(root, HEALTH, `${version}.ok`);

/** Writes this hub's health mark (the hub, once healthy: nothing else may). */
export function writeHealthMark(root: string, version: string, now: number): void {
  if (!isReleaseName(version)) throw new Error(`"${version}" is not a release version`);
  mkdirSync(join(root, HEALTH), { recursive: true, mode: 0o755 });
  writeAtomic(healthMark(root, version), `${JSON.stringify({ v: 1, version, at: now })}\n`);
}

// ---------- what is installed ----------

export interface InstalledRelease {
  version: string;
  order: number;
  /** The Bun its RELEASE.json names. */
  bun: string | null;
}

/** The releases under `releases/` (complete ones: a folder named by its version, with a stamp). */
export function installedReleases(root: string): InstalledRelease[] {
  const dir = join(root, RELEASES);
  if (!existsSync(dir)) return [];
  const out: InstalledRelease[] = [];
  for (const name of readdirSync(dir)) {
    if (!isReleaseName(name)) continue;
    try {
      const s = JSON.parse(readFileSync(join(dir, name, "RELEASE.json"), "utf8")) as {
        version?: unknown;
        order?: unknown;
        runtime?: { bun?: unknown };
      };
      if (s.version !== name || typeof s.order !== "number") continue;
      out.push({
        version: name,
        order: s.order,
        bun: typeof s.runtime?.bun === "string" ? s.runtime.bun : null,
      });
    } catch {
      // Not a release (or not a whole one): the prune takes it.
    }
  }
  return out.sort((a, b) => b.order - a.order);
}

/** How many releases are kept besides the ones running or to go back to. */
export const KEEP_RELEASES = 2;

/** Whether a release proved itself here (its hub wrote its health mark). */
export const isProven = (root: string, version: string): boolean =>
  existsSync(healthMark(root, version));

/** The newest release (by order) that proved itself, or null. */
export function lastProven(root: string): string | null {
  return installedReleases(root).find((r) => isProven(root, r.version))?.version ?? null;
}

/**
 * Removes what is not needed any more: releases beyond the newest two (by order), except the
 * ones `current` and `previous` point at (an install only runs while `current` is the release
 * that runs, so that one is kept) and the newest one that proved itself; what an install cut
 * short left (`.new-*`, `downloads/`); runtimes no kept release names; health marks of releases
 * that are gone. Runs under the install lock. Returns what was removed, in words.
 */
export function prune(root: string, o: { keep?: number; also?: readonly string[] } = {}): string[] {
  const removed: string[] = [];
  const all = installedReleases(root);
  const keep = new Set<string>(all.slice(0, o.keep ?? KEEP_RELEASES).map((r) => r.version));
  for (const link of [CURRENT, PREVIOUS]) {
    const v = linkedRelease(root, link);
    if (v) keep.add(v);
  }
  const proven = all.find((r) => isProven(root, r.version));
  if (proven) keep.add(proven.version);
  for (const v of o.also ?? []) keep.add(v);
  const rel = join(root, RELEASES);
  if (existsSync(rel))
    for (const name of readdirSync(rel)) {
      if (keep.has(name)) continue;
      rmSync(join(rel, name), { recursive: true, force: true });
      removed.push(`releases/${name}`);
    }
  const bunsKept = new Set(all.filter((r) => keep.has(r.version)).map((r) => `bun-${r.bun}`));
  const rt = join(root, RUNTIMES);
  if (existsSync(rt))
    for (const name of readdirSync(rt)) {
      if (bunsKept.has(name)) continue;
      rmSync(join(rt, name), { recursive: true, force: true });
      removed.push(`runtimes/${name}`);
    }
  const health = join(root, HEALTH);
  if (existsSync(health))
    for (const name of readdirSync(health))
      if (!keep.has(name.replace(/\.ok$/, ""))) rmSync(join(health, name), { force: true });
  if (existsSync(join(root, "downloads")))
    rmSync(join(root, "downloads"), { recursive: true, force: true });
  for (const name of readdirSync(root))
    if (
      /^\.(current|previous|trial|launch\.json|launcher|mvprobe)\./.test(name) &&
      isLeftover(join(root, name))
    )
      rmSync(join(root, name), { force: true });
  return removed;
}

/** A temp file or link a cut-short switch left (never a folder). */
function isLeftover(p: string): boolean {
  try {
    return !lstatSync(p).isDirectory();
  } catch {
    return false;
  }
}

// ---------- the launcher itself ----------

/** Where the launcher before the last one adopted is kept. */
export const LAUNCHER_PREVIOUS = "launcher.previous";
/** The release the launcher in place came from: `<version> <order>` (one line). */
export const LAUNCHER_FROM = "launcher.from";

/** The release the launcher in place came from, or null (not recorded: an older root). */
export function launcherFrom(root: string): { version: string; order: number } | null {
  try {
    const [version, order] = readFileSync(join(root, LAUNCHER_FROM), "utf8").trim().split(/\s+/);
    const n = Number(order);
    return version && isReleaseName(version) && Number.isInteger(n) ? { version, order: n } : null;
  } catch {
    return null;
  }
}

/** Records that the launcher in place came from `version` (of `order`). */
export function writeLauncherFrom(root: string, version: string, order: number): void {
  writeAtomic(join(root, LAUNCHER_FROM), `${version} ${order}\n`);
}

/**
 * Puts the launcher of release `version` in place, when it differs from the one there: only for
 * a release that proved itself (the hub calls this once its health mark is written), and only a
 * launcher that passes `check` (launcher-check.ts: `sh -n`, then its own trial in throwaway roots:
 * healthy, crash → back, never healthy → back). The one there is kept as `launcher.previous`,
 * then the new one is renamed over it (atomic). So a launcher that cannot go back never replaces
 * the one that can, and a launcher change takes effect at the launcher's next start. Only from a
 * release newer (by order) than the one the launcher in place came from (`launcher.from`): going
 * back to an older release, by the launcher or by hand, never brings its older launcher back.
 * Returns what it did, in words, or null when nothing changed.
 */
export async function adoptLauncher(
  root: string,
  version: string,
  check: (file: string) => Promise<string | null> | string | null,
): Promise<string | null> {
  if (!isProven(root, version)) return null;
  const order = installedReleases(root).find((r) => r.version === version)?.order;
  if (order === undefined) return null;
  const origin = launcherFrom(root);
  if (origin !== null && order <= origin.order) return null;
  const from = join(root, RELEASES, version, LAUNCHER_IN_RELEASE);
  const to = join(root, LAUNCHER_FILE);
  let text: Buffer;
  try {
    text = readFileSync(from);
  } catch {
    return `the launcher of ${version} was not found (${from}); the one there stays`;
  }
  let old: Buffer | null = null;
  try {
    old = readFileSync(to);
    if (old.equals(text)) {
      writeLauncherFrom(root, version, order);
      return null;
    }
  } catch {
    // None there yet.
  }
  const tmp = join(root, `.launcher.${randomBytes(4).toString("hex")}`);
  try {
    writeFileSync(tmp, text, { mode: 0o755, flag: "wx" });
    chmodSync(tmp, 0o755);
    const why = await check(tmp);
    if (why !== null) {
      rmSync(tmp, { force: true });
      return `the launcher of ${version} was not put in place (${why}); the one there stays`;
    }
    if (old !== null) writeAtomic(join(root, LAUNCHER_PREVIOUS), old, 0o755);
    renameSync(tmp, to);
    writeLauncherFrom(root, version, order);
  } catch (e) {
    rmSync(tmp, { force: true });
    return `the launcher of ${version} could not be put in place (${(e as Error).message}); the one there stays`;
  }
  return `the launcher of ${version} is in place, after its own trial (it takes effect at the launcher's next start; the one before is ${LAUNCHER_PREVIOUS})`;
}

/** `sh -n <file>`: null when the shell reads it, else what the shell said. */
export function shellReads(file: string): string | null {
  try {
    const r = Bun.spawnSync(["sh", "-n", file], { stdout: "ignore", stderr: "pipe" });
    if (r.exitCode === 0) return null;
    return new TextDecoder().decode(r.stderr).trim().split("\n")[0] || `sh -n exited ${r.exitCode}`;
  } catch (e) {
    return `sh did not run: ${(e as Error).message}`;
  }
}
