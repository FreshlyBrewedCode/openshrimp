import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Scheduler } from "../schedule.ts";
import { ManualClock } from "../test-kit.ts";
import { getAt, mergePatch, setAt } from "./pointer.ts";
import { createQuickJsRunner } from "./quickjs.ts";
import { lampApp, remindersApp } from "./test-apps.ts";
import { validate } from "./validate.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function deps() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-validate-"));
  dirs.push(dir);
  const clock = new ManualClock(Date.UTC(2026, 11, 7, 17, 0));
  const scheduler = new Scheduler({
    dir,
    clock,
    timeZone: "Europe/Berlin",
  });
  return { scheduler, runner: createQuickJsRunner(), clock };
}

describe("validate", () => {
  test("the reminders app: test runs follow what each run leads to", async () => {
    const v = await validate(remindersApp(), deps());
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.testRuns.map((r) => [r.fn, r.params, r.ok])).toEqual([
      ["add", { text: "Take out the trash", at: "19:00" }, true],
      ["fire", { id: "r1" }, true], // add scheduled it
      ["answer", { key: "r1", template: "due", answer: "later" }, true], // fire showed "due"
      ["answer", { key: "r1", template: "due", answer: "done" }, true],
      ["clear", { key: "r1" }, true], // answer scheduled it
      ["remove", { id: "r1" }, true],
      ["list", {}, true],
    ]);
    expect(v.testRuns[3]?.logs).toEqual(["one-off r1 done"]);
  });

  test("the example in docs/agents/apps.md is valid", async () => {
    const guide = readFileSync(new URL("../../../../docs/agents/apps.md", import.meta.url), "utf8");
    const example = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(guide)![1]!);
    const v = await validate(example, deps());
    expect(v.errors).toEqual([]);
    expect(v.testRuns.map((r) => r.fn)).toEqual(["add", "fire", "answer", "answer"]);
  });

  test("functions nobody reaches run with their sample, a trigger's params or {}", async () => {
    const v = await validate(lampApp(), deps());
    expect(v.ok).toBe(true);
    expect(v.testRuns.map((r) => [r.fn, r.params])).toEqual([
      ["flip", { key: "sample", template: "switch", value: true }],
      ["nudge", {}],
      ["seen", { key: "main", template: "nudge" }],
      ["tick", {}],
    ]);
  });

  test("a function that fails its test run: the error, its line, and what to do", async () => {
    const app = remindersApp();
    app.functions.fire.code = app.functions.fire.code.replace(
      `if (!item) return "gone";`,
      `if (!item) return "gone";\nconst when = item.when.toUpperCase();`,
    );
    const v = await validate(app, deps());
    expect(v.ok).toBe(false);
    expect(v.errors).toEqual([
      `/functions/fire: the test run with params {"id":"r1"} failed: TypeError: cannot read property 'toUpperCase' of undefined (line 3, column 14). Fix the code, or give it a "sample" with params it can take.`,
    ]);
  });

  test("syntax errors, schedule forms and sizes are caught before any run", async () => {
    const app = remindersApp();
    const v = await validate(
      {
        ...app,
        functions: { ...app.functions, fire: { code: "const a = 1;\nreturn a +;" } },
        triggers: [{ at: "7pm", run: "fire" }],
        loads: [{ every: "5s", run: "fire" }],
      },
      deps(),
    );
    expect(v.errors).toEqual([
      `/triggers/0: at is epoch ms, an ISO time, "+30m" / "+1h30m" or "19:00", not "7pm".`,
      "/loads/0: every is 10 seconds to a year, in whole seconds.",
      "/functions/fire/code: SyntaxError: unexpected token in expression: ';' (line 2, column 11).",
    ]);
    expect(v.testRuns).toEqual([]);
    const big = await validate({ ...app, state: { blob: "x".repeat(70_000) } }, deps());
    expect(big.errors).toEqual(["/state: the initial store is 70017 bytes; the limit is 65536."]);
  });

  test("a widget a function shows is checked against its template", async () => {
    const app = remindersApp();
    app.functions.fire.code = app.functions.fire.code.replace(
      "state: { text: item.text }",
      "state: { text: item.text + item.text + item.text }",
    );
    const v = await validate(app, deps());
    expect(v.errors[0]).toContain(
      `/functions/fire: the test run with params {"id":"r1"} failed: Error: tools.screen.show failed: Error at /elements/text/props/text: "text" (Headline): text is 54 characters; the limit is 40.`,
    );
  });
});

