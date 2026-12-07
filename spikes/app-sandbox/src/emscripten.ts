// Runner on quickjs-emscripten-core with the QuickJS-NG release-sync build. One WebAssembly
// instance per process; each run gets its own QuickJS runtime + context inside it.
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import bellard from "@jitl/quickjs-wasmfile-release-sync";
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

/** Cold start: instantiate the WASM module once per process. */
export async function loadEmscriptenModule(
  which: "ng" | "bellard" = "ng",
): Promise<QuickJSWASMModule> {
  return newQuickJSWASMModuleFromVariant(which === "ng" ? variant : bellard);
}

/** No host clock: Date.now() and new Date() return ctx.now. performance is removed. */
const CLOCK_SHIM = String.raw`
(function (now) {
  "use strict";
  const D = Date;
  function PinnedDate(...a) {
    if (!new.target) return new D(now).toString();
    return a.length ? new D(...a) : new D(now);
  }
  PinnedDate.prototype = D.prototype;
  PinnedDate.now = () => now;
  PinnedDate.UTC = D.UTC;
  PinnedDate.parse = D.parse;
  Object.defineProperty(D.prototype, "constructor", { value: PinnedDate });
  globalThis.Date = PinnedDate;
  delete globalThis.performance;
})`;

export async function createEmscriptenRunner(which: "ng" | "bellard" = "ng"): Promise<Runner> {
  const module = await loadEmscriptenModule(which);

  async function check(code: string) {
    const rt = module.newRuntime();
    rt.setMemoryLimit(8 << 20);
    const vm = rt.newContext();
    try {
      // compileOnly: parse, do not run.
      const r = vm.evalCode(wrapUserCode(code), FILENAME, { strict: true, compileOnly: true });
      if (r.error) {
        const err = vm.dump(r.error);
        r.error.dispose();
        return { ok: false as const, error: shapeGuestError(err) };
      }
      r.value.dispose();
      return { ok: true as const };
    } finally {
      vm.dispose();
      rt.dispose();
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

    const rt = module.newRuntime();
    rt.setMemoryLimit(limits.memoryBytes);
    rt.setMaxStackSize(limits.stackBytes);
    rt.setInterruptHandler(() => {
      if (limitHit) return true;
      if (performance.now() > sliceDeadline) {
        limitHit = performance.now() > wallDeadline ? "wall" : "cpu";
        return true;
      }
      return false;
    });
    const vm: QuickJSContext = rt.newContext();

    function enter<T>(f: () => T): T {
      const start = performance.now();
      sliceDeadline = Math.min(start + (limits.cpuMs - cpuUsed), wallDeadline);
      try {
        return f();
      } finally {
        cpuUsed += performance.now() - start;
      }
    }
    const unwrap = (r: { error?: QuickJSHandle; value?: QuickJSHandle }): QuickJSHandle => {
      if (r.error) {
        const err = vm.dump(r.error);
        r.error.dispose();
        throw new GuestError(err);
      }
      return r.value!;
    };

    const settled: Array<() => void> = [];
    let wake: (() => void) | undefined;
    let pendingTools = 0;
    const tools = flattenTools(input.tools);
    // Every handle must be disposed before the runtime is freed, or QuickJS aborts the WASM
    // module (an assertion in JS_FreeRuntime) and with it every other run in the process.
    const deferreds = new Set<ReturnType<QuickJSContext["newPromise"]>>();
    const owned: QuickJSHandle[] = [];
    const own = (h: QuickJSHandle) => (owned.push(h), h);

    try {
      await yieldToLoop();
      const call = vm.newFunction("__call", (pathH, argsH) => {
        const path = vm.getString(pathH);
        const argsJson = vm.getString(argsH);
        const deferred = vm.newPromise();
        deferreds.add(deferred);
        // The library frees what we return; the deferred keeps (and later frees) its own handle.
        const h = deferred.handle.dup();
        const rejectWith = (message: string) => {
          const err = vm.newError(message);
          deferred.reject(err);
          err.dispose();
          deferreds.delete(deferred);
          deferred.dispose();
        };
        toolCalls++;
        if (toolCalls > limits.toolCalls) {
          limitHit = "toolCalls";
          rejectWith(limitError("toolCalls", limits).message);
          return h;
        }
        if (byteLength(argsJson) > limits.toolIoBytes) {
          limitHit = "toolIo";
          rejectWith(limitError("toolIo", limits).message);
          return h;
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
                const v = out === undefined ? vm.undefined : vm.newString(out);
                deferred.resolve(v);
                if (out !== undefined) v.dispose();
                deferreds.delete(deferred);
                deferred.dispose();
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
        return h;
      });

      const runFn = enter(() => {
        const shim = unwrap(vm.evalCode(CLOCK_SHIM, "prelude.js"));
        const now = vm.newNumber(input.ctx.now);
        unwrap(vm.callFunction(shim, vm.undefined, now)).dispose();
        now.dispose();
        shim.dispose();
        const prelude = unwrap(vm.evalCode(PRELUDE, "prelude.js"));
        const paths = unwrap(vm.evalCode(JSON.stringify([...tools.keys()])));
        const fn = unwrap(vm.callFunction(prelude, vm.undefined, paths, call));
        paths.dispose();
        prelude.dispose();
        return own(fn);
      });
      call.dispose();

      let userFn: QuickJSHandle;
      try {
        userFn = own(
          enter(() => unwrap(vm.evalCode(wrapUserCode(code), FILENAME, { strict: true }))),
        );
      } catch (e) {
        return fail(limitHit ? limitError(limitHit, limits) : shapeThrown(e));
      }

      const promise = enter(() => {
        const p = vm.newString(paramsJson);
        const c = vm.newString(JSON.stringify(input.ctx));
        const r = unwrap(vm.callFunction(runFn, vm.undefined, userFn, p, c));
        p.dispose();
        c.dispose();
        return own(r);
      });

      let state = vm.getPromiseState(promise);
      while (true) {
        await yieldToLoop();
        try {
          enter(() => {
            for (const apply of settled.splice(0)) apply();
            const r = rt.executePendingJobs();
            if (r.error) {
              const err = vm.dump(r.error);
              r.error.dispose();
              throw new GuestError(err);
            }
          });
        } catch (e) {
          if (limitHit) return fail(limitError(limitHit, limits));
          return fail(shapeThrown(e));
        }
        if (limitHit) return fail(limitError(limitHit, limits));
        state = vm.getPromiseState(promise);
        if (state.type !== "pending") break;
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
        if (performance.now() >= wallDeadline && settled.length === 0)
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
      if (state.type !== "fulfilled") throw new Error("prelude run rejected");
      const record = JSON.parse(vm.getString(state.value)) as {
        ok?: Json;
        err?: { name: string; message: string; stack?: string };
      };
      state.value.dispose();
      if (record.err) return fail(shapeGuestError(record.err));
      const out = JSON.stringify(record.ok);
      if (byteLength(out) > limits.resultBytes) return fail(limitError("result", limits));
      return { ok: true, result: record.ok as Json, stats: stats() };
    } catch (e) {
      if (limitHit) return fail(limitError(limitHit, limits));
      return fail(shapeThrown(e));
    } finally {
      settled.length = 0;
      for (const d of deferreds) d.dispose();
      for (const h of owned) if (h.alive) h.dispose();
      vm.dispose();
      rt.dispose();
    }
  }

  return { name: `quickjs-emscripten (${which === "ng" ? "quickjs-ng" : "quickjs"})`, run, check };
}

class GuestError extends Error {
  constructor(readonly guest: { name?: string; message?: string; stack?: string }) {
    super(guest.message);
  }
}

function shapeGuestError(err: { name?: string; message?: string; stack?: string }): RunError {
  const name = err.name ?? "Error";
  const message = err.message ?? String(err);
  if (/out of memory/i.test(message)) return { kind: "limit", limit: "memory", message };
  if (name === "RangeError" && /stack/i.test(message))
    return {
      kind: "limit",
      limit: "stack",
      message: "the call stack got too deep (unbounded recursion?)",
      ...locate(err.stack),
      stack: trimStack(err.stack),
    };
  return {
    kind: name === "SyntaxError" ? "syntax" : "runtime",
    message: `${name}: ${message}`,
    ...locate(err.stack),
    stack: trimStack(err.stack),
  };
}

function shapeThrown(e: unknown): RunError {
  if (e instanceof GuestError) return shapeGuestError(e.guest);
  return { kind: "runtime", message: e instanceof Error ? e.message : String(e) };
}
