import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_INDEX_FILE } from "@openshrimp/protocol";
import { fakeBunScript, fakeReleaseFiles, tarball, zip } from "../../launcher/fake-root.ts";
import { carried, hubCommand, unitText, UNIT_NAME, type HubCommandOptions } from "./cli-hub.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import { cleanEnv } from "./install.ts";
import { CURRENT, linkedRelease } from "./install-root.ts";

// `openshrimp hub install`: the first install from a fake GitHub (fixture keys given as the
// built-in ones) or a folder (`--dev`), into a temp install root; the systemd user unit printed,
// or written with --service, never over an existing one. No systemctl is ever run (none is
// called anywhere in the code), and nothing outside the root and the unit folder is written.

const key = fixtureKey();
const BUN_URL = "https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-linux-x64.zip";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-cli-hub-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

function releaseFiles(version: string, order: number, zipBytes: Uint8Array) {
  return makeRelease({
    version,
    order,
    key,
    tarball: tarball(version, fakeReleaseFiles(version, order, { mode: "healthy" })),
    runtime: { url: BUN_URL, bytes: zipBytes },
  });
}

async function run(
  o: Partial<HubCommandOptions> & { root: string; unitDir: string },
  fetch: FakeGitHub["fetch"],
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await hubCommand("install", [], {
    configDir: temp("config"),
    dirs: [],
    version: { version: "0.3.0+4.abc1234-dev", order: 0, kind: "checkout" },
    flags: {},
    serveFlags: null,
    keys: { stable: [], prerelease: [key.public] },
    fetch,
    target: "linux-x64",
    env: cleanEnv(),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...o,
  });
  return { code, out, err };
}

