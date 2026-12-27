import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { FakeBrain, type FakeTurn } from "../brain/fake.ts";
import { appCommand } from "../cli-apps.ts";
import { connectionCommand } from "../connections/cli.ts";
import { ConnectionProblem } from "../connections/client.ts";
import { readConnections, updateConnections, type HomeConnection } from "../connections/store.ts";
import { readTools, writeTools } from "../connections/tools.ts";
import { looseningQuestion, toolQuestion } from "../question.ts";
import { MemorySecretStore } from "../secrets/index.ts";
import { serve } from "../server.ts";
import { FakeDevice, hello, ManualClock, middayZone, waitFor } from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import {
  homeConnection,
  HomeUpstream,
  isHomeGrant,
  mintId,
  type HomeAdapter,
  type HomeEntity,
  type HomeProviders,
  type HomeState,
  type HomeTarget,
} from "./plugin.ts";

// The Home plugin (docs/agents/home.md) with an adapter in memory: no home, no network. First
// one connection alone, then through the hub's real gateway: the brain's connection tools and a
// saved app in the sandbox reach the same devices by the same rules; another agent gets none.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const DESK = "export-desk-000001";

/** A home in memory. */
class FakeHome implements HomeAdapter {
  entities: HomeEntity[] = [
    { kind: "light", export: DESK, name: "Desk lamp", dimmable: true, writable: true },
    {
      kind: "light",
      export: "export-hall-000001",
      name: "Hall",
      dimmable: false,
      writable: false,
    },
  ];
  states: Record<string, HomeState> = {
    "export-desk-000001": { on: false, brightness: 30 },
    "export-hall-000001": { on: true },
  };
  sets: { id: string; to: HomeTarget }[] = [];
  closed = 0;
  onList: (signal: AbortSignal) => Promise<void> = async () => {};

  async list(signal: AbortSignal) {
    await this.onList(signal);
    return this.entities;
  }
  async read(id: string) {
    return this.states[id]!;
  }
  async set(id: string, to: HomeTarget) {
    this.sets.push({ id, to });
    this.states[id] = { ...(this.states[id] as HomeTarget), ...to };
  }
  close() {
    this.closed++;
  }
}

/** A switch and a sensor of each sort. */
const MORE: HomeEntity[] = [
  { kind: "switch", export: "export-fan-0000001", name: "Fan", writable: true },
  {
    kind: "sensor",
    export: "export-temp-000001",
    name: "Study",
    unit: "°C",
    deviceClass: "temperature",
  },
  { kind: "binary_sensor", export: "export-door-000001", name: "Balcony", deviceClass: "door" },
];

function upstream(
  home: HomeAdapter,
  o: { conn?: HomeConnection; providers?: HomeProviders; log?: (l: string) => void } = {},
) {
  return new HomeUpstream("hue", o.conn ?? homeConnection("fake"), {
    providers: o.providers ?? { fake: () => home },
    secrets: new MemorySecretStore(),
    log: o.log ?? (() => {}),
    timeoutMs: 50,
  });
}
const toolNamed = async (up: HomeUpstream, title: string) =>
  (await up.listTools()).find((t) => t.title === title)!;
const textOf = (r: CallToolResult) => (r.content[0] as { text: string }).text;

