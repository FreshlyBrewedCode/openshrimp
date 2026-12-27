import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareVersions,
  main,
  nextVersion,
  parseVersion,
  readBase,
  readRepo,
  ships,
  type Next,
} from "./version.ts";

const v = (s: string) => {
  const p = parseVersion(s);
  if (!p) throw new Error(`not a version: ${s}`);
  return p;
};
const pres = (base: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `v${base}-pre.${from + i}`);

describe("nextVersion", () => {
  const cases: {
    why: string;
    tags: string[];
    base: string;
    previousOrder: number | null;
    shippedChanged?: boolean;
    next: Next;
  }[] = [
    {
      why: "the first release: the seed 0.4.0, pre.1, order 1",
      tags: [],
      base: "0.4.0",
      previousOrder: null,
      next: { kind: "release", version: "0.4.0-pre.1", tag: "v0.4.0-pre.1", order: 1 },
    },
    {
      why: "other tags are not releases",
      tags: ["spike/155-ota", "v1.0.0-rc.1", "v0.4", "release-1"],
      base: "0.4.0",
      previousOrder: null,
      next: { kind: "release", version: "0.4.0-pre.1", tag: "v0.4.0-pre.1", order: 1 },
    },
    {
      why: "pre.N counts the pre-releases since the last stable tag",
      tags: pres("0.4.0", 1, 11),
      base: "0.4.0",
      previousOrder: 11,
      next: { kind: "release", version: "0.4.0-pre.12", tag: "v0.4.0-pre.12", order: 12 },
    },
    {
      why: "a base raised mid-window: N does not reset",
      tags: pres("0.4.0", 1, 3),
      base: "0.5.0",
      previousOrder: 3,
      next: { kind: "release", version: "0.5.0-pre.4", tag: "v0.5.0-pre.4", order: 4 },
    },
    {
      why: "raised twice in one window, still counting",
      tags: [...pres("0.4.0", 1, 3), "v0.5.0-pre.4", "v1.0.0-pre.5"],
      base: "1.0.0",
      previousOrder: 5,
      next: { kind: "release", version: "1.0.0-pre.6", tag: "v1.0.0-pre.6", order: 6 },
    },
    {
      why: "after a stable release a new window starts (its pre-releases no longer count)",
      tags: [...pres("0.4.0", 1, 7), "v0.4.0", "v0.5.0-pre.1"],
      base: "0.5.0",
      previousOrder: 9,
      next: { kind: "release", version: "0.5.0-pre.2", tag: "v0.5.0-pre.2", order: 10 },
    },
    {
      why: "a base still at the last stable release: on the way to its next patch",
      tags: [...pres("0.4.0", 1, 2), "v0.4.0"],
      base: "0.4.0",
      previousOrder: 3,
      next: { kind: "release", version: "0.4.1-pre.1", tag: "v0.4.1-pre.1", order: 4 },
    },
    {
      why: "the order follows the previous release, not N (stable releases take orders too)",
      tags: ["v0.4.0", "v0.4.1-pre.1"],
      base: "0.4.1",
      previousOrder: 40,
      next: { kind: "release", version: "0.4.1-pre.2", tag: "v0.4.1-pre.2", order: 41 },
    },
    {
      why: "the last stable is the highest, whatever order the tags come in",
      tags: ["v0.5.0", "v0.4.0", "v0.6.0-pre.1", "v0.4.0-pre.3"],
      base: "0.6.0",
      previousOrder: 8,
      next: { kind: "release", version: "0.6.0-pre.2", tag: "v0.6.0-pre.2", order: 9 },
    },
    {
      why: "nothing that ships changed: skip",
      tags: pres("0.4.0", 1, 2),
      base: "0.4.0",
      previousOrder: 2,
      shippedChanged: false,
      next: { kind: "skip", why: "nothing that ships changed since the last release" },
    },
    {
      why: "a base below the last stable tag is refused, in words",
      tags: ["v0.5.0"],
      base: "0.4.0",
      previousOrder: 5,
      next: {
        kind: "refused",
        why: "the base version 0.4.0 is below the last stable release 0.5.0: raise scripts/release/base-version to 0.5.0 or above",
      },
    },
    {
      why: "refused even when nothing ships (the file is wrong either way)",
      tags: ["v0.5.0"],
      base: "0.4.9",
      previousOrder: 5,
      shippedChanged: false,
      next: {
        kind: "refused",
        why: "the base version 0.4.9 is below the last stable release 0.5.0: raise scripts/release/base-version to 0.5.0 or above",
      },
    },
    {
      why: "a base lowered below the window's pre-releases is refused",
      tags: [...pres("0.4.0", 1, 2), "v0.5.0-pre.3"],
      base: "0.4.0",
      previousOrder: 3,
      next: {
        kind: "refused",
        why: "the base version 0.4.0 is below the pre-releases since the last stable release (0.5.0-pre.…): a pre-release must be newer than the one before; raise scripts/release/base-version to 0.5.0 or above",
      },
    },
    {
      why: "a gap (a tag deleted): one past the highest, never a tag twice",
      tags: ["v0.4.0-pre.2"],
      base: "0.4.0",
      previousOrder: 2,
      next: { kind: "release", version: "0.4.0-pre.3", tag: "v0.4.0-pre.3", order: 3 },
    },
    {
      why: "a pre-release tag made by hand far ahead: the next is above it",
      tags: ["v0.4.0-pre.1", "v0.4.0-pre.2", "v0.4.0-pre.50"],
      base: "0.4.0",
      previousOrder: 3,
      next: { kind: "release", version: "0.4.0-pre.51", tag: "v0.4.0-pre.51", order: 4 },
    },
    {
      why: "a tag made by hand under a raised base: the next is newer than every tag",
      tags: ["v0.4.0-pre.1", "v0.4.0-pre.9", "v0.5.0-pre.2"],
      base: "0.5.0",
      previousOrder: 3,
      next: { kind: "release", version: "0.5.0-pre.10", tag: "v0.5.0-pre.10", order: 4 },
    },
    {
      why: "a version too long for the manifest and the devices is refused",
      tags: ["v999.999.999-pre.99999999"],
      base: "999.999.999",
      previousOrder: 3,
      next: {
        kind: "refused",
        why: "999.999.999-pre.100000000 is longer than 24 characters (the firmware manifest and the devices carry the version)",
      },
    },
    {
      why: "the order stays a u32",
      tags: [],
      base: "0.4.0",
      previousOrder: 0xffffffff,
      next: { kind: "refused", why: "the order would pass 4294967295" },
    },
  ];
  for (const c of cases)
    test(c.why, () => {
      expect(
        nextVersion({
          tags: c.tags,
          base: v(c.base),
          previousOrder: c.previousOrder,
          shippedChanged: c.shippedChanged ?? true,
        }),
      ).toEqual(c.next);
    });

  test("every pre-release in a window is newer than the one before", () => {
    const tags: string[] = [];
    let order: number | null = null;
    for (const base of ["0.4.0", "0.4.0", "0.5.0", "0.5.0", "1.0.0"]) {
      const n = nextVersion({ tags, base: v(base), previousOrder: order, shippedChanged: true });
      if (n.kind !== "release") throw new Error(n.why);
      const last = tags.at(-1);
      if (last) expect(compareVersions(v(n.version), v(last.slice(1)))).toBe(1);
      tags.push(n.tag);
      order = n.order;
    }
    expect(tags).toEqual([
      "v0.4.0-pre.1",
      "v0.4.0-pre.2",
      "v0.5.0-pre.3",
      "v0.5.0-pre.4",
      "v1.0.0-pre.5",
    ]);
  });
});

