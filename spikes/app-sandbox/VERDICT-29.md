# Spike #29: a JS sandbox on Bun for app functions

Code lives on `spike/29-app-sandbox` and never merges. Run it with `nix develop ../.. -c bun install`,
`… bun test src` (44 tests: the same contract against both candidates) and `… bun src/bench.ts`
(writes `bench-results.md`). Bun 1.4.2 from the flake, a 6-thread desktop VM.

## Verdict

**Use `quickjs-wasi@3.7.1` (exact pin; MIT, vercel-labs; QuickJS-NG compiled to WASI), one fresh VM per
run.** It enforces every limit we need and frees all memory after each run. A run costs ~1.5 ms, and
a crash stays inside that one instance. No Worker is needed: a turnstile in the runner bounds how long
the event loop can block to one CPU budget (50 ms by default), even with 20 runs at once.

`quickjs-emscripten@0.32.0` (MIT) is about 3× faster per run but **does not enforce its memory limit**
(160 MB allocated under an 8 MB limit; the same on 0.31.0 and with both the QuickJS and QuickJS-NG
builds). All runs share one linear memory that never shrinks. A single leaked handle aborts the whole
WASM module, which kills every run in the process. That rules it out for code a model wrote.

Bun-native options give no isolation:

- `node:vm` returns the host realm at once (`tools.get.constructor.constructor("return process")()`
  reads `process.env`).
- `ShadowRealm` exists in Bun 1.4.2, but its global object has `Bun`, `process` and `fetch`. It also
  runs on the main thread with no interrupt and no memory limit (a 300 ms loop delayed a 10 ms timer
  to 301 ms).
- A `Worker` has its own thread but the full Bun API (`fetch`, `Bun.file`, `Bun.spawn`, `require`).

None of them can be locked down. See `src/probes/bun-native.ts`.

## Numbers (this machine)

|                                                                              | quickjs-wasi 3.7.1                                       | quickjs-emscripten 0.32.0 (ng) |
| ---------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------ |
| Cold start: fresh process → first run done                                   | ~12 ms import + compile, then 7 ms first run             | ~15 ms + 8 ms                  |
| Compile the WASM module (once per process)                                   | 4.4 ms                                                   | 7.0 ms                         |
| New VM per run (create + dispose)                                            | 0.77 ms                                                  | 0.18 ms                        |
| Reuse a VM, compile the function only                                        | 0.04 ms                                                  | —                              |
| Warm run, reminder firing (3 tool calls): p50 / p95 / guest CPU              | 1.50 / 1.86 / 0.30 ms                                    | 0.56 / 0.73 / 0.35 ms          |
| Warm run, load mapping 50 rows: p50 / p95 / guest CPU                        | 1.97 / 2.33 / 0.57 ms                                    | 0.81 / 1.00 / 0.60 ms          |
| Compute, 2M loop iterations                                                  | 99 ms                                                    | 116 ms                         |
| Save-time syntax check (parse only)                                          | 1.0 ms                                                   | 0.2 ms                         |
| Memory per live VM                                                           | 1.44 MB RSS (1.31 MB linear memory, 160 KB QuickJS heap) | ~0.1 MB (shared memory)        |
| 20 reminder runs at once, tools 10 ms each: total / longest event-loop block | 106 ms / 5.5 ms                                          | 39 ms / 3.8 ms                 |
| 20 loads (50 rows) at once: total / longest block                            | 99 ms / 5.8 ms                                           | 18 ms / 3.0 ms                 |
| 1 busy loop, cpuMs 50: stopped after / longest block                         | 55 ms / 52 ms                                            | 51 ms / 51 ms                  |
| 20 busy loops at once: total / longest block                                 | 1035 ms / 54 ms                                          | 1008 ms / 50 ms                |
| 30 runs allocating ~32 MB each (limit 16 MB): RSS peak / after               | +27 MB / ±0                                              | +31 MB / **+22.5 MB kept**     |

The interrupt handler runs about every 10k bytecode ops (~0.25 ms apart), so checking the clock in it
costs nothing measurable.

**On a small home server:** a Raspberry Pi 4 class board is roughly 4–6× slower single-threaded than
this machine; an N100 mini PC is roughly 1.5–2× slower. Expect a warm reminder run of 5–10 ms, cold
start of ~60–100 ms, and the 50-row load at ~3 ms of guest CPU. Memory per run does not change (~1.5
MB while it runs). Limits are measured in milliseconds, so a slower machine gets less compute per
budget, but the event-loop bound stays the same. 50 ms of CPU is still far more than a reminder (0.3
ms here) or a mapping load (0.6 ms) needs.

## Limits (each has a test in `src/runner.test.ts`)

