import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromCaller } from "./caller.ts";

// Under the launcher the hub's CLI runs in its release's folder; what the owner typed is meant
// from where the launcher was started (OPENSHRIMP_CALLER_DIR). Review 3 of #272, point 3.

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "openshrimp-caller-")));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

describe("fromCaller", () => {
  const launcherEnv = (more: Record<string, string> = {}): Record<string, string | undefined> => ({
    OPENSHRIMP_LAUNCHER: "1",
    OPENSHRIMP_CALLER_DIR: "/work/here",
    ...more,
  });

  test("relative dirs in the environment and the path flags, both forms, also after --", () => {
    const env = launcherEnv({
      OPENSHRIMP_CONFIG_DIR: "cfg",
      OPENSHRIMP_DATA_DIR: "/abs/data",
      OPENSHRIMP_STATE_DIR: "../state",
      OPENSHRIMP_SECRETS_KEY_FILE: "k/secrets.key",
    });
    const dirs: string[] = [];
    const argv = fromCaller(
      [
        "hub",
        "install",
        "--dev",
        "--from",
        "./dist",
        "--config-dir=c2",
        "--service",
        "--",
        "--data-dir",
        "d",
        "--port",
        "7975",
      ],
      env,
      (d) => dirs.push(d),
    );
    expect(argv).toEqual([
      "hub",
      "install",
      "--dev",
      "--from",
      "/work/here/dist",
      "--config-dir=/work/here/c2",
      "--service",
      "--",
      "--data-dir",
      "/work/here/d",
      "--port",
      "7975",
    ]);
    expect(env.OPENSHRIMP_CONFIG_DIR).toBe("/work/here/cfg");
    expect(env.OPENSHRIMP_DATA_DIR).toBe("/abs/data");
    expect(env.OPENSHRIMP_STATE_DIR).toBe("/work/state");
    expect(env.OPENSHRIMP_SECRETS_KEY_FILE).toBe("/work/here/k/secrets.key");
  });

  test("an address stays an address; serve stays in its release's folder", () => {
    const caller = temp();
    const dirs: string[] = [];
    const env = { OPENSHRIMP_LAUNCHER: "1", OPENSHRIMP_CALLER_DIR: caller };
    expect(
      fromCaller(["update", "check", "--dev", "--from", "https://h/index.json"], env, (d) =>
        dirs.push(d),
      ),
    ).toEqual(["update", "check", "--dev", "--from", "https://h/index.json"]);
    expect(dirs).toEqual([caller]);
    fromCaller(["serve", "--data-dir", "d"], env, (d) => dirs.push(d));
    expect(dirs).toEqual([caller]);
  });

  test("without the launcher (a checkout), nothing changes", () => {
    const env: Record<string, string | undefined> = {
      OPENSHRIMP_CALLER_DIR: "/work/here",
      OPENSHRIMP_CONFIG_DIR: "cfg",
    };
    const dirs: string[] = [];
    expect(fromCaller(["status", "--config-dir", "x"], env, (d) => dirs.push(d))).toEqual([
      "status",
      "--config-dir",
      "x",
    ]);
    expect(env.OPENSHRIMP_CONFIG_DIR).toBe("cfg");
    expect(dirs).toEqual([]);
    // A caller dir that is not a full path is not trusted either.
    const rel = { OPENSHRIMP_LAUNCHER: "1", OPENSHRIMP_CALLER_DIR: "here" };
    expect(fromCaller(["status", "--config-dir", "x"], rel, (d) => dirs.push(d))).toEqual([
      "status",
      "--config-dir",
      "x",
    ]);
  });
});

test("the real CLI under the launcher: paths from the caller, nothing made in the release's folder", () => {
  const t = temp();
  const caller = join(t, "caller");
  const release = join(t, "release");
  mkdirSync(join(caller, "dist"), { recursive: true });
  mkdirSync(release);
  const cli = join(import.meta.dir, "..", "cli.ts");
  const run = (args: string[]) => {
    const p = Bun.spawnSync([process.execPath, cli, ...args], {
      cwd: release,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: join(t, "home"),
        OPENSHRIMP_HOME: join(t, "root"),
        OPENSHRIMP_LAUNCHER: "1",
        OPENSHRIMP_CALLER_DIR: caller,
        OPENSHRIMP_CONFIG_DIR: "cfg",
        OPENSHRIMP_DATA_DIR: "data",
        OPENSHRIMP_STATE_DIR: "state",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    return `${p.stdout.toString()}${p.stderr.toString()}`;
  };
  // The key file sits under the caller's ./state.
  expect(run(["secret", "list", "--secrets", "file"])).toContain(
    `key in ${join(caller, "state", "secrets.key")}`,
  );
  // ./dist is the caller's (it is there; the release's folder has none).
  expect(run(["update", "verify-dir", "./dist"])).not.toContain("no such folder");
  expect(readdirSync(release)).toEqual([]);
});
