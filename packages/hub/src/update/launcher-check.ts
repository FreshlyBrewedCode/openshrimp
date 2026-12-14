import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readLaunch, shellReads } from "./install-root.ts";

/**
 * Before a release's launcher replaces the one in the install root (adoptLauncher), it has to
 * show that it still does the launcher's work (docs/agents/releases.md, "The launcher"; #272):
 * `sh -n` reads it, and it runs three trials in throwaway install roots, with short times and a
 * stand-in hub (a shell script, through a stand-in runtime):
 *
 * - a release that writes its health mark: recorded as updated;
 * - a release that exits twice before its mark: back to the release before (`crashed`);
 * - a release that never writes its mark: stopped, back to the release before (`no-health`).
 *
 * In each the release before (proven) then runs and ends, and so must the launcher, with 0. A
 * launcher that does not get there in 15 s fails. About 3 s in all (the three run at once; the
 * trial window is 2 s).
 *
 * The candidate runs from a copy inside its throwaway root, with `HOME` there too and an
 * environment of its own: a launcher that ignored `OPENSHRIMP_HOME` would find no other root.
 */

const VERSION_OLD = "0.0.1";
const VERSION_NEW = "0.0.2";
const RUNTIME = "1.0.0";
const TIMEOUT_MS = 15_000;

type Case = "healthy" | "crash" | "never";

/** The stand-in hub for one mode: a shell script, run as `sh <cli.ts> serve`. */
function hubScript(version: string, mode: Case | "ends"): string {
  const mark = `mkdir -p "$OPENSHRIMP_HOME/health" && : > "$OPENSHRIMP_HOME/health/${version}.ok"`;
  switch (mode) {
    case "healthy":
      return `${mark}\nexit 0\n`;
    case "crash":
      return "exit 1\n";
    case "never":
      // Ends when the launcher stops it (its own `sleep` goes with it).
      return "trap 'kill $s 2>/dev/null; exit 0' TERM\nsleep 60 &\ns=$!\nwait $s\n";
    case "ends":
      return "exit 0\n";
  }
}

/** A throwaway install root: `previous` proven, `current` on trial with `mode`. */
function fakeRoot(dir: string, mode: Case): void {
  const release = (version: string, script: string) => {
    const d = join(dir, "releases", version);
    mkdirSync(join(d, "packages", "hub", "src"), { recursive: true });
    writeFileSync(
      join(d, "RELEASE.json"),
      `{\n  "version": "${version}",\n  "bun": "${RUNTIME}"\n}\n`,
    );
    writeFileSync(join(d, "packages", "hub", "src", "cli.ts"), script);
  };
  release(VERSION_OLD, hubScript(VERSION_OLD, "ends"));
  release(VERSION_NEW, hubScript(VERSION_NEW, mode));
  const bun = join(dir, "runtimes", `bun-${RUNTIME}`, "bun");
  mkdirSync(join(bun, ".."), { recursive: true });
  writeFileSync(
    bun,
    `#!/bin/sh\nif [ "$1" = --version ]; then echo ${RUNTIME}; exit 0; fi\nexec sh "$@"\n`,
  );
  chmodSync(bun, 0o755);
  mkdirSync(join(dir, "health"));
  writeFileSync(join(dir, "health", `${VERSION_OLD}.ok`), "{}\n");
  // The links as the installer makes them (relative), and its trial record.
  symlinkSync(`releases/${VERSION_OLD}`, join(dir, "previous"));
  symlinkSync(`releases/${VERSION_NEW}`, join(dir, "current"));
  writeFileSync(join(dir, "trial"), `version=${VERSION_NEW}\nfrom=${VERSION_OLD}\ncrashes=0\n`);
}

/** Runs `launcher serve` on a throwaway root; what went wrong, or null. */
async function trialOf(launcher: string, mode: Case): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-launcher-check-"));
  try {
    fakeRoot(dir, mode);
    const copy = join(dir, "launcher");
    copyFileSync(launcher, copy);
    // In a process group of its own: whatever it leaves running is stopped with it.
    const p = Bun.spawn(["sh", copy, "serve"], {
      cwd: dir,
      detached: true,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: dir,
        OPENSHRIMP_HOME: dir,
        OPENSHRIMP_TRIAL_SECONDS: "2",
        OPENSHRIMP_STOP_SECONDS: "1",
        OPENSHRIMP_START_GAP: "1",
      },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    const group = () => {
      try {
        process.kill(-p.pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    };
    const saying = new Response(p.stderr as ReadableStream).text();
    const timer = setTimeout(group, TIMEOUT_MS);
    const code = await p.exited.finally(() => clearTimeout(timer));
    group();
    const said = await saying;
    const last = said.trim().split("\n").at(-1) ?? "";
    const want =
      mode === "healthy"
        ? { outcome: "updated", why: null, current: VERSION_NEW }
        : {
            outcome: "went-back",
            why: mode === "crash" ? "crashed" : "no-health",
            current: VERSION_OLD,
          };
    const launch = readLaunch(dir);
    let current: string | null = null;
    try {
      current = readlinkSync(join(dir, "current")).replace(/^releases\//, "");
    } catch {
      // None.
    }
    if (code !== 0) return `${mode}: it ended with ${code} (${last || "it said nothing"})`;
    if (launch === null || typeof launch === "string")
      return `${mode}: it wrote no launch.json that reads`;
    if (launch.outcome !== want.outcome || launch.why !== want.why)
      return `${mode}: it recorded ${launch.outcome}${launch.why ? ` (${launch.why})` : ""}, not ${want.outcome}${want.why ? ` (${want.why})` : ""}`;
    if (current !== want.current) return `${mode}: current is ${current}, not ${want.current}`;
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `sh -n`, then the three trials: null when the launcher passes, else what went wrong. */
export async function checkLauncher(file: string): Promise<string | null> {
  const unread = shellReads(file);
  if (unread !== null) return `sh -n: ${unread}`;
  const results = await Promise.all(
    (["healthy", "crash", "never"] as const).map((m) => trialOf(resolve(file), m)),
  );
  const failed = results.filter((r): r is string => r !== null);
  return failed.length ? `its own trial failed: ${failed.join("; ")}` : null;
}
