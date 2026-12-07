// Numbers for the verdict. Run: nix develop -c bun src/bench.ts
import { QuickJS } from "quickjs-wasi";
import type { Runner, ToolTree } from "./common.ts";
import { createEmscriptenRunner, loadEmscriptenModule } from "./emscripten.ts";
import { createWasiRunner, loadWasiModule } from "./wasi.ts";

const now = Date.UTC(2026, 11, 7, 19);
const pct = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length * p) / 100))]!;
const f = (n: number) => (n < 10 ? n.toFixed(2) : n.toFixed(1));
const rows: string[][] = [];
const row = (...cells: string[]) => (rows.push(cells), console.log(cells.join(" | ")));

/** Longest gap between ticks of a 1 ms interval while `fn` runs: the longest the event loop was blocked. */
async function withBlockProbe<T>(fn: () => Promise<T>): Promise<{ value: T; worstBlock: number }> {
  let last = performance.now();
  let worst = 0;
  const probe = setInterval(() => {
    const t = performance.now();
    worst = Math.max(worst, t - last);
    last = t;
  }, 1);
  const value = await fn();
  clearInterval(probe);
  return { value, worstBlock: Math.max(worst, performance.now() - last) };
}

function hubTools(latencyMs = 0): ToolTree {
  const store: Record<string, unknown> = {
    items: [{ id: "r1", text: "Take out the trash", at: "19:00" }],
  };
  const wait = () => (latencyMs ? Bun.sleep(latencyMs) : Promise.resolve());
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: `pr-${i}`,
    title: `Fix the thing number ${i} in the module that does stuff`,
    author: `dev${i % 7}`,
    state: i % 3 ? "open" : "merged",
    updated: now - i * 3_600_000,
    labels: ["bug", "p2"],
  }));
  return {
    store: {
      get: async (p) => (await wait(), store[String(p).slice(1)] ?? null),
      set: async (p, v) => (await wait(), (store[String(p).slice(1)] = v), true),
    },
    screen: { show: async () => (await wait(), undefined) },
    schedule: { once: async () => (await wait(), { id: "s1" }) },
    github: { pulls: async () => (await wait(), rows) },
  };
}

// A reminder firing: read the item, show the card, schedule the follow-up.
const REMINDER = `
const items = await tools.store.get("/items");
const item = items.find((i) => i.id === params.id);
if (!item) return null;
await tools.screen.show("due", { key: item.id, state: { text: item.text } });
await tools.schedule.once("+30m", "fire", { id: item.id });
return { shown: item.id };`;

// A load that maps 50 rows into widget rows.
const LOAD50 = `
const prs = await tools.github.pulls({ repo: params.repo });
const open = prs.filter((p) => p.state === "open");
return {
  count: open.length,
  rows: prs.map((p) => ({
    key: p.id,
    label: p.title.length > 24 ? p.title.slice(0, 23) + "…" : p.title,
    value: p.state === "open" ? Math.round((ctx.now - p.updated) / 3600000) + "h" : "merged",
    tone: p.labels.includes("bug") ? "warn" : "neutral",
  })),
};`;

async function timeRuns(runner: Runner, code: string, n: number, params: unknown) {
  const tools = hubTools();
  for (let i = 0; i < 20; i++)
    await runner.run(code, { params: params as never, ctx: { now }, tools });
  const times: number[] = [];
  let cpu = 0;
  for (let i = 0; i < n; i++) {
    const r = await runner.run(code, { params: params as never, ctx: { now }, tools });
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    times.push(r.stats.ms);
    cpu += r.stats.cpuMs;
  }
  return { p50: pct(times, 50), p95: pct(times, 95), cpu: cpu / n };
}

console.log(`Bun ${Bun.version}, ${navigator.hardwareConcurrency} threads\n`);

// --- cold start -----------------------------------------------------------------------------
{
  let t = performance.now();
  loadWasiModule();
  const wasiCompile = performance.now() - t;
  t = performance.now();
  const vm = await QuickJS.create({ wasm: loadWasiModule() });
  vm.dispose();
  const wasiFirstVm = performance.now() - t;
  t = performance.now();
  await loadEmscriptenModule("ng");
  const emLoad = performance.now() - t;
  row(
    "cold start: read + compile the WASM module",
    `wasi ${f(wasiCompile)} ms (+ first VM ${f(wasiFirstVm)} ms)`,
    `emscripten ${f(emLoad)} ms`,
  );
}

