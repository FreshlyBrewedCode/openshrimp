import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { detectVersion } from "../../packages/hub/src/version.ts";
import {
  bundleSources,
  bunPins,
  entriesOf,
  FILE_MAX,
  indexPartProblems,
  isExecutable,
  LINK_WASM,
  machinePath,
  pack,
  planFiles,
  reachable,
  Refused,
  refusals,
  stamp,
  tar,
  type Manifest,
  type Tracked,
} from "./pack-hub.ts";

const ROOT = join(import.meta.dir, "../..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-pack-test-"));
  dirs.push(d);
  return d;
};
const enc = (s: string) => new TextEncoder().encode(s);

describe("which tracked files ship", () => {
  const tracked: Tracked[] = [
    "package.json",
    "bun.lock",
    "LICENSE.md",
    "README.md",
    "flake.nix",
    "docs/agents/hub.md",
    "website/package.json",
    "website/src/index.astro",
    "packages/lab/package.json",
    "packages/lab/src/main.tsx",
    "packages/owner-client/package.json",
    "packages/owner-client/src/index.ts",
    "packages/hub/package.json",
    "packages/hub/NOTICE.md",
    "packages/hub/tsconfig.json",
    "packages/hub/bunfig.toml",
    "packages/hub/src/cli.ts",
    "packages/hub/src/cli.test.ts",
    "packages/hub/src/brain/instructions.md",
    "packages/hub/src/apps/fixtures/main-data/stores/x.json",
    "packages/hub/eval/voice/eval.ts",
    "packages/schema/scripts/generate.ts",
    "packages/schema/scenarios/handoff.json",
    "packages/link/generated/shrimp_link_bg.wasm",
    "integrations/claude-code/hooks/report.sh",
    "integrations/home-assistant/custom_components/openshrimp/manifest.json",
    "integrations/home-assistant/tests/hub.ts",
    "integrations/home-assistant/pytest.ini",
    ".claude-plugin/marketplace.json",
    "scripts/release/pack-hub.ts",
    "crates/shrimp-core/src/lib.rs",
  ].map((path) => ({ path, mode: "100644" }));

  test("sources, manifests, the plugin and licences; no tests, fixtures, scripts or tools", () => {
    expect(planFiles(tracked, ["packages/*", "website"]).map((f) => f.path)).toEqual([
      "package.json",
      "bun.lock",
      "LICENSE.md",
      "website/package.json",
      "packages/lab/package.json",
      "packages/owner-client/package.json",
      "packages/hub/package.json",
      "packages/hub/NOTICE.md",
      "packages/hub/src/cli.ts",
      "packages/hub/src/brain/instructions.md",
      "packages/schema/scenarios/handoff.json",
      "packages/link/generated/shrimp_link_bg.wasm",
      "integrations/claude-code/hooks/report.sh",
      "integrations/home-assistant/custom_components/openshrimp/manifest.json",
      ".claude-plugin/marketplace.json",
    ]);
  });
});