describe("validate: #55", () => {
  test("a trigger at a time that has passed is a warning", async () => {
    const app = lampApp();
    const v = await validate(
      { ...app, triggers: [{ run: "nudge", at: "2026-12-01T09:00" }, ...(app.triggers ?? [])] },
      deps(),
    );
    expect(v.ok).toBe(true);
    expect(v.warnings).toContain(
      '/triggers/0: at "2026-12-01T09:00" has passed: it fires once, right after the app is kept, and never again. Give a time to come, or "hh:mm" with repeat.',
    );
    // A time to come, "+30m" and "hh:mm" are not.
    const ok = await validate(
      {
        ...app,
        triggers: [
          { run: "nudge", at: "2026-12-24T09:00" },
          { run: "nudge", at: "+30m" },
          { run: "nudge", at: "07:00" },
        ],
      },
      deps(),
    );
    expect(ok.warnings.filter((w) => w.includes("has passed"))).toEqual([]);
  });

  test("each scheduled function runs twice with the same params: one that does something again is a warning", async () => {
    // The lamp's nudge counts each run: a firing run twice counts twice.
    const lamp = await validate(lampApp(), deps());
    expect(lamp.ok).toBe(true);
    expect(lamp.warnings).toContain(
      "/functions/nudge: run a second time with params {} it changed the store, the screen or the schedules again. A schedule can fire twice with the same params (after a restart, or when a failed run is tried again): make a second run do nothing new, e.g. check whether the item was handled already.",
    );
    // A function that fails the second time, and one that schedules anew (a generated id) each time.
    const app = remindersApp();
    const bad = await validate(
      {
        ...app,
        functions: {
          ...app.functions,
          // Fails when run again.
          fire: {
            ...app.functions.fire,
            code: `if (await tools.store.get("/fired")) throw new Error("fired already");\nawait tools.store.set("/fired", true);\n${app.functions.fire.code}`,
          },
          // Schedules something new each time (no id: a generated one).
          clear: { code: 'await tools.schedule.once("+1h", "answer", { key: "x" });' },
        },
      },
      deps(),
    );
    expect(bad.warnings.filter((w) => w.includes("run a second time"))).toEqual([
      expect.stringMatching(
        /^\/functions\/fire: run a second time with params \{"id":"r1"\} it failed: Error: fired already/,
      ),
      expect.stringMatching(
        /^\/functions\/clear: run a second time with params .* changed the store, the screen or the schedules again/,
      ),
    ]);
    // Idempotent ones are quiet.
    const good = await validate(remindersApp(), deps());
    expect(good.warnings.filter((w) => w.includes("run a second time"))).toEqual([]);
  });
});

describe("pointers into the store", () => {
  test("get, set (creating objects, appending to arrays) and merge patches", () => {
    const doc: Record<string, unknown> = { items: [{ id: "a" }] };
    expect(getAt(doc, "/items/0/id")).toBe("a");
    expect(getAt(doc, "")).toBe(doc);
    expect(getAt(doc, "/nope/x")).toBeUndefined();
    setAt(doc, "/items/-", { id: "b" });
    setAt(doc, "/settings/snooze", 30);
    setAt(doc, "/a~1b", 1);
    expect(doc).toEqual({ items: [{ id: "a" }, { id: "b" }], settings: { snooze: 30 }, "a/b": 1 });
    expect(() => setAt(doc, "/items/5", 1)).toThrow(
      'an array takes an index from 0 to 2, or "-" to append',
    );
    expect(() => setAt(doc, "items", 1)).toThrow("a JSON Pointer");
    expect(() => setAt(doc, "", [])).toThrow("the store is one JSON object");
    expect(mergePatch({ a: 1, b: { c: 2, d: 3 } }, { a: null, b: { c: 4 }, e: 5 })).toEqual({
      b: { c: 4, d: 3 },
      e: 5,
    });
  });

  test("a __proto__ key is a plain key, not the prototype", () => {
    const doc: Record<string, unknown> = {};
    setAt(doc, "/__proto__/polluted", 1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(doc)).toBe(Object.prototype);
    const merged = mergePatch({}, JSON.parse(`{"__proto__": {"polluted": 1}}`)) as object;
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
