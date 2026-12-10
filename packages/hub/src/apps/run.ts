import { createHash, randomBytes } from "node:crypto";
import {
  checkParams,
  formatIssues,
  functionCode,
  functionNames,
  validateWidget,
  type AppManifest,
  type WidgetSpec,
} from "@openshrimp/schema";
import { missingBindings } from "../compile.ts";
import { MAX_STORE_BYTES } from "../data.ts";
import type { ScheduleEntry, ScheduleInput } from "../schedule.ts";
import { mayCallMcp } from "./mcp.ts";
import { getAt, mergePatch, setAt } from "./pointer.ts";
import {
  DEFAULT_LIMITS,
  formatRunError,
  type Json,
  type Limits,
  type RunError,
  type RunResult,
  type Runner,
  type ToolTree,
} from "./sandbox.ts";

/**
 * One run of an app function, and the tools it gets. Shared by real runs (runtime.ts) and test
 * runs at save (validate.ts); only the `Env` differs.
 *
 * **A run is all or nothing.** The function works on a copy of the store and its screen and
 * schedule calls are checked when made (so an error points at the line) but only recorded.
 * When the function returns, the store is written once and the recorded effects are applied in
 * order. When it fails, nothing happened: no half-added reminder, no orphan schedule.
 */

/** Widgets one app may have on the screen at once. */
export const MAX_APP_WIDGETS = 8;
/** `tools.call` nests at most this deep. */
export const MAX_CALL_DEPTH = 3;
/** Runs one invocation may start through `tools.call`, nested ones included. */
export const MAX_CALLS_PER_RUN = 20;
/** The key a `screen.show` without one gets. */
export const DEFAULT_KEY = "main";
/** Schedule ids the runtime keeps for the manifest's own triggers and loads. */
export const RESERVED_SCHEDULE = /^(trigger|load)\./;

const KEY = /^[A-Za-z0-9._:-]{1,64}$/;

export type Store = Record<string, unknown>;

/** A widget an app shows: one of its templates, a key, and that widget's own state. */
export interface Shown {
  template: string;
  key: string;
  state: Record<string, unknown>;
}

export type Effect =
  | ({ kind: "show"; id: string } & Shown)
  | { kind: "dismiss"; key: string; template?: string }
  | { kind: "schedule"; input: ScheduleInput & { id: string } }
  | { kind: "cancel"; id: string }
  /** A test run's `tools.mcp.call`: `called` when a read tool ran for real (else the sample). */
  | { kind: "mcp"; connection: string; tool: string; args: Json; called: boolean };

/** How runs reach the world: the real hub or a draft for test runs. */
export interface Env {
  readonly manifest: AppManifest;
  readonly owner: string;
  readonly timeZone: string;
  readonly runner: Runner;
  now(): number;
  /** Widgets of this app on the screen now, by widget id. */
  showing(): ReadonlyMap<string, Shown>;
  /** A schedule entry of this app, by id. */
  schedule(id: string): ScheduleEntry | undefined;
  /** How many schedule entries this app has. */
  scheduleCount(): number;
  /** Every schedule entry of this app. */
  scheduleList(): ScheduleEntry[];
  /** Check a schedule entry without storing it (throws a readable error). */
  checkSchedule(input: ScheduleInput): ScheduleEntry;
  limits?: Partial<Limits>;
  /** `tools.mcp.call` (#139): the hub's connections, after the grant check below. */
  mcp?: (connection: string, tool: string, args: Record<string, unknown>) => Promise<Json>;
  /** The wall time of a run that may call `tools.mcp` (`MCP_LIMITS.wallMs` plus the ask's wait). */
  mcpWallMs?: number;
}

/** The store and effects of one run (and of the `tools.call` runs inside it). */
export class Tx {
  effects: Effect[] = [];
  dirty = false;
  /** `tools.call` runs in flight: each works on a fork that replaces the store when it ends. */
  calling = 0;
  constructor(public doc: Store) {}

  fork(): Tx {
    return new Tx(structuredClone(this.doc));
  }

  adopt(child: Tx) {
    this.doc = child.doc;
    this.dirty ||= child.dirty;
    this.effects.push(...child.effects);
  }
}

/** Why a function runs; `ctx.via`. */
export type Via = "action" | "schedule" | "event" | "load" | "call" | "test";

export interface Invocation {
  fn: string;
  params: Json;
  via: Via;
  /** More for `ctx` (`schedule: { id, due, late }`). */
  ctx?: Record<string, Json>;
  /**
   * The run was started by a press on the app's own widget on a shrimp whose Yes counts for an
   * outside action (who): the consent for one call of a tool that asks (#139).
   */
  consent?: string;
}

