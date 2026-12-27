#!/usr/bin/env bun
/**
 * Packs the hub as a release tarball (docs/agents/releases.md, "The hub's release tarball";
 * epic #227).
 *
 * One tarball for every platform: the sources the hub runs, the built design lab and phone app,
 * the Claude Code plugin, the licences and a stamp (`RELEASE.json`), under one folder
 * `openshrimp-hub-<version>/` laid out as in a checkout. No `node_modules`, no test, no native
 * binary: the target installs the dependencies itself from the lockfile the tarball carries
 * (`bun install --frozen-lockfile --production --filter @openshrimp/hub`), so nothing of a third
 * party is re-hosted (the Claude Code binary the brain's adapter pulls in above all).
 *
 *   bun scripts/release/pack-hub.ts --version <x.y.z[-pre.N]> --order <n> [--out <dir>]
 *                                   [--allow-dirty]
 *
 * Run it from a checkout after `bun run lab:build` and `bun run app:build`. It packs HEAD: the
 * stamp names HEAD's commit, and every file that ships or that the bundles are built from must
 * match it. It writes
 * `<out>/openshrimp-hub-<version>.tar.gz` and `<out>/openshrimp-hub-<version>.json` (what the
 * release index needs from this step: the tarball's size and SHA-256, and Bun's pins from
 * flake.nix), prints a summary on stderr, and exits 1 when it refuses (in words), 2 for a wrong
 * call. The core (`planFiles`, `reachable`, `refusals`, `bunPins`, `tar`) is pure, and `pack`
 * runs on any checkout; both are tested in `pack-hub.test.ts`.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join, posix, relative } from "node:path";
import { parseArgs } from "node:util";

import {
  PROTOCOL_VERSION,
  ReleaseIndex,
  ReleaseRuntime,
} from "../../packages/protocol/src/index.ts";
import { trustsTestKey } from "../../packages/hub/src/update/manifest.ts";
import { detectVersion, parseVersion, RELEASE_FILE } from "../../packages/hub/src/version.ts";

const ROOT = join(import.meta.dir, "../..");

/** The workspaces whose sources ship: the hub and what it imports at run time. */
export const SOURCE_PACKAGES = ["hub", "os", "protocol", "schema", "link"] as const;
/** The built bundles that ship (the hub serves them): `packages/<name>/dist`. */
export const BUNDLES = ["lab", "app"] as const;
/** Where the hub's code starts: its CLI, and the speech worker it spawns as a script. */
export const ENTRIES = ["packages/hub/src/cli.ts", "packages/hub/src/voice/worker.ts"];
/** The targets a release names a Bun for (nix system → release target). macOS comes later. */
export const TARGETS: Record<string, string> = {
  "x86_64-linux": "linux-x64",
  "aarch64-linux": "linux-arm64",
};
/** A file bigger than this is not ours to ship (the largest today is ~0.6 MB). */
export const FILE_MAX = 8 * 1024 * 1024;

const CODE = /\.(ts|tsx|js|mjs|cjs)$/;
const isCode = (p: string) => CODE.test(p) && !p.endsWith(".d.ts");
const TEST = /\.test\.(ts|tsx|js|mjs|cjs)$/;
/** Python tests have no name of their own to go by: the folder and pytest's config. */
const INTEGRATION_TESTS = /^integrations\/[^/]+\/(tests\/|pytest\.ini$)/;

export interface Tracked {
  path: string;
  /** git's mode: 100644 or 100755 (anything else is refused). */
  mode: string;
}

/**
 * The tracked files that ship before the import walk: the root manifest, lockfile and licence;
 * every workspace's package.json (the frozen lockfile names them all); the source packages but
 * their tests, fixtures, scripts, evals and tool configs; the plugin.
 */
export function planFiles(tracked: readonly Tracked[], workspaces: readonly string[]): Tracked[] {
  const manifests = workspaces.map((w) => new Bun.Glob(`${w}/package.json`));
  const source = new RegExp(`^packages/(${SOURCE_PACKAGES.join("|")})/`);
  return tracked.filter(({ path: p }) => {
    if (["package.json", "bun.lock", "LICENSE.md"].includes(p)) return true;
    if (manifests.some((g) => g.match(p))) return true;
    if (INTEGRATION_TESTS.test(p)) return false;
    if (p.startsWith("integrations/") || p.startsWith(".claude-plugin/")) return true;
    if (!source.test(p)) return false;
    const inPkg = p.split("/").slice(2).join("/");
    return !(
      TEST.test(p) ||
      /(^|\/)fixtures\//.test(inPkg) ||
      /^(scripts|eval)\//.test(inPkg) ||
      ["tsconfig.json", "bunfig.toml"].includes(inPkg)
    );
  });
}

