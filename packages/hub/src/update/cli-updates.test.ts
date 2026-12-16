import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "../devices.ts";
import { serve, type Serving } from "../server.ts";
import { TokenStore } from "../tokens.ts";
import type { HubVersion } from "../version.ts";
import {
  HUB_CHECK_TIMEOUT_MS,
  runningHub,
  statusLines,
  whenIn,
  updateCommand,
  type UpdateCommandOptions,
} from "./cli-updates.ts";
import { FETCH_TIMEOUT_MS } from "./fetch-verify.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import { HUB_PID_FILE, hubPidState, processStart } from "./checks.ts";
import { MemorySecretStore } from "../secrets/memory.ts";
import { STATE_DIR, STATE_FILE, UPDATES_FILE } from "./settings.ts";
import { waitFor } from "./system-kit.ts";

// `openshrimp update …`: through a running hub (its loopback API with the local key), and
// without one (the files themselves); the development check and what fences it off; verify-dir.
// Temp dirs only; a fake GitHub; no network.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-cli-updates-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

const key = fixtureKey();
const CHECKOUT: HubVersion = {
  version: "0.3.0+4.abc1234-dev",
  order: 0,
  kind: "checkout",
};
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

function dirs() {
  return { config: temp("config"), data: temp("data"), state: temp("state") };
}

