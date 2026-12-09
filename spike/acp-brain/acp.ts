// Spike #93: a minimal ACP client in Bun that starts Claude Code's ACP adapter as a subprocess.
// This is roughly what the hub's "ACP provider" would be, minus error handling.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import * as acp from "@agentclientprotocol/sdk";

export const HERE = import.meta.dir;
export const WORK = join(HERE, "work"); // git-ignored scratch: logs, the throwaway cwd
const ADAPTER = join(HERE, "node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");

/** The env for the agent: ours minus anything that marks a parent Claude Code session or an API key. */
export function cleanEnv(extra: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/^(CLAUDE|ANTHROPIC|AI_AGENT|MCP_)/.test(k) || k === "CLAUDECODE") continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

export type Event =
  | { t: number; kind: "text"; text: string }
  | { t: number; kind: "tool"; title: string; status?: string; id: string }
  | { t: number; kind: "permission"; title: string; answer: string }
  | { t: number; kind: "usage"; used?: number; size?: number; cost?: unknown }
  | { t: number; kind: "sdk"; msg: any }
  | { t: number; kind: "other"; update: string };

export type PermissionPolicy = (req: acp.RequestPermissionRequest) => Promise<string> | string;

export class Agent {
  proc!: ReturnType<typeof Bun.spawn>;
  conn!: acp.ClientConnection;
  events: Event[] = [];
  spawnedAt = 0;
  onEvent?: (e: Event) => void;
  permission: PermissionPolicy = (req) =>
    req.options.find((o) => o.kind === "allow_once")?.optionId ?? req.options[0]!.optionId;

  async start(label: string) {
    const stderrLog = join(WORK, `${label}.stderr.log`);
    this.spawnedAt = performance.now();
    this.proc = Bun.spawn(["bun", ADAPTER], {
      cwd: WORK,
      env: cleanEnv(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const proc = this.proc;
    (async () => {
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>)
        appendFileSync(stderrLog, chunk);
    })();
    const stdin = proc.stdin as import("bun").FileSink;
    const output = new WritableStream<Uint8Array>({
      write(chunk) {
        stdin.write(chunk);
        stdin.flush();
      },
      close() {
        stdin.end();
      },
    });
    const stream = acp.ndJsonStream(output, proc.stdout as ReadableStream<Uint8Array>);
    const push = (e: Event) => {
      this.events.push(e);
      this.onEvent?.(e);
    };
    const app = acp
      .client({ name: "openshrimp-spike" })
      .onRequest("session/request_permission", async ({ params }) => {
        const optionId = await this.permission(params);
        push({
          t: performance.now(),
          kind: "permission",
          title: params.toolCall.title ?? "?",
          answer: optionId,
        });
        return { outcome: { outcome: "selected", optionId } };
      })
      .onNotification("session/update", ({ params }) => {
        const u = params.update;
        const t = performance.now();
        if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text")
          push({ t, kind: "text", text: u.content.text });
        else if (u.sessionUpdate === "tool_call")
          push({
            t,
            kind: "tool",
            title: u.title,
            status: u.status ?? undefined,
            id: u.toolCallId,
          });
        else if (u.sessionUpdate === "tool_call_update")
          push({
            t,
            kind: "tool",
            title: u.title ?? "",
            status: u.status ?? undefined,
            id: u.toolCallId,
          });
        else if (u.sessionUpdate === "usage_update")
          push({ t, kind: "usage", used: u.used, size: u.size, cost: u.cost });
        else push({ t, kind: "other", update: u.sessionUpdate });
      })
      .onNotification("*", ({ method, params }) => {
        if (method === "_claude/sdkMessage")
          push({ t: performance.now(), kind: "sdk", msg: (params as any)?.message });
      });
    this.conn = app.connect(stream);
    return this.conn.agent.request("initialize", {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: "openshrimp-spike", version: "0.0.0" },
    });
  }

  get agent() {
    return this.conn.agent;
  }

  /** Prompt and collect the turn's events. */
  async prompt(sessionId: string, text: string) {
    const from = this.events.length;
    const started = performance.now();
    const res = await this.agent.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text }],
    });
    const evs = this.events.slice(from);
    const firstText = evs.find((e) => e.kind === "text");
    const firstTool = evs.find((e) => e.kind === "tool");
    return {
      stopReason: res.stopReason,
      ms: Math.round(performance.now() - started),
      firstTextMs: firstText ? Math.round(firstText.t - started) : null,
      firstToolMs: firstTool ? Math.round(firstTool.t - started) : null,
      text: evs.flatMap((e) => (e.kind === "text" ? [e.text] : [])).join(""),
      tools: evs.flatMap((e) => (e.kind === "tool" && e.status ? [`${e.title} ${e.status}`] : [])),
      permissions: evs.flatMap((e) =>
        e.kind === "permission" ? [`${e.title} -> ${e.answer}`] : [],
      ),
      usage: evs.filter((e) => e.kind === "usage").at(-1),
      raw: res,
    };
  }

  /** RSS of the adapter and all its descendants, in MB (Linux /proc). */
  async rssMB() {
    const pids = [this.proc.pid];
    for (let i = 0; i < pids.length; i++) {
      const kids = await Bun.file(`/proc/${pids[i]}/task/${pids[i]}/children`)
        .text()
        .catch(() => "");
      pids.push(...kids.trim().split(/\s+/).filter(Boolean).map(Number));
    }
    const per: Record<string, number> = {};
    for (const pid of pids) {
      const status = await Bun.file(`/proc/${pid}/status`)
        .text()
        .catch(() => "");
      const name = status.match(/^Name:\s+(.*)$/m)?.[1] ?? "?";
      const kb = Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0);
      per[`${name}#${pid}`] = Math.round(kb / 1024);
    }
    return { totalMB: Object.values(per).reduce((a, b) => a + b, 0), per };
  }

  async stop() {
    this.conn.close();
    this.proc.kill("SIGTERM");
    await this.proc.exited;
  }
}

