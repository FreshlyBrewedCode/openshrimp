// The sandbox on quickjs-wasi (QuickJS-NG compiled to WASI): a fresh WebAssembly instance per
// run, from a module compiled once per process. Spike #29 chose it: every limit holds, all memory
// goes back after a run, and a crash stays inside one instance. Licence notices: NOTICE.md.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { EvalFlags, Intrinsics, JSException, QuickJS, type JSValueHandle } from "quickjs-wasi";
import { wallTime } from "../wallclock.ts";
import {
  DEFAULT_LIMITS,
  FILENAME,
  MAX_LOG_LINE,
  MAX_LOG_LINES,
  PRELUDE,
  byteLength,
  flattenTools,
  limitError,
  locate,
  trimStack,
  wrapUserCode,
  yieldToLoop,
  type Json,
  type LimitName,
  type Limits,
  type RunError,
  type RunInput,
  type RunResult,
  type Runner,
} from "./sandbox.ts";

let compiled: WebAssembly.Module | undefined;

/** Cold start: read and compile the ~620 KB WASM binary once per process (~12 ms). */
function loadModule(): WebAssembly.Module {
  if (!compiled) {
    const path = createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm");
    compiled = new WebAssembly.Module(readFileSync(path));
  }
  return compiled;
}

// eval stays (the host evaluates through it, and eval inside the sandbox is still the sandbox).
// No performance.now, no WeakRef/FinalizationRegistry (GC timing leaks). Date stays, but its
// clock is pinned to ctx.now below.
const INTRINSICS = Intrinsics.ALL & ~Intrinsics.PERFORMANCE & ~Intrinsics.WEAK_REF;

/** The guest's only clock is ctx.now: Date.now() and new Date() return it, unchanged during a
 *  run. WASI clock_time_get is also what seeds Math.random. */
function pinnedClock(now: number) {
  const ns = BigInt(Math.trunc(now)) * 1_000_000n;
  return (memory: WebAssembly.Memory) => ({
    clock_time_get(_id: number, _precision: bigint, resultPtr: number) {
      new DataView(memory.buffer).setBigUint64(resultPtr, ns, true);
      return 0;
    },
  });
}

/** `getTimezoneOffset()` for an instant in a zone (minutes, west of UTC positive). */
function zoneOffset(zone: string) {
  return (timeSecs: number) => {
    const ms = Math.floor(timeSecs) * 1000;
    const w = wallTime(ms, zone);
    const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
    return -Math.round((asUtc - ms) / 60_000);
  };
}

/**
 * This thread's CPU time in ms: what a function's CPU budget counts. Not the wall clock: on a
 * loaded machine the OS pauses the hub mid-slice, and that pause is no work of the function's (a
 * well-behaved app would be cut off as a loop that never ends, or refused at keep).
 */
function cpuNow(): number {
  const u = process.threadCpuUsage();
  return (u.user + u.system) / 1000;
}

