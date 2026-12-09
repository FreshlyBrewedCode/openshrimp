import { mkdirSync } from "node:fs";
import { join } from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import type { Subprocess } from "bun";
import type { Log } from "../hub.ts";
import { DocStore } from "../store.ts";
import {
  Approvals,
  endedTurn,
  TurnStream,
  type Brain,
  type BrainEvent,
  type BrainState,
  type BrainStatus,
  type StopReason,
  type ToolStatus,
} from "./brain.ts";
import {
  adapterEntry,
  adapterEnv,
  adapterVersion,
  checkInit,
  checkMode,
  claudeDir,
  sortPlugins,
  hubServerStatus,
  MODE,
  PROVIDER,
  sessionParams,
  type InitMessage,
} from "./claude-code.ts";
import { killTree, processTree } from "./process-tree.ts";

/**
 * The ACP assistant: Claude Code through its ACP adapter, as a long-lived child process with
 * **one persistent session** (ADR 0012).
 *
 * - **Starts on first use** (`send`), stops on `stop()` (the hub's shutdown) by PID, with its
 *   children. If the process dies, the next `send` starts it again and resumes the session.
 * - **The session id is kept** in `<brain dir>/<role>.json` and resumed after a restart; when
 *   the resume fails, a new session replaces it.
 * - **Lean and fenced** (`claude-code.ts`): after every `session/new` and `session/resume` the
 *   mode is set to `default` and read back; Claude Code names its tools, MCP servers and
 *   plugins only in the init message at the start of a turn, so the first turn of every session
 *   is held back until that message passes the check. A failed check refuses the turn (nothing
 *   of it reaches the caller), closes the session and stops the process; the status says why.
 * - **Approvals** (`session/request_permission`) become `approval` events of the turn; the
 *   caller answers with `answerApproval`. Unanswered ones are refused after a timeout, and so is
 *   every request outside a turn or before the fence check passed. "Always allow" is never chosen.
 * - **Credentials:** none. The process gets the hub's environment (minus a parent Claude Code's
 *   markers): with `ANTHROPIC_API_KEY` set Claude Code uses it, otherwise its own login on this
 *   computer. The hub never reads, copies or stores either.
 */

export interface AcpBrainOptions {
  /** The brain's own folder under the hub's data dir: the session record and the session's cwd. */
  dir: string;
  /** The role's name: the session record's file and the cwd's folder (`assistant`). */
  role: string;
  /** Our instructions (they replace Claude Code's system prompt). */
  instructions: string;
  /** The hub's MCP endpoint and the brain's bearer token, read when a session opens. */
  mcp: () => { url: string; token: string };
  model?: string;
  /** Hub tools that run without asking (plain names); all others ask the hub. */
  allowedTools?: readonly string[];
  /** The agent's command; default: the pinned adapter run by this Bun. Tests use a fake agent. */
  command?: string[];
  /** The environment to start it in (filtered by `adapterEnv`); default `process.env`. */
  env?: Record<string, string | undefined>;
  log?: Log;
  /** An approval nobody answers is refused after this long. */
  approvalTimeoutMs?: number;
  /** Starting the process and opening the session must take less than this. */
  startTimeoutMs?: number;
  /** Turn events that arrive outside a turn (the harness started one by itself). */
  unprompted?: (e: BrainEvent) => void;
}

interface SessionRecord {
  sessionId: string;
  provider: string;
  created: string;
}

interface Running {
  proc: Subprocess<"pipe", "pipe", "pipe">;
  conn: acp.ClientConnection;
  sessionId: string;
  /** The init message of this session passed the check (it is checked on every turn anyway). */
  fenced: boolean;
  stderrTail: string[];
  /** Why the process ended, once it has. */
  exitWhy?: string;
}

interface Turn {
  stream: TurnStream;
  /** Events held back until the fence check passes (the first turn of a session). */
  held: BrainEvent[] | null;
  approvals: Approvals;
  /** Tool names by call id: an update names only the id. */
  tools: Map<string, string>;
  /** The fence check failed: why, and the session's closing. */
  failed?: string;
  failing?: Promise<void>;
}

const STATUS: Record<string, ToolStatus> = {
  pending: "pending",
  in_progress: "running",
  completed: "done",
  failed: "failed",
};

export class AcpBrain implements Brain {
  readonly provider = PROVIDER;
  private state: BrainState = "stopped";
  private detail: string | undefined;
  private run: Running | null = null;
  private starting: Promise<Running> | null = null;
  private turn: Turn | null = null;
  private stopping = false;
  /** What the last passed fence check saw (tools, model, where the login came from). */
  lastInit: { tools: string[]; plugins: string[]; model: string; apiKeySource: string } | null =
    null;
  private readonly sessions: DocStore;
  private readonly log: Log;