async function run(
  action: string,
  args: string[],
  o: Partial<UpdateCommandOptions> & { config: string; state: string },
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await updateCommand(action, args, {
    configDir: o.config,
    stateDir: o.state,
    hubId: () => new DeviceStore(o.config).hubId,
    version: o.version ?? CHECKOUT,
    hub: o.hub ?? null,
    flags: o.flags ?? {},
    ...(o.fetch ? { fetch: o.fetch } : {}),
    // A hub built without release keys: nothing here reaches GitHub.
    keys: o.keys ?? { stable: [], prerelease: [] },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out, err };
}

function releaseDir(version = "0.4.0-pre.3", order = 3) {
  const d = temp("release");
  for (const [n, b] of Object.entries(makeRelease({ version, order, key })))
    writeFileSync(join(d, n), b);
  return d;
}

describe("with a hub running on this data dir", () => {
  test("status, check, channel and settings go to the hub, which keeps the state", async () => {
    const d = dirs();
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0-pre.3",
      prerelease: true,
      files: makeRelease({ version: "0.4.0-pre.3", order: 3, key }),
    });
    const serving: Serving = serve({
      port: 0,
      tokens: new TokenStore(d.config),
      dataDir: d.data,
      builtins: false,
      log: () => {},
      updates: {
        stateDir: d.state,
        version: CHECKOUT,
        keys: { stable: [], prerelease: [key.public] },
        fetch: github.fetch,
      },
    });
    cleanups.push(() => serving.stop());
    const hub = runningHub(serving.port, d.data);
    expect(hub).not.toBeNull();
    const o = { ...d, hub };

    const channel = await run("channel", ["prerelease"], o);
    expect(channel.code).toBe(0);
    expect(channel.out[0]).toContain(
      "it runs what the main branch ships, checked only to come from this repository's CI",
    );
    const check = await run("check", [], o);
    expect(check).toMatchObject({
      code: 0,
      out: [
        "Update available: 0.4.0-pre.3, update it your way (this hub runs from a git checkout).",
      ],
    });
    const status = await run("status", [], o);
    expect(status.out[0]).toBe(
      "openshrimp 0.3.0+4.abc1234-dev (checkout), on the pre-release channel",
    );
    // One time zone, said: the daily check's time and every other time are the hub's (#270:
    // not this command line's, which may run with another TZ).
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(status.out[1]).toBe(
      `Daily check: on, at ${status.out[1]!.match(/at (04:\d\d)/)![1]} the hub's time (${zone}) (the default: 04:00 and this hub's own minutes); next ${status.out[1]!.match(/next (\S+ 04:\d\d)/)![1]} the hub's time`,
    );
    expect(status.out).toContain("Available: 0.4.0-pre.3 (prerelease)");
    const off = await run("settings", [], { ...o, flags: { check: "off", at: "05:30" } });
    expect(off.out).toEqual([
      "The daily check is off: this hub calls GitHub only when you ask it to check.",
    ]);
    expect(serving.updates!.state().settings).toMatchObject({ check: false, at: "05:30" });
    expect(serving.updates!.next()).toBeNull();
    // The hub wrote the state, in the state dir, and says there that it runs.
    expect(existsSync(join(d.state, STATE_DIR, STATE_FILE))).toBe(true);
    const pid = join(d.state, STATE_DIR, HUB_PID_FILE);
    expect(JSON.parse(readFileSync(pid, "utf8"))).toEqual({
      pid: process.pid,
      start: processStart(process.pid),
    });
    expect(github.bigRequests).toEqual([]);
    await serving.stop();
    expect(existsSync(pid)).toBe(false);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a schedules folder that cannot be written never stops the hub from starting",
    async () => {
      const d = dirs();
      const schedules = join(d.data, "schedules");
      mkdirSync(schedules, { recursive: true });
      chmodSync(schedules, 0o500);
      cleanups.push(() => chmodSync(schedules, 0o700));
      const lines: string[] = [];
      const serving = serve({
        port: 0,
        tokens: new TokenStore(d.config),
        dataDir: d.data,
        builtins: false,
        log: (l) => lines.push(l),
        updates: { stateDir: d.state, version: CHECKOUT },
      });
      cleanups.push(() => serving.stop());
      const hub = runningHub(serving.port, d.data)!;
      expect((await hub("", { method: "GET" })).status).toBe(200);
      expect(lines.filter((l) => l.includes("the daily check could not be set up")).length).toBe(1);
      expect(serving.updates!.startLine()).toContain("the daily check could not be set up");
    },
  );

  test("install, later and cancel: the system update, in the running hub (a release install only)", async () => {
    const d = dirs();
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0-pre.3",
      prerelease: true,
      files: makeRelease({ version: "0.4.0-pre.3", order: 3, key }),
    });
    const installs: string[] = [];
    let restarts = 0;
    const release: HubVersion = { version: "0.4.0-pre.2", order: 2, kind: "release" };
    const serving = serve({
      port: 0,
      tokens: new TokenStore(d.config),
      dataDir: d.data,
      builtins: false,
      log: () => {},
      secrets: new MemorySecretStore(),
      updates: {
        stateDir: d.state,
        version: release,
        keys: { stable: [], prerelease: [key.public] },
        fetch: github.fetch,
        installRoot: temp("root"),
        install: async (ix) => {
          installs.push(ix.version);
          return { ok: true, version: ix.version, from: release.version, trial: true, removed: [] };
        },
        restart: () => restarts++,
      },
    });
    cleanups.push(() => serving.stop());
    const o = { ...d, hub: runningHub(serving.port, d.data), version: release };
    await run("channel", ["prerelease"], o);
    expect((await run("check", [], o)).out).toEqual([
      "Update available: 0.4.0-pre.3. One Yes updates the hub, then every shrimp: openshrimp update install, or Update in the phone app.",
    ]);
    expect((await run("status", [], o)).out).toContain(
      "Update to 0.4.0-pre.3? The hub first, then no shrimp. (openshrimp update install)",
    );
    expect(await run("cancel", [], o)).toMatchObject({ code: 1, err: ["No update runs."] });
    expect(await run("later", [], o)).toMatchObject({
      code: 0,
      out: ["Later: 0.4.0-pre.3 is asked about again tomorrow."],
    });
    expect((await run("install", ["0.4.0-pre.9"], o)).code).toBe(0);
    // The version given is the one installed, or the run fails in words (here: not found).
    const ended = () => serving.system!.state().run;
    await waitFor(() => !!ended()?.ended, "the run ends");
    expect(ended()).toMatchObject({ phase: "failed" });
    expect(ended()!.text).toContain("The newest release is 0.4.0-pre.3, not 0.4.0-pre.9");
    const yes = await run("install", [], o);
    expect(yes.code).toBe(0);
    expect(yes.out[0]).toBe(
      "Update to 0.4.0-pre.3 (openshrimp update install): the hub first, then 0 shrimp(s).",
    );
    await waitFor(() => restarts === 1 || !!ended()?.ended, "the restart");
    expect(ended()!.text).toBe(
      "The hub restarts into 0.4.0-pre.3; once it proved itself healthy, the shrimps follow.",
    );
    expect(installs).toEqual(["0.4.0-pre.3"]);
    // One at a time; the hub's own step is never stopped half-way.
    const again = await run("install", [], o);
    expect(again.code).toBe(1);
    expect(again.err[0]).toContain("runs already");
    expect((await run("cancel", [], o)).err[0]).toContain("never stopped half-way");
    const status = await run("status", [], o);
    expect(status.out).toContain(
      "System update: 0.4.0-pre.3 (openshrimp update install), restarting: The hub restarts into 0.4.0-pre.3; once it proved itself healthy, the shrimps follow.",
    );
  });

  test("install after a switch back to stable: a pre-release found before is not installed", async () => {
    const d = dirs();
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0-pre.3",
      prerelease: true,
      files: makeRelease({ version: "0.4.0-pre.3", order: 3, key }),
    });
    const installs: string[] = [];
    const release: HubVersion = { version: "0.4.0-pre.2", order: 2, kind: "release" };
    const serving = serve({
      port: 0,
      tokens: new TokenStore(d.config),
      dataDir: d.data,
      builtins: false,
      log: () => {},
      secrets: new MemorySecretStore(),
      updates: {
        stateDir: d.state,
        version: release,
        keys: { stable: [], prerelease: [key.public] },
        fetch: github.fetch,
        installRoot: temp("root"),
        install: async (ix) => {
          installs.push(ix.version);
          return { ok: true, version: ix.version, from: release.version, trial: true, removed: [] };
        },
        restart: () => {},
      },
    });
    cleanups.push(() => serving.stop());
    const o = { ...d, hub: runningHub(serving.port, d.data), version: release };
    await run("channel", ["prerelease"], o);
    await run("check", [], o);
    await run("channel", ["stable"], o);
    await run("install", ["0.4.0-pre.3"], o);
    await waitFor(() => !!serving.system!.state().run?.ended, "the run ends");
    expect(serving.system!.state().run!.phase).toBe("failed");
    expect(installs).toEqual([]);
    expect(existsSync(join(d.data, "firmware"))).toBe(false);
  });

  test("install on a hub that does not update itself: refused in words; without a hub: said", async () => {
    const d = dirs();
    const serving = serve({
      port: 0,
      tokens: new TokenStore(d.config),
      dataDir: d.data,
      builtins: false,
      log: () => {},
      updates: { stateDir: d.state, version: CHECKOUT },
    });
    cleanups.push(() => serving.stop());
    const r = await run("install", [], { ...d, hub: runningHub(serving.port, d.data) });
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain(
      "This hub runs from a git checkout: it does not install releases itself",
    );
    await serving.stop();
    expect((await run("install", [], d)).err[0]).toContain("No hub runs on this data dir");
  });

  test("the loopback API takes only the local key, from this machine", async () => {
    const d = dirs();
    const serving = serve({
      port: 0,
      tokens: new TokenStore(d.config),
      dataDir: d.data,
      builtins: false,
      log: () => {},
      updates: { stateDir: d.state, version: CHECKOUT },
    });
    cleanups.push(() => serving.stop());
    const res = await fetch(`http://127.0.0.1:${serving.port}/api/updates`, {
      headers: { Authorization: "Bearer osh_wrong" },
    });
    expect(res.status).toBe(403);
  });
});

