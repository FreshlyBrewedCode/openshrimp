// The runner contract both engines implement, plus the parts they share: tool flattening,
// the guest prelude, limit defaults and error shaping. The apps runtime (#39) copies this shape.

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

export interface RunInput {
  params?: Json;
  ctx: { now: number };
  tools?: ToolTree;
  limits?: Partial<Limits>;
}

export type ErrorKind =
  | "syntax" // the code does not parse
  | "runtime" // the code threw (incl. a failing tool call it did not catch)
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

export type RunResult =
  | { ok: true; result: Json; stats: RunStats }
  | { ok: false; error: RunError; stats: RunStats };

export interface RunStats {
  ms: number;
  cpuMs: number;
  toolCalls: number;
}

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

/** Installed once per context. Builds the guest `tools` tree from the flat path list over one
 *  host function, then hides that function. Each tool call crosses as a JSON string both ways. */
export const PRELUDE = String.raw`
(function (paths, call, now) {
  "use strict";
  const tools = {};
  for (const path of paths) {
    const parts = path.split(".");
    let o = tools;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] ??= {};
    o[parts[parts.length - 1]] = async function (...args) {
      const out = await call(path, JSON.stringify(args));
      return out === undefined ? undefined : JSON.parse(out);
    };
  }
  const freeze = (o) => { for (const v of Object.values(o)) if (typeof v === "object") freeze(v); return Object.freeze(o); };
  freeze(tools);
  // Run: the result crosses back as JSON; errors as a plain record so the host can read them.
  return function run(fn, paramsJson, ctxJson) {
    return fn(JSON.parse(paramsJson), JSON.parse(ctxJson), tools).then(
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

/** Let timers and I/O run before the next guest slice. One turnstile for all runs: each waiter
 *  gets its own event-loop turn. Without it, promise continuations (microtasks) and immediates
 *  queued in the same turn would run twenty runs' slices back to back and block the loop for
 *  all of them. */
let turnstile: Promise<void> = Promise.resolve();
export function yieldToLoop(): Promise<void> {
  const turn = turnstile.then(() => new Promise<void>((resolve) => setImmediate(resolve)));
  turnstile = turn;
  return turn;
}