export interface PackageJson {
  name: string;
  dependencies?: Record<string, string>;
  exports?: string | Record<string, string>;
}

/** The package a bare import names: `@scope/name` or `name`. */
const packageOf = (spec: string) =>
  spec
    .split("/")
    .slice(0, spec.startsWith("@") ? 2 : 1)
    .join("/");

/** A workspace's export for a subpath (`.`, `./bun`, `./generated/x.json`), or null. */
function exported(pkg: PackageJson, sub: string): string | null {
  const map = typeof pkg.exports === "string" ? { ".": pkg.exports } : (pkg.exports ?? {});
  if (map[sub]) return map[sub];
  for (const [k, v] of Object.entries(map))
    if (k.endsWith("/*") && sub.startsWith(k.slice(0, -1)))
      return v.replace("*", sub.slice(k.length - 1));
  return null;
}

/**
 * The code the hub can load, from its entries: every static, dynamic and require import of a
 * file that ships, followed through relative paths and the workspaces' exports. A bare import
 * must be a dependency (not a devDependency: the target installs with `--production`) of the
 * importing workspace; a relative one, or a workspace's export, must be a file that ships.
 */
export function reachable(
  files: ReadonlyMap<string, string>,
  packages: ReadonlyMap<string, PackageJson>,
  entries: readonly string[] = ENTRIES,
): { reached: Set<string>; problems: string[] } {
  const byName = new Map([...packages].map(([dir, p]) => [p.name, dir]));
  const reached = new Set<string>();
  const problems: string[] = [];
  const queue = [...entries];
  for (const e of entries) if (!files.has(e)) problems.push(`the entry ${e} does not ship`);
  while (queue.length) {
    const file = queue.pop()!;
    if (reached.has(file) || !files.has(file)) continue;
    reached.add(file);
    const dir = file.split("/").slice(0, 2).join("/");
    const pkg = packages.get(dir);
    const loader = file.endsWith(".tsx") ? "tsx" : file.endsWith(".ts") ? "ts" : "js";
    const source = files.get(file)!.replace(/^#!.*/, "");
    const imports = new Bun.Transpiler({ loader }).scanImports(source);
    for (const { path: spec } of imports) {
      let target: string | null = null;
      if (spec.startsWith(".")) target = posix.normalize(posix.join(posix.dirname(file), spec));
      else if (spec === "bun" || spec.startsWith("bun:") || isBuiltin(spec)) continue;
      else {
        const name = packageOf(spec);
        if (!pkg?.dependencies?.[name]) {
          problems.push(
            `${file} imports ${spec}, which is not among ${pkg?.name ?? dir}'s dependencies (a devDependency is not installed)`,
          );
          continue;
        }
        const wsDir = byName.get(name);
        if (!wsDir) continue; // from npm, installed on the target
        const sub = exported(packages.get(wsDir)!, `.${spec.slice(name.length)}`);
        if (!sub) {
          problems.push(`${file} imports ${spec}, which ${name} does not export`);
          continue;
        }
        target = posix.normalize(posix.join(wsDir, sub));
      }
      if (!files.has(target))
        problems.push(`${file} imports ${spec} (${target}), which does not ship`);
      else if (isCode(target)) queue.push(target);
    }
  }
  return { reached, problems };
}

/** Our one WebAssembly module (built from crates/shrimp-link); the bundles carry copies of it. */
export const LINK_WASM = "packages/link/generated/shrimp_link_bg.wasm";

/** Whether bytes start like an executable (ELF, Mach-O, PE). */
export function isExecutable(b: Uint8Array): boolean {
  const head = Buffer.from(b.subarray(0, 4)).toString("hex");
  return (
    head === "7f454c46" ||
    ["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe"].includes(head) ||
    head.startsWith("4d5a")
  );
}

/** The kinds of file a built bundle may hold; anything else in `dist` is refused (source maps too). */
export const BUNDLE_FILES = /\.(html|css|js|json|webmanifest|wasm|png|svg|webp|ico|woff2)$/;

/**
 * What in a shipped file names a build machine: a home folder (`/home/<user>/`, `/Users/<user>/`,
 * `C:\Users\<user>\`) or a Nix store path (`/nix/store/<hash>-`). The repo is public, and a
 * user name is private; the reason never quotes it. null: none.
 */
export function machinePath(b: Uint8Array): string | null {
  const s = Buffer.from(b).toString("latin1");
  if (/\/home\/[a-z_][a-z0-9_.-]*\//i.test(s)) return "a home folder (/home/…/)";
  if (/\/Users\/[A-Za-z0-9_.-]+\//.test(s)) return "a home folder (/Users/…/)";
  if (/[A-Za-z]:\\Users\\/.test(s)) return "a home folder (C:\\Users\\…)";
  if (/\/nix\/store\/[0-9a-z]{32}-/.test(s)) return "a Nix store path (/nix/store/<hash>-…)";
  return null;
}

/**
 * Why the files may not ship, one line each: tests, dependencies, binaries, foreign WebAssembly,
 * big files, a build machine's paths, and in the bundles anything but what a build makes.
 */
export function refusals(files: ReadonlyMap<string, Uint8Array>): string[] {
  const out: string[] = [];
  const linkWasm = files.get(LINK_WASM);
  const link = linkWasm ? Buffer.from(linkWasm) : null;
  for (const [p, b] of files) {
    if (TEST.test(p)) out.push(`${p} is a test`);
    if (/(^|\/)node_modules\//.test(p)) out.push(`${p} is an installed dependency`);
    if (/@anthropic-ai|claude-agent-sdk/.test(p)) out.push(`${p} is the Claude Code SDK's`);
    if (/\.(node|so|dylib|dll|exe)$/.test(p) || isExecutable(b))
      out.push(`${p} is a native binary`);
    if (p.endsWith(".wasm") && !(link && Buffer.from(b).equals(link)))
      out.push(`${p} is WebAssembly that is not the link's (the only WebAssembly that ships)`);
    if (b.length > FILE_MAX) out.push(`${p} is ${b.length} bytes, over ${FILE_MAX}`);
    const machine = machinePath(b);
    if (machine) out.push(`${p} names a build machine's paths: ${machine}`);
    const inBundle = /^packages\/[^/]+\/dist\/(.*)$/.exec(p)?.[1];
    if (inBundle !== undefined && inBundle.split("/").some((seg) => seg.startsWith(".")))
      out.push(`${p} is a dotfile in a bundle`);
    else if (inBundle !== undefined && !BUNDLE_FILES.test(inBundle))
      out.push(`${p} is not a kind of file a bundle is made of`);
  }
  return out;
}

export interface BunPins {
  bun: string;
  targets: Record<string, { url: string; sha256: string }>;
}

/** Bun's version and its official zips' SHA-256 per release target, from flake.nix. */
export function bunPins(flake: string): BunPins | string {
  const version = /^\s*version = "(\d+\.\d+\.\d+)";/m.exec(flake)?.[1];
  if (!version) return 'flake.nix names no Bun version (version = "x.y.z";)';
  const targets: BunPins["targets"] = {};
  const line = /(\S+) = \{ target = "([a-z0-9-]+)"; hash = "sha256-([A-Za-z0-9+/=]{44})"; \};/g;
  for (const [, system, zip, hash] of flake.matchAll(line)) {
    const target = TARGETS[system!];
    if (!target) continue;
    targets[target] = {
      url: `https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-${zip}.zip`,
      sha256: Buffer.from(hash!, "base64").toString("hex"),
    };
  }
  const missing = Object.values(TARGETS).filter((t) => !targets[t]);
  if (missing.length) return `flake.nix pins no Bun for ${missing.join(", ")}`;
  return { bun: version, targets };
}

/** The stamp a packed release carries at its root (`RELEASE.json`; `version.ts` reads it). */
export interface Stamp {
  version: string;
  order: number;
  channel: "stable" | "prerelease";
  commit: string;
  protocol: number;
  runtime: { bun: string };
}

export function stamp(s: Omit<Stamp, "channel">): Stamp {
  return {
    version: s.version,
    order: s.order,
    channel: s.version.includes("-pre.") ? "prerelease" : "stable",
    commit: s.commit,
    protocol: s.protocol,
    runtime: s.runtime,
  };
}

/** What this step gives the release index (`openshrimp-hub-<version>.json`, next to the tarball). */
export interface IndexPart {
  version: string;
  order: number;
  channel: "stable" | "prerelease";
  commit: string;
  protocol: number;
  hub: { file: string; size: number; sha256: string };
  runtime: BunPins;
}

/**
 * Why the part would not fit the release index (`ReleaseIndex`, packages/protocol), field by
 * field with the index's own schema; the runtime zips' sizes are the release workflow's to add.
 */
export function indexPartProblems(part: IndexPart): string[] {
  const shape = ReleaseIndex.shape;
  const target = ReleaseRuntime.shape.targets.valueType.omit({ size: true });
  const checks: [string, { success: boolean; error?: { issues: { message: string }[] } }][] = [
    ["version", shape.version.safeParse(part.version)],
    ["order", shape.order.safeParse(part.order)],
    ["channel", shape.channel.safeParse(part.channel)],
    ["commit", shape.commit.safeParse(part.commit)],
    ["protocol", shape.protocol.safeParse(part.protocol)],
    ["hub", shape.hub.safeParse(part.hub)],
    ["runtime.bun", ReleaseRuntime.shape.bun.safeParse(part.runtime.bun)],
    ...Object.entries(part.runtime.targets).map(
      ([t, v]) =>
        [`runtime.targets.${t}`, target.safeParse(v)] as [
          string,
          ReturnType<typeof target.safeParse>,
        ],
    ),
  ];
  const out = checks.flatMap(([field, r]) =>
    r.success ? [] : [`${field}: ${r.error!.issues.map((i) => i.message).join("; ")}`],
  );
  if ((part.channel === "stable") === part.version.includes("-pre."))
    out.push(`channel: ${part.channel} does not go with the version ${part.version}`);
  return out;
}

export interface Entry {
  path: string;
  mode: number;
  /** null: a folder. */
  data: Uint8Array | null;
}

/** One ustar header field: text or an octal number, NUL-padded. */
function field(h: Uint8Array, at: number, len: number, value: string) {
  const b = Buffer.from(value, "utf8");
  if (b.length > len) throw new Error(`tar: "${value}" does not fit ${len} bytes`);
  h.set(b, at);
}
const octal = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");

/** A path as ustar's name (100 bytes) and prefix (155), split at a slash. */
function splitName(path: string): [string, string] {
  if (Buffer.byteLength(path) <= 100) return [path, ""];
  for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
    const [prefix, name] = [path.slice(0, i), path.slice(i + 1)];
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return [name, prefix];
  }
  throw new Error(`tar: the path ${path} is too long`);
}

/**
 * A ustar archive of the entries, in the order given: owner 0, the same time on every entry, so
 * the same files make the same bytes.
 */
export function tar(entries: readonly Entry[], mtime: number): Uint8Array<ArrayBuffer> {
  const blocks: Uint8Array[] = [];
  let size = 0;
  for (const e of entries) {
    const h = new Uint8Array(512);
    const [name, prefix] = splitName(e.data === null ? `${e.path}/` : e.path);
    field(h, 0, 100, name);
    field(h, 100, 8, octal(e.mode, 8));
    field(h, 108, 8, octal(0, 8));
    field(h, 116, 8, octal(0, 8));
    field(h, 124, 12, octal(e.data?.length ?? 0, 12));
    field(h, 136, 12, octal(mtime, 12));
    h.fill(0x20, 148, 156);
    field(h, 156, 1, e.data === null ? "5" : "0");
    field(h, 257, 6, "ustar");
    field(h, 263, 2, "00");
    field(h, 265, 32, "root");
    field(h, 297, 32, "root");
    field(h, 345, 155, prefix);
    const sum = h.reduce((a, b) => a + b, 0);
    field(h, 148, 8, octal(sum, 7)); // six digits, NUL, space
    h[154] = 0;
    blocks.push(h);
    size += 512;
    if (e.data) {
      blocks.push(e.data);
      const pad = (512 - (e.data.length % 512)) % 512;
      blocks.push(new Uint8Array(pad));
      size += e.data.length + pad;
    }
  }
  blocks.push(new Uint8Array(1024));
  size += 1024;
  const out = new Uint8Array(size);
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

/** The folders and files under `top/`, sorted, every folder before what is in it. */
export function entriesOf(
  files: ReadonlyMap<string, { data: Uint8Array; mode: number }>,
  top: string,
): Entry[] {
  const dirs = new Set<string>([top]);
  for (const p of files.keys()) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(`${top}/${parts.slice(0, i).join("/")}`);
  }
  const all: Entry[] = [
    ...[...dirs].map((d) => ({ path: d, mode: 0o755, data: null })),
    ...[...files].map(([p, f]) => ({ path: `${top}/${p}`, mode: f.mode, data: f.data })),
  ];
  // Byte order, a folder as its path plus a slash: the same on every machine and locale.
  const key = (e: Entry) => Buffer.from(e.data === null ? `${e.path}/` : e.path);
  return all.sort((a, b) => Buffer.compare(key(a), key(b)));
}

// ---------------------------------------------------------------------------------------------

/** A refusal, in words (exit 1). */
export class Refused extends Error {}

function git(root: string, args: string[]): string {
  const p = Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Refused(`git ${args.join(" ")}: ${p.stderr.toString().trim()}`);
  return p.stdout.toString();
}

/** Every file under a folder; a link or anything else that is not a file or folder, refused. */
function walk(dir: string, root: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p, root);
    if (e.isFile()) return [p];
    throw new Refused(`${relative(root, p)} is not a plain file`);
  });
}