export function createQuickJsRunner(): Runner {
  const module = loadModule();

  async function check(code: string) {
    const vm = await QuickJS.create({ wasm: module, intrinsics: INTRINSICS, memoryLimit: 8 << 20 });
    try {
      // Parse only: COMPILE_ONLY returns the compiled function without running it.
      vm.evalCode(
        wrapUserCode(code),
        FILENAME,
        EvalFlags.STRICT | EvalFlags.COMPILE_ONLY,
      ).dispose();
      return { ok: true as const };
    } catch (e) {
      return { ok: false as const, error: shapeThrown(e) };
    } finally {
      vm.dispose();
    }
  }

  async function run(code: string, input: RunInput): Promise<RunResult> {
    const limits: Limits = { ...DEFAULT_LIMITS, ...input.limits };
    const t0 = performance.now();
    const wallDeadline = t0 + limits.wallMs;
    let cpuUsed = 0;
    /** Where the guest's slice must end, on the thread's CPU clock (`cpuNow`). */
    let sliceCpuDeadline = 0;
    let limitHit: LimitName | undefined;
    let toolCalls = 0;
    const logs: string[] = [];
    const stats = () => ({ ms: performance.now() - t0, cpuMs: cpuUsed, toolCalls });
    const fail = (error: RunError): RunResult => ({ ok: false, error, stats: stats(), logs });

    const paramsJson = JSON.stringify(input.params ?? null);
    if (byteLength(paramsJson) > limits.paramsBytes) return fail(limitError("params", limits));

    // Rejections nobody handled (a tool call the function did not await, which then failed), by
    // message: a handler attached later takes one back.
    const unhandled = new Map<string, number>();

    await yieldToLoop(); // instantiating is ~1 ms of synchronous work; take a turn for it
    const vm = await QuickJS.create({
      wasm: module,
      intrinsics: INTRINSICS,
      memoryLimit: limits.memoryBytes,
      maxStackSize: limits.stackBytes,
      timezoneOffset: input.timeZone ? zoneOffset(input.timeZone) : 0,
      wasi: pinnedClock(input.ctx.now),
      interruptHandler: () => {
        if (limitHit) return true;
        if (performance.now() > wallDeadline) limitHit = "wall";
        else if (cpuNow() > sliceCpuDeadline) limitHit = "cpu";
        return limitHit !== undefined;
      },
      onUnhandledRejection: (_promise, reason, isHandled) => {
        const message = describeReason(vm, reason);
        const n = (unhandled.get(message) ?? 0) + (isHandled ? -1 : 1);
        if (n > 0) unhandled.set(message, n);
        else unhandled.delete(message);
      },
    });

    // Every entry into the guest goes through here: it bounds the synchronous stretch by what is
    // left of the CPU budget (and the wall deadline), and books the CPU time spent.
    function enter<T>(f: () => T): T {
      const start = cpuNow();
      sliceCpuDeadline = start + (limits.cpuMs - cpuUsed);
      try {
        return f();
      } finally {
        cpuUsed += cpuNow() - start;
      }
    }

    // Tool settlements are queued and applied inside the drive loop, so the guest is only ever
    // entered from one place.
    const settled: Array<() => void> = [];
    let wake: (() => void) | undefined;
    let pendingTools = 0;
    const tools = flattenTools(input.tools);

    try {
      const call = vm.newFunction("__call", (pathH, argsH) => {
        const path = pathH!.toString();
        const argsJson = argsH!.toString();
        const deferred = vm.newPromise();
        const rejectWith = (message: string) => {
          const err = vm.newError(message);
          deferred.reject(err);
          err.dispose();
        };
        toolCalls++;
        if (toolCalls > limits.toolCalls) {
          limitHit = "toolCalls";
          rejectWith(limitError("toolCalls", limits).message);
          return deferred.handle;
        }
        if (byteLength(argsJson) > limits.toolIoBytes) {
          limitHit = "toolIo";
          rejectWith(limitError("toolIo", limits).message);
          return deferred.handle;
        }
        const fn = tools.get(path)!;
        pendingTools++;
        Promise.resolve()
          .then(() => fn(...(JSON.parse(argsJson) as Json[])))
          .then(
            (value) => {
              const out = value === undefined ? undefined : JSON.stringify(value);
              settled.push(() => {
                if (out !== undefined && byteLength(out) > limits.toolIoBytes) {
                  limitHit = "toolIo";
                  return rejectWith(limitError("toolIo", limits).message);
                }
                const h = out === undefined ? vm.undefined : vm.newString(out);
                deferred.resolve(h);
                if (out !== undefined) h.dispose();
              });
            },
            (e) =>
              settled.push(() =>
                rejectWith(`tools.${path} failed: ${e instanceof Error ? e.message : String(e)}`),
              ),
          )
          .finally(() => {
            pendingTools--;
            wake?.();
          });
        return deferred.handle;
      });

      const log = vm.newFunction("__log", (levelH, textH) => {
        if (logs.length < MAX_LOG_LINES) {
          const level = levelH!.toString();
          let text = textH!.toString();
          if (text.length > MAX_LOG_LINE) text = `${text.slice(0, MAX_LOG_LINE - 1)}…`;
          logs.push(level === "log" ? text : `${level}: ${text}`);
        } else if (logs.length === MAX_LOG_LINES) logs.push(`(more than ${MAX_LOG_LINES} lines)`);
        return vm.undefined;
      });

      const runFn = enter(() => {
        using prelude = vm.evalCode(PRELUDE, "prelude.js");
        using paths = vm.hostToHandle([...tools.keys()]);
        return vm.callFunction(prelude, vm.undefined, paths, call, log);
      });
      call.dispose();
      log.dispose();

      let userFn: JSValueHandle;
      try {
        userFn = enter(() => vm.evalCode(wrapUserCode(code), FILENAME, EvalFlags.STRICT));
      } catch (e) {
        return fail(limitHit ? limitError(limitHit, limits) : shapeThrown(e));
      }

      const promise = enter(() => {
        using p = vm.newString(paramsJson);
        using c = vm.newString(JSON.stringify(input.ctx));
        return vm.callFunction(runFn, vm.undefined, userFn, p, c);
      });
      userFn.dispose();
      runFn.dispose();

      // Drives the guest until `done()`: applies tool results, runs its jobs, waits for tools.
      const drive = async (done: () => boolean): Promise<RunError | null> => {
        while (true) {
          await yieldToLoop();
          try {
            enter(() => {
              for (const apply of settled.splice(0)) apply();
              vm.executePendingJobs();
            });
          } catch (e) {
            return limitHit ? limitError(limitHit, limits) : shapeThrown(e);
          }
          if (limitHit) return limitError(limitHit, limits);
          if (done()) return null;
          if (pendingTools === 0 && settled.length === 0) return limitError("stuck", limits);
          const left = wallDeadline - performance.now();
          if (left <= 0) return limitError("wall", limits);
          let timer: Timer | undefined;
          await new Promise<void>((resolve) => {
            wake = resolve;
            timer = setTimeout(resolve, left);
            if (settled.length) resolve();
          });
          clearTimeout(timer);
          wake = undefined;
          if (performance.now() >= wallDeadline && !done()) return limitError("wall", limits);
        }
      };

      const stopped = await drive(() => promise.promiseState !== 0);
      if (stopped) return fail(stopped);

      // Tool calls the function started but did not await still finish before the run does, so
      // a forgotten `await tools.store.set(...)` is not cut off, and one that fails is reported.
      if (pendingTools > 0 || settled.length > 0) {
        const late = await drive(() => pendingTools === 0 && settled.length === 0);
        if (late) return fail(late);
      }

      // The prelude's `run` never rejects: it settles with a JSON record.
      const settledValue = await vm.resolvePromise(promise);
      if (!("value" in settledValue)) throw new Error("prelude run rejected");
      const record = JSON.parse(settledValue.value.consume((h) => h.toString())) as {
        ok?: Json;
        err?: { name: string; message: string; stack?: string };
      };
      promise.dispose();
      if (record.err) return fail(shapeGuestError(record.err));
      const [first] = unhandled.keys();
      if (first !== undefined)
        return fail({
          kind: "runtime",
          message: `${first} (in a promise the function did not await)`,
        });
      const out = JSON.stringify(record.ok);
      if (byteLength(out) > limits.resultBytes) return fail(limitError("result", limits));
      return { ok: true, result: record.ok as Json, stats: stats(), logs };
    } catch (e) {
      if (limitHit) return fail(limitError(limitHit, limits));
      return fail(shapeThrown(e));
    } finally {
      // Late tool results for a finished run are dropped; the instance goes with the VM.
      settled.length = 0;
      vm.dispose();
    }
  }

  return { name: "quickjs-wasi", run, check };
}

