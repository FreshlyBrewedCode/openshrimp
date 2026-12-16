import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { HEADLINE_SOURCES, HEADLINE_STYLE_MAX, type HeadlineSource } from "@openshrimp/protocol";
import type { BrainRole } from "./brain.ts";

/**
 * The roles config: which provider and model plays each role (ADR 0012), in
 * `<config dir>/brain.json`, until the phone app has a settings page. Written by hand; the hub
 * only reads it, at start. No file (or no role in it) means no brain for that role: the hub
 * runs as before and says so in its status.
 *
 *   {
 *     "assistant": { "acp": { "agent": "claude-code", "model": "sonnet", "tools": "default" } },
 *     "cheap": { "acp": { "agent": "claude-code", "model": "haiku" } }
 *   }
 *
 * `"agentHeadlines": false` (top level) keeps the cheap role from writing the watched agents'
 * headlines (`headlines.ts`; on by default when a cheap role is configured).
 * `"agentHeadlineSource"` says what of the user's prompt the headline comes from (`"prompt"`, the
 * default: the whole prompt, capped, for the job and then dropped; `"first-line"`: only the
 * report's own headline, as before; `"off"`: nothing of the prompt, not even its first line on
 * the screen), and `"agentHeadlineStyle"` adds a few words of the user's own to the job (at most
 * `STYLE_MAX` characters; the job's fixed rules still hold).
 *
 * Per ACP role, `tools` says which of the harness's own tools the session gets: `"default"`
 * (all of them, as the harness ships them; the assistant's default), `"none"` (only the hub's
 * tools; the cheap role's only choice) or a list of the harness's tool names (`["WebSearch",
 * "WebFetch"]`). Always off, whatever this says: the account's connectors, the user's settings,
 * plugins, hooks and MCP servers, and the automatic approval modes (claude-code.ts). `deny`
 * lists the harness's tools the role never gets (default `DEFAULT_DENY`: those that act through
 * the user's account or outlive the session).
 *
 * **No keys in it** (ADR 0013): a field that looks like a key, a token or an environment is
 * refused, and so is any unknown field inside a role; an unknown top-level field is ignored with
 * a line in the log (a newer hub's setting), since #188's review (older hubs refused it). **The login belongs to the harness** (ADR 0012): a Claude
 * Code brain runs on whatever Claude Code on this computer is signed in with (or an
 * `ANTHROPIC_API_KEY` in the hub's environment, which Claude Code reads itself); the hub never
 * reads, copies, stores or asks for either.
 */

export const ROLES_FILE = "brain.json";

/** ACP agents the hub knows how to fence (lean options and the check, `claude-code.ts`). */
export const ACP_AGENTS = ["claude-code"] as const;

const Model = z.string().trim().min(1).max(100);

/** A harness's own tool, by the name it gives it (Claude Code: `WebSearch`, `Bash`, …). */
const HarnessTool = z
  .string()
  .regex(/^[A-Z][A-Za-z0-9]{1,40}$/, "a tool name of the harness, e.g. WebSearch");

/** Which of the harness's own tools a session gets (the hub's tools come on top, by role). */
export const ToolsConfig = z.union([
  z.literal("default"),
  z.literal("none"),
  z.array(HarnessTool).max(40),
]);
export type ToolsConfig = z.infer<typeof ToolsConfig>;

const AcpProvider = z.strictObject({
  /** Which agent: only Claude Code for now (others need their own fence). */
  agent: z.enum(ACP_AGENTS),
  /**
   * The model alias or id the agent understands (`sonnet`, `haiku`, …); default: the agent's
   * for the assistant, `haiku` for the cheap role (`DEFAULT_CHEAP_MODEL`).
   */
  model: Model.optional(),
  /** The harness's own tools (above); default: `"default"` for the assistant, `"none"` for cheap. */
  tools: ToolsConfig.optional(),
  /**
   * The harness's tools this role never gets, whatever `tools` says (`DEFAULT_DENY`: the ones
   * that act through the user's account or outlive the session). A list here replaces the
   * default; `[]` denies nothing.
   */
  deny: z.array(HarnessTool).max(60).optional(),
});
export type AcpProviderConfig = z.infer<typeof AcpProvider>;

