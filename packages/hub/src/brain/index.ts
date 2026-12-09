import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Log } from "../hub.ts";
import { AcpBrain } from "./acp.ts";
import { ApiBrain } from "./api.ts";
import { BRAIN_ROLES, type Brain, type BrainRole, type BrainStatus } from "./brain.ts";
import { RUNS_WITHOUT_ASKING } from "./policy.ts";
import { describeProvider, loadRoles, type LoadedRoles, type ProviderConfig } from "./roles.ts";

export * from "./brain.ts";
export { AcpBrain } from "./acp.ts";
export { ApiBrain } from "./api.ts";
export { FakeBrain, type FakeStep, type FakeTurn } from "./fake.ts";
export { loadRoles, parseRoles, ROLES_FILE, type ProviderConfig, type Roles } from "./roles.ts";
export { approvalQuestion, policyFor, RUNS_WITHOUT_ASKING, TOOL_POLICY } from "./policy.ts";
export { BrainLog, formatEntry, readBrainLog } from "./log.ts";

/** The owner of the widgets the brain makes over MCP (not `token:<name>`: no user token can take it). */
export const BRAIN_OWNER = "brain";

/**
 * The instructions every assistant session starts with (they replace the harness's own): the
 * shrimp's persona for the overlay, in one file (`instructions.md`). Small: every token of it
 * is in every session.
 */
export const ASSISTANT_INSTRUCTIONS = readFileSync(
  new URL("./instructions.md", import.meta.url),
  "utf8",
).trim();

/**
 * Hub tools the assistant calls without asking (the table in policy.ts). Running apps' own
 * actions run too, but their names change, so the talk flow answers those approvals itself.
 */
export const ASSISTANT_AUTO_ALLOW = RUNS_WITHOUT_ASKING;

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
  readonly roles: LoadedRoles;
  private readonly brains = new Map<BrainRole, Brain>();
  private readonly token = `osh_brain_${randomBytes(32).toString("base64url")}`;
  private readonly tokenHash = hash(this.token);
  private readonly reasons = new Map<BrainRole, string>();

  constructor(opts: BrainsOptions) {
    const log = opts.log ?? (() => {});
    this.roles = loadRoles(opts.configDir);
    if (!this.roles.ok) {
      log(`brain: off: ${this.roles.error}`);
      for (const r of BRAIN_ROLES) this.reasons.set(r, this.roles.error);
      return;
    }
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
      const brain = opts.make
        ? opts.make(role, config, this.token)
        : "api" in config
          ? new ApiBrain(config.api)
          : new AcpBrain({
              dir: join(opts.dataDir, "brain"),
              role,
              instructions: ASSISTANT_INSTRUCTIONS,
              mcp: () => ({ url: opts.mcpUrl(), token: this.token }),
              model: config.acp.model,
              allowedTools: role === "assistant" ? ASSISTANT_AUTO_ALLOW : [],
              log,
            });
      this.brains.set(role, brain);
      log(`brain: ${role} is ${describeProvider(config)}; it starts on first use`);
    }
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
      return `${role} ${describeProvider(c)}${st.state === "failed" ? ` (${st.detail})` : ""}`;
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