/** A run's outcome, with what it did. */
export type RunReport = RunResult & { effects: Effect[] };

/** The widget id for an app's template and key: readable, stable, ≤ 64 characters. */
export function widgetId(app: string, template: string, key: string): string {
  const id = `${app}.${template}.${key}`;
  if (id.length <= 64) return id;
  const hash = createHash("sha256").update(`${template}\0${key}`).digest("hex");
  return `${app}.${hash.slice(0, 63 - app.length)}`;
}

export function storeBytes(doc: Store): number {
  return Buffer.byteLength(JSON.stringify(doc, null, 2) + "\n");
}

/** A template with a show's state: the widget to put on the screen, or what is wrong with it. */
export function buildWidget(
  manifest: AppManifest,
  template: string,
  state: Record<string, unknown>,
):
  | { ok: true; spec: WidgetSpec & { state: Record<string, unknown> } }
  | { ok: false; error: string } {
  const t =
    manifest.widgets && Object.hasOwn(manifest.widgets, template)
      ? manifest.widgets[template]
      : undefined;
  if (!t)
    return {
      ok: false,
      error: `there is no template "${template}" (the app has ${Object.keys(manifest.widgets ?? {}).join(", ") || "none"})`,
    };
  const spec = { ...structuredClone(t), state: { ...t.state, ...state } };
  const r = validateWidget(spec);
  if (!r.ok)
    return { ok: false, error: formatIssues(r.issues.filter((i) => i.severity === "error")) };
  const missing = missingBindings(spec, spec.state);
  if (missing.length) return { ok: false, error: missing.join("; ") };
  return { ok: true, spec };
}

/** Shared by a run and the `tools.call` runs inside it. */
interface Budget {
  calls: number;
  /** The top run's wall deadline (epoch ms on the runtime's clock). */
  deadline: number;
  /**
   * CPU milliseconds the `tools.call` runs may still use, all of them together. Without one pool,
   * each of the 20 calls a run may make had its own CPU limit, so one run (or one test run at
   * save) could compute twenty times longer than the limit says.
   */
  cpuLeft: number;
}

/** Run one function of the app on `tx`. Nested `tools.call` runs share the budget. */
export async function execute(
  env: Env,
  tx: Tx,
  inv: Invocation,
  budget?: Budget,
  depth = 0,
  /** Limits for this run only (a call's share of the CPU pool). */
  own?: Partial<Limits>,
): Promise<RunReport> {
  const code = functionCode(env.manifest, inv.fn);
  if (code === undefined) {
    const error: RunError = {
      kind: "runtime",
      message: `the app has no function "${inv.fn}" (it has ${functionNames(env.manifest).join(", ") || "none"})`,
    };
    return { ok: false, error, stats: { ms: 0, cpuMs: 0, toolCalls: 0 }, logs: [], effects: [] };
  }
  const now = env.now();
  const cpuMs = env.limits?.cpuMs ?? DEFAULT_LIMITS.cpuMs;
  // A run that may call a connection's tool waits for the outside world: it gets longer.
  const wallMs =
    env.mcpWallMs !== undefined && mayCallMcp(env.manifest, code)
      ? Math.max(env.mcpWallMs, env.limits?.wallMs ?? 0)
      : (env.limits?.wallMs ?? DEFAULT_LIMITS.wallMs);
  const shared = budget ?? { calls: 0, deadline: now + wallMs, cpuLeft: cpuMs };
  const first = tx.effects.length;
  const nestedLogs: string[] = [];
  // A run's calls take turns: each one starts from the store as the one before it left it (two
  // at once would each fork the same store and the second would undo the first).
  let turn: Promise<unknown> = Promise.resolve();
  const tools = makeTools(env, tx, (fn, params) => {
    const mine = turn.then(async () => {
      if (depth + 1 >= MAX_CALL_DEPTH) throw new Error(`calls nest at most ${MAX_CALL_DEPTH} deep`);
      if (++shared.calls > MAX_CALLS_PER_RUN)
        throw new Error(`a run may call at most ${MAX_CALLS_PER_RUN} functions`);
      if (shared.cpuLeft < 1)
        throw new Error(
          `the functions it calls computed for more than ${cpuMs} ms in all; is there a loop that never ends?`,
        );
      const child = tx.fork();
      tx.calling++;
      let r: RunReport;
      try {
        const limits = { cpuMs: Math.ceil(shared.cpuLeft) };
        r = await execute(env, child, { fn, params, via: "call" }, shared, depth + 1, limits);
      } finally {
        tx.calling--;
      }
      shared.cpuLeft -= r.stats.cpuMs;
      nestedLogs.push(...r.logs.map((l) => `${fn}: ${l}`));
      if (!r.ok) throw new Error(`${fn} failed: ${formatRunError(r.error)}`);
      tx.adopt(child);
      return r.result;
    });
    turn = mine.catch(() => {});
    return mine;
  });
  const ctx = { now, timeZone: env.timeZone, app: env.manifest.id, via: inv.via, ...inv.ctx };
  const r = await env.runner.run(code, {
    params: inv.params,
    ctx,
    tools,
    timeZone: env.timeZone,
    limits: { ...env.limits, ...own, wallMs: Math.max(1, shared.deadline - now) },
  });
  const logs = [...r.logs, ...nestedLogs];
  return { ...r, logs, effects: r.ok ? tx.effects.slice(first) : [] };
}

