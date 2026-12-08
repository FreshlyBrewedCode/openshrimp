/**
 * The sandbox contract for app functions (ADR 0007, spike #29): what a runner takes and returns,
 * the guest prelude, the limits and the error shapes. Engine-agnostic: `quickjs.ts` binds it to
 * quickjs-wasi; a phone binding later implements the same `Runner`.
 *
 * A function is a plain JavaScript function body. It runs as
 * `async function (params, ctx, tools) { <code> }`, with the prefix on line 1, so the line
 * numbers in errors are the code's own. It acts only through `tools`, an object of async host
 * functions; arguments and results cross as JSON. There is no network, file system, timer or
 * host global, and the only clock is `ctx.now`.
 */

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** A nested object of async host functions: `{ store: { get, set }, screen: { show } }`. */
export interface ToolTree {
  [name: string]: ToolTree | ((...args: Json[]) => unknown); // returns (a promise of) JSON or undefined
}

export interface Limits {
  /** Wall time for the whole run, including time spent awaiting tools. */
  wallMs: number;
  /** Total time the guest may spend executing (summed over synchronous stretches). This is
   *  also the longest the hub's event loop can be blocked by one run. */
  cpuMs: number;
  /** Bytes the guest heap may allocate. */
  memoryBytes: number;
  /** Native stack the guest may use (QuickJS stack guard). */
  stackBytes: number;
  /** Tool calls per run. */
  toolCalls: number;
  /** JSON size of params, of each tool's arguments and result, and of the run's result. */
  paramsBytes: number;
  toolIoBytes: number;
  resultBytes: number;
}

export const DEFAULT_LIMITS: Limits = {
  wallMs: 5_000,
  cpuMs: 50,
  memoryBytes: 16 * 1024 * 1024,
  stackBytes: 256 * 1024,
  toolCalls: 50,
  paramsBytes: 64 * 1024,
  toolIoBytes: 256 * 1024,
  resultBytes: 64 * 1024,
};

/** `console.log` lines kept per run, and the length of one line. */
export const MAX_LOG_LINES = 50;
export const MAX_LOG_LINE = 500;

/** What the function sees as `ctx` (plain JSON, frozen). */
export interface Ctx {
  /** The hub's clock when the run started (epoch ms). `Date.now()` and `new Date()` return it. */
  now: number;
  [k: string]: Json;
}

export interface RunInput {
  params?: Json;
  ctx: Ctx;
  tools?: ToolTree;
  limits?: Partial<Limits>;
  /** IANA zone the guest's `Date` uses for local time (`getHours()`, …); UTC when missing. */
  timeZone?: string;
}

export type ErrorKind =
  | "syntax" // the code does not parse
  | "runtime" // the code threw (incl. a failing tool call it did not catch or did not await)
  | "limit"; // a limit was hit; see `limit`

export type LimitName =
  | "wall"
  | "cpu"
  | "memory"
  | "stack"
  | "toolCalls"
  | "params"
  | "toolIo"
  | "result"
  | "stuck";

export interface RunError {
  kind: ErrorKind;
  limit?: LimitName;
  /** One line a model can act on. */
  message: string;
  /** Line in the function's own code (1-based), when known. */
  line?: number;
  column?: number;
  /** The guest stack, trimmed to the function's own frames. */
  stack?: string;
}

export interface RunStats {
  ms: number;
  cpuMs: number;
  toolCalls: number;
}

export type RunResult = (
  | { ok: true; result: Json; stats: RunStats }
  | { ok: false; error: RunError; stats: RunStats }
) & {
  /** What the function wrote with `console.log` (and `info`, `warn`, `error`). */
  logs: string[];
};

export interface Runner {
  name: string;
  run(code: string, input: RunInput): Promise<RunResult>;
  /** Cheap save-time check: parse only, no run. */
  check(code: string): Promise<{ ok: true } | { ok: false; error: RunError }>;
}

export const FILENAME = "app.js";

/** The function's code becomes the body of an async function. The prefix stays on line 1 so the
 *  user's line numbers are the guest's line numbers. */
export function wrapUserCode(code: string): string {
  return `(async function (params, ctx, tools) {${code}\n})`;
}

/** Flattens `{ store: { get } }` into `{ "store.get": fn }`. */
export function flattenTools(
  tree: ToolTree | undefined,
  prefix = "",
  out = new Map<string, Function>(),
) {
  if (!tree) return out;
  for (const [k, v] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "function") out.set(path, v);
    else flattenTools(v, path, out);
  }
  return out;
}

