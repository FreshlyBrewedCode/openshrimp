import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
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
  expect(await (await fetch(`${url}/health`)).json()).toMatchObject({ ok: true });
  expect(out).toContain(`data    ${data}`);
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
