// Runner on quickjs-wasi (QuickJS-NG compiled to WASI; one WebAssembly instance per VM).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { EvalFlags, Intrinsics, JSException, QuickJS, type JSValueHandle } from "quickjs-wasi";
import {
  DEFAULT_LIMITS,
  FILENAME,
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
} from "./common.ts";

let compiled: WebAssembly.Module | undefined;

/** Cold start: read and compile the ~620 KB WASM binary once per process. */
export function loadWasiModule(): WebAssembly.Module {
  if (!compiled) {
    const path = createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm");
    compiled = new WebAssembly.Module(readFileSync(path));
  }
  return compiled;
}

// eval stays (the host evaluates through it, and eval inside the sandbox is still the sandbox). No performance.now, no WeakRef/FinalizationRegistry (GC timing leaks), no
// DOMException/atob. Date stays, but its clock is pinned to ctx.now below.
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

export function createWasiRunner(): Runner {
  const module = loadWasiModule();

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
    let sliceDeadline = 0;
    let limitHit: LimitName | undefined;
    let toolCalls = 0;
    const stats = () => ({ ms: performance.now() - t0, cpuMs: cpuUsed, toolCalls });
    const fail = (error: RunError): RunResult => ({ ok: false, error, stats: stats() });

    const paramsJson = JSON.stringify(input.params ?? null);
    if (byteLength(paramsJson) > limits.paramsBytes) return fail(limitError("params", limits));

    await yieldToLoop(); // instantiating is ~1 ms of synchronous work; take a turn for it
    const vm = await QuickJS.create({
      wasm: module,
      intrinsics: INTRINSICS,
      memoryLimit: limits.memoryBytes,
      maxStackSize: limits.stackBytes,
      timezoneOffset: 0,
      wasi: pinnedClock(input.ctx.now),
      interruptHandler: () => {
        if (limitHit) return true;
        if (performance.now() > sliceDeadline) {
          limitHit = performance.now() > wallDeadline ? "wall" : "cpu";
          return true;
        }
        return false;
      },
    });

    // Every entry into the guest goes through here: it bounds the synchronous stretch by what is
    // left of the CPU budget (and the wall deadline), and books the time spent.
    function enter<T>(f: () => T): T {
      const start = performance.now();
      sliceDeadline = Math.min(start + (limits.cpuMs - cpuUsed), wallDeadline);
      try {
        return f();
      } finally {
        cpuUsed += performance.now() - start;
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
        const path = pathH.toString();
        const argsJson = argsH.toString();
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

      const runFn = enter(() => {
        using prelude = vm.evalCode(PRELUDE, "prelude.js");
        using paths = vm.hostToHandle([...tools.keys()]);
        return vm.callFunction(prelude, vm.undefined, paths, call);
      });
      call.dispose();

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

      while (true) {
        await yieldToLoop();
        try {
          enter(() => {
            for (const apply of settled.splice(0)) apply();
            vm.executePendingJobs();
          });
        } catch (e) {
          if (limitHit) return fail(limitError(limitHit, limits));
          return fail(shapeThrown(e));
        }
        if (limitHit) return fail(limitError(limitHit, limits));
        if (promise.promiseState !== 0) break;
        if (pendingTools === 0 && settled.length === 0) return fail(limitError("stuck", limits));
        const left = wallDeadline - performance.now();
        if (left <= 0) return fail(limitError("wall", limits));
        let timer: Timer | undefined;
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, left);
          if (settled.length) resolve();
        });
        clearTimeout(timer);
        wake = undefined;
        if (performance.now() >= wallDeadline && promise.promiseState === 0)
          return fail(limitError("wall", limits));
      }

      // Tool calls the function started but did not await still finish before the run does, so
      // a forgotten `await tools.store.set(...)` is not cut off (their results are dropped).
      while (pendingTools > 0) {
        const left = wallDeadline - performance.now();
        if (left <= 0) return fail(limitError("wall", limits));
        let timer: Timer | undefined;
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, left);
        });
        clearTimeout(timer);
        wake = undefined;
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
      const out = JSON.stringify(record.ok);
      if (byteLength(out) > limits.resultBytes) return fail(limitError("result", limits));
      return { ok: true, result: record.ok as Json, stats: stats() };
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
