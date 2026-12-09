import { createRequire } from "node:module";
import type { NewSessionRequest } from "@agentclientprotocol/sdk";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";

/**
 * Claude Code as an ACP brain: the adapter `@agentclientprotocol/claude-agent-acp` (pinned
 * exactly in package.json; it bundles the Claude Code CLI through the Claude Agent SDK), the
 * lean and fenced session options, and the check that the session really is fenced.
 *
 * Each default below was found wrong in spike #93 or in this task's smoke test: the adapter's
 * permission mode is `auto` (a classifier approves tool calls), the account's claude.ai
 * connectors join every session, the user's settings, plugins and hooks load (the user's
 * OpenShrimp plugin would report the brain to the hub as a watched agent), the plugins and
 * skills the account syncs from claude.ai load even without the user's settings, and every
 * built-in tool (a shell, files) is on.
 */

export const PROVIDER = "claude-code";

/** The MCP server's name in the brain's session: the brain sees `mcp__openshrimp__<tool>`. */
export const MCP_SERVER = "openshrimp";
export const toolName = (tool: string) => `mcp__${MCP_SERVER}__${tool}`;

/** The adapter's entry point, from the pinned package (`bun <it>` speaks ACP on stdio). */
export function adapterEntry(): string {
  const require = createRequire(import.meta.url);
  const pkg = require.resolve("@agentclientprotocol/claude-agent-acp/package.json");
  return join(dirname(pkg), "dist", "index.js");
}

/** The pinned adapter's version (for the log and the session record). */
export function adapterVersion(): string {
  const require = createRequire(import.meta.url);
  return (require("@agentclientprotocol/claude-agent-acp/package.json") as { version: string })
    .version;
}

/**
 * The environment the adapter runs in: the hub's, minus what marks a parent Claude Code session
 * (the hub may be started from one), points Claude Code at another binary or speaks for MCP, and
 * minus the hub's own variables. `ANTHROPIC_*` (an API key, a base URL) and `CLAUDE_CONFIG_DIR`
 * pass through untouched: the hub never reads them, Claude Code does.
 */
export function adapterEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (k === "CLAUDECODE" || /^(CLAUDE_CODE_|MCP_|AI_AGENT|OPENSHRIMP_)/.test(k)) continue;
    out[k] = v;
  }
  return out;
}

export interface SessionOptions {
  /** The session's working directory: its own folder under the hub's data dir. */
  cwd: string;
  /** Our instructions; they replace Claude Code's own system prompt. */
  instructions: string;
  /** The hub's MCP endpoint and the brain's bearer token. */
  mcp: { url: string; token: string };
  /** The model alias or id; default: the account's. */
  model?: string;
  /** Hub tools (plain names, `list`) that run without asking; every other tool asks the hub. */
  allowedTools?: readonly string[];
}

/**
 * `session/new` and `session/resume` params for a lean, fenced session. The mode is set to
 * `default` separately (`session/set_config_option`), and both are checked afterwards.
 */
export function sessionParams(o: SessionOptions): NewSessionRequest {
  return {
    cwd: o.cwd,
    mcpServers: [
      {
        type: "http" as const,
        name: MCP_SERVER,
        url: o.mcp.url,
        headers: [{ name: "Authorization", value: `Bearer ${o.mcp.token}` }],
      },
    ],
    systemPrompt: {
      mode: "override" as const,
      content: [{ type: "text" as const, text: o.instructions }],
    },
    _meta: {
      claudeCode: {
        options: {
          // None of the user's settings: no plugins, hooks, CLAUDE.md, permission rules.
          settingSources: [],
          plugins: [],
          // Only our MCP server: no claude.ai connectors (the account's mail, docs, …), no
          // .mcp.json. And none of the plugins and skills the account syncs from claude.ai: they
          // load even without the user's settings (found by the first smoke test). These
          // settings apply to this session only (`--settings`); the user's files stay as they are.
          strictMcpConfig: true,
          settings: {
            disableClaudeAiConnectors: true,
            syncClaudeAiPlugins: false,
            syncClaudeAiSkills: false,
          },
          skills: [],
          // No built-in tools at all: no shell, no files, no web.
          tools: [],
          allowedTools: (o.allowedTools ?? []).map(toolName),
          ...(o.model ? { model: o.model } : {}),
        },
        // The SDK's init message names the tools, MCP servers, plugins and mode: the fence check.
        emitRawSDKMessages: [{ type: "system", subtype: "init" }],
      },
    },
  };
}

