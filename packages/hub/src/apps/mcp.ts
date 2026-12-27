import { createHash } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mcpGrant, type AppManifest, type WidgetSpec } from "@openshrimp/schema";
import { mayApproveOutside, type AnswerSource } from "../connections/approver.ts";
import { ConnectionProblem } from "../connections/client.ts";
import { oneLine } from "../connections/elicit.ts";
import { appAskQuestion, sourceName } from "../question.ts";
import {
  OUTSIDE_YES_REFUSED,
  UNNAMED_YES_REFUSED,
  type Clock,
  type Hub,
  type Log,
} from "../hub.ts";
import type { ToolInfo } from "../connections/tools.ts";
import type { Json } from "./sandbox.ts";

/**
 * Apps reach the hub's connections (#139, ADR 0007 and 0008): `tools.mcp.call(connection, tool,
 * args)` in the sandbox, bridged out here. The credential never enters the sandbox: the call is
 * made by the hub's MCP client (connections/), with the secret added there.
 *
 * - **Grants per tool:** `mcp:<connection>/<tool>`, read from the code (string literals only),
 *   never approved automatically (`openshrimp app approve`). The bridge checks the grant again on
 *   every call.
 * - **Approvals at run time follow the tool's setting** (`openshrimp connection allow | ask`): a
 *   tool that runs, runs; one that asks shows the app's own ask (an orange needs-you card with No
 *   and Yes) and waits for a Yes that may approve an outside action (`mayApproveOutside`: the
 *   hub's CLI, a paired shrimp on an encrypted link); no answer in time is a No. A run started by
 *   the user pressing a button of the app's own widget on such a shrimp is the consent for one
 *   such call.
 * - **Politeness:** the caps below, one place.
 * - **Test runs never touch the world** (`testCall`): a read tool runs for real only when its
 *   grant is approved and it runs without asking; otherwise the manifest's `mcpSamples` stands
 *   in. A tool that changes things is never called in a test run (recorded as an effect).
 * - **Failures a person can fix** (a connection removed, a server down, a credential refused, a
 *   tool that is gone) are `Held`: the hub marks the app's widgets stale and says so in
 *   `app_list`; a scheduled firing is settled, not retried.
 */

/** The caps on apps' calls of connections' tools (#139). One place; apps.md documents them. */
export const MCP_LIMITS = {
  /** Calls of `tools.mcp.call` in one run (its `tools.call` runs included). */
  callsPerRun: 10,
  /** Calls one app may make to one connection in an hour (real runs and real test calls). */
  callsPerHourPerApp: 60,
  /** Calls all apps together may make to one connection in an hour. */
  callsPerHourPerConnection: 120,
  /** One call's time-out. */
  callMs: 30_000,
  /** The most a result may bring into the sandbox (its text and structured content, UTF-16 units). */
  resultChars: 512_000,
  /** The wall time of a run that calls `tools.mcp` (instead of 5 s), not counting `askMs`. */
  wallMs: 60_000,
  /** How long an ask waits for the person; then it counts as a No. Not part of `wallMs`. */
  askMs: 60_000,
  /** After an ask from a run nobody started (a schedule, a load) gets a No or no answer, the
   *  same app and tool do not ask again from such runs for this long. */
  quietMs: 30 * 60_000,
};
export type McpLimits = typeof MCP_LIMITS;

const HOUR = 60 * 60_000;

/** One tool as apps see it: read or changes things, runs or asks. */
export type ToolFacts =
  | {
      ok: true;
      kind: "read" | "changes";
      setting: "runs" | "asks";
      title?: string;
      /** A Home entity's kind and name, for the question. */
      entity?: ToolInfo["entity"];
      /** What is wrong with the arguments, or null (Home's strict tools): before anyone is asked. */
      check?: (args: Record<string, unknown>) => string | null;
    }
  | { ok: false; missing: "connection" | "tool"; known: string[] };

