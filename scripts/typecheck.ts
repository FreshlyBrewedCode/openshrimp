// Typechecks every workspace that has a tsconfig.json (`tsc --noEmit -p`), so the gate
// passes while packages/ is empty and picks up new packages without being edited.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const packages = join(root, "packages");
const dirs = readdirSync(packages, { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(packages, e.name, "tsconfig.json")))
  .map((e) => join(packages, e.name));

let failed = false;
for (const dir of dirs) {
  console.log(`typecheck ${dir.slice(root.length + 1)}`);
  const { exitCode } = Bun.spawnSync(["bunx", "tsc", "--noEmit", "-p", dir], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (exitCode !== 0) failed = true;
}
if (dirs.length === 0) console.log("typecheck: no packages with a tsconfig.json yet");
process.exit(failed ? 1 : 0);