const wasi = createWasiRunner();
const em = await createEmscriptenRunner("ng");

// --- new VM per run vs reuse ----------------------------------------------------------------
{
  const mod = loadWasiModule();
  const n = 300;
  let t = performance.now();
  for (let i = 0; i < n; i++) (await QuickJS.create({ wasm: mod })).dispose();
  const create = (performance.now() - t) / n;
  const vm = await QuickJS.create({ wasm: mod });
  t = performance.now();
  for (let i = 0; i < n; i++)
    vm.evalCode(`(async function (params, ctx, tools) {${REMINDER}\n})`).dispose();
  const reuse = (performance.now() - t) / n;
  vm.dispose();

  const emMod = await loadEmscriptenModule("ng");
  t = performance.now();
  for (let i = 0; i < n; i++) {
    const rt = emMod.newRuntime();
    rt.newContext().dispose();
    rt.dispose();
  }
  const emCreate = (performance.now() - t) / n;
  row(
    "new VM/context per run (create + dispose)",
    `wasi ${f(create)} ms`,
    `emscripten ${f(emCreate)} ms`,
  );
  row("reuse a VM: compile the function only", `wasi ${f(reuse)} ms`, "");
}

// --- warm runs ------------------------------------------------------------------------------
for (const [label, code, params] of [
  ["warm run: reminder firing (3 tool calls), p50 / p95 / guest cpu", REMINDER, { id: "r1" }],
  ["warm run: load mapping 50 rows (1 tool call), p50 / p95 / guest cpu", LOAD50, { repo: "x/y" }],
] as const) {
  const a = await timeRuns(wasi, code, 300, params);
  const b = await timeRuns(em, code, 300, params);
  row(
    label,
    `wasi ${f(a.p50)} / ${f(a.p95)} / ${f(a.cpu)} ms`,
    `emscripten ${f(b.p50)} / ${f(b.p95)} / ${f(b.cpu)} ms`,
  );
}

// --- compute speed (interrupt handler cost) --------------------------------------------------
{
  const code = `let s = 0; for (let i = 0; i < 2e6; i++) s = (s + i * 7) % 1000003; return s;`;
  const a = await wasi.run(code, { ctx: { now }, limits: { cpuMs: 5000 } });
  const b = await em.run(code, { ctx: { now }, limits: { cpuMs: 5000 } });
  row(
    "compute: 2M loop iterations",
    `wasi ${f(a.stats.cpuMs)} ms`,
    `emscripten ${f(b.stats.cpuMs)} ms`,
  );
}

// --- save-time check --------------------------------------------------------------------------
{
  const n = 200;
  let t = performance.now();
  for (let i = 0; i < n; i++) await wasi.check(LOAD50);
  const a = (performance.now() - t) / n;
  t = performance.now();
  for (let i = 0; i < n; i++) await em.check(LOAD50);
  const b = (performance.now() - t) / n;
  row("save-time syntax check (parse only)", `wasi ${f(a)} ms`, `emscripten ${f(b)} ms`);
}

// --- memory per VM ------------------------------------------------------------------------
{
  const mod = loadWasiModule();
  Bun.gc(true);
  const before = process.memoryUsage().rss;
  const vms: QuickJS[] = [];
  for (let i = 0; i < 100; i++) {
    const vm = await QuickJS.create({ wasm: mod, memoryLimit: 16 << 20 });
    vm.evalCode(`globalThis.f = (async function (params, ctx, tools) {${LOAD50}\n})`).dispose();
    vms.push(vm);
  }
  Bun.gc(true);
  const after = process.memoryUsage().rss;
  const heap = vms[0]!.getAllocatedSize();
  const linear = (vms[0] as unknown as { exports?: { memory: WebAssembly.Memory } }).exports?.memory
    .buffer.byteLength;
  for (const vm of vms) vm.dispose();
  row(
    "memory per idle VM (100 held at once)",
    `wasi ${f((after - before) / 100 / 1024 / 1024)} MB RSS each, QuickJS heap ${f(heap / 1024)} KB${linear ? `, linear memory ${f(linear / 1024 / 1024)} MB` : ""}`,
    "",
  );

  const emMod = await loadEmscriptenModule("ng");
  Bun.gc(true);
  const b2 = process.memoryUsage().rss;
  const held: Array<{ dispose(): void }> = [];
  for (let i = 0; i < 100; i++) {
    const rt = emMod.newRuntime();
    const ctx = rt.newContext();
    ctx.evalCode(`globalThis.f = (async function (params, ctx, tools) {${LOAD50}\n})`).dispose();
    held.push(ctx, rt);
  }
  Bun.gc(true);
  const a2 = process.memoryUsage().rss;
  for (const h of held) h.dispose();
  rows[rows.length - 1]![2] = `emscripten ${f((a2 - b2) / 100 / 1024 / 1024)} MB RSS each`;
  console.log("  emscripten:", rows[rows.length - 1]![2]);
}