describe("one Home connection", () => {
  test("a light has a read tool and, when writable, a set tool, with an opaque id and its name", async () => {
    const tools = await upstream(new FakeHome()).listTools();
    expect(tools.map((t) => [t.title, t.readOnly])).toEqual([
      ["Read Desk lamp", true],
      ["Set Desk lamp", false],
      ["Read Hall", true],
    ]);
    for (const t of tools) {
      expect(isHomeGrant(`mcp:hue/${t.name}`)).toBe(true);
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(JSON.stringify(t)).not.toContain("export-");
    }
    expect(isHomeGrant("mcp:mail/list_unread")).toBe(false);
  });

  test("a tool's id survives a new name, never a new export or a source added again", async () => {
    const home = new FakeHome();
    const conn = homeConnection("fake");
    const names = async (c = conn) =>
      (await upstream(home, { conn: c }).listTools()).map((t) => t.name);
    const before = await names();
    home.entities[0]!.name = "Reading lamp";
    expect(await names()).toEqual(before);
    home.entities[0]!.export = mintId();
    const again = await names();
    expect(before).not.toContain(again[0]);
    expect(before).not.toContain(again[1]);
    expect(again[2]).toBe(before[2]!);
    // The same light on a source removed and added again.
    for (const n of await names(homeConnection("fake"))) expect(again).not.toContain(n);
  });

  test("two lights of one name are told apart; a name is plain text on one line", async () => {
    const home = new FakeHome();
    home.entities[1]!.name = "desk\u202e\n lamp";
    const titles = (await upstream(home).listTools()).map((t) => t.title!);
    expect(titles[0]).toMatch(/^Read Desk lamp #[0-9a-f]{4}$/);
    expect(titles[2]).toMatch(/^Read desk lamp #[0-9a-f]{4}$/);
    expect(titles[0]!.slice(-4)).not.toBe(titles[2]!.slice(-4));
  });

  test("a set takes absolute values for that light only", async () => {
    const home = new FakeHome();
    const up = upstream(home);
    const { name } = await toolNamed(up, "Set Desk lamp");
    for (const bad of [
      {},
      { on: "on" },
      { on: 1 },
      { brightness: 50 },
      { on: true, brightness: 0 },
      { on: true, brightness: 101 },
      { on: true, brightness: 1.5 },
      { on: true, brightness: "+10" },
      { on: false, brightness: 10 },
      { on: true, light: "*" },
      { on: true, toggle: true },
    ])
      expect({ bad, isError: (await up.call(name, bad)).isError }).toEqual({ bad, isError: true });
    expect(home.sets).toEqual([]);
    for (const to of [{ on: true, brightness: 1 }, { on: true, brightness: 100 }, { on: false }])
      expect((await up.call(name, to)).structuredContent).toEqual({ accepted: true });
    expect(home.sets.map((s) => s.to)).toEqual([
      { on: true, brightness: 1 },
      { on: true, brightness: 100 },
      { on: false },
    ]);
    // A light that can't be dimmed.
    Object.assign(home.entities[0]!, { dimmable: false });
    expect(textOf(await up.call(name, { on: true, brightness: 5 }))).toContain("can't be dimmed");
    // Reading takes nothing.
    const read = await toolNamed(up, "Read Desk lamp");
    expect((await up.call(read.name, { light: "Hall" })).isError).toBe(true);
    expect((await up.call(read.name, {})).structuredContent).toEqual({
      on: false,
      brightness: 100,
    });
  });

  test("a switch has power only; a sensor is only read, with its unit and what it means", async () => {
    const home = new FakeHome();
    home.entities = [...MORE];
    home.states = {
      "export-fan-0000001": { on: false },
      "export-temp-000001": { value: 21.5, unit: "°C", deviceClass: "temperature" },
      "export-door-000001": { value: true, deviceClass: "door" },
    };
    const up = upstream(home);
    const tools = await up.listTools();
    expect(tools.map((t) => [t.name.replace(/[0-9a-f]{20}/, "…"), t.description])).toEqual([
      ["switch_…_read", "Fan: read whether this switch is on."],
      ["switch_…_set", "Fan: turn this switch on or off."],
      ["sensor_…_read", "Study: read this sensor's temperature in °C."],
      [
        "binary_sensor_…_read",
        "Balcony: read this binary sensor (door): true means open, false means closed.",
      ],
    ]);
    for (const t of tools) expect(isHomeGrant(`mcp:hue/${t.name}`)).toBe(true);

    const set = tools[1]!;
    expect(Object.keys(set.inputSchema.properties as object)).toEqual(["on"]);
    expect(textOf(await up.call(set.name, { on: true, brightness: 5 }))).toContain(
      "can't be dimmed",
    );
    expect((await up.call(set.name, { on: true })).structuredContent).toEqual({ accepted: true });
    expect(home.sets).toEqual([{ id: "export-fan-0000001", to: { on: true } }]);

    const read = async (i: number) => (await up.call(tools[i]!.name, {})).structuredContent;
    expect(await read(0)).toEqual({ on: true });
    expect(await read(2)).toEqual({ value: 21.5, unit: "°C", deviceClass: "temperature" });
    expect(await read(3)).toEqual({ value: true, deviceClass: "door", meaning: "open" });
    home.states["export-door-000001"] = { value: false };
    expect(await read(3)).toEqual({ value: false });
    // A state that is not its kind's is none.
    for (const bad of [{ value: NaN }, { value: Infinity }, { value: "21" }, { on: true }, {}]) {
      home.states["export-temp-000001"] = bad as never;
      await expect(up.call(tools[2]!.name, {})).rejects.toThrow("its source failed");
    }
    home.states["export-fan-0000001"] = { on: true, brightness: 50 };
    await expect(up.call(tools[0]!.name, {})).rejects.toThrow("its source failed");
  });

  test("nothing sets a sensor, whatever its source says; another kind keeps no tool", async () => {
    const home = new FakeHome();
    const up = upstream(home);
    const fan = MORE[0]!;
    home.entities = [fan];
    const [read, set] = (await up.listTools()).map((t) => t.name);
    // The same export is a sensor now.
    home.entities = [{ kind: "sensor", export: fan.export, name: "Fan" }];
    const sensor = (await up.listTools()).map((t) => t.name);
    expect(sensor).toHaveLength(1);
    for (const gone of [read!, set!, sensor[0]!.replace("_read", "_set")])
      await expect(up.call(gone, { on: true })).rejects.toThrow("not shared with the hub any more");
    expect(await up.call(sensor[0]!, { on: true })).toMatchObject({ isError: true });
    // Or a light: it does not take over the switch's grants either.
    home.entities = [{ ...fan, kind: "light", dimmable: true, writable: true }];
    await expect(up.call(set!, { on: true })).rejects.toThrow("not shared with the hub any more");
    for (const more of [{ writable: true }, { writable: false }, { dimmable: true }, { unit: 5 }]) {
      home.entities = [{ ...MORE[1]!, ...more } as never];
      await expect(up.listTools()).rejects.toThrow("its source failed");
    }
    expect(home.sets).toEqual([]);
  });

  test("every call checks the export again: withdrawn is refused, read-only too", async () => {
    const home = new FakeHome();
    const up = upstream(home);
    const set = (await toolNamed(up, "Set Desk lamp")).name;
    Object.assign(home.entities[0]!, { writable: false });
    await expect(up.call(set, { on: true })).rejects.toThrow("not shared with the hub any more");
    home.entities = [];
    await expect(up.call(set, { on: true })).rejects.toThrow("not shared with the hub any more");
    await expect(up.call("light_*_set", { on: true })).rejects.toThrow(ConnectionProblem);
    await Bun.sleep(1);
    expect(home.sets).toEqual([]);
  });

  test("a source that hangs, fails or answers nonsense is a problem to fix; a late list sets nothing", async () => {
    const home = new FakeHome();
    const lines: string[] = [];
    const up = upstream(home, { log: (l) => lines.push(l) });
    const set = (await toolNamed(up, "Set Desk lamp")).name;
    let go = () => {};
    home.onList = () => new Promise<void>((r) => (go = r));
    expect(await up.call(set, { on: true }).catch((e) => e)).toMatchObject({
      problem: "it did not answer in time (it may still have changed)",
    });
    go();
    await Bun.sleep(1);
    expect(home.sets).toEqual([]);

    home.onList = async () => {
      throw new Error("boom at 192.0.2.1");
    };
    expect(await up.listTools().catch((e) => e)).toMatchObject({ problem: "its source failed" });
    expect(lines.at(-1)).toContain("boom");
    home.onList = async () => {};
    home.entities[1]!.export = DESK;
    await expect(up.listTools()).rejects.toThrow(ConnectionProblem);
    home.entities = [{ ...home.entities[0]!, export: "light.desk" }];
    await expect(up.listTools()).rejects.toThrow(ConnectionProblem);
  });

  test("closing ends a call in flight; an unknown provider and a missing secret say so", async () => {
    const home = new FakeHome();
    const up = upstream(home);
    const set = (await toolNamed(up, "Set Desk lamp")).name;
    home.onList = () => new Promise(() => {});
    const call = up.call(set, { on: true }).catch((e) => e);
    await up.close();
    expect((await call).problem).toContain("changed or removed");
    expect(home.closed).toBe(1);

    await expect(upstream(home, { conn: homeConnection("toString") }).listTools()).rejects.toThrow(
      'no Home provider "toString"',
    );
    const conn = homeConnection("fake", { secrets: { key: "home/hue/key" } });
    const needs: HomeProviders = {
      fake: (c) => ({ ...home, list: async () => (await c.secret("key"), []) }) as never,
    };
    await expect(upstream(home, { conn, providers: needs }).listTools()).rejects.toThrow(
      'the secret "home/hue/key" is missing',
    );
  });

  test("a tool list kept from when there were lights only still asks with the light's name", () => {
    const dir = mkdtempSync(join(tmpdir(), "osh-home-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const old = { name: "light_0_set", inputSchema: {}, readOnly: false, light: "Desk lamp" };
    writeTools(dir, "hue", { fetched: 1, tools: [old] });
    const [tool] = readTools(dir, "hue")!.tools;
    expect(toolQuestion("hue", tool!, { on: true }).headline).toBe("Hue: turn on “Desk lamp”?");
  });

  test("the question says what the Yes does, with the name quoted", () => {
    const light = (name: string) => ({
      name: "light_0_set",
      title: `Set ${name}`,
      entity: { kind: "light", name },
    });
    expect(toolQuestion("hue", light("Desk lamp"), { on: true, brightness: 40 })).toMatchObject({
      headline: "Hue: turn on “Desk lamp” at 40%?",
      text: "Hue: turn on “Desk lamp” at 40%?",
      tool: "set light",
    });
    const long = toolQuestion(
      "hue",
      light("Living room “ceiling” by the window"),
      { on: false },
      {
        headlineMax: 40,
      },
    );
    expect(long.headline.length).toBeLessThanOrEqual(40);
    expect(long.headline).toMatch(/^Turn off “Living.*window”\?$/);
    expect(long.text).toContain("From: “Hue”");
    expect(looseningQuestion("hue", light("Desk lamp")).headline).toBe(
      "Let Hue set “Desk lamp” without asking?",
    );
    const fan = { name: "switch_0_set", entity: { kind: "switch", name: "Fan" } };
    expect(toolQuestion("hue", fan, { on: false })).toMatchObject({
      headline: "Hue: turn off “Fan”?",
      tool: "set switch",
    });
    const door = { name: "binary_sensor_0_read", entity: { kind: "binary_sensor", name: "Door" } };
    expect(toolQuestion("hue", door, {})).toMatchObject({
      headline: "Hue: read “Door”?",
      tool: "read binary sensor",
    });
  });
});

async function hub(
  script: (t: { read: string; set: string }) => FakeTurn[] = () => [],
  more: HomeEntity[] = [],
) {
  const dir = mkdtempSync(join(tmpdir(), "osh-home-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, "config");
  const data = join(dir, "data");
  const tokens = new TokenStore(config);
  const compose = tokens.create("other", { grants: ["compose"] }).token;
  const watched = tokens.create("hooks", { grants: [] }).token;
  writeFileSync(
    join(config, "brain.json"),
    JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
  );
  const home = new FakeHome();
  home.entities.push(...more);
  const conn = homeConnection("fake");
  await updateConnections(config, (f) => void (f.connections.hue = conn));
  const probe = upstream(home, { conn });
  const read = (await toolNamed(probe, "Read Desk lamp")).name;
  const set = (await toolNamed(probe, "Set Desk lamp")).name;

  const clock = new ManualClock(Date.now());
  const lines: string[] = [];
  const results: { text: string; isError: boolean }[] = [];
  let url = "";
  let brainToken = "";
  const as = async (token: string) => {
    const client = new Client({ name: "home-test", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    cleanups.push(() => client.close());
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
      return { isError: r.isError === true, text: textOf(r) };
    };
    const names = async () => (await client.listTools()).tools.map((t) => t.name);
    return { call, names };
  };
  let brain: ReturnType<typeof as> | null = null;
  const serving = serve({
    dev: true,
    port: 0,
    tokens,
    dataDir: data,
    clock,
    timeZone: middayZone(clock.now()),
    log: (l) => lines.push(l),
    version: "test",
    builtins: false,
    connections: { home: { fake: () => home } },
    makeBrain: (_r, _c, token) => {
      brainToken = token;
      return new FakeBrain(script({ read, set }), {
        now: clock.now,
        call: async (tool, input) => {
          const r = await (await (brain ??= as(token))).call(tool, input as never);
          if (tool !== "reply") results.push(r);
          return { isError: r.isError, content: [{ type: "text", text: r.text }] };
        },
      });
    },
  });
  url = serving.url;
  await serving.ready;
  cleanups.push(() => serving.stop());
  new FakeDevice(serving.hub).send(hello());
  const key = (await Bun.file(join(data, "brain", "say.key")).text()).trim();
  const say = async (path: string, body: unknown) => {
    const r = await fetch(`${url}/api/say${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    expect(r.status).toBe(200);
  };
  const cli = async (action: string, args: string[]) => {
    const out: string[] = [];
    const code = await connectionCommand(action, args, {
      configDir: config,
      dataDir: data,
      stateDir: join(dir, "state"),
      secrets: null,
      out: (l) => out.push(l),
      err: (l) => out.push(l),
    });
    return { code, out: out.join("\n") };
  };
  const app = async (action: string, rest: string[] = []) => {
    const out: string[] = [];
    const io = { say: (l: string) => out.push(l), err: (l: string) => out.push(l), waitMs: 5000 };
    await appCommand(action, "lamp", data, io, rest);
    return out.join("\n");
  };
  return {
    home,
    config,
    read,
    set,
    serving,
    lines,
    results,
    clock,
    as,
    brain: () => as(brainToken),
    compose: () => as(compose),
    watched: () => as(watched),
    ask: async (text: string) => {
      clock.advance(60_000);
      await say("", { text });
    },
    question: async () => {
      await waitFor(() => serving.hub.talkState().state === "approval", "the question");
      return serving.hub.talkState();
    },
    answer: (yes: boolean) => say("/answer", { yes, approval: serving.hub.talkState().approval }),
    over: () =>
      waitFor(
        () => serving.hub.talkState().state === "reply" && !serving.talk.busy,
        "the turn to end",
      ),
    audit: () => lines.filter((l) => l.startsWith("audit: ")),
    cli,
    app,
  };
}

const use = (tool: string, args: Record<string, unknown> = {}) => ({
  tool: "connection_call",
  input: { connection: "hue", tool, arguments: args },
});
const reply = { tool: "reply", input: { text: "Done.", done: true } };

describe("the assistant, through the gateway", () => {
  test("finds a light by name and reads it; a set asks; only a Yes sets it", async () => {
    const h = await hub((t) => [
      [
        { tool: "connection_tools", input: { query: "desk" } },
        use(t.read),
        use(t.set, { on: true, brightness: 400 }),
        reply,
      ],
      [use(t.set, { on: true, brightness: 40 }), reply],
      [use(t.set, { on: true, brightness: 40 }), reply],
    ]);
    await h.ask("is the desk lamp on?");
    await h.over();
    const found = JSON.parse(h.results[0]!.text.split("\n")[0]!) as Record<string, unknown>[];
    expect(found[0]!.entity).toEqual({
      id: h.read.split("_")[1],
      kind: "light",
      name: "Desk lamp",
      capabilities: { power: { read: true, write: true }, brightness: { read: true, write: true } },
    });
    expect(found[1]!.entity).toEqual(found[0]!.entity);
    expect(found.map((f) => [f.tool, f.setting])).toEqual([
      [h.read, "runs"],
      [h.set, "asks"],
    ]);
    expect(JSON.parse(h.results[1]!.text)).toEqual({ on: false, brightness: 30 });
    // Wrong arguments are refused before anyone is asked.
    expect(h.results[2]).toMatchObject({ isError: true });
    expect(h.results[2]!.text).toContain("from 1 to 100");

    await h.ask("turn it on");
    expect((await h.question()).headline).toBe("Hue: turn on “Desk lamp” at 40%?");
    await h.answer(false);
    await h.over();
    expect(h.home.sets).toEqual([]);

    await h.ask("turn it on");
    await h.question();
    await h.answer(true);
    await h.over();
    expect(h.home.sets).toEqual([{ id: DESK, to: { on: true, brightness: 40 } }]);
    expect(h.audit().map((l) => l.replace(/\d+ ms/, "N ms"))).toEqual([
      `audit: connection hue/${h.read}: runs → done in N ms`,
      `audit: connection hue/${h.set}: asked, no (the CLI) → not run`,
      `audit: connection hue/${h.set}: asked, yes (the CLI) → done in N ms`,
    ]);
  }, 20_000);

  test("what the owner takes back while the question is open is not set", async () => {
    const h = await hub((t) => [
      [use(t.set, { on: true }), reply],
      [use(t.set, { on: true }), reply],
    ]);
    const desk = h.home.entities[0]!;
    await h.ask("on");
    await h.question();
    h.home.entities = [];
    await h.answer(true);
    await h.over();
    expect(h.results[0]!.text).toContain("not shared with the hub any more");

    h.home.entities = [desk];
    await h.ask("on");
    await h.question();
    expect((await h.cli("remove", ["hue"])).code).toBe(0);
    await h.answer(true);
    await h.over();
    expect(h.results[1]!.text).toContain("changed or removed meanwhile");
    expect(h.home.sets).toEqual([]);
  }, 20_000);

  test("finds a sensor by what it measures and a switch by its kind", async () => {
    const h = await hub(() => [], MORE);
    h.home.states["export-temp-000001"] = { value: 21.5, unit: "°C", deviceClass: "temperature" };
    const brain = await h.brain();
    const find = async (query: string) => {
      const { text } = await brain.call("connection_tools", { query });
      return JSON.parse(text.split("\n")[0]!) as { tool: string; setting: string }[];
    };
    const [sensor, ...rest] = await find("temperature");
    expect(rest).toEqual([]);
    expect(sensor!.setting).toBe("runs");
    expect(sensor).toMatchObject({
      entity: {
        kind: "sensor",
        capabilities: {
          value: { read: true, write: false, deviceClass: "temperature", unit: "°C" },
        },
      },
    });
    const read = { connection: "hue", tool: sensor!.tool };
    expect((await brain.call("connection_call", read)).text).toBe(
      '{"value":21.5,"unit":"°C","deviceClass":"temperature"}',
    );
    expect((await find("switch")).map((f) => f.setting)).toEqual(["runs", "asks"]);
    // No sensor has a tool that sets it.
    const set = { ...read, tool: read.tool.replace("_read", "_set"), arguments: { on: true } };
    expect((await brain.call("connection_call", set)).text).toContain("has no tool");
  });

  test("a damaged Home file withdraws existing access until repaired", async () => {
    const h = await hub();
    const brain = await h.brain();
    await brain.call("connection_tools", {});
    const file = join(h.config, "home.json");
    const original = await Bun.file(file).text();
    writeFileSync(file, "{");
    const read = () => brain.call("connection_call", { connection: "hue", tool: h.read });
    expect((await read()).isError).toBe(true);
    expect(h.home.closed).toBe(1);
    writeFileSync(file, original);
    expect((await read()).isError).toBe(false);
  });

  test("without a Home connection there is no Home; the CLI lists, inspects, loosens and removes one", async () => {
    const h = await hub();
    const brain = await h.brain();
    await brain.call("connection_tools", {});
    expect((await h.cli("list", [])).out).toContain("hue  home  fake");
    const tools = (await h.cli("tools", ["hue"])).out;
    expect(tools).toContain("As the hub last saw them");
    expect(tools).toMatch(/_set +changes things +asks +Desk lamp: turn this light on or off/);
    // Kept apart from the other connections: the release before still reads its own file.
    const file = (name: string) => Bun.file(join(h.config, name)).json();
    expect((await file("connections.json")).connections).toEqual({});
    expect(Object.keys((await file("home.json")).connections)).toEqual(["hue"]);
    // Allowed by the owner: runs without asking.
    expect((await h.cli("allow", ["hue", h.set])).code).toBe(0);
    const r = await brain.call("connection_call", {
      connection: "hue",
      tool: h.set,
      arguments: { on: true },
    });
    expect(r).toEqual({ isError: false, text: '{"accepted":true}' });
    await h.cli("remove", ["hue"]);
    expect(readConnections(h.config).connections).toEqual({});
    expect((await brain.call("connection_tools", {})).text).toContain("No service is connected");
    expect(h.home.closed).toBe(1);
  }, 20_000);
});

/** A saved app with a read action and a set action for one light. */
const lampApp = (read: string, set: string) => ({
  manifestVersion: 1,
  id: "lamp",
  title: "Lamp",
  description: "One lamp.",
  widgets: {
    card: {
      schemaVersion: 2,
      root: "widget",
      elements: {
        widget: { type: "Widget", props: { status: "calm" }, children: ["value", "label"] },
        value: { type: "Value", props: { text: { $state: "/text" } } },
        label: { type: "Label", props: { text: "Desk lamp" } },
      },
    },
  },
  mcpSamples: { [`hue/${read}`]: { data: { on: true } } },
  actions: {
    status: {
      description: "Is it on?",
      code: [
        `const r = await tools.mcp.call("hue", ${JSON.stringify(read)}, {});`,
        `await tools.screen.show("card", { state: { text: r.data.on ? "On" : "Off" } });`,
        `return r.data;`,
      ].join("\n"),
    },
    evening: {
      description: "Dim it.",
      code: `return (await tools.mcp.call("hue", ${JSON.stringify(set)}, { on: true, brightness: 20 })).data;`,
    },
  },
});

describe("a saved app", () => {
  test("reaches the same light once approved; its set asks; its grant never covers a new export", async () => {
    const h = await hub();
    const brain = await h.brain();
    const kept = await brain.call("app_keep", { manifest: lampApp(h.read, h.set) });
    expect(kept.text).toContain("read from hue (read Desk lamp) and act in hue: set Desk lamp");
    expect((await brain.call("lamp_status")).text).toContain("waits for the user to approve");
    // Test runs changed nothing and read nothing for real.
    expect(h.audit()).toEqual([]);
    expect(await h.app("approve")).toContain("set Desk lamp");

    expect((await brain.call("lamp_status")).text).toBe('{"on":false,"brightness":30}');
    const evening = brain.call("lamp_evening");
    const asking = () => (h.serving.apps!.list()[0]?.asking?.length ?? 0) > 0;
    await waitFor(asking, "the app's ask");
    const card = h.serving.hub.ids().find((id) => id.includes("_ask"))!;
    expect(h.serving.hub.get(card)?.spec.elements.question?.props).toEqual({
      text: "Hue: turn on “Desk lamp” at 20%?",
    });
    expect(h.home.sets).toEqual([]);
    await h.app("answer", ["yes"]);
    expect((await evening).text).toBe('{"accepted":true}');
    expect(h.home.sets).toEqual([{ id: DESK, to: { on: true, brightness: 20 } }]);

    // The light is exported anew (or another takes its name): the old grant reaches nothing.
    h.home.entities[0]!.export = mintId();
    expect((await brain.call("lamp_status")).text).toContain("no longer has the tool");
    expect((await brain.call("lamp_evening")).text).toContain("no longer has the tool");
    expect(h.home.sets).toHaveLength(1);
  }, 20_000);

  test("reads a sensor and sets a switch once approved; another agent does neither", async () => {
    const h = await hub(() => [], MORE);
    h.home.states["export-door-000001"] = { value: true, deviceClass: "door" };
    const probe = upstream(h.home, { conn: readConnections(h.config).connections.hue as never });
    const door = (await toolNamed(probe, "Read Balcony")).name;
    const fan = (await toolNamed(probe, "Set Fan")).name;
    const brain = await h.brain();
    const manifest = lampApp(door, fan);
    manifest.mcpSamples = { [`hue/${door}`]: { data: { value: true, meaning: "open" } } } as never;
    manifest.actions.status.code = `return (await tools.mcp.call("hue", "${door}", {})).data.meaning;`;
    manifest.actions.evening.code = `return (await tools.mcp.call("hue", "${fan}", { on: true })).data;`;
    const kept = await brain.call("app_keep", { manifest });
    expect(kept.text).toContain("read from hue (read Balcony) and act in hue: set Fan");
    await h.app("approve");
    expect((await brain.call("lamp_status")).text).toContain("open");
    await h.cli("allow", ["hue", fan]);
    const other = await h.compose();
    // Also while the connection is gone: the grants' names are enough.
    const refused = async () => {
      for (const action of ["status", "evening"])
        expect((await other.call("app_call", { app: "lamp", action })).text).toContain(
          "this token may not call, test or change it",
        );
    };
    await refused();
    expect(h.home.sets).toEqual([]);
    expect((await brain.call("lamp_evening")).text).toBe('{"accepted":true}');
    expect(h.home.sets).toEqual([{ id: "export-fan-0000001", to: { on: true } }]);
    await h.cli("remove", ["hue"]);
    await refused();
  }, 20_000);

  test("another agent gets no light: not raw, not through an app, not by changing one", async () => {
    const h = await hub();
    const brain = await h.brain();
    const manifest = lampApp(h.read, h.set);
    const other = await h.compose();
    const refused = async (tool: string, args: Record<string, unknown>) => {
      const r = await other.call(tool, args);
      expect({ tool, isError: r.isError }).toEqual({ tool, isError: true });
      expect(r.text).toContain("this token may not call, test or change it");
      expect(r.text).not.toContain("Hall");
    };
    // Building one: refused before the hub looks at any light.
    await refused("app_define", { manifest });
    await refused("app_keep", { manifest });
    // An own app without a light is fine, until an edit reaches for one.
    const plain = {
      manifestVersion: 1,
      id: "mine",
      title: "Mine",
      description: "Nothing.",
      actions: { go: { description: "Go.", code: "return 1;" } },
    };
    expect((await other.call("app_keep", { manifest: plain })).isError).toBe(false);
    await refused("app_edit", {
      id: "mine",
      patch: {
        actions: { go: { code: `return tools.mcp.call("hue", "${h.set}", { on: true });` } },
      },
    });

    expect((await brain.call("app_keep", { manifest })).isError).toBe(false);
    await h.app("approve");
    await h.cli("allow", ["hue", h.set]);
    expect((await brain.call("lamp_status")).isError).toBe(false);
    const audits = h.audit().length;
    await refused("app_call", { app: "lamp", action: "evening" });
    await refused("lamp_evening", {});
    await refused("app_test", { app: "lamp", function: "status" });
    await refused("app_edit", { id: "lamp", patch: { title: "Lamp 2" } });
    await refused("app_define", { manifest: { ...plain, id: "lamp" } });
    await refused("app_keep", { manifest: { ...plain, id: "lamp" } });
    await refused("app_pause", { id: "lamp" });
    await refused("app_remove", { id: "lamp" });
    await refused("update", { id: "lamp.card.main", state: { text: "Press me" } });
    expect(h.audit()).toHaveLength(audits);
    expect(h.home.sets).toEqual([]);

    expect(await brain.names()).toContain("lamp_evening");
    expect(await other.names()).toContain("mine_go");
    expect(await other.names()).not.toContain("lamp_evening");
    const raw = { connection: "hue", tool: h.read, arguments: {} };
    expect((await other.call("connection_call", raw)).text).toContain("Unknown tool");
    const watched = await h.watched();
    expect(await watched.names()).toEqual([]);
    expect((await watched.call("app_call", { app: "lamp", action: "status" })).isError).toBe(true);
    expect((await watched.call("connection_call", raw)).isError).toBe(true);
    // The hub's own brain still may.
    expect((await brain.call("lamp_evening")).text).toBe('{"accepted":true}');
  }, 20_000);
});
