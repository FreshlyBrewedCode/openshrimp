import { createRequire } from "node:module";
import type { NewSessionRequest } from "@agentclientprotocol/sdk";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import type { ToolsConfig } from "./roles.ts";

/**
 * Claude Code as an ACP brain: the adapter `@agentclientprotocol/claude-agent-acp` (pinned
 * exactly in package.json; it bundles the Claude Code CLI through the Claude Agent SDK), the
 * lean and fenced session options, and the check that the session really is fenced.
 *
 * Each default below was found wrong in spike #93 or in #107's smoke test: the adapter's
 * permission mode is `auto` (a classifier approves tool calls), the account's claude.ai
 * connectors join every session, the user's settings, plugins and hooks load (the user's
 * OpenShrimp plugin would report the brain to the hub as a watched agent), and the plugins and
 * skills the account syncs from claude.ai load even without the user's settings.
 *
 * **The harness's own tools are the user's choice** (`tools` in `brain.json`, ADR 0012): on by
 * default for the assistant, as Claude Code ships them ("if you bring Claude Code we assume you
 * know what you are doing"); off for the cheap role. Claude Code's own permission logic in mode
 * `default` decides what asks; what it asks for reaches the hub as an approval (policy.ts).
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
 * (the hub may be started from one), points Claude Code at another binary or speaks for MCP, the
 * adapter's own switches (`CLAUDE_AGENT_LOGS` would write the session's options, the brain's
 * token among them, to a file outside the hub's dirs), and the hub's own variables. `ANTHROPIC_*` (an API key, a base URL) and `CLAUDE_CONFIG_DIR`
 * pass through untouched: the hub never reads them, Claude Code does.
 */
export function adapterEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (k === "CLAUDECODE" || /^(CLAUDE_CODE_|CLAUDE_AGENT_|MCP_|AI_AGENT|OPENSHRIMP_)/.test(k))
      continue;
    out[k] = v;
  }
  return out;
}

export interface SessionOptions {
  /** The session's working directory: its own folder under the hub's data dir. */
  cwd: string;
  /** Our instructions; they replace Claude Code's own system prompt. */
  instructions: string;
  /** The hub's MCP endpoint and the brain's bearer token; null: no MCP server at all (cheap). */
  mcp: { url: string; token: string } | null;
  /** The model alias or id; default: the account's. */
  model?: string;
  /** The harness's own tools (`brain.json`); default `"none"`. */
  tools?: ToolsConfig;
  /** Hub tools (plain names, `list`) that run without asking; every other tool asks the hub. */
  allowedTools?: readonly string[];
  /** The harness's own tools (its names, `WebSearch`) that run without asking. */
  harnessAllowed?: readonly string[];
  /** The harness's tools the session never gets (`deny` in `brain.json`, `DEFAULT_DENY`). */
  deny?: readonly string[];
  /** false: Claude Code writes no transcript for the session (the cheap role's one-off jobs). */
  persist?: boolean;
}

/** The `tools` option Claude Code gets for a tools config. */
export function sdkTools(
  tools: ToolsConfig = "none",
): string[] | { type: "preset"; preset: "claude_code" } {
  if (tools === "default") return { type: "preset", preset: "claude_code" };
  if (tools === "none") return [];
  return [...tools];
}

/** Whether a tools config gives the session a harness tool by this name. */
export function hasHarnessTool(tools: ToolsConfig = "none", name: string): boolean {
  return tools === "default" || (tools !== "none" && tools.includes(name));
}

/**
 * `session/new` and `session/resume` params for a lean, fenced session. The mode is set to
 * `default` separately (`session/set_config_option`), and both are checked afterwards.
 */
