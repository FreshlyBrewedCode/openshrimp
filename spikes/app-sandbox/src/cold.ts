// Process start → first finished run, in a fresh Bun process. Run: bun src/cold.ts [wasi|em]
const t0 = performance.now(); // ms since process start
const which = process.argv[2] ?? "wasi";
const runner =
  which === "wasi"
    ? (await import("./wasi.ts")).createWasiRunner()
    : await (await import("./emscripten.ts")).createEmscriptenRunner("ng");
const t1 = performance.now();
const r = await runner.run(`return (await tools.store.get("/x")) + 1;`, {
  ctx: { now: 0 },
  tools: { store: { get: async () => 41 } },
});
const t2 = performance.now();
console.log(
  JSON.stringify({
    which,
    ok: r.ok,
    bunStart: +t0.toFixed(1),
    importAndLoad: +(t1 - t0).toFixed(1),
    firstRun: +(t2 - t1).toFixed(1),
  }),
);
