import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, parseRole, probeHub } from "./connect.ts";
import { serve } from "./server.ts";
import { TokenStore } from "./tokens.ts";

// `openshrimp connect|disconnect claude-code` as a user runs it, against a stub `claude` on PATH
// that records its calls, with a temp config dir. Never the real Claude Code, never the real
// config dir.

const cli = join(import.meta.dir, "cli.ts");
const repoRoot = join(import.meta.dir, "../../..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = (what = "connect") => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-${what}-`));
  dirs.push(d);
  return d;
};

/** A fake `claude`: logs `claude <args>` one JSON line per call; fails the calls `STUB_FAIL` matches. */
function stubClaude() {
  const bin = tempDir("stub");
  const log = join(bin, "calls.jsonl");
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
printf '%s\\n' "$(printf '%s\\n' "$@" | bun -e 'const l=(await Bun.stdin.text()).split("\\n");l.pop();console.log(JSON.stringify(l))')" >> "${log}"
case "$*" in
  *$STUB_FAIL*) [ -n "$STUB_FAIL" ] && { echo "$STUB_FAIL_MSG" >&2; exit 1; } ;;
esac
exit 0
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  const calls = (): string[][] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return { bin, calls };
}

// A port nothing listens on: `connect` asks the hub's port whether a hub runs there, and the
// default (7970) may be a real hub on the machine that runs the tests. Never ask that one.
const closedPort = (() => {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = s.port!;
  void s.stop(true);
  return port;
})();

