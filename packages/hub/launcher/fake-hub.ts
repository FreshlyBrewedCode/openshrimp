import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pointLink, PREVIOUS, CURRENT, writeTrial } from "../src/update/install-root.ts";

/**
 * Tests only (launcher.test.ts, install-e2e.test.ts): what a release's `cli.ts` is in a fake
 * install root. The release's `packages/hub/src/cli.ts` imports this file; it reads the
 * release's `RELEASE.json` and `behavior.json` through the path the launcher started it by
 * (`<root>/releases/<version>/…`), and logs what it does to `<root>/hub.log` (`<version> <what>`).
 *
 * `behavior.json`: `{"mode": "healthy" | "crash" | "never" | "switch" | "exit75" | "healthy75", "afterMs": n, "to": v, "probe": bool}`
 * - healthy: writes its health mark after `afterMs` and runs on;
 * - crash: exits 1 after `afterMs`;
 * - never: runs on, never healthy;
 * - switch: healthy, then after `afterMs` switches `current` to `to` (with a trial record, as
 *   the installer does) and exits 75;
 * - exit75: exits 75 after `afterMs` without switching anything (a hub that is wrong about it);
 * - healthy75: writes its health mark and at once exits 75, switching nothing.
 *
 * `probe`: first logs `probe cwd=<its folder> env=<$DOTENV_PROBE> preload=<what a preload set>
 * caller=<$OPENSHRIMP_CALLER_DIR>` (what Bun read from the folder it was started in, and where
 * the launcher was started).
 *
 * Any mode: when `<root>/restart-<version>` appears, it exits 75 (a hub that installed an update).
 */

const cli = process.argv[1]!;
const release = resolve(cli, "../../../..");
const root = process.env.OPENSHRIMP_HOME ?? "";
const { version } = JSON.parse(readFileSync(join(release, "RELEASE.json"), "utf8")) as {
  version: string;
};
const b = JSON.parse(readFileSync(join(release, "behavior.json"), "utf8")) as {
  mode: "healthy" | "crash" | "never" | "switch" | "exit75" | "healthy75";
  afterMs?: number;
  to?: string;
  probe?: boolean;
};
const log = (what: string) => appendFileSync(join(root, "hub.log"), `${version} ${what}\n`);
const mark = () => {
  mkdirSync(join(root, "health"), { recursive: true });
  writeFileSync(join(root, "health", `${version}.ok`), "{}\n");
  log("healthy");
};

// First of all, so that a "start" in the log means a SIGTERM from now on is taken (tests stop the
// hub as soon as they see it).
process.on("SIGTERM", () => {
  log("stopped");
  process.exit(0);
});
if (b.probe)
  log(
    `probe cwd=${process.cwd()} env=${process.env.DOTENV_PROBE ?? ""} preload=${String((globalThis as { openshrimpProbe?: unknown }).openshrimpProbe ?? "")} caller=${process.env.OPENSHRIMP_CALLER_DIR ?? ""}`,
  );
const [command, ...rest] = process.argv.slice(2);
if (command !== "serve") {
  log(`ran ${[command, ...rest].join(" ")} launcher=${process.env.OPENSHRIMP_LAUNCHER ?? ""}`);
  process.exit(0);
}
log(`start ${rest.join(" ")}`.trim());
const after = b.afterMs ?? 200;
if (b.mode === "crash")
  setTimeout(() => {
    log("crash");
    process.exit(1);
  }, after);
if (b.mode === "healthy") setTimeout(mark, after);
if (b.mode === "healthy75") {
  mark();
  log("exit 75");
  process.exit(75);
}
if (b.mode === "exit75")
  setTimeout(() => {
    log("exit 75");
    process.exit(75);
  }, after);
if (b.mode === "switch") {
  mark();
  setTimeout(() => {
    writeTrial(root, { version: b.to!, from: version, crashes: 0 });
    pointLink(root, PREVIOUS, version);
    pointLink(root, CURRENT, b.to!);
    log(`switch to ${b.to}`);
    process.exit(75);
  }, after);
}
// `<root>/restart-<version>`: what a hub does after installing an update (task K): exit 75.
setInterval(() => {
  const asked = join(root, `restart-${version}`);
  if (existsSync(asked)) {
    rmSync(asked);
    log("restart");
    process.exit(75);
  }
}, 50);
