import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { BrainRole } from "./brain.ts";

/**
 * The roles config: which provider and model plays each role (ADR 0012), in
 * `<config dir>/brain.json`, until the phone app has a settings page. Written by hand; the hub
 * only reads it, at start. No file (or no role in it) means no brain for that role: the hub
 * runs as before and says so in its status.
 *
 *   {
 *     "assistant": { "acp": { "agent": "claude-code", "model": "sonnet" } },
 *     "cheap": { "api": { "baseUrl": "http://127.0.0.1:11434/v1", "model": "qwen3:4b" } }
 *   }
 *
 * **No keys in it** (ADR 0013): a field that looks like a key, a token or an environment is
 * refused, and so is any unknown field. A Claude Code brain uses `ANTHROPIC_API_KEY` from the
 * hub's environment when it is set, and otherwise the login Claude Code already has on this
 * computer; the hub never reads, copies or stores either.
 */

export const ROLES_FILE = "brain.json";

/** ACP agents the hub knows how to fence (lean options and the check, `claude-code.ts`). */
export const ACP_AGENTS = ["claude-code"] as const;

const Model = z.string().trim().min(1).max(100);

const AcpProvider = z.strictObject({
  /** Which agent: only Claude Code for now (others need their own fence). */
  agent: z.enum(ACP_AGENTS),
  /** The model alias or id the agent understands (`sonnet`, `haiku`, …); default: the agent's. */
  model: Model.optional(),
});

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

const RolesFile = z.strictObject({
  assistant: Provider.optional(),
  cheap: Provider.optional(),
});
export type Roles = Partial<Record<BrainRole, ProviderConfig>>;

export type LoadedRoles =
  | { ok: true; file: string; exists: boolean; roles: Roles }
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
      error: `${ROLES_FILE}: keys never go in this file (${secrets.join(", ")}); a Claude Code brain takes ANTHROPIC_API_KEY from the hub's environment`,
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
  return { ok: true, file, exists: true, roles: r.data };
}

/** One line for the log and the status: `claude-code (sonnet)`, `api qwen3:4b at http://…`. */
export function describeProvider(p: ProviderConfig): string {
  if ("acp" in p) return `${p.acp.agent}${p.acp.model ? ` (${p.acp.model})` : ""}`;
  return `api ${p.api.model} at ${p.api.baseUrl}`;
}
