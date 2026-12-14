// Part of the gate: crates/Cargo.toml is the firmware's own workspace (only shrimp-firmware is a
// member; docs/agents/firmware.md, "Reproducible images"). Every other crate in crates/ belongs to
// the root workspace and must be in its `exclude` list: cargo run inside a crate that is not
// would take crates/Cargo.toml for its workspace and fail ("error inheriting … from workspace
// root manifest"), and the firmware's build would make it a member.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const crates = join(import.meta.dir, "..", "crates");
const manifest = readFileSync(join(crates, "Cargo.toml"), "utf8");
const list = (key: string): string[] => {
  const m = new RegExp(`^${key}\\s*=\\s*\\[([^\\]]*)\\]`, "m").exec(manifest);
  return [...(m?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((x) => x[1] ?? "");
};
const members = list("members");
const exclude = list("exclude");
const dirs = readdirSync(crates, { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(crates, e.name, "Cargo.toml")))
  .map((e) => e.name);

const missing = dirs.filter((d) => !members.includes(d) && !exclude.includes(d));
const stale = exclude.filter((d) => !dirs.includes(d));
if (members.join() !== "shrimp-firmware")
  console.error(`members must be ["shrimp-firmware"], is ${JSON.stringify(members)}`);
for (const d of missing) console.error(`crates/${d}: add "${d}" to exclude in crates/Cargo.toml`);
for (const d of stale)
  console.error(`crates/Cargo.toml excludes "${d}", which is not a crate in crates/`);
if (missing.length > 0 || stale.length > 0 || members.join() !== "shrimp-firmware") process.exit(1);
console.log(
  `check-firmware-workspace: ${exclude.length} crate(s) excluded, the firmware alone a member`,
);
