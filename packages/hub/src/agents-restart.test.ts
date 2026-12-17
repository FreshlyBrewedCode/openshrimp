import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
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
    const hub = new Hub({ dev: true, clock, log });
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
    // The same widgets, but the answered ask: it comes back settled (#94: the choice as the
    // headline, the question under it, no buttons).
    const unanswered = before.filter((id) => id !== "agent-asked");
    expect(unanswered.map((id) => b.hub.get(id)!.spec)).toEqual(
      unanswered.map((id) => specs[before.indexOf(id)]!),
    );
    expect(els(b.hub, "asked").choice).toBeUndefined();
    expect(els(b.hub, "asked").detail!.props.text).toBe("Run the migration?");
    expect(els(b.hub, "asked").headline!.props.text).toBe("Run");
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

  test("a newer hub's document (format 3) is left as it is, never set aside (a hub that went back)", () => {
    const d = dir();
    const clock = new ManualClock();
    mkdirSync(join(d, "agents"), { recursive: true });
    const newer = JSON.stringify({ v: 3, writtenBy: "0.5.0-pre.1", state: "orbiting" });
    writeFileSync(join(d, "agents", "agent-newer.json"), newer);
    const a = run(d, clock);
    expect(a.hub.ids()).toEqual([]);
    expect(readFileSync(join(d, "agents", "agent-newer.json"), "utf8")).toBe(newer);
    expect(readdirSync(join(d, "agents"))).toEqual(["agent-newer.json"]);
    expect(a.lines).toContain(
      "agents: agent-newer is in format 3 (written by openshrimp 0.5.0-pre.1); this hub reads format 2: left as it is (a newer hub wrote it), skipped",
    );
    a.stop();
  });

  test("one bad document never stops the start: set aside, skipped or left, the rest come back", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    a.agents.report("good", { project: "demo", state: "working" });
    a.stop();
    const ag = join(d, "agents");
    const good = JSON.parse(readFileSync(join(ag, "agent-good.json"), "utf8"));
    // The review's reproductions: a start time no Date can show, and a directory with a
    // document's name. Also a document dated in the future and one that can't be read.
    writeFileSync(join(ag, "agent-boom.json"), JSON.stringify({ ...good, since: 9e15 }));
    writeFileSync(
      join(ag, "agent-later.json"),
      JSON.stringify({ ...good, heard: clock.now() + 2 * AGENT_TTL_MS * 4 }),
    );
    mkdirSync(join(ag, "agent-x.json"));
    writeFileSync(join(ag, "agent-locked.json"), JSON.stringify(good));
    chmodSync(join(ag, "agent-locked.json"), 0o000);

    const b = run(d, clock);
    expect(b.hub.ids()).toEqual(["agent-good"]);
    const files = readdirSync(ag);
    expect(files.some((f) => f.startsWith("agent-boom.json.corrupt-"))).toBe(true);
    expect(files.some((f) => f.startsWith("agent-later.json.corrupt-"))).toBe(true);
    expect(files).toContain("agent-x.json"); // not a file: not a document, left alone
    expect(files).toContain("agent-locked.json"); // unreadable: left for a human
    expect(b.lines.some((l) => l.includes("agent-boom.json is not an agent the hub saved"))).toBe(
      true,
    );
    expect(b.lines.some((l) => l.includes("agent-later.json is dated in the future"))).toBe(true);
    if (process.getuid?.() !== 0)
      expect(
        b.lines.some(
          (l) => l.startsWith("agents: agent-locked not read (") && l.endsWith("skipped"),
        ),
      ).toBe(true);
    b.stop();
    chmodSync(join(ag, "agent-locked.json"), 0o600);
  });

  test("a start time no Date can show is refused, and nothing is written", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    for (const startedAt of [9e15, clock.now() + 2 * 24 * 60 * MIN, "1969-12-31T23:59:59Z"])
      expect(a.agents.report("boom", { project: "p", state: "working", startedAt })).toEqual({
        ok: false,
        error: "startedAt: from 1970 to a day from now",
      });
    expect(a.agents.status("boom")).toBeNull();
    expect(a.hub.has("agent-boom")).toBe(false);
    expect(readdirSync(d)).toEqual([]);
    a.agents.report("ok", { project: "p", state: "working", startedAt: clock.now() + 60 * MIN });
    expect(a.hub.has("agent-ok")).toBe(true);
    a.stop();
  });

  test("a restart keeps the stack order, also after reports on older agents", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    for (const id of ["a1", "a2", "a3", "a4"]) {
      a.agents.report(id, { project: "p", state: "working" });
      clock.advance(1000);
    }
    a.agents.report("a1", { project: "p", state: "needs-you", question: "Go?" });
    clock.advance(1000);
    // One that leaves and comes back goes to the end, as on the screen.
    a.hub.dismiss("agent-a2", { owner: "assistant", compose: true });
    a.agents.report("a2", { project: "p", state: "working" });
    const before = a.hub.ids();
    expect(before).toEqual(["agent-a1", "agent-a3", "agent-a4", "agent-a2"]);
    a.stop();
    clock.advance(MIN);
    const b = run(d, clock);
    expect(b.hub.ids()).toEqual(before);
    // A new agent after the restart comes after them.
    b.agents.report("a5", { project: "p", state: "working" });
    expect(b.hub.ids()).toEqual([...before, "agent-a5"]);
    b.stop();
    const c = run(d, clock);
    expect(c.hub.ids()).toEqual([...before, "agent-a5"]);
    c.stop();
  });

  test("an answered ask: the first answer stays, the restart shows it answered (no buttons)", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    a.agents.report("q", {
      project: "p",
      state: "needs-you",
      question: "Ship it?",
      choices: ["Ship", "Wait"],
    });
    const choose = (dev: FakeDevice, value: string) =>
      dev.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value });
    choose(a.device, "0");
    choose(a.device, "1"); // a second device, or a tap the first one let through
    expect(a.agents.status("q")!.answer).toEqual({ value: "Ship", label: "Ship", choice: 0 });
    expect(a.lines).toContain("agents: q was answered already; a second answer is ignored");
    // The device's own got-it look holds for a second, then the ask settles (#94).
    expect(els(a.hub, "q").choice).toBeDefined();
    clock.advance(1000);
    expect(els(a.hub, "q").choice).toBeUndefined();
    expect(els(a.hub, "q").headline!.props.text).toBe("Ship");
    expect(els(a.hub, "q").detail!.props.text).toBe("Ship it?");
    a.agents.report("q", { project: "p", state: "needs-you" });
    expect(els(a.hub, "q").headline!.props.text).toBe("Ship");
    a.stop();

    const b = run(d, clock);
    expect(els(b.hub, "q").choice).toBeUndefined();
    expect(els(b.hub, "q").headline!.props.text).toBe("Ship");
    expect(els(b.hub, "q").widget!.props).toMatchObject({ status: "notice", mark: "check" });
    // Settled after the restart too: calm in the scene.
    expect(b.hub.snapshot().widgets.find((w) => w.id === "agent-q")!.quiet).toBe(true);
    choose(b.device, "1"); // no buttons: refused by the hub
    expect(b.agents.status("q")!.answer).toEqual({ value: "Ship", label: "Ship", choice: 0 });
    // A new question is a new ask, with buttons again.
    b.agents.report("q", {
      project: "p",
      state: "needs-you",
      question: "Tag it?",
      choices: ["Tag", "Skip"],
    });
    expect(els(b.hub, "q").choice).toBeDefined();
    expect(b.agents.status("q")!.answer).toBeUndefined();
    b.stop();
  });

  test("an ask answered just before a restart still leaves by itself; one saved without a leave time gets one (#94 review)", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    const ask = {
      project: "p",
      state: "needs-you",
      question: "Ship it?",
      choices: ["Ship", "Wait"],
    };
    // A working agent stays on: a lone widget is full screen and waits while it is read.
    a.agents.report("work", { project: "w", state: "working" });
    a.agents.report("q", ask);
    a.agents.report("old", { ...ask, question: "Tag it?" });
    for (const w of ["agent-q", "agent-old"])
      a.device.send({ t: "event", kind: "choose", widget: w, element: "choice", value: "0" });
    // Stopped inside the got-it second.
    clock.advance(400);
    a.stop();
    // "old" as an older hub saved it: answered, no leave time.
    const file = join(d, "agents", "agent-old.json");
    const doc = JSON.parse(readFileSync(file, "utf8"));
    delete doc.leaveAt;
    writeFileSync(file, JSON.stringify(doc));

    const b = run(d, clock);
    expect(b.hub.has("agent-q")).toBe(true);
    expect(b.hub.has("agent-old")).toBe(true);
    clock.advance(DONE_AFTER_MS + MIN);
    expect(b.hub.has("agent-q")).toBe(false);
    expect(b.hub.has("agent-old")).toBe(false);
    b.stop();
  });

  test("a finished agent's news keeps its age across a restart (no fresh five minutes)", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    a.agents.report("w", { project: "p", state: "working" });
    a.agents.report("old", { project: "p", state: "done" });
    clock.advance(4 * MIN);
    a.agents.report("new", { project: "p", state: "failed" });
    a.stop();
    clock.advance(2 * MIN); // "old" finished six minutes ago, "new" two
    const b = run(d, clock);
    const quiet = () =>
      Object.fromEntries(b.hub.snapshot().widgets.map((w) => [w.id, w.quiet] as const));
    expect(quiet()).toEqual({ "agent-w": false, "agent-old": true, "agent-new": false });
    clock.advance(3 * MIN);
    expect(quiet()).toEqual({ "agent-w": false, "agent-old": true, "agent-new": true });
    b.stop();
  });

  test("the largest report fits the cap; a write that fails removes the older document", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    const worst = (n: number) => "\u0001€\ud800".repeat(n).slice(0, n);
    expect(
      a.agents.report("big", {
        project: worst(200),
        state: "needs-you",
        headline: worst(400),
        detail: worst(400),
        question: worst(400),
        choices: [worst(60), worst(60)],
      }),
    ).toEqual({ ok: true, widget: "agent-big" });
    a.device.send({
      t: "event",
      kind: "choose",
      widget: "agent-big",
      element: "choice",
      value: "1",
    });
    const file = join(d, "agents", "agent-big.json");
    expect(statSync(file).size).toBeLessThanOrEqual(MAX_AGENT_BYTES);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.answer.choice).toBe(1);
    expect([...saved.headline].some((c) => c.charCodeAt(0) < 0x20)).toBe(false);
    a.stop();

    // A store with a small cap: the second report does not fit. The older document goes, so a
    // restart forgets the agent rather than bring back its older state.
    const lines: string[] = [];
    const hub = new Hub({ dev: true, clock });
    const store = new DocStore(join(d, "small"), { maxBytes: 400 });
    const agents = new Agents(hub, clock, { store, log: (l) => lines.push(l) });
    agents.report("s", { project: "p", state: "working" });
    expect(store.names()).toEqual(["agent-s"]);
    agents.report("s", { project: "p", state: "needs-you", question: "x".repeat(400) });
    expect(store.names()).toEqual([]);
    expect(lines).toContain("agents: s not saved (too large); its old document is removed");
    expect(agents.status("s")!.state).toBe("needs-you"); // it lives on in memory
    agents.close();
    hub.close();
  });

  test("a start writes no document that it did not change", () => {
    const d = dir();
    const clock = new ManualClock();
    const a = run(d, clock);
    a.agents.report("w", { project: "p", state: "working" });
    a.agents.report("gone", { project: "p", state: "done" });
    a.stop();
    const file = (id: string) => join(d, "agents", `agent-${id}.json`);
    const ino = (id: string) => statSync(file(id)).ino;
    const w = ino("w");
    const gone = ino("gone");
    clock.advance(DONE_AFTER_MS + MIN);
    const b = run(d, clock);
    b.stop();
    expect(ino("w")).toBe(w); // unchanged: not rewritten
    expect(ino("gone")).not.toBe(gone); // it has left meanwhile: written once
    const c = run(d, clock);
    c.stop();
    expect(ino("w")).toBe(w);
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
      dev: true,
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

  test("the review's reproductions: a start time far ahead is a 400; bad documents never stop a start", async () => {
    const env = setup();
    const a = start(env);
    await a.serving.ready;
    const boom = await a.api("boom", {
      method: "PUT",
      body: JSON.stringify({ project: "p", state: "working", startedAt: 9000000000000000 }),
    });
    expect(boom.status).toBe(400);
    expect(await boom.json()).toEqual({ error: "startedAt: from 1970 to a day from now" });
    await a.api("ok", { method: "PUT", body: JSON.stringify({ project: "p", state: "working" }) });
    await a.stop();
    const ag = join(env.dir, "data", "agents");
    expect(readdirSync(ag)).toEqual(["agent-ok.json"]);
    // Planted as an older hub (or a bug) could have left them: an unshowable start, a directory.
    const ok = JSON.parse(readFileSync(join(ag, "agent-ok.json"), "utf8"));
    writeFileSync(join(ag, "agent-boom.json"), JSON.stringify({ ...ok, since: 9e15 }));
    mkdirSync(join(ag, "agent-x.json"));
    const b = start(env);
    await b.serving.ready;
    expect(b.serving.hub.ids()).toEqual(["agent-ok"]);
    expect((await b.api("ok")).status).toBe(200);
    await b.stop();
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
    for (let i = 0; i < 500 && a.serving.hub.ids().length === 0; i++) await Bun.sleep(10);
    expect(a.serving.hub.ids()).toHaveLength(1);
    await a.stop();
    expect(await asking).toBe("failed"); // the caller learns the ask is over

    const b = start(env);
    await b.serving.ready;
    expect(b.serving.hub.ids()).toEqual([]);
    await b.stop();
  });
});
