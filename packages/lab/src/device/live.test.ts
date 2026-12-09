import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeBrain, serve, TokenStore, type FakeTurn } from "@openshrimp/hub";
import { linkSync } from "@openshrimp/link/bun";
import { validateWidget } from "@openshrimp/schema";
import { DeviceClient, type SecureOptions, type Socket } from "./client.ts";
import { fetchHubKey, simulatorSeed } from "./secure.ts";
import type { DeviceState } from "./state.ts";

/**
 * The simulator's device client against the real hub: a hub on a free port with a temp config
 * dir, the client's own code over a real WebSocket (no browser), and the hub's MCP and agents
 * API driven by plain HTTP, as a harness would. Closes the loop of epic #2: an agent shows
 * something, asks something, reports its state; the simulator's store follows, the person's
 * answer goes back, the tool call resolves.
 */

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function start(opts: { secure?: boolean; brain?: FakeTurn[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-lab-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const tokens = new TokenStore(dir);
  const lines: string[] = [];
  if (opts.brain)
    writeFileSync(
      join(dir, "brain.json"),
      JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
    );
  const serving = serve({
    port: 0,
    tokens,
    log: (l) => lines.push(l),
    version: "test",
    ...(opts.brain
      ? {
          dataDir: join(dir, "data"),
          builtins: false,
          makeBrain: () => new FakeBrain(opts.brain!),
        }
      : {}),
  });
  cleanups.push(() => serving.stop());
  const { token } = tokens.create("live-test", { grants: ["compose"] });

  const sockets: Socket[] = [];
  const client = new DeviceClient({
    url: `ws://127.0.0.1:${serving.port}/device`,
    open: (url) => {
      const s = new WebSocket(url) as unknown as Socket;
      sockets.push(s);
      return s;
    },
    backoff: [20],
    ...(opts.secure ? { secure: secureOptions() } : {}),
  });
  client.start();
  cleanups.push(() => client.stop());

  /** Wait until the client's state satisfies `pred`, or fail after `ms`. */
  const until = (what: string, pred: (s: DeviceState) => boolean, ms = 3000) =>
    new Promise<DeviceState>((resolve, reject) => {
      const check = () => pred(client.getState()) && done(client.getState());
      const off = client.subscribe(check);
      const timer = setTimeout(() => {
        off();
        reject(
          new Error(
            `timed out waiting for ${what}; state: ${JSON.stringify(client.getState().scene)}`,
          ),
        );
      }, ms);
      const done = (s: DeviceState) => {
        clearTimeout(timer);
        off();
        resolve(s);
      };
      check();
    });

  const rpc = async (name: string, args: unknown) => {
    const r = await fetch(`${serving.url}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const body = (await r.json()) as {
      result: { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };
    };
    return body.result;
  };
  const agent = (id: string, body?: object) =>
    fetch(`${serving.url}/api/agents/${id}`, {
      method: body ? "PUT" : "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { client, serving, sockets, until, rpc, agent, lines };
}

/** What the lab's page passes (useDevice), with the module read from disk instead of fetched. */
const secureOptions = (): SecureOptions => ({
  link: linkSync,
  hubKey: (url) => fetchHubKey(url),
  seed: simulatorSeed(null),
});

const noticeSpec = {
  schemaVersion: 2,
  root: "widget",
  elements: {
    widget: {
      type: "Widget",
      props: { status: "notice", mark: "check" },
      children: ["value", "label"],
    },
    value: { type: "Headline", props: { text: "Backup complete" } },
    label: { type: "Label", props: { text: "Backup" } },
  },
};

describe("the simulator's device client against a real hub", () => {
  test("connects and the hub's clock reaches it", async () => {
    const { client, until } = start();
    const s = await until("welcome", (x) => x.link === "connected");
    expect(s.hub).toBe("test");
    expect(Math.abs(client.now() - Date.now())).toBeLessThan(1000);
    expect(s.scene.panes).toEqual([]);
  });

  test("show: the widget and a focus scene arrive, and it renders", async () => {
    const { until, rpc } = start();
    await until("welcome", (x) => x.link === "connected");
    const r = await rpc("show", { widget: noticeSpec });
    const id = /Shown as "([^"]+)"/.exec(r.content[0]!.text)![1]!;
    const s = await until("the widget on screen", (x) => x.scene.panes[0]?.widget === id);
    expect(s.scene).toMatchObject({ layout: "focus", panes: [{ size: "full", surface: "white" }] });
    expect(s.widgets[id]!.define.status).toBe("notice");
    // The adapter's spec is a valid widget: what the renderer draws is what the hub sent.
    expect(validateWidget(s.widgets[id]!.spec).ok).toBe(true);
  });

  test("ask: choosing on the device resolves the tool call and clears the screen", async () => {
    const { client, until, rpc } = start();
    await until("welcome", (x) => x.link === "connected");
    const pending = rpc("ask", {
      question: "Push to main?",
      options: [
        { label: "No", value: "no" },
        { label: "Yes", value: "yes" },
      ],
      label: "openshrimp",
      timeout_seconds: 20,
    });
    const s = await until("the question", (x) => x.scene.panes[0]?.surface === "orange");
    const [id, held] = Object.entries(s.widgets)[0]!;
    expect(held.define.status).toBe("needs-you");
    const choice = held.define.elements.find((e) => e.type === "Choice")!;
    client.choose(id, choice.key, "yes");
    const answer = await pending;
    expect(answer.content[0]!.text).toBe('The user chose "Yes" (value: yes).');
    expect(answer.structuredContent).toEqual({ answer: "yes" });
    // The screen clears and the choice is acknowledged.
    await until("an empty screen", (x) => x.scene.panes.length === 0 && x.pending.length === 0);
    await until("the widget forgotten", (x) => Object.keys(x.widgets).length === 0);
  });

  test("the agents API: working, needs you, done, gone, and the scenes follow", async () => {
    const { until, agent } = start();
    await until("welcome", (x) => x.link === "connected");
    await agent("s1", { label: "openshrimp · main", state: "working", detail: "Bash" });
    let s = await until("working", (x) => x.scene.panes[0]?.surface === "grey");
    expect(s.widgets["agent-s1"]!.define).toMatchObject({ status: "working" });

    await agent("s1", { label: "openshrimp · main", state: "needs-you", detail: "git push" });
    s = await until("needs you", (x) => x.scene.panes[0]?.surface === "orange");
    expect(s.widgets["agent-s1"]!.define.status).toBe("needs-you");

    await agent("s1", { label: "openshrimp · main", state: "done" });
    s = await until("done", (x) => x.scene.panes[0]?.surface === "white");
    expect(s.widgets["agent-s1"]!.define.status).toBe("notice");

    await agent("s1");
    await until("gone", (x) => x.scene.panes.length === 0 && !x.widgets["agent-s1"]);
  });

  test("a second agent that needs you peeks over the first", async () => {
    const { until, agent } = start();
    await until("welcome", (x) => x.link === "connected");
    await agent("a", { label: "alpha", state: "working" });
    await until("alpha", (x) => x.scene.panes.length === 1);
    await agent("b", { label: "beta", state: "needs-you", detail: "Edit" });
    // Wait for the scene that shows it: b's define can arrive a moment before that scene.
    const onScreen = (x: { scene: { panes: { widget: string }[]; peek?: { widget: string } } }) => [
      ...x.scene.panes.map((p) => p.widget),
      x.scene.peek?.widget,
    ];
    const s = await until(
      "two agents, the second on screen",
      (x) => Object.keys(x.widgets).length === 2 && onScreen(x).includes("agent-b"),
    );
    expect(onScreen(s)).toContain("agent-a");
  });

  test("a button press reaches the OS: a long top press dismisses a notice", async () => {
    const { client, until, rpc } = start();
    await until("welcome", (x) => x.link === "connected");
    await rpc("show", { widget: noticeSpec });
    await until("the notice", (x) => x.scene.panes.length === 1);
    client.press("top", "long");
    await until(
      "the notice gone and the press acknowledged",
      (x) => x.scene.panes.length === 0 && x.pending.length === 0,
    );
  });

  test("reconnect: after the link drops the full state arrives again", async () => {
    const { client, sockets, until, agent } = start();
    await until("welcome", (x) => x.link === "connected");
    await agent("s1", { label: "openshrimp · main", state: "working" });
    await until("working", (x) => x.scene.panes.length === 1);

    sockets[0]!.close(); // the link drops
    await until("reconnecting", (x) => x.link === "reconnecting");
    // While away the screen is still the last one; things change at the hub meanwhile.
    expect(client.getState().scene.panes).toHaveLength(1);
    await agent("s2", { label: "beta", state: "needs-you" });
    const s = await until(
      "connected again with both agents",
      (x) =>
        x.link === "connected" && Object.keys(x.widgets).length === 2 && x.scene.panes.length > 0,
    );
    expect(sockets).toHaveLength(2);
    expect(Object.keys(s.widgets).sort()).toEqual(["agent-s1", "agent-s2"]);
  });

  test("no hub: unreachable, then connected as soon as one starts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-lab-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    // Find a free port, leave it unused for now.
    const probe = serve({ port: 0, tokens: new TokenStore(dir), log: () => {} });
    const port = probe.port;
    await probe.stop();
    const client = new DeviceClient({ url: `ws://127.0.0.1:${port}/device`, backoff: [20] });
    client.start();
    cleanups.push(() => client.stop());
    const waitFor = (pred: (s: DeviceState) => boolean) =>
      new Promise<DeviceState>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timed out: ${client.getState().link}`)), 3000);
        const check = () => {
          if (!pred(client.getState())) return;
          clearTimeout(t);
          off();
          resolve(client.getState());
        };
        const off = client.subscribe(check);
        check();
      });
    await waitFor((s) => s.link === "unreachable");
    const hub = serve({ port, tokens: new TokenStore(dir), log: () => {} });
    cleanups.push(() => hub.stop());
    await waitFor((s) => s.link === "connected");
  });
});

describe("protocol version 3: the simulator's client and the hub over the encrypted link", () => {
  test("a scene and a talk exchange, every frame binary and sealed", async () => {
    const { client, until, rpc, sockets, serving, lines } = start({
      secure: true,
      brain: [[{ text: "Pasta timer set." }]],
    });
    // Every frame on the wire, both ways.
    const wire: { dir: "in" | "out"; data: unknown }[] = [];
    const s0 = await until("welcome", (x) => x.link === "connected");
    expect(s0.encrypted).toBe(true);
    const ws = sockets.at(-1)! as unknown as WebSocket;
    expect(ws.url).toEndWith("/device?v=3");
    const send = ws.send.bind(ws);
    ws.send = (d: Parameters<WebSocket["send"]>[0]) => {
      wire.push({ dir: "out", data: d });
      send(d);
    };
    ws.addEventListener("message", (e) => wire.push({ dir: "in", data: e.data }));

    // A scene: the widget arrives through the channel and renders.
    const r = await rpc("show", { widget: noticeSpec });
    const id = /Shown as "([^"]+)"/.exec(r.content[0]!.text)![1]!;
    const s = await until("the widget on screen", (x) => x.scene.panes[0]?.widget === id);
    expect(validateWidget(s.widgets[id]!.spec).ok).toBe(true);

    // A talk exchange: a sentence goes out sealed, the brain's bubble comes back.
    client.say("set a pasta timer");
    const t = await until("the reply", (x) => x.talk.state === "reply");
    expect(t.talk.text).toBe("Pasta timer set.");
    expect(
      lines.some((l) =>
        /device lab-sim-\w+ \(unpaired [0-9a-f-]+\) connected .*encrypted\)/.test(l),
      ),
    ).toBe(true);

    // Nothing on the wire is clear text: no string frames, and no message text in any frame.
    expect(wire.length).toBeGreaterThan(3);
    for (const f of wire) {
      expect(typeof f.data).not.toBe("string");
      const bytes = Buffer.from(f.data as ArrayBuffer);
      for (const plain of ["pasta", "Backup complete", '"t":'])
        expect(bytes.includes(plain)).toBe(false);
    }
    const health = (await (await fetch(`${serving.url}/health`)).json()) as { link: unknown };
    expect(health.link).toEqual({ encrypted: 1, plain: 0 });
  });

  test("a hub without a link key to give: the client speaks version 2, as before", async () => {
    const { until, sockets } = start();
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-lab-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    // The same client options, but the key fetch finds nothing (an older hub).
    const tokens = new TokenStore(dir);
    const old = serve({ port: 0, tokens, log: () => {}, version: "test" });
    cleanups.push(() => old.stop());
    const client = new DeviceClient({
      url: `ws://127.0.0.1:${old.port}/device`,
      backoff: [20],
      secure: { ...secureOptions(), hubKey: async () => null },
    });
    client.start();
    cleanups.push(() => client.stop());
    const deadline = Date.now() + 3000;
    while (client.getState().link !== "connected" && Date.now() < deadline) await Bun.sleep(10);
    expect(client.getState()).toMatchObject({ link: "connected", encrypted: false });
    await until("the other client", (x) => x.link === "connected");
    expect(sockets.length).toBeGreaterThan(0);
  });

  test("the simulator's key is kept between page loads, and the hub's key is fetched next to the device URL", async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const a = simulatorSeed(storage);
    expect(simulatorSeed(storage)).toEqual(a);
    expect(simulatorSeed(null)).not.toEqual(a);
    const { serving } = start();
    const key = await fetchHubKey(`ws://127.0.0.1:${serving.port}/device`);
    expect(key).toEqual(serving.linkKey.public);
    expect(await fetchHubKey("ws://127.0.0.1:1/device")).toBeNull();
  });
});
