import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The hub's own version (docs/agents/releases.md, "Versions"; ADR 0015, section 5): one version
 * for the hub, its firmware and the phone app, decided by how this hub was installed. Nothing is
 * committed back by a release, so package.json's version means nothing.
 *
 * - **release**: a release install, whose root holds `RELEASE.json` (written when the release is
 *   packed): its version and order.
 * - **checkout**: a git checkout (`.git` at the root, no `RELEASE.json`; `isCheckout`): the newest release tag behind HEAD,
 *   `0.4.0-pre.12+3.abc1234-dev` (3 commits after v0.4.0-pre.12, at abc1234; shorter when that
 *   would pass 31 characters); `0.0.0-dev` with no release tag. Order 0: not a release.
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

/**
 * Whether the hub at `root` is a git checkout: `.git` at its root, no release stamp, and not in
 * the Nix store. The one test for it: the hub's version (`detectVersion`) and the trust in the
 * TEST release key (`update/manifest.ts`, `trustsTestKey`) both ask it, so they cannot disagree.
 * Anything else (a release, a Nix package, GitHub's source archive of a tag, a release whose
 * stamp went missing) is not a checkout.
 */
export const isCheckout = (root: string = HUB_ROOT): boolean =>
  !root.startsWith("/nix/store/") &&
  existsSync(join(root, ".git")) &&
  !existsSync(join(root, RELEASE_FILE));

/**
 * The longest version a hub may have: the firmware manifest's version field holds 31 bytes (a
 * build the hub signs is labelled with it), and devices get it in `welcome` (`hub`, at most 32).
 * Every form below fits by construction (`version.test.ts` tries the worst cases).
 */
export const HUB_VERSION_MAX = 31;
/** The longest release version (`999.999.999-pre.99999999`): with `+dev` it still fits. */
export const RELEASE_VERSION_MAX = 24;

/** A release's version: `x.y.z` (stable) or `x.y.z-pre.N` (a pre-release). */
export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** N of `-pre.N`; null for a stable version. */
  pre: number | null;
}

const NUM = "(0|[1-9]\\d*)";
const VERSION = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-pre\\.([1-9]\\d*))?$`);

/** Reads `x.y.z` or `x.y.z-pre.N` (no leading `v`, at most 24 characters); null otherwise. */
export function parseVersion(s: string): Version | null {
  const m = s.length <= RELEASE_VERSION_MAX ? VERSION.exec(s) : null;
  if (!m) return null;
  const n = m.slice(1, 4).map(Number) as [number, number, number];
  return { major: n[0], minor: n[1], patch: n[2], pre: m[4] ? Number(m[4]) : null };
}

export const formatVersion = (v: Version): string =>
  `${v.major}.${v.minor}.${v.patch}${v.pre === null ? "" : `-pre.${v.pre}`}`;

/** Semver order: the core first, then a pre-release below its stable. */
export function compareVersions(a: Version, b: Version): number {
  return (
    a.major - b.major ||
    a.minor - b.minor ||
    a.patch - b.patch ||
    (a.pre === b.pre ? 0 : a.pre === null ? 1 : b.pre === null ? -1 : a.pre - b.pre)
  );
}

/** A release tag (`v0.4.0`, `v0.4.0-pre.3`); null for any other (`spike/…`, `v1.0.0-rc.1`). */
export const parseTag = (tag: string): Version | null =>
  tag.startsWith("v") ? parseVersion(tag.slice(1)) : null;

/** The newest release tag among `tags` (by version; others are ignored), or null. */
export function newestReleaseTag(tags: readonly string[]): string | null {
  let best: { tag: string; v: Version } | null = null;
  for (const tag of tags) {
    const v = parseTag(tag);
    if (v && (!best || compareVersions(v, best.v) > 0)) best = { tag, v };
  }
  return best?.tag ?? null;
}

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
    !parseVersion(b.version) ||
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

/**
 * A checkout's version, from the newest release tag behind HEAD (`0.4.0-pre.12`), the commits
 * since and the commit: `0.4.0-pre.12+3.abc1234-dev`, shorter when that would not fit
 * (`0.4.0-pre.12+abc1234-dev`, then `0.4.0-pre.12-dev`); `0.0.0-dev` with no release tag.
 */
export function checkoutVersion(
  tag: string | null,
  since: string | null,
  sha: string | null,
): string {
  const v = tag ? parseTag(tag) : null;
  if (!v) return DEV_VERSION;
  const base = formatVersion(v);
  const commit = sha && /^[0-9a-f]{7,}$/.test(sha) ? sha.slice(0, 7) : null;
  const forms = [
    commit && since && /^\d+$/.test(since) ? `${base}+${since}.${commit}-dev` : null,
    commit ? `${base}+${commit}-dev` : null,
    `${base}-dev`,
  ];
  return forms.find((f): f is string => f !== null && f.length <= HUB_VERSION_MAX)!;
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
  if (isCheckout(root)) {
    // The newest tag that is a release's (`v1.0.0-rc.1` is not), not git describe's nearest.
    const tags = git(root, ["tag", "--list", "v[0-9]*", "--merged", "HEAD"]);
    const tag = tags === null ? null : newestReleaseTag(tags.split("\n").map((t) => t.trim()));
    const version = tag
      ? checkoutVersion(
          tag,
          git(root, ["rev-list", "--count", `${tag}..HEAD`]),
          git(root, ["rev-parse", "--short=7", "HEAD"]),
        )
      : DEV_VERSION;
    return { version, order: 0, kind: "checkout" };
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
