// Builds crates/shrimp-link-wasm to WebAssembly and writes packages/link/generated: the
// wasm-bindgen glue (`--target web`), the module (through `wasm-opt -Oz`) and stamp.json (the
// sources it was built from, and its sizes). `bun run link:build` from the repo root, inside
// `nix develop` (cargo, wasm-bindgen and wasm-opt come from the flake). Commit the result.
//
// The module ships (the hub's release, the lab and the phone app), and the repo is public: the
// paths rustc writes into it (panic locations) are remapped, so it names no build machine's home
// folder (`~/.cargo/registry/src/…` becomes `/cargo/registry/src/…`, anything else under the
// home folder `~/…`). The pack step refuses a shipped file with such a path (pack-hub.ts).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { repoRoot, sourceHash } from "../src/stamp.ts";

const out = join(repoRoot, "packages/link/generated");
const home = homedir();
const cargoHome = process.env.CARGO_HOME || join(home, ".cargo");
// The last matching prefix wins: the registry's sources first by their own, shorter name.
const remap = [
  `--remap-path-prefix=${home}=~`,
  `--remap-path-prefix=${repoRoot}=.`,
  `--remap-path-prefix=${join(cargoHome, "registry/src")}=/cargo/registry/src`,
  `--remap-path-prefix=${join(cargoHome, "git/checkouts")}=/cargo/git`,
];
const run = (cmd: string[], env: Record<string, string> = {}) => {
  console.log(`$ ${cmd.join(" ")}`);
  const r = Bun.spawnSync(cmd, {
    cwd: repoRoot,
    stdio: ["inherit", "inherit", "inherit"],
    env: { ...process.env, ...env },
  });
  if (r.exitCode !== 0) process.exit(r.exitCode ?? 1);
};

run(
  [
    "cargo",
    "build",
    "-p",
    "shrimp-link-wasm",
    "--target",
    "wasm32-unknown-unknown",
    "--profile",
    "wasm",
  ],
  { CARGO_ENCODED_RUSTFLAGS: remap.join("\x1f") },
);
const built = join(repoRoot, "target/wasm32-unknown-unknown/wasm/shrimp_link_wasm.wasm");
const raw = readFileSync(built).length;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
run(["wasm-bindgen", "--target", "web", "--out-dir", out, "--out-name", "shrimp_link", built]);
const wasm = join(out, "shrimp_link_bg.wasm");
const bindgen = readFileSync(wasm).length;
run([
  "wasm-opt",
  "-Oz",
  "--enable-bulk-memory",
  "--enable-nontrapping-float-to-int",
  wasm,
  "-o",
  wasm,
]);
const bytes = readFileSync(wasm);
const stamp = {
  sources: sourceHash(),
  sizes: {
    cargo: raw,
    "wasm-bindgen": bindgen,
    "wasm-opt -Oz": bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
  },
};
writeFileSync(join(out, "stamp.json"), JSON.stringify(stamp, null, 2) + "\n");
console.log(stamp);
