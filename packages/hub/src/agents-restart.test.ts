import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AGENT_TTL_MS, Agents, DONE_AFTER_MS } from "./agents.ts";
import { MAX_AGENT_BYTES } from "./data.ts";
import { Hub } from "./hub.ts";
import { serve, type Serving } from "./server.ts";
import { DocStore } from "./store.ts";
import { cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// Reported agents survive a hub restart (#84): what the screen showed comes back, with its
// `since`, its ask and the ask's answer; the silence and leave timers count the downtime.

const MIN = 60_000;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type El = { type: string; props: Record<string, unknown> };

describe("agents across a restart (store level)", () => {
  const dir = () => tempDir("openshrimp-agents-");

  /** One hub run on `dir` with the shared clock: a new Hub, Agents and DocStore each time. */
  function run(d: string, clock: ManualClock) {
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    const hub = new Hub({ clock, log });
    const store = new DocStore(join(d, "agents"), { maxBytes: MAX_AGENT_BYTES, log });
    const agents = new Agents(hub, clock, { log, store });
    const device = new FakeDevice(hub);
    device.send(hello());
    return { hub, agents, device, lines, stop: () => (agents.close(), hub.close()) };
  }
  const els = (hub: Hub, id: string) => hub.get(`agent-${id}`)?.spec.elements as Record<string, El>;

  test("working and asking come back as they were: since, the ask, its answer, stack order", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    const t0 = clock.now();
    a.agents.report("work", { project: "demo", state: "working", headline: "Build the thing" });
    clock.advance(2 * MIN);
    a.agents.report("ask", {
      project: "demo",
      state: "needs-you",
      question: "Push to main?",
      choices: ["Push", "Wait"],
    });
    a.agents.report("asked", {
      project: "other",
      state: "needs-you",
      question: "Run the migration?",
      choices: ["Run", "Skip"],
    });
    a.device.send({
      t: "event",
      kind: "choose",
      widget: "agent-asked",
      element: "choice",
      value: "0",
    });
    expect(a.agents.status("asked")!.answer).toEqual({ value: "Run", label: "Run", choice: 0 });
    const before = a.hub.ids();
    const specs = before.map((id) => a.hub.get(id)!.spec);
    a.stop();

    clock.advance(5 * MIN); // the hub is down for five minutes
    const b = run(d, clock);
    expect(b.hub.ids()).toEqual(before);
    expect(before.map((id) => b.hub.get(id)!.spec)).toEqual(specs);
    const since = (els(b.hub, "work").widget!.props.since as { $elapsed: string }).$elapsed;
    expect(Date.parse(since)).toBe(t0);
    expect(b.agents.status("work")).toMatchObject({ state: "working", shown: true });
    expect(b.agents.status("ask")!.answer).toBeUndefined();
    expect(b.agents.status("asked")).toMatchObject({
      state: "needs-you",
      shown: true,
      answer: { value: "Run", choice: 0 },
    });
    expect(b.lines).toContain(
      "agents: 3 back on the screen, 0 kept off it, 0 silent for too long and dropped",
    );
    // The device that connects after the restart gets the widgets.
    expect(b.device.of("define").map((m) => m.id)).toEqual(expect.arrayContaining(before));

    // A report after the restart carries on from the saved state: the same state keeps `since`.
    b.agents.report("work", { project: "demo", state: "working" });
    expect(els(b.hub, "work").headline!.props.text).toBe("Build the thing");
    expect(
      Date.parse((els(b.hub, "work").widget!.props.since as { $elapsed: string }).$elapsed),
    ).toBe(t0);
    b.stop();
  });

  test("an agent silent for the TTL, the downtime included, is dropped at start", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    a.agents.report("stale", { project: "demo", state: "working" });
    clock.advance(AGENT_TTL_MS - 10 * MIN);
    a.agents.report("fresh", { project: "demo", state: "working" });
    a.stop();

    clock.advance(20 * MIN); // "stale" was last heard more than the TTL ago now
    const b = run(d, clock);
    expect(b.agents.status("stale")).toBeNull();
    expect(b.hub.has("agent-stale")).toBe(false);
    expect(b.hub.has("agent-fresh")).toBe(true);
    expect(readdirSync(join(d, "agents"))).toEqual(["agent-fresh.json"]);
    // "fresh" keeps its remaining time: it goes TTL after its last report, not after the start.
    clock.advance(AGENT_TTL_MS - 20 * MIN - 1);
    expect(b.hub.has("agent-fresh")).toBe(true);
    clock.advance(1);
    expect(b.hub.has("agent-fresh")).toBe(false);
    expect(readdirSync(join(d, "agents"))).toEqual([]);
    b.stop();
  });

  test("a finished agent keeps its leave time; one whose time ran out while down has left and stays away", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    a.agents.report("early", { project: "demo", state: "done" });
    clock.advance(DONE_AFTER_MS - 2 * MIN);
    a.agents.report("late", { project: "demo", state: "failed" });
    a.stop();

    clock.advance(3 * MIN);
    const b = run(d, clock);
    b.hub.show(cpuSpec(), { id: "cpu" }); // not alone: never full screen
    expect(b.hub.has("agent-early")).toBe(false); // its ten minutes ran out while the hub was down
    expect(b.hub.has("agent-late")).toBe(true);
    expect(b.lines).toContain(
      "agents: 1 back on the screen, 1 kept off it, 0 silent for too long and dropped",
    );
    // Another "done" for the one that left keeps it away, as without the restart.
    b.agents.report("early", { project: "demo", state: "done" });
    expect(b.hub.has("agent-early")).toBe(false);
    clock.advance(DONE_AFTER_MS - 3 * MIN - 1);
    expect(b.hub.has("agent-late")).toBe(true);
    clock.advance(1);
    expect(b.hub.has("agent-late")).toBe(false);
    b.stop();

    // A third run: both have left, neither comes back.
    const c = run(d, clock);
    expect(c.hub.ids().filter((id) => id.startsWith("agent-"))).toEqual([]);
    expect(c.agents.status("late")).toMatchObject({ state: "failed", shown: false });
    c.stop();
  });

  test("a dismissed agent stays off the screen until it reports; a removed one is gone for good", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    a.agents.report("off", { project: "demo", state: "working" });
    a.agents.report("bye", { project: "demo", state: "working" });
    a.hub.dismiss("agent-off", { owner: "assistant", compose: true });
    a.agents.remove("bye");
    a.stop();

    const b = run(d, clock);
    expect(b.hub.ids()).toEqual([]);
    expect(b.agents.status("bye")).toBeNull();
    b.agents.report("off", { project: "demo", state: "working" });
    expect(b.hub.has("agent-off")).toBe(true);
    b.stop();
  });

  test("a document that is not an agent is set aside; the rest come back", () => {
    const d = dir();
    const clock = new ManualClock();
    mkdirSync(join(d, "agents"), { recursive: true });
    writeFileSync(join(d, "agents", "agent-bad.json"), JSON.stringify({ v: 1, state: "dancing" }));
    const a = run(d, clock);
    a.agents.report("good", { project: "demo", state: "working" });
    a.stop();
    const b = run(d, clock);
    expect(b.hub.ids()).toEqual(["agent-good"]);
    expect(
      readdirSync(join(d, "agents")).some((f) => f.startsWith("agent-bad.json.corrupt-")),
    ).toBe(true);
    b.stop();
  });

  test("a heartbeat that changes nothing rewrites the document at most once a minute", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    const store = new DocStore(join(d, "agents"), { maxBytes: MAX_AGENT_BYTES });
    a.agents.report("hb", { project: "demo", state: "working" });
    const heard = () => (store.get("agent-hb") as { heard: number }).heard;
    const first = heard();
    clock.advance(30_000);
    a.agents.report("hb", { project: "demo", state: "working" });
    expect(heard()).toBe(first);
    clock.advance(30_000);
    a.agents.report("hb", { project: "demo", state: "working" });
    expect(heard()).toBe(first + MIN);
    a.stop();
  });
});