/** The `tools` object a function gets: only the namespaces the app was granted, and `call`. */
function makeTools(env: Env, tx: Tx, call: (fn: string, params: Json) => Promise<Json>): ToolTree {
  const m = env.manifest;
  const grants = new Set(m.grants ?? []);
  const fnNames = functionNames(m);
  const needFn = (fn: unknown): string => {
    if (typeof fn !== "string" || !fnNames.includes(fn))
      throw new Error(
        `${JSON.stringify(fn)} is not a function of this app (it has ${fnNames.join(", ")})`,
      );
    return fn;
  };
  const tree: ToolTree = {
    call: async (fn, params) => {
      const name = needFn(fn);
      const action = m.actions?.[name];
      if (action) {
        const errors = checkParams(action.params ?? {}, params ?? {});
        if (errors.length) throw new Error(`${name}: ${errors.join(" ")}`);
      }
      return call(name, (params ?? {}) as Json);
    },
  };

  if (grants.has("store"))
    tree.store = {
      get: async (path) => getAt(tx.doc, path) as Json,
      set: async (path, value) => {
        if (value === undefined) throw new Error("set needs a value (null to clear it)");
        write((doc) => setAt(doc, path, value));
      },
      patch: async (path, value) => {
        write((doc) => setAt(doc, path, mergePatch(getAt(doc, path), value)));
      },
    };

  function write(change: (doc: Store) => Store) {
    if (tx.calling)
      throw new Error(
        "a tools.call is still running and its store would replace this change; await the call first",
      );
    const next = change(structuredClone(tx.doc));
    const bytes = storeBytes(next);
    if (bytes > MAX_STORE_BYTES)
      throw new Error(
        `the store would be ${bytes} bytes, more than the ${MAX_STORE_BYTES} allowed`,
      );
    tx.doc = next;
    tx.dirty = true;
  }

  const mcpGrants = [...grants].filter((g) => g.startsWith("mcp:"));
  if (mcpGrants.length)
    tree.mcp = {
      call: async (connection: Json, tool: Json, args: Json) => {
        if (typeof connection !== "string" || typeof tool !== "string")
          throw new Error(
            'tools.mcp.call takes (connection, tool, { arguments }) with the names as strings, e.g. tools.mcp.call("mail", "list_unread", {})',
          );
        if (!grants.has(`mcp:${connection}/${tool}`))
          throw new Error(
            `this app may not call ${connection}/${tool}: its code names ${mcpGrants.map((g) => g.slice(4)).join(", ")} (as plain strings in tools.mcp.call), and only those`,
          );
        if (
          args !== undefined &&
          (typeof args !== "object" || args === null || Array.isArray(args))
        )
          throw new Error("the arguments of tools.mcp.call are an object, e.g. { max: 10 }");
        if (!env.mcp) throw new Error("this hub has no connections");
        return env.mcp(connection, tool, (args ?? {}) as Record<string, unknown>);
      },
    };

  if (grants.has("screen"))
    tree.screen = {
      show: async (template, opts) => {
        const o = (opts ?? {}) as { key?: unknown; state?: unknown };
        if (typeof o !== "object" || Array.isArray(o))
          throw new Error(`show takes (template, { key, state })`);
        const key = keyOf(o.key);
        if (
          o.state !== undefined &&
          (typeof o.state !== "object" || o.state === null || Array.isArray(o.state))
        )
          throw new Error("state is an object of the values the template's $state reads");
        const state = (o.state ?? {}) as Record<string, unknown>;
        const built = buildWidget(m, String(template), state);
        if (!built.ok) throw new Error(built.error);
        const id = widgetId(m.id, String(template), key);
        const live = shownNow(env, tx);
        if (!live.has(id) && live.size >= MAX_APP_WIDGETS)
          throw new Error(
            `the app already shows ${MAX_APP_WIDGETS} widgets; dismiss one (screen.dismiss(key)) first`,
          );
        tx.effects.push({ kind: "show", id, template: String(template), key, state });
        return { id };
      },
      dismiss: async (key, template) => {
        if (template !== undefined && typeof template !== "string")
          throw new Error("dismiss takes (key) or (key, template)");
        tx.effects.push({ kind: "dismiss", key: keyOf(key), ...(template ? { template } : {}) });
      },
    };

  if (grants.has("schedule")) {
    const add = (
      kind: "at" | "once" | "every",
      when: unknown,
      fn: unknown,
      params: unknown,
      opts: unknown,
    ) => {
      const o = (opts ?? {}) as { id?: unknown; repeat?: unknown };
      if (typeof o !== "object" || Array.isArray(o))
        throw new Error(
          `${kind} takes (when, function, params, { id${kind === "at" ? ", repeat" : ""} })`,
        );
      if (o.repeat !== undefined && kind !== "at")
        throw new Error(`repeat goes with schedule.at, not schedule.${kind}`);
      const target = needFn(fn);
      const id = o.id === undefined ? `s-${randomBytes(4).toString("hex")}` : String(o.id);
      if (RESERVED_SCHEDULE.test(id))
        throw new Error(`schedule ids starting with "trigger." or "load." are the manifest's own`);
      const input = {
        owner: env.owner,
        id,
        target,
        ...(params === undefined || params === null ? {} : { params }),
        ...(kind === "every"
          ? { every: when as number | string }
          : { at: when as number | string, ...(o.repeat ? { repeat: o.repeat as "daily" } : {}) }),
      };
      env.checkSchedule(input);
      const pending = new Set(
        tx.effects.flatMap((e) => (e.kind === "schedule" ? [e.input.id] : [])),
      );
      if (!env.schedule(id) && !pending.has(id) && env.scheduleCount() + pending.size >= 500)
        throw new Error("the app has 500 schedules, the most allowed");
      tx.effects.push({ kind: "schedule", input });
      return id;
    };
    tree.schedule = {
      at: async (when, fn, params, opts) => add("at", when, fn, params, opts),
      once: async (when, fn, params, opts) => add("once", when, fn, params, opts),
      every: async (interval, fn, params, opts) => add("every", interval, fn, params, opts),
      cancel: async (id) => {
        if (typeof id !== "string") throw new Error("cancel takes the schedule's id");
        const pending = tx.effects.some((e) => e.kind === "schedule" && e.input.id === id);
        tx.effects.push({ kind: "cancel", id });
        return pending || env.schedule(id) !== undefined;
      },
      get: async (id) => {
        if (typeof id !== "string") throw new Error("get takes the schedule's id");
        const e = currentSchedules(env, tx).find((x) => x.id === id);
        return e ? scheduleView(e) : null;
      },
      list: async () => currentSchedules(env, tx).map(scheduleView),
    };
  }
  return tree;
}

