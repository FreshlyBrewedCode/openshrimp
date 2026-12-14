#!/usr/bin/env bun
/**
 * The next release's version and order (docs/agents/releases.md, "Versions"; epic #227).
 *
 * One version for the hub, its firmware and the phone app. The base version is a file in the
 * repo (`base-version`), raised by a PR. Every merge to main that changes what ships becomes a
 * pre-release `<base>-pre.<N>`; N counts the pre-release tags since the last stable tag, plus
 * one, so it never resets inside a window (not even when the base is raised in it). The order
 * (the number updates are decided by, never shown) is the previous release's plus one, 1 for the
 * first. Nothing is committed back: the version lives in the tag and the release's files.
 *
 * `nextVersion` is pure and table-tested (`version.test.ts`); the CLI below only reads git and
 * the base file:
 *
 *   bun scripts/release/version.ts --previous-order <n|none> [--repo <dir>] [--base-file <file>]
 *
 * It prints `key=value` lines for `$GITHUB_OUTPUT` (`skip`, and for a release `version`, `tag`,
 * `order`) on stdout, and a sentence on stderr. Exit 0 for a release or a skip, 1 when it
 * refuses (a base below the last stable tag, …), 2 for a wrong call.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

/** A version as releases write it: `x.y.z` (stable) or `x.y.z-pre.N` (a pre-release). */
export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** N of `-pre.N`; null for a stable version. */
  pre: number | null;
}

