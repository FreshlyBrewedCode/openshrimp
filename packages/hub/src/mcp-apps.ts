import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { checkManifest, type AppManifest, type ParamSpec } from "@openshrimp/schema";
import { z } from "zod";
import { buildWidget, type Effect } from "./apps/run.ts";
import {
  actionToolName,
  HOME_APP_REFUSED,
  grantWords,
  type AppInfo,
  type AppRuntime,
  type KeepResult,
} from "./apps/runtime.ts";
import { formatRunError } from "./apps/sandbox.ts";
import type { TestRun } from "./apps/validate.ts";
import { systemClock, type Clock, type Hub } from "./hub.ts";

/**
 * The MCP tools for apps (ADR 0007, #40), for tokens with the compose grant.
 *
 * Token cost decides the shape (ADR 0006: the playtest found `show` alone costs ~1,500 tokens in
 * every session):
 *
 * - **Actions as tools, up to a budget.** The actions of running apps become tools of their own
 *   (`reminders_add`, typed params, the app's words), built-in apps first, at most
 *   `ACTION_TOOL_BUDGET`. A model then needs one call and no lookup for the common case. Past
 *   the budget, and for an app kept in this very session (a client reads the tool list once, and
 *   this stateless server cannot announce changes), `app_list` + `app_call` reach every action.
 * - **Building tools are few and short.** The manifest format is not in any description: it is
 *   what `guide {topic: "app"}` returns (mcp.ts), so it costs nothing until a model is about to
 *   build an app.
 *
 * Measured sizes: docs/agents/apps.md ("The tools as a model sees them").
 */

/** Action tools in the tool list, at most. */
export const ACTION_TOOL_BUDGET = 8;
/** Drafts remembered (per token and app id) between `app_define` and `app_keep`. */
const MAX_DRAFTS = 20;
const DRAFT_TTL_MS = 6 * 3600_000;

export const APP_TOOLS = [
  "app_list",
  "app_call",
  "app_define",
  "app_test",
  "app_keep",
  "app_edit",
  "app_pause",
  "app_remove",
] as const;

/** Shown to a model in the MCP instructions when the hub runs apps. */
export const APPS_INSTRUCTIONS = `For anything that should keep going after this conversation (a reminder, a countdown, a daily nudge), use an app: an existing app's action first (reminders_add for reminders: one app, many items; app_list for the others), and build a new app (guide topic app) only when none fits and the user wants it kept; then tell them what it may do.`;

const Id = z.string().min(1).max(32);
const Obj = z.record(z.string(), z.unknown());
const CallArgs = z.strictObject({
  app: Id.describe('The app\'s id, e.g. "reminders".'),
  action: z.string().min(1).max(40).describe('The action, e.g. "add".'),
  params: Obj.optional().describe("The action's params (app_list shows them)."),
});
const DefineArgs = z.strictObject({
  manifest: Obj.describe("The app manifest (see guide, topic app)."),
});
const TestArgs = z.strictObject({
  app: Id.describe("A draft you defined, or a kept app."),
  function: z.string().min(1).max(40).describe("A function or action of the app."),
  params: Obj.optional(),
  show: z.boolean().optional().describe("Also preview its widgets on the screen."),
});
const KeepArgs = z.strictObject({
  id: Id.optional().describe("The id of the draft you last defined."),
  manifest: Obj.optional().describe("Or a whole manifest."),
});
const EditArgs = z.strictObject({
  id: Id,
  patch: Obj.describe(
    'A JSON merge patch on the manifest, e.g. {"functions":{"fire":{"code":"…"}}}.',
  ),
});
const PauseArgs = z.strictObject({
  id: Id,
  resume: z.boolean().optional().describe("Resume instead."),
});
const RemoveArgs = z.strictObject({ id: Id });
const NoArgs = z.strictObject({});

const ARGS: Record<(typeof APP_TOOLS)[number], z.ZodType> = {
  app_list: NoArgs,
  app_call: CallArgs,
  app_define: DefineArgs,
  app_test: TestArgs,
  app_keep: KeepArgs,
  app_edit: EditArgs,
  app_pause: PauseArgs,
  app_remove: RemoveArgs,
};