// --- 20 at once ---------------------------------------------------------------------------
for (const runner of [wasi, em]) {
  const tools = hubTools(10); // each tool call takes 10 ms, like a real store write or a local MCP
  const { value, worstBlock } = await withBlockProbe(async () => {
    const t = performance.now();
    const rs = await Promise.all(
      Array.from({ length: 20 }, () =>
        runner.run(REMINDER, { params: { id: "r1" }, ctx: { now }, tools }),
      ),
    );
    return { ms: performance.now() - t, ok: rs.every((r) => r.ok) };
  });
  row(
    `20 reminder runs at once (tools take 10 ms each): total / longest event-loop block`,
    runner.name,
    `${f(value.ms)} ms / ${f(worstBlock)} ms (all ok: ${value.ok})`,
  );
}
for (const runner of [wasi, em]) {
  const tools = hubTools(0);
  const { value, worstBlock } = await withBlockProbe(async () => {
    const t = performance.now();
    const rs = await Promise.all(
      Array.from({ length: 20 }, () => runner.run(LOAD50, { params: {}, ctx: { now }, tools })),
    );
    return { ms: performance.now() - t, ok: rs.every((r) => r.ok) };
  });
  row(
    `20 loads (50 rows) at once: total / longest block`,
    runner.name,
    `${f(value.ms)} ms / ${f(worstBlock)} ms (all ok: ${value.ok})`,
  );
}

// --- the worst case for the event loop: a busy loop, and 20 of them ----------------------------
for (const runner of [wasi, em]) {
  for (const n of [1, 20]) {
    const { value, worstBlock } = await withBlockProbe(async () => {
      const t = performance.now();
      const rs = await Promise.all(
        Array.from({ length: n }, () =>
          runner.run(`while (true) {}`, { ctx: { now }, limits: { cpuMs: 50 } }),
        ),
      );
      return {
        ms: performance.now() - t,
        limit: rs.every((r) => !r.ok && r.error.limit === "cpu"),
      };
    });
    row(
      `${n} busy loop(s), cpuMs 50: total / longest block`,
      runner.name,
      `${f(value.ms)} ms / ${f(worstBlock)} ms (all stopped: ${value.limit})`,
    );
  }
}

// --- memory comes back after runs that fill their heap --------------------------------------
for (const runner of [wasi, em]) {
  Bun.gc(true);
  const before = process.memoryUsage().rss;
  let peak = before;
  for (let i = 0; i < 30; i++) {
    await runner.run(
      `const a = []; for (let i = 0; i < 400; i++) a.push(new Array(10000).fill(i)); return a.length;`,
      {
        ctx: { now },
        limits: { memoryBytes: 16 << 20, cpuMs: 2000 },
      },
    );
    peak = Math.max(peak, process.memoryUsage().rss);
  }
  Bun.gc(true);
  await Bun.sleep(50);
  Bun.gc(true);
  const after = process.memoryUsage().rss;
  const mb = (n: number) => f(n / 1024 / 1024);
  row(
    "30 runs that allocate ~32 MB each (limit 16 MB): RSS peak / after, vs before",
    runner.name,
    `+${mb(peak - before)} MB / +${mb(after - before)} MB`,
  );
}

await Bun.write(
  new URL("../bench-results.md", import.meta.url),
  [`Bun ${Bun.version}`, "", ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n") + "\n",
);
