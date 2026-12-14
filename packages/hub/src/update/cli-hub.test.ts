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
import {
  envAssignments,
  hubCommand,
  planUnit,
  UNIT_NAME,
  type HubCommandOptions,
} from "./cli-hub.ts";
import { FakeGitHub, fixtureKey, makeRelease } from "./fake-github.ts";
import { cleanEnv } from "./install.ts";
import { CURRENT, linkedRelease, writeHealthMark } from "./install-root.ts";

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
        now: new Date(2026, 11, 14, 15, 30, 5),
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
    // PATH stays: the hub finds systemd-creds, claude and the connections' programs with it.
    expect(unit).toContain("Environment=PATH=/somewhere/bin");
    expect(unit).toContain(`Environment=OPENSHRIMP_HOME=${root}`);
    expect(unit).toContain("RestartPreventExitStatus=78");
    const all = r.out.join("\n");
    expect(all).toContain(
      `Wrote ${unitDir}/${UNIT_NAME}.new. Nothing was enabled, started or restarted.`,
    );
    expect(all).toContain(`mv ${unitDir}/${UNIT_NAME}.new ${unitDir}/${UNIT_NAME}`);
    // A dated backup: never over an earlier one.
    expect(all).toContain(
      `cp ${unitDir}/${UNIT_NAME} ${unitDir}/${UNIT_NAME}.backup-20261214-153005`,
    );
    expect(all).toContain(
      `  - ExecStart=/usr/bin/env nix develop -c bun run hub serve --port 7970 --allow-host desk.example --lan 192.0.2.7:7979`,
    );
    expect(all).toContain(
      `  + ExecStart=${root}/launcher serve --port 7970 --allow-host desk.example --lan 192.0.2.7:7979  (the launcher runs the release, and goes back when a new one is not healthy)`,
    );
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
    // The owner switched to the proposed unit, and pre.2 proved itself; the next release leaves
    // the unit as it is.
    renameSync(join(unitDir, `${UNIT_NAME}.new`), join(unitDir, UNIT_NAME));
    writeHealthMark(root, "0.4.0-pre.2", 1);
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

// A user unit modelled on one that runs a checkout with its secret store key as a credential
// (ADR 0013), an environment line with two assignments in one quoted line, a continued
// ExecStart, and settings the launcher cannot run under. Fixtures only: never the owner's unit.
const CHECKOUT_UNIT = [
  "[Unit]",
  "Description=OpenShrimp hub (checkout)",
  "After=network-online.target",
  "",
  "[Service]",
  "Type=notify",
  "WorkingDirectory=/srv/openshrimp",
  `Environment="TZ=Europe/Berlin" 'OPENSHRIMP_DATA_DIR=/srv/openshrimp data'`,
  "Environment=PATH=/run/wrappers/bin:/usr/bin",
  "EnvironmentFile=-/srv/openshrimp/hub.env",
  "LoadCredentialEncrypted=openshrimp-secrets.key:/srv/openshrimp/secrets.cred",
  "SetCredential=openshrimp-note:kept",
  "ExecStart=/usr/bin/env nix develop -c bun run hub serve --port 7970 \\",
  "  --allow-host desk.example --secrets systemd-creds",
  "Restart=always",
  "KillMode=control-group",
  "",
  "[Install]",
  "WantedBy=default.target",
  "",
].join("\n");

