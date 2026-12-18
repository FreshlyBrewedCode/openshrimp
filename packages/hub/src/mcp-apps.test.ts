import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { installBuiltins } from "./apps/builtins.ts";
import { APP_GUIDE, GUIDE_EXAMPLE, POMODORO_EXAMPLE } from "./apps/guide.ts";
import { AppRuntime } from "./apps/runtime.ts";
import { countdownApp } from "./apps/test-apps.ts";
import { openData } from "./data.ts";
import { Hub, type Actor } from "./hub.ts";
import { ACTION_TOOL_BUDGET, actionToolName, APP_TOOLS, AppTools } from "./mcp-apps.ts";
import { callTool, COMPOSE_TOOLS, instructions, MCP_INSTRUCTIONS, toolList } from "./mcp.ts";
import { FakeDevice, hello, ManualClock } from "./test-kit.ts";

// The app tools at the level of a tool call (apps-e2e.test.ts drives them over HTTP).

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-mcp-apps-"));
  dirs.push(dir);
  const clock = new ManualClock(Date.UTC(2026, 11, 7, 17, 0));
  const hub = new Hub({ dev: true, clock });
  new FakeDevice(hub).send(hello());
  const data = openData(dir, { clock, timeZone: "Europe/Berlin" });
  const apps = new AppRuntime({ hub, data, clock });
  apps.start();
  data.schedules.start();
  await installBuiltins(apps, () => {});
  const tools = new AppTools(apps, hub, clock);
  const as =
    (by: Actor) =>
    async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await callTool(hub, name, args, { ...by, apps: tools })) as CallToolResult;
      return { ...r, text: (r.content[0] as { text: string }).text };
    };
  /** Another hub on the same data dir, as after a restart (the first one is left as it is). */
  const reopen = async () => {
    const data2 = openData(dir, { clock, timeZone: "Europe/Berlin" });
    const apps2 = new AppRuntime({ hub, data: data2, clock });
    apps2.start();
    const tools2 = new AppTools(apps2, hub, clock);
    const call2 = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await callTool(hub, name, args, {
        owner: "token:alice",
        compose: true,
        apps: tools2,
      })) as CallToolResult;
      return { ...r, text: (r.content[0] as { text: string }).text };
    };
    return { data: data2, apps: apps2, tools: tools2, call: call2 };
  };
  return {
    dir,
    data,
    reopen,
    hub,
    apps,
    tools,
    call: as({ owner: "token:alice", compose: true }),
    bob: as({ owner: "token:bob", compose: true }),
    watched: as({ owner: "token:hooks", compose: false }),
  };
}

const names = (tools: { name: string }[]) => tools.map((t) => t.name);
const bytes = (v: unknown) => JSON.stringify(v).length;

/** A small app with `n` actions. */
const appWith = (id: string, n: number) => ({
  manifestVersion: 1,
  id,
  title: id,
  description: `The ${id} app.`,
  actions: Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      `a${i}`,
      { description: `Action ${i}.`, code: "return 1;" },
    ]),
  ),
});

