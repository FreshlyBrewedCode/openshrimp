import {
  Client,
  InsufficientScopeError,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type Transport,
} from "@modelcontextprotocol/client";
import { isAbsolute } from "node:path";
import { APPROVAL_TIMEOUT_MS } from "../brain/brain.ts";
import { redactSecrets, type SecretStore } from "../secrets/index.ts";
import type { ElicitAnswer, ElicitParams } from "./elicit.ts";
import type { OAuthSession } from "./oauth/session.ts";
import type { HttpConnection, McpConnection, StdioConnection } from "./store.ts";
import { toolInfo, type ToolInfo } from "./tools.ts";
import { ProcessTransport } from "./transport.ts";

/**
 * One connection's MCP client (#129): the official TypeScript SDK's client
 * (`@modelcontextprotocol/client`, v2), which speaks the current revision (2026-07-28:
 * stateless, `server/discover`) and falls back to the `initialize` handshake of 2025-11-25 and
 * earlier for a server that does not (`versionNegotiation: auto`). Streamable HTTP or stdio.
 *
 * Opened on first use and kept open; closed after `IDLE_MS` unused (a stdio server's process
 * goes with it), when the connection changes, and when the hub stops.
 *
 * **OAuth** (#137): an `oauth` connection's transport takes its token from the connection's
 * `OAuthSession` before every request and renews it once on a 401 (oauth/session.ts).
 *
 * **Elicitation** (#137): when the hub can ask the person (`elicit`), the client says it
 * supports form elicitation, and a server's question during a call goes to `elicit` with the
 * call it belongs to (elicit.ts).
 *
 * **Two kinds of failure.** A `ConnectionProblem` is one a person fixes at the hub (a missing
 * secret, a refused credential, a server that is down or a program that is not there): the
 * brain says so in a few words and does not retry. A tool's own error (`isError` in its result)
 * passes through as the tool's answer.
 */
export const CONNECT_TIMEOUT_MS = 20_000;
export const CALL_TIMEOUT_MS = 60_000;
export const IDLE_MS = 10 * 60_000;

/** A failure a person can fix at the hub: what is wrong, and how to fix it. */
export class ConnectionProblem extends Error {
  override name = "ConnectionProblem";
  constructor(
    readonly problem: string,
    readonly fix: string,
  ) {
    super(`${problem} (${fix})`);
  }
}

/** A connection's secret by its name in the store; throws a `ConnectionProblem` without it. */
export async function readSecret(secrets: SecretStore | null, name: string): Promise<string> {
  if (!secrets)
    throw new ConnectionProblem(
      `the secret store is not available, so the secret "${name}" can't be read`,
      "openshrimp secret status",
    );
  const v = await secrets.get(name);
  if (v === null)
    throw new ConnectionProblem(`the secret "${name}" is missing`, `openshrimp secret set ${name}`);
  return v;
}

export interface UpstreamOptions {
  secrets: SecretStore | null;
  version?: string;
  /** The environment a stdio server's `PATH` (and passed-through names) come from. */
  env?: Record<string, string | undefined>;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  idleMs?: number;
  /** An `oauth` connection's sign-in (the hub's, shared with the login flow). */
  oauth?: OAuthSession;
  /**
   * Ask the person what the server asks mid-call; without it the client offers no elicitation.
   * `call` says which call the question came with (`ElicitCall`).
   */
  elicit?: (call: ElicitCall, params: ElicitParams) => Promise<ElicitAnswer>;
  /** The hub's log: what a server sent that the hub keeps out of the brain's sight. */
  log?: (line: string) => void;
}

/**
 * Which call a server's question belongs to.
 *
 * - `inReply: true`: it came in the reply to that call's own request (a 2026-07-28
 *   `input_required` result, which this client answers itself, round by round, in `call`): `tool`
 *   and `id` are that call's for certain (`id` null: a call that has none, an app's).
 * - `inReply: false`: it came some other way (an older server's request on the link, which may
 *   come at any time; a question in the reply to another request, a tool list for example): no
 *   call can be named. `tool` is the one call in flight then, for the log only; `running` the
 *   ids of every call running on this connection then (any of them could be the one asked about).
 */
export interface ElicitCall {
  tool: string | null;
  id: string | null;
  inReply: boolean;
  running: string[];
}