/** The app's schedules as they will be once this run's schedule and cancel calls apply, soonest first. */
function currentSchedules(env: Env, tx: Tx): ScheduleEntry[] {
  const all = new Map(env.scheduleList().map((e) => [e.id, e]));
  for (const e of tx.effects)
    if (e.kind === "schedule") all.set(e.input.id, env.checkSchedule(e.input));
    else if (e.kind === "cancel") all.delete(e.id);
  return [...all.values()].sort((a, b) => a.next - b.next || a.id.localeCompare(b.id));
}

/** A schedule entry as `tools.schedule.get/list` return it. */
function scheduleView(e: ScheduleEntry): Json {
  return {
    id: e.id,
    fn: e.target,
    next: e.next,
    ...(e.repeat ? { at: e.at as string, repeat: e.repeat } : {}),
    ...(e.every !== undefined ? { every: e.every } : {}),
    ...(e.params !== undefined ? { params: e.params as Json } : {}),
    // It failed MAX_TRIES times: a one-off is parked (kept, no longer firing).
    ...(e.missed ? { missed: { due: e.missed.due, error: e.missed.error } } : {}),
    ...(e.parked ? { parked: true } : {}),
  };
}

/** What the screen will hold once the effects so far are applied (for counting). */
function shownNow(env: Env, tx: Tx): Map<string, Shown> {
  const out = new Map(env.showing());
  for (const e of tx.effects)
    if (e.kind === "show") out.set(e.id, e);
    else if (e.kind === "dismiss")
      for (const [id, s] of out)
        if (s.key === e.key && (!e.template || s.template === e.template)) out.delete(id);
  return out;
}

function keyOf(key: unknown): string {
  if (key === undefined || key === null) return DEFAULT_KEY;
  const k = typeof key === "number" ? String(key) : key;
  if (typeof k !== "string" || !KEY.test(k))
    throw new Error(
      `a key is 1 to 64 letters, digits, ".", "_", ":" or "-" (e.g. an item's id), not ${JSON.stringify(key)}`,
    );
  return k;
}
