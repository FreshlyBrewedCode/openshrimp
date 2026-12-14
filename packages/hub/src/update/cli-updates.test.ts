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
import { runningHub, updateCommand, type UpdateCommandOptions } from "./cli-updates.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import { HUB_PID_FILE } from "./checks.ts";
import { STATE_DIR, STATE_FILE, UPDATES_FILE } from "./settings.ts";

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
    // One time zone, said: the daily check's time and every other time are local.
    expect(status.out[1]).toMatch(
      /^Daily check: on, at 04:\d\d local time \(the default: 04:00 and this hub's own minutes\); next \d{4}-\d\d-\d\d 04:\d\d local time$/,
    );
    expect(status.out.join("\n")).not.toContain("UTC");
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
    expect(JSON.parse(readFileSync(pid, "utf8"))).toEqual({ pid: process.pid });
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

  test("a hub that keeps the state but does not answer here: check and changes refuse", async () => {
    const d = dirs();
    mkdirSync(join(d.state, STATE_DIR), { recursive: true });
    // A live process that is not this one: the test runner's parent stands in for the hub.
    writeFileSync(join(d.state, STATE_DIR, HUB_PID_FILE), JSON.stringify({ pid: process.ppid }));
    const check = await run("check", [], d);
    expect(check.code).toBe(1);
    expect(check.err[0]).toBe(
      `A hub runs on this machine (process ${process.ppid}) and keeps the update state, but it did not answer: give its --port, or stop it first. Nothing was done here.`,
    );
    expect((await run("channel", ["prerelease"], d)).code).toBe(1);
    expect(existsSync(join(d.state, STATE_DIR, STATE_FILE))).toBe(false);
    expect(existsSync(join(d.config, UPDATES_FILE))).toBe(false);
    // Reading is fine.
    expect((await run("status", [], d)).code).toBe(0);
    // A hub that answers with an error is not checked beside either.
    const erring = async () => ({ status: 500, body: { error: "busy" } });
    rmSync(join(d.state, STATE_DIR, HUB_PID_FILE));
    const refused = await run("check", [], { ...d, hub: erring });
    expect([refused.code, refused.err]).toEqual([
      1,
      ["The hub answered: busy. Nothing was done here."],
    ]);
    // A pid file left by a hub that is gone: no hub, the command goes on.
    writeFileSync(join(d.state, STATE_DIR, HUB_PID_FILE), JSON.stringify({ pid: 2 ** 22 + 1 }));
    expect((await run("check", [], d)).err[0]).toContain("No release key is built into this hub");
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