/** A 2026-07-28 `input_required` result, as the client hands it back with `allowInputRequired`. */
interface InputRequired {
  resultType: "input_required";
  inputRequests?: Record<string, { method?: unknown; params?: unknown }>;
  requestState?: string;
}

/** Rounds of questions one call may bring (the SDK's own default cap). */
export const INPUT_ROUNDS_MAX = 10;

/** A tool call in flight on one connection: `id` is its caller's (`call`'s `id` option). */
interface InFlight {
  tool: string;
  id: string | null;
}

export class Upstream {
  private client: Promise<Client> | null = null;
  private transport: Transport | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** The tool calls in flight (the log's guess at an older server's question, and `running`). */
  private readonly inFlight: InFlight[] = [];
  /** The tools as the server listed them (a call's definition: see `call`). */
  private readonly defs = new Map<string, Record<string, unknown>>();

  constructor(
    readonly name: string,
    readonly conn: McpConnection,
    private readonly o: UpstreamOptions,
  ) {}

  /** The tools the server offers now (every page). */
  async listTools(): Promise<ToolInfo[]> {
    return this.use(async (c) => {
      const out: ToolInfo[] = [];
      let cursor: string | undefined;
      do {
        const page = await c.listTools(cursor ? { cursor } : undefined, {
          timeout: this.o.callTimeoutMs ?? CALL_TIMEOUT_MS,
        });
        for (const t of page.tools) this.defs.set(t.name, t as unknown as Record<string, unknown>);
        out.push(...page.tools.map(toolInfo));
        cursor = page.nextCursor;
      } while (cursor);
      return out;
    });
  }

  /**
   * Call one tool; its result as the server gave it (a tool's error included). `id` names this
   * call for a question the server asks during it (`elicit`'s `call.id`).
   */
  async call(
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    id: string | null = null,
  ): Promise<CallToolResult> {
    const entry: InFlight = { tool, id };
    this.inFlight.push(entry);
    try {
      // The call's definition, as listed, without its output schema: the client would check an
      // intermediate `input_required` result against it (it has no structured content).
      if (!this.defs.has(tool)) await this.listTools().catch(() => {});
      const { outputSchema: _o, ...def } = this.defs.get(tool) ?? {
        name: tool,
        inputSchema: { type: "object" },
      };
      return await this.use(async (c) => {
        let params: Record<string, unknown> = { name: tool, arguments: args };
        for (let round = 1; ; round++) {
          const r = (await c.callTool(
            params as never,
            {
              // An older server's question waits inside the request for the person (at most the
              // approval's time); a 2026-07-28 one is answered between this call's requests.
              timeout:
                (this.o.callTimeoutMs ?? CALL_TIMEOUT_MS) +
                (this.o.elicit ? APPROVAL_TIMEOUT_MS : 0),
              ...(signal ? { signal } : {}),
              allowInputRequired: true,
              toolDefinition: def,
            } as never,
          )) as CallToolResult | InputRequired;
          if ((r as InputRequired).resultType !== "input_required") return r as CallToolResult;
          if (round >= INPUT_ROUNDS_MAX)
            throw new Error(`${tool} still asked questions after ${INPUT_ROUNDS_MAX} rounds`);
          const ir = r as InputRequired;
          params = { name: tool, arguments: args, ...(await this.answer(tool, id, ir)) };
          if (!ir.inputRequests || !Object.keys(ir.inputRequests).length) await Bun.sleep(250);
        }
      });
    } finally {
      this.inFlight.splice(this.inFlight.indexOf(entry), 1);
    }
  }

  /**
   * The answers to one round of a call's questions (2026-07-28: they came in the reply to this
   * call's own request, so they are this call's), one after the other in the server's order.
   * Only form questions are answered (the client offers nothing else); without `elicit` every
   * one is declined.
   */
  private async answer(
    tool: string,
    id: string | null,
    ir: InputRequired,
  ): Promise<{ inputResponses?: Record<string, unknown>; requestState?: string }> {
    // No prototype: a key named `__proto__` is a key like any other.
    const responses: Record<string, unknown> = Object.create(null);
    for (const [key, req] of Object.entries(ir.inputRequests ?? {})) {
      if (req?.method !== "elicitation/create") {
        // The method is the server's text: in the hub's log, never in the brain's error.
        this.o.log?.(
          `connections: ${this.name}/${tool} asked for ${JSON.stringify(String(req?.method).slice(0, 40))}, which the hub does not offer`,
        );
        throw new Error(`${tool}: the server asked for something the hub does not offer`);
      }
      responses[key] = this.o.elicit
        ? await this.o.elicit(
            { tool, id, inReply: true, running: this.running() },
            (req.params ?? {}) as ElicitParams,
          )
        : { action: "decline" };
    }
    return {
      ...(Object.keys(responses).length ? { inputResponses: responses } : {}),
      ...(ir.requestState !== undefined ? { requestState: ir.requestState } : {}),
    };
  }