describe("the hub's time zone (#270)", () => {
  test("times show in the hub's zone, not this command line's", () => {
    const base = {
      current: { version: "0.4.0", kind: "release" as const },
      installs: true,
      settings: {
        check: true,
        at: "03:00",
        atDefault: false,
        channel: "stable" as const,
        automatic: false,
      },
      channels: [],
      // 03:00 at UTC+01:00 is 02:00 UTC: a command line on UTC said 02:00 for a check at 03:00.
      next: Date.UTC(2026, 11, 17, 2, 0),
      checking: false,
      last: { at: Date.UTC(2026, 11, 16, 2, 0), ok: true, text: "Up to date." },
      available: null,
      summary: "Up to date.",
    };
    const lines = statusLines({ ...base, zone: "Etc/GMT-1" });
    expect(lines[1]).toBe(
      "Daily check: on, at 03:00 the hub's time (Etc/GMT-1); next 2026-12-17 03:00 the hub's time",
    );
    expect(lines).toContain("Last check: 2026-12-16 03:00 the hub's time: Up to date.");
    expect(whenIn(Date.UTC(2026, 6, 1, 1, 30), "Etc/GMT-2")).toBe(
      "2026-07-01 03:30 the hub's time",
    );
    // An older hub says no zone: this machine's local time, said so.
    expect(statusLines(base)[1]).toMatch(
      /^Daily check: on, at 03:00 local time; next .* local time$/,
    );
  });
});

