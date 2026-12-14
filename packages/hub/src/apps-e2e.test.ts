import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ANSWERED_MS } from "@openshrimp/os";
import { memoryDirectory } from "./device-auth.ts";
import { serve, type ServeOptions, type Serving } from "./server.ts";
import { deviceKey, FakeDevice, hello, ManualClock, ReferenceDevice } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// The epic's checkpoint, end to end, no model and no real waiting: a real hub (Bun.serve on a
// free port, a temp config and data dir), the MCP SDK's own client with an assistant token, a
// device, and the hub's clock driven by hand. A restart is a new `serve` on the same dirs.

const MIN = 60_000;
// Monday 2026-12-07, 18:00 in Berlin (CET, UTC+1).
const START = Date.UTC(2026, 11, 7, 17, 0);

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-apps-e2e-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const tokens = new TokenStore(join(dir, "config"));
  const { token } = tokens.create("assistant", { grants: ["compose"] });
  const clock = new ManualClock(START);
  return { dir, tokens, token, clock };
}

type Env = ReturnType<typeof setup>;

/** One hub run on the env's dirs and clock, with a device and an MCP client. */
async function hub(env: Env, extra: Partial<ServeOptions> = {}) {
  const lines: string[] = [];
  const serving: Serving = serve({
    dev: true,
    port: 0,
    tokens: env.tokens,
    dataDir: join(env.dir, "data"),
    clock: env.clock,
    timeZone: "Europe/Berlin",
    log: (l) => lines.push(l),
    version: "test",
    ...extra,
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await client.close();
    await serving.stop();
  };
  cleanups.push(stop);
  await serving.ready;
  const device = new FakeDevice(serving.hub);
  device.send(hello());
  const client = new Client({ name: "apps-e2e", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${serving.url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${env.token}` } },
    }),
  );
  const data = serving.data!;
  const apps = serving.apps!;
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      env.clock.advance(0);
      await data.schedules.idle();
      await apps.idle();
    }
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
    return { ...r, text: (r.content[0] as { text: string }).text };
  };
  return {
    serving,
    client,
    device,
    lines,
    call,
    settle,
    stop,
    /** The screen as the `list` tool shows it. */
    async screen() {
      return JSON.parse((await call("list")).text) as {
        widgets: {
          id: string;
          owner: string;
          status: string;
          elements: Record<string, unknown>[];
        }[];
      };
    },
    /** Move the hub's clock, stopping at each due schedule entry so every run happens. */
    async advance(ms: number) {
      const end = env.clock.now() + ms;
      while (env.clock.now() < end) {
        const next = data.schedules.list().find((e) => e.next > env.clock.now())?.next ?? Infinity;
        env.clock.advance(Math.max(0, Math.min(next, end) - env.clock.now()));
        await settle();
      }
    },
    choose(widget: string, value: string) {
      device.send({ t: "event", kind: "choose", widget, element: "choice", value });
    },
  };
}

describe("Reminders through MCP, end to end", () => {
  test("remind me at 7: one call; it fires at 19:00; Done and Later change the store; a restart keeps it all", async () => {
    const env = setup();
    let h = await hub(env);

    // The assistant sees Reminders' actions as tools of their own, and the instructions.
    const { tools } = await h.client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain("reminders_add");
    expect(names).toContain("guide");
    expect(names).not.toContain("app_guide");
    expect(h.client.getInstructions()).toContain("reminders_add");

    // "Remind me at 7 to take out the trash": one call, an answer in words.
    const added = await h.call("reminders_add", { text: "Take out the trash", at: "19:00" });
    expect(added.isError).toBeUndefined();
    expect(JSON.parse(added.text)).toEqual({
      id: "r1",
      text: "Take out the trash",
      fires: "today at 19:00 (in 60 minutes)",
    });
    // A second one, every day, for the Later path.
    await h.call("reminders_add", { text: "Water the plants", at: "19:30", repeat: "daily" });
    expect((await h.screen()).widgets).toEqual([]);

    // 19:00, no model running: the orange card.
    await h.advance(60 * MIN);
    const due = (await h.screen()).widgets;
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      id: "reminders.due.r1",
      owner: "app:reminders",
      status: "needs-you",
    });
    expect(due[0]!.elements).toEqual([
      { key: "text", type: "Headline", text: "Take out the trash" },
      {
        key: "choice",
        type: "Choice",
        options: [
          { label: "Later", value: "later" },
          { label: "Done", value: "done" },
        ],
      },
      { key: "label", type: "Label", text: "Reminders" },
    ]);
    expect(due[0]).toMatchObject({ kind: "reminder" });
    expect(h.device.of("define").some((m) => m.id === "reminders.due.r1")).toBe(true);
    expect(JSON.parse((await h.call("reminders_list")).text).reminders[0]).toMatchObject({
      id: "r1",
      status: "on the screen now, waiting for Later or Done",
    });

    // Done on the device: a one-off leaves the store, a white check shows.
    h.choose("reminders.due.r1", "done");
    await h.settle();
    // The answered card stays a moment for its "got it" beat.
    await h.advance(ANSWERED_MS);
    let screen = (await h.screen()).widgets;
    expect(screen.map((w) => [w.id, w.status])).toEqual([["reminders.done.r1", "notice"]]);
    expect(screen[0]).toMatchObject({ kind: "reminder", mark: "check" });
    let list = JSON.parse((await h.call("reminders_list")).text);
    expect(list.reminders.map((r: { id: string }) => r.id)).toEqual(["r2"]);

    // A restart: the check is back (it is the app's), the store and schedules are the same.
    await h.stop();
    h = await hub(env);
    expect((await h.screen()).widgets.map((w) => w.id)).toEqual(["reminders.done.r1"]);
    list = JSON.parse((await h.call("reminders_list")).text);
    expect(list.reminders).toEqual([
      {
        id: "r2",
        text: "Water the plants",
        next: "today at 19:30 (in 30 minutes)",
        repeats: "every day at 19:30",
      },
    ]);

    // Ten minutes after Done the check clears itself (19:10).
    await h.advance(10 * MIN);
    expect((await h.screen()).widgets).toEqual([]);

    // 19:30: the daily one fires; "Later" brings it back in 30 minutes.
    await h.advance(20 * MIN);
    expect((await h.screen()).widgets.map((w) => w.id)).toEqual(["reminders.due.r2"]);
    h.choose("reminders.due.r2", "later");
    await h.settle();
    await h.advance(ANSWERED_MS);
    expect((await h.screen()).widgets).toEqual([]);
    list = JSON.parse((await h.call("reminders_list")).text);
    expect(list.reminders[0]).toMatchObject({ id: "r2", next: "today at 20:00 (in 30 minutes)" });

    // Another restart while snoozed: it still comes back at 20:00, and Done keeps a daily one.
    await h.stop();
    h = await hub(env);
    await h.advance(30 * MIN);
    expect((await h.screen()).widgets.map((w) => w.id)).toEqual(["reminders.due.r2"]);
    h.choose("reminders.due.r2", "done");
    await h.settle();
    await h.advance(ANSWERED_MS);
    list = JSON.parse((await h.call("reminders_list")).text);
    expect(list.reminders).toEqual([
      {
        id: "r2",
        text: "Water the plants",
        next: "tomorrow at 19:30",
        repeats: "every day at 19:30",
      },
    ]);
    expect((await h.screen()).widgets.map((w) => w.id)).toEqual(["reminders.done.r2"]);

    // Removing it: it leaves the screen and stops firing.
    expect(JSON.parse((await h.call("reminders_remove", { id: "r2" })).text)).toEqual({
      removed: "r2",
      text: "Water the plants",
    });
    expect((await h.screen()).widgets).toEqual([]);
    expect(h.serving.data!.schedules.list("app:reminders")).toEqual([]);
  });
});

describe("apps and a signed device, together", () => {
  test("a paired board on the LAN listener: the due reminder arrives, Done changes the store; an ask names the board", async () => {
    const env = setup();
    const desk = deviceKey();
    const h = await hub(env, {
      devices: memoryDirectory([{ name: "desk", key: desk.key }]),
      lan: { hostname: "127.0.0.1", port: 0 },
    });
    expect(h.serving.lanUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/device$/);
    const { device, verdict } = await ReferenceDevice.connect(h.serving.lanUrl!, desk);
    cleanups.push(() => device.close());
    expect(verdict).toMatchObject({ t: "welcome" });

    await h.call("reminders_add", { text: "Take out the trash", at: "+1m" });
    await h.advance(MIN);
    const define = await device.until((m) => m.t === "define" && m.id === "reminders.due.r1");
    expect(define).toMatchObject({ t: "define", status: "needs-you" });
    expect(
      await device.until((m) => m.t === "scene" && JSON.stringify(m).includes("reminders.due.r1")),
    ).toBeTruthy();

    // Done, signed in as desk: the app's `on` handler runs (the store changes), the card
    // stays for the one-second "got it" beat, then goes.
    device.ws.send(
      JSON.stringify({
        t: "event",
        n: 1,
        kind: "choose",
        widget: "reminders.due.r1",
        element: "choice",
        value: "done",
      }),
    );
    await device.until((m) => m.t === "ack");
    await h.settle();
    expect(h.serving.hub.ids()).toContain("reminders.due.r1");
    await h.advance(ANSWERED_MS);
    expect(h.serving.hub.ids()).toEqual(["reminders.done.r1"]);
    const list = JSON.parse((await h.call("reminders_list")).text);
    expect(list.reminders).toEqual([]);
    expect(
      h.lines.some((l) => l.includes(`"done" chosen on device desk (${desk.fingerprint})`)),
    ).toBe(true);

    // An assistant's ask answered on the board: the outcome keeps which device answered.
    const asked = h.serving.hub.waitForChoice(
      (
        h.serving.hub.show({
          schemaVersion: 2,
          root: "w",
          elements: {
            w: { type: "Widget", props: { status: "needs-you" }, children: ["q", "choice"] },
            q: { type: "Headline", props: { text: "Push?" } },
            choice: {
              type: "Choice",
              props: {
                options: [
                  { label: "No", value: "no" },
                  { label: "Yes", value: "yes" },
                ],
              },
            },
          },
        }) as { id: string }
      ).id,
      60_000,
    );
    const q = await device.until(
      (m) => m.t === "define" && m.status === "needs-you" && m.id !== "reminders.due.r1",
    );
    device.ws.send(
      JSON.stringify({
        t: "event",
        n: 2,
        kind: "choose",
        widget: (q as { id: string }).id,
        element: "choice",
        value: "yes",
      }),
    );
    expect(await asked).toMatchObject({
      kind: "chosen",
      value: "yes",
      by: { name: "desk", via: "lan" },
    });
  });

  test("the LAN listener serves /device only", async () => {
    const env = setup();
    const h = await hub(env, {
      devices: memoryDirectory([]),
      lan: { hostname: "127.0.0.1", port: 0 },
    });
    const base = h.serving.lanUrl!.replace(/^ws/, "http").replace(/\/device$/, "");
    for (const p of ["/health", "/mcp", "/api/agents/x", "/"]) {
      const r = await fetch(base + p, { headers: { Authorization: `Bearer ${env.token}` } });
      expect(r.status).toBe(404);
    }
  });
});

describe("an app built through the tools, end to end", () => {
  test("guide, define (errors, fixed), test, keep, call, restart: still there, its action a tool", async () => {
    const env = setup();
    let h = await hub(env);

    // Nothing to reuse: the list has only Reminders.
    expect(
      JSON.parse((await h.call("app_list")).text).apps.map((a: { id: string }) => a.id),
    ).toEqual(["reminders"]);
    expect((await h.call("guide", { topic: "app" })).text).toContain("app_define");

    // A first try with two mistakes: an unknown template, and a bug in the code.
    const app = {
      manifestVersion: 1,
      id: "friday",
      title: "Friday",
      description: "Counts down to Friday 17:00 every week.",
      state: { fired: 0 },
      widgets: {
        card: {
          schemaVersion: 2,
          root: "widget",
          elements: {
            widget: { type: "Widget", props: { status: "calm" }, children: ["value", "label"] },
            value: { type: "Value", props: { text: { $countdown: "2026-12-11T17:00:00+01:00" } } },
            label: { type: "Label", props: { text: "Friday 17:00" } },
          },
        },
      },
      actions: {
        start: {
          description: "Show the countdown.",
          code: 'await tools.screen.show("crad");\nreturn "shown";',
        },
      },
      functions: {
        weekend: {
          code: 'await tools.screen.dismiss("main");\nconst n = await tools.store.get("/fired");\nawait tools.store.set("/fired", n.plus(1));',
        },
      },
      triggers: [{ at: "17:00", repeat: "weekdays", run: "weekend" }],
    };
    const bad = await h.call("app_define", { manifest: app });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("/actions/start");
    expect(bad.text).toContain('there is no template "crad"');
    expect(bad.text).toMatch(/\/functions\/weekend: .*TypeError.*\(line 3/);

    // Fixed: valid, test-ran, nothing kept yet.
    app.actions.start.code = 'await tools.screen.show("card");\nreturn "shown";';
    app.functions.weekend.code =
      'await tools.screen.dismiss("main");\nconst n = await tools.store.get("/fired");\nawait tools.store.set("/fired", n + 1);';
    const ok = await h.call("app_define", { manifest: app });
    expect(ok.isError).toBeUndefined();
    expect(ok.text).toContain('Valid: "friday"');
    expect(ok.text).toContain('app_keep {"id":"friday"}');
    expect(h.serving.apps!.has("friday")).toBe(false);

    // A test run with a preview on the real screen.
    const tried = JSON.parse(
      (await h.call("app_test", { app: "friday", function: "start", show: true })).text,
    );
    expect(tried).toMatchObject({
      ok: true,
      result: "shown",
      would: [{ show: "card", key: "main" }],
    });
    expect(tried.previewed).toHaveLength(1);
    await h.call("put_away", { ids: [tried.previewed[0]] });

    // "Keep this": kept by id, the answer says what it may do.
    const kept = await h.call("app_keep", { id: "friday" });
    expect(kept.isError).toBeUndefined();
    expect(kept.text).toContain('Kept "friday" (Friday), version 1');
    // Its trigger is declared, so it needs no schedule grant.
    expect(kept.text).toContain(
      "It may show its own widgets on the screen and keep its own small store of data: tell the user.",
    );
    expect(kept.text).toContain("app_call");
    expect(await h.call("app_call", { app: "friday", action: "start" })).toMatchObject({
      text: '"shown"',
    });
    expect((await h.screen()).widgets.map((w) => w.id)).toEqual(["friday.card.main"]);

    // Friday 17:00 (four days on): the trigger runs without a model.
    await h.advance(4 * 24 * 60 * MIN - 60 * MIN);
    expect((await h.screen()).widgets).toEqual([]);
    expect(h.serving.apps!.get("friday")!.store).toEqual({ fired: 4 });

    // A restart: the app is still there, and in a new session its action is a tool of its own.
    await h.stop();
    h = await hub(env);
    const listed = JSON.parse((await h.call("app_list")).text).apps;
    expect(listed.map((a: { id: string }) => a.id)).toEqual(["friday", "reminders"]);
    expect((await h.client.listTools()).tools.map((t) => t.name)).toContain("friday_start");
    expect((await h.call("friday_start")).text).toBe('"shown"');

    // An edit is a new version; the store stays.
    const edited = await h.call("app_edit", {
      id: "friday",
      patch: { description: "Counts down to Friday 17:00; counts the evenings." },
    });
    expect(edited.text).toContain("version 2");
    expect(h.serving.apps!.get("friday")!.store).toEqual({ fired: 4 });
  });
});
