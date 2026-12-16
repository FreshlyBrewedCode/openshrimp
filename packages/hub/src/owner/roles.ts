import { join } from "node:path";
import type { Brains } from "../brain/index.ts";
import { loadRoles, parseRoles, ROLES_FILE, type ProviderConfig } from "../brain/roles.ts";
import { RolesReadOnly, rolesTarget, stageRolesFile } from "../brain/roles-file.ts";
import { headlineSource } from "../headlines.ts";
import { SENDS } from "./headlines.ts";
import { withLock } from "../secrets/document.ts";
import { roleChoices } from "./state.ts";

/**
 * A role's provider and model from the phone (ADR 0014, section 3: "among those set up at the
 * hub"). The phone picks a provider `brain.json` already names for some role, and a model the
 * hub offers for it (an ACP agent's own aliases, or a model `brain.json` names); a new ACP
 * command or a new API address (where your words go) stays at the shell. The hub writes
 * `brain.json` (under its lock, checked with the same rules as at start) and swaps the role's
 * brain, which starts on first use; refused while that brain works.
 */
export type SetRoleResult =
  | { ok: true; provider: string; model: string }
  | {
      ok: false;
      code: "invalid" | "conflict" | "unavailable" | "refused";
      message: string;
      fix: string;
    };

export async function setRole(
  configDir: string,
  brains: Brains,
  role: "assistant" | "cheap",
  provider: string,
  model: string,
  /** The phone's trust (`device trust <name>`): a phone set to off may not send more (#213). */
  who: { name: string; trusted: boolean } = { name: "", trusted: true },
): Promise<SetRoleResult> {
  const loaded = loadRoles(configDir);
  if (!loaded.ok)
    return {
      ok: false,
      code: "unavailable",
      message: loaded.error,
      fix: "The brain's settings at the hub are broken; fix brain.json there.",
    };
  const choice = roleChoices(loaded.roles).find((c) => c.provider === provider);
  if (!choice || !choice.models.includes(model))
    return {
      ok: false,
      code: "invalid",
      message: `${provider} ${model} is not set up at the hub`,
      fix: "Pick one of the providers and models shown; a new one is set up at the hub.",
    };
  // The provider's config as the hub has it (this role's own, else the other role's).
  const own = loaded.roles[role];
  const same = (p: ProviderConfig | undefined) =>
    p !== undefined && ("acp" in p ? p.acp.agent === provider : provider === "api");
  const other = loaded.roles[role === "assistant" ? "cheap" : "assistant"];
  const base = same(own) ? own! : same(other) ? other! : null;
  if (!base)
    return { ok: false, code: "invalid", message: "unknown provider", fix: "Pick one shown." };
  // Another provider for a role whose fence was set at the hub (its own `tools` or `deny`):
  // switching would drop that fence from brain.json for good. That change stays at the shell.
  const fenced = own && "acp" in own && (own.acp.tools !== undefined || own.acp.deny !== undefined);
  if (!same(own) && fenced)
    return {
      ok: false,
      code: "refused",
      message: `the ${role} has its own tools or deny list in brain.json`,
      fix: "This role's tools were set at the hub; change its provider there (brain.json).",
    };
  let next: ProviderConfig;
  if ("acp" in base) {
    // A role keeps its own tools and deny lists; a provider taken from the other role brings
    // only its agent (the cheap role has no tools).
    const keep = same(own) && own && "acp" in own ? own.acp : { agent: base.acp.agent };
    next = { acp: { ...keep, agent: base.acp.agent, model } };
  } else {
    if (!("api" in base)) throw new Error("unreachable");
    next = { api: { ...base.api, model } };
  }
  const file = join(configDir, ROLES_FILE);
  const outcome = await withLock(
    file,
    async (): Promise<
      | { invalid: string }
      | { readOnly: string }
      | { refused: string }
      | { applied: "done" | "busy" | "no-data" }
    > => {
      const fresh = loadRoles(configDir);
      // The file's other settings (`agentHeadlines` and its kin, fields this hub does not know) stay.
      const roles = fresh.ok
        ? {
            ...fresh.ignored,
            ...fresh.roles,
            [role]: next,
            ...(fresh.agentHeadlines !== undefined ? { agentHeadlines: fresh.agentHeadlines } : {}),
            ...(fresh.agentHeadlineSource !== undefined
              ? { agentHeadlineSource: fresh.agentHeadlineSource }
              : {}),
            ...(fresh.agentHeadlineStyle !== undefined
              ? { agentHeadlineStyle: fresh.agentHeadlineStyle }
              : {}),
          }
        : { [role]: next };
      const checked = parseRoles(roles, file);
      if (!checked.ok) return { invalid: checked.error };
      // With no `agentHeadlineSource`, the cheap role's provider decides how much of the prompt
      // goes (an ACP agent: the whole prompt; an API: the first line). A phone set to not trusted
      // may not loosen that by switching the provider (ADR 0014).
      if (
        !who.trusted &&
        role === "cheap" &&
        fresh.ok &&
        checked.ok &&
        fresh.agentHeadlineSource === undefined &&
        SENDS[headlineSource(checked)] > SENDS[headlineSource(fresh)]
      )
        return {
          refused: `This phone is set to not trusted for loosening, and this model would get more of your prompt for headlines (openshrimp device trust ${who.name} on).`,
        };
      // Before the brain is swapped: a file the hub can't write changes nothing. The new file is
      // written first and put in place only once the brain took the change.
      const target = rolesTarget(file);
      if (target.problem) return { readOnly: target.problem };
      let staged: ReturnType<typeof stageRolesFile>;
      try {
        staged = stageRolesFile(file, `${JSON.stringify(roles, null, 2)}\n`);
      } catch (e) {
        if (e instanceof RolesReadOnly) return { readOnly: e.message };
        throw e;
      }
      const old = fresh.ok ? fresh.roles[role] : undefined;
      const applied = await brains.reconfigure(role, next);
      if (applied !== "done") {
        staged.discard();
        return { applied };
      }
      try {
        staged.commit();
      } catch (e) {
        // The file did not follow: the brain goes back to what the file still says.
        if (old) await brains.reconfigure(role, old);
        if (e instanceof RolesReadOnly) return { readOnly: e.message };
        throw e;
      }
      return { applied };
    },
  );
  if ("refused" in outcome)
    return {
      ok: false,
      code: "refused",
      message: "not trusted for loosening",
      fix: outcome.refused,
    };
  if ("readOnly" in outcome)
    return {
      ok: false,
      code: "unavailable",
      message: "brain.json is read-only",
      fix: outcome.readOnly,
    };
  const invalid = "invalid" in outcome ? outcome.invalid : null;
  const applied = "applied" in outcome ? outcome.applied : "done";
  if (invalid) return { ok: false, code: "invalid", message: invalid, fix: "Pick another one." };
  if (applied === "busy")
    return {
      ok: false,
      code: "conflict",
      message: `the ${role} is working`,
      fix: "The brain is busy right now. Try again when it is done.",
    };
  if (applied === "no-data")
    return {
      ok: false,
      code: "unavailable",
      message: "no data dir",
      fix: "This hub runs no brain (it has no data dir).",
    };
  return { ok: true, provider, model };
}