describe("versions and the base file", () => {
  test("only x.y.z and x.y.z-pre.N, no leading zeros", () => {
    expect(parseVersion("0.4.0-pre.12")).toEqual({ major: 0, minor: 4, patch: 0, pre: 12 });
    for (const bad of [
      "v0.4.0",
      "0.4",
      "0.04.0",
      "0.4.0-pre.0",
      "0.4.0-rc.1",
      "0.4.0+x",
      "",
      "1000.999.999-pre.99999999",
    ])
      expect([bad, parseVersion(bad)]).toEqual([bad, null]);
  });

  test("a pre-release sorts below its stable", () => {
    expect(compareVersions(v("0.4.0-pre.9"), v("0.4.0"))).toBeLessThan(0);
    expect(compareVersions(v("0.4.0-pre.10"), v("0.4.0-pre.9"))).toBeGreaterThan(0);
    expect(compareVersions(v("0.10.0"), v("0.9.9"))).toBeGreaterThan(0);
  });

  test("the base file: one version, comments allowed", () => {
    expect(readBase("# the base\n0.4.0\n")).toEqual(v("0.4.0"));
    expect(readBase("0.4.0-pre.1\n")).toBe('the base version is x.y.z, not "0.4.0-pre.1"');
    expect(readBase("0.4.0\n0.5.0\n")).toBe(
      "the base version file holds one version (x.y.z), and comments",
    );
  });

  test("the repo's base file reads", () => {
    const text = readFileSync(join(import.meta.dir, "base-version"), "utf8");
    expect(typeof readBase(text)).toBe("object");
  });
});