export function sessionParams(o: SessionOptions): NewSessionRequest {
  const tools = o.tools ?? "none";
  return {
    cwd: o.cwd,
    mcpServers: o.mcp
      ? [
          {
            type: "http" as const,
            name: MCP_SERVER,
            url: o.mcp.url,
            headers: [{ name: "Authorization", value: `Bearer ${o.mcp.token}` }],
          },
        ]
      : [],
    systemPrompt: {
      mode: "override" as const,
      content: [{ type: "text" as const, text: o.instructions }],
    },
    _meta: {
      claudeCode: {
        options: {
          // None of the user's settings: no plugins, hooks, CLAUDE.md, permission rules, MCP
          // servers.
          settingSources: [],
          plugins: [],
          // Only our MCP server (or none): no claude.ai connectors (the account's mail, docs, …),
          // no .mcp.json. And none of the plugins and skills the account syncs from claude.ai:
          // they load even without the user's settings (found by the first smoke test). No
          // automatic approval mode can be switched on (bypass, auto). These settings apply to
          // this session only (`--settings`); the user's files stay as they are.
          strictMcpConfig: true,
          settings: {
            disableClaudeAiConnectors: true,
            syncClaudeAiPlugins: false,
            syncClaudeAiSkills: false,
            disableAutoMode: "disable",
            permissions: { disableBypassPermissionsMode: "disable" },
          },
          allowDangerouslySkipPermissions: false,
          skills: [],
          // The harness's own tools as configured: all, none, or a list.
          tools: sdkTools(tools),
          allowedTools: [
            ...(o.mcp ? (o.allowedTools ?? []).map(toolName) : []),
            ...(o.harnessAllowed ?? [])
              .filter((t) => hasHarnessTool(tools, t))
              .filter((t) => !o.deny?.includes(t)),
          ],
          // The tools that act through the user's account or outlive the session: never.
          ...(o.deny?.length ? { disallowedTools: [...o.deny] } : {}),
          ...(o.model ? { model: o.model } : {}),
          ...(o.persist === false ? { persistSession: false } : {}),
        },
        // The SDK's init message names the tools, MCP servers, plugins and mode: the fence
        // check. The session's state (running, idle) marks the turns Claude Code starts itself.
        emitRawSDKMessages: [
          { type: "system", subtype: "init" },
          { type: "system", subtype: "session_state_changed" },
        ],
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

/** What a session was configured with: the fence asserts exactly that. */
export interface FenceConfig {
  /** The harness's own tools (`brain.json`); default `"none"`. */
  tools?: ToolsConfig;
  /** The hub's MCP server is in the session (false: the cheap role, no MCP at all). */
  hubServer?: boolean;
  /** The harness's tools the session must not have (`deny`). */
  deny?: readonly string[];
}

/**
 * The fence check on Claude Code's init message, which it sends at the start of a turn:
 *
 * - **tools:** the hub's (when it has the hub's server) plus the harness's own as configured:
 *   with `"none"` nothing else; with a list only those; with `"default"` any built-in tool, but
 *   never an MCP tool of another server (a connector, a user's or a plugin's server), and never
 *   a denied one (`deny`: those that act through the user's account);
 * - **MCP servers:** the hub's only (or none);
 * - **plugins:** none but Claude Code's own built-in ones (`sortPlugins`);
 * - **the mode:** `default`.
 *
 * Returns the problems (empty: fenced).
 */
export function checkInit(
  init: InitMessage,
  where: PluginPlaces = {},
  config: FenceConfig = {},
): string[] {
  const problems: string[] = [];
  const toolsConfig = config.tools ?? "none";
  const hub = config.hubServer ?? true;
  const tools = Array.isArray(init.tools) ? init.tools.map(String) : null;
  if (!tools) problems.push("Claude Code did not list its tools");
  else {
    const foreign = tools.filter((t) => {
      if (t.startsWith("mcp__")) return !(hub && t.startsWith(`mcp__${MCP_SERVER}__`));
      return !hasHarnessTool(toolsConfig, t);
    });
    if (foreign.length)
      problems.push(
        `tools that are not ${hub ? "the hub's" : "allowed"}${toolsConfig === "none" ? "" : " or configured"}: ${foreign.join(", ")}`,
      );
    const denied = tools.filter((t) => config.deny?.includes(t));
    if (denied.length) problems.push(`denied tools: ${denied.join(", ")}`);
  }
  const servers = Array.isArray(init.mcp_servers)
    ? init.mcp_servers.map((s) => String((s as { name?: unknown })?.name))
    : [];
  const otherServers = servers.filter((s) => !(hub && s === MCP_SERVER));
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
