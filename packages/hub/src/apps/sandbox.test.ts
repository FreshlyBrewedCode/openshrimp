// The sandbox contract (spike #29's tests, kept): async tools, errors as data, every limit.
import { describe, expect, test } from "bun:test";
import { createQuickJsRunner } from "./quickjs.ts";
import type { Runner, RunResult, ToolTree } from "./sandbox.ts";

const runners: Runner[] = [createQuickJsRunner()];
const now = Date.UTC(2026, 11, 7, 19, 0, 0);

function memoryTools() {
  const store: Record<string, unknown> = { items: [] };
  const shown: unknown[] = [];
  const tools: ToolTree = {
    store: {
      get: async (path) => store[String(path).slice(1)] ?? null,
      set: async (path, value) => {
        store[String(path).slice(1)] = value as never;
        return true;
      },
    },
    screen: { show: async (template, opts) => (shown.push({ template, opts }), undefined) },
    schedule: {
      once: async (_at, _fn, _p) => {
        await Bun.sleep(2);
        return { id: "s1" };
      },
    },
    slow: { wait: async (ms) => (await Bun.sleep(Number(ms)), "done") },
    broken: {
      fail: async () => {
        throw new Error("upstream said no");
      },
    },
  };
  return { tools, store, shown };
}

const expectErr = (r: RunResult) => {
  if (r.ok) throw new Error(`expected an error, got ${JSON.stringify(r.result)}`);
  return r.error;
};