/** What apps need from the connections (connections/for-apps.ts). */
export interface AppConnections {
  names(): string[];
  /** Throws a `ConnectionProblem` when the tool list can't be had. */
  tool(connection: string, tool: string): Promise<ToolFacts>;
  call(
    connection: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CallToolResult>;
}

/**
 * A call that was not made, and not because the function is wrong: not allowed this time (an
 * ask said No or timed out, another ask is open), a cap, or a problem a person fixes at the hub.
 * The function may catch it; when it does not, its run fails, but a scheduled firing is settled
 * (not tried again: that would ask again, or hammer a server that is down).
 */
export class Held extends Error {
  override name = "Held";
  constructor(
    readonly kind: "not-allowed" | "cap" | "problem",
    message: string,
    readonly connection: string,
    /** For a problem: how the user fixes it. */
    readonly fix?: string,
  ) {
    super(message);
  }
}

/** A problem with a connection an app uses, shown on its widgets and in `app_list`. */
export interface AppProblem {
  text: string;
  fix: string;
  at: number;
}

/** What one run carries for its calls: shared with its `tools.call` runs. */
export interface McpRun {
  app: { id: string; title: string; manifest: AppManifest };
  via: string;
  /** When the run started, and how long it waited for a person (not part of the wall time). */
  started: number;
  waited: number;
  calls: number;
  /** The run was started by a press on the app's own widget on a shrimp whose Yes counts. */
  consent?: string;
  consentUsed?: boolean;
  /** Set when a call was held: a scheduled firing is then settled, not retried. */
  held?: Held;
}

/** What `tools.mcp.call` gives the function: the structured result, and the text. */
export function toResult(
  label: string,
  r: CallToolResult,
  max: number = MCP_LIMITS.resultChars,
): Json {
  const text = (r.content ?? [])
    .flatMap((c) => (c.type === "text" && typeof c.text === "string" ? [c.text] : []))
    .join("\n");
  const size = text.length + (r.structuredContent ? JSON.stringify(r.structuredContent).length : 0);
  if (size > max)
    throw new Error(
      `${label}: its result is too large for an app (${Math.ceil(size / 1000)} k characters, at most ${max / 1000} k): ask for less (a smaller max, fewer fields)`,
    );
  if (r.isError) throw new Error(`${label}: ${text.slice(0, 300) || "the tool failed"}`);
  let data: unknown = r.structuredContent ?? null;
  if (data === null && text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { data: (data ?? null) as Json, text };
}

/** The widget id of an app's ask for one tool: no template can make it (`_` starts no name). */
export function askWidgetId(app: string, connection: string, tool: string): string {
  const id = `${app}._ask.${connection}.${tool}`;
  if (id.length <= 64) return id;
  const hash = createHash("sha256").update(`${connection}\0${tool}`).digest("hex");
  return `${app}._ask.${hash.slice(0, 58 - app.length)}`;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** "send mail", from the tool's title or name. */
export function toolWords(tool: string, title?: string): string {
  const w = oneLine(title ?? tool)
    .replace(/[_-]+/g, " ")
    .trim();
  return w.charAt(0).toLowerCase() + w.slice(1);
}

/** The words for an mcp grant: "read from mail (list unread mail)". */
export function mcpGrantWords(
  grant: string,
  facts?: { kind: "read" | "changes"; title?: string },
): string {
  const g = mcpGrant(grant);
  if (!g) return grant;
  const what = toolWords(g.tool, facts?.title);
  if (!facts) return `use ${g.connection}'s tool ${g.tool}`;
  return facts.kind === "read"
    ? `read from ${g.connection} (${what})`
    : `act in ${g.connection}: ${what}`;
}

/** The kind icon of an app (its first template's), for its ask. */
function appKind(m: AppManifest): string {
  for (const t of Object.values(m.widgets ?? {})) {
    const root = t.elements[t.root];
    const kind = (root?.props as { kind?: unknown } | undefined)?.kind;
    if (typeof kind === "string") return kind;
  }
  return "app";
}

/** The ask's card: the app's own, orange, No / Yes. */
export function askSpec(
  m: AppManifest,
  connection: string,
  tool: string,
  title: string | undefined,
  args: Record<string, unknown>,
  note?: string,
  entity?: ToolInfo["entity"],
): WidgetSpec {
  // The hub's question (question.ts): the tool's verb and its telling argument, the
  // connection named; the card's detail line, the arguments that make the Yes.
  const q = appAskQuestion(
    m.title,
    connection,
    { name: tool, ...(title ? { title } : {}), entity },
    args,
    {
      headlineMax: 40,
    },
  );
  const lines = q.detail.filter((l) => l.label !== "asked by").map((l) => l.value);
  const detail =
    note ?? cut(`${sourceName(connection)}${lines.length ? `: ${lines.join(", ")}` : ""}`, 40);
  return {
    schemaVersion: 2,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: { status: "needs-you", kind: appKind(m) },
        children: ["question", "choice", "label", "detail"],
      },
      question: { type: "Headline", props: { text: q.headline } },
      choice: {
        type: "Choice",
        props: {
          options: [
            { label: "No", value: "no" },
            { label: "Yes", value: "yes" },
          ],
        },
      },
      label: { type: "Label", props: { text: cut(m.title, 24) } },
      detail: { type: "Detail", props: { text: detail } },
    },
  } as unknown as WidgetSpec;
}

type AskAnswer = { yes: true; by: string } | { yes: false; why: "no" | "time-out" | "dismissed" };

interface OpenAsk {
  app: string;
  connection: string;
  tool: string;
  widget: string;
  /** The CLI's answer (`openshrimp app answer`). */
  answer(yes: boolean, by: string): void;
}

export interface AppMcpOptions {
  hub: Hub;
  clock: Clock;
  log: Log;
  connections: () => AppConnections | null;
  limits?: Partial<McpLimits>;
}

/** Caps, asks and the calls themselves, for every app of one runtime. */
export class AppMcp {
  readonly limits: McpLimits;
  private readonly calls = new Map<string, number[]>();
  private readonly asks = new Map<string, OpenAsk>();
  private readonly quietUntil = new Map<string, number>();
  /** The last facts seen per tool, for the grants' words. */
  private readonly facts = new Map<string, { kind: "read" | "changes"; title?: string }>();

