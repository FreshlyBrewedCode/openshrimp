import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { encode, parseHubMessage, type DeviceMessage, type HubMessage } from "@openshrimp/protocol";
import { serve, type Serving } from "./server.ts";
import { agentSpec, hello } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// The hub for real: Bun.serve on a free port (port 0), tokens in a temp dir, a device over a
// real WebSocket and the MCP SDK's own client. Never the user's config dir, never a fixed port.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function start(opts: { mcpFullSchema?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-hub-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const tokens = new TokenStore(dir);
  const lines: string[] = [];
  const serving: Serving = serve({
    dev: true,
    port: 0,
    tokens,
    log: (l) => lines.push(l),
    version: "test",
    ...opts,
  });
  cleanups.push(() => serving.stop());
  const { token } = tokens.create("test", { grants: ["compose"] });
  return { serving, tokens, token, lines, url: serving.url };
}

/** A scripted device over a real WebSocket. */
class Device {
  messages: HubMessage[] = [];
  closed = false;
  private waiting: (() => void)[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.onmessage = (e) => {
      const r = parseHubMessage(String(e.data));
      if (!r.ok) throw new Error(`invalid hub message: ${r.error}`);
      this.messages.push(r.message);
      for (const fn of this.waiting.splice(0)) fn();
    };
    ws.onclose = () => {
      this.closed = true;
      for (const fn of this.waiting.splice(0)) fn();
    };
  }

  static async open(url: string, headers: Record<string, string> = {}): Promise<Device> {
    const ws = new WebSocket(url.replace(/^http/, "ws") + "/device", { headers } as never);
    const d = new Device(ws);
    cleanups.push(() => ws.close());
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("WebSocket refused"));
    });
    return d;
  }

  send(m: DeviceMessage) {
    this.ws.send(encode(m));
  }

  /** Wait until a message matches (looking at all received so far), or fail after `ms`. */
  async next<T extends HubMessage["t"]>(
    t: T,
    pred: (m: Extract<HubMessage, { t: T }>) => boolean = () => true,
    ms = 2000,
  ): Promise<Extract<HubMessage, { t: T }>> {
    const deadline = Date.now() + ms;
    for (;;) {
      const i = this.messages.findIndex(
        (m) => m.t === t && pred(m as Extract<HubMessage, { t: T }>),
      );
      if (i >= 0) return this.messages.splice(0, i + 1).at(-1) as Extract<HubMessage, { t: T }>;
      if (this.closed || Date.now() > deadline) throw new Error(`no ${t} within ${ms} ms`);
      await new Promise<void>((r) => {
        this.waiting.push(r);
        setTimeout(r, 50);
      });
    }
  }
}

