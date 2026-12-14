import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildVersion,
  checkoutVersion,
  detectVersion,
  DEV_VERSION,
  HUB_VERSION_MAX,
  RELEASE_FILE,
  versionLine,
} from "./version.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-version-"));
  dirs.push(d);
  return d;
};
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const git = (root: string, ...args: string[]) => {
  const p = Bun.spawnSync(["git", "-C", root, ...args], { env: gitEnv, stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return p.stdout.toString().trim();
};

describe("the hub's version", () => {
  test("a release install: its RELEASE.json", () => {
    const root = tempDir();
    writeFileSync(
      join(root, RELEASE_FILE),
      JSON.stringify({ format: "openshrimp/hub-v1", version: "0.4.0-pre.12", order: 12 }),
    );
    expect(detectVersion({ root })).toEqual({
      version: "0.4.0-pre.12",
      order: 12,
      kind: "release",
    });
  });

  test("a RELEASE.json that does not read: said, and not a release", () => {
    const root = tempDir();
    writeFileSync(join(root, RELEASE_FILE), JSON.stringify({ version: "0.4.0-pre.1", order: 0 }));
    const warned: string[] = [];
    expect(detectVersion({ root, warn: (l) => warned.push(l) })).toEqual({
      version: DEV_VERSION,
      order: 0,
      kind: "unknown",
    });
    expect(warned).toEqual([`${join(root, RELEASE_FILE)} has no release version and order`]);
  });

  test("a checkout with no release tag: 0.0.0-dev", () => {
    const root = tempDir();
    git(root, "init", "-q");
    git(root, "commit", "-q", "--allow-empty", "-m", "one");
    git(root, "tag", "spike/9");
    expect(detectVersion({ root })).toEqual({ version: "0.0.0-dev", order: 0, kind: "checkout" });
  });

  test("a checkout after a release tag: the tag, the commits since, the commit", () => {
    const root = tempDir();
    git(root, "init", "-q");
    git(root, "commit", "-q", "--allow-empty", "-m", "one");
    git(root, "tag", "v0.4.0-pre.12");
    for (const m of ["two", "three", "four"]) git(root, "commit", "-q", "--allow-empty", "-m", m);
    const sha = git(root, "rev-parse", "--short=7", "HEAD");
    expect(detectVersion({ root })).toEqual({
      version: `0.4.0-pre.12+3.${sha}-dev`,
      order: 0,
      kind: "checkout",
    });
  });

  test("a checkout without git on the PATH: 0.0.0-dev", () => {
    const root = tempDir();
    writeFileSync(join(root, ".git"), "gitdir: elsewhere\n");
    expect(detectVersion({ root, git: () => null })).toEqual({
      version: DEV_VERSION,
      order: 0,
      kind: "checkout",
    });
  });

  test("in the Nix store: nix, whatever the folder holds", () => {
    expect(detectVersion({ root: "/nix/store/0000-openshrimp-hub-fake", git: () => null })).toEqual(
      { version: DEV_VERSION, order: 0, kind: "nix" },
    );
  });

  test("anything else: unknown", () => {
    expect(detectVersion({ root: tempDir() })).toEqual({
      version: DEV_VERSION,
      order: 0,
      kind: "unknown",
    });
  });

  test("a checkout's version, read", () => {
    expect(checkoutVersion("v0.4.0-pre.12", "0", "abc1234")).toBe("0.4.0-pre.12+0.abc1234-dev");
    expect(checkoutVersion("v0.4.0", "17", "abc1234def")).toBe("0.4.0+17.abc1234-dev");
    expect(checkoutVersion("v0.4", "1", "abc1234")).toBe(DEV_VERSION);
    expect(checkoutVersion("v1.0.0-rc.1", "1", "abc1234")).toBe(DEV_VERSION);
    expect(checkoutVersion(null, null, null)).toBe(DEV_VERSION);
    expect(checkoutVersion("v0.4.0", null, null)).toBe("0.4.0-dev");
  });

  test("never longer than 31 characters (the manifest's field; devices get it too)", () => {
    // Too long with the count: the count goes, then the commit.
    expect(checkoutVersion("v0.10.0-pre.1234", "12345", "abc1234")).toBe(
      "0.10.0-pre.1234+abc1234-dev",
    );
    const worst = "999.999.999-pre.99999999";
    expect(checkoutVersion(`v${worst}`, "9999999999", "abc1234")).toBe(`${worst}-dev`);
    // A tag longer than a release version can be is not a release's.
    expect(checkoutVersion(`v1${worst}`, "1", "abc1234")).toBe(DEV_VERSION);
    for (const [tag, since] of [
      [`v${worst}`, "1"],
      ["v99.99.99-pre.999", "123"],
      ["v0.4.0-pre.12", "99999999999"],
      ["v0.4.0", "1"],
    ] as const) {
      const v = checkoutVersion(tag, since, "abcdef1234567");
      expect([v, v.length <= HUB_VERSION_MAX]).toEqual([v, true]);
      expect(buildVersion({ version: v, order: 0, kind: "checkout" }).length).toBeLessThanOrEqual(
        31,
      );
    }
    expect(buildVersion({ version: worst, order: 1, kind: "release" }).length).toBeLessThanOrEqual(
      HUB_VERSION_MAX,
    );
  });

  test("a RELEASE.json with a version too long is not a release's", () => {
    const root = tempDir();
    writeFileSync(
      join(root, RELEASE_FILE),
      JSON.stringify({ version: "1999.999.999-pre.99999999", order: 3 }),
    );
    expect(detectVersion({ root, warn: () => {} }).kind).toBe("unknown");
  });

  test("the newest release tag counts, not git describe's nearest or a look-alike", () => {
    const root = tempDir();
    git(root, "init", "-q");
    git(root, "commit", "-q", "--allow-empty", "-m", "one");
    git(root, "tag", "v0.4.0-pre.2");
    git(root, "commit", "-q", "--allow-empty", "-m", "two");
    git(root, "tag", "v1.0.0-rc.1");
    git(root, "commit", "-q", "--allow-empty", "-m", "three");
    const sha = git(root, "rev-parse", "--short=7", "HEAD");
    expect(detectVersion({ root }).version).toBe(`0.4.0-pre.2+2.${sha}-dev`);
  });

  test("a build signed by this hub is marked as one", () => {
    expect(buildVersion({ version: "0.0.0-dev", order: 0, kind: "checkout" })).toBe("0.0.0-dev");
    expect(buildVersion({ version: "0.4.0-pre.12", order: 12, kind: "release" })).toBe(
      "0.4.0-pre.12+dev",
    );
  });

  test("openshrimp --version prints the version and the kind", () => {
    expect(versionLine({ version: "0.4.0", order: 30, kind: "release" })).toBe(
      "openshrimp 0.4.0 (release)",
    );
    const p = Bun.spawnSync(["bun", join(import.meta.dir, "cli.ts"), "--version"], {
      stdout: "pipe",
    });
    expect(p.exitCode).toBe(0);
    // This test runs from a checkout.
    expect(p.stdout.toString()).toMatch(/^openshrimp \d+\.\d+\.\d+\S* \(checkout\)\n$/);
  });
});