const DESCRIPTIONS: Record<(typeof APP_TOOLS)[number], string> = {
  app_list:
    "The apps the shrimp keeps running for the user: what each does and its actions with their params. Use an existing app's action before building a new app; one app holds many items.",
  app_call:
    "Call an app's action (app_list shows them). An action with a tool of its own (reminders_add) is the same thing.",
  app_define:
    "Check a new app (or a new version): validates and test-runs the manifest; nothing is kept. Errors say where and what to change: fix them and define again.",
  app_test:
    "Run one function of a draft or kept app on a scratch copy: its result, logs, what it would show and schedule, the store after.",
  app_keep:
    "Keep an app when the user wants it kept: the draft you defined (by id) or a manifest. It starts running; the answer says what it may do: tell the user.",
  app_edit:
    "Change a kept app with a JSON merge patch on its manifest: a new version; its store stays.",
  app_pause: "Pause a kept app (widgets leave, schedules wait), or resume it.",
  app_remove: "Remove a kept app for good, with its data. Only when the user asks.",
};

type Json = Record<string, unknown>;

/**
 * A free-form object as Zod writes it (`propertyNames: {type: string}`, `additionalProperties:
 * {}`) says nothing JSON Schema doesn't assume; dropped, as every session pays for the bytes.
 */
function compact(s: Json): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === "propertyNames" && JSON.stringify(v) === '{"type":"string"}') continue;
    if (k === "additionalProperties" && JSON.stringify(v) === "{}") continue;
    out[k] =
      k === "properties" && v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v as Json).map(([p, d]) => [p, compact(d as Json)]))
        : v;
  }
  return out;
}

function inputSchema(schema: z.ZodType): Json {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: "input" }) as Json;
  return compact({ ...rest, type: "object" });
}

const text = (t: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError: true } : {}),
});

export { actionToolName };

/** An action tool: a running app's action as a tool of its own. */
interface ActionTool {
  name: string;
  app: string;
  action: string;
  description: string;
  inputSchema: Json;
}

/** "text: string ≤40, at: string, repeat?: daily|weekdays", for app_list. */
function signature(params: Record<string, ParamSpec>): string {
  return Object.entries(params)
    .map(([k, s]) => {
      const type = s.enum
        ? s.enum.map((v) => (typeof v === "string" ? v : String(v))).join("|")
        : s.type === "array" && s.items
          ? `${s.items.type}[]`
          : s.type;
      const limits = [
        s.maxLength !== undefined ? `≤${s.maxLength}` : "",
        s.min !== undefined ? `≥${s.min}` : "",
        s.max !== undefined && s.type !== "string" ? `≤${s.max}` : "",
      ].join("");
      return `${k}${s.optional ? "?" : ""}: ${type}${limits ? ` ${limits}` : ""}`;
    })
    .join(", ");
}

/** An effect in a test run's answer: short. */
function effectLine(e: Effect): Json {
  switch (e.kind) {
    case "show":
      return { show: e.template, key: e.key, state: e.state };
    case "dismiss":
      return { dismiss: e.key, ...(e.template ? { template: e.template } : {}) };
    case "schedule":
      return {
        schedule: e.input.id,
        run: e.input.target,
        ...(e.input.every !== undefined ? { every: e.input.every } : { at: e.input.at }),
        ...(e.input.repeat ? { repeat: e.input.repeat } : {}),
        ...(e.input.params !== undefined ? { params: e.input.params } : {}),
      };
    case "cancel":
      return { cancel: e.id };
    case "mcp":
      return {
        mcp: `${e.connection}/${e.tool}`,
        args: e.args,
        ran: e.called ? "for real (a read tool, approved)" : "no: a test run used the sample",
      };
  }
}

function runLine(r: TestRun): string {
  const answer = r.fn === "answer" || r.via === "event" ? ` ${JSON.stringify(r.params)}` : "";
  return `${r.fn}${answer}: ${r.ok ? "ok" : `failed: ${formatRunError(r.error!)}`}`;
}

/** The app tools, bound to the runtime; one per hub (drafts live here, in memory). */
export class AppTools {
  private readonly drafts = new Map<string, { manifest: Json; at: number }>();

  constructor(
    readonly apps: AppRuntime,
    private readonly hub: Hub,
    private readonly clock: Clock = systemClock,
  ) {}

  /**
   * The tools for a compose token: the app tools, then running apps' actions up to the budget.
   * `brain`: the hub's own brain, the only caller for apps that reach the home (`usesHome`).
   */
  tools(reserved: readonly string[], brain = false) {
    const base = APP_TOOLS.map((name) => ({
      name,
      description: DESCRIPTIONS[name],
      inputSchema: inputSchema(ARGS[name]),
    }));
    const actions = this.actionTools(reserved)
      .filter((t) => brain || !this.apps.usesHome(t.app))
      .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    return [...base, ...actions];
  }

