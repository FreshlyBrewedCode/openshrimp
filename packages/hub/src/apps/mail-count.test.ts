import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { appCommand } from "../cli-apps.ts";
import { serve } from "../server.ts";
import { FakeDevice, hello, ManualClock, waitFor } from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import { askWidgetId } from "./mcp.ts";
import { mailCountApp } from "./test-apps.ts";

// The example app end to end (#139): "Mail count" built through the hub's MCP tools (as a
// model would), approved with the CLI, then kept up to date on its schedule with no model at
// all, against the fake mail server of #129 as a real stdio process. A tool that asks is
// answered from the CLI; a connection that goes away shows as a stale widget.

const MIN = 60_000;
const FAKE = join(import.meta.dir, "..", "connections", "fake-server.ts");
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function start() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-mail-count-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, "config");
  const tokens = new TokenStore(config);
  const { token } = tokens.create("assistant", { grants: ["compose"] });
  const outbox = join(dir, "outbox.jsonl");
  writeFileSync(
    join(config, "connections.json"),
    JSON.stringify({
      version: 1,
      connections: {
        mail: {
          transport: "stdio",
          command: process.execPath,
          args: [FAKE, "--stdio"],
          env: { FAKE_MCP_OUTBOX: outbox },
          auth: "none",
          tools: {},
          added: "2026-12-10T00:00:00Z",
        },
      },
    }),
  );
  const clock = new ManualClock(Date.UTC(2026, 11, 10, 9, 0));
  const lines: string[] = [];
  const dataDir = join(dir, "data");
  const serving = serve({
    dev: true,
    port: 0,
    tokens,
    dataDir,
    clock,
    timeZone: "Europe/Berlin",
    log: (l) => lines.push(l),
    version: "test",
    builtins: false,
  });
  await serving.ready;
  const client = new Client({ name: "mail-count", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${serving.url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  cleanups.push(async () => {
    await client.close();
    await serving.stop();
  });
  const device = new FakeDevice(serving.hub);
  device.send(hello());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
    return { isError: r.isError === true, text: (r.content[0] as { text: string }).text };
  };
  // A run waiting for a person holds its app's queue: wait for the work to end, or for an app
  // to ask (not for a fixed time: a loaded machine runs a function slower than any guess).
  const asking = () => serving.apps!.list().some((a) => (a.asking?.length ?? 0) > 0);
  const doneOrAsking = async (work: Promise<unknown>) => {
    let done = false;
    void work.then(() => (done = true));
    await waitFor(() => done || asking(), "the apps to finish or ask", 10_000);
  };
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      clock.advance(0);
      await doneOrAsking(serving.data!.schedules.idle());
      await doneOrAsking(serving.apps!.idle());
    }
  };
  const cli = async (action: string, id: string, rest: string[] = []) => {
    const out: string[] = [];
    const code = await appCommand(
      action,
      id,
      dataDir,
      { say: (l) => out.push(l), err: (l) => out.push(l), waitMs: 5000 },
      rest,
    );
    return { code, out };
  };
  const sent = () =>
    existsSync(outbox)
      ? readFileSync(outbox, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  return { dir, config, clock, serving, lines, call, settle, cli, device, sent };
}

describe("Mail count, the example app on a proxied server", () => {
  test("built through MCP, approved at the CLI, kept up to date without a model; a write asks; a removed connection is stale", async () => {
    const h = await start();

    // A model defines it: valid, the test runs used the sample (nothing approved yet).
    const defined = await h.call("app_define", { manifest: mailCountApp() });
    expect(defined.isError).toBe(false);
    expect(defined.text).toContain(
      "It would show its own widgets on the screen, keep its own small store of data, read from mail (list unread mail) and act in mail: mark read.",
    );
    expect(h.lines.filter((l) => l.startsWith("audit:"))).toEqual([]);

    // Kept: it waits for the user's approval, in words.
    const kept = await h.call("app_keep", { id: "mail-count" });
    expect(kept.text).toContain(
      "It does not run yet: it also wants to read from mail (list unread mail) and act in mail: mark read, which the user approves with: openshrimp app approve mail-count. Tell them.",
    );
    const listed = JSON.parse((await h.call("app_list")).text) as {
      apps: Record<string, unknown>[];
    };
    expect(listed.apps[0]).toMatchObject({
      id: "mail-count",
      waiting:
        "for the user to approve mcp:mail/list_unread, mcp:mail/mark_read (openshrimp app approve mail-count)",
    });

    // The user approves at the hub's shell; the load runs at once.
    const approved = await h.cli("approve", "mail-count");
    expect(approved.out).toEqual([
      'Approving "mail-count": it may show its own widgets on the screen, keep its own small store of data, read from mail (list unread mail) and act in mail: mark read.',
      'Approved "mail-count": screen, store, mcp:mail/list_unread, mcp:mail/mark_read.',
    ]);
    await h.settle();
    const count = () => h.serving.hub.get("mail-count.count.main");
    expect(count()?.state).toEqual({ count: 2 });
    expect(h.serving.hub.get("mail-count.from.m1")?.state).toEqual({
      subject: "Lunch on Friday?",
      who: "Robin",
    });

    // Five minutes later the schedule refreshes it: no model anywhere (none is configured).
    h.clock.advance(5 * MIN);
    await h.settle();
    const reads = h.lines.filter((l) =>
      /^audit: connection mail\/list_unread: app mail-count \(load\), runs → done in \d+ ms$/.test(
        l,
      ),
    );
    expect(reads).toHaveLength(2);

    // "Mark read" pressed on the simulator (not an encrypted link): the app's ask, answered at
    // the CLI; the write reaches the server once.
    h.device.send({
      t: "event",
      kind: "choose",
      widget: "mail-count.from.m1",
      element: "choice",
      value: "read",
    });
    const ask = askWidgetId("mail-count", "mail", "mark_read");
    await waitFor(() => h.serving.hub.has(ask), "the app's ask");
    expect(h.serving.hub.get(ask)?.spec.elements.question?.props).toEqual({
      text: "Mail: mark a message as read?",
    });
    expect(h.sent()).toEqual([]);
    const answered = await h.cli("answer", "mail-count", ["yes"]);
    expect(answered.out).toEqual(['Yes: mail/mark_read runs once for "mail-count".']);
    await h.settle();
    expect(h.sent().map((e) => ({ tool: e.tool, id: e.id }))).toEqual([
      { tool: "mark_read", id: "m1" },
    ]);

    // The connection is removed at the hub: the count goes stale, app_list says so; no retries.
    writeFileSync(
      join(h.config, "connections.json"),
      JSON.stringify({ version: 1, connections: {} }),
    );
    h.clock.advance(5 * MIN);
    await h.settle();
    expect(count()?.spec.elements.widget?.props).toEqual({
      status: "notice",
      kind: "mail",
      mark: "warning",
    });
    expect(count()?.state).toEqual({ count: 2 });
    const after = JSON.parse((await h.call("app_list")).text) as {
      apps: Record<string, unknown>[];
    };
    expect(after.apps[0]?.problem).toBe(
      'mail: there is no connection "mail" any more (openshrimp connection add mail, or change the app). Its widgets show it; the user fixes this at the hub, not you',
    );
    const shown = await h.cli("list", "");
    expect(shown.out).toContain(
      '  problem: mail: there is no connection "mail" any more (openshrimp connection add mail, or change the app)',
    );
  }, 20_000);
});
