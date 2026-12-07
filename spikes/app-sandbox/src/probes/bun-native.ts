// Does anything Bun ships natively isolate untrusted code? Prints what a guest can reach.
import vm from "node:vm";

// 1. node:vm: a fresh context, but objects passed in (and the context's own intrinsics' constructors)
//    lead back to the host realm.
const sandbox = vm.createContext({ tools: { get: async () => 1 } });
const escaped = vm.runInContext(
  `tools.get.constructor.constructor("return typeof process === 'object' ? Object.keys(process.env).length + ' env vars, can require: ' + (typeof process.mainModule?.require ?? typeof require) : 'no process'")()`,
  sandbox,
);
console.log("node:vm via an injected function:", escaped);
const escaped2 = vm.runInContext(
  `this.constructor.constructor("return typeof Bun")()`,
  vm.createContext({}),
);
console.log("node:vm via the context's own this.constructor:", escaped2);
try {
  console.log(
    "node:vm timeout on a busy loop:",
    vm.runInContext("let i=0; while(true){i++}", vm.createContext({}), { timeout: 50 }),
  );
} catch (e) {
  console.log("node:vm timeout on a busy loop:", (e as Error).message);
}

// 2. ShadowRealm
console.log("ShadowRealm present:", typeof (globalThis as any).ShadowRealm);

// 3. A Worker has its own thread and heap, but the full Bun API surface.
const src = `postMessage({ fetch: typeof fetch, file: typeof Bun?.file, spawn: typeof Bun?.spawn, require: typeof require, process: typeof process })`;
const url = URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
const w = new Worker(url);
w.onmessage = (e) => {
  console.log("Worker globals:", JSON.stringify(e.data));
  w.terminate();
};

// 4. ShadowRealm: separate globals, only primitives and wrapped callables cross. But same thread
//    and heap: no memory limit, and no way to interrupt it.
const realm = new (globalThis as any).ShadowRealm();
console.log(
  "ShadowRealm globals:",
  realm.evaluate(
    `JSON.stringify({ Bun: typeof Bun, process: typeof process, fetch: typeof fetch, setTimeout: typeof setTimeout, n: Object.getOwnPropertyNames(globalThis).length })`,
  ),
);
const t = performance.now();
setTimeout(
  () =>
    console.log(
      `ShadowRealm: a timer due at 10 ms ran after ${Math.round(performance.now() - t)} ms`,
    ),
  10,
);
realm.evaluate(`const s = Date.now(); while (Date.now() - s < 300) {}`); // nothing can stop this early