describe("the unit (#272 review 6)", () => {
  test("every line of the unit there stays but ExecStart; what changed, line by line", () => {
    const plan = planUnit({
      root: "/srv/my hub/100%",
      existing: CHECKOUT_UNIT,
      serveFlags: null,
      dirs: [{ name: "OPENSHRIMP_DATA_DIR", path: "/elsewhere", custom: true }],
      bun: "/nix/store/bun-1.4.2/bin/bun",
    });
    const t = plan.text;
    for (const kept of [
      "Description=OpenShrimp hub (checkout)",
      "WorkingDirectory=/srv/openshrimp",
      `Environment="TZ=Europe/Berlin" 'OPENSHRIMP_DATA_DIR=/srv/openshrimp data'`,
      "Environment=PATH=/run/wrappers/bin:/usr/bin",
      "EnvironmentFile=-/srv/openshrimp/hub.env",
      "LoadCredentialEncrypted=openshrimp-secrets.key:/srv/openshrimp/secrets.cred",
      "SetCredential=openshrimp-note:kept",
      "Restart=always",
      "WantedBy=default.target",
    ])
      expect(t).toContain(kept);
    expect(t).not.toContain("nix develop");
    expect(t).not.toContain("Type=notify");
    expect(t).not.toContain("KillMode=control-group");
    expect(t).toContain(
      'ExecStart="/srv/my hub/100%%/launcher" serve --port 7970 --allow-host desk.example --secrets systemd-creds',
    );
    expect(t).toContain('Environment="OPENSHRIMP_HOME=/srv/my hub/100%%"');
    // The OPENSHRIMP_BUN this install used, for the launcher under systemd (#272 review 3).
    expect(t).toContain("Environment=OPENSHRIMP_BUN=/nix/store/bun-1.4.2/bin/bun");
    // The data dir is set in the unit already (in its two-assignment line): not set again.
    expect(t).not.toContain("OPENSHRIMP_DATA_DIR=/elsewhere");
    expect(t).not.toContain("Restart=on-failure");
    expect(plan.changes).toEqual([
      "- Type=notify",
      "- ExecStart=/usr/bin/env nix develop -c bun run hub serve --port 7970 \\\n  --allow-host desk.example --secrets systemd-creds",
      "- KillMode=control-group",
      "+ Type=simple  (the launcher neither notifies systemd nor forks)",
      "+ RestartSec=5  (none was set)",
      "+ RestartPreventExitStatus=78  (78: the launcher has nothing it can run; starting it again would not help)",
      "+ KillMode=mixed  (systemd signals the launcher, which passes the signal to the hub and waits for it)",
      "+ TimeoutStopSec=30  (none was set)",
      "+ Environment=OPENSHRIMP_BUN=/nix/store/bun-1.4.2/bin/bun  (the Bun this install used (OPENSHRIMP_BUN): the launcher needs it too)",
      '+ Environment="OPENSHRIMP_HOME=/srv/my hub/100%%"  (the install root)',
      '+ ExecStart="/srv/my hub/100%%/launcher" serve --port 7970 --allow-host desk.example --secrets systemd-creds  (the launcher runs the release, and goes back when a new one is not healthy)',
    ]);
    // Merged again into its own result: nothing changes (the next release finds it unchanged).
    const again = planUnit({
      root: "/srv/my hub/100%",
      existing: t,
      serveFlags: null,
      dirs: [],
      bun: "/nix/store/bun-1.4.2/bin/bun",
    });
    expect(again.text).toBe(t);
    expect(again.changes).toEqual([]);
    // Without OPENSHRIMP_BUN this time, the line from before stays.
    expect(
      planUnit({ root: "/srv/my hub/100%", existing: t, serveFlags: null, dirs: [] }).text,
    ).toBe(t);
  });

  test("the environment as systemd reads it", () => {
    expect(envAssignments(`"A=1 2" B='x y' C=a\\ b D="q"r junk`)).toEqual([
      "A=1 2",
      "B=x y",
      "C=a b",
      "D=qr",
    ]);
  });

  test("OPENSHRIMP_BUN reaches the unit; drop-ins named, one that sets ExecStart warned about", async () => {
    const github = new FakeGitHub();
    github.add({
      version: "0.4.0-pre.1",
      prerelease: true,
      files: releaseFiles("0.4.0-pre.1", 1, zip({ "bun-linux-x64/bun": fakeBunScript("1.4.2") })),
    });
    const bun = join(temp("nixbun"), "bun");
    writeFileSync(bun, fakeBunScript("1.4.2"), { mode: 0o755 });
    const unitDir = temp("units");
    writeFileSync(join(unitDir, UNIT_NAME), CHECKOUT_UNIT);
    mkdirSync(join(unitDir, `${UNIT_NAME}.d`));
    writeFileSync(join(unitDir, `${UNIT_NAME}.d`, "10-port.conf"), "[Service]\nEnvironment=X=1\n");
    writeFileSync(
      join(unitDir, `${UNIT_NAME}.d`, "20-exec.conf"),
      "[Service]\nExecStart=\nExecStart=/other serve\n",
    );
    const root = join(temp("home"), "openshrimp-hub");
    const r = await run(
      { root, unitDir, bun, flags: { channel: "prerelease", service: true } },
      github.fetch,
    );
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    // No Bun was downloaded: OPENSHRIMP_BUN was used, and the unit names it.
    expect(github.requests.some((u) => u.includes("oven-sh"))).toBe(false);
    expect(readFileSync(join(unitDir, `${UNIT_NAME}.new`), "utf8")).toContain(
      `Environment=OPENSHRIMP_BUN=${bun}`,
    );
    const all = r.out.join("\n");
    expect(all).toContain(
      `Drop-ins in ${unitDir}/${UNIT_NAME}.d/ still apply on top of the unit: ${unitDir}/${UNIT_NAME}.d/10-port.conf, ${unitDir}/${UNIT_NAME}.d/20-exec.conf.`,
    );
    expect(all).toContain(
      `Warning: ${unitDir}/${UNIT_NAME}.d/20-exec.conf sets ExecStart=, which replaces the launcher's`,
    );
    expect(all).not.toContain("10-port.conf sets ExecStart");
    // The unit there and the drop-ins are as they were.
    expect(readFileSync(join(unitDir, UNIT_NAME), "utf8")).toBe(CHECKOUT_UNIT);
    expect(readdirSync(join(unitDir, `${UNIT_NAME}.d`)).sort()).toEqual([
      "10-port.conf",
      "20-exec.conf",
    ]);
  });
});
