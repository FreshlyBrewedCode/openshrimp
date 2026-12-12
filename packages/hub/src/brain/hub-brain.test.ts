import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serve, type ServeOptions } from "../server.ts";
import { cpuSpec, FakeDevice, hello, waitFor } from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import type { BrainEvent } from "./brain.ts";
import { FakeBrain } from "./fake.ts";

// The brains in the hub: the roles config in a temp config dir, a fake brain, the brain's token.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function start(roles: unknown, opts: Partial<ServeOptions> & { noData?: boolean } = {}) {
  const config = mkdtempSync(join(tmpdir(), "osh-brain-config-"));
  const data = mkdtempSync(join(tmpdir(), "osh-brain-data-"));
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  if (roles !== undefined)
    writeFileSync(
      join(config, "brain.json"),
      typeof roles === "string" ? roles : JSON.stringify(roles),
    );
  const lines: string[] = [];
  const made: { token: string; brain: FakeBrain }[] = [];
  const serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(config),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: opts.noData ? undefined : data,
    builtins: false,
    makeBrain: (_role, _config, token) => {
      const brain = new FakeBrain([[{ tool: "reply", input: { text: "Hi" } }]]);
      made.push({ token, brain });
      return brain;
    },
    ...opts,
  });
  cleanups.push(() => serving.stop());
  return { serving, config, lines, made };
}

const health = async (url: string) =>
  (await (await fetch(`${url}/health`)).json()) as { brain: Record<string, string> };