describe("agents across a restart (API level)", () => {
  function setup() {
    const dir = tempDir("openshrimp-agents-api-");
    const tokens = new TokenStore(join(dir, "config"));
    const hooks = tokens.create("hooks").token;
    const assistant = tokens.create("assistant", { grants: ["compose"] }).token;
    return { dir, tokens, hooks, assistant };
  }
  type Env = ReturnType<typeof setup>;
  function start(env: Env) {
    const serving: Serving = serve({
      port: 0,
      tokens: env.tokens,
      dataDir: join(env.dir, "data"),
      log: () => {},
      version: "test",
      builtins: false,
    });
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      await serving.stop();
    };
    cleanups.push(stop);
    const api = (id: string, init: RequestInit = {}) =>
      fetch(`${serving.url}/api/agents/${id}`, {
        ...init,
        headers: { Authorization: `Bearer ${env.hooks}`, "content-type": "application/json" },
      });
    return { serving, api, stop };
  }

  test("PUT, restart, GET: the agents are back with their ask and its answer", async () => {
    const env = setup();
    const a = start(env);
    await a.serving.ready;
    expect(
      (
        await a.api("w1", {
          method: "PUT",
          body: JSON.stringify({ project: "demo", state: "working", headline: "Build" }),
        })
      ).status,
    ).toBe(200);
    await a.api("q1", {
      method: "PUT",
      body: JSON.stringify({
        project: "demo",
        state: "needs-you",
        question: "Ship it?",
        choices: ["Ship", "Wait"],
      }),
    });
    const device = new FakeDevice(a.serving.hub);
    device.send(hello());
    device.send({ t: "event", kind: "choose", widget: "agent-q1", element: "choice", value: "1" });
    await a.stop();

    const b = start(env);
    await b.serving.ready;
    expect(b.serving.hub.ids()).toEqual(["agent-w1", "agent-q1"]);
    expect(await (await b.api("w1")).json()).toMatchObject({ state: "working", shown: true });
    expect(await (await b.api("q1")).json()).toMatchObject({
      state: "needs-you",
      shown: true,
      answer: { value: "Wait", label: "Wait", choice: 1 },
    });
    // DELETE removes it from the data dir too: the next start does not bring it back.
    expect((await b.api("w1", { method: "DELETE" })).status).toBe(204);
    await b.stop();
    const c = start(env);
    await c.serving.ready;
    expect(c.serving.hub.ids()).toEqual(["agent-q1"]);
    await c.stop();
  });

  test("an MCP ask held open when the hub stops is not brought back: no question nobody waits for", async () => {
    const env = setup();
    const a = start(env);
    await a.serving.ready;
    const client = new Client({ name: "agents-restart", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${a.serving.url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${env.assistant}` } },
      }),
    );
    cleanups.push(() => client.close());
    const asking = client
      .callTool({
        name: "ask",
        arguments: {
          question: "Deploy now?",
          options: [
            { label: "Yes", value: "y" },
            { label: "No", value: "n" },
          ],
        },
      })
      .then(
        () => "answered",
        () => "failed",
      );
    for (let i = 0; i < 50 && a.serving.hub.ids().length === 0; i++) await Bun.sleep(10);
    expect(a.serving.hub.ids()).toHaveLength(1);
    await a.stop();
    expect(await asking).toBe("failed"); // the caller learns the ask is over

    const b = start(env);
    await b.serving.ready;
    expect(b.serving.hub.ids()).toEqual([]);
    await b.stop();
  });
});