export interface Manifest extends PackageJson {
  devDependencies?: Record<string, string>;
}

/**
 * The workspaces the bundles are built from: the lab, the app, and every workspace they depend
 * on (dependencies and devDependencies, followed). Their files must match the commit too, or a
 * bundle could hold what no commit has.
 */
export function bundleSources(workspaces: ReadonlyMap<string, Manifest>): string[] {
  const byName = new Map([...workspaces].map(([dir, p]) => [p.name, dir]));
  const out = new Set<string>();
  const queue: string[] = BUNDLES.map((b) => `packages/${b}`);
  while (queue.length) {
    const dir = queue.pop()!;
    if (out.has(dir) || !workspaces.has(dir)) continue;
    out.add(dir);
    const m = workspaces.get(dir)!;
    for (const name of Object.keys({ ...m.dependencies, ...m.devDependencies })) {
      const d = byName.get(name);
      if (d) queue.push(d);
    }
  }
  return [...out].sort();
}

export interface PackOptions {
  /** The checkout to pack (the repository's root). */
  root: string;
  version: string;
  order: number;
  /** Where the tarball and its index part go. */
  out: string;
  /** Pack files that differ from HEAD (a trial; never for a release). */
  allowDirty?: boolean;
}

export interface Packed {
  tarball: string;
  part: IndexPart;
  files: number;
  bytes: number;
  unreached: number;
}