  constructor(private readonly o: AppMcpOptions) {
    this.limits = { ...MCP_LIMITS, ...o.limits };
  }

  private now() {
    return this.o.clock.now();
  }

  /** Words for a grant, from what the hub last saw of the tool. */
  grantWords(grant: string): string {
    return mcpGrantWords(grant, this.facts.get(grant.slice(4)));
  }

  /** The tool's facts (remembered for the words); throws a `ConnectionProblem`. */
  async lookup(connection: string, tool: string): Promise<ToolFacts> {
    const c = this.o.connections();
    if (!c) return { ok: false, missing: "connection", known: [] };
    const f = await c.tool(connection, tool);
    if (f.ok)
      this.facts.set(`${connection}/${tool}`, {
        kind: f.kind,
        ...(f.title ? { title: f.title } : {}),
      });
    return f;
  }

  /**
   * Check the connections and tools a manifest's grants name, at save: errors for a model
   * (`<path>: <what to change>`), and warnings when a connection can't be reached to check.
   */
  async check(m: AppManifest): Promise<{ errors: string[]; warnings: string[] }> {
    const errors: string[] = [];
    const warnings: string[] = [];
    for (const g of m.grants ?? []) {
      const p = mcpGrant(g);
      if (!p) continue;
      const where = codePath(m, p.connection, p.tool);
      let f: ToolFacts;
      try {
        f = await this.lookup(p.connection, p.tool);
      } catch (e) {
        warnings.push(
          `${where}: ${p.connection} could not be reached to check ${p.tool} (${problemText(e)}); the app is kept, and the tool is checked again when it runs.`,
        );
        continue;
      }
      if (f.ok) continue;
      errors.push(
        f.missing === "connection"
          ? `${where}: there is no connection "${p.connection}" (the hub has ${f.known.map((n) => `"${n}"`).join(", ") || "none"}). Use one of them; a new one is added by the user at the hub (openshrimp connection add).`
          : `${where}: ${p.connection} has no tool "${p.tool}" (it has ${f.known.join(", ") || "none"}).`,
      );
    }
    return { errors, warnings };
  }

