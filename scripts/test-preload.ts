import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Loaded before every `bun test` (bunfig.toml). No test may resolve the user's real config or
// data dir (~/.config/openshrimp, ~/.local/share/openshrimp) or state dir (~/.local/state/
// openshrimp, where the secrets key lives): a test or a CLI it spawns that forgets --config-dir /
// --data-dir (or clears OPENSHRIMP_CONFIG_DIR / OPENSHRIMP_DATA_DIR / OPENSHRIMP_STATE_DIR) lands
// in this run's temp dirs instead, through the XDG fallbacks too (config.ts). Removed at exit.
const root = mkdtempSync(join(tmpdir(), "openshrimp-test-"));
process.env.XDG_CONFIG_HOME = join(root, "config");
process.env.XDG_DATA_HOME = join(root, "data");
process.env.XDG_STATE_HOME = join(root, "state");
process.env.OPENSHRIMP_STATE_DIR = join(root, "state", "openshrimp");
process.env.OPENSHRIMP_CONFIG_DIR = join(root, "config", "openshrimp");
process.env.OPENSHRIMP_DATA_DIR = join(root, "data", "openshrimp");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