/**
 * Packs the checkout at `root` as it is at HEAD: the stamp names HEAD, and every file that ships
 * or that the bundles are built from must match it (unless `allowDirty`). Throws `Refused`.
 */
export async function pack(o: PackOptions): Promise<Packed> {
  const { root, version, order } = o;
  if (!parseVersion(version)) throw new Refused(`"${version}" is not a release version`);
  if (!Number.isInteger(order) || order < 1 || order > 0xffffffff)
    throw new Refused(`the order is 1 or more (a u32), not ${order}`);

  // What git tracks at HEAD: the commit the stamp names.
  const commit = git(root, ["rev-parse", "HEAD"]).trim();
  const tracked = git(root, ["ls-files", "-s", "-z"])
    .split("\0")
    .filter(Boolean)
    .map((l) => {
      const [meta, path] = l.split("\t") as [string, string];
      return { path, mode: meta.split(" ")[0]! };
    });
  const rootManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    workspaces: string[];
  };
  const planned = planFiles(tracked, rootManifest.workspaces);
  const odd = planned.filter((f) => f.mode !== "100644" && f.mode !== "100755");
  if (odd.length)
    throw new Refused(
      `not plain files (a link, a submodule): ${odd.map((f) => f.path).join(", ")}`,
    );
  const workspaces = new Map(
    planned
      .filter((f) => f.path.endsWith("/package.json"))
      .map((f) => [
        f.path.slice(0, -"/package.json".length),
        JSON.parse(readFileSync(join(root, f.path), "utf8")) as Manifest,
      ]),
  );
  // Changed or untracked: the files that ship, and all the bundles are built from.
  const watched = [...planned.map((f) => f.path), ...bundleSources(workspaces)];
  const dirty = git(root, [
    "status",
    "--porcelain",
    "-z",
    "--untracked-files=all",
    "--",
    ...watched,
  ])
    .split("\0")
    .filter(Boolean);
  if (dirty.length && !o.allowDirty)
    throw new Refused(
      `files that ship, or that the bundles are built from, differ from HEAD (commit them, or --allow-dirty for a trial): ${dirty.join(", ")}`,
    );

  // The import walk: code ships only when the hub can load it.
  const shippedPaths = new Map(
    planned.map((f) => [f.path, isCode(f.path) ? readFileSync(join(root, f.path), "utf8") : ""]),
  );
  const packages = new Map(
    SOURCE_PACKAGES.map((p) => [`packages/${p}`, workspaces.get(`packages/${p}`)!]),
  );
  const missing = [...packages].filter(([, m]) => !m).map(([d]) => d);
  if (missing.length) throw new Refused(`no package.json in ${missing.join(", ")}`);
  const { reached, problems } = reachable(shippedPaths, packages);
  if (problems.length) throw new Refused(`the hub's imports:\n  ${problems.join("\n  ")}`);
  const unreached = planned.filter((f) => isCode(f.path) && !reached.has(f.path));

  // The files, with the bundles from disk.
  const files = new Map<string, { data: Uint8Array; mode: number }>();
  for (const f of planned)
    if (!isCode(f.path) || reached.has(f.path))
      files.set(f.path, {
        data: readFileSync(join(root, f.path)),
        mode: f.mode === "100755" ? 0o755 : 0o644,
      });
  for (const b of BUNDLES) {
    const dist = join(root, "packages", b, "dist");
    if (!existsSync(join(dist, "index.html")))
      throw new Refused(`packages/${b}/dist is not built (bun run ${b}:build)`);
    for (const f of walk(dist, root))
      files.set(relative(root, f), { data: readFileSync(f), mode: 0o644 });
  }

  const pins = bunPins(readFileSync(join(root, "flake.nix"), "utf8"));
  if (typeof pins === "string") throw new Refused(pins);
  const st = stamp({
    version,
    order,
    commit,
    protocol: PROTOCOL_VERSION,
    runtime: { bun: pins.bun },
  });
  files.set(RELEASE_FILE, { data: Buffer.from(`${JSON.stringify(st, null, 2)}\n`), mode: 0o644 });

  const refused = refusals(new Map([...files].map(([p, f]) => [p, f.data])));
  if (refused.length) throw new Refused(`what would ship:\n  ${refused.join("\n  ")}`);

  const top = `openshrimp-hub-${version}`;
  const mtime = Number(git(root, ["show", "-s", "--format=%ct", commit]).trim());
  const tarball = Bun.gzipSync(tar(entriesOf(files, top), mtime), { level: 9 });

  await checkUnpacked(tarball, top, version, order, [...files.keys()]);

  const file = `${top}.tar.gz`;
  const part: IndexPart = {
    version,
    order,
    channel: st.channel,
    commit,
    protocol: st.protocol,
    hub: { file, size: tarball.length, sha256: sha256(tarball) },
    runtime: pins,
  };
  const misfits = indexPartProblems(part);
  if (misfits.length)
    throw new Refused(`the release index would not take it:\n  ${misfits.join("\n  ")}`);
  mkdirSync(o.out, { recursive: true });
  await Bun.write(join(o.out, file), tarball);
  await Bun.write(join(o.out, `${top}.json`), `${JSON.stringify(part, null, 2)}\n`);
  return {
    tarball: join(o.out, file),
    part,
    files: files.size,
    bytes: [...files.values()].reduce((a, f) => a + f.data.length, 0),
    unreached: unreached.length,
  };
}