async function mcp(url: string, token: string) {
  const client = new Client({ name: "brain-test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  cleanups.push(() => client.close());
  return client;
}

describe("the brains in the hub", () => {
  test("no brain.json: no brain, the hub runs as before and says so", async () => {
    const { serving, made } = start(undefined);
    expect(await health(serving.url)).toMatchObject({ brain: { assistant: "off", cheap: "off" } });
    expect(serving.brains.get("assistant")).toBeNull();
    expect(serving.brains.summary()).toStartWith("off (no ");
    expect(serving.brains.status().assistant.detail).toContain("not configured");
    expect(made).toHaveLength(0);
  });

  test("a configured assistant: made at start, started on first use", async () => {
    const { serving, made, lines } = start({ assistant: { acp: { agent: "claude-code" } } });
    expect(made).toHaveLength(1);
    expect(lines).toContain("brain: assistant is claude-code; it starts on first use");
    expect(serving.brains.summary()).toBe("assistant claude-code, cheap off");
    expect(await health(serving.url)).toMatchObject({
      brain: { assistant: "stopped", cheap: "off" },
    });
    const events: BrainEvent[] = [];
    for await (const e of serving.brains.get("assistant")!.send("hello")) events.push(e);
    expect(events.at(-1)).toEqual({ type: "end", reason: "end_turn" });
    expect(await health(serving.url)).toMatchObject({ brain: { assistant: "ready" } });
    await serving.stop();
    expect(made[0]!.brain.status().state).toBe("stopped");
  });

  test("the cheap role through an API is configured but not built yet", async () => {
    const { serving } = start(
      { cheap: { api: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:4b" } } },
      { makeBrain: undefined },
    );
    expect(serving.brains.status().cheap).toEqual({
      state: "failed",
      provider: "api",
      detail: "the API provider is not built yet",
    });
    expect(serving.brains.summary()).toContain(
      "cheap api qwen3:4b at http://127.0.0.1:11434/v1 (the API provider is not built yet)",
    );
  });

  test("a bad brain.json: no brain, the reason in the log and the status; the hub runs", async () => {
    const { serving, lines, made } = start({
      assistant: { acp: { agent: "claude-code", apiKey: "sk" } },
    });
    expect(made).toHaveLength(0);
    expect(
      lines.some((l) => l.startsWith("brain: off: brain.json: keys never go in this file")),
    ).toBe(true);
    expect(serving.brains.status().assistant).toMatchObject({ state: "off" });
    expect(await health(serving.url)).toMatchObject({ brain: { assistant: "off" } });
  });

  test("without a data dir there is no brain (nowhere to keep its session)", () => {
    const { serving, made } = start(
      { assistant: { acp: { agent: "claude-code" } } },
      { noData: true },
    );
    expect(made).toHaveLength(0);
    expect(serving.brains.status().assistant.detail).toBe("needs a data dir");
  });

  test("the brain's token: composes over MCP as `brain`, lives in memory only, no agents API", async () => {
    const { serving, config, made } = start({ assistant: { acp: { agent: "claude-code" } } });
    const token = made[0]!.token;
    expect(token).toStartWith("osh_brain_");
    expect(serving.brains.isBrainToken(token)).toBe(true);
    expect(serving.brains.isBrainToken("osh_other")).toBe(false);
    const client = await mcp(serving.url, token);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("show");
    const shown = await client.callTool({ name: "show", arguments: { widget: cpuSpec(42) } });
    expect(shown.isError).toBeFalsy();
    const ids = serving.hub.ids();
    expect(ids).toHaveLength(1);
    expect(serving.hub.get(ids[0]!)?.owner).toBe("brain");
    // Not in tokens.json: `token list` shows only the user's tokens.
    expect(existsSync(join(config, "tokens.json"))).toBe(false);
    expect(new TokenStore(config).list()).toEqual([]);
    // Not for the agents API.
    const res = await fetch(`${serving.url}/api/agents/x`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ project: "p", state: "working" }),
    });
    expect(res.status).toBe(401);
  });

  test("a new hub mints a new token", () => {
    const a = start({ assistant: { acp: { agent: "claude-code" } } });
    const b = start({ assistant: { acp: { agent: "claude-code" } } });
    expect(a.made[0]!.token).not.toBe(b.made[0]!.token);
    expect(a.serving.brains.isBrainToken(b.made[0]!.token)).toBe(false);
  });
});

describe("the agents' headlines in the hub (#185)", () => {
  const LONG = "Can you look into why the login redirect loops on Safari again";
  async function run(roles: unknown) {
    const made: { token: string; brain: FakeBrain; role: string }[] = [];
    const { serving, config, lines } = start(roles, {
      makeBrain: (role, _config, token) => {
        const brain = new FakeBrain(() =>
          role === "cheap" ? [{ text: "Fix Safari login loop" }] : [],
        );
        made.push({ token, brain, role });
        return brain;
      },
    });
    const device = new FakeDevice(serving.hub);
    device.send(hello());
    const { token } = new TokenStore(config).create("plugin");
    const put = await fetch(`${serving.url}/api/agents/s1`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ project: "openshrimp", state: "working", headline: LONG }),
    });
    expect(put.status).toBe(200);
    const shown = () =>
      (serving.hub.get("agent-s1")!.spec.elements as Record<string, { props: { text?: string } }>)
        .headline!.props.text;
    return { serving, made, lines, shown };
  }

  test("a cheap role: a long report gets a short headline; the reply does not wait for it", async () => {
    const { made, shown, lines } = await run({ cheap: { acp: { agent: "claude-code" } } });
    expect(lines.join("\n")).toContain("brain: the cheap role shortens long agent headlines");
    await waitFor(() => shown() === "Fix Safari login loop", "the short headline");
    expect(made.find((m) => m.role === "cheap")!.brain.sent).toHaveLength(1);
  });

  test("a field this hub does not know: named once in the log, the roles still work", () => {
    const { serving, lines } = start({ cheap: { acp: { agent: "claude-code" } }, laterSetting: 1 });
    expect(serving.brains.get("cheap")).not.toBeNull();
    expect(lines.filter((l) => l.includes("laterSetting"))).toEqual([
      `brain: ${serving.brains.roles.ok ? serving.brains.roles.file : ""}: ignored the fields this hub does not know: laterSetting`,
    ]);
  });

  test('"agentHeadlines": false: the report\'s own text stays, nothing is sent', async () => {
    const { made, shown } = await run({
      cheap: { acp: { agent: "claude-code" } },
      agentHeadlines: false,
    });
    await Bun.sleep(30);
    expect(shown()).toBe("Can you look into why the login…");
    expect(made.find((m) => m.role === "cheap")!.brain.sent).toEqual([]);
  });
});