/** A rejection reason as `Error: message`. */
function describeReason(vm: QuickJS, reason: JSValueHandle): string {
  try {
    const v = vm.dump(reason);
    if (typeof v === "object" && v !== null && "message" in v) {
      const e = v as { name?: unknown; message: unknown };
      return `${typeof e.name === "string" ? e.name : "Error"}: ${String(e.message)}`;
    }
    return `Error: ${typeof v === "string" ? v : JSON.stringify(v)}`;
  } catch {
    return "Error: a promise was rejected";
  }
}

function shapeGuestError(err: { name: string; message: string; stack?: string }): RunError {
  if (/out of memory/i.test(err.message))
    return { kind: "limit", limit: "memory", message: err.message };
  if (err.name === "RangeError" && /stack/i.test(err.message))
    return {
      kind: "limit",
      limit: "stack",
      message: "the call stack got too deep (unbounded recursion?)",
      ...locate(err.stack),
      stack: trimStack(err.stack),
    };
  return {
    kind: err.name === "SyntaxError" ? "syntax" : "runtime",
    message: `${err.name}: ${err.message}`,
    ...locate(err.stack),
    stack: trimStack(err.stack),
  };
}

function shapeThrown(e: unknown): RunError {
  if (e instanceof JSException) {
    const err = { name: e.name, message: e.message, stack: e.stack };
    e.dispose();
    return shapeGuestError(err);
  }
  return { kind: "runtime", message: e instanceof Error ? e.message : String(e) };
}