const NUM = "(0|[1-9]\\d*)";
const VERSION = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-pre\\.([1-9]\\d*))?$`);

/** Reads `x.y.z` or `x.y.z-pre.N` (no leading `v`); null for anything else. */
export function parseVersion(s: string): Version | null {
  const m = VERSION.exec(s);
  if (!m) return null;
  const n = m.slice(1, 4).map(Number) as [number, number, number];
  if (n.some((x) => !Number.isSafeInteger(x))) return null;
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

const core = (v: Version): Version => ({ ...v, pre: null });

/** A release tag (`v0.4.0`, `v0.4.0-pre.3`); null for any other tag (`spike/…`, `v1.0.0-rc.1`). */
export const parseTag = (tag: string): Version | null =>
  tag.startsWith("v") ? parseVersion(tag.slice(1)) : null;

/** The base version from the base file's text: its one line that is not a comment or blank. */
export function readBase(text: string): Version | string {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (lines.length !== 1) return "the base version file holds one version (x.y.z), and comments";
  const v = parseVersion(lines[0]!);
  if (!v || v.pre !== null) return `the base version is x.y.z, not "${lines[0]}"`;
  return v;
}

/** The largest order a release can have (the manifest's u32). */
export const MAX_ORDER = 0xffffffff;

export interface NextInput {
  /** Every tag reachable from the commit to release (others than release tags are ignored). */
  tags: readonly string[];
  /** The base version (`base-version`). */
  base: Version;
  /** The previous release's order (from its signed index); null when there is none. */
  previousOrder: number | null;
  /** Whether anything that ships changed since the last release (`ships`). */
  shippedChanged: boolean;
}

export type Next =
  | { kind: "release"; version: string; tag: string; order: number }
  | { kind: "skip"; why: string }
  | { kind: "refused"; why: string };

/** The next release, or why there is none (a skip), or why the inputs are wrong (refused). */
export function nextVersion(i: NextInput): Next {
  const refuse = (why: string): Next => ({ kind: "refused", why });
  const released = i.tags.map(parseTag).filter((v): v is Version => v !== null);
  const stable = released
    .filter((v) => v.pre === null)
    .sort(compareVersions)
    .at(-1);
  const base = formatVersion(i.base);
  if (stable && compareVersions(i.base, stable) < 0)
    return refuse(
      `the base version ${base} is below the last stable release ${formatVersion(stable)}: raise scripts/release/base-version to ${formatVersion(stable)} or above`,
    );
  // A base the last stable release already has: the next pre-releases are on the way to its next
  // patch (the base is raised by a PR when that is to be a bigger step).
  const target =
    stable && compareVersions(i.base, stable) === 0
      ? { ...i.base, patch: i.base.patch + 1 }
      : i.base;
  // The window: the pre-releases since the last stable tag (newer than it).
  const window = released.filter(
    (v) => v.pre !== null && (!stable || compareVersions(v, stable) > 0),
  );
  const newest = window.map(core).sort(compareVersions).at(-1);
  if (newest && compareVersions(target, newest) < 0)
    return refuse(
      `the base version ${base} is below the pre-releases since the last stable release (${formatVersion(newest)}-pre.…): a pre-release must be newer than the one before; raise scripts/release/base-version to ${formatVersion(newest)} or above`,
    );
  if (i.previousOrder !== null && !(Number.isInteger(i.previousOrder) && i.previousOrder >= 0))
    return refuse(`the previous order is a whole number, not ${i.previousOrder}`);
  const order = (i.previousOrder ?? 0) + 1;
  if (order > MAX_ORDER) return refuse(`the order would pass ${MAX_ORDER}`);
  if (!i.shippedChanged)
    return { kind: "skip", why: "nothing that ships changed since the last release" };
  const version = formatVersion({ ...target, pre: window.length + 1 });
  const tag = `v${version}`;
  if (i.tags.includes(tag))
    return refuse(
      `${tag} exists already, but there are only ${window.length} pre-releases since the last stable release (was a tag deleted?)`,
    );
  return { kind: "release", version, tag, order };
}

/**
 * What ships: what a hub release or its firmware is built from. A merge that changes none of it
 * (docs, the website, the design rounds, CI) makes no release. Tests never ship.
 */
const SHIPPED_DIRS = [
  "packages/",
  "crates/",
  "integrations/",
  ".claude-plugin/",
  "scripts/release/",
];
const SHIPPED_FILES = [
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "Cargo.toml",
  "Cargo.lock",
  "flake.nix",
  "flake.lock",
  "rust-toolchain.toml",
];
const TEST_FILE = /\.test\.tsx?$/;

/** Whether a changed path (relative to the repo's root) is part of what ships. */
export const ships = (path: string): boolean =>
  !TEST_FILE.test(path) &&
  (SHIPPED_FILES.includes(path) || SHIPPED_DIRS.some((d) => path.startsWith(d)));

// The CLI: reads git (a full clone: the tags and the history since the last release).

function git(repo: string, ...args: string[]): { ok: boolean; out: string } {
  const p = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
  return { ok: p.exitCode === 0, out: p.stdout.toString() };
}

/** The release tags reachable from HEAD, and whether something that ships changed since the newest. */
export function readRepo(repo: string): {
  tags: string[];
  since: string | null;
  shipped: string[];
} {
  const tags = git(repo, "tag", "--list", "v[0-9]*", "--merged", "HEAD");
  if (!tags.ok) throw new Error(`git cannot list the tags of ${repo}`);
  const last = git(repo, "describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "HEAD");
  const since = last.ok ? last.out.trim() : null;
  // No release yet: everything ships for the first time.
  if (!since) return { tags: lines(tags.out), since, shipped: ["(no release yet)"] };
  const diff = git(repo, "diff", "--name-only", since, "HEAD");
  if (!diff.ok) throw new Error(`git cannot compare ${since} with HEAD`);
  return { tags: lines(tags.out), since, shipped: lines(diff.out).filter(ships) };
}

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

export function main(argv: string[], out = console.log, err = console.error): number {
  const usage =
    "usage: bun scripts/release/version.ts --previous-order <n|none> [--repo <dir>] [--base-file <file>]";
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        "previous-order": { type: "string" },
        repo: { type: "string" },
        "base-file": { type: "string" },
      },
    }));
  } catch (e) {
    err(`${(e as Error).message}\n${usage}`);
    return 2;
  }
  const prev = values["previous-order"];
  if (prev === undefined || !(prev === "none" || /^\d+$/.test(prev))) {
    err(`--previous-order is the previous release's order, or none for the first\n${usage}`);
    return 2;
  }
  const repo = values.repo ?? join(import.meta.dir, "../..");
  const baseFile = values["base-file"] ?? join(repo, "scripts/release/base-version");
  if (!existsSync(baseFile)) {
    err(`no base version file at ${baseFile}`);
    return 2;
  }
  const base = readBase(readFileSync(baseFile, "utf8"));
  if (typeof base === "string") {
    err(base);
    return 1;
  }
  const r = readRepo(repo);
  const next = nextVersion({
    tags: r.tags,
    base,
    previousOrder: prev === "none" ? null : Number(prev),
    shippedChanged: r.shipped.length > 0,
  });
  switch (next.kind) {
    case "refused":
      err(`No release: ${next.why}.`);
      return 1;
    case "skip":
      out("skip=true");
      err(`No release: ${next.why}${r.since ? ` (${r.since})` : ""}.`);
      return 0;
    case "release":
      out(`skip=false\nversion=${next.version}\ntag=${next.tag}\norder=${next.order}`);
      err(
        `Next release: ${next.version} (order ${next.order}); ${r.since ? `changed since ${r.since}: ${r.shipped.slice(0, 5).join(", ")}${r.shipped.length > 5 ? `, and ${r.shipped.length - 5} more` : ""}` : "the first release"}.`,
      );
      return 0;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