  /** The handler for a real run's `tools.mcp.call`. */
  async call(
    run: McpRun,
    connection: string,
    tool: string,
    args: Record<string, unknown>,
    on: { problem(c: string, p: AppProblem | null): void },
  ): Promise<Json> {
    const L = this.limits;
    const label = `${connection}/${tool}`;
    const app = run.app.id;
    const hold = (h: Held): never => {
      run.held = h;
      this.audit(app, run.via, label, `not run: ${h.message}`);
      throw h;
    };
    if (++run.calls > L.callsPerRun)
      throw new Error(`a run may call connections' tools at most ${L.callsPerRun} times`);
    const own = () => this.now() - run.started - run.waited;
    if (own() >= L.wallMs)
      throw new Error(`the run took longer than ${L.wallMs} ms (wall time, not counting asks)`);
    let f: ToolFacts;
    try {
      f = await this.lookup(connection, tool);
    } catch (e) {
      on.problem(connection, problemOf(e, this.now()));
      return hold(fixable(connection, e));
    }
    if (!f.ok) {
      const p =
        f.missing === "connection"
          ? {
              text: `there is no connection "${connection}" any more`,
              fix: `openshrimp connection add ${connection}, or change the app`,
            }
          : {
              text: `${connection} no longer has the tool ${tool}`,
              fix: "the app needs a change (app_edit)",
            };
      on.problem(connection, { ...p, at: this.now() });
      return hold(new Held("problem", `${p.text} (${p.fix})`, connection, p.fix));
    }
    const bad = f.check?.(args);
    if (bad) throw new Error(`${label}: ${bad}`);
    const capped = this.capped(app, connection);
    if (capped) return hold(new Held("cap", capped, connection));
    let asked: string | null = null;
    if (f.setting === "asks") {
      if (run.consent && !run.consentUsed) {
        run.consentUsed = true;
        asked = `yes (pressed on its widget, ${run.consent})`;
      } else {
        const key = `${app}\0${label}`;
        const scheduled = run.via === "schedule" || run.via === "load";
        const quiet = this.quietUntil.get(key) ?? 0;
        if (scheduled && quiet > this.now())
          return hold(
            new Held(
              "not-allowed",
              `not allowed this time: ${label} asks first, and the user said no or did not answer recently`,
              connection,
            ),
          );
        if (this.asks.has(key))
          return hold(
            new Held(
              "not-allowed",
              `not allowed this time: ${label} asks first, and that question is open already`,
              connection,
            ),
          );
        const t0 = this.now();
        const a = await this.ask(run.app, connection, tool, f, args);
        run.waited += this.now() - t0;
        if (!a.yes) {
          if (scheduled) this.quietUntil.set(key, this.now() + L.quietMs);
          return hold(
            new Held(
              "not-allowed",
              `not allowed this time: ${a.why === "time-out" ? "no answer in time (that counts as no)" : a.why === "no" ? "the user said no" : "the question was closed"}`,
              connection,
            ),
          );
        }
        this.quietUntil.delete(key);
        asked = `yes (${a.by})`;
      }
    }
    this.count(app, connection);
    const left = L.wallMs - own();
    if (left <= 0)
      throw new Error(`the run took longer than ${L.wallMs} ms (wall time, not counting asks)`);
    const timeout = Math.min(L.callMs, left);
    const how = asked ? `asked, ${asked}` : f.setting;
    const started = this.now();
    const c = this.o.connections()!;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeout);
    let r: CallToolResult;
    try {
      r = await Promise.race([
        c.call(connection, tool, args, abort.signal),
        new Promise<never>((_, reject) =>
          abort.signal.addEventListener("abort", () =>
            reject(
              new ConnectionProblem(
                `${connection} did not answer in ${timeout / 1000} s`,
                "try again later",
              ),
            ),
          ),
        ),
      ]);
    } catch (e) {
      const ms = this.now() - started;
      if (e instanceof ConnectionProblem) {
        on.problem(connection, problemOf(e, this.now()));
        this.audit(app, run.via, label, `${how} → failed in ${ms} ms: ${e.problem}`);
        run.held = fixable(connection, e);
        throw run.held;
      }
      this.audit(app, run.via, label, `${how} → failed in ${ms} ms: ${problemText(e)}`);
      throw new Error(`${label} failed: ${cut(problemText(e), 300)}`);
    } finally {
      clearTimeout(timer);
    }
    this.audit(
      app,
      run.via,
      label,
      `${how} → ${r.isError ? "the tool's error" : "done"} in ${this.now() - started} ms`,
    );
    on.problem(connection, null);
    return toResult(label, r, L.resultChars);
  }

