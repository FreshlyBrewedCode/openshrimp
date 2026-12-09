import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Talk } from "@openshrimp/protocol";
import { APPROVAL_TIMEOUT_MS } from "./brain/brain.ts";
import { FakeBrain, type FakeTurn } from "./brain/fake.ts";
import { formatEntry, readBrainLog, type BrainLogEntry } from "./brain/log.ts";
import { policyFor, RUNS_WITHOUT_ASKING, TOOL_POLICY } from "./brain/policy.ts";
import { brainCommand, sayCommand } from "./cli-talk.ts";
import { serve, type ServeOptions } from "./server.ts";
import { AWAIT_MS, BUBBLES, ERROR_MS, REPLY_ENDS_MS, REPLY_LIMIT } from "./talk.ts";
import { FakeDevice, hello, ManualClock } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// The talk flow end to end against the fake brain: a sentence in (the API, the CLI, a device),
// the fake brain's tool calls through the hub's real MCP server with the brain's token, the
// talk state out to a device.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

interface Env {
  url: string;
  port: number;
  data: string;
  config: string;
  clock: ManualClock;
  brain: () => FakeBrain;
  device: FakeDevice;
  serving: ReturnType<typeof serve>;
  lines: string[];
  /** POST /api/say… with the local key (as `openshrimp say` does). */
  api: (path: string, body?: unknown) => Promise<{ status: number; body: any }>;
  talks: () => Talk[];
  last: () => Talk;
}