function run(args: string[], env: Record<string, string> = {}, path?: string) {
  const p = Bun.spawnSync(["bun", cli, ...args], {
    env: {
      ...process.env,
      OPENSHRIMP_CONFIG_DIR: "",
      OPENSHRIMP_PORT: String(closedPort),
      ...(path !== undefined ? { PATH: path } : {}),
      ...env,
    },
  });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
const withStub = (bin: string) => `${bin}:${process.env.PATH}`;
// A PATH without any `claude`: just enough to find bun.
const noClaudePath = () => {
  const d = tempDir("nopath");
  for (const tool of ["bun"]) {
    const found = Bun.which(tool)!;
    Bun.spawnSync(["ln", "-s", found, join(d, tool)]);
  }
  return d;
};

describe("connect claude-code", () => {
  test("creates the token and client file, registers MCP and the plugin", () => {
    const config = tempDir("config");
    const { bin, calls } = stubClaude();
    const r = run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config, "--port", "7975"],
      {},
      withStub(bin),
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);

    // The client file: mode 0600, URL and a token the hub accepts. The hash store never holds it.
    const file = join(config, "claude-code.env");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, "utf8");
    const token = /^token=(osh_[A-Za-z0-9_-]{43})$/m.exec(text)![1]!;
    expect(text).toContain("url=http://127.0.0.1:7975\n");
    const tokens = new TokenStore(config);
    expect(tokens.verify(token)?.name).toBe("claude-code");
    expect(readFileSync(join(config, "tokens.json"), "utf8")).not.toContain(token);
    expect(r.out).not.toContain(token);

    // Claude Code was driven through its CLI: MCP (user scope), marketplace, plugin.
    const c = calls();
    expect(c.map((a) => a.slice(0, 3).join(" "))).toEqual([
      "mcp remove openshrimp",
      "mcp add-json --scope",
      "plugin marketplace add",
      "plugin install openshrimp@openshrimp",
    ]);
    const add = c[1]!;
    expect(add.slice(0, 4)).toEqual(["mcp", "add-json", "--scope", "user"]);
    expect(c[2]![3]).toBe(repoRoot); // a checkout: the marketplace is this repository
    expect(c[3]).toEqual(["plugin", "install", "openshrimp@openshrimp", "--scope", "user"]);

    // The MCP entry holds no secret; its helper prints the header from the client file.
    const entry = JSON.parse(add[5]!);
    expect(entry).toMatchObject({ type: "http", url: "http://127.0.0.1:7975/mcp" });
    expect(add[5]).not.toContain(token);
    const printed = Bun.spawnSync(["sh", "-c", entry.headersHelper]).stdout.toString();
    expect(JSON.parse(printed)).toEqual({ Authorization: `Bearer ${token}` });
    expect(r.out).toContain("openshrimp disconnect claude-code");
  });

  test("the assistant's token has the compose grant", () => {
    const config = tempDir("config");
    const { bin } = stubClaude();
    const r = run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config],
      {},
      withStub(bin),
    );
    expect(r.out).toContain("as the shrimp assistant");
    expect(new TokenStore(config).list()[0]).toMatchObject({
      name: "claude-code",
      grants: ["compose"],
    });
  });

  test("watched: hooks only, no MCP server (an earlier one is removed), no grants", () => {
    const config = tempDir("config");
    const { bin, calls } = stubClaude();
    const r = run(
      ["connect", "claude-code", "--role", "watched", "--config-dir", config],
      {},
      withStub(bin),
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("as a watched agent");
    expect(r.out).toContain('MCP server "openshrimp" removed');
    expect(calls().map((a) => a.slice(0, 3).join(" "))).toEqual([
      "mcp remove openshrimp",
      "plugin marketplace add",
      "plugin install openshrimp@openshrimp",
    ]);
    expect(new TokenStore(config).list()[0]).toMatchObject({ name: "claude-code", grants: [] });
    expect(existsSync(join(config, "claude-code.env"))).toBe(true);
  });

  test("without --role and without a terminal it asks for the flag and changes nothing", () => {
    const config = tempDir("config");
    const { bin, calls } = stubClaude();
    const r = run(["connect", "claude-code", "--config-dir", config], {}, withStub(bin));
    expect(r.code).toBe(1);
    expect(r.err).toContain("--role assistant");
    expect(calls()).toEqual([]);
    expect(existsSync(join(config, "tokens.json"))).toBe(false);
    expect(run(["connect", "claude-code", "--role", "boss", "--config-dir", config]).code).toBe(1);
  });

  test("the role answer: a name or its first letter", () => {
    expect(parseRole("assistant")).toBe("assistant");
    expect(parseRole(" W ")).toBe("watched");
    expect(parseRole("a")).toBe("assistant");
    expect(parseRole("")).toBeNull();
    expect(parseRole(null)).toBeNull();
    expect(parseRole("admin")).toBeNull();
  });

  test("running it again replaces the token (one token, the new one works)", () => {
    const config = tempDir("config");
    const { bin } = stubClaude();
    const args = ["connect", "claude-code", "--role", "assistant", "--config-dir", config];
    run(args, {}, withStub(bin));
    const first = /^token=(.+)$/m.exec(readFileSync(join(config, "claude-code.env"), "utf8"))![1]!;
    expect(run(args, {}, withStub(bin)).code).toBe(0);
    const second = /^token=(.+)$/m.exec(readFileSync(join(config, "claude-code.env"), "utf8"))![1]!;
    expect(second).not.toBe(first);
    const tokens = new TokenStore(config);
    expect(tokens.list().filter((t) => t.name === "claude-code")).toHaveLength(1);
    expect(tokens.verify(first)).toBeNull();
    expect(tokens.verify(second)).not.toBeNull();
  });

  test("--headline off is written for the hooks, kept by a later connect, and undone by on", () => {
    const config = tempDir("config");
    const { bin } = stubClaude();
    const file = join(config, "claude-code.env");
    const args = ["connect", "claude-code", "--role", "watched", "--config-dir", config];
    let r = run([...args, "--headline", "off"], {}, withStub(bin));
    expect(r.code).toBe(0);
    expect(r.out).toContain("headline off: no title, prompt or question leaves the session");
    expect(readFileSync(file, "utf8")).toMatch(/^headline=off$/m);
    r = run(args, {}, withStub(bin)); // no flag: the choice stays
    expect(readFileSync(file, "utf8")).toMatch(/^headline=off$/m);
    expect(r.out).not.toContain("the prompt:");
    r = run([...args, "--headline", "on"], {}, withStub(bin));
    expect(r.out).toContain("headline on:");
    // What of the prompt goes on to the cheap model (#209), as brain.json says.
    expect(r.out).toContain("the prompt: no cheap model writes headlines on this hub");
    writeFileSync(
      join(config, "brain.json"),
      JSON.stringify({ cheap: { acp: { agent: "claude-code" } } }),
    );
    r = run(args, {}, withStub(bin));
    expect(r.out).toContain("writes the headline from your whole prompt (up to 8,000 characters");
    expect(r.out).toContain("kept nowhere");
    expect(r.out).toContain("sent to Claude Code on this machine, over its own login");
    // A direct API as the cheap role (#210's review): only the headline, unless asked by name.
    const api = { api: { baseUrl: "http://127.0.0.1:11434/v1", model: "small" } };
    writeFileSync(join(config, "brain.json"), JSON.stringify({ cheap: api }));
    r = run(args, {}, withStub(bin));
    expect(r.out).toContain(
      "the prompt: only the headline goes on, to the cheap role's API at http://127.0.0.1:11434/v1",
    );
    expect(r.out).toContain('only when brain.json says "agentHeadlineSource": "prompt"');
    writeFileSync(
      join(config, "brain.json"),
      JSON.stringify({ cheap: api, agentHeadlineSource: "prompt" }),
    );
    r = run(args, {}, withStub(bin));
    expect(r.out).toContain(
      "from your whole prompt (up to 8,000 characters, sent to the cheap role's API at http://127.0.0.1:11434/v1",
    );
    writeFileSync(
      join(config, "brain.json"),
      JSON.stringify({ cheap: { acp: { agent: "claude-code" } }, agentHeadlineSource: "off" }),
    );
    r = run(args, {}, withStub(bin));
    expect(r.out).toContain('the prompt: "off" in brain.json: not even its first line goes');
    expect(readFileSync(file, "utf8")).not.toContain("headline=");
    const bad = run([...args, "--headline", "maybe"], {}, withStub(bin));
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('--headline: "maybe" is not on or off');
  });

  test("--no-mcp and --no-plugin skip their part", () => {
    const config = tempDir("config");
    const { bin, calls } = stubClaude();
    run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config, "--no-mcp"],
      {},
      withStub(bin),
    );
    expect(calls().map((a) => a[0] + " " + a[1])).toEqual(["plugin marketplace", "plugin install"]);
    const again = stubClaude();
    run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config, "--no-plugin"],
      {},
      withStub(again.bin),
    );
    expect(again.calls().map((a) => a[0] + " " + a[1])).toEqual(["mcp remove", "mcp add-json"]);
  });

  test("without claude on PATH: the client file is there, the manual steps are printed, exit 1", () => {
    const config = tempDir("config");
    const r = run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config],
      {},
      noClaudePath(),
    );
    expect(r.code).toBe(1);
    expect(existsSync(join(config, "claude-code.env"))).toBe(true);
    expect(r.out).toContain("not on PATH");
    expect(r.out).toContain("claude plugin install openshrimp@openshrimp --scope user");
    expect(r.out).toContain("claude mcp add-json --scope user openshrimp");
    expect(r.out).not.toMatch(/osh_[A-Za-z0-9_-]{43}/);
  });

  test("a failing step is reported and the exit code says so", () => {
    const config = tempDir("config");
    const { bin } = stubClaude();
    const r = run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config],
      { STUB_FAIL: "plugin install", STUB_FAIL_MSG: "plugin exploded" },
      withStub(bin),
    );
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/✘ plugin openshrimp@openshrimp installed.*plugin exploded/);
    expect(r.out).toContain("✔ MCP server");
  });

  test("a custom config dir is called out (the hooks look in the default one)", () => {
    const config = tempDir("config");
    const { bin } = stubClaude();
    const r = run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config],
      {},
      withStub(bin),
    );
    expect(r.out).toContain(`OPENSHRIMP_CONFIG_DIR=${config}`);
    const viaEnv = run(
      ["connect", "claude-code", "--role", "assistant"],
      { OPENSHRIMP_CONFIG_DIR: config },
      withStub(bin),
    );
    expect(viaEnv.code).toBe(0);
  });

  test("the hooks work with what connect wrote (end to end with a real hub)", async () => {
    const config = tempDir("config");
    const { bin } = stubClaude();
    const serving = serve({ dev: true, port: 0, tokens: new TokenStore(config), log: () => {} });
    try {
      const port = String(serving.port);
      expect(
        run(
          ["connect", "claude-code", "--role", "assistant", "--config-dir", config, "--port", port],
          {},
          withStub(bin),
        ).code,
      ).toBe(0);
      const p = Bun.spawn(["sh", join(repoRoot, "integrations/claude-code/hooks/report.sh")], {
        stdin: new Blob([
          JSON.stringify({
            session_id: "e2e-session",
            cwd: "/work/some-project",
            hook_event_name: "UserPromptSubmit",
            prompt: "hi",
          }),
        ]),
        env: { PATH: process.env.PATH!, HOME: tempDir("home"), OPENSHRIMP_CONFIG_DIR: config },
      });
      await p.exited;
      const end = Date.now() + 3000;
      while (!serving.hub.has("agent-e2e-session") && Date.now() < end) await Bun.sleep(10);
      expect(serving.hub.has("agent-e2e-session")).toBe(true);
    } finally {
      await serving.stop();
    }
  });
});

