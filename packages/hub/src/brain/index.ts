import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Log } from "../hub.ts";
import { AcpBrain } from "./acp.ts";
import { ApiBrain } from "./api.ts";
import { BRAIN_ROLES, type Brain, type BrainRole, type BrainStatus } from "./brain.ts";
import { CHEAP_INSTRUCTIONS } from "./cheap.ts";
import { HARNESS_RUNS, RUNS_WITHOUT_ASKING } from "./policy.ts";
import {
  denyFor,
  describeProvider,
  loadRoles,
  modelFor,
  toolsFor,
  type AcpProviderConfig,
  type LoadedRoles,
  type ProviderConfig,
  type ToolsConfig,
} from "./roles.ts";

export * from "./brain.ts";
export { HANDOVER_FILE, readHandover } from "./log.ts";
export { AcpBrain } from "./acp.ts";
export { ApiBrain } from "./api.ts";
export { FakeBrain, type FakeStep, type FakeTurn } from "./fake.ts";
export {
  DEFAULT_DENY,
  loadRoles,
  parseRoles,
  ROLES_FILE,
  type ProviderConfig,
  type Roles,
} from "./roles.ts";
export { approvalQuestion } from "../question.ts";
export { HARNESS_POLICY, policyFor, RUNS_WITHOUT_ASKING, TOOL_POLICY } from "./policy.ts";
export { CHEAP_INSTRUCTIONS, complete, compress, type CheapResult } from "./cheap.ts";
export { BrainLog, formatEntry, readBrainLog } from "./log.ts";

/** The owner of the widgets the brain makes over MCP (not `token:<name>`: no user token can take it). */
export const BRAIN_OWNER = "brain";

const INSTRUCTIONS = readFileSync(new URL("./instructions.md", import.meta.url), "utf8").trim();

/**
 * The instructions every assistant session starts with (they replace the harness's own): the
 * shrimp's persona for the overlay, in one file (`instructions.md`), with one line that says
 * which tools of its own the brain has. Small: every token of it is in every session.
 */
export function assistantInstructions(tools: ToolsConfig = "default"): string {
  const line =
    tools === "none"
      ? "You have no shell, files or web."
      : "Your own tools are yours to use (look things up on the web when asked); a command or a file outside your folder asks the user first.";
  return INSTRUCTIONS.replace("{{tools}}", line);
}

/** The assistant's instructions with the harness's tools on (the default). */
export const ASSISTANT_INSTRUCTIONS = assistantInstructions("default");

/**
 * Hub tools the assistant calls without asking (the table in policy.ts). Running apps' own
 * actions run too, but their names change, so the talk flow answers those approvals itself.
 */
export const ASSISTANT_AUTO_ALLOW = RUNS_WITHOUT_ASKING;

/** The brain's folder for a role (its working directory): `<data dir>/brain/<role>/`. */
export const brainFolder = (dataDir: string, role: BrainRole) => join(dataDir, "brain", role);

/**
 * The ACP brain for a role, as `brain.json` configures it:
 * - **assistant:** our instructions, the hub's MCP server, the harness's tools as configured
 *   (default: all), one persistent session kept and resumed;
 * - **cheap:** a short instruction, no MCP server, no tools, a small model (`haiku`), a fresh
 *   session for every job (not kept).
 */
export function makeAcpBrain(
  role: BrainRole,
  acp: AcpProviderConfig,
  o: { dataDir: string; mcp?: () => { url: string; token: string }; log?: Log },
): AcpBrain {
  const tools = toolsFor(role, acp);
  const common = { dir: join(o.dataDir, "brain"), role, model: modelFor(role, acp), log: o.log };
  if (role === "cheap")
    return new AcpBrain({
      ...common,
      instructions: CHEAP_INSTRUCTIONS,
      mcp: null,
      tools: "none",
      keepSession: false,
      sessionPerTurn: true,
    });
  if (!o.mcp) throw new Error("the assistant needs the hub's MCP server");
  return new AcpBrain({
    ...common,
    instructions: assistantInstructions(tools),
    mcp: o.mcp,
    tools,
    allowedTools: ASSISTANT_AUTO_ALLOW,
    harnessAllowed: HARNESS_RUNS,
    deny: denyFor(acp),
  });
}

export interface BrainsOptions {
  configDir: string;
  /** The hub's data dir; without one there is no brain (nowhere to keep its session). */
  dataDir: string | null;
  /** The hub's MCP endpoint, read when a session opens (the port is known after listening). */
  mcpUrl: () => string;
  log?: Log;
  /** Tests: make the brain for a role instead of the real provider. */
  make?: (role: BrainRole, config: ProviderConfig, token: string) => Brain;
}

/**
 * The hub's brains, one per configured role (`brain.json` in the config dir, roles.ts).
 * Nothing starts here: a brain starts on its first `send`.
 *
 * **The brain's token:** the hub mints one bearer token for its own brains at start, keeps it in
 * memory only and hands it to the brain's session with the MCP server's address. It never goes
 * in `tokens.json` (so `token list` shows only the user's tokens and `token revoke` cannot
 * reach it), it has the compose grant, its widgets belong to `brain`, and a restart replaces it
 * (the resumed session gets the new one). See docs/agents/hub.md.
 */