  /** Running apps' actions as tools: built-in apps first, then by id; at most the budget. */
  actionTools(reserved: readonly string[]): ActionTool[] {
    return [...this.actionNames(reserved).values()]
      .filter((t) => t.running)
      .slice(0, ACTION_TOOL_BUDGET);
  }

  /** Whether a name is a running app's action tool right now (the brain runs those without asking). */
  isActionTool(name: string): boolean {
    return this.actionTools([]).some((t) => t.name === name);
  }

  /**
   * Every kept app's actions by tool name, in one order for the tool list and for calls, so a
   * name means the same action in both: running apps first, built-in apps first, then by id;
   * the first to take a name keeps it (`keep` refuses a clash; this settles older data).
   */
  private actionNames(reserved: readonly string[]): Map<string, ActionTool & { running: boolean }> {
    // app_guide: the old name of `guide {topic: "app"}`, still answered (mcp.ts).
    // Reserve both page tools here so app_list and app_keep never advertise a shadow tool.
    const taken = new Set<string>([
      ...reserved,
      ...APP_TOOLS,
      "app_guide",
      "send_page",
      "live_page",
    ]);
    const apps = this.apps
      .list()
      .filter((a) => a.state !== "broken")
      .map((a) => ({ ...a, running: a.state === "running" }))
      .sort(
        (a, b) =>
          Number(b.running) - Number(a.running) ||
          Number(b.builtIn) - Number(a.builtIn) ||
          a.id.localeCompare(b.id),
      );
    const out = new Map<string, ActionTool & { running: boolean }>();
    for (const app of apps)
      for (const action of app.actions) {
        const name = actionToolName(app.id, action.name);
        if (!name || taken.has(name) || out.has(name)) continue;
        out.set(name, {
          name,
          app: app.id,
          action: action.name,
          description: `${app.title}: ${action.description}`,
          inputSchema: action.inputSchema,
          running: app.running,
        });
      }
    return out;
  }

  /** Handle a tool call; undefined when the name is not an app tool. */
  async call(
    name: string,
    args: unknown,
    who: { owner: string; reserved: readonly string[]; brain?: boolean },
  ): Promise<CallToolResult | undefined> {
    if ((APP_TOOLS as readonly string[]).includes(name)) {
      const tool = name as (typeof APP_TOOLS)[number];
      const a = ARGS[tool].safeParse(args ?? {});
      if (!a.success)
        return text(
          a.error.issues
            .map((i) => `Error at ${i.path.join(".") || "arguments"}: ${i.message}`)
            .join("\n"),
          true,
        );
      return this.run(tool, a.data as Json, who.owner, who.brain === true);
    }
    // Any kept app's action by its tool name, also one past the budget or of a paused app (a
    // client keeps the tool list it read at the start): the runtime then says what is wrong.
    const tool = this.actionNames(who.reserved).get(name);
    if (tool && !who.brain && this.apps.usesHome(tool.app)) return text(HOME_APP_REFUSED, true);
    return tool ? this.callAction(tool.app, tool.action, args) : undefined;
  }

  private async run(
    tool: (typeof APP_TOOLS)[number],
    a: Json,
    owner: string,
    brain: boolean,
  ): Promise<CallToolResult> {
    const target = a.app ?? a.id;
    if (!brain && typeof target === "string" && this.apps.usesHome(target))
      return text(HOME_APP_REFUSED, true);
    const noHome = !brain;
    switch (tool) {
      case "app_list":
        return text(JSON.stringify(this.listing()));
      case "app_call":
        return this.callAction(a.app as string, a.action as string, a.params ?? {});
      case "app_define":
        return this.define(a.manifest as Json, owner, noHome);
      case "app_test":
        return this.test(a as z.infer<typeof TestArgs>, owner);
      case "app_keep": {
        const manifest =
          (a.manifest as Json | undefined) ??
          (typeof a.id === "string" ? this.draft(owner, a.id) : undefined);
        if (!manifest)
          return text(
            a.id === undefined
              ? "Pass the id of an app you defined (app_define), or a manifest."
              : `You have no draft "${String(a.id)}": app_define it first, or pass the manifest.`,
            true,
          );
        const r = await this.apps.keep(manifest, { noHome });
        if (r.ok) this.drafts.delete(draftKey(owner, r.id));
        return this.kept(r);
      }
      case "app_edit":
        return this.kept(await this.apps.edit(a.id as string, a.patch, { noHome }));
      case "app_pause": {
        const id = a.id as string;
        const r = a.resume ? await this.apps.resume(id) : await this.apps.pause(id);
        if (!r.ok) return text(r.error, true);
        return text(
          a.resume
            ? `Resumed "${id}": its widgets are back and what came due meanwhile fires now.`
            : `Paused "${id}": its widgets left the screen, its schedules wait and its actions are refused until it is resumed.`,
        );
      }
      case "app_remove": {
        const r = await this.apps.remove(a.id as string);
        return r.ok
          ? text(`Removed "${String(a.id)}": its widgets, schedules and data are gone.`)
          : text(r.error, true);
      }
    }
  }