describe("connect checks whether the hub runs", () => {
  test("probeHub finds a running hub by /health and nothing on a closed port", async () => {
    const serving = serve({
      dev: true,
      port: 0,
      tokens: new TokenStore(tempDir("config")),
      log: () => {},
    });
    const port = serving.port;
    try {
      expect(await probeHub(port)).toMatchObject({ port });
    } finally {
      await serving.stop();
    }
    expect(await probeHub(port, 300)).toBeNull();
  });

  test("probeHub ignores another server on the port", async () => {
    const other = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ ok: true }),
    });
    try {
      expect(await probeHub(other.port!)).toBeNull();
    } finally {
      await other.stop(true);
    }
  });

  const nextStep = (running: { port: number; version: string } | null) => {
    const lines: string[] = [];
    const config = tempDir("config");
    connect({
      configDir: config,
      customConfigDir: true,
      role: "assistant",
      port: 7975,
      tokens: new TokenStore(config),
      claude: { run: () => ({ code: 0, out: "" }) },
      marketplaceSource: repoRoot,
      mcp: true,
      plugin: true,
      running,
      say: (l) => lines.push(l),
    });
    return lines.find((l) => l.includes("Next:"))!;
  };

  test("a running hub is named with its port instead of 'start the hub'", () => {
    const line = nextStep({ port: 7975, version: "0.1.0" });
    expect(line).toContain("already running on port 7975");
    expect(line).not.toContain("start the hub");
    expect(nextStep(null)).toContain("start the hub (openshrimp serve --port 7975)");
  });
});