describe("the tool list", () => {
  test("watched: nothing; compose: the screen tools, the app tools, then running apps' actions", async () => {
    const { tools, watched } = await setup();
    expect(toolList(false, tools)).toEqual([]);
    expect(names(toolList(true))).toEqual([...COMPOSE_TOOLS]);
    expect(names(toolList(true, tools))).toEqual([
      ...COMPOSE_TOOLS,
      ...APP_TOOLS,
      "reminders_add",
      "reminders_remove",
      "reminders_list",
    ]);
    for (const name of [...APP_TOOLS, "reminders_add"]) {
      const r = await watched(name);
      expect(r.isError).toBe(true);
      expect(r.text).toContain("needs the compose grant");
    }
  });

  test("an action tool carries the app's words and typed params", async () => {
    const { tools } = await setup();
    const add = toolList(true, tools).find((t) => t.name === "reminders_add")!;
    expect(add.description).toStartWith("Reminders: Remind the user of something at a time.");
    expect(add.inputSchema).toMatchObject({
      type: "object",
      required: ["text", "at"],
      additionalProperties: false,
      properties: {
        text: { type: "string", maxLength: 40 },
        repeat: { enum: ["daily", "weekdays"] },
      },
    });
  });

  test("a budget: built-in apps first, then by id; paused and colliding ones are left out", async () => {
    const { apps, tools, call } = await setup();
    for (const [id, n] of [
      ["alpha", 3],
      ["beta", 4],
      ["app", 1], // app_a0: no collision
    ] as const)
      expect(await apps.keep(appWith(id, n))).toMatchObject({ ok: true });
    const listed = names(tools.actionTools(COMPOSE_TOOLS));
    expect(listed).toHaveLength(ACTION_TOOL_BUDGET);
    expect(listed.slice(0, 5)).toEqual([
      "reminders_add",
      "reminders_remove",
      "reminders_list",
      "alpha_a0",
      "alpha_a1",
    ]);
    // Beyond the budget an action is still reachable through app_call.
    expect((await call("app_call", { app: "beta", action: "a3" })).text).toBe("1");
    // Called by its tool name anyway (a client may have an older list), it still works.
    expect((await call("beta_a3")).text).toBe("1");

    await apps.pause("alpha");
    expect(names(tools.actionTools(COMPOSE_TOOLS))).not.toContain("alpha_a0");
    expect(names(tools.actionTools(COMPOSE_TOOLS))).toContain("beta_a0");

    // A name that would shadow a tool, or is too long, is not a tool.
    expect(actionToolName("app", "list")).toBe("app_list");
    expect(
      await apps.keep({
        ...appWith("app", 0),
        actions: { list: { description: "x", code: "return 2;" } },
      }),
    ).toMatchObject({ ok: true });
    expect(names(tools.actionTools(COMPOSE_TOOLS)).filter((n) => n === "app_list")).toEqual([]);
    expect(
      await apps.keep({
        ...appWith("send", 0),
        actions: { page: { description: "x", code: "return 2;" } },
      }),
    ).toMatchObject({ ok: true });
    expect(tools.isActionTool("send_page")).toBe(false);
    expect(
      names(toolList(true, tools, { pages: true })).filter((n) => n === "send_page"),
    ).toHaveLength(1);
    expect(
      await apps.keep({
        ...appWith("live", 0),
        actions: { page: { description: "x", code: "return 2;" } },
      }),
    ).toMatchObject({ ok: true });
    expect(tools.isActionTool("live_page")).toBe(false);
    expect(names(toolList(true, tools, { pages: true }))).not.toContain("live_page");
    expect(
      names(toolList(true, tools, { pages: true, livePage: true })).filter(
        (n) => n === "live_page",
      ),
    ).toHaveLength(1);
    expect(actionToolName("a".repeat(32), "b".repeat(40))).toBeNull();
    expect(actionToolName("my-app", "go")).toBe("my_app_go");
  });

  test("sizes stay small (bytes of JSON; the PR has token counts)", async () => {
    const { tools } = await setup();
    const all = toolList(true, tools);
    const app = all.filter((t) => (APP_TOOLS as readonly string[]).includes(t.name));
    const reminders = all.filter((t) => t.name.startsWith("reminders_"));
    expect(bytes(app)).toBeLessThan(4000);
    expect(bytes(reminders)).toBeLessThan(1400);
    expect(bytes(all.find((t) => t.name === "update"))).toBeLessThan(1000);
    expect(instructions(true).length).toBeLessThan(900);
  });

  test("an assistant's whole tool list stays within its budget (it was ~33 kB, #54)", async () => {
    // About 2,300 tokens with the instructions' ~200 (the PR has the counts). Raise this only
    // with a reason: every assistant session pays for every byte, composing or not. 9,500 until
    // #250: put_away's selection and bring_back took the place of dismiss (ADR 0017, ~700 B).
    // 9,800 until #307: show_agents, the live views the epic asked the assistant to have (~330 B).
    const { tools } = await setup();
    // #336 adds the send_page envelope. The whole kit stays behind guide.
    expect(bytes(toolList(true, tools, { pages: true }))).toBeLessThan(10_650);
    expect(toolList(false, tools)).toEqual([]);
    // The full schema stays an opt-in.
    expect(bytes(toolList(true, tools, { fullSchema: true }))).toBeGreaterThan(30000);
  });

  test("the instructions make the client the shrimp assistant", () => {
    expect(MCP_INSTRUCTIONS).toStartWith("You are the shrimp assistant");
    expect(MCP_INSTRUCTIONS).toContain("read the screen with list");
    expect(instructions(false)).toBe(MCP_INSTRUCTIONS);
    expect(instructions(true)).toContain("an existing app's action first (reminders_add");
    expect(instructions(true)).toContain("tell them what it may do");
  });
});