  /** The ids of the calls running on this connection now. */
  private running(): string[] {
    return this.inFlight.map((c) => c.id).filter((x): x is string => x !== null);
  }

  async close(): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const client = this.client;
    const transport = this.transport;
    this.client = null;
    this.transport = null;
    if (client) await client.then((c) => c.close()).catch(() => {});
    await transport?.close().catch(() => {});
  }

  private async use<T>(fn: (c: Client) => Promise<T>): Promise<T> {
    if (this.idle) clearTimeout(this.idle);
    this.client ??= this.open();
    let client: Client;
    try {
      client = await this.client;
    } catch (e) {
      await this.close();
      throw this.problem(e);
    }
    try {
      return await fn(client);
    } catch (e) {
      // The link broke (the process ended, the server went away): open afresh next time. A
      // tool call is never repeated here: it may have changed something before it failed.
      const p = this.problem(e);
      if (p instanceof ConnectionProblem) await this.close();
      throw p;
    } finally {
      this.armIdle();
    }
  }

  /** Close after `IDLE_MS` unused (a stdio server's process goes with it). */
  private armIdle() {
    if (this.idle) clearTimeout(this.idle);
    if (!this.client) return;
    this.idle = setTimeout(() => void this.close(), this.o.idleMs ?? IDLE_MS);
    this.idle.unref?.();
  }

  private async open(): Promise<Client> {
    const c = this.conn;
    if (c.auth === "oauth" && c.transport !== "http")
      throw new ConnectionProblem(
        "signing in (OAuth) is for connections over HTTP",
        "add it again with --url, or give the program its secret with --secret-env",
      );
    const transport = c.transport === "http" ? await this.http(c) : await this.stdio(c);
    this.transport = transport;
    const elicit = this.o.elicit;
    // The revision is negotiated in the client's options (`connect` takes no such option: #129
    // passed it there, and every connection spoke 2025-11-25). Google's servers answer
    // 2026-07-28, whose per-request capabilities their confirmations need.
    const client = new Client({ name: "openshrimp-hub", version: this.o.version ?? "0" }, {
      versionNegotiation: { mode: "auto" },
      ...(elicit ? { capabilities: { elicitation: { form: {} } } } : {}),
    } as ConstructorParameters<typeof Client>[1]);
    if (elicit)
      client.setRequestHandler("elicitation/create", async (req) => {
        const params = req.params as ElicitParams;
        // Not in a call's own reply (those `call` answers itself): an older server's request on
        // the link, or a question in the reply to another request. No call can be named; the
        // one in flight, if one, only names the log's line.
        const one = this.inFlight.length === 1 ? this.inFlight[0]! : null;
        return (await elicit(
          { tool: one?.tool ?? null, id: null, inReply: false, running: this.running() },
          params,
        )) as never;
      });
    const timeout = this.o.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    transport.onclose = () => {
      // The other side is gone: the next use opens afresh.
      if (this.transport === transport) {
        this.client = null;
        this.transport = null;
      }
    };
    await client.connect(transport, { timeout });
    return client;
  }

  private secret(name: string): Promise<string> {
    return readSecret(this.o.secrets, name);
  }

  private async http(c: HttpConnection): Promise<Transport> {
    const headers: Record<string, string> = {};
    if (c.bearer) headers.Authorization = `Bearer ${await this.secret(c.bearer)}`;
    for (const [h, s] of Object.entries(c.headers)) headers[h] = await this.secret(s);
    const oauth = c.auth === "oauth" ? this.o.oauth : undefined;
    if (c.auth === "oauth" && !oauth)
      throw new ConnectionProblem(
        "its sign-in is not available here",
        "openshrimp connection login",
      );
    return new StreamableHTTPClientTransport(new URL(c.url), {
      requestInit: { headers },
      ...(oauth ? { authProvider: oauth.authProvider(c.url), onInsufficientScope: "throw" } : {}),
    } as ConstructorParameters<typeof StreamableHTTPClientTransport>[1]) as Transport;
  }

  private async stdio(c: StdioConnection): Promise<Transport> {
    const from = this.o.env ?? process.env;
    const env: Record<string, string> = {};
    if (from.PATH) env.PATH = from.PATH;
    for (const [k, v] of Object.entries(c.env)) {
      if (v === null) {
        if (from[k] !== undefined) env[k] = from[k]!;
      } else if (typeof v === "string") env[k] = v;
      else env[k] = await this.secret(v.secret);
    }
    // Started by the client's connect (a spawn failure is classified in `problem`).
    return new ProcessTransport({ command: c.command, args: c.args, env });
  }

  /** A failure as a `ConnectionProblem` when a person can fix it; anything else as it is. */
  private problem(e: unknown): Error {
    if (e instanceof ConnectionProblem) return e;
    // The sign-in's own problem may come wrapped by the transport.
    const cause = (e as { cause?: unknown }).cause;
    if (cause instanceof ConnectionProblem) return cause;
    const err = e as Error & { code?: unknown; data?: { status?: number } };
    if (e instanceof InsufficientScopeError)
      return new ConnectionProblem(
        `the sign-in to ${this.name} does not cover this${e.requiredScope ? ` (it needs ${e.requiredScope.slice(0, 200)})` : ""}`,
        `openshrimp connection login ${this.name}${e.requiredScope ? ` --scope …` : ""}`,
      );
    if (
      this.conn.transport === "stdio" &&
      (err as { syscall?: string }).syscall?.startsWith("spawn")
    ) {
      const c = this.conn;
      return new ConnectionProblem(
        err.code === "ENOENT"
          ? `its program ${c.command} was not found`
          : `its program ${c.command} did not start (${String(err.code ?? err.message)})`,
        isAbsolute(c.command)
          ? "install it, or add the connection again"
          : "add the connection again with the program's full path",
      );
    }
    const status = err.data?.status;
    const where = this.conn.transport === "http" ? this.conn.url : this.conn.command;
    const auth =
      this.conn.transport === "http"
        ? (this.conn.bearer ?? Object.values(this.conn.headers)[0])
        : undefined;
    if (this.conn.auth === "oauth" && (status === 401 || err.name === "UnauthorizedError"))
      return new ConnectionProblem(
        `${where} refused the sign-in${status ? ` (${status})` : ""}`,
        `openshrimp connection login ${this.name}`,
      );
    if (status === 401 || status === 403 || err.name === "UnauthorizedError")
      return new ConnectionProblem(
        `${where} refused the credential${status ? ` (${status})` : ""}`,
        auth
          ? `check the secret: openshrimp secret set ${auth}`
          : "it needs a credential: add it again with --bearer",
      );
    const msg = redactSecrets(String(err.message ?? err));
    if (status && status >= 500)
      return new ConnectionProblem(`${where} failed (${status})`, "try again later");
    if (status === 404)
      return new ConnectionProblem(`${where} is not an MCP endpoint (404)`, "check the address");
    if (
      /ECONNREFUSED|ConnectionRefused|Unable to connect|fetch failed|ENOTFOUND|EHOSTUNREACH|ECONNRESET|socket/i.test(
        msg + String(err.code ?? ""),
      )
    )
      return new ConnectionProblem(`${where} can't be reached`, "is it running? try again later");
    if (this.conn.transport === "stdio" && /closed|gone|EPIPE|Connection closed/i.test(msg)) {
      const tail = this.transport instanceof ProcessTransport ? this.transport.stderrTail : "";
      return new ConnectionProblem(
        `its program stopped${tail ? `: ${tail.split("\n").slice(-1)[0]!.slice(0, 160)}` : ""}`,
        "openshrimp connection tools <name> shows why",
      );
    }
    if (/timed? ?out|RequestTimeout/i.test(msg + String(err.code ?? "")))
      return new ConnectionProblem(`${where} did not answer in time`, "try again later");
    return err instanceof Error ? new Error(msg) : new Error(String(e));
  }
}
