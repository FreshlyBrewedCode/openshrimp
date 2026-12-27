#!/usr/bin/env bun
/**
 * The next release's version and order (docs/agents/releases.md, "Versions"; epic #227).
 *
 * One version for the hub, its firmware and the phone app. The base version is a file in the
 * repo (`base-version`), raised by a PR. Every merge to main that changes what ships becomes a
 * pre-release `<base>-pre.<N>`; N is one past the highest N since the last stable tag, so it
 * never resets inside a window (not even when the base is raised in it), and a gap or a tag made
 * by hand never puts a release below one made before. The order
 * (the number updates are decided by, never shown) is the previous release's plus one, 1 for the
 * first. Nothing is committed back: the version lives in the tag and the release's files.
 *
 * `nextVersion` is pure and table-tested (`version.test.ts`); the CLI below only reads git and
 * the base file:
 *
 *   bun scripts/release/version.ts --previous-order <n|none> [--repo <dir>] [--base-file <file>]
 *                                  [--even-if-unchanged]
 *
 * `--even-if-unchanged` is for a dry run (a pull request, a run by hand): it gives the version the
 * next release would have even when nothing that ships changed, so the workflow can still be
 * tried; a push to main never passes it.
 *
 * It prints `key=value` lines for `$GITHUB_OUTPUT` (`skip`, and for a release `version`, `tag`,
 * `order`) on stdout, and a sentence on stderr. Exit 0 for a release or a skip, 1 when it
 * refuses (a base below the last stable tag, …), 2 for a wrong call.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  compareVersions,
  formatVersion,
  newestReleaseTag,
  parseTag,
  parseVersion,
  RELEASE_VERSION_MAX,
  type Version,
} from "../../packages/hub/src/version.ts";

// One reading of versions and tags for the release and the hub (a checkout's version).
export { compareVersions, formatVersion, newestReleaseTag, parseTag, parseVersion, type Version };

const core = (v: Version): Version => ({ ...v, pre: null });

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
  const window = released
    .filter((v) => v.pre !== null && (!stable || compareVersions(v, stable) > 0))
    .sort(compareVersions);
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
  // N: one past the highest N in the window, so a gap or a tag made by hand never puts the next
  // release below one already made; it never resets inside a window.
  const n = Math.max(0, ...window.map((v) => v.pre!)) + 1;
  const next = { ...target, pre: n };
  const version = formatVersion(next);
  const last = window.at(-1);
  if (last && compareVersions(next, last) <= 0)
    return refuse(`${version} would not be newer than ${formatVersion(last)}, made before it`);
  if (version.length > RELEASE_VERSION_MAX)
    return refuse(
      `${version} is longer than ${RELEASE_VERSION_MAX} characters (the firmware manifest and the devices carry the version)`,
    );
  return { kind: "release", version, tag: `v${version}`, order };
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
const TEST_FILE = /\.test\.tsx?$|^integrations\/[^/]+\/(tests\/|pytest\.ini$)/;

/** Whether a changed path (relative to the repo's root) is part of what ships. */
export const ships = (path: string): boolean =>
  !TEST_FILE.test(path) &&
  (SHIPPED_FILES.includes(path) || SHIPPED_DIRS.some((d) => path.startsWith(d)));

// The CLI: reads git (a full clone: the tags and the history since the last release).

function git(repo: string, ...args: string[]): { ok: boolean; out: string } {
  const p = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
  return { ok: p.exitCode === 0, out: p.stdout.toString() };
}

/**
 * The release tags reachable from HEAD, the newest of them (by version: a tag that is not a
 * release's, like `v1.0.0-rc.1`, never counts), and what ships that changed since. Refuses a
 * shallow clone: its tags and history are partial, and it would look like no release yet.
 */
export function readRepo(repo: string): {
  tags: string[];
  since: string | null;
  shipped: string[];
} {
  const shallow = git(repo, "rev-parse", "--is-shallow-repository");
  if (!shallow.ok) throw new Error(`${repo} is not a git repository`);
  if (shallow.out.trim() === "true")
    throw new Error(
      `${repo} is a shallow clone: its tags and history are partial (in a workflow: actions/checkout with fetch-depth: 0)`,
    );
  const listed = git(repo, "tag", "--list", "v[0-9]*", "--merged", "HEAD");
  if (!listed.ok) throw new Error(`git cannot list the tags of ${repo}`);
  const tags = lines(listed.out);
  const since = newestReleaseTag(tags);
  // No release yet: everything ships for the first time.
  if (!since) return { tags, since, shipped: ["(no release yet)"] };
  const diff = git(repo, "diff", "--no-renames", "--name-only", since, "HEAD");
  if (!diff.ok) throw new Error(`git cannot compare ${since} with HEAD`);
  return { tags, since, shipped: lines(diff.out).filter(ships) };
}

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

export function main(argv: string[], out = console.log, err = console.error): number {
  const usage =
    "usage: bun scripts/release/version.ts --previous-order <n|none> [--repo <dir>] [--base-file <file>] [--even-if-unchanged]";
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        "previous-order": { type: "string" },
        repo: { type: "string" },
        "base-file": { type: "string" },
        "even-if-unchanged": { type: "boolean", default: false },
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
  let r;
  try {
    r = readRepo(repo);
  } catch (e) {
    err(`No release: ${(e as Error).message}.`);
    return 1;
  }
  // The previous order and the tags must tell the same story: a number with no release tag means
  // the tags are missing here (not the first release); tags with "none", a wrong call.
  if (prev !== "none" && !r.since) {
    err(
      `No release: the previous release has order ${prev}, but no release tag is in ${repo}: fetch the tags (in a workflow: fetch-depth: 0).`,
    );
    return 1;
  }
  if (prev === "none" && r.since) {
    err(
      `No release: ${r.since} exists, so there was a release before: give its order (--previous-order), not none.`,
    );
    return 1;
  }
  const next = nextVersion({
    tags: r.tags,
    base,
    previousOrder: prev === "none" ? null : Number(prev),
    shippedChanged: r.shipped.length > 0 || values["even-if-unchanged"],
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
        `Next release: ${next.version} (order ${next.order}); ${r.since && r.shipped.length === 0 ? `nothing that ships changed since ${r.since} (--even-if-unchanged, a dry run)` : r.since ? `changed since ${r.since}: ${r.shipped.slice(0, 5).join(", ")}${r.shipped.length > 5 ? `, and ${r.shipped.length - 5} more` : ""}` : "the first release"}.`,
      );
      return 0;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
