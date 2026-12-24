import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "./devices.ts";
import { deviceKey } from "./test-kit.ts";

// The CLI as a user runs it, always with a temp config dir (never ~/.config/openshrimp).

const cli = join(import.meta.dir, "cli.ts");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-cli-"));
  dirs.push(d);
  return d;
};

function run(...args: string[]) {
  const p = Bun.spawnSync(["bun", cli, ...args], {
    env: { ...process.env, OPENSHRIMP_CONFIG_DIR: "", OPENSHRIMP_DATA_DIR: "" },
  });
  return {
    code: p.exitCode,
    out: p.stdout.toString(),
    err: p.stderr.toString(),
  };
}

test("token create, list, revoke", async () => {
  const dir = tempDir();
  const created = run(
    "token",
    "create",
    "--name",
    "claude-code",
    "--role",
    "assistant",
    "--config-dir",
    dir,
  );
  expect(created.code).toBe(0);
  const token = /osh_[A-Za-z0-9_-]{43}/.exec(created.out)![0];
  expect(created.out).toContain("claude mcp add --transport http");
  expect(created.out).toContain("assistant");
  const file = join(dir, "tokens.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(await Bun.file(file).text()).not.toContain(token);
  expect(run("token", "list", "--config-dir", dir).out).toContain(
    "claude-code  assistant (grants: compose)",
  );
  expect(run("token", "create", "--name", "claude-code", "--config-dir", dir).code).toBe(1);
  expect(run("token", "revoke", "claude-code", "--config-dir", dir).code).toBe(0);
  expect(run("token", "list", "--config-dir", dir).out).toContain("No tokens");
  expect(run("token", "revoke", "claude-code", "--config-dir", dir).code).toBe(1);
});

test("serve listens on 127.0.0.1 and stops on SIGTERM", async () => {
  const dir = tempDir();
  const data = join(tempDir(), "data");
  const p = Bun.spawn(
    ["bun", cli, "serve", "--port", "0", "--config-dir", dir, "--data-dir", data],
    { stdout: "pipe" },
  );
  const reader = p.stdout.getReader();
  let out = "";
  while (!/  tokens /.test(out)) {
    const { value, done } = await reader.read();
    if (done) break;
    out += new TextDecoder().decode(value);
  }
  const url = /on (http:\/\/127\.0\.0\.1:\d+)/.exec(out)![1]!;
  const health = (await (await fetch(`${url}/health`)).json()) as { secrets: { backend: string } };
  expect(health).toMatchObject({ ok: true });
  expect(["systemd-creds", "file"]).toContain(health.secrets.backend);
  expect(out).toContain(`data    ${data}`);
  expect(out).toMatch(/ {2}secrets (systemd-creds, host key|encrypted file, key in) /);
  p.kill("SIGTERM");
  expect(await p.exited).toBe(0);
});

test("token create is watched unless asked, and says how to make an assistant token", () => {
  const dir = tempDir();
  const created = run("token", "create", "--name", "hooks", "--config-dir", dir);
  expect(created.code).toBe(0);
  expect(created.out).toContain("watched");
  expect(created.out).not.toContain("claude mcp add");
  expect(created.out).toContain("openshrimp token create --role assistant");
  expect(run("token", "list", "--config-dir", dir).out).toContain("hooks  watched (grants: none)");
  const bad = run("token", "create", "--role", "boss", "--config-dir", dir);
  expect(bad.code).toBe(1);
  expect(bad.err).toContain("assistant or watched");
});

test("device add, list, remove (keys only, fingerprints shown)", () => {
  const dir = tempDir();
  const k = deviceKey();
  const added = run("device", "add", "desk", k.key, "--config-dir", dir);
  expect(added.code).toBe(0);
  expect(added.out).toContain(k.fingerprint);
  const listed = run("device", "list", "--config-dir", dir).out;
  expect(listed).toContain(`desk  ${k.fingerprint}`);
  expect(listed).toContain("last seen never");
  // The hub notes a sign-in in its own file; `device list` shows it, and devices.json is untouched.
  const before = readFileSync(join(dir, "devices.json"), "utf8");
  new DeviceStore(dir).seen(k.key, Date.UTC(2999, 0, 2, 3));
  expect(readFileSync(join(dir, "devices.json"), "utf8")).toBe(before);
  expect(run("device", "list", "--config-dir", dir).out).toContain(
    "last seen 2999-01-02T03:00:00.000Z",
  );
  expect(statSync(join(dir, "devices.json")).mode & 0o777).toBe(0o600);
  const bad = run("device", "add", "other", "not-a-key", "--config-dir", dir);
  expect(bad.code).toBe(1);
  expect(bad.err).toContain("unpadded base64url");
  expect(run("device", "add", "desk", deviceKey().key, "--config-dir", dir).code).toBe(1);
  expect(run("device", "remove", "desk", "--config-dir", dir).code).toBe(0);
  expect(run("device", "list", "--config-dir", dir).out).toContain("No paired devices");
  const gone = run("device", "remove", "desk", "--config-dir", dir);
  expect(gone.code).toBe(1);
  expect(gone.err).toContain('no paired device named "desk"');
  expect(run("device", "frob", "--config-dir", dir).code).toBe(1);
});

test("device trust: list shows it, on by default for every paired device, flipped from the shell", () => {
  const dir = tempDir();
  const board = deviceKey();
  const sim = deviceKey();
  const store = new DeviceStore(dir);
  store.pair("desk", board.key, {
    via: "code",
    device: "c6",
    profile: "square-240",
    firmware: "0.1.0",
  });
  store.pair("lab", sim.key, {
    via: "code",
    device: "lab-sim-1",
    profile: "square-240",
    firmware: "lab-sim",
  });
  const listed = run("device", "list", "--config-dir", dir).out;
  expect(listed).toMatch(/^desk .* trusted {2}key /m);
  expect(listed).toMatch(/^lab .* simulator .* trusted {2}key /m);
  expect(listed).not.toContain("not trusted");
  const off = run("device", "trust", "lab", "off", "--config-dir", dir);
  expect(off.code).toBe(0);
  expect(off.out).toContain('"lab" is not trusted');
  expect(run("device", "trust", "desk", "off", "--config-dir", dir).code).toBe(0);
  expect(run("device", "trust", "lab", "on", "--config-dir", dir).out).toContain(
    '"lab" is trusted',
  );
  const after = run("device", "list", "--config-dir", dir).out;
  expect(after).toMatch(/^lab .* trusted {2}key /m);
  expect(after).toMatch(/^desk .* not trusted {2}key /m);
  expect(run("device", "trust", "nobody", "on", "--config-dir", dir).err).toContain(
    'no paired device named "nobody"',
  );
  expect(run("device", "trust", "lab", "maybe", "--config-dir", dir).code).toBe(1);
});

test("device add/remove accept a key or name that starts with a dash (and -- still works)", () => {
  const dir = tempDir();
  let k = deviceKey();
  while (!k.key.startsWith("-")) k = deviceKey();
  expect(run("device", "add", "dash", k.key, "--config-dir", dir).code).toBe(0);
  expect(run("device", "list", "--config-dir", dir).out).toContain(k.key);
  expect(run("device", "remove", "dash", "--config-dir", dir).code).toBe(0);
  const k2 = deviceKey();
  expect(run("device", "add", "dd", "--config-dir", dir, "--", k2.key).code).toBe(0);
  expect(run("device", "remove", "-odd", "--config-dir", dir).err).toContain('"-odd"');
});

test("serve --lan: says where, that only paired devices get in, and what is encrypted", async () => {
  const dir = tempDir();
  expect(run("serve", "--lan-allow-unsigned", "--config-dir", dir).err).toContain("needs --lan");
  expect(run("serve", "--lan", "lan.example", "--config-dir", dir).err).toContain("not <address>");
  expect(run("serve", "--tailnet", "192.0.2.1", "--config-dir", dir).err).toContain("--tailnet:");
  const p = Bun.spawn(
    [
      ...["bun", cli, "serve", "--port", "0", "--lan", "127.0.0.1:0", "--lan-allow-unsigned"],
      ...["--config-dir", dir, "--data-dir", join(tempDir(), "data"), "--allow-host", "hub.test"],
      "--mcp-full-schema",
    ],
    { stdout: "pipe" },
  );
  const stop = async () => {
    p.kill("SIGTERM");
    return p.exited;
  };
  const reader = p.stdout.getReader();
  let out = "";
  try {
    while (!/\n {2}devices [^\n]*\n/.test(out)) {
      const { value, done } = await reader.read();
      if (done) break;
      out += new TextDecoder().decode(value);
    }
  } catch (e) {
    await stop();
    throw e;
  }
  const exited = stop();
  expect(out).toMatch(/LAN listener on 127\.0\.0\.1:\d+: \/device only, paired devices only/);
  expect(out).toContain("version 2 (today's firmware) is NOT encrypted");
  expect(out).toContain("UNSIGNED version 2 devices allowed");
  // The link key: created in the config dir (0600), its fingerprint in the banner, never the key.
  const keyFile = join(dir, "hub-link.key");
  expect(statSync(keyFile).mode & 0o777).toBe(0o600);
  const key = readFileSync(keyFile, "utf8").trim();
  expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(out).not.toContain(key);
  expect(out).toMatch(
    / {2}link {4}key [0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4} {2}\(protocol version 3/,
  );
  expect(out).toContain("--allow-host hub.test");
  expect(out).toContain("  data    ");
  expect(out).toMatch(/ {2}apps {4}reminders/);
  expect(out).toMatch(
    / {2}LAN {5}ws:\/\/127\.0\.0\.1:\d+\/device {2}\(paired devices only; encrypted on protocol version 3, NOT ENCRYPTED on version 2; UNSIGNED version 2 devices allowed\)/,
  );
  expect(await exited).toBe(0);
});

test("serve and the rest take no release key from the command line; update is in the help", () => {
  const dir = tempDir();
  for (const args of [["serve"], ["firmware", "sign", "a.bin"], ["device", "list"]])
    for (const flag of ["--key", "--from"]) {
      const r = run(...args, flag, "x", "--config-dir", dir);
      expect(r.code).toBe(2);
      expect(r.err).toContain(
        "--from and --key belong to openshrimp update (check --dev, verify-dir) and hub install --dev: a hub trusts only the release keys built into it",
      );
    }
  const help = run("--help").out;
  expect(help).toContain("update check");
  expect(help).toContain("update verify-dir <dir>");
  expect(help).toContain("hub install [--channel stable|prerelease] [--service]");
});

test("device invite enrols the app; openshrimp phone still works, with a hint (#212)", () => {
  const data = tempDir();
  const config = tempDir();
  const args = ["--port", "7971", "--data-dir", data, "--config-dir", config];
  // No hub runs with this data dir: both reach the command and stop at its first check.
  const invite = run("device", "invite", ...args);
  expect(invite.code).toBe(1);
  expect(invite.err).toContain("no running hub with this data dir");
  expect(invite.err).not.toContain("openshrimp phone");
  const old = run("phone", ...args);
  expect(old.code).toBe(1);
  expect(old.err).toContain("openshrimp phone is now openshrimp device invite");
  expect(old.err).toContain("no running hub with this data dir");
  const help = run("--help").out;
  expect(help).toContain("device invite [--url");
  expect(help).not.toContain("  phone [--url");
});