| Limit                                                                                                                                                                                         | quickjs-wasi                  | quickjs-emscripten |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------ |
| Wall time, including time awaiting a tool (`wallMs`)                                                                                                                                          | holds                         | holds              |
| Busy loop interrupted (`cpuMs`, summed guest time; also the event-loop bound); the guest cannot catch it                                                                                      | holds                         | holds              |
| Memory (`memoryBytes`); uncatchable `out of memory`                                                                                                                                           | holds                         | **does not hold**  |
| Stack depth (`stackBytes`)                                                                                                                                                                    | holds (RangeError with line)  | holds              |
| Tool calls per run, even if the guest catches the rejection                                                                                                                                   | holds                         | holds              |
| Size of params, of each tool's arguments and result, and of the result                                                                                                                        | holds                         | holds              |
| Awaiting something that can never settle ends at once (`stuck`)                                                                                                                               | holds                         | holds              |
| Isolation: no `process`/`Bun`/`require`/`fetch`/`setTimeout`/`console`/`performance`, the bridge function hidden, `tools` frozen, nothing reachable through `tools.x.constructor.constructor` | holds                         | holds              |
| Clock: `Date.now()` and `new Date()` are `ctx.now` and do not move                                                                                                                            | holds (WASI `clock_time_get`) | holds (guest shim) |
| Runs share no state (globals, prototypes)                                                                                                                                                     | holds                         | holds              |

## The runner (what #39 copies)

`src/common.ts` (the contract, prelude, limits and errors) and `src/wasi.ts` (~250 lines).

```ts
run(code, { params, ctx: { now }, tools, limits }) →
  { ok: true, result, stats } | { ok: false, error: { kind, limit?, message, line?, column?, stack? }, stats }
check(code) → { ok: true } | { ok: false, error }   // parse only
```

- `code` is a function body. It is wrapped as `(async function (params, ctx, tools) {…\n})` with the
  prefix on line 1, so the user's line numbers are the guest's line numbers. Errors come back as
  `kind: "syntax" | "runtime" | "limit"`, with a message a model can act on (`Error: no items`,
  `TypeError: not a function` for an unknown tool, `tools.broken.fail failed: upstream said no`, or
  "the function computed for more than 50 ms; is there a loop that never ends?"). They also carry
  the line and column and a stack trimmed to `app.js` frames.
- `tools` is a nested object of async host functions. It is flattened to paths. The guest gets a
  frozen tree of async functions over one hidden host function. Arguments and results cross as JSON
  strings and are awaited in the guest, and `Promise.all` over tools works. A failing tool rejects in
  the guest, which may catch it.
- One fresh VM per run, from a `WebAssembly.Module` compiled once per process.
  `intrinsics: ALL & ~PERFORMANCE & ~WEAK_REF`. `eval` stays: the host evaluates through it, and eval
  in the guest is still the guest.
- **The turnstile (`yieldToLoop`) matters most.** Every entry into a guest waits for its own
  event-loop turn, through one shared promise chain and `setImmediate`. Without it, 20 concurrent
  runs chained through microtasks and blocked the loop for 1 s; with it, the block is one slice
  (≤ cpuMs).
- Tool calls the function did not await still finish before the run reports done, so a forgotten
  `await tools.store.set(…)` is not cut off.
- Results from tools that settle after the run has ended are dropped. A late settlement never touches
  a disposed VM.
- Defaults: wall 5 s, CPU 50 ms, memory 16 MB, stack 256 KB, 50 tool calls, params 64 KB, tool
  I/O 256 KB, result 64 KB.

**Save time:** `check()` parses with `COMPILE_ONLY` in ~1 ms. A test run is a normal `run()` with
mock or draft tools (~2 ms), so validating every function of a manifest at save is cheap.

**Open points for #39:**

- Give the guest a `console.log` that collects lines into the test-run result (models use it to learn
  shapes).
- Choose the guest's timezone. It is UTC here; the hub's zone would make `new Date(ctx.now).getHours()`
  local.
- Decide whether un-awaited tool failures should surface.
- Include QuickJS-NG's MIT notice in third-party notices when we ship the binary.

## Licences

`quickjs-wasi` is MIT (Vercel). The QuickJS-NG it embeds is MIT, and wasi-libc is permissive.
`quickjs-emscripten` and `@jitl/*` are MIT. All of them fit FSL-1.1-ALv2 for the hub and Apache-2.0
for the SDK packages.

## On a phone later (no experiment)

The runner's contract (prelude, tool bridge, limits, error shape, turnstile) has no Bun-specific
parts. Only the ~150-line engine binding is tied to WebAssembly. React Native's Hermes has no
WebAssembly, so `quickjs-wasi` will not run there as is. The same engine (QuickJS-NG) is available
natively through a JSI module, or the same `.wasm` can be compiled ahead of time to native code for
React Native. A PWA or WebView has WebAssembly and runs `quickjs-wasi` unchanged. Pocket mode means
rewriting the binding, not the runtime: keep `Runner` engine-agnostic in #39.