describe("building apps", () => {
  test("the guide's example is a valid app", async () => {
    const { apps } = await setup();
    const v = await apps.validate(GUIDE_EXAMPLE);
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
    expect(APP_GUIDE).toContain(JSON.stringify(GUIDE_EXAMPLE));
    const p = await apps.validate(POMODORO_EXAMPLE);
    expect(p.errors).toEqual([]);
    expect(p.warnings).toEqual([]);
    expect(APP_GUIDE).toContain(JSON.stringify(POMODORO_EXAMPLE));
    expect(Object.keys(POMODORO_EXAMPLE.actions)).toEqual(["start", "stop"]);
  });

  test("the pomodoro example passes app_define, its stop action included (#96 review)", async () => {
    const { call } = await setup();
    const r = await call("app_define", { manifest: POMODORO_EXAMPLE });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain('Valid: "pomodoro" (Pomodoro).');
    expect(r.text).not.toContain("failed");
    expect(r.text).toContain("; stop: ok;");
  });

  test("the pomodoro's other tries say exactly what to write (#96)", async () => {
    const { call } = await setup();
    const timer = POMODORO_EXAMPLE.widgets.timer;
    const tries = [
      // A camelCase template name.
      { widgets: { focusTimer: timer }, want: 'write "focus-timer"' },
      // The root's status bound to state.
      {
        widgets: {
          timer: {
            ...timer,
            elements: {
              ...timer.elements,
              w: { ...timer.elements.w, props: { status: { $state: "/status" }, kind: "timer" } },
            },
          },
        },
        want: "Write one template (or widget) per status",
      },
    ];
    for (const t of tries) {
      const r = await call("app_define", {
        manifest: { ...POMODORO_EXAMPLE, widgets: { ...POMODORO_EXAMPLE.widgets, ...t.widgets } },
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain(t.want);
    }
  });

  test("define returns errors as data a model can fix; nothing is kept", async () => {
    const { apps, call } = await setup();
    const bad = await call("app_define", {
      manifest: { ...countdownApp(), title: "", on: { "card.choose": "set" } },
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toStartWith("Not valid yet");
    expect(bad.text).toContain("/title: title is empty.");
    expect((await call("app_define", { manifest: "nope" as never })).text).toContain(
      "Error at manifest",
    );
    const syntax = await call("app_define", {
      manifest: { ...countdownApp(), functions: { over: { code: "return (;" } } },
    });
    expect(syntax.text).toMatch(/\/functions\/over\/code: SyntaxError: .*\(line 1, column \d+\)/);
    expect(apps.has("countdown")).toBe(false);
  });

  test("define, then keep by id: the draft is the caller's own", async () => {
    const { apps, call, bob } = await setup();
    const ok = await call("app_define", { manifest: countdownApp() });
    expect(ok.text).toContain('Valid: "countdown" (Countdown). Test runs: set: ok;');
    expect(ok.text).toContain(
      "It would show its own widgets on the screen, keep its own small store of data and run its functions at times it sets.",
    );
    expect((await bob("app_keep", { id: "countdown" })).text).toBe(
      'You have no draft "countdown": app_define it first, or pass the manifest.',
    );
    expect((await call("app_keep", {})).isError).toBe(true);
    const kept = await call("app_keep", { id: "countdown" });
    expect(kept.text).toContain('Kept "countdown" (Countdown), version 1. It may show');
    expect(kept.text).toContain(
      "Its actions: set, clear. Call them with app_call now; in a new session they are also tools of their own (countdown_set, countdown_clear).",
    );
    expect(apps.has("countdown")).toBe(true);
    // The draft is used up; keeping a whole manifest works too.
    expect((await call("app_keep", { id: "countdown" })).isError).toBe(true);
    expect((await bob("app_keep", { manifest: countdownApp() })).text).toContain("version 2");
  });

  test("built-in apps cannot be defined over, kept over, edited or removed", async () => {
    const { apps, call } = await setup();
    const manifest = { ...apps.get("reminders")!.manifest, title: "Mine" };
    expect((await call("app_define", { manifest })).text).toContain(
      '"reminders" is built into the hub',
    );
    expect((await call("app_keep", { manifest })).text).toContain("built into the hub");
    expect((await call("app_edit", { id: "reminders", patch: { title: "x" } })).isError).toBe(true);
    expect((await call("app_remove", { id: "reminders" })).text).toContain("not removed");
  });

  test("test runs a function on a scratch copy; show previews it, owned by the caller", async () => {
    const { apps, hub, call } = await setup();
    const tried = JSON.parse(
      (
        await call("app_test", {
          app: "reminders",
          function: "add",
          params: { text: "Tea", at: "+5m" },
        })
      ).text,
    );
    expect(tried).toMatchObject({
      ok: true,
      result: { id: "r1", text: "Tea", fires: "today at 18:05 (in 5 minutes)" },
      would: [{ schedule: "r1", run: "fire", at: "+5m", params: { id: "r1" } }],
      store: { items: [{ id: "r1", text: "Tea" }], next: 2 },
    });
    expect(apps.get("reminders")!.store).toEqual({ items: [], next: 1 });

    const failed = await call("app_test", {
      app: "reminders",
      function: "remove",
      params: { id: "r9" },
    });
    expect(failed.isError).toBe(true);
    expect(JSON.parse(failed.text).error).toContain('there is no reminder "r9"');

    const shown = JSON.parse(
      (await call("app_test", { app: "reminders", function: "fire", params: { id: "r1" } })).text,
    );
    expect(shown).toMatchObject({ ok: true, result: "gone" });
    await call("app_define", { manifest: countdownApp() });
    const preview = JSON.parse(
      (
        await call("app_test", {
          app: "countdown",
          function: "set",
          params: { to: "+1h", label: "Tea" },
          show: true,
        })
      ).text,
    );
    expect(preview.previewed).toHaveLength(1);
    expect(hub.get(preview.previewed[0])?.owner).toBe("token:alice");
    expect((await call("app_test", { app: "nope", function: "x" })).isError).toBe(true);
  });

  test("list, call, pause, resume, remove", async () => {
    const { apps, call } = await setup();
    await apps.keep(countdownApp());
    const listed = JSON.parse((await call("app_list")).text).apps;
    expect(listed.map((a: { id: string }) => a.id)).toEqual(["countdown", "reminders"]);
    expect(listed[0].actions.set).toBe(
      "(to: string, label: string ≤24) Count down to a moment: shows a card until then. [tool countdown_set]",
    );
    expect(listed[1]).toMatchObject({ builtIn: true, showing: 0, schedules: 0 });

    const bad = await call("app_call", { app: "countdown", action: "set", params: { to: 5 } });
    expect(bad.text).toBe("set: to is 5; it must be a string. label is missing (string).");
    expect((await call("app_call", { app: "countdown", action: "nope" })).text).toContain(
      'has no action "nope" (it has set, clear)',
    );

    expect((await call("app_pause", { id: "countdown" })).text).toStartWith('Paused "countdown"');
    expect(JSON.parse((await call("app_list")).text).apps[0].paused).toBe(true);
    expect((await call("countdown_set", { to: "+1h", label: "x" })).text).toBe(
      'The app "countdown" is paused; resume it first.',
    );
    expect((await call("app_call", { app: "countdown", action: "clear" })).text).toContain(
      "is paused",
    );
    expect((await call("app_pause", { id: "countdown", resume: true })).text).toStartWith(
      'Resumed "countdown"',
    );
    expect((await call("countdown_clear")).text).toBe('"cleared"');

    expect((await call("app_remove", { id: "countdown" })).text).toStartWith('Removed "countdown"');
    expect(apps.has("countdown")).toBe(false);
    expect((await call("app_remove", { id: "countdown" })).text).toBe(
      'There is no app "countdown".',
    );
  });

  test("an app's last failed run shows in the list, for repair", async () => {
    const { apps, call } = await setup();
    await apps.keep(countdownApp());
    await call("app_call", { app: "countdown", action: "set", params: { to: "7pm", label: "x" } });
    const listed = JSON.parse((await call("app_list")).text).apps[0];
    expect(listed.lastError).toContain(
      'set: Error: tools.schedule.once failed: at is epoch ms, an ISO time, "+30m" / "+1h30m" or "19:00", not "7pm" (line 3',
    );
  });
});

describe("#55", () => {
  const says = (id: string, action: string, word: string) => ({
    manifestVersion: 1,
    id,
    title: id,
    description: `The ${id} app.`,
    actions: { [action]: { description: `Says ${word}.`, code: `return "${word}";` } },
  });

  test("an action tool name means one action: a clashing keep is refused; older clashing data resolves the same in the list and the call", async () => {
    const { apps, data, reopen } = await setup();
    expect(await apps.keep(says("a-b", "c", "from a-b"))).toMatchObject({ ok: true });
    const clash = await apps.keep(says("a", "b_c", "from a"));
    expect(clash.ok).toBe(false);
    expect(!clash.ok && clash.error).toBe(
      '/actions/b_c: its tool name would be "a_b_c", which the app "a-b"\'s action "c" already has. Rename the action, or give the app another id.',
    );
    expect(apps.has("a")).toBe(false);
    // Data from before the check: both kept. The list and the call agree on who "a_b_c" is.
    data.apps.save("a", { ...says("a", "b_c", "from a"), grants: [] });
    const after = await reopen();
    const listed = after.tools.actionTools(COMPOSE_TOOLS).filter((t) => t.name === "a_b_c");
    expect(listed.map((t) => `${t.app}.${t.action}`)).toEqual(["a.b_c"]);
    expect((await after.call("a_b_c")).text).toBe('"from a"');
    // The other one is still reached through app_call.
    expect((await after.call("app_call", { app: "a-b", action: "c" })).text).toBe('"from a-b"');
  });

  test("app_list shows a broken app with what to fix, and missed firings", async () => {
    const { apps, data, dir, reopen } = await setup();
    expect(await apps.keep(countdownApp())).toMatchObject({ ok: true });
    expect(await apps.keep(says("tidy", "go", "ok"))).toMatchObject({ ok: true });
    // The countdown's latest version no longer checks (rules tightened, say).
    const file = join(dir, "apps", "countdown", "1.json");
    const m = JSON.parse(readFileSync(file, "utf8"));
    m.title = "x".repeat(80);
    writeFileSync(file, JSON.stringify(m));
    // A tidy firing that gave up.
    data.schedules.add({ owner: "app:tidy", id: "t1", target: "go", at: "+1h" });
    const owner = join(dir, "schedules", "app.tidy.json");
    const doc = JSON.parse(readFileSync(owner, "utf8"));
    doc.entries[0] = {
      ...doc.entries[0],
      parked: true,
      missed: {
        due: doc.entries[0].next,
        at: doc.entries[0].next + 150_000,
        tries: 3,
        error: "ran longer than 5000 ms",
      },
    };
    writeFileSync(owner, JSON.stringify(doc));

    const after = await reopen();
    const list = JSON.parse((await after.call("app_list")).text) as {
      apps: Record<string, unknown>[];
    };
    const countdown = list.apps.find((a) => a.id === "countdown")!;
    expect(countdown.broken).toMatch(
      /^\/title: .*It does not run; repair it with app_edit \(its store and schedules are kept\)$/,
    );
    expect(countdown.actions).toEqual({});
    const tidy = list.apps.find((a) => a.id === "tidy")!;
    expect(tidy.missed).toEqual([
      "go (schedule t1, due 2026-12-07T18:00:00.000Z) failed 3 times: ran longer than 5000 ms; parked: it fires again when the app is changed",
    ]);
    // The broken app's actions are refused with the way out; app_edit repairs it.
    const refused = await after.call("app_call", {
      app: "countdown",
      action: "set",
      params: { to: "+1h", label: "Tea" },
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("is broken and does not run");
    const fixed = await after.call("app_edit", { id: "countdown", patch: { title: "Countdown" } });
    expect(fixed.isError).toBeUndefined();
    expect(after.apps.list().find((a) => a.id === "countdown")!.state).toBe("running");
  });
});