describe("without a running hub", () => {
  test("check and status read and write the files themselves; with no key built in nothing is called", async () => {
    const d = dirs();
    const check = await run("check", [], d);
    expect(check).toMatchObject({
      code: 1,
      err: [
        "No release key is built into this hub yet, so it trusts no release: nothing was checked.",
      ],
    });
    const status = await run("status", [], d);
    expect(status.out.at(-1)).toBe(
      "No release key is built into this hub yet, so it cannot check for releases.",
    );
    expect(status.out.find((l) => l.startsWith("Last check: "))).toMatch(
      /^Last check: \d{4}-\d\d-\d\d \d\d:\d\d local time: No release key is built into this hub yet/,
    );
    const ch = await run("channel", [], d);
    expect(ch.out[0]).toBe("This hub follows the stable channel.");
    expect((await run("channel", ["nightly"], d)).code).toBe(2);
    expect((await run("settings", [], { ...d, flags: { at: "4pm" } })).err).toEqual([
      'at is a time "hh:mm" or null (the default)',
    ]);
    expect((await run("settings", [], { ...d, flags: { automatic: "on" } })).out[0]).toContain(
      "Automatic updates are on",
    );
    expect(readdirSync(d.config)).toContain(UPDATES_FILE);
  });
});

describe("one writer, and reading leaves files as they are", () => {
  test("status, channel and settings without a change leave broken files as they are", async () => {
    const d = dirs();
    mkdirSync(join(d.state, STATE_DIR), { recursive: true });
    const state = join(d.state, STATE_DIR, STATE_FILE);
    const settings = join(d.config, UPDATES_FILE);
    writeFileSync(state, "{ broken");
    writeFileSync(settings, "{ broken too");
    expect((await run("status", [], d)).code).toBe(0);
    expect((await run("channel", [], d)).out[0]).toBe("This hub follows the stable channel.");
    expect((await run("settings", [], d)).out[0]).toContain("channel stable");
    expect(readFileSync(state, "utf8")).toBe("{ broken");
    expect(readFileSync(settings, "utf8")).toBe("{ broken too");
    expect(readdirSync(join(d.state, STATE_DIR))).toEqual([STATE_FILE]);
    // A change writes the settings (the broken file set aside, kept), never the state.
    expect((await run("channel", ["prerelease"], d)).code).toBe(0);
    expect(readFileSync(state, "utf8")).toBe("{ broken");
    expect(readdirSync(d.config).some((f) => f.startsWith(`${UPDATES_FILE}.corrupt-`))).toBe(true);
  });

  /** A process that looks like a hub's `serve` (`…/hub/src/cli.ts serve`) and never answers. */
  function hubLike() {
    const dir = temp("hublike");
    mkdirSync(join(dir, "hub", "src"), { recursive: true });
    const cli = join(dir, "hub", "src", "cli.ts");
    writeFileSync(cli, "setInterval(() => {}, 1 << 30);\n");
    const p = Bun.spawn([process.execPath, cli, "serve"], { stdout: "ignore", stderr: "ignore" });
    cleanups.push(() => {
      p.kill();
      return p.exited;
    });
    return p.pid;
  }

  test("a hub that keeps the state but does not answer here: check and changes refuse", async () => {
    const d = dirs();
    mkdirSync(join(d.state, STATE_DIR), { recursive: true });
    const file = join(d.state, STATE_DIR, HUB_PID_FILE);
    const pid = hubLike();
    // Give the child a moment to exist under its own command line (not Bun's launcher's).
    for (let i = 0; i < 50 && !readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("cli.ts"); i++)
      await Bun.sleep(20);
    // A file as an older hub wrote it (no start time): the command line decides.
    writeFileSync(file, JSON.stringify({ pid }));
    const check = await run("check", [], d);
    expect(check.code).toBe(1);
    expect(check.err[0]).toBe(
      `A hub runs on this machine (process ${pid}) and keeps the update state, but it did not answer: give its --port, or stop it first. Nothing was done here. (If no hub runs, delete ${file}.)`,
    );
    expect((await run("channel", ["prerelease"], d)).code).toBe(1);
    expect(existsSync(join(d.state, STATE_DIR, STATE_FILE))).toBe(false);
    expect(existsSync(join(d.config, UPDATES_FILE))).toBe(false);
    // With its start time, as a hub writes it now: the same.
    writeFileSync(file, JSON.stringify({ pid, start: processStart(pid) }));
    expect((await run("check", [], d)).code).toBe(1);
    // Reading is fine.
    expect((await run("status", [], d)).code).toBe(0);
    // A hub that answers with an error is not checked beside either.
    const erring = async () => ({ status: 500, body: { error: "busy" } });
    rmSync(file);
    const refused = await run("check", [], { ...d, hub: erring });
    expect([refused.code, refused.err]).toEqual([
      1,
      ["The hub answered: busy. Nothing was done here."],
    ]);
    // A pid file left by a hub that is gone: no hub, the command goes on.
    writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 1 }));
    expect((await run("check", [], d)).err[0]).toContain("No release key is built into this hub");
  });

  test.skipIf(!existsSync("/proc/self/stat"))(
    "a process id given again to another process is not the hub",
    async () => {
      const d = dirs();
      mkdirSync(join(d.state, STATE_DIR), { recursive: true });
      const file = join(d.state, STATE_DIR, HUB_PID_FILE);
      // A live process that is not a hub (the test runner's parent), as an older file names it.
      writeFileSync(file, JSON.stringify({ pid: process.ppid }));
      expect(hubPidState(d.state).kind).toBe("stale");
      expect((await run("check", [], d)).err[0]).toContain("No release key is built into this hub");
      // A hub's id, but another run of it (its start time differs): left over.
      const pid = hubLike();
      writeFileSync(file, JSON.stringify({ pid, start: "1" }));
      expect(hubPidState(d.state).kind).toBe("stale");
      // This process, from an earlier run under the same id: stale too, never "self".
      writeFileSync(file, JSON.stringify({ pid: process.pid, start: "1" }));
      expect(hubPidState(d.state).kind).toBe("stale");
      // Where /proc cannot be read, a live process is unsure: refused, and the file is named.
      writeFileSync(file, JSON.stringify({ pid: process.ppid }));
      const empty = temp("noproc");
      expect(hubPidState(d.state, empty)).toEqual({ kind: "unsure", file, pid: process.ppid });
    },
  );

  test("a hub that accepts the connection and never answers is given up, not waited for", async () => {
    const d = dirs();
    mkdirSync(join(d.data, "brain"), { recursive: true });
    writeFileSync(join(d.data, "brain", "say.key"), "k");
    const silent = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Promise(() => {}),
    });
    cleanups.push(() => silent.stop(true));
    const hub = runningHub(silent.port!, d.data, { timeoutMs: () => 200 })!;
    const t0 = Date.now();
    expect(await hub("/check", { method: "POST" })).toEqual({
      status: 0,
      body: { error: "no answer in 200 ms" },
    });
    expect(Date.now() - t0).toBeLessThan(5000);
    // By default a check waits longer than the hub's own requests to GitHub may take.
    expect(HUB_CHECK_TIMEOUT_MS).toBeGreaterThan(3 * FETCH_TIMEOUT_MS);
  });

  test("a second hub whose port is taken leaves the first one's pid file as it is", async () => {
    const d = dirs();
    const first = serve({
      port: 0,
      tokens: new TokenStore(d.config),
      dataDir: d.data,
      builtins: false,
      log: () => {},
      updates: { stateDir: d.state, version: CHECKOUT },
    });
    cleanups.push(() => first.stop());
    const file = join(d.state, STATE_DIR, HUB_PID_FILE);
    const before = readFileSync(file, "utf8");
    expect(() =>
      serve({
        port: first.port,
        tokens: new TokenStore(d.config),
        dataDir: temp("data2"),
        builtins: false,
        log: () => {},
        updates: { stateDir: d.state, version: CHECKOUT },
      }),
    ).toThrow();
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readdirSync(join(d.state, STATE_DIR)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("the development check, and what fences it off", () => {
  test("--dev --from <dir> --key: checks in memory, reads and writes no setting or state", async () => {
    const d = dirs();
    const from = releaseDir();
    const r = await run("check", [], { ...d, flags: { dev: true, from, key: [hex(key.public)] } });
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain(
      "Development check (in memory: no setting read, no state kept), prerelease channel",
    );
    expect(r.out[1]).toBe(`Found 0.4.0-pre.3 (pre-release), signed by key ${key.id}.`);
    expect(r.out[2]).toBe("This hub (0.3.0+4.abc1234-dev, order 0) would see it as an update.");
    expect(readdirSync(d.config)).toEqual([]);
    expect(readdirSync(d.state)).toEqual([]);
    const stable = await run("check", [], {
      ...d,
      flags: { dev: true, from, key: [hex(key.public)], channel: "stable" },
    });
    expect(stable.code).toBe(1);
    expect(stable.err[0]).toContain("it is a pre-release, and this hub is on the stable channel");
    const other = await run("check", [], {
      ...d,
      flags: { dev: true, from, key: [hex(fixtureKey().public)] },
    });
    expect(other.err[0]).toContain("not one this hub trusts");
  });

  test("--dev --from <url>: the same, from an address (a loopback one may be plain http)", async () => {
    const d = dirs();
    const files = makeRelease({ version: "0.4.0-pre.3", order: 3, key });
    const asked: string[] = [];
    const fetchFake = async (u: string) => {
      asked.push(u);
      const name = u.split("/").at(-1)!;
      const b = files[name];
      return b ? new Response(new Uint8Array(b)) : new Response("no", { status: 404 });
    };
    const r = await run("check", [], {
      ...d,
      fetch: fetchFake,
      flags: { dev: true, from: "http://127.0.0.1:7975/artifact/", key: [hex(key.public)] },
    });
    expect(r.code).toBe(0);
    expect(asked).toEqual([
      "http://127.0.0.1:7975/artifact/release.json.sig",
      "http://127.0.0.1:7975/artifact/release.json",
    ]);
  });

  test("--from and --key never reach the hub's own checks; --dev never takes the hub's dirs", async () => {
    const d = dirs();
    const from = releaseDir();
    const k = [hex(key.public)];
    for (const action of ["status", "check", "channel", "settings"]) {
      const r = await run(action, [], { ...d, flags: { from, key: k } });
      expect([action, r.code]).toEqual([action, 2]);
      expect(r.err[0]).toContain("never for the hub's own checks");
    }
    const dirsGiven = await run("check", [], {
      ...d,
      flags: { dev: true, from, key: k, dirsGiven: true },
    });
    expect(dirsGiven.code).toBe(2);
    expect(dirsGiven.err[0]).toContain("leave out --config-dir and --data-dir");
    expect((await run("status", [], { ...d, flags: { dev: true } })).code).toBe(2);
    expect(readdirSync(d.config)).toEqual([]);
    expect(readdirSync(d.state)).toEqual([]);
  });
});

describe("verify-dir", () => {
  test("a release checks out with its key; without it (no key built in) it does not", async () => {
    const d = dirs();
    const dir = releaseDir();
    const ok = await run("verify-dir", [dir], { ...d, flags: { key: [hex(key.public)] } });
    expect(ok.code).toBe(0);
    expect(ok.out.at(-1)).toBe(`The release in ${dir} checks out.`);
    const none = await run("verify-dir", [dir], d);
    expect(none.code).toBe(1);
    expect(none.err[0]).toContain("No release key is built into this hub yet");
    expect((await run("verify-dir", [dir], { ...d, flags: { key: ["nothex"] } })).code).toBe(2);
    expect((await run("verify-dir", [join(dir, "nope")], d)).err).toEqual([
      `no such folder: ${join(dir, "nope")}`,
    ]);
  });
});