/**
 * The harness's tools a role never gets by default (Claude Code's names): the ones that **act
 * through the user's account** or **outlive the session**, which the fence keeps out like the
 * account's connectors (ADR 0012), and **subagents**. Not web search or fetch, files, the shell
 * or the harness's own scheduling inside the session (`CronCreate`, `ScheduleWakeup`): those
 * stay the user's choice through `tools`.
 *
 * - `RemoteTrigger`: cloud routines on the account, which run after the session is gone;
 * - `PushNotification`: a push to the user's phone and computers through the account;
 * - `SendToProject`, `SendToProjectContext`: write into the account's claude.ai projects;
 * - `Artifact`, `ArtifactComments`, `ArtifactData`, `DesignSync`: publish and change pages and
 *   designs on claude.ai;
 * - `ListAgents`, `SendMessage`: reach the account's other Claude sessions (the user's own
 *   coding sessions on this machine, cloud and Remote Control ones);
 * - `Agent` (and its older name `Task`): subagents. A desk assistant has no use for them, and
 *   they are slow: in the first spoken playtest a weather lookup ran a fetch and then a
 *   subagent for the same address and took 21 s (#100).
 *
 * `deny` in `brain.json` replaces this list (`[]`: none).
 */
export const DEFAULT_DENY: readonly string[] = [
  "RemoteTrigger",
  "PushNotification",
  "SendToProject",
  "SendToProjectContext",
  "Artifact",
  "ArtifactComments",
  "ArtifactData",
  "DesignSync",
  "ListAgents",
  "SendMessage",
  "Agent",
  "Task",
];

/** A role's denied harness tools: what `brain.json` says, else `DEFAULT_DENY`. */
export function denyFor(acp: AcpProviderConfig): readonly string[] {
  return acp.deny ?? DEFAULT_DENY;
}

/** The cheap role's model when `brain.json` names none: small and quick. */
export const DEFAULT_CHEAP_MODEL = "haiku";

/** A role's tools: what `brain.json` says, else the role's default. */
export function toolsFor(role: BrainRole, acp: AcpProviderConfig): ToolsConfig {
  return acp.tools ?? (role === "assistant" ? "default" : "none");
}

/** A role's model: what `brain.json` says, else the role's default (none: the agent's own). */
export function modelFor(role: BrainRole, acp: AcpProviderConfig): string | undefined {
  return acp.model ?? (role === "cheap" ? DEFAULT_CHEAP_MODEL : undefined);
}

const ApiProvider = z.strictObject({
  /** Any OpenAI-compatible address, a local model server included. */
  baseUrl: z.url({ protocol: /^https?$/ }),
  model: Model,
});

/** A role's provider: exactly one of `acp` and `api`. */
const Provider = z
  .strictObject({ acp: AcpProvider.optional(), api: ApiProvider.optional() })
  .refine((p) => (p.acp === undefined) !== (p.api === undefined), "give one of acp or api")
  .transform((p): ProviderConfig => (p.acp ? { acp: p.acp } : { api: p.api! }));
export type ProviderConfig =
  | { acp: z.infer<typeof AcpProvider> }
  | { api: z.infer<typeof ApiProvider> };

/** The top-level fields this hub knows; others are ignored (with one log line), see `parseRoles`. */
const KNOWN_FIELDS = [
  "assistant",
  "cheap",
  "agentHeadlines",
  "agentHeadlineSource",
  "agentHeadlineStyle",
];

/**
 * What of the user's prompt an agent's headline is written from (`headlines.ts`), and the most
 * characters of `agentHeadlineStyle` (a few sentences, never a second job): the protocol's, so
 * the phone (#213) and this file keep the same limits.
 */
export { HEADLINE_SOURCES, type HeadlineSource };
export const STYLE_MAX = HEADLINE_STYLE_MAX;

const RolesFile = z
  .object({
    assistant: Provider.optional(),
    cheap: Provider.optional(),
    /**
     * Short headlines for the watched agents from the cheap role (#185, `headlines.ts`): on
     * whenever a cheap role is configured; `false` switches them off (the reports' own text shows).
     */
    agentHeadlines: z.boolean().optional(),
    /**
     * What the headline is written from: `"prompt"` (default), `"first-line"` or `"off"`
     * (`headlines.ts`, `HeadlineSource`).
     */
    agentHeadlineSource: z.enum(HEADLINE_SOURCES).optional(),
    /** Extra words for the headline job, appended to its fixed rules (`headlineJob`). */
    agentHeadlineStyle: z.string().max(STYLE_MAX).optional(),
  })
  .superRefine((r, ctx) => {
    // The cheap role does one-off text jobs: no tools at all, not even the hub's.
    const tools = r.cheap && "acp" in r.cheap ? r.cheap.acp.tools : undefined;
    if (tools !== undefined && tools !== "none")
      ctx.addIssue({
        code: "custom",
        path: ["cheap", "acp", "tools"],
        message: 'the cheap role has no tools: leave it out or say "none"',
      });
  });