describe("the import walk", () => {
  const packages = new Map([
    [
      "packages/hub",
      {
        name: "@openshrimp/hub",
        dependencies: { "@openshrimp/link": "workspace:*", zod: "4.6.7" },
      },
    ],
    [
      "packages/link",
      { name: "@openshrimp/link", exports: { ".": "./src/index.ts", "./bun": "./src/bun.ts" } },
    ],
  ]);
  const files = (cli: string, extra: Record<string, string> = {}) =>
    new Map(
      Object.entries({
        "packages/hub/src/cli.ts": cli,
        "packages/hub/src/a.ts": 'import { b } from "./b.ts";\nexport const a = b;',
        "packages/hub/src/b.ts": 'import { readFileSync } from "node:fs";\nexport const b = 1;',
        "packages/hub/src/types.ts": "export type T = number;",
        "packages/hub/src/test-kit.ts": "export const kit = 1;",
        "packages/link/src/bun.ts": 'import { x } from "../generated/link.js"; export { x };',
        "packages/link/generated/link.js": "export const x = 1;",
        "packages/link/src/index.ts": "export const y = 1;",
        ...extra,
      }),
    );
  const entries = ["packages/hub/src/cli.ts"];

  test("follows relative imports and workspace exports; type-only imports are not loaded", () => {
    const r = reachable(
      files(
        '#!/usr/bin/env bun\nimport { a } from "./a.ts";\nimport type { T } from "./types.ts";\nimport { x } from "@openshrimp/link/bun";\nimport { z } from "zod";\nimport { $ } from "bun";\nconst later = await import("./b.ts");',
      ),
      packages,
      entries,
    );
    expect(r.problems).toEqual([]);
    expect([...r.reached].sort()).toEqual([
      "packages/hub/src/a.ts",
      "packages/hub/src/b.ts",
      "packages/hub/src/cli.ts",
      "packages/link/generated/link.js",
      "packages/link/src/bun.ts",
    ]);
  });

  test("a file that does not ship, a devDependency, an export that is not there", () => {
    const r = reachable(
      files(
        'import "./gone.ts";\nimport { c } from "@openshrimp/owner-client";\nimport { q } from "@openshrimp/link/nope";',
      ),
      packages,
      entries,
    );
    expect(r.problems).toEqual([
      "packages/hub/src/cli.ts imports ./gone.ts (packages/hub/src/gone.ts), which does not ship",
      "packages/hub/src/cli.ts imports @openshrimp/owner-client, which is not among @openshrimp/hub's dependencies (a devDependency is not installed)",
      "packages/hub/src/cli.ts imports @openshrimp/link/nope, which @openshrimp/link does not export",
    ]);
  });

  test("the hub's real entries reach no test file", () => {
    // The walk as pack-hub runs it, on this checkout's tracked files.
    const tracked = Bun.spawnSync(["git", "-C", ROOT, "ls-files", "-s", "-z"])
      .stdout.toString()
      .split("\0")
      .filter(Boolean)
      .map((l) => ({ path: l.split("\t")[1]!, mode: l.split(" ")[0]! }));
    const planned = planFiles(tracked, ["packages/*", "website"]);
    const text = new Map(
      planned.map((f) => [
        f.path,
        /\.(ts|js)$/.test(f.path) ? readFileSync(join(ROOT, f.path), "utf8") : "",
      ]),
    );
    const pkgs = new Map(
      ["hub", "os", "protocol", "schema", "link"].map((p) => [
        `packages/${p}`,
        JSON.parse(readFileSync(join(ROOT, "packages", p, "package.json"), "utf8")),
      ]),
    );
    const r = reachable(text, pkgs);
    expect(r.problems).toEqual([]);
    expect(r.reached.has("packages/hub/src/cli.ts")).toBe(true);
    expect(r.reached.has("packages/hub/src/voice/worker.ts")).toBe(true);
    expect([...r.reached].filter((p) => /test|fixtures/.test(p))).toEqual([]);
  });
});