describe("what ships", () => {
  const cases: [string, boolean][] = [
    ["packages/hub/src/cli.ts", true],
    ["packages/protocol/README.md", true],
    ["crates/shrimp-core/src/lib.rs", true],
    ["integrations/claude-code/hooks/hooks.json", true],
    ["integrations/home-assistant/custom_components/openshrimp/link.py", true],
    ["integrations/home-assistant/tests/conftest.py", false],
    ["scripts/release/base-version", true],
    ["bun.lock", true],
    ["flake.lock", true],
    ["packages/hub/src/cli.test.ts", false],
    ["scripts/release/version.test.ts", false],
    ["docs/adr/0015-firmware-updates-over-the-air.md", false],
    ["website/src/pages/index.astro", false],
    [".github/workflows/ci.yml", false],
    ["README.md", false],
    ["scripts/typecheck.ts", false],
  ];
  for (const [path, s] of cases)
    test(`${path}: ${s ? "ships" : "does not"}`, () => {
      expect(ships(path)).toBe(s);
    });
});

// The CLI on a throwaway repository: a merge commit and a squash, as main has both.
describe("the CLI on a repository", () => {
  const root = mkdtempSync(join(tmpdir(), "openshrimp-version-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) => {
    const p = Bun.spawnSync(["git", "-C", root, ...args], { env, stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  };
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const said: string[] = [];
  const run = (...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(
      ["--repo", root, ...args],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  git("init", "-q", "-b", "main");
  write("scripts/release/base-version", "0.4.0\n");
  write("packages/hub/src/cli.ts", "1\n");
  git("add", ".");
  git("commit", "-q", "-m", "First");

  test("no release yet: the first one, whatever changed", () => {
    expect(readRepo(root)).toEqual({ tags: [], since: null, shipped: ["(no release yet)"] });
    expect(run("--previous-order", "none")).toMatchObject({
      code: 0,
      out: "skip=false\nversion=0.4.0-pre.1\ntag=v0.4.0-pre.1\norder=1",
    });
  });

  test("a merged PR that changes only docs: skip", () => {
    git("tag", "v0.4.0-pre.1");
    git("checkout", "-q", "-b", "docs");
    write("docs/a.md", "a\n");
    git("add", ".");
    git("commit", "-q", "-m", "Docs: a");
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "Merge pull request #2 from x/docs", "docs");
    const r = run("--previous-order", "1");
    expect(r).toMatchObject({ code: 0, out: "skip=true" });
    expect(r.err).toBe(
      "No release: nothing that ships changed since the last release (v0.4.0-pre.1).",
    );
  });

  test("a dry run (--even-if-unchanged): the next version even when nothing ships changed", () => {
    const r = run("--previous-order", "1", "--even-if-unchanged");
    expect(r).toMatchObject({
      code: 0,
      out: "skip=false\nversion=0.4.0-pre.2\ntag=v0.4.0-pre.2\norder=2",
    });
    expect(r.err).toBe(
      "Next release: 0.4.0-pre.2 (order 2); nothing that ships changed since v0.4.0-pre.1 (--even-if-unchanged, a dry run).",
    );
  });

  test("a squashed PR that changes the hub: the next pre-release", () => {
    write("packages/hub/src/cli.ts", "2\n");
    git("commit", "-q", "-am", "Hub: two (#3)");
    const r = run("--previous-order", "1");
    expect(r).toMatchObject({
      code: 0,
      out: "skip=false\nversion=0.4.0-pre.2\ntag=v0.4.0-pre.2\norder=2",
    });
    expect(r.err).toBe(
      "Next release: 0.4.0-pre.2 (order 2); changed since v0.4.0-pre.1: packages/hub/src/cli.ts.",
    );
  });

  test("a docs merge after an unreleased change still releases it", () => {
    write("docs/b.md", "b\n");
    git("add", ".");
    git("commit", "-q", "-m", "Docs: b (#4)");
    expect(run("--previous-order", "1").out).toContain("version=0.4.0-pre.2");
  });

  test("a base below the last stable tag: refused, exit 1", () => {
    git("tag", "v0.4.0-pre.2");
    git("tag", "v0.4.0");
    write("scripts/release/base-version", "0.3.0\n");
    git("commit", "-q", "-am", "Lower the base (#5)");
    expect(run("--previous-order", "3")).toMatchObject({
      code: 1,
      err: "No release: the base version 0.3.0 is below the last stable release 0.4.0: raise scripts/release/base-version to 0.4.0 or above.",
    });
  });

  test("the newest tag a release has, not a tag that only looks like one (v1.0.0-rc.1)", () => {
    write("packages/hub/src/cli.ts", "6\n");
    write("scripts/release/base-version", "0.4.0\n");
    git("commit", "-q", "-am", "Base back up (#6)");
    git("tag", "v9.0.0-rc.1");
    const r = readRepo(root);
    expect(r.since).toBe("v0.4.0");
    expect(r.shipped).toEqual(["packages/hub/src/cli.ts"]);
  });

  test("a rename counts both paths (--no-renames)", () => {
    git("tag", "v0.4.1-pre.1");
    git("mv", "packages/hub/src/cli.ts", "docs/moved.ts");
    git("commit", "-q", "-m", "Move it out (#7)");
    expect(readRepo(root).shipped).toEqual(["packages/hub/src/cli.ts"]);
  });

  test("the previous order and the tags must agree", () => {
    expect(run("--previous-order", "none")).toMatchObject({
      code: 1,
      err: "No release: v0.4.1-pre.1 exists, so there was a release before: give its order (--previous-order), not none.",
    });
    const bare = mkdtempSync(join(tmpdir(), "openshrimp-version-notags-"));
    try {
      Bun.spawnSync(["git", "clone", "-q", "--no-tags", root, bare], { env });
      const r = main(
        ["--repo", bare, "--previous-order", "4"],
        () => {},
        (l) => said.push(l),
      );
      expect(r).toBe(1);
      expect(said.at(-1)).toBe(
        `No release: the previous release has order 4, but no release tag is in ${bare}: fetch the tags (in a workflow: fetch-depth: 0).`,
      );
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test("a shallow clone is refused", () => {
    const shallow = mkdtempSync(join(tmpdir(), "openshrimp-version-shallow-"));
    try {
      Bun.spawnSync(["git", "clone", "-q", "--depth", "1", `file://${root}`, shallow], { env });
      const r = main(
        ["--repo", shallow, "--previous-order", "none"],
        () => {},
        (l) => said.push(l),
      );
      expect(r).toBe(1);
      expect(said.at(-1)).toBe(
        `No release: ${shallow} is a shallow clone: its tags and history are partial (in a workflow: actions/checkout with fetch-depth: 0).`,
      );
    } finally {
      rmSync(shallow, { recursive: true, force: true });
    }
  });

  test("a wrong call", () => {
    expect(run().code).toBe(2);
    expect(run("--previous-order", "-1").code).toBe(2);
  });
});