  /** `app_list`: compact, for a model's context. */
  private listing() {
    const tools = new Map(this.actionTools([]).map((t) => [`${t.app}.${t.action}`, t.name]));
    return {
      apps: this.apps.list().map((app: AppInfo) => {
        const m = this.apps.get(app.id)?.manifest;
        const lastError = app.lastRun && !app.lastRun.ok ? app.lastRun : undefined;
        return {
          id: app.id,
          title: app.title,
          description: app.description,
          ...(app.builtIn ? { builtIn: true } : {}),
          ...(app.state === "broken"
            ? {
                broken: `${app.errors?.slice(0, 5).join("; ")}. It does not run; ${app.builtIn ? "a bug in the hub" : `repair it with app_edit (its store and schedules are kept)`}`,
              }
            : {}),
          ...(app.paused ? { paused: true } : {}),
          ...(app.pending.length
            ? {
                waiting: `for the user to approve ${app.pending.join(", ")} (openshrimp app approve ${app.id})`,
              }
            : {}),
          ...(app.problems?.length
            ? {
                problem: `${app.problems.join("; ")}. Its widgets show it; the user fixes this at the hub, not you`,
              }
            : {}),
          ...(app.asking?.length ? { asking: `the user about ${app.asking.join(", ")}` } : {}),
          actions: Object.fromEntries(
            app.actions.map((act) => [
              act.name,
              `(${signature(m?.actions?.[act.name]?.params ?? {})}) ${act.description}${tools.has(`${app.id}.${act.name}`) ? ` [tool ${tools.get(`${app.id}.${act.name}`)}]` : ""}`,
            ]),
          ),
          showing: app.showing,
          schedules: app.schedules,
          ...(lastError
            ? {
                lastError: lastError.note ?? `${lastError.fn}: ${formatRunError(lastError.error!)}`,
              }
            : {}),
          ...(app.missed.length
            ? {
                missed: app.missed.map(
                  (m) =>
                    `${m.fn} (schedule ${m.id}, due ${new Date(m.due).toISOString()}) failed ${m.tries} times: ${m.error}${m.parked ? "; parked: it fires again when the app is changed" : ""}`,
                ),
              }
            : {}),
        };
      }),
    };
  }

  private async callAction(app: string, action: string, params: unknown): Promise<CallToolResult> {
    const r = await this.apps.call(app, action, params);
    if (!r.ok) return text(r.error, true);
    const logs = r.logs.length ? `\nlogs:\n${r.logs.join("\n")}` : "";
    return text(`${r.result === undefined ? "Done." : JSON.stringify(r.result)}${logs}`);
  }

  private async define(manifest: Json, owner: string, noHome: boolean): Promise<CallToolResult> {
    const v = await this.apps.validate(manifest, { noHome });
    const warnings = v.warnings.length ? `\nWarnings:\n${v.warnings.join("\n")}` : "";
    if (!v.ok || !v.manifest) {
      const logs = v.testRuns
        .filter((r) => !r.ok && r.logs.length)
        .map((r) => `${r.fn} logged: ${r.logs.join(" | ")}`);
      return text(
        `Not valid yet (${v.errors.length} to fix):\n${v.errors.join("\n")}${logs.length ? `\n${logs.join("\n")}` : ""}${warnings}`,
        true,
      );
    }
    const m = v.manifest;
    if (this.apps.isBuiltin(m.id))
      return text(
        `"${m.id}" is built into the hub and cannot be changed; use its actions, or give your app another id.`,
        true,
      );
    this.remember(owner, m.id, manifest);
    const kept = this.apps.has(m.id);
    return text(
      [
        `Valid: "${m.id}" (${m.title}). Test runs: ${v.testRuns.map(runLine).join("; ") || "none"}.`,
        `It would ${this.words(m.grants ?? [])}.`,
        `Nothing is kept yet${kept ? ` (the kept version is unchanged)` : ""}: when the user wants it, app_keep {"id":"${m.id}"}.`,
      ].join("\n") + warnings,
    );
  }