describe("disconnect claude-code", () => {
  test("revokes the token, removes the file, the MCP entry and the plugin", () => {
    const config = tempDir("config");
    const { bin, calls } = stubClaude();
    run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config],
      {},
      withStub(bin),
    );
    const before = calls().length;
    const r = run(["disconnect", "claude-code", "--config-dir", config], {}, withStub(bin));
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(existsSync(join(config, "claude-code.env"))).toBe(false);
    expect(new TokenStore(config).list()).toEqual([]);
    expect(calls().slice(before)).toEqual([
      ["mcp", "remove", "openshrimp", "--scope", "user"],
      ["plugin", "uninstall", "openshrimp@openshrimp", "--scope", "user"],
      ["plugin", "marketplace", "remove", "openshrimp"],
    ]);
  });

  test("is fine when there is nothing to undo", () => {
    const config = tempDir("config");
    const { bin } = stubClaude();
    const r = run(
      ["disconnect", "claude-code", "--config-dir", config],
      { STUB_FAIL: "remove", STUB_FAIL_MSG: 'No MCP server named "openshrimp" in user scope' },
      withStub(bin),
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("already revoked");
    expect(r.out).toContain("nothing to remove");
  });

  test("without claude on PATH it still revokes and tells what to remove by hand", () => {
    const config = tempDir("config");
    const { bin } = stubClaude();
    run(
      ["connect", "claude-code", "--role", "assistant", "--config-dir", config],
      {},
      withStub(bin),
    );
    const r = run(["disconnect", "claude-code", "--config-dir", config], {}, noClaudePath());
    expect(r.code).toBe(1);
    expect(existsSync(join(config, "claude-code.env"))).toBe(false);
    expect(new TokenStore(config).list()).toEqual([]);
    expect(r.out).toContain("claude mcp remove openshrimp --scope user");
  });
});