/**
 * Unpacks a tarball as a target would (`Bun.Archive`) and checks what it says: a release of this
 * version and order, never trusting the TEST key, holding exactly `names` under `top`.
 */
async function checkUnpacked(
  tarball: Uint8Array,
  top: string,
  version: string,
  order: number,
  names: readonly string[],
): Promise<void> {
  const check = mkdtempSync(join(tmpdir(), "openshrimp-pack-"));
  try {
    await new Bun.Archive(tarball).extract(check);
    if (readdirSync(check).join("\n") !== top)
      throw new Refused(`the unpacked tarball does not hold one folder ${top}`);
    const unpacked = join(check, top);
    const v = detectVersion({ root: unpacked, warn: (l) => console.error(`pack-hub: ${l}`) });
    if (v.kind !== "release" || v.version !== version || v.order !== order)
      throw new Refused(`the unpacked tarball reads as ${JSON.stringify(v)}`);
    if (trustsTestKey(unpacked, true))
      throw new Refused("the unpacked tarball would trust the TEST release key");
    const back = walk(unpacked, unpacked)
      .map((f) => relative(unpacked, f))
      .sort();
    if (back.join("\n") !== [...names].sort().join("\n"))
      throw new Refused("the unpacked tarball does not hold exactly the files packed");
  } finally {
    rmSync(check, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// Re-stamping a pre-release's tarball for its stable release (docs/agents/releases.md, "A stable
// release"): the same files, byte for byte, but the stamp.

/** A ustar archive as `tar` writes it, read back: its entries and the one time they all carry. */
export function untar(bytes: Uint8Array): { entries: Entry[]; mtime: number } {
  const text = (at: number, len: number) => {
    const b = bytes.subarray(at, at + len);
    const end = b.indexOf(0);
    return Buffer.from(end === -1 ? b : b.subarray(0, end)).toString("utf8");
  };
  const num = (at: number, len: number) => {
    const t = text(at, len).trim();
    if (!/^[0-7]+$/.test(t)) throw new Refused("the tarball has a header that does not read");
    return parseInt(t, 8);
  };
  const entries: Entry[] = [];
  let mtime: number | null = null;
  let at = 0;
  for (;;) {
    if (at + 512 > bytes.length) throw new Refused("the tarball ends without its end blocks");
    const h = bytes.subarray(at, at + 512);
    if (h.every((x) => x === 0)) break;
    const sum = h.reduce((a, b, i) => a + (i >= 148 && i < 156 ? 0x20 : b), 0);
    if (num(at + 148, 8) !== sum) throw new Refused("the tarball has a header whose sum is wrong");
    const prefix = text(at + 345, 155);
    const name = text(at + 0, 100);
    const path = prefix ? `${prefix}/${name}` : name;
    const type = String.fromCharCode(h[156]!);
    const size = num(at + 124, 12);
    const time = num(at + 136, 12);
    if (mtime !== null && time !== mtime)
      throw new Refused("the tarball's entries do not all carry the same time");
    mtime = time;
    at += 512;
    if (type === "5") {
      if (!path.endsWith("/") || size !== 0)
        throw new Refused(`the tarball's folder ${path} is odd`);
      entries.push({ path: path.slice(0, -1), mode: num(at - 512 + 100, 8), data: null });
    } else if (type === "0") {
      if (at + size > bytes.length) throw new Refused(`the tarball ends inside ${path}`);
      entries.push({ path, mode: num(at - 512 + 100, 8), data: bytes.slice(at, at + size) });
      at += size + ((512 - (size % 512)) % 512);
    } else throw new Refused(`the tarball holds ${path}, which is not a plain file or a folder`);
  }
  return { entries, mtime: mtime ?? 0 };
}

export interface Restamped {
  /** The new tarball's bytes. */
  tarball: Uint8Array<ArrayBuffer>;
  /** Its file name (`openshrimp-hub-<version>.tar.gz`). */
  file: string;
  /** The stamp it held, and the one it holds now. */
  from: Stamp;
  stamp: Stamp;
  /** The files it holds (the stamp among them). */
  files: number;
}

/**
 * The tarball of a release, stamped for another release of the same commit: every file the same
 * bytes and mode, under the new version's folder, with a `RELEASE.json` that names the new
 * version, order and channel (the commit, the protocol and Bun stay). Nothing is built: the files
 * come out of the tarball given. It must be one this script made (read back, it packs to the
 * same bytes), and the result is checked as `pack` checks its own.
 */
export async function restamp(
  gz: Uint8Array,
  to: { version: string; order: number },
): Promise<Restamped> {
  if (!parseVersion(to.version)) throw new Refused(`"${to.version}" is not a release version`);
  if (!Number.isInteger(to.order) || to.order < 1 || to.order > 0xffffffff)
    throw new Refused(`the order is 1 or more (a u32), not ${to.order}`);
  let raw: Uint8Array;
  try {
    raw = Bun.gunzipSync(new Uint8Array(gz));
  } catch {
    throw new Refused("the tarball is not gzip");
  }
  const { entries, mtime } = untar(raw);
  const tops = new Set(entries.map((e) => e.path.split("/")[0]!));
  if (tops.size !== 1) throw new Refused("the tarball does not hold one folder");
  const oldTop = [...tops][0]!;
  const files = new Map<string, { data: Uint8Array; mode: number }>();
  for (const e of entries)
    if (e.data !== null) files.set(e.path.slice(oldTop.length + 1), { data: e.data, mode: e.mode });
  // Read back, it must be what `tar` and `entriesOf` make of these files: nothing is lost or added.
  if (Buffer.compare(tar(entriesOf(files, oldTop), mtime), raw) !== 0)
    throw new Refused(
      "the tarball is not one pack-hub.ts made (it does not pack to the same bytes)",
    );
  const st = files.get(RELEASE_FILE);
  if (!st) throw new Refused(`the tarball has no ${RELEASE_FILE}`);
  let from: Stamp;
  try {
    from = JSON.parse(new TextDecoder().decode(st.data)) as Stamp;
  } catch {
    throw new Refused(`the tarball's ${RELEASE_FILE} is not JSON`);
  }
  if (oldTop !== `openshrimp-hub-${from.version}`)
    throw new Refused(`the tarball's folder ${oldTop} is not its stamp's version ${from.version}`);
  const stamped = stamp({
    version: to.version,
    order: to.order,
    commit: from.commit,
    protocol: from.protocol,
    runtime: from.runtime,
  });
  files.set(RELEASE_FILE, {
    data: Buffer.from(`${JSON.stringify(stamped, null, 2)}\n`),
    mode: st.mode,
  });
  const refused = refusals(new Map([...files].map(([p, f]) => [p, f.data])));
  if (refused.length) throw new Refused(`what would ship:\n  ${refused.join("\n  ")}`);
  const top = `openshrimp-hub-${to.version}`;
  const tarball = Bun.gzipSync(tar(entriesOf(files, top), mtime), { level: 9 });
  await checkUnpacked(tarball, top, to.version, to.order, [...files.keys()]);
  return { tarball, file: `${top}.tar.gz`, from, stamp: stamped, files: files.size };
}

const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;

async function main(argv: string[]): Promise<number> {
  const usage =
    "usage: bun scripts/release/pack-hub.ts --version <x.y.z[-pre.N]> --order <n> [--out <dir>] [--allow-dirty]";
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        version: { type: "string" },
        order: { type: "string" },
        out: { type: "string" },
        "allow-dirty": { type: "boolean", default: false },
      },
      strict: true,
    }));
  } catch (e) {
    console.error(`pack-hub: ${(e as Error).message}\n${usage}`);
    return 2;
  }
  const version = values.version ?? "";
  if (!parseVersion(version) || !/^[1-9]\d*$/.test(values.order ?? "")) {
    console.error(
      `pack-hub: a release version (x.y.z or x.y.z-pre.N) and an order (1 or more)\n${usage}`,
    );
    return 2;
  }
  const p = await pack({
    root: ROOT,
    version,
    order: Number(values.order),
    out: values.out ?? join(ROOT, "dist"),
    allowDirty: values["allow-dirty"],
  });
  console.error(
    `Packed ${p.tarball}: ${p.files} files, ${mb(p.bytes)} unpacked, ${mb(p.part.hub.size)} packed; sha256 ${p.part.hub.sha256}.\n` +
      `${version} (order ${p.part.order}, ${p.part.channel}) from ${p.part.commit.slice(0, 12)}, for Bun ${p.part.runtime.bun}; ${p.unreached} code files no entry reaches were left out.`,
  );
  return 0;
}

if (import.meta.main)
  main(Bun.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`pack-hub: ${e instanceof Refused ? "refused: " : ""}${(e as Error).message}`);
      process.exit(1);
    },
  );