  /**
   * The handler for a test run's `tools.mcp.call` (at save, `app_test`): nothing in the world
   * changes. A read tool that runs without asking is called for real only when the app's grant
   * for it is approved; everything else returns the manifest's sample (`mcpSamples`), and a tool
   * that changes things is never called (the effect is recorded).
   */
  async testCall(
    m: AppManifest,
    approved: ReadonlySet<string>,
    connection: string,
    tool: string,
    args: Record<string, unknown>,
    effect: (e: { connection: string; tool: string; args: Json; called: boolean }) => void,
  ): Promise<Json> {
    const label = `${connection}/${tool}`;
    const sample = m.mcpSamples?.[label];
    let f: ToolFacts | null = null;
    let problem: string | null = null;
    try {
      f = await this.lookup(connection, tool);
    } catch (e) {
      problem = problemText(e);
    }
    const bad = f?.ok ? f.check?.(args) : null;
    if (bad) throw new Error(`${label}: ${bad}`);
    if (
      f?.ok &&
      f.kind === "read" &&
      f.setting === "runs" &&
      approved.has(`mcp:${label}`) &&
      !this.capped(m.id, connection)
    ) {
      this.count(m.id, connection);
      const c = this.o.connections()!;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), this.limits.callMs);
      try {
        const r = await c.call(connection, tool, args, abort.signal);
        this.audit(m.id, "test", label, `runs (a test run, read) → done`);
        effect({ connection, tool, args: args as Json, called: true });
        return toResult(label, r, this.limits.resultChars);
      } catch (e) {
        problem = problemText(e);
        this.audit(m.id, "test", label, `runs (a test run, read) → failed: ${problem}`);
      } finally {
        clearTimeout(timer);
      }
    }
    effect({ connection, tool, args: args as Json, called: false });
    if (sample) return { data: (sample.data ?? null) as Json, text: sample.text ?? "" };
    if (f?.ok && f.kind === "changes") return { data: null, text: "" };
    throw new Error(
      `${label}: a test run ${problem ? `could not call it (${problem})` : f?.ok && f.kind === "read" && approved.has(`mcp:${label}`) ? "does not call a tool that asks first" : "calls it for real only once the user approved the app"}, so give the manifest "mcpSamples": { "${label}": { "data": … } } with what it returns (look at a real result with connection_call, or app_test on the kept app once it is approved)`,
    );
  }

  /** The CLI answers an app's open ask (`openshrimp app answer <id> yes|no [connection/tool]`). */
  answer(app: string, yes: boolean, tool?: string): { ok: boolean; message: string } {
    const open = [...this.asks.values()].filter(
      (a) => a.app === app && (!tool || `${a.connection}/${a.tool}` === tool),
    );
    if (open.length === 0)
      return {
        ok: false,
        message: `No question of "${app}"${tool ? ` about ${tool}` : ""} is open.`,
      };
    if (open.length > 1)
      return {
        ok: false,
        message: `"${app}" asks about ${open.map((a) => `${a.connection}/${a.tool}`).join(" and ")}: name one (openshrimp app answer ${app} ${yes ? "yes" : "no"} <connection/tool>).`,
      };
    const a = open[0]!;
    a.answer(yes, "the CLI");
    return {
      ok: true,
      message: yes
        ? `Yes: ${a.connection}/${a.tool} runs once for "${app}".`
        : `No: ${a.connection}/${a.tool} does not run for "${app}".`,
    };
  }

  /** The open asks (for `app_list`). */
  openAsks(app: string): string[] {
    return [...this.asks.values()]
      .filter((a) => a.app === app)
      .map((a) => `${a.connection}/${a.tool}`);
  }

  /** Close an app's open asks (paused, removed), or every one (the hub stops): a No. */
  closeAsks(app?: string) {
    for (const a of [...this.asks.values()])
      if (app === undefined || a.app === app) a.answer(false, "");
  }

  /** Why a call may not be made now (a cap), or null. */
  private capped(app: string, connection: string): string | null {
    const L = this.limits;
    const since = this.now() - HOUR;
    const mine = this.recent(`${app}\0${connection}`, since);
    if (mine.length >= L.callsPerHourPerApp)
      return `not allowed this time: the app called ${connection} ${L.callsPerHourPerApp} times in the last hour, the most allowed (next in ${minutes(mine[0]! + HOUR - this.now())})`;
    const all = this.recent(connection, since);
    if (all.length >= L.callsPerHourPerConnection)
      return `not allowed this time: apps called ${connection} ${L.callsPerHourPerConnection} times in the last hour, the most allowed for all apps together (next in ${minutes(all[0]! + HOUR - this.now())})`;
    return null;
  }

  private recent(key: string, since: number): number[] {
    const list = (this.calls.get(key) ?? []).filter((t) => t > since);
    this.calls.set(key, list);
    return list;
  }

  private count(app: string, connection: string) {
    const now = this.now();
    for (const key of [`${app}\0${connection}`, connection])
      this.calls.set(key, [...(this.calls.get(key) ?? []), now]);
  }

  private audit(app: string, via: string, label: string, outcome: string) {
    this.o.log(`audit: connection ${label}: app ${app} (${via}), ${outcome}`);
  }

  /**
   * Ask the person on the app's own card and wait (at most `askMs`). A Yes counts from a source
   * that may approve an outside action; any other Yes gets the calm bubble on that device, and
   * the card stays for an answer that counts. A No counts from anyone who may answer.
   */
  private ask(
    app: McpRun["app"],
    connection: string,
    tool: string,
    facts: { title?: string; entity?: ToolInfo["entity"] },
    args: Record<string, unknown>,
  ): Promise<AskAnswer> {
    const hub = this.o.hub;
    const key = `${app.id}\0${connection}/${tool}`;
    const id = askWidgetId(app.id, connection, tool);
    const owner = `app:${app.id}`;
    const deadline = this.now() + this.limits.askMs;
    const show = (note?: string) => {
      const spec = askSpec(app.manifest, connection, tool, facts.title, args, note, facts.entity);
      const r = hub.show(spec, { id, owner });
      if (!r.ok)
        this.o.log(`app ${app.id}: could not show its ask for ${connection}/${tool}: ${r.error}`);
      return { spec, ok: r.ok };
    };
    return new Promise<AskAnswer>((resolve) => {
      let done = false;
      let waiting: AbortController | null = null;
      let shown = show();
      const finish = (a: AskAnswer) => {
        if (done) return;
        done = true;
        this.asks.delete(key);
        waiting?.abort();
        if (hub.has(id)) hub.dismiss(id);
        this.o.log(
          `app ${app.id}: its ask for ${connection}/${tool}: ${a.yes ? `yes (${a.by})` : a.why}`,
        );
        resolve(a);
      };
      this.asks.set(key, {
        app: app.id,
        connection,
        tool,
        widget: id,
        answer: (yes, by) =>
          finish(yes ? { yes: true, by } : { yes: false, why: by ? "no" : "dismissed" }),
      });
      if (!shown.ok) return finish({ yes: false, why: "dismissed" });
      const loop = async () => {
        while (!done) {
          const left = deadline - this.now();
          if (left <= 0) return finish({ yes: false, why: "time-out" });
          waiting = new AbortController();
          const o = await hub.waitForChoice(id, left, waiting.signal);
          if (done) return;
          if (o.kind === "timeout") return finish({ yes: false, why: "time-out" });
          if (o.kind === "dismissed") return finish({ yes: false, why: "dismissed" });
          if (o.kind !== "chosen") continue;
          // The card must still be the hub's own: an agent with the compose grant may update any
          // widget, and must not be able to turn "No" into a Yes.
          const live = hub.get(id);
          if (
            !live ||
            JSON.stringify(stripState(live.spec)) !== JSON.stringify(stripState(shown.spec))
          ) {
            this.o.log(
              `app ${app.id}: its ask for ${connection}/${tool} was changed by someone else; shown again`,
            );
            shown = show();
            continue;
          }
          const by = o.phone ? `phone ${o.by.name}` : `device ${o.by.name ?? o.by.device}`;
          if (o.value === "no") return finish({ yes: false, why: "no" });
          // The one rule for who may approve (connections/approver.ts), the phone included.
          const source: AnswerSource = o.phone
            ? { kind: "phone", name: o.by.name ?? "phone", trusted: true }
            : {
                kind: "device",
                device: o.by.device,
                encryptedAndPaired: o.encryptedAndPaired === true,
              };
          // A Yes must name what the device or the phone showed (the widget's rev): firmware before
          // talk ownership and an app before it send none, and such a Yes never approves a
          // connection call (#100).
          if (o.rev === undefined) {
            this.o.log(
              `app ${app.id}: a yes for ${connection}/${tool} from ${by} names no revision (older firmware or app): it does not count; the question stays open`,
            );
            if (o.connection !== undefined) hub.talkNoteTo(o.connection, UNNAMED_YES_REFUSED);
            shown = show("Yes from an updated shrimp or the hub");
            continue;
          }
          if (mayApproveOutside(source)) return finish({ yes: true, by });
          this.o.log(
            `app ${app.id}: a yes for ${connection}/${tool} from ${by} does not count (not an encrypted, paired link); the question stays open`,
          );
          if (o.connection !== undefined) hub.talkNoteTo(o.connection, OUTSIDE_YES_REFUSED);
          // Shown again with new content, so the device takes its answer back.
          shown = show("Yes from a paired shrimp or the hub");
        }
      };
      void loop();
    });
  }
}