/** The mode every brain session runs in: each tool call outside `allowedTools` asks. */
export const MODE = "default";

/** The current value of the `mode` config option, from a session response. */
export function currentMode(configOptions: unknown): string | undefined {
  if (!Array.isArray(configOptions)) return undefined;
  const mode = configOptions.find((o) => (o as { id?: unknown })?.id === "mode") as
    | { currentValue?: unknown }
    | undefined;
  return typeof mode?.currentValue === "string" ? mode.currentValue : undefined;
}

/** Problems with the mode after `session/new` or `session/resume` (empty: fenced). */
export function checkMode(configOptions: unknown): string[] {
  const mode = currentMode(configOptions);
  return mode === MODE ? [] : [`the permission mode is ${mode ?? "unknown"}, not ${MODE}`];
}

/** What Claude Code's init message says about the session (the fields the check reads). */
export interface InitMessage {
  type?: string;
  subtype?: string;
  tools?: unknown;
  mcp_servers?: unknown;
  plugins?: unknown;
  permissionMode?: unknown;
  apiKeySource?: unknown;
  model?: unknown;
}

/**
 * The fence check on Claude Code's init message, which it sends at the start of a turn: the
 * tools are only ours, the only MCP server is ours, no plugins but Claude Code's own built-in
 * ones (`sortPlugins`), the mode is `default`. Returns the problems (empty: fenced).
 */
export function checkInit(init: InitMessage, where: PluginPlaces = {}): string[] {
  const problems: string[] = [];
  const tools = Array.isArray(init.tools) ? init.tools.map(String) : null;
  if (!tools) problems.push("Claude Code did not list its tools");
  else {
    const foreign = tools.filter((t) => !t.startsWith(`mcp__${MCP_SERVER}__`));
    if (foreign.length) problems.push(`tools that are not the hub's: ${foreign.join(", ")}`);
  }
  const servers = Array.isArray(init.mcp_servers)
    ? init.mcp_servers.map((s) => String((s as { name?: unknown })?.name))
    : [];
  const otherServers = servers.filter((s) => s !== MCP_SERVER);
  if (otherServers.length)
    problems.push(`MCP servers that are not the hub's: ${otherServers.join(", ")}`);
  const { foreign } = sortPlugins(init.plugins, where);
  if (foreign.length) problems.push(`plugins loaded: ${foreign.join(", ")}`);
  if (init.permissionMode !== MODE)
    problems.push(`the permission mode is ${String(init.permissionMode)}, not ${MODE}`);
  return problems;
}

/** Where the user's own plugins live: Claude Code's config dir, the session's cwd. */
export interface PluginPlaces {
  claudeDir?: string;
  cwd?: string;
}

/** Claude Code's config dir in an environment (`CLAUDE_CONFIG_DIR`, else `~/.claude`). */
export function claudeDir(env: Record<string, string | undefined>): string {
  return env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");
}

const inside = (path: string, dir: string | undefined) =>
  dir !== undefined && (path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep));

/**
 * The plugins in an init message, sorted: Claude Code's **own** (`cc-plugin-*`, built into the
 * pinned binary and loaded whatever the settings say; part of the unmodified Claude Code, like
 * its core) and **foreign** ones (anything else: installed by the user, from a marketplace,
 * synced from the account, or found in the session's folder). A `cc-plugin-*` name whose files
 * are in Claude Code's config dir or the cwd is foreign too: only the name of a built-in one.
 */
export function sortPlugins(
  plugins: unknown,
  where: PluginPlaces = {},
): { own: string[]; foreign: string[] } {
  const own: string[] = [];
  const foreign: string[] = [];
  for (const p of Array.isArray(plugins) ? plugins : []) {
    const name = String((p as { name?: unknown })?.name ?? p);
    const path = String((p as { path?: unknown })?.path ?? "");
    const local = path !== "" && (inside(path, where.claudeDir) || inside(path, where.cwd));
    if (/^cc-plugin-[a-z0-9-]+$/.test(name) && !local) own.push(name);
    else foreign.push(path ? `${name} (${path})` : name);
  }
  return { own, foreign };
}

/** The status of the hub's MCP server in the init message (`connected`, `failed`, …). */
export function hubServerStatus(init: InitMessage): string | undefined {
  if (!Array.isArray(init.mcp_servers)) return undefined;
  const s = init.mcp_servers.find((x) => (x as { name?: unknown })?.name === MCP_SERVER) as
    | { status?: unknown }
    | undefined;
  return typeof s?.status === "string" ? s.status : undefined;
}