describe("hub install", () => {
  test("the first install from GitHub; the unit printed, nothing outside the root", async () => {
    const github = new FakeGitHub();
    github.elsewhere[BUN_URL] = zip({ "bun-linux-x64/bun": fakeBunScript("1.4.2") });
    github.add({
      version: "0.4.0-pre.1",
      prerelease: true,
      files: releaseFiles("0.4.0-pre.1", 1, github.elsewhere[BUN_URL]!),
    });
    const root = join(temp("home"), "openshrimp-hub");
    const unitDir = join(temp("xdg"), "systemd", "user");
    const r = await run(
      { root, unitDir, flags: { channel: "prerelease" }, serveFlags: ["--lan", "192.0.2.7:7979"] },
      github.fetch,
    );
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(linkedRelease(root, CURRENT)).toBe("0.4.0-pre.1");
    const all = r.out.join("\n");
    expect(all).toContain(`ExecStart=${root}/launcher serve --lan 192.0.2.7:7979`);
    expect(all).toContain(`(not written: --service writes it to ${unitDir}/${UNIT_NAME})`);
    expect(all).toContain(
      "systemctl --user daemon-reload && systemctl --user enable --now openshrimp-hub",
    );
    expect(all).toContain(`${root}/launcher update channel prerelease`);
    expect(existsSync(unitDir)).toBe(false);
  });

  test("no key built in: nothing called, nothing changed", async () => {
    const github = new FakeGitHub();
    const root = join(temp("home"), "openshrimp-hub");
    const r = await run(
      { root, unitDir: temp("units"), keys: { stable: [], prerelease: [] } },
      github.fetch,
    );
    expect(r.code).toBe(1);
    expect(r.err[0]).toStartWith("No release key is built into this hub yet");
    expect(github.requests).toEqual([]);
    expect(existsSync(root)).toBe(false);
  });

  test("--dev --from a folder; --service beside an existing unit: <unit>.new, flags carried", async () => {
    const github = new FakeGitHub();
    const zipBytes = zip({ "bun-linux-x64/bun": fakeBunScript("1.4.2") });
    github.elsewhere[BUN_URL] = zipBytes;
    const dir = temp("from");
    for (const [name, bytes] of Object.entries(releaseFiles("0.4.0-pre.2", 2, zipBytes)))
      writeFileSync(join(dir, name), bytes);
    const unitDir = temp("units");
    const old = [
      "[Unit]",
      "Description=OpenShrimp hub (checkout)",
      "[Service]",
      "Environment=TZ=Europe/Berlin",
      "Environment=PATH=/somewhere/bin",
      "ExecStart=/usr/bin/env nix develop -c bun run hub serve --port 7970 --allow-host desk.example --lan 192.0.2.7:7979",
      "",
    ].join("\n");
    writeFileSync(join(unitDir, UNIT_NAME), old);
    const root = join(temp("home"), "openshrimp-hub");
    const r = await run(
      {
        root,
        unitDir,
        flags: { dev: true, from: dir, key: [hex(key.public)], service: true },
        keys: { stable: [], prerelease: [] },
      },
      github.fetch,
    );
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    // Only Bun's zip came over the network; the release's files from the folder.
    expect(github.requests).toEqual([BUN_URL]);
    expect(readFileSync(join(unitDir, UNIT_NAME), "utf8")).toBe(old);
    const unit = readFileSync(join(unitDir, `${UNIT_NAME}.new`), "utf8");
    expect(unit).toContain(
      `ExecStart=${root}/launcher serve --port 7970 --allow-host desk.example --lan 192.0.2.7:7979`,
    );
    expect(unit).toContain("Environment=TZ=Europe/Berlin");
    expect(unit).not.toContain("PATH=");
    expect(unit).toContain(`Environment=OPENSHRIMP_HOME=${root}`);
    expect(unit).toContain("RestartPreventExitStatus=78");
    const all = r.out.join("\n");
    expect(all).toContain(
      `Wrote ${unitDir}/${UNIT_NAME}.new. Nothing was enabled, started or restarted.`,
    );
    expect(all).toContain(`mv ${unitDir}/${UNIT_NAME}.new ${unitDir}/${UNIT_NAME}`);
    expect(readdirSync(unitDir).sort()).toEqual([UNIT_NAME, `${UNIT_NAME}.new`]);
    // Again: the release is current already; the proposal is the same.
    const again = await run(
      {
        root,
        unitDir,
        flags: { dev: true, from: dir, key: [hex(key.public)], service: true },
        keys: { stable: [], prerelease: [] },
      },
      github.fetch,
    );
    expect(again.code).toBe(0);
    expect(again.out.join("\n")).toContain("0.4.0-pre.2 is already the current release");
    // The owner switched to the proposed unit; the next release leaves it as it is.
    renameSync(join(unitDir, `${UNIT_NAME}.new`), join(unitDir, UNIT_NAME));
    const dir3 = temp("from3");
    for (const [name, bytes] of Object.entries(releaseFiles("0.4.0-pre.3", 3, zipBytes)))
      writeFileSync(join(dir3, name), bytes);
    const next = await run(
      {
        root,
        unitDir,
        flags: { dev: true, from: dir3, key: [hex(key.public)], service: true },
        keys: { stable: [], prerelease: [] },
      },
      github.fetch,
    );
    expect(next.err).toEqual([]);
    expect(next.out.join("\n")).toContain(
      `${unitDir}/${UNIT_NAME} is already this unit: unchanged.`,
    );
    expect(readdirSync(unitDir)).toEqual([UNIT_NAME]);
    expect(linkedRelease(root, CURRENT)).toBe("0.4.0-pre.3");
  });

  test("a tampered index from a folder: refused, nothing installed", async () => {
    const dir = temp("from");
    const files = releaseFiles("0.4.0-pre.2", 2, new Uint8Array(1));
    const bad = new Uint8Array(files[RELEASE_INDEX_FILE]!);
    bad[20]! ^= 1;
    files[RELEASE_INDEX_FILE] = bad;
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
    const root = join(temp("home"), "openshrimp-hub");
    const r = await run(
      { root, unitDir: temp("units"), flags: { dev: true, from: dir, key: [hex(key.public)] } },
      new FakeGitHub().fetch,
    );
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("does not check out");
    expect(existsSync(root)).toBe(false);
  });
});

test("the unit: quoting, % doubled; what an existing unit carries", () => {
  const text = unitText({
    root: "/srv/my hub/100%",
    serve: "--port 7970",
    env: [],
  });
  expect(text).toContain('ExecStart="/srv/my hub/100%%/launcher" serve --port 7970');
  expect(text).toContain('Environment="OPENSHRIMP_HOME=/srv/my hub/100%%"');
  expect(
    carried("ExecStart=/x/bun /y/cli.ts serve\nEnvironment=OPENSHRIMP_HOME=/z\nEnvironmentFile=/e"),
  ).toEqual({
    serve: "",
    env: ["EnvironmentFile=/e"],
  });
  expect(carried("[Service]\nExecStart=/x/other")).toEqual({ serve: null, env: [] });
  mkdirSync(temp("x"), { recursive: true });
});
