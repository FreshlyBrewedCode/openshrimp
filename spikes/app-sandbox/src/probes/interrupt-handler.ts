import { QuickJS } from "quickjs-wasi";
import { loadWasiModule } from "../wasi.ts";
const code = `let s = 0; for (let i = 0; i < 2e6; i++) s = (s + i * 7) % 1000003; s`;
for (const mode of ["none", "count", "perfnow", "every1000"]) {
  let n = 0;
  let dl = performance.now() + 1e9;
  const handler =
    mode === "none"
      ? undefined
      : mode === "count"
        ? () => (n++, false)
        : mode === "perfnow"
          ? () => (n++, performance.now() > dl)
          : () => ++n % 1000 === 0 && performance.now() > dl;
  const vm = await QuickJS.create({ wasm: loadWasiModule(), interruptHandler: handler });
  const t = performance.now();
  vm.evalCode(code).dispose();
  console.log(mode, (performance.now() - t).toFixed(1), "ms, handler calls", n);
  vm.dispose();
}