/**
 * Installed once per VM. Builds the guest `tools` tree from the flat path list over one host
 * function, and `console` over another, then hides both. Each tool call crosses as a JSON string
 * both ways. Returns `run(fn, paramsJson, ctxJson)`, which never rejects: it settles with a JSON
 * record of the result or the error.
 */
export const PRELUDE = String.raw`
(function (paths, call, log) {
  "use strict";
  const tools = {};
  for (const path of paths) {
    const parts = path.split(".");
    let o = tools;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] ??= {};
    o[parts[parts.length - 1]] = async function (...args) {
      // Made before the await, so its stack points at the caller's line if the tool fails.
      const failure = new Error();
      const json = JSON.stringify(args);
      let out;
      try {
        out = await call(path, json);
      } catch (e) {
        failure.message = e && e.message !== undefined ? String(e.message) : String(e);
        throw failure;
      }
      return out === undefined ? undefined : JSON.parse(out);
    };
  }
  const freeze = (o) => { for (const v of Object.values(o)) if (typeof v === "object" && v !== null) freeze(v); return Object.freeze(o); };
  freeze(tools);
  const show = (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return String(v);
    try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch (e) { return String(v); }
  };
  const line = (level) => (...args) => { log(level, args.map(show).join(" ")); };
  globalThis.console = Object.freeze({ log: line("log"), info: line("info"), warn: line("warn"), error: line("error") });
  return function run(fn, paramsJson, ctxJson) {
    return fn(JSON.parse(paramsJson), freeze(JSON.parse(ctxJson)), tools).then(
      (r) => JSON.stringify({ ok: r === undefined ? null : r }),
      (e) => JSON.stringify({ err: {
        name: e && e.name ? String(e.name) : "Error",
        message: e && e.message !== undefined ? String(e.message) : String(e),
        stack: e && e.stack ? String(e.stack) : undefined,
      } }),
    );
  };
})`;

/** Lines like "    at foo (app.js:3:11)" → { line: 3, column: 11 } for the first frame in app.js. */
export function locate(stack: string | undefined): { line?: number; column?: number } {
  if (!stack) return {};
  const m = stack.match(new RegExp(`${FILENAME.replace(".", "\\.")}:(\\d+)(?::(\\d+))?`));
  if (!m) return {};
  return { line: Number(m[1]), column: m[2] ? Number(m[2]) : undefined };
}

export function trimStack(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  const own = stack
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.includes(FILENAME));
  return own.length ? own.join("\n") : undefined;
}

export function byteLength(s: string) {
  return Buffer.byteLength(s, "utf8");
}

export const LIMIT_MESSAGES: Record<LimitName, (l: Limits) => string> = {
  wall: (l) =>
    `the function ran longer than ${l.wallMs} ms (wall time, including awaited tool calls)`,
  cpu: (l) => `the function computed for more than ${l.cpuMs} ms; is there a loop that never ends?`,
  memory: (l) =>
    `the function used more than ${Math.round(l.memoryBytes / 1024 / 1024)} MB of memory`,
  stack: () => `the call stack got too deep (unbounded recursion?)`,
  toolCalls: (l) => `the function made more than ${l.toolCalls} tool calls`,
  params: (l) => `params are larger than ${l.paramsBytes} bytes as JSON`,
  toolIo: (l) => `a tool call's arguments or result are larger than ${l.toolIoBytes} bytes as JSON`,
  result: (l) => `the result is larger than ${l.resultBytes} bytes as JSON`,
  stuck: () => `the function awaited something that can never finish (no tool call is pending)`,
};

export function limitError(limit: LimitName, limits: Limits): RunError {
  return { kind: "limit", limit, message: LIMIT_MESSAGES[limit](limits) };
}

/** A run error as one line for a log or a model: `Error: no items (line 3)`. */
export function formatRunError(e: RunError): string {
  const where = e.line ? ` (line ${e.line}${e.column ? `, column ${e.column}` : ""})` : "";
  return `${e.message}${where}`;
}

/** Let timers and I/O run before the next guest slice. One turnstile for all runs: each waiter
 *  gets its own event-loop turn. Without it, promise continuations (microtasks) and immediates
 *  queued in the same turn would run twenty runs' slices back to back and block the loop for
 *  all of them (spike #29: 1 s for 20 runs). */
let turnstile: Promise<void> = Promise.resolve();
export function yieldToLoop(): Promise<void> {
  const turn = turnstile.then(() => new Promise<void>((resolve) => setImmediate(resolve)));
  turnstile = turn;
  return turn;
}
