import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import ng from "@jitl/quickjs-ng-wasmfile-release-sync";
const mod = await newQuickJSWASMModuleFromVariant(ng);
for (const mode of ["setter", "option", "both-after-ctx"]) {
  const rt =
    mode === "option" ? mod.newRuntime({ memoryLimitBytes: 8 << 20 } as any) : mod.newRuntime();
  if (mode === "setter") rt.setMemoryLimit(8 << 20);
  const ctx = rt.newContext();
  if (mode === "both-after-ctx") rt.setMemoryLimit(8 << 20);
  const r = ctx.evalCode(
    `const a = []; for (let i = 0; i < 200; i++) a.push(new Array(100000).fill(i)); a.length`,
  );
  console.log(mode, r.error ? ctx.dump(r.error) : ctx.dump(r.value));
  console.log(
    rt
      .dumpMemoryUsage()
      .split("\n")
      .filter((l) => /malloc|memory used/.test(l))
      .join(" | "),
  );
  (r.error ?? r.value)!.dispose();
  ctx.dispose();
  rt.dispose();
}
const rt = mod.newRuntime();
rt.setMemoryLimit(8 << 20);
const ctx = rt.newContext();
const r = ctx.evalCode(
  `let s = ""; for (let i = 0; i < 2e6; i++) s += String.fromCharCode(i % 60000); s.length`,
);
console.log("string build", r.error ? ctx.dump(r.error) : ctx.dump(r.value));