  private async test(a: z.infer<typeof TestArgs>, owner: string): Promise<CallToolResult> {
    const draft = this.draft(owner, a.app);
    const target = draft ?? (this.apps.has(a.app) ? a.app : undefined);
    if (target === undefined)
      return text(
        `No draft or kept app "${a.app}": app_define it first (or app_list for the kept ones).`,
        true,
      );
    const r = await this.apps.testRun(target, a.function, (a.params ?? {}) as never);
    if (!r.ok) return text(r.error, true);
    const run = r.run;
    const out: Json = {
      ok: run.ok,
      ...(run.ok ? { result: run.result ?? null } : { error: formatRunError(run.error!) }),
      ...(run.logs.length ? { logs: run.logs } : {}),
      would: run.effects.map(effectLine),
      store: r.store,
    };
    if (a.show && run.ok) {
      const manifest: AppManifest | undefined = draft
        ? checkManifest(draft).manifest
        : this.apps.get(a.app)?.manifest;
      const shown: string[] = [];
      for (const e of run.effects)
        if (e.kind === "show" && manifest) {
          const built = buildWidget(manifest, e.template, e.state);
          if (!built.ok) continue;
          // A preview is over once seen: putting it away dismisses it (ADR 0017).
          const s = this.hub.show(built.spec, { owner, finished: true });
          if (s.ok) shown.push(s.id);
        }
      out.previewed = shown;
      if (shown.length)
        out.note = "Previews are yours: put them away (put_away) when the user has seen them.";
    }
    return text(JSON.stringify(out), !run.ok);
  }

  private kept(r: KeepResult): CallToolResult {
    if (!r.ok) {
      const warnings = r.validation.warnings.length
        ? `\nWarnings:\n${r.validation.warnings.join("\n")}`
        : "";
      return text(`Not kept.\n${r.error}${warnings}`, true);
    }
    const info = this.apps.list().find((a) => a.id === r.id);
    const approved = r.grants.filter((g) => !r.pending.includes(g));
    const lines = [
      `Kept "${r.id}"${info ? ` (${info.title})` : ""}, version ${r.version}. It may ${this.words(approved)}: tell the user.`,
    ];
    if (r.pending.length)
      lines.push(
        `It does not run yet: it also wants to ${this.words(r.pending)}, which the user approves with: openshrimp app approve ${r.id}. Tell them.`,
      );
    const actions = info?.actions ?? [];
    if (actions.length) {
      const own = this.actionTools([]).filter((t) => t.app === r.id);
      lines.push(
        `Its actions: ${actions.map((a) => a.name).join(", ")}. Call them with app_call now${own.length ? `; in a new session they are also tools of their own (${own.map((t) => t.name).join(", ")})` : ""}.`,
      );
    }
    return text(lines.join("\n"));
  }

  /** Grants in words; a connection's tool as the hub last saw it ("read from mail (…)"). */
  private words(grants: readonly string[]): string {
    return grantWords(grants, (g) => this.apps.mcp.grantWords(g));
  }

  // ---------- drafts ----------

  private remember(owner: string, id: string, manifest: Json) {
    const now = this.clock.now();
    for (const [k, d] of this.drafts) if (now - d.at > DRAFT_TTL_MS) this.drafts.delete(k);
    this.drafts.delete(draftKey(owner, id));
    this.drafts.set(draftKey(owner, id), { manifest: structuredClone(manifest), at: now });
    while (this.drafts.size > MAX_DRAFTS) this.drafts.delete(this.drafts.keys().next().value!);
  }

  private draft(owner: string, id: string): Json | undefined {
    const d = this.drafts.get(draftKey(owner, id));
    if (!d || this.clock.now() - d.at > DRAFT_TTL_MS) return undefined;
    return structuredClone(d.manifest);
  }
}

const draftKey = (owner: string, id: string) => `${owner}\u0000${id}`;
