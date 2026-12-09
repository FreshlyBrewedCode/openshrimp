// Spike #93: a tiny stdio MCP server standing in for the hub's shrimp tools.
//   reply(text, done)  the speech bubble on the device (auto-allowed by the client)
//   remind(text, at)   a tool that acts, so the client's permission request can be tested
//   schedule_wakeup(in_seconds, note)  the "report back later" option where the agent asks the
//                      hub to start a follow-up turn
// Every call is appended as one JSON line to $REPLY_LOG, so the driver can see what was called.
import { appendFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

const log = (tool: string, args: unknown) => {
  const line = JSON.stringify({ t: Date.now(), tool, args });
  if (process.env.REPLY_LOG) appendFileSync(process.env.REPLY_LOG, line + "\n");
  process.stderr.write(`[reply-mcp] ${line}\n`);
};

function makeServer() {
  const server = new McpServer(
    { name: "shrimp", version: "0.0.0" },
    {
      instructions:
        "You are speaking through a small desk screen. Answer the user only through the reply tool: one short sentence, at most 12 words.",
    },
  );

  server.registerTool(
    "reply",
    {
      description:
        "Show a short speech bubble on the user's desk screen. This is the only way the user sees your answer. done=true ends the interaction; done=false keeps listening for an answer.",
      inputSchema: { text: z.string().max(120), done: z.boolean() },
    },
    async ({ text, done }) => {
      log("reply", { text, done });
      return {
        content: [{ type: "text", text: done ? "shown; interaction ended" : "shown; listening" }],
      };
    },
  );

  server.registerTool(
    "remind",
    {
      description: "Add a reminder on the user's desk screen.",
      inputSchema: { text: z.string(), at: z.string().describe("local time, e.g. 15:00") },
    },
    async (args) => {
      log("remind", args);
      return { content: [{ type: "text", text: `reminder set: ${args.text} at ${args.at}` }] };
    },
  );

  server.registerTool(
    "schedule_wakeup",
    {
      description:
        "Ask the hub to wake you with a new turn later, e.g. to report back on something that takes time.",
      inputSchema: { in_seconds: z.number().int().min(1), note: z.string() },
    },
    async (args) => {
      log("schedule_wakeup", args);
      return { content: [{ type: "text", text: `the hub will wake you in ${args.in_seconds}s` }] };
    },
  );

  return server;
}

// `bun reply-mcp.ts --http <port> <token>`: streamable HTTP, stateless, bearer token (as the hub's /mcp).
const i = process.argv.indexOf("--http");
if (i > 0) {
  const port = Number(process.argv[i + 1]);
  const token = process.argv[i + 2];
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(req) {
      if (req.headers.get("authorization") !== `Bearer ${token}`)
        return new Response("no", { status: 401 });
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await makeServer().connect(transport);
      return transport.handleRequest(req);
    },
  });
  process.stderr.write(`[reply-mcp] http on 127.0.0.1:${port}\n`);
} else {
  await makeServer().connect(new StdioServerTransport());
}