describe("what may not ship", () => {
  const link = readFileSync(join(ROOT, LINK_WASM));

  test("tests, installed dependencies, binaries, foreign WebAssembly, big files", () => {
    const r = refusals(
      new Map<string, Uint8Array>([
        ["packages/hub/src/x.test.ts", enc("test()")],
        ["node_modules/zod/index.js", enc("x")],
        ["packages/hub/claude", Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 2, 1])],
        ["packages/hub/sherpa-onnx.node", enc("x")],
        ["packages/x/@anthropic-ai/claude-agent-sdk-linux-x64/README.md", enc("x")],
        ["packages/lab/dist/assets/other.wasm", Uint8Array.from([0, 0x61, 0x73, 0x6d])],
        ["packages/lab/dist/big.js", new Uint8Array(FILE_MAX + 1)],
      ]),
    );
    expect(r).toEqual([
      "packages/hub/src/x.test.ts is a test",
      "node_modules/zod/index.js is an installed dependency",
      "packages/hub/claude is a native binary",
      "packages/hub/sherpa-onnx.node is a native binary",
      "packages/x/@anthropic-ai/claude-agent-sdk-linux-x64/README.md is the Claude Code SDK's",
      "packages/lab/dist/assets/other.wasm is WebAssembly that is not the link's (the only WebAssembly that ships)",
      `packages/lab/dist/big.js is ${FILE_MAX + 1} bytes, over ${FILE_MAX}`,
    ]);
  });

  test("the link's WebAssembly, and its copies in the bundles, ship", () => {
    expect(
      refusals(
        new Map([
          [LINK_WASM, link],
          ["packages/app/dist/assets/shrimp_link_bg-x.wasm", link],
        ]),
      ),
    ).toEqual([]);
  });

  test("a build machine's paths, anywhere; in a bundle a dotfile or what a build does not make", () => {
    expect(
      refusals(
        new Map<string, Uint8Array>([
          ["packages/link/generated/x.js", enc("at /home/someone/.cargo/registry/src/x.rs")],
          ["packages/hub/src/a.ts", enc('"/Users/someone/Library"')],
          ["packages/hub/src/b.ts", enc("/nix/store/0123456789abcdfghijklmnpqrsvwxyz-bun/bin")],
          ["packages/lab/dist/.env", enc("KEY=1")],
          ["packages/lab/dist/assets/.cache/x.js", enc("x")],
          ["packages/app/dist/assets/index.js.map", enc("{}")],
          ["packages/app/dist/notes.md", enc("x")],
        ]),
      ),
    ).toEqual([
      "packages/link/generated/x.js names a build machine's paths: a home folder (/home/…/)",
      "packages/hub/src/a.ts names a build machine's paths: a home folder (/Users/…/)",
      "packages/hub/src/b.ts names a build machine's paths: a Nix store path (/nix/store/<hash>-…)",
      "packages/lab/dist/.env is a dotfile in a bundle",
      "packages/lab/dist/assets/.cache/x.js is a dotfile in a bundle",
      "packages/app/dist/assets/index.js.map is not a kind of file a bundle is made of",
      "packages/app/dist/notes.md is not a kind of file a bundle is made of",
    ]);
    // The hub's own test for the Nix store has no hash; a ~ path names nobody.
    expect(machinePath(enc('root.startsWith("/nix/store/")'))).toBeNull();
    expect(machinePath(enc("~/.cargo/registry"))).toBeNull();
  });

  test("no file this checkout would ship names a build machine (the link's WebAssembly too)", () => {
    const tracked = Bun.spawnSync(["git", "-C", ROOT, "ls-files", "-s", "-z"])
      .stdout.toString()
      .split("\0")
      .filter(Boolean)
      .map((l) => ({ path: l.split("\t")[1]!, mode: l.split(" ")[0]! }));
    const planned = planFiles(tracked, ["packages/*", "website"]);
    const code = (p: string) => /\.(ts|tsx|js)$/.test(p) && !p.endsWith(".d.ts");
    const { reached } = reachable(
      new Map(
        planned.map((f) => [f.path, code(f.path) ? readFileSync(join(ROOT, f.path), "utf8") : ""]),
      ),
      new Map(
        ["hub", "os", "protocol", "schema", "link"].map((p) => [
          `packages/${p}`,
          JSON.parse(readFileSync(join(ROOT, "packages", p, "package.json"), "utf8")),
        ]),
      ),
    );
    const named = planned
      .filter((f) => !code(f.path) || reached.has(f.path))
      .filter((f) => machinePath(readFileSync(join(ROOT, f.path))))
      .map((f) => f.path);
    expect(named).toEqual([]);
  });

  test("executables by their first bytes", () => {
    expect(isExecutable(Uint8Array.from([0x7f, 0x45, 0x4c, 0x46]))).toBe(true);
    expect(isExecutable(Uint8Array.from([0xcf, 0xfa, 0xed, 0xfe]))).toBe(true);
    expect(isExecutable(enc("MZ\x90\0"))).toBe(true);
    expect(isExecutable(enc("#!/bin/sh"))).toBe(false);
  });
});