for (const runner of runners) {
  describe(runner.name, () => {
    test("a reminder firing: async/await over nested tools, JSON both ways", async () => {
      const { tools, shown } = memoryTools();
      const code = `
        const items = (await tools.store.get("/items")) ?? [];
        items.push({ id: params.id, text: params.text, at: ctx.now });
        await tools.store.set("/items", items);
        await tools.screen.show("due", { key: params.id, state: { text: params.text } });
        const s = await tools.schedule.once("+30m", "fire", { id: params.id });
        return { count: items.length, scheduled: s.id };`;
      const r = await runner.run(code, {
        params: { id: "r1", text: "Trash" },
        ctx: { now },
        tools,
      });
      expect(r).toMatchObject({ ok: true, result: { count: 1, scheduled: "s1" } });
      expect(shown).toEqual([{ template: "due", opts: { key: "r1", state: { text: "Trash" } } }]);
      expect(r.stats.toolCalls).toBe(4);
    });

    test("tool calls can run concurrently with Promise.all", async () => {
      // All four are in flight at once (counted, not timed: a loaded machine stretches time).
      let open = 0;
      let most = 0;
      const tools: ToolTree = {
        slow: {
          wait: async (ms) => {
            most = Math.max(most, ++open);
            await Bun.sleep(Number(ms));
            open--;
            return "done";
          },
        },
      };
      const r = await runner.run(
        `return await Promise.all([1,2,3,4].map(() => tools.slow.wait(50)));`,
        { ctx: { now }, tools },
      );
      expect(r).toMatchObject({ ok: true, result: ["done", "done", "done", "done"] });
      expect(most).toBe(4);
    });

    test("isolation: no host globals, no network, no fs, no clock beyond ctx.now", async () => {
      const r = await runner.run(
        `return {
          kinds: [typeof process, typeof Bun, typeof require, typeof fetch, typeof XMLHttpRequest, typeof setTimeout,
                  typeof performance, typeof __call, typeof std, typeof os, typeof WebAssembly],
          now: Date.now(), d: new Date().toISOString(), later: Date.now(),
          frozen: Object.isFrozen(tools) && Object.isFrozen(tools.store),
        };`,
        { ctx: { now }, tools: memoryTools().tools },
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const out = r.result as {
        kinds: string[];
        now: number;
        d: string;
        later: number;
        frozen: boolean;
      };
      expect(out.kinds.every((k) => k === "undefined")).toBe(true);
      expect(out.now).toBe(now);
      expect(out.later).toBe(now);
      expect(out.d).toBe("2026-12-07T19:00:00.000Z");
      expect(out.frozen).toBe(true);
    });

    test("isolation: the guest cannot reach the host through a tool function", async () => {
      const r = await runner.run(
        `const F = tools.store.get.constructor.constructor;
         return [F("return typeof process")(), typeof F("return this")().Bun];`,
        { ctx: { now }, tools: memoryTools().tools },
      );
      expect(r).toMatchObject({ ok: true, result: ["undefined", "undefined"] });
    });

    test("syntax error: kind, message and the user's line", async () => {
      const e = expectErr(
        await runner.run(`const a = 1;\nconst b = ;\nreturn a;`, { ctx: { now } }),
      );
      expect(e.kind).toBe("syntax");
      expect(e.line).toBe(2);
    });

    test("thrown error: message and line", async () => {
      const e = expectErr(
        await runner.run(`const a = 1;\n\nthrow new Error("no items");`, { ctx: { now } }),
      );
      expect(e).toMatchObject({ kind: "runtime", message: "Error: no items", line: 3 });
    });

    test("bad tool call: a tool that does not exist", async () => {
      const e = expectErr(
        await runner.run(`\nawait tools.store.delete("/x");`, {
          ctx: { now },
          tools: memoryTools().tools,
        }),
      );
      expect(e.kind).toBe("runtime");
      expect(e.message).toContain("not a function");
      expect(e.line).toBe(2);
    });

    test("bad tool call: a tool that fails; the guest may catch it", async () => {
      const { tools } = memoryTools();
      const e = expectErr(await runner.run(`await tools.broken.fail();`, { ctx: { now }, tools }));
      expect(e.message).toBe("Error: tools.broken.fail failed: upstream said no");
      const r = await runner.run(
        `try { await tools.broken.fail(); } catch (e) { return "caught: " + e.message; }`,
        { ctx: { now }, tools },
      );
      expect(r).toMatchObject({
        ok: true,
        result: "caught: tools.broken.fail failed: upstream said no",
      });
    });

    test("bad tool call: arguments that are not JSON", async () => {
      const e = expectErr(
        await runner.run(`await tools.store.set("/x", 10n);`, {
          ctx: { now },
          tools: memoryTools().tools,
        }),
      );
      expect(e.kind).toBe("runtime");
      expect(e.message).toContain("TypeError");
    });

    test("limit: wall time includes time spent awaiting a tool", async () => {
      const t = performance.now();
      const e = expectErr(
        await runner.run(`await tools.slow.wait(5000); return 1;`, {
          ctx: { now },
          tools: memoryTools().tools,
          limits: { wallMs: 200 },
        }),
      );
      expect(e).toMatchObject({ kind: "limit", limit: "wall" });
      // Ended by the 200 ms limit, not by the tool's 5 s (a margin a loaded runner cannot eat).
      expect(performance.now() - t).toBeLessThan(2500);
    });

    test("limit: a busy loop is interrupted, and so is one after an await", async () => {
      for (const code of [`while (true) {}`, `await tools.slow.wait(10);\nfor (;;) {}`]) {
        const t = performance.now();
        const e = expectErr(
          await runner.run(code, {
            ctx: { now },
            tools: memoryTools().tools,
            limits: { cpuMs: 50 },
          }),
        );
        expect(e).toMatchObject({ kind: "limit", limit: "cpu" });
        // Interrupted at once, long before the 5 s wall time would end it.
        expect(performance.now() - t).toBeLessThan(2500);
      }
    });

    test("limit: a busy loop cannot catch the interrupt", async () => {
      const e = expectErr(
        await runner.run(`for (;;) { try { while (true) {} } catch (e) {} }`, {
          ctx: { now },
          limits: { cpuMs: 50 },
        }),
      );
      expect(e).toMatchObject({ kind: "limit", limit: "cpu" });
    });

    test("limit: memory (160 MB of arrays under an 8 MB limit)", async () => {
      const e = expectErr(
        await runner.run(
          `const a = []; for (let i = 0; i < 200; i++) a.push(new Array(100000).fill(i)); return a.length;`,
          {
            ctx: { now },
            limits: { memoryBytes: 8 << 20, cpuMs: 5000 },
          },
        ),
      );
      expect(e).toMatchObject({ kind: "limit", limit: "memory" });
    });

    test("limit: memory cannot be caught by the guest", async () => {
      const e = expectErr(
        await runner.run(
          `try { const a = []; for (let i = 0; i < 200; i++) a.push(("x" + i).repeat(100000)); } catch (e) { return "caught"; }`,
          {
            ctx: { now },
            limits: { memoryBytes: 8 << 20, cpuMs: 5000 },
          },
        ),
      );
      expect(e).toMatchObject({ kind: "limit", limit: "memory" });
    });

    test("limit: stack depth", async () => {
      const e = expectErr(
        await runner.run(`function f(n) { return f(n + 1) + 1; }\nreturn f(0);`, { ctx: { now } }),
      );
      expect(e).toMatchObject({ kind: "limit", limit: "stack", line: 1 });
    });

    test("limit: number of tool calls, even if the guest catches the rejection", async () => {
      const e = expectErr(
        await runner.run(
          `for (let i = 0; i < 100; i++) { try { await tools.store.get("/items"); } catch {} } return "kept going";`,
          {
            ctx: { now },
            tools: memoryTools().tools,
            limits: { toolCalls: 10 },
          },
        ),
      );
      expect(e).toMatchObject({ kind: "limit", limit: "toolCalls" });
    });

    test("limit: size of params, tool arguments, tool results and the result", async () => {
      const big = "x".repeat(10_000);
      const limits = { paramsBytes: 4096, toolIoBytes: 4096, resultBytes: 4096 };
      const { tools } = memoryTools();
      expect(
        expectErr(await runner.run(`return 1;`, { params: { big }, ctx: { now }, limits })),
      ).toMatchObject({ limit: "params" });
      expect(
        expectErr(
          await runner.run(`await tools.store.set("/a", "x".repeat(10000));`, {
            ctx: { now },
            tools,
            limits,
          }),
        ),
      ).toMatchObject({
        limit: "toolIo",
      });
      const bigTools: ToolTree = { data: { load: async () => big } };
      expect(
        expectErr(
          await runner.run(`return (await tools.data.load()).length;`, {
            ctx: { now },
            tools: bigTools,
            limits,
          }),
        ),
      ).toMatchObject({
        limit: "toolIo",
      });
      expect(
        expectErr(await runner.run(`return "x".repeat(10000);`, { ctx: { now }, limits })),
      ).toMatchObject({ limit: "result" });
    });

    test("limit: awaiting something that never settles ends at once", async () => {
      const e = expectErr(await runner.run(`await new Promise(() => {});`, { ctx: { now } }));
      expect(e).toMatchObject({ kind: "limit", limit: "stuck" });
    });

    test("the hub's event loop stays responsive while a run spins", async () => {
      // The longest stretch the main thread spent between two timer turns, counted in its own
      // CPU time: a stretch the guest blocked shows in both clocks, while the OS pausing the
      // whole process on a loaded machine (tens of ms on a busy CI runner) shows on the wall
      // clock only. So the smaller of the two is the time the hub's loop was really blocked.
      let last = performance.now();
      let lastCpu = process.threadCpuUsage();
      let worst = 0;
      const probe = setInterval(() => {
        const t = performance.now();
        const cpu = process.threadCpuUsage(lastCpu);
        const cpuMs = (cpu.user + cpu.system) / 1000;
        worst = Math.max(worst, Math.min(t - last, cpuMs));
        last = t;
        lastCpu = process.threadCpuUsage();
      }, 1);
      const runs = await Promise.all(
        Array.from({ length: 4 }, () =>
          runner.run(
            `for (let i = 0; ; i++) { if (i % 1000 === 0) await tools.store.get("/items"); }`,
            {
              ctx: { now },
              tools: memoryTools().tools,
              // The CPU budget ends each run; the wall time and the calls only bound a hang (four
              // runs share one thread, and a loaded runner gives it a fraction of a core; the CPU
              // clock moves in scheduler ticks, so the calls per 100 ms vary).
              limits: { cpuMs: 100, wallMs: 20_000, toolCalls: 1_000_000 },
            },
          ),
        ),
      );
      clearInterval(probe);
      for (const r of runs) expect(expectErr(r).limit).toBe("cpu");
      // Each synchronous stretch is short (it awaits often); no single block may approach cpuMs.
      expect(worst).toBeLessThan(50);
    });

    test("save-time check parses without running", async () => {
      expect(await runner.check(`while (true) {}`)).toEqual({ ok: true });
      const c = await runner.check(`const a = 1;\nreturn a +;`);
      expect(c.ok).toBe(false);
      if (!c.ok) expect(c.error).toMatchObject({ kind: "syntax", line: 2 });
    });

    test("tool calls the function forgot to await still finish before the run ends", async () => {
      let written = false;
      const tools: ToolTree = {
        store: { set: async () => (await Bun.sleep(30), (written = true)) },
      };
      const r = await runner.run(`tools.store.set("/a", 1); return "early";`, {
        ctx: { now },
        tools,
      });
      expect(r).toMatchObject({ ok: true, result: "early" });
      expect(written).toBe(true);
    });

    test("runs do not share state", async () => {
      await runner.run(`globalThis.leak = 42; Object.prototype.polluted = 1;`, { ctx: { now } });
      const r = await runner.run(`return [typeof leak, ({}).polluted];`, { ctx: { now } });
      expect(r).toMatchObject({ ok: true, result: ["undefined", null] });
    });

    test("console.log is collected (and capped), not printed", async () => {
      const r = await runner.run(
        `console.log("items", [1, 2], { a: 1 }); console.warn("careful"); for (let i = 0; i < 100; i++) console.log(i); return 1;`,
        { ctx: { now } },
      );
      expect(r.ok).toBe(true);
      expect(r.logs.slice(0, 3)).toEqual(['items [1,2] {"a":1}', "warn: careful", "0"]);
      expect(r.logs).toHaveLength(51);
      expect(r.logs.at(-1)).toBe("(more than 50 lines)");
      const failed = await runner.run(`console.log("before"); throw new Error("x");`, {
        ctx: { now },
      });
      expect(failed.logs).toEqual(["before"]);
    });

    test("Date's local time is the hub's zone (with DST); UTC without one", async () => {
      const code = `return [new Date(ctx.now).getHours(), new Date(ctx.winter).getHours(), new Date(ctx.now).toISOString()];`;
      const summer = Date.UTC(2026, 6, 1, 17, 0); // 19:00 in Berlin (CEST)
      const winter = Date.UTC(2026, 11, 7, 18, 0); // 19:00 in Berlin (CET)
      const r = await runner.run(code, {
        ctx: { now: summer, winter },
        timeZone: "Europe/Berlin",
      });
      expect(r).toMatchObject({ ok: true, result: [19, 19, "2026-07-01T17:00:00.000Z"] });
      const utc = await runner.run(code, { ctx: { now: summer, winter } });
      expect(utc).toMatchObject({ ok: true, result: [17, 18, "2026-07-01T17:00:00.000Z"] });
    });

    test("a tool call the function did not await that fails is an error of the run", async () => {
      const { tools } = memoryTools();
      const e = expectErr(
        await runner.run(`tools.broken.fail(); return "early";`, { ctx: { now }, tools }),
      );
      expect(e.kind).toBe("runtime");
      expect(e.message).toBe(
        "Error: tools.broken.fail failed: upstream said no (in a promise the function did not await)",
      );
      // Awaited later, or caught: fine.
      const r = await runner.run(
        `const p = tools.broken.fail(); await tools.slow.wait(5); try { await p; } catch { return "caught"; }`,
        { ctx: { now }, tools },
      );
      expect(r).toMatchObject({ ok: true, result: "caught" });
    });

    test("ctx is frozen JSON", async () => {
      const r = await runner.run(
        `"use strict"; try { ctx.now = 1; } catch (e) { return [ctx.now, ctx.zone, e.name]; }`,
        {
          ctx: { now, zone: "Europe/Berlin" },
        },
      );
      expect(r).toMatchObject({ ok: true, result: [now, "Europe/Berlin", "TypeError"] });
    });
  });
}