/** The session options the shrimp brain would use. */
export function shrimpSession(opts: {
  cwd: string;
  model?: string;
  tools?: string[];
  instructions?: string;
  replyLog: string;
  lean?: boolean;
}) {
  return {
    cwd: opts.cwd,
    mcpServers: [
      {
        name: "shrimp",
        command: process.execPath, // absolute path to bun (ACP v2 requires absolute)
        args: [join(HERE, "reply-mcp.ts")],
        env: [{ name: "REPLY_LOG", value: opts.replyLog }],
      },
    ],
    ...(opts.instructions
      ? {
          systemPrompt: {
            mode: "override" as const,
            content: [{ type: "text" as const, text: opts.instructions }],
          },
        }
      : {}),
    _meta: {
      claudeCode: {
        options: {
          // Load none of the user's settings: no plugins, hooks, CLAUDE.md or permission rules
          // from ~/.claude (and no report from the user's own OpenShrimp plugin to their hub).
          settingSources: [],
          ...(opts.lean !== false
            ? {
                // Only our MCP servers: no claude.ai connectors (the account's Gmail, Docs, …
                // would otherwise join the brain with their ~30k tokens of schemas), no .mcp.json.
                strictMcpConfig: true,
                settings: { disableClaudeAiConnectors: true },
                skills: [],
              }
            : {}),
          ...(opts.model ? { model: opts.model } : {}),
          // Built-in tools the brain may use. [] = none (MCP tools only).
          tools: opts.tools ?? [],
          // The reply tool never asks; everything else goes through session/request_permission.
          allowedTools: ["mcp__shrimp__reply"],
        },
        emitRawSDKMessages: [{ type: "system", subtype: "init" }, { type: "result" }],
      },
    },
  };
}
