// Part of the gate: crates/Cargo.toml is the firmware's own workspace (only shrimp-firmware is a
// member; docs/agents/firmware.md, "Reproducible images"). It must not get in the way of the
// repo's workspace, whose crates sit next to the firmware:
// - every other crate in crates/ is in its `exclude` list: cargo run inside a crate that is not
//   would take crates/Cargo.toml for its workspace and fail ("error inheriting … from workspace
//   root manifest"), and the firmware's build would make it a member;
// - it holds nothing stable cargo cannot read (no `cargo-features`): cargo parses it while looking
//   for any of those crates' workspace;
// - and so `cargo metadata`, run inside each of them with this shell's (stable) cargo, works and
//   finds the repo's workspace, as rust-analyzer opened on that crate would.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const crates = join(root, "crates");
const text = readFileSync(join(crates, "Cargo.toml"), "utf8");
const manifest = Bun.TOML.parse(text) as {
  "cargo-features"?: unknown;
  workspace?: { members?: string[]; exclude?: string[] };
};
const members = manifest.workspace?.members ?? [];
const exclude = manifest.workspace?.exclude ?? [];
const dirs = readdirSync(crates, { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(crates, e.name, "Cargo.toml")))
  .map((e) => e.name);

const fail: string[] = [];
if (members.join() !== "shrimp-firmware") {
  fail.push(`members must be ["shrimp-firmware"], is ${JSON.stringify(members)}`);
}
if (manifest["cargo-features"] !== undefined) {
  fail.push(
    "crates/Cargo.toml has cargo-features: stable cargo in the other crates cannot read it",
  );
}
for (const d of dirs.filter((d) => !members.includes(d) && !exclude.includes(d))) {
  fail.push(`crates/${d}: add "${d}" to exclude in crates/Cargo.toml`);
}
for (const d of exclude.filter((d) => !dirs.includes(d))) {
  fail.push(`crates/Cargo.toml excludes "${d}", which is not a crate in crates/`);
}
for (const d of exclude.filter((d) => dirs.includes(d))) {
  const r = Bun.spawnSync(["cargo", "metadata", "--no-deps", "--format-version", "1"], {
    cwd: join(crates, d),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (r.exitCode !== 0) {
    fail.push(
      `cargo metadata in crates/${d} fails: ${r.stderr.toString().trim().split("\n").slice(0, 2).join(" ")}`,
    );
    continue;
  }
  const ws = (JSON.parse(r.stdout.toString()) as { workspace_root: string }).workspace_root;
  if (ws !== root) fail.push(`cargo in crates/${d} takes ${ws} for its workspace, not the repo's`);
}

if (fail.length > 0) {
  console.error(`check-firmware-workspace:\n  ${fail.join("\n  ")}`);
  process.exit(1);
}
console.log(
  `check-firmware-workspace: ${exclude.length} crate(s) excluded, each read by stable cargo in the repo's workspace; the firmware alone a member`,
);
