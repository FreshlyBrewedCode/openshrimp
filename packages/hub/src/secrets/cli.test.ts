import { afterEach, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readHidden, secretCommand, type RawInput, type SecretCliOptions } from "./cli.ts";
import { fakeCreds } from "./fake-creds.ts";
import { encryptedFileStore } from "./file.ts";
import { forgetSecrets } from "./redact.ts";
import { systemdCredsStore } from "./systemd-creds.ts";

// The CLI as a user runs it, always with temp dirs (never ~/.config or ~/.local/state).

const cli = join(import.meta.dir, "..", "cli.ts");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  forgetSecrets();
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-secret-cli-"));
  dirs.push(d);
  return d;
};
const VALUE = "sk-live-cli-0123456789abcdef";

function run(root: string, args: string[], stdin?: string) {
  const p = Bun.spawnSync(["bun", cli, "secret", ...args, "--config-dir", join(root, "config")], {
    env: { ...process.env, OPENSHRIMP_STATE_DIR: join(root, "state"), OPENSHRIMP_SECRETS: "file" },
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
  });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

test("set from stdin, list, status, remove: the value is never printed", () => {
  const root = tempDir();
  const set = run(root, ["set", "mcp/gmail/token"], `${VALUE}\n`);
  expect(set.code).toBe(0);
  expect(set.out).toContain('Kept "mcp/gmail/token" (encrypted file, key in');
  const list = run(root, ["list"]);
  expect(list.out).toBe(
    "Secrets: encrypted file, key in " +
      join(root, "state", "secrets.key") +
      "\n  mcp/gmail/token\n",
  );
  const status = run(root, ["status"]);
  expect(status.code).toBe(0);
  expect(status.out).toContain("chosen     set by OPENSHRIMP_SECRETS");
  expect(status.out).toContain("(1 secret)");
  expect(status.out).toContain("not someone who can read your whole home directory");
  expect(status.out).toContain("file key");
  for (const r of [set, list, status]) expect(r.out + r.err).not.toContain(VALUE);
  expect(readFileSync(join(root, "config", "secrets.enc.json"), "utf8")).not.toContain(VALUE);
  expect(run(root, ["remove", "mcp/gmail/token"]).code).toBe(0);
  expect(run(root, ["remove", "mcp/gmail/token"]).code).toBe(1);
  expect(run(root, ["list"]).out).toContain("none yet");
});

test("a value as an argument is refused, and not echoed", () => {
  const root = tempDir();
  const r = run(root, ["set", "mcp/x/key", VALUE]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("never goes in an argument");
  expect(r.out + r.err).not.toContain(VALUE);
  expect(run(root, ["list"]).out).toContain("none yet");
});

test("an empty stdin keeps nothing; a bad name is refused", () => {
  const root = tempDir();
  expect(run(root, ["set", "a"], "").err).toContain("no value on stdin");
  expect(run(root, ["set", "../a"], VALUE).err).toContain("not a secret name");
  expect(run(root, ["nonsense"]).err).toContain("usage: openshrimp secret");
});

/** A terminal in raw mode, typed into. */
class FakeTty extends EventEmitter implements RawInput {
  raw: boolean[] = [];
  setRawMode(on: boolean) {
    this.raw.push(on);
  }
  resume() {}
  pause() {}
  type(s: string) {
    this.emit("data", Buffer.from(s));
  }
}

test("the prompt shows nothing of what is typed; backspace, arrows and Ctrl+C work", async () => {
  const tty = new FakeTty();
  let shown = "";
  const out = { write: (s: string) => (shown += s) };
  const asked = readHidden("Value: ", tty, out);
  tty.type("sk-lixe");
  tty.type("\u007f\u007fve\u001b[D-1234");
  tty.type("5678\r");
  expect(await asked).toBe("sk-live-12345678");
  expect(shown).toBe("Value: \n");
  expect(tty.raw).toEqual([true, false]);
  const cancelled = readHidden("Value: ", tty, out);
  tty.type("abc\u0003");
  expect(await cancelled).toBeNull();
});

test("on a terminal: asked twice, kept only when both match", async () => {
  const root = tempDir();
  const lines: string[] = [];
  const o = (answers: (string | null)[]): SecretCliOptions => ({
    configDir: join(root, "config"),
    stateDir: join(root, "state"),
    env: { OPENSHRIMP_SECRETS: "file" },
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    input: { tty: true, read: async () => "", ask: async () => answers.shift() ?? null },
  });
  expect(await secretCommand("set", ["a"], o([VALUE, "typo"]))).toBe(1);
  expect(lines.at(-1)).toContain("did not match");
  expect(await secretCommand("set", ["a"], o([VALUE, VALUE]))).toBe(0);
  expect(lines.join("\n")).not.toContain(VALUE);
  expect(
    await encryptedFileStore({
      configDir: join(root, "config"),
      stateDir: join(root, "state"),
      env: {},
    }).get("a"),
  ).toBe(VALUE);
});

test("migrate moves every secret without printing one, and the choice follows", async () => {
  const root = tempDir();
  const fake = fakeCreds();
  const lines: string[] = [];
  const o: SecretCliOptions = {
    configDir: join(root, "config"),
    stateDir: join(root, "state"),
    env: {},
    probe: async () => ({ ok: true, bin: "systemd-creds", version: 260, run: fake.run }),
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  };
  const file = encryptedFileStore(o);
  await file.set("mcp/a/key", VALUE);
  await file.set("provider/b/key", `${VALUE}-2`);
  // The file holds them, so it stays chosen although systemd-creds is stronger.
  await secretCommand("list", [], o);
  expect(lines[0]).toStartWith("Secrets: encrypted file");
  expect(await secretCommand("migrate", ["systemd-creds"], o)).toBe(0);
  expect(lines.join("\n")).toContain("Moved 2 secrets from encrypted file");
  expect(lines.join("\n")).not.toContain(VALUE);
  expect(await file.list()).toEqual([]);
  const creds = systemdCredsStore({ configDir: o.configDir, bin: "systemd-creds", run: fake.run });
  expect(await creds.get("mcp/a/key")).toBe(VALUE);
  expect(await creds.get("provider/b/key")).toBe(`${VALUE}-2`);
  lines.length = 0;
  await secretCommand("status", [], o);
  expect(lines[0]).toBe("Secrets: systemd-creds, host key");
  expect(lines.join("\n")).toContain("it holds the secrets");
  // And back.
  expect(await secretCommand("migrate", ["file"], o)).toBe(0);
  expect(await file.get("provider/b/key")).toBe(`${VALUE}-2`);
  expect(await secretCommand("migrate", ["file"], o)).toBe(0);
  expect(lines.at(-1)).toContain("already");
});

test("the hub's own secrets (hub/…) are neither set nor removed by hand", async () => {
  const root = tempDir();
  const lines: string[] = [];
  const o: SecretCliOptions = {
    configDir: join(root, "config"),
    stateDir: join(root, "state"),
    env: { OPENSHRIMP_SECRETS: "file" },
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    input: { tty: true, read: async () => "", ask: async () => VALUE },
  };
  expect(await secretCommand("set", ["hub/firmware-key"], o)).toBe(1);
  expect(lines.at(-1)).toContain("one of the hub's own secrets");
  expect(await secretCommand("remove", ["hub/firmware-key"], o)).toBe(1);
  expect(lines.at(-1)).toContain("one of the hub's own secrets");
});