describe("Bun's pins from flake.nix", () => {
  test("the dev shell's version and the linux zips' SHA-256", () => {
    const pins = bunPins(readFileSync(join(ROOT, "flake.nix"), "utf8"));
    if (typeof pins === "string") throw new Error(pins);
    expect(pins.bun).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Object.keys(pins.targets).sort()).toEqual(["linux-arm64", "linux-x64"]);
    expect(pins.targets["linux-x64"]!.url).toBe(
      `https://github.com/oven-sh/bun/releases/download/bun-v${pins.bun}/bun-linux-x64.zip`,
    );
    expect(pins.targets["linux-arm64"]!.url).toEndWith("/bun-linux-aarch64.zip");
    for (const t of Object.values(pins.targets)) expect(t.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("an SRI hash becomes hex; a flake without the pins is refused", () => {
    const flake = (lines: string) => `version = "9.8.7";\n${lines}`;
    const x64 = `x86_64-linux = { target = "linux-x64"; hash = "sha256-${Buffer.alloc(32, 0xab).toString("base64")}"; };`;
    const arm = `aarch64-linux = { target = "linux-aarch64"; hash = "sha256-${Buffer.alloc(32, 1).toString("base64")}"; };`;
    const pins = bunPins(flake(`${x64}\n${arm}`));
    expect(pins).toEqual({
      bun: "9.8.7",
      targets: {
        "linux-x64": {
          url: "https://github.com/oven-sh/bun/releases/download/bun-v9.8.7/bun-linux-x64.zip",
          sha256: "ab".repeat(32),
        },
        "linux-arm64": {
          url: "https://github.com/oven-sh/bun/releases/download/bun-v9.8.7/bun-linux-aarch64.zip",
          sha256: "01".repeat(32),
        },
      },
    });
    expect(bunPins(flake(x64))).toBe("flake.nix pins no Bun for linux-arm64");
    expect(bunPins(x64)).toBe('flake.nix names no Bun version (version = "x.y.z";)');
  });
});

describe("the stamp", () => {
  test("the channel follows the version; the hub reads it as a release", () => {
    const base = {
      order: 3,
      commit: "a".repeat(40),
      protocol: 3,
      runtime: { bun: "1.4.2" },
    };
    expect(stamp({ ...base, version: "0.4.0" }).channel).toBe("stable");
    const s = stamp({ ...base, version: "0.4.0-pre.3" });
    expect(s.channel).toBe("prerelease");
    const root = tempDir();
    writeFileSync(join(root, "RELEASE.json"), JSON.stringify(s));
    expect(detectVersion({ root })).toEqual({ version: "0.4.0-pre.3", order: 3, kind: "release" });
  });
});

describe("the tarball", () => {
  const long = `${"deep/".repeat(25)}file.txt`; // past ustar's 100-byte name
  const files = new Map([
    ["RELEASE.json", { data: enc("{}\n"), mode: 0o644 }],
    ["integrations/claude-code/hooks/report.sh", { data: enc("#!/bin/sh\n"), mode: 0o755 }],
    ["packages/hub/src/cli.ts", { data: enc("x".repeat(1000)), mode: 0o644 }],
    [long, { data: enc("long"), mode: 0o644 }],
  ]);
  const archive = () => tar(entriesOf(files, "openshrimp-hub-0.4.0-pre.1"), 1_700_000_000);

  test("the same files make the same bytes", () => {
    expect(Buffer.from(archive()).equals(Buffer.from(archive()))).toBe(true);
    const gz = (b: Uint8Array<ArrayBuffer>) => Bun.gzipSync(b, { level: 9 });
    expect(Buffer.from(gz(archive())).equals(Buffer.from(gz(archive())))).toBe(true);
  });

  test("folders first, sorted by bytes", () => {
    const paths = entriesOf(files, "top").map((e) => e.path);
    expect(paths.slice(0, 4)).toEqual(["top", "top/RELEASE.json", "top/deep", "top/deep/deep"]);
    expect(paths.indexOf("top/packages/hub/src")).toBeLessThan(
      paths.indexOf("top/packages/hub/src/cli.ts"),
    );
  });

  test("Bun.Archive unpacks it, with the contents and the modes", async () => {
    const out = tempDir();
    await new Bun.Archive(Bun.gzipSync(archive())).extract(out);
    const top = join(out, "openshrimp-hub-0.4.0-pre.1");
    for (const [p, f] of files) {
      expect(readFileSync(join(top, p))).toEqual(Buffer.from(f.data));
      expect(statSync(join(top, p)).mode & 0o777).toBe(f.mode);
    }
  });

  test("tar reads it the same way", () => {
    const file = join(tempDir(), "t.tar");
    writeFileSync(file, archive());
    const list = Bun.spawnSync(["tar", "-tvf", file]);
    expect(list.exitCode).toBe(0);
    const lines = list.stdout.toString().trim().split("\n");
    expect(lines).toHaveLength(entriesOf(files, "x").length);
    expect(lines.find((l) => l.endsWith("report.sh"))).toStartWith("-rwxr-xr-x root/root");
    expect(lines.some((l) => l.endsWith(`openshrimp-hub-0.4.0-pre.1/${long}`))).toBe(true);
  });
});

describe("what the release index takes from this step", () => {
  const pins = bunPins(readFileSync(join(ROOT, "flake.nix"), "utf8"));
  if (typeof pins === "string") throw new Error(pins);
  const part = {
    version: "0.4.0-pre.12",
    order: 12,
    channel: "prerelease" as const,
    commit: "0123456789abcdef0123456789abcdef01234567",
    protocol: 3,
    hub: { file: "openshrimp-hub-0.4.0-pre.12.tar.gz", size: 1_500_000, sha256: "ab".repeat(32) },
    runtime: pins,
  };

  test("the pack's part fits the index's schema (packages/protocol)", () => {
    expect(indexPartProblems(part)).toEqual([]);
  });

  test("a part the index would refuse, in words", () => {
    const bad = indexPartProblems({
      ...part,
      channel: "stable",
      hub: { ...part.hub, file: "../hub.tar.gz" },
      runtime: { ...pins, targets: { "linux-x64": { url: "http://x", sha256: "AB" } } },
    });
    expect(bad.map((l) => l.split(":")[0])).toEqual([
      "hub",
      "runtime.targets.linux-x64",
      "channel",
    ]);
  });
});

describe("what the bundles are built from", () => {
  test("the lab, the app and the workspaces they depend on, followed", () => {
    const ws = new Map<string, Manifest>([
      ["packages/lab", { name: "@x/lab", dependencies: { "@x/schema": "*", react: "1" } }],
      ["packages/app", { name: "@x/app", devDependencies: { "@x/owner": "*" } }],
      ["packages/owner", { name: "@x/owner", dependencies: { "@x/link": "*" } }],
      ["packages/link", { name: "@x/link" }],
      ["packages/schema", { name: "@x/schema" }],
      ["packages/hub", { name: "@x/hub" }],
      ["website", { name: "@x/website" }],
    ]);
    expect(bundleSources(ws)).toEqual([
      "packages/app",
      "packages/lab",
      "packages/link",
      "packages/owner",
      "packages/schema",
    ]);
  });
});

describe("pack, on a checkout", () => {
  const sh = (cwd: string, ...cmd: string[]) => {
    const p = Bun.spawnSync(cmd, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.invalid",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.invalid",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
    if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
    return p.stdout.toString().trim();
  };
  const put = (root: string, path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const pins = (sys: string, zip: string) =>
    `${sys} = { target = "${zip}"; hash = "sha256-${Buffer.alloc(32, 7).toString("base64")}"; };`;
  /** A tiny repository shaped like this one, committed, with its bundles built. */
  const checkout = () => {
    const root = tempDir();
    const pkg = (dir: string, m: object) => put(root, `${dir}/package.json`, JSON.stringify(m));
    put(root, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
    put(root, "bun.lock", "{}");
    put(root, "LICENSE.md", "licence");
    put(root, ".gitignore", "dist/\n");
    put(
      root,
      "flake.nix",
      `version = "1.4.2";\n${pins("x86_64-linux", "linux-x64")}\n${pins("aarch64-linux", "linux-aarch64")}\n`,
    );
    pkg("packages/hub", { name: "@openshrimp/hub", dependencies: { "@openshrimp/os": "*" } });
    put(root, "packages/hub/src/cli.ts", 'import { os } from "@openshrimp/os";\nexport { os };\n');
    put(root, "packages/hub/src/voice/worker.ts", "export {};\n");
    pkg("packages/os", { name: "@openshrimp/os", exports: { ".": "./src/index.ts" } });
    put(root, "packages/os/src/index.ts", "export const os = 1;\n");
    for (const p of ["protocol", "schema", "link"])
      pkg(`packages/${p}`, { name: `@openshrimp/${p}` });
    pkg("packages/lab", { name: "@openshrimp/lab", dependencies: { "@openshrimp/os": "*" } });
    put(root, "packages/lab/src/main.tsx", "export {};\n");
    pkg("packages/app", {
      name: "@openshrimp/app",
      devDependencies: { "@openshrimp/owner-client": "*" },
    });
    pkg("packages/owner-client", { name: "@openshrimp/owner-client" });
    put(root, "packages/owner-client/src/index.ts", "export {};\n");
    put(root, "docs/notes.md", "notes");
    sh(root, "git", "init", "-q");
    sh(root, "git", "add", "-A");
    sh(root, "git", "commit", "-q", "-m", "init");
    put(root, "packages/lab/dist/index.html", "<!doctype html>");
    put(root, "packages/app/dist/index.html", "<!doctype html>");
    return root;
  };
  const run = (root: string, more: { allowDirty?: boolean } = {}) =>
    pack({ root, version: "0.4.0-pre.1", order: 1, out: join(root, "out"), ...more });
  const refusal = async (root: string) => {
    try {
      await run(root);
    } catch (e) {
      if (e instanceof Refused) return e.message;
      throw e;
    }
    return null;
  };

  test("a clean checkout packs, stamped with HEAD", async () => {
    const root = checkout();
    const p = await run(root);
    expect(p.part.commit).toBe(sh(root, "git", "rev-parse", "HEAD"));
    expect(p.part.hub.file).toBe("openshrimp-hub-0.4.0-pre.1.tar.gz");
    const files = await new Bun.Archive(await Bun.file(p.tarball).bytes()).files();
    const stampFile = files.get("openshrimp-hub-0.4.0-pre.1/RELEASE.json")!;
    expect(JSON.parse(await stampFile.text()).commit).toBe(p.part.commit);
    expect(files.has("openshrimp-hub-0.4.0-pre.1/packages/os/src/index.ts")).toBe(true);
    expect(files.has("openshrimp-hub-0.4.0-pre.1/packages/owner-client/src/index.ts")).toBe(false);
  });

  test("a change that ships, or one a bundle is built from, is refused; elsewhere not", async () => {
    const shipped = checkout();
    put(shipped, "packages/hub/src/cli.ts", "export {};\n");
    expect(await refusal(shipped)).toStartWith(
      "files that ship, or that the bundles are built from, differ from HEAD",
    );
    expect((await run(shipped, { allowDirty: true })).files).toBeGreaterThan(0);

    for (const path of ["packages/lab/src/new.ts", "packages/owner-client/src/index.ts"]) {
      const bundle = checkout();
      put(bundle, path, "export const changed = 1;\n");
      expect([path, await refusal(bundle)]).toEqual([
        path,
        expect.stringContaining(path) as unknown as string,
      ]);
    }

    const docs = checkout();
    put(docs, "docs/notes.md", "changed");
    expect(await refusal(docs)).toBeNull();
  });

  test("a link among the files that ship, or in a bundle, is refused", async () => {
    const tracked = checkout();
    symlinkSync("cli.ts", join(tracked, "packages/hub/src/alias.ts"));
    sh(tracked, "git", "add", "-A");
    sh(tracked, "git", "commit", "-q", "-m", "link");
    expect(await refusal(tracked)).toBe(
      "not plain files (a link, a submodule): packages/hub/src/alias.ts",
    );
    const bundle = checkout();
    symlinkSync("/etc/hostname", join(bundle, "packages/lab/dist/host.txt"));
    expect(await refusal(bundle)).toBe("packages/lab/dist/host.txt is not a plain file");
  });

  test("a dotfile in a bundle, and a bad version or order, are refused", async () => {
    const root = checkout();
    put(root, "packages/lab/dist/.env", "TOKEN=x");
    expect(await refusal(root)).toBe(
      "what would ship:\n  packages/lab/dist/.env is a dotfile in a bundle",
    );
    rmSync(join(root, "packages/lab/dist/.env"));
    await expect(pack({ root, version: "0.4", order: 1, out: root })).rejects.toThrow(Refused);
    await expect(pack({ root, version: "0.4.0", order: 0, out: root })).rejects.toThrow(Refused);
  });
});
