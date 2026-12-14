import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The hub's own version (docs/agents/releases.md, "Versions"; ADR 0015, section 5): one version
 * for the hub, its firmware and the phone app, decided by how this hub was installed. Nothing is
 * committed back by a release, so package.json's version means nothing.
 *
 * - **release**: a release install, whose root holds `RELEASE.json` (written when the release is
 *   packed): its version and order.
 * - **checkout**: a git checkout (`.git` at the root): `git describe` against the release tags,
 *   `0.4.0-pre.12+3.abc1234-dev` (3 commits after v0.4.0-pre.12, at abc1234); `0.0.0-dev` with
 *   no release tag. Order 0: a checkout is not a release.
 * - **nix**: built into the Nix store; a `RELEASE.json` there gives its version.
 * - **unknown**: anything else, `0.0.0-dev`.
 *
 * Only a release install will update itself; the others are updated their own way. The order is
 * what updates are decided by, never shown.
 */

export type InstallKind = "release" | "checkout" | "nix" | "unknown";

export interface HubVersion {
  version: string;
  order: number;
  kind: InstallKind;
}

/** The repository's (or the unpacked release's) root: the folder `packages/` is in. */
export const HUB_ROOT = join(import.meta.dir, "../../..");

/** The file a packed release carries at its root. */
export const RELEASE_FILE = "RELEASE.json";

export const DEV_VERSION = "0.0.0-dev";

const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-pre\.[1-9]\d*)?$/;

/** A release's version and order from its `RELEASE.json`, or why not. */
function readRelease(file: string): { version: string; order: number } | string {
  let body: unknown;
  try {
    body = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return `${file} does not read: ${(e as Error).message}`;
  }
  const b = body as { version?: unknown; order?: unknown };
  if (
    typeof b.version !== "string" ||
    !RELEASE_VERSION.test(b.version) ||
    typeof b.order !== "number" ||
    !Number.isInteger(b.order) ||
    b.order < 1 ||
    b.order > 0xffffffff
  )
    return `${file} has no release version and order`;
  return { version: b.version, order: b.order };
}

export interface VersionSources {
  /** The root to look at (default `HUB_ROOT`). */
  root?: string;
  /** Runs git in the root; null when git is not there (default: `Bun.spawnSync`). */
  git?: (root: string, args: string[]) => string | null;
  /** Says why a `RELEASE.json` is not used (default: stderr). */
  warn?: (line: string) => void;
}

const runGit = (root: string, args: string[]): string | null => {
  try {
    const p = Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" });
    return p.exitCode === 0 ? p.stdout.toString().trim() : null;
  } catch {
    return null;
  }
};

/** A checkout's version: the newest release tag behind HEAD, the commits since, the commit. */
export function checkoutVersion(describe: string | null): string {
  // `git describe --tags --long --match 'v[0-9]*'`: v0.4.0-pre.12-3-gabc1234.
  const m = describe && /^v(.+)-(\d+)-g([0-9a-f]+)$/.exec(describe);
  if (!m || !RELEASE_VERSION.test(m[1]!)) return DEV_VERSION;
  return `${m[1]}+${m[2]}.${m[3]!.slice(0, 7)}-dev`;
}

/** How this hub was installed, and so its version (read once; `hubVersion()` caches it). */
export function detectVersion(s: VersionSources = {}): HubVersion {
  const root = s.root ?? HUB_ROOT;
  const git = s.git ?? runGit;
  const warn = s.warn ?? ((l: string) => console.error(`openshrimp: ${l}`));
  const release = (): { version: string; order: number } | null => {
    const file = join(root, RELEASE_FILE);
    if (!existsSync(file)) return null;
    const r = readRelease(file);
    if (typeof r === "string") {
      warn(r);
      return null;
    }
    return r;
  };
  if (root.startsWith("/nix/store/")) {
    const r = release();
    return r ? { ...r, kind: "nix" } : { version: DEV_VERSION, order: 0, kind: "nix" };
  }
  if (existsSync(join(root, ".git"))) {
    const d = git(root, ["describe", "--tags", "--long", "--abbrev=7", "--match", "v[0-9]*"]);
    return { version: checkoutVersion(d), order: 0, kind: "checkout" };
  }
  const r = release();
  if (r) return { ...r, kind: "release" };
  return { version: DEV_VERSION, order: 0, kind: "unknown" };
}

let cached: HubVersion | null = null;

/** This hub's version (read on first use). */
export function hubVersion(): HubVersion {
  cached ??= detectVersion();
  return cached;
}

/**
 * The version a firmware build signed by this hub is labelled with (`device update`,
 * `firmware sign`, unless `--release` says otherwise): the hub's, marked as a build.
 */
export const buildVersion = (v: HubVersion): string =>
  v.version.endsWith("-dev") ? v.version : `${v.version}+dev`;

/** `openshrimp --version`: the version and how this hub was installed. */
export const versionLine = (v: HubVersion): string => `openshrimp ${v.version} (${v.kind})`;
