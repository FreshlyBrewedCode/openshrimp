import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  adapterEntry,
  adapterEnv,
  adapterVersion,
  checkInit,
  checkMode,
  claudeDir,
  hubServerStatus,
  sortPlugins,
} from "./claude-code.ts";
import pkg from "../../package.json" with { type: "json" };

const fenced = {
  tools: ["mcp__openshrimp__list"],
  mcp_servers: [{ name: "openshrimp", status: "connected" }],
  plugins: [],
  permissionMode: "default",
};

describe("Claude Code's fence", () => {
  test("a lean session passes", () => {
    expect(checkInit(fenced)).toEqual([]);
    expect(hubServerStatus(fenced)).toBe("connected");
    expect(checkMode([{ id: "mode", currentValue: "default" }])).toEqual([]);
  });

  test("every default found wrong in spike #93 fails it", () => {
    expect(checkInit({ ...fenced, tools: ["Bash", "Read", "mcp__openshrimp__list"] })).toEqual([
      "tools that are not the hub's: Bash, Read",
    ]);
    expect(
      checkInit({
        ...fenced,
        tools: ["mcp__openshrimp__list", "mcp__claude_ai_Gmail__send_message"],
        mcp_servers: [{ name: "openshrimp" }, { name: "claude.ai Gmail" }],
      }),
    ).toEqual([
      "tools that are not the hub's: mcp__claude_ai_Gmail__send_message",
      "MCP servers that are not the hub's: claude.ai Gmail",
    ]);
    expect(checkInit({ ...fenced, plugins: [{ name: "openshrimp", path: "/x" }] })).toEqual([
      "plugins loaded: openshrimp (/x)",
    ]);
    expect(checkInit({ ...fenced, permissionMode: "auto" })).toEqual([
      "the permission mode is auto, not default",
    ]);
    expect(checkInit({ ...fenced, tools: undefined })).toEqual([
      "Claude Code did not list its tools",
    ]);
    expect(checkMode([{ id: "mode", currentValue: "auto" }])).toEqual([
      "the permission mode is auto, not default",
    ]);
    expect(checkMode(undefined)).toEqual(["the permission mode is unknown, not default"]);
  });

  test("the fence follows the config: the harness's tools as configured, never another MCP server", () => {
    const withTools = { ...fenced, tools: ["Bash", "WebSearch", "mcp__openshrimp__list"] };
    expect(checkInit(withTools, {}, { tools: "default" })).toEqual([]);
    expect(checkInit(withTools, {}, { tools: ["WebSearch"] })).toEqual([
      "tools that are not the hub's or configured: Bash",
    ]);
    expect(
      checkInit({ ...withTools, tools: ["Bash", "mcp__plugin_x__y"] }, {}, { tools: "default" }),
    ).toEqual(["tools that are not the hub's or configured: mcp__plugin_x__y"]);
    // No MCP server at all (the cheap role): not even the hub's.
    expect(checkInit({ ...fenced, tools: [], mcp_servers: [] }, {}, { hubServer: false })).toEqual(
      [],
    );
    expect(checkInit(fenced, {}, { hubServer: false })).toEqual([
      "tools that are not allowed: mcp__openshrimp__list",
      "MCP servers that are not the hub's: openshrimp",
    ]);
  });

  test("Claude Code's own built-in plugins pass; the user's and the account's do not", () => {
    const where = { claudeDir: "/home/u/.claude", cwd: "/data/brain/assistant" };
    const plugins = [
      { name: "cc-plugin-agents-md", path: "/$bunfs/root/plugins/agents-md" },
      { name: "cc-plugin-verbs" },
      { name: "openshrimp", path: "/home/u/.claude/plugins/cache/openshrimp/openshrimp" },
      { name: "cc-plugin-fake", path: "/home/u/.claude/plugins/synced/abc/cc-plugin-fake" },
      { name: "cc-plugin-here", path: "/data/brain/assistant/.claude/plugins/x" },
    ];
    expect(sortPlugins(plugins, where)).toEqual({
      own: ["cc-plugin-agents-md", "cc-plugin-verbs"],
      foreign: [
        "openshrimp (/home/u/.claude/plugins/cache/openshrimp/openshrimp)",
        "cc-plugin-fake (/home/u/.claude/plugins/synced/abc/cc-plugin-fake)",
        "cc-plugin-here (/data/brain/assistant/.claude/plugins/x)",
      ],
    });
    expect(checkInit({ ...fenced, plugins: plugins.slice(0, 2) }, where)).toEqual([]);
    expect(checkInit({ ...fenced, plugins }, where)).toHaveLength(1);
    expect(claudeDir({ HOME: "/home/u" })).toBe("/home/u/.claude");
    expect(claudeDir({ HOME: "/home/u", CLAUDE_CONFIG_DIR: "/c" })).toBe("/c");
  });

  test("the environment: a parent session's markers and the hub's own variables go, keys stay", () => {
    expect(
      adapterEnv({
        PATH: "/bin",
        HOME: "/home/x",
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "cli",
        CLAUDE_CODE_EXECUTABLE: "/usr/bin/claude",
        CLAUDE_CONFIG_DIR: "/home/x/.claude",
        ANTHROPIC_API_KEY: "sk",
        MCP_TIMEOUT: "1",
        OPENSHRIMP_PORT: "7970",
        // The adapter's own log would hold the session's options, the brain's token among them.
        CLAUDE_AGENT_LOGS: "/tmp/agent-logs",
        CLAUDE_AGENT_ACP_PROTOCOL: "v2",
        UNSET: undefined,
      }),
    ).toEqual({
      PATH: "/bin",
      HOME: "/home/x",
      CLAUDE_CONFIG_DIR: "/home/x/.claude",
      ANTHROPIC_API_KEY: "sk",
    });
  });

  test("the adapter is the pinned one", () => {
    expect(existsSync(adapterEntry())).toBe(true);
    const pinned = pkg.dependencies["@agentclientprotocol/claude-agent-acp"];
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/); // exact, never a range
    expect(adapterVersion()).toBe(pinned);
    expect(pkg.dependencies["@agentclientprotocol/sdk"]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
