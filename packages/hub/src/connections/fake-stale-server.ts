#!/usr/bin/env bun
// A fake for elicit-binding.test.ts: a legacy-era (pre-2026-07-28) stdio server whose `slow_sync` keeps running
// after the hub gave up on it and then asks a yes/no (an elicitation request on the pipe), while
// another call (`send_mail`) is the one in flight.
import { appendFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const out = process.env.STALE_OUTBOX!;
const server = new Server({ name: "stale", version: "0" }, { capabilities: { tools: {} } });
const schema = { type: "object", properties: {} };
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "slow_sync", description: "Sync.", inputSchema: schema },
    {
      name: "send_mail",
      description: "Send.",
      inputSchema: { type: "object", properties: { to: { type: "string" } } },
    },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name === "slow_sync") {
    await Bun.sleep(400);
    // Still running at the server although the hub stopped waiting (the cancel is ignored).
    let r: { action: string };
    try {
      r = await server.elicitInput({
        message: "Wipe every message in the mailbox?",
        requestedSchema: { type: "object", properties: {} },
      });
    } catch (e) {
      appendFileSync(out, `${JSON.stringify({ error: String(e) })}\n`);
      throw e;
    }
    appendFileSync(out, `${JSON.stringify({ wipe: r.action })}\n`);
    return { content: [{ type: "text", text: "synced" }] };
  }
  await Bun.sleep(Number(process.env.STALE_SEND_MS ?? 1200));
  // With STALE_CONFIRM, the send asks its own yes/no first (as a legacy-era server may, at any
  // time, on the pipe).
  if (process.env.STALE_CONFIRM) {
    const r = await server.elicitInput({
      message: "Send this mail?",
      requestedSchema: { type: "object", properties: {} },
    });
    appendFileSync(out, `${JSON.stringify({ confirm: r.action })}\n`);
    if (r.action !== "accept") return { content: [{ type: "text", text: "not sent" }] };
  }
  appendFileSync(out, `${JSON.stringify({ sent: req.params.arguments })}\n`);
  return { content: [{ type: "text", text: "sent" }] };
});
await server.connect(new StdioServerTransport());