async function start(
  script: FakeTurn[] | ((text: string, n: number) => FakeTurn),
  opts: Partial<ServeOptions> & { roles?: unknown } = {},
): Promise<Env> {
  const config = mkdtempSync(join(tmpdir(), "osh-talk-config-"));
  const data = mkdtempSync(join(tmpdir(), "osh-talk-data-"));
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  const roles = "roles" in opts ? opts.roles : { assistant: { acp: { agent: "claude-code" } } };
  if (roles !== undefined) writeFileSync(join(config, "brain.json"), JSON.stringify(roles));
  const clock = new ManualClock(Date.now());
  const lines: string[] = [];
  let brain: FakeBrain | null = null;
  let client: Promise<Client> | null = null;
  let url = "";
  const serving = serve({
    port: 0,
    tokens: new TokenStore(config),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: data,
    clock,
    builtins: true,
    makeBrain: (_role, _config, token) => {
      brain = new FakeBrain(script, {
        call: async (tool, input) => {
          client ??= mcp(url, token);
          return (await (
            await client
          ).callTool({
            name: tool,
            arguments: input as Record<string, unknown>,
          })) as { isError?: boolean };
        },
      });
      return brain;
    },
    ...opts,
  });
  url = serving.url;
  cleanups.push(() => serving.stop());
  await serving.ready;
  const device = new FakeDevice(serving.hub);
  device.send(hello());
  const key = readFileSync(join(data, "brain", "say.key"), "utf8").trim();
  const api = async (path: string, body?: unknown) => {
    const res = await fetch(`${url}/api/say${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${key}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  const talks = (): Talk[] => device.of("talk");
  return {
    url,
    port: serving.port,
    data,
    config,
    clock,
    brain: () => brain!,
    device,
    serving,
    lines,
    api,
    talks,
    last: () => serving.hub.talkState(),
  };
}

async function mcp(url: string, token: string) {
  const client = new Client({ name: "talk-test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  cleanups.push(() => client.close());
  return client;
}

async function until(what: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

const reply = (text: string, done = true) => ({ tool: "reply", input: { text, done } });
const states = (env: Env) => env.talks().map((t) => t.state);
const log = (env: Env): BrainLogEntry[] => readBrainLog(join(env.data, "brain"), 100);

describe("the talk flow", () => {
  test("say → thinking → a reply that ends → idle after a moment; the log has it all", async () => {
    const env = await start([[{ tool: "list" }, reply("The screen is empty.")]]);
    const r = await env.api("", { text: "  what is on   my screen? " });
    expect(r.status).toBe(200);
    expect(r.body.talk).toEqual({ t: "talk", state: "thinking" });
    await until(() => !env.serving.talk.busy);
    expect(env.brain().sent).toEqual(["what is on my screen?"]);
    expect(env.last()).toEqual({ t: "talk", state: "reply", text: "The screen is empty." });
    expect(states(env)).toEqual(["thinking", "reply"]);
    env.clock.advance(REPLY_ENDS_MS - 1);
    expect(env.last().state).toBe("reply");
    env.clock.advance(1);
    expect(env.last()).toEqual({ t: "talk", state: "idle" });
    expect(states(env).at(-1)).toBe("idle");
    // The log: the sentence, the tool call with its result, the reply, the end. No token.
    const entries = log(env);
    expect(entries.map((e) => e.kind)).toEqual(["say", "tool", "reply", "end"]);
    expect(entries[0]).toMatchObject({ text: "what is on my screen?", from: "the CLI" });
    expect(entries[1]).toMatchObject({ tool: "list", args: "{}" });
    expect((entries[1] as { result: string }).result).toContain('"widgets":[]');
    expect(entries[3]).toMatchObject({ reason: "end_turn" });
    const file = join(env.data, "brain", "log.jsonl");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("osh_");
    expect(entries.map(formatEntry).join("\n")).toContain('say       "what is on my screen?"');
  });

  test("a reply that awaits keeps the exchange open; the next sentence continues it, else 30 s", async () => {
    const env = await start([
      [reply("For how long?", false)],
      [reply("Pasta timer set: 12 minutes.")],
      [reply("Anything else?", false)],
    ]);
    await env.api("", { text: "set a pasta timer" });
    await until(() => !env.serving.talk.busy);
    expect(env.last()).toEqual({ t: "talk", state: "reply", text: "For how long?", awaits: true });
    env.clock.advance(AWAIT_MS - 1);
    expect(env.last().state).toBe("reply");
    expect((await env.api("", { text: "twelve minutes" })).status).toBe(200);
    await until(() => !env.serving.talk.busy);
    expect(env.last()).toEqual({ t: "talk", state: "reply", text: "Pasta timer set: 12 minutes." });
    await env.api("", { text: "thanks" });
    await until(() => !env.serving.talk.busy);
    env.clock.advance(AWAIT_MS);
    expect(env.last().state).toBe("idle");
  });

  test("a sentence while a turn runs is refused (busy); dismiss cancels it, then a new one runs", async () => {
    const env = await start([[{ wait: 60_000 }, reply("too late")], [reply("Hi again.")]]);
    await env.api("", { text: "first" });
    const busy = await env.api("", { text: "second" });
    expect(busy.status).toBe(409);
    expect(busy.body.error).toStartWith("busy:");
    expect(env.brain().sent).toEqual(["first"]);
    const d = await env.api("/dismiss", {});
    expect(d.status).toBe(200);
    expect(env.last()).toEqual({ t: "talk", state: "idle" });
    await until(() => env.brain().status().state === "ready");
    expect((await env.api("", { text: "third" })).status).toBe(200);
    await until(() => env.last().state === "reply");
    expect(env.last().text).toBe("Hi again.");
    expect(log(env).some((e) => e.kind === "dismiss")).toBe(true);
    expect(log(env).find((e) => e.kind === "end")).toMatchObject({ reason: "cancelled" });
  });

  test("an approval: the question with No / Yes on the device; Yes from the device runs the tool", async () => {
    const env = await start([
      [
        { approval: "app_define", input: { manifest: { title: "Pomodoro" } } },
        reply("I drafted it."),
      ],
    ]);
    await env.api("", { text: "make me a pomodoro app" });
    await until(() => env.last().state === "approval");
    const asked = env.last();
    expect(asked).toMatchObject({
      state: "approval",
      text: 'May I draft the app "Pomodoro"?',
      no: "No",
      yes: "Yes",
    });
    // A late answer for another question is refused; the right one is taken.
    env.device.send({ t: "event", kind: "talk", answer: "yes", approval: "ap-999" });
    expect(env.last().state).toBe("approval");
    env.device.send({ t: "event", kind: "talk", answer: "yes", approval: asked.approval! });
    await until(() => !env.serving.talk.busy);
    expect(env.brain().approvals).toEqual([
      { tool: "app_define", input: { manifest: { title: "Pomodoro" } }, allowed: true },
    ]);
    expect(states(env)).toEqual(["thinking", "approval", "thinking", "reply"]);
    expect(log(env).map((e) => e.kind)).toEqual([
      "say",
      "approval",
      "answer",
      "tool",
      "reply",
      "end",
    ]);
    expect(log(env)[2]).toMatchObject({ answer: "yes", by: "device test-device (unsigned)" });
  });

  test("No from the API refuses it; an unanswered approval is a No after its time", async () => {
    const env = await start([
      [{ approval: "app_remove", input: { id: "pomodoro" } }, reply("Kept it.")],
      [{ approval: "app_keep", input: { id: "pomodoro" } }, reply("Not kept.")],
    ]);
    await env.api("", { text: "remove pomodoro" });
    await until(() => env.last().state === "approval");
    expect(env.last().text).toBe('May I remove the app "pomodoro" and its data?');
    expect((await env.api("/answer", { yes: false })).status).toBe(200);
    await until(() => !env.serving.talk.busy);
    expect(env.brain().approvals.at(-1)?.allowed).toBe(false);
    expect((await env.api("/answer", { yes: true })).status).toBe(409);

    await env.api("", { text: "keep it" });
    await until(() => env.last().state === "approval");
    env.clock.advance(APPROVAL_TIMEOUT_MS);
    await until(() => !env.serving.talk.busy);
    expect(env.brain().approvals.at(-1)).toMatchObject({ tool: "app_keep", allowed: false });
    expect(
      log(env)
        .filter((e) => e.kind === "answer")
        .at(-1),
    ).toMatchObject({
      answer: "no",
      by: "time-out",
    });
    expect(env.last().text).toBe("Not kept.");
  });

  test("the table: the screen tools and running apps' actions run without asking; the unknown asks", async () => {
    const env = await start([
      [
        { approval: "show", input: { widget: {} } },
        { approval: "reminders_add", input: { text: "Dentist", at: "+2h" } },
        { approval: "frobnicate" },
        reply("Done."),
      ],
    ]);
    await env.api("", { text: "remind me" });
    await until(() => env.last().state === "approval");
    expect(env.last().text).toBe('May I use "frobnicate"?');
    expect(env.brain().approvals.map((a) => [a.tool, a.allowed])).toEqual([
      ["show", true],
      ["reminders_add", true],
    ]);
    await env.api("/answer", { yes: false });
    await until(() => !env.serving.talk.busy);
    expect(states(env)).toEqual(["thinking", "approval", "thinking", "reply"]);
  });

  test("a reply over the limit is refused with the limit; the model's shorter one shows", async () => {
    const long = "x".repeat(REPLY_LIMIT + 1);
    const env = await start([[reply(long), reply("Short.")]]);
    await env.api("", { text: "tell me a long story" });
    await until(() => !env.serving.talk.busy);
    expect(env.last().text).toBe("Short.");
    expect(states(env)).toEqual(["thinking", "reply"]);
    // What the model reads when it is too long:
    const client = await mcp(env.url, tokenOf(env));
    const r = (await client.callTool({ name: "reply", arguments: { text: long, done: true } })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain(`holds ${REPLY_LIMIT}`);
  });

  test("no reply: the plain text is the fallback bubble, cut at the limit; neither: an error bubble", async () => {
    const words = "word ".repeat(40);
    const env = await start([[{ text: "Hello " }, { text: "there." }], [{ text: words }], []]);
    await env.api("", { text: "hi" });
    await until(() => !env.serving.talk.busy);
    expect(env.last()).toEqual({ t: "talk", state: "reply", text: "Hello there." });
    await env.api("", { text: "talk a lot" });
    await until(() => !env.serving.talk.busy && env.last().text !== "Hello there.");
    expect(env.last().text!.length).toBe(REPLY_LIMIT);
    expect(env.last().text!.endsWith("…")).toBe(true);
    await env.api("", { text: "say nothing" });
    await until(() => !env.serving.talk.busy && env.last().state === "error");
    expect(env.last()).toEqual({ t: "talk", state: "error", text: BUBBLES.failed });
    env.clock.advance(ERROR_MS);
    expect(env.last().state).toBe("idle");
    expect(log(env).map((e) => e.kind)).toContain("fallback");
  });

  test("a turn that ends at a limit shows the calm resting bubble", async () => {
    const env = await start([[{ end: "limit", message: "usage limit reached" }]]);
    await env.api("", { text: "hello" });
    await until(() => env.last().state === "error");
    expect(env.last().text).toBe(BUBBLES.resting);
  });

  test("no brain configured: an error bubble and 503", async () => {
    const env = await start([], { roles: undefined });
    const r = await env.api("", { text: "hello" });
    expect(r.status).toBe(503);
    expect(r.body.error).toStartWith("no brain:");
    expect(env.last()).toEqual({ t: "talk", state: "error", text: BUBBLES.noBrain });
  });

  test("a device says a sentence; a device that connects mid-talk gets the state after welcome", async () => {
    const env = await start([[{ wait: 200 }, reply("Hi from the fake.")]]);
    env.device.send({ t: "event", n: 1, kind: "say", text: "hello shrimp" });
    expect(env.device.of("ack").map((a) => a.n)).toContain(1);
    await until(() => env.last().state === "thinking");
    const late = new FakeDevice(env.serving.hub);
    late.send(hello({ device: "late" }));
    const got = late.take();
    expect(got.at(-1)).toEqual({ t: "talk", state: "thinking" });
    expect(got.findIndex((m) => m.t === "scene")).toBeLessThan(got.length - 1);
    await until(() => !env.serving.talk.busy);
    expect(late.of("talk").at(-1)).toMatchObject({ state: "reply", text: "Hi from the fake." });
    expect(log(env)[0]).toMatchObject({ from: "device test-device (unsigned)" });
    const health = (await (await fetch(`${env.url}/health`)).json()) as { talk: string };
    expect(health.talk).toBe("reply");
  });

  test("“remind me to call the dentist at five” through reminders_add: a reminder and a bubble", async () => {
    const env = await start([
      [
        { tool: "reminders_add", input: { text: "Call the dentist", at: "17:00" } },
        reply("I'll remind you at five."),
      ],
    ]);
    await env.api("", { text: "remind me to call the dentist at five" });
    await until(() => !env.serving.talk.busy);
    expect(env.last().text).toBe("I'll remind you at five.");
    expect(env.serving.data!.schedules.list("app:reminders")).toHaveLength(1);
    expect(log(env).find((e) => e.kind === "tool")).toMatchObject({ tool: "reminders_add" });
  });

  test("the API: a compose token may talk, a watched one may not, none is refused", async () => {
    const env = await start([[reply("ok")]]);
    const tokens = new TokenStore(env.config);
    const compose = tokens.create("me", { grants: ["compose"] }).token;
    const watched = tokens.create("hooks", { grants: [] }).token;
    const post = (token: string | null) =>
      fetch(`${env.url}/api/say`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: JSON.stringify({ text: "hi" }),
      });
    expect((await post(null)).status).toBe(401);
    expect((await post(watched)).status).toBe(403);
    expect((await post(tokenOf(env))).status).toBe(401);
    expect((await post(compose)).status).toBe(200);
    expect(log(env)[0]).toMatchObject({ from: "token me" });
    await until(() => !env.serving.talk.busy);
    const bad = await fetch(`${env.url}/api/say`, {
      method: "POST",
      headers: { Authorization: `Bearer ${compose}` },
      body: "{}",
    });
    expect(bad.status).toBe(400);
  });

  test("reply is only for the brain: a user's token neither sees nor calls it", async () => {
    const env = await start([]);
    const tokens = new TokenStore(env.config);
    const compose = tokens.create("me", { grants: ["compose"] }).token;
    const user = await mcp(env.url, compose);
    expect((await user.listTools()).tools.map((t) => t.name)).not.toContain("reply");
    const r = (await user.callTool({ name: "reply", arguments: { text: "x", done: true } })) as {
      isError?: boolean;
    };
    expect(r.isError).toBe(true);
    const brain = await mcp(env.url, tokenOf(env));
    const tools = (await brain.listTools()).tools;
    expect(tools[0]!.name).toBe("reply");
    expect(tools[0]!.description).toContain(`${REPLY_LIMIT} characters`);
    // Outside a turn nobody listens.
    const outside = (await brain.callTool({
      name: "reply",
      arguments: { text: "x", done: true },
    })) as {
      isError?: boolean;
    };
    expect(outside.isError).toBe(true);
  });

  test("openshrimp say and brain log against the running hub", async () => {
    const env = await start([[reply("It's sunny.")], [{ approval: "app_keep" }, reply("Kept.")]]);
    const out: string[] = [];
    const code = await sayCommand({
      port: env.port,
      dataDir: env.data,
      text: "how is the weather",
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
    });
    expect(code).toBe(0);
    expect(out.at(-1)).toMatch(/^It's sunny\. {2}\(\d+\.\d s\)$/);
    out.length = 0;
    await sayCommand({
      port: env.port,
      dataDir: env.data,
      text: "keep it",
      out: (l) => out.push(l),
    });
    expect(out).toContain("  answer: openshrimp say --yes | --no");
    out.length = 0;
    expect(
      await sayCommand({
        port: env.port,
        dataDir: env.data,
        answer: "yes",
        out: (l) => out.push(l),
      }),
    ).toBe(0);
    expect(out.at(-1)).toStartWith("Kept.");
    out.length = 0;
    await brainCommand("log", {
      configDir: env.config,
      dataDir: env.data,
      port: env.port,
      out: (l) => out.push(l),
    });
    expect(out.join("\n")).toContain('say       "how is the weather"');
    expect(out.join("\n")).toContain("answer    yes (the CLI)");
    out.length = 0;
    await brainCommand("status", {
      configDir: env.config,
      dataDir: env.data,
      port: env.port,
      out: (l) => out.push(l),
    });
    expect(out.join("\n")).toContain("assistant claude-code");
    expect(out.join("\n")).toContain(
      `hub     on port ${env.port}: assistant ready, cheap off; talk reply`,
    );
    // The local key is gone with the hub.
    await env.serving.stop();
    const err: string[] = [];
    expect(
      await sayCommand({ port: env.port, dataDir: env.data, text: "hi", err: (l) => err.push(l) }),
    ).toBe(1);
    expect(err[0]).toContain("no running hub with this data dir");
  });
});

describe("the tool table", () => {
  test("runs: reply, reading, the brain's own widgets, app_call; asks: making or changing apps", () => {
    expect(RUNS_WITHOUT_ASKING).toEqual([
      "reply",
      "list",
      "guide",
      "app_list",
      "show",
      "update",
      "dismiss",
      "ask",
      "app_call",
    ]);
    for (const t of ["app_define", "app_test", "app_keep", "app_edit", "app_pause", "app_remove"])
      expect(TOOL_POLICY[t]).toBe("asks");
    expect(policyFor("reminders_add", (t) => t === "reminders_add")).toBe("runs");
    expect(policyFor("reminders_add", () => false)).toBe("asks");
    expect(policyFor("mcp__other__thing", () => false)).toBe("asks");
  });
});

/** The brain's in-memory token, from the fake's maker (only tests can see it). */
function tokenOf(env: Env): string {
  return (env.serving.brains as unknown as { token: string }).token;
}
