import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * What the checked-in WebAssembly build was made from: a SHA-256 over the sources of
 * `crates/shrimp-link` and `crates/shrimp-link-wasm` (manifests, sources, the test vectors) and
 * the workspace manifest (the `wasm` profile). `bun run link:build` writes it into
 * `generated/stamp.json`; a test fails when the sources moved on without a rebuild.
 *
 * Not covered: the toolchain (flake.lock) and the lock file's resolution of dependencies that are
 * not pinned exactly. The security dependencies are pinned (`=`), so a rebuild after
 * `cargo update` is a reviewed change anyway.
 */
export const STAMP_INPUTS = [
  "Cargo.toml",
  "crates/shrimp-link/Cargo.toml",
  "crates/shrimp-link/src",
  "crates/shrimp-link/tests/vectors.json",
  "crates/shrimp-link-wasm/Cargo.toml",
  "crates/shrimp-link-wasm/src",
];

export const repoRoot = join(import.meta.dir, "../../..");

function files(path: string): string[] {
  const full = join(repoRoot, path);
  if (!statSync(full).isDirectory()) return [path];
  return readdirSync(full, { withFileTypes: true })
    .flatMap((e) => files(join(path, e.name)))
    .sort();
}

export function sourceHash(): string {
  const h = createHash("sha256");
  for (const f of STAMP_INPUTS.flatMap(files)) {
    h.update(relative(repoRoot, join(repoRoot, f)));
    h.update("\0");
    h.update(readFileSync(join(repoRoot, f)));
    h.update("\0");
  }
  return h.digest("hex");
}