function stripState(spec: WidgetSpec): unknown {
  const { state: _s, ...rest } = spec as WidgetSpec & { state?: unknown };
  return rest;
}

function minutes(ms: number): string {
  const m = Math.max(1, Math.ceil(ms / 60_000));
  return `${m} minute${m === 1 ? "" : "s"}`;
}

function problemText(e: unknown): string {
  return e instanceof ConnectionProblem ? e.problem : cut((e as Error)?.message ?? String(e), 200);
}

function problemOf(e: unknown, at: number): AppProblem {
  return e instanceof ConnectionProblem
    ? { text: e.problem, fix: e.fix, at }
    : { text: problemText(e), fix: "openshrimp connection list shows why", at };
}

function fixable(connection: string, e: unknown): Held {
  const p = problemOf(e, 0);
  return new Held(
    "problem",
    `${connection} can't be used right now: ${p.text} (the user fixes this at the hub: ${p.fix})`,
    connection,
    p.fix,
  );
}

/** Where a manifest calls a tool: `/functions/<name>/code` (the first function that does). */
function codePath(m: AppManifest, connection: string, tool: string): string {
  const needle = new RegExp(
    `tools\\s*\\??\\.\\s*mcp\\s*\\??\\.\\s*call\\s*\\(\\s*["']${connection}["']\\s*,\\s*["']${tool.replace(/[.]/g, "\\.")}["']`,
  );
  for (const [kind, defs] of [
    ["functions", m.functions ?? {}],
    ["actions", m.actions ?? {}],
  ] as const)
    for (const [name, def] of Object.entries(defs))
      if (needle.test(def.code)) return `/${kind}/${name}/code`;
  return "/grants";
}

/** Whether a run of `fn` may call `tools.mcp`: it does, or it calls other functions of an app that does. */
export function mayCallMcp(m: AppManifest, code: string | undefined): boolean {
  if (!code || !(m.grants ?? []).some((g) => g.startsWith("mcp:"))) return false;
  return /\btools\s*\??\.\s*(mcp|call)\b/.test(code);
}
