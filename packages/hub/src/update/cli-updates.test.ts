import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "../devices.ts";
import { serve, type Serving } from "../server.ts";
import { TokenStore } from "../tokens.ts";
import type { HubVersion } from "../version.ts";
import { runningHub, updateCommand, type UpdateCommandOptions } from "./cli-updates.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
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
const CHECKOUT: HubVersion = { version: "0.0.0-dev", order: 0, kind: "checkout" };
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
    expect(status.out[0]).toBe("openshrimp 0.0.0-dev (checkout), on the pre-release channel");
    expect(status.out[1]).toMatch(
      /^Daily check: on, at 04:\d\d \(the default: 04:00 and this hub's own minutes\); next \d{4}-\d\d-\d\d 04:\d\d UTC$/,
    );
    expect(status.out).toContain("Available: 0.4.0-pre.3 (prerelease)");
    const off = await run("settings", [], { ...o, flags: { check: "off", at: "05:30" } });
    expect(off.out).toEqual([
      "The daily check is off: this hub calls GitHub only when you ask it to check.",
    ]);
    expect(serving.updates!.state().settings).toMatchObject({ check: false, at: "05:30" });
    expect(serving.updates!.next()).toBeNull();
    // The hub wrote the state, in the state dir.
    expect(existsSync(join(d.state, STATE_DIR, STATE_FILE))).toBe(true);
    expect(github.bigRequests).toEqual([]);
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
      /^Last check: \d{4}-\d\d-\d\d \d\d:\d\d UTC: No release key is built into this hub yet/,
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
    expect(r.out[2]).toBe("This hub (0.0.0-dev, order 0) would see it as an update.");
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