export type Roles = Partial<Record<BrainRole, ProviderConfig>>;

export type LoadedRoles =
  | {
      ok: true;
      file: string;
      exists: boolean;
      roles: Roles;
      /** `agentHeadlines` as the file says it (absent: on). */
      agentHeadlines?: boolean;
      /** `agentHeadlineSource` as the file says it (absent: `"prompt"`). */
      agentHeadlineSource?: HeadlineSource;
      /** `agentHeadlineStyle` as the file says it (absent: none). */
      agentHeadlineStyle?: string;
      /**
       * Top-level fields this hub does not know (a newer hub's settings): ignored, named here
       * for one log line, and kept with their values when the hub rewrites the file.
       */
      ignored?: Record<string, unknown>;
    }
  | { ok: false; file: string; error: string };

/** Field names that would hold a secret. Refused with a message that says where keys go. */
const SECRET_FIELD = /key|token|secret|password|env|auth|credential/i;

function secretFields(v: unknown, path: string[] = []): string[] {
  if (!v || typeof v !== "object") return [];
  return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => [
    ...(SECRET_FIELD.test(k) ? [[...path, k].join(".")] : []),
    ...secretFields(x, [...path, k]),
  ]);
}

/** Read the roles config from the config dir. Never throws: a bad file is `ok: false`. */
export function loadRoles(configDir: string): LoadedRoles {
  const file = join(configDir, ROLES_FILE);
  if (!existsSync(file)) return { ok: true, file, exists: false, roles: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return { ok: false, file, error: `${ROLES_FILE} is not JSON: ${(e as Error).message}` };
  }
  return parseRoles(raw, file);
}

export function parseRoles(raw: unknown, file = ROLES_FILE): LoadedRoles {
  const secrets = secretFields(raw);
  if (secrets.length)
    return {
      ok: false,
      file,
      error: `${ROLES_FILE}: keys never go in this file (${secrets.join(", ")}); the login belongs to the harness (sign in to Claude Code on this computer)`,
    };
  const r = RolesFile.safeParse(raw);
  if (!r.success)
    return {
      ok: false,
      file,
      error: `${ROLES_FILE}: ${r.error.issues
        .map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`)
        .join("; ")}`,
    };
  const { agentHeadlines, agentHeadlineSource, agentHeadlineStyle, assistant, cheap } = r.data;
  // Unknown top-level fields are ignored (since #188's review): a file written for a newer hub
  // keeps its roles working here. Hubs before that refused them, and so turned the brain off.
  const ignored = Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(([k]) => !KNOWN_FIELDS.includes(k)),
  );
  return {
    ok: true,
    file,
    exists: true,
    roles: { ...(assistant ? { assistant } : {}), ...(cheap ? { cheap } : {}) },
    ...(agentHeadlines !== undefined ? { agentHeadlines } : {}),
    ...(agentHeadlineSource !== undefined ? { agentHeadlineSource } : {}),
    ...(agentHeadlineStyle !== undefined ? { agentHeadlineStyle } : {}),
    ...(Object.keys(ignored).length ? { ignored } : {}),
  };
}

/**
 * One line for the log and the status: `claude-code (sonnet)`, `claude-code (haiku, tools
 * none)`, `api qwen3:4b at http://…`. With a role, its defaults are filled in.
 */
export function describeProvider(p: ProviderConfig, role?: BrainRole): string {
  if ("acp" in p) {
    const model = role ? modelFor(role, p.acp) : p.acp.model;
    const tools = role ? toolsFor(role, p.acp) : p.acp.tools;
    const parts = [
      ...(model ? [model] : []),
      ...(tools === undefined || tools === "default"
        ? []
        : [`tools ${tools === "none" ? "none" : tools.join(" ") || "none"}`]),
      ...(p.acp.deny ? [`deny ${p.acp.deny.join(" ") || "none"}`] : []),
    ];
    return `${p.acp.agent}${parts.length ? ` (${parts.join(", ")})` : ""}`;
  }
  return `api ${p.api.model} at ${p.api.baseUrl}`;
}