export class Brains {
  roles: LoadedRoles;
  private readonly brains = new Map<BrainRole, Brain>();
  private readonly token = `osh_brain_${randomBytes(32).toString("base64url")}`;
  private readonly tokenHash = hash(this.token);
  private readonly reasons = new Map<BrainRole, string>();

  constructor(private readonly opts: BrainsOptions) {
    const log = opts.log ?? (() => {});
    this.roles = loadRoles(opts.configDir);
    if (!this.roles.ok) {
      log(`brain: off: ${this.roles.error}`);
      for (const r of BRAIN_ROLES) this.reasons.set(r, this.roles.error);
      return;
    }
    if (this.roles.ignored)
      log(
        `brain: ${this.roles.file}: ignored the fields this hub does not know: ${Object.keys(this.roles.ignored).join(", ")}`,
      );
    for (const role of BRAIN_ROLES) {
      const config = this.roles.roles[role];
      if (!config) {
        this.reasons.set(role, `not configured (${this.roles.file})`);
        continue;
      }
      if (!opts.dataDir) {
        this.reasons.set(role, "needs a data dir");
        continue;
      }
      this.brains.set(role, this.make(role, config, opts.dataDir));
      log(`brain: ${role} is ${describeProvider(config, role)}; it starts on first use`);
    }
  }

  private make(role: BrainRole, config: ProviderConfig, dataDir: string): Brain {
    const opts = this.opts;
    return opts.make
      ? opts.make(role, config, this.token)
      : "api" in config
        ? new ApiBrain(config.api)
        : makeAcpBrain(role, config.acp, {
            dataDir,
            mcp: () => ({ url: opts.mcpUrl(), token: this.token }),
            log: opts.log ?? (() => {}),
          });
  }

  /**
   * A role's provider changed (the owner's phone, ADR 0014; `brain.json` is written by the
   * caller): the role's brain is stopped and a new one made, which starts on first use. Refused
   * while that brain works (a turn would be cut off): `busy`.
   */
  async reconfigure(role: BrainRole, config: ProviderConfig): Promise<"done" | "busy" | "no-data"> {
    if (!this.opts.dataDir) return "no-data";
    const old = this.brains.get(role);
    const state = old?.status().state;
    if (state === "busy" || state === "starting") return "busy";
    await old?.stop().catch(() => {});
    this.brains.set(role, this.make(role, config, this.opts.dataDir));
    this.reasons.delete(role);
    if (this.roles.ok)
      this.roles = { ...this.roles, exists: true, roles: { ...this.roles.roles, [role]: config } };
    this.opts.log?.(
      `brain: ${role} is now ${describeProvider(config, role)}; it starts on first use`,
    );
    return "done";
  }

  /**
   * The headline settings in `brain.json` changed (the owner's phone, #213; the caller wrote the
   * file): the running hub takes them at once, since its headlines read `roles` at each job. A
   * hub that started with a broken file keeps its brains off: they apply at its next start.
   */
  headlinesChanged(file: Extract<LoadedRoles, { ok: true }>): "now" | "restart" {
    if (!this.roles.ok) return "restart";
    const { agentHeadlineSource: _s, agentHeadlineStyle: _t, ...rest } = this.roles;
    this.roles = {
      ...rest,
      exists: true,
      ...(file.agentHeadlineSource !== undefined
        ? { agentHeadlineSource: file.agentHeadlineSource }
        : {}),
      ...(file.agentHeadlineStyle !== undefined
        ? { agentHeadlineStyle: file.agentHeadlineStyle }
        : {}),
    };
    return "now";
  }

  /** The brain for a role, or null when the role has none. */
  get(role: BrainRole): Brain | null {
    return this.brains.get(role) ?? null;
  }

  /** Each role's status; `off` with the reason when it has no brain. */
  status(): Record<BrainRole, BrainStatus> {
    const out = {} as Record<BrainRole, BrainStatus>;
    for (const role of BRAIN_ROLES) {
      const b = this.brains.get(role);
      out[role] = b
        ? b.status()
        : { state: "off", provider: "none", detail: this.reasons.get(role) ?? "not configured" };
    }
    return out;
  }

  /** One line for the start banner: each role's provider, or why there is none. */
  summary(): string {
    if (!this.roles.ok) return `off: ${this.roles.error}`;
    if (!this.roles.exists) return `off (no ${this.roles.file})`;
    return BRAIN_ROLES.map((role) => {
      const c = this.roles.ok ? this.roles.roles[role] : undefined;
      const b = this.brains.get(role);
      if (!c || !b) return `${role} off`;
      const st = b.status();
      return `${role} ${describeProvider(c, role)}${st.state === "failed" ? ` (${st.detail})` : ""}`;
    }).join(", ");
  }

  /** Whether a bearer token is the brain's (constant time). */
  isBrainToken(token: string): boolean {
    return timingSafeEqual(hash(token), this.tokenHash);
  }

  async stop(): Promise<void> {
    await Promise.all([...this.brains.values()].map((b) => b.stop().catch(() => {})));
  }
}

const hash = (s: string) => createHash("sha256").update(s).digest();