  constructor(private readonly opts: AcpBrainOptions) {
    this.sessions = new DocStore(opts.dir, { maxBytes: 4096, log: opts.log });
    this.log = opts.log ?? (() => {});
  }

  status(): BrainStatus {
    return {
      state: this.state,
      provider: this.provider,
      ...(this.run ? { sessionId: this.run.sessionId } : {}),
      ...(this.detail ? { detail: this.detail } : {}),
    };
  }

  /** The running process and its descendants (Claude Code itself among them), by PID. */
  pids(): number[] {
    return this.run ? processTree(this.run.proc.pid) : [];
  }

  /** The session id kept for a resume, if any. */
  storedSession(): string | undefined {
    return (this.sessions.get(this.opts.role) as SessionRecord | undefined)?.sessionId;
  }

  send(text: string): AsyncIterable<BrainEvent> {
    if (this.turn || this.state === "busy")
      return endedTurn("error", "busy: a turn is running; cancel it or wait");
    const turn: Turn = {
      stream: new TurnStream(),
      held: null,
      approvals: new Approvals(this.opts.approvalTimeoutMs),
      tools: new Map(),
    };
    this.turn = turn;
    this.state = "busy";
    void this.runTurn(turn, text);
    return turn.stream;
  }

  private async runTurn(turn: Turn, text: string) {
    let run: Running;
    try {
      run = await this.ensure();
    } catch (e) {
      this.finishTurn(turn, "error", (e as Error).message);
      return;
    }
    if (this.turn !== turn) return; // stopped meanwhile
    this.state = "busy";
    turn.held = run.fenced ? null : [];
    try {
      const res = await run.conn.agent.request("session/prompt", {
        sessionId: run.sessionId,
        prompt: [{ type: "text", text }],
      });
      if (turn.failed) {
        await turn.failing;
        return this.finishTurn(turn, "error", turn.failed);
      }
      if (turn.held) {
        // The turn ended without an init message: the fence was never checked. Fail closed.
        const why = "fence: Claude Code did not report its tools for this session";
        await this.failSession(run, why);
        return this.finishTurn(turn, "error", why);
      }
      this.finishTurn(turn, stopReason(res.stopReason));
    } catch (e) {
      if (turn.failing) await turn.failing;
      // The connection closed under the turn: say why the process ended, when it did.
      else if (run.conn.signal.aborted) await Promise.race([run.proc.exited, Bun.sleep(2000)]);
      const message = turn.failed ?? run.exitWhy ?? (e as Error).message;
      this.finishTurn(turn, /usage limit|rate limit/i.test(message) ? "limit" : "error", message);
    }
  }

  private finishTurn(turn: Turn, reason: StopReason, message?: string) {
    turn.approvals.refuseAll();
    turn.stream.end(reason, message);
    if (this.turn !== turn) return;
    this.turn = null;
    if (this.state === "busy") this.state = this.run ? "ready" : "stopped";
  }