async function mcp(url: string, token: string) {
  const client = new Client({ name: "e2e", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  cleanups.push(() => client.close());
  return client;
}

const textOf = (r: unknown) => ((r as CallToolResult).content[0] as { text: string }).text;

describe("hub end to end", () => {
  test("/health answers without a token", async () => {
    const { url } = start();
    const r = await fetch(`${url}/health`);
    expect(await r.json()).toMatchObject({ ok: true, devices: 0, widgets: 0 });
  });

  test("show: the device receives define and scene", async () => {
    const { url, token, lines } = start();
    const device = await Device.open(url);
    device.send(hello());
    await device.next("welcome");
    const client = await mcp(url, token);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual([
      "show",
      "update",
      "ask",
      "put_away",
      "bring_back",
      "show_agents",
      "list",
      "guide",
    ]);
    expect(tools.tools[0]!.description).toContain('guide {"topic": "widget"}');

    const r = await client.callTool({ name: "show", arguments: { widget: agentSpec() } });
    const id = /Shown as "([^"]+)"/.exec(textOf(r))![1]!;
    expect(await device.next("define")).toMatchObject({ id, status: "working" });
    expect((await device.next("scene")).scene.panes[0]).toMatchObject({ widget: id, size: "full" });

    const bad = await client.callTool({
      name: "show",
      arguments: { widget: { ...agentSpec(), schemaVersion: 1 } },
    });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toContain("Error at /schemaVersion");

    const up = await client.callTool({
      name: "update",
      arguments: {
        id,
        widget: {
          ...agentSpec(),
          elements: {
            ...agentSpec().elements,
            state: { type: "Headline", props: { text: "Running the tests" } },
          },
        },
      },
    });
    expect(up.isError).toBeFalsy();
    expect(await device.next("patch")).toMatchObject({
      id,
      set: { state: { text: "Running the tests" } },
    });

    // Alive (working): put away, it goes to the shelf and stays defined; brought back, it is on
    // screen again (ADR 0017).
    await client.callTool({ name: "put_away", arguments: { ids: [id] } });
    const hidden = (await device.next("scene")).scene;
    expect(hidden.panes).toEqual([]);
    expect(hidden.shelf).toBe(1);
    await client.callTool({ name: "bring_back", arguments: { id } });
    expect((await device.next("scene")).scene.panes.map((p) => p.widget)).toEqual([id]);
    expect(lines.some((l) => l.startsWith("device test-device (unsigned) connected"))).toBe(true);
    expect(lines).toContain("mcp show by token:test");
  });

  test("ask: a choose on the device resolves the tool call; no answer times out", async () => {
    const { url, token } = start();
    const device = await Device.open(url);
    device.send(hello());
    const client = await mcp(url, token);
    const pending = client.callTool({
      name: "ask",
      arguments: {
        question: "Push to main?",
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
        label: "openshrimp",
      },
    });
    const define = await device.next("define");
    expect(define.status).toBe("needs-you");
    const choice = define.elements.find((e) => e.type === "Choice")!;
    device.send({
      t: "event",
      n: 1,
      kind: "choose",
      widget: define.id,
      element: choice.key,
      value: "yes",
    });
    expect(await device.next("ack")).toEqual({ t: "ack", n: 1 });
    const r = await pending;
    expect(textOf(r)).toBe('The user chose "Yes" (value: yes).');
    expect(r.structuredContent).toEqual({ answer: "yes" });
    expect(await device.next("forget")).toEqual({ t: "forget", id: define.id });

    const timeout = await client.callTool({
      name: "ask",
      arguments: {
        question: "Deploy?",
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
        timeout_seconds: 1,
      },
    });
    expect(textOf(timeout)).toContain("No answer within 1 s");
  });

  test("reconnect: a new connection gets the full state again", async () => {
    const { url, token } = start();
    const client = await mcp(url, token);
    await client.callTool({ name: "show", arguments: { widget: agentSpec() } });
    const first = await Device.open(url);
    first.send(hello());
    await first.next("define");
    first.ws.close();
    const again = await Device.open(url);
    again.send(hello());
    await again.next("welcome");
    const define = await again.next("define");
    expect(define.elements.map((e) => e.key)).toEqual(["state", "name", "detail"]);
    expect((await again.next("scene")).scene.panes).toHaveLength(1);
  });

  test("agents API: appears, changes status, is dismissed", async () => {
    const { url, token } = start();
    const device = await Device.open(url);
    device.send(hello());
    await device.next("welcome");
    const put = (body: object) =>
      fetch(`${url}/api/agents/session-1`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const get = () =>
      fetch(`${url}/api/agents/session-1`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await get()).status).toBe(404);
    const r = await put({
      project: "openshrimp",
      state: "working",
      headline: "Fix the login redirect",
      detail: "Bash",
    });
    expect(await r.json()).toEqual({ widget: "agent-session-1" });
    expect(await device.next("define")).toMatchObject({ id: "agent-session-1", status: "working" });
    expect((await device.next("scene")).scene.panes[0]!.surface).toBe("grey");

    await put({
      project: "openshrimp",
      state: "needs-you",
      question: "Push to main?",
      choices: ["No", "Push"],
    });
    expect((await device.next("scene")).scene.panes[0]!.surface).toBe("orange");
    device.send({
      t: "event",
      kind: "choose",
      widget: "agent-session-1",
      element: "choice",
      value: "1",
    });
    let status: unknown;
    for (let i = 0; i < 500; i++) {
      status = await (await get()).json();
      if ((status as { answer?: unknown }).answer) break;
      await Bun.sleep(10);
    }
    expect(status).toEqual({
      widget: "agent-session-1",
      state: "needs-you",
      shown: true,
      answer: { value: "Push", label: "Push", choice: 1 },
    });
    await put({ project: "openshrimp", state: "done" });
    expect((await device.next("scene")).scene.panes[0]!.surface).toBe("white");
    // The shape from before #67 still works.
    expect((await put({ label: "openshrimp · main", state: "done" })).status).toBe(200);

    const bad = await put({ project: "x", state: "sleeping" });
    expect(bad.status).toBe(400);

    const del = await fetch(`${url}/api/agents/session-1`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(del.status).toBe(204);
    expect((await device.next("scene")).scene.panes).toEqual([]);
    const again = await fetch(`${url}/api/agents/session-1`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(again.status).toBe(204);
  });

  test("--mcp-full-schema: show carries the whole widget schema", async () => {
    const { url, token } = start({ mcpFullSchema: true });
    const client = await mcp(url, token);
    const show = (await client.listTools()).tools[0]!;
    expect(show.description).toContain("keep-order");
    expect(JSON.stringify(show.inputSchema).length).toBeGreaterThan(15000);
  });

  test("a watched token sees no tools, and a compose call is refused", async () => {
    const { url, tokens, serving, lines } = start();
    const { token } = tokens.create("watcher");
    const client = await mcp(url, token);
    expect((await client.listTools()).tools).toEqual([]);
    expect(client.getInstructions()).toContain("watched agent");
    const r = (await client.callTool({
      name: "show",
      arguments: { widget: agentSpec() },
    })) as CallToolResult;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("needs the compose grant");
    expect(textOf(r)).toContain("--role assistant");
    expect(serving.hub.ids()).toEqual([]);
    expect(lines).toContain("refused mcp show by token:watcher: no compose grant");
    // The agents API is the same for a watched token.
    const put = await fetch(`${url}/api/agents/w1`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ label: "x", state: "working" }),
    });
    expect(put.status).toBe(200);
    expect(serving.hub.get("agent-w1")?.owner).toBe("agents");
  });

  test("owners: widgets record their token; an assistant may change any of them", async () => {
    const { url, token, tokens, serving } = start();
    const client = await mcp(url, token);
    const shown = textOf(
      await client.callTool({ name: "show", arguments: { widget: agentSpec() } }),
    );
    const id = /"(w-[0-9a-f]+)"/.exec(shown)![1]!;
    expect(serving.hub.get(id)?.owner).toBe("token:test");
    const other = await mcp(url, tokens.create("other", { grants: ["compose"] }).token);
    const listed = JSON.parse(textOf(await other.callTool({ name: "list", arguments: {} })));
    expect(listed.widgets[0]).toMatchObject({ id, owner: "token:test", status: "working" });
    // Alive (working): put away, it goes to the shelf (ADR 0017).
    expect(textOf(await other.callTool({ name: "put_away", arguments: { ids: [id] } }))).toBe(
      `Hidden (alive, on the shelf; they run on): "${id}".`,
    );
  });

  test("auth: no token, a wrong token or a revoked one get 401", async () => {
    const { url, token, tokens, lines } = start();
    const call = (t?: string) =>
      fetch(`${url}/api/agents/x`, {
        method: "PUT",
        headers: t ? { Authorization: `Bearer ${t}` } : {},
        body: JSON.stringify({ label: "x", state: "working" }),
      });
    expect((await call()).status).toBe(401);
    expect((await call("osh_wrong")).status).toBe(401);
    expect((await call(token)).status).toBe(200);
    const mcpNoToken = await fetch(`${url}/mcp`, { method: "POST", body: "{}" });
    expect(mcpNoToken.status).toBe(401);
    expect(mcpNoToken.headers.get("www-authenticate")).toContain("Bearer");
    tokens.revoke("test");
    expect((await call(token)).status).toBe(401);
    await expect(mcp(url, "osh_wrong")).rejects.toThrow();
    expect(lines.filter((l) => l.startsWith("refused api"))).toHaveLength(3);
  });

  test("a web page from elsewhere can't reach the device socket or the API", async () => {
    const { url, token } = start();
    await expect(Device.open(url, { Origin: "https://evil.example" })).rejects.toThrow();
    const lab = await Device.open(url, { Origin: "http://localhost:7971" });
    lab.send(hello());
    await lab.next("welcome");
    const api = await fetch(`${url}/api/agents/x`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, Origin: "https://evil.example" },
      body: JSON.stringify({ label: "x", state: "working" }),
    });
    expect(api.status).toBe(403);
  });

  test("a request for another host name is refused (DNS rebinding)", async () => {
    const { serving } = start();
    const { connect } = await import("node:net");
    const status = await new Promise<string>((resolve, reject) => {
      let data = "";
      const socket = connect(serving.port, "127.0.0.1", () =>
        socket.write("GET /health HTTP/1.1\r\nHost: attacker.example\r\nConnection: close\r\n\r\n"),
      );
      socket.on("data", (c) => (data += c.toString()));
      socket.on("end", () => resolve(data.split("\r\n")[0]!));
      socket.on("error", reject);
    });
    expect(status).toContain("403");
  });
});