  async cancel(): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    turn.approvals.refuseAll();
    const run = this.run;
    if (run && !turn.stream.done)
      await run.conn.agent.notify("session/cancel", { sessionId: run.sessionId }).catch(() => {});
    else if (!run) this.finishTurn(turn, "cancelled");
  }

  answerApproval(id: string, allow: boolean): boolean {
    return this.turn?.approvals.answer(id, allow) ?? false;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    try {
      if (this.turn) this.finishTurn(this.turn, "cancelled", "the brain stopped");
      const run = this.run ?? (await this.starting?.catch(() => null)) ?? null;
      if (run) await this.kill(run);
      if (this.state !== "failed") {
        this.state = "stopped";
        this.detail = undefined;
      }
    } finally {
      this.stopping = false;
    }
  }

  /** The running process with an open, checked session; starts and opens it when needed. */
  private ensure(): Promise<Running> {
    if (this.run) return Promise.resolve(this.run);
    if (!this.starting) {
      this.state = "starting";
      this.detail = undefined;
      this.starting = this.start().then(
        (run) => {
          this.starting = null;
          this.run = run;
          this.state = "ready";
          return run;
        },
        (e: Error) => {
          this.starting = null;
          this.state = "failed";
          this.detail = e.message;
          this.log(`brain: ${this.provider} did not start: ${e.message}`);
          throw e;
        },
      );
    }
    return this.starting;
  }

  private async start(): Promise<Running> {
    const cwd = join(this.opts.dir, this.opts.role);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const command = this.opts.command ?? [process.execPath, adapterEntry()];
    const proc = Bun.spawn(command, {
      cwd,
      env: adapterEnv(this.opts.env ?? process.env),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const stderrTail: string[] = [];
    void (async () => {
      const dec = new TextDecoder();
      for await (const chunk of proc.stderr) {
        for (const line of dec.decode(chunk, { stream: true }).split("\n"))
          if (line.trim()) stderrTail.push(line.slice(0, 300));
        stderrTail.splice(0, Math.max(0, stderrTail.length - 20));
      }
    })().catch(() => {});
    const output = new WritableStream<Uint8Array>({
      write(chunk) {
        proc.stdin.write(chunk);
        proc.stdin.flush();
      },
      close() {
        proc.stdin.end();
      },
    });
    const conn = this.client().connect(acp.ndJsonStream(output, proc.stdout));
    const partial = { proc, conn, stderrTail } as Running;
    void proc.exited.then((code) => this.exited(partial, code));
    const timeoutMs = this.opts.startTimeoutMs ?? 60_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no session within ${Math.round(timeoutMs / 1000)} s`)),
        timeoutMs,
      );
    });
    try {
      const opened = await Promise.race([this.open(conn, cwd), timeout]);
      return Object.assign(partial, opened, { fenced: false });
    } catch (e) {
      const tail = stderrTail.at(-1);
      await this.kill(partial);
      throw new Error(`${(e as Error).message}${tail ? ` (agent: ${tail})` : ""}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** `initialize`, then resume the kept session or open a new one, set the mode and check it. */
  private async open(conn: acp.ClientConnection, cwd: string): Promise<{ sessionId: string }> {
    await conn.agent.request("initialize", {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: "openshrimp-hub", version: "0.0.0" },
    });
    const params = sessionParams({
      cwd,
      instructions: this.opts.instructions,
      mcp: this.opts.mcp(),
      model: this.opts.model,
      allowedTools: this.opts.allowedTools,
    });
    const kept = this.storedSession();
    let sessionId: string | undefined;
    if (kept) {
      try {
        await conn.agent.request("session/resume", { sessionId: kept, ...params });
        sessionId = kept;
        this.log(`brain: resumed session ${kept}`);
      } catch (e) {
        this.log(
          `brain: session ${kept} could not be resumed (${(e as Error).message}); a new one`,
        );
      }
    }
    if (!sessionId) {
      sessionId = (await conn.agent.request("session/new", params)).sessionId;
      this.sessions.set(this.opts.role, {
        sessionId,
        provider: this.provider,
        created: new Date().toISOString(),
      } satisfies SessionRecord);
      this.log(`brain: new session ${sessionId} (${this.provider}, adapter ${safeVersion()})`);
    }
    const set = await conn.agent.request("session/set_config_option", {
      sessionId,
      configId: "mode",
      value: MODE,
    });
    const problems = checkMode(set.configOptions);
    if (problems.length) {
      await conn.agent.request("session/close", { sessionId }).catch(() => {});
      throw new Error(`fence: ${problems.join("; ")}`);
    }
    return { sessionId };
  }

  private client() {
    return acp
      .client({ name: "openshrimp-hub" })
      .onRequest("session/request_permission", async ({ params }) => {
        const reject = params.options.find((o) => o.kind === "reject_once");
        const refuse = reject
          ? { outcome: { outcome: "selected" as const, optionId: reject.optionId } }
          : { outcome: { outcome: "cancelled" as const } };
        const turn = this.turn;
        const allowOnce = params.options.find((o) => o.kind === "allow_once");
        if (!turn || turn.failed || !this.run || params.sessionId !== this.run.sessionId) {
          this.log("brain: refused an approval request outside a turn");
          return refuse;
        }
        if (turn.held && !this.run.fenced) {
          this.log("brain: refused an approval request before the fence check");
          return refuse;
        }
        const { id, answer } = turn.approvals.ask();
        const meta = (params.toolCall._meta as { claudeCode?: { toolName?: unknown } } | undefined)
          ?.claudeCode;
        this.emit({
          type: "approval",
          id,
          tool: typeof meta?.toolName === "string" ? meta.toolName : (params.toolCall.title ?? "?"),
          title: params.toolCall.title ?? "",
          input: params.toolCall.rawInput,
        });
        const allow = await answer;
        return allow && allowOnce
          ? { outcome: { outcome: "selected" as const, optionId: allowOnce.optionId } }
          : refuse;
      })
      .onNotification("session/update", ({ params }) => {
        if (params.sessionId !== this.run?.sessionId) return;
        const e = toEvent(params.update, this.turn?.tools);
        if (e) this.emit(e);
      })
      .onNotification("*", ({ method, params }) => {
        if (method !== "_claude/sdkMessage") return;
        const p = params as { sessionId?: string; message?: InitMessage };
        if (p.message?.type === "system" && p.message.subtype === "init") this.onInit(p.message);
      });
  }

  /** Claude Code's init message, at the start of a turn: the fence check. */
  private onInit(init: InitMessage) {
    const run = this.run;
    const turn = this.turn;
    if (!run) return;
    const where = {
      claudeDir: claudeDir(this.opts.env ?? process.env),
      cwd: join(this.opts.dir, this.opts.role),
    };
    const problems = checkInit(init, where);
    if (problems.length) {
      const why = `fence: ${problems.join("; ")}`;
      this.log(`brain: ${why}; the session is closed`);
      const failing = this.failSession(run, why);
      if (turn) {
        turn.failed = why;
        turn.failing = failing;
        turn.held = null;
        turn.approvals.refuseAll();
      }
      return;
    }
    const mcp = hubServerStatus(init);
    if (mcp && mcp !== "connected")
      this.log(`brain: the hub's MCP server is ${mcp} in the brain's session`);
    this.lastInit = {
      tools: (init.tools as unknown[]).map(String),
      plugins: sortPlugins(init.plugins, where).own,
      model: String(init.model),
      apiKeySource: String(init.apiKeySource ?? "?"),
    };
    if (!run.fenced) {
      run.fenced = true;
      this.log(
        `brain: fence checked (tools: ${this.lastInit.tools.length} of the hub's, Claude Code's own plugins: ${this.lastInit.plugins.join(", ") || "none"}, model ${this.lastInit.model}, mode ${MODE})`,
      );
    }
    if (turn?.held) {
      const held = turn.held;
      turn.held = null;
      for (const e of held) turn.stream.push(e);
    }
  }

  private emit(e: BrainEvent) {
    const turn = this.turn;
    if (!turn) return this.opts.unprompted?.(e);
    if (turn.failed) return;
    if (turn.held) turn.held.push(e);
    else turn.stream.push(e);
  }

  /** A fence failure: close the session, stop the process, keep the reason in the status. */
  private async failSession(run: Running, why: string) {
    if (this.run === run) this.run = null;
    this.state = "failed";
    this.detail = why;
    await run.conn.agent.request("session/close", { sessionId: run.sessionId }).catch(() => {});
    await this.kill(run);
  }

  private async kill(run: Running) {
    if (this.run === run) this.run = null;
    run.conn.close();
    await killTree(run.proc.pid, run.proc.exited);
  }

  private exited(run: Running, code: number | null) {
    const wasCurrent = this.run === run;
    if (wasCurrent) this.run = null;
    const why = `the agent exited (${code ?? "signal"})${run.stderrTail.length ? `: ${run.stderrTail.at(-1)}` : ""}`;
    run.exitWhy = why;
    run.conn.close();
    if (!wasCurrent || this.stopping) return;
    this.log(`brain: ${why}; the next sentence starts it again`);
    if (this.turn) this.finishTurn(this.turn, "error", why);
    this.state = "stopped";
    this.detail = why;
  }
}

function safeVersion(): string {
  try {
    return adapterVersion();
  } catch {
    return "?";
  }
}

function stopReason(r: acp.StopReason): StopReason {
  if (r === "max_tokens" || r === "max_turn_requests") return "limit";
  return r;
}

/**
 * An ACP session update as a brain event (null: not one we pass on). `tools` remembers each
 * call's name, which later updates of the call leave out.
 */
export function toEvent(
  u: acp.SessionUpdate,
  tools: Map<string, string> = new Map(),
): BrainEvent | null {
  switch (u.sessionUpdate) {
    case "agent_message_chunk":
      return u.content.type === "text" ? { type: "text", text: u.content.text } : null;
    case "tool_call":
    case "tool_call_update": {
      if (!u.status && u.sessionUpdate === "tool_call_update") return null;
      const meta = (u._meta as { claudeCode?: { toolName?: unknown } } | undefined)?.claudeCode;
      const name =
        typeof meta?.toolName === "string"
          ? meta.toolName
          : (tools.get(u.toolCallId) ?? u.title ?? "");
      tools.set(u.toolCallId, name);
      return {
        type: "tool",
        id: u.toolCallId,
        name,
        status: STATUS[u.status ?? "pending"] ?? "pending",
        ...(u.rawInput !== undefined ? { input: u.rawInput } : {}),
      };
    }
    case "usage_update":
      return { type: "usage", contextTokens: u.used, windowTokens: u.size };
    default:
      return null;
  }
}
