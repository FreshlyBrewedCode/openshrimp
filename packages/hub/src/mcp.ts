import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { catalog, jsonSchemas, SCHEMA_VERSION } from "@openshrimp/schema";
import { z } from "zod";
import type { Hub } from "./hub.ts";

/** Claude Code shows the tools as `mcp__openshrimp__<tool>`. */
export const MCP_SERVER_NAME = "openshrimp";

/** Sent as the MCP `instructions`; the design rules ride on the `show` tool's description. */
export const MCP_INSTRUCTIONS = `OpenShrimp is a small square screen on the user's desk, read from arm's length. show a widget when there is something worth a glance (a timer, a result, progress); update it as it changes; ask when you need a quick two-way decision; dismiss it when it no longer matters. One widget per thing, few words. Anything long belongs in your answer, not on the screen.`;

export const ASK_DEFAULT_SECONDS = 120;
export const ASK_MAX_SECONDS = 600;

const WidgetIdArg = z.string().min(1).max(64).describe("The id `show` returned.");

const ShowArgs = z.object({ widget: z.unknown() });
const UpdateArgs = z.object({
  id: WidgetIdArg,
  widget: z.unknown().optional(),
  state: z.record(z.string(), z.unknown()).optional(),
});
const AskOption = z.strictObject({
  label: z.string().min(1).max(10).describe("Button text, up to 10 characters."),
  value: z.string().min(1).max(32).describe("What the tool returns when this is chosen."),
});
const AskArgs = z.strictObject({
  question: z
    .string()
    .min(1)
    .max(40)
    .describe('The question, up to 40 characters, e.g. "Push to main?".'),
  options: z.tuple([AskOption, AskOption]).describe("Exactly two options, e.g. No / Yes."),
  primary: z
    .union([z.literal(0), z.literal(1)])
    .optional()
    .describe("Which option is the filled one (default 1, the second)."),
  label: z
    .string()
    .min(1)
    .max(24)
    .optional()
    .describe("Who asks, e.g. the project name. Up to 24 characters."),
  timeout_seconds: z
    .number()
    .int()
    .min(1)
    .max(ASK_MAX_SECONDS)
    .optional()
    .describe(`How long to wait for the answer (default ${ASK_DEFAULT_SECONDS}).`),
});
const DismissArgs = z.object({ id: WidgetIdArg });

type Json = Record<string, unknown>;

/** The widget's JSON Schema from the catalog, without its own `$schema`/`$id`/`title`. */
function widgetSchema(): Json {
  const { $schema: _s, $id: _i, title: _t, ...rest } = jsonSchemas()["widget.schema.json"] as Json;
  return rest;
}

function argsSchema(schema: z.ZodType): Json {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: "input" }) as Json;
  return rest;
}

/** The tools as `tools/list` returns them. Few, with tight descriptions. */
export function toolList() {
  const widget = { ...widgetSchema(), description: "The widget spec (see the rules above)." };
  return [
    {
      name: "show",
      description: `Show a widget on the user's desk screen. Returns its id. If the widget breaks a rule, the error says what to change: fix it and call show again.\n\n${catalog.prompt()}`,
      inputSchema: {
        type: "object" as const,
        properties: { widget },
        required: ["widget"],
      },
    },
    {
      name: "update",
      description:
        "Change a widget shown earlier: pass a whole new `widget` spec, or only `state` values (top-level keys replace those in the widget's state; every `$state` binding reading them updates on the screen). Value changes reach the screen at most twice a second.",
      inputSchema: {
        type: "object" as const,
        properties: {
          id: { type: "string", description: "The id `show` returned." },
          widget,
          state: {
            type: "object",
            description: 'New values for the widget\'s state, e.g. {"cpu": 42}.',
            additionalProperties: true,
          },
        },
        required: ["id"],
      },
    },
    {
      name: "ask",
      description:
        "Ask the user a short question with two answers on the desk screen (orange: it needs them). Waits until they tap an answer and returns its value, or says it timed out (then the question is removed). Use it for quick decisions only; never for anything that needs reading or typing.",
      inputSchema: { ...argsSchema(AskArgs), type: "object" as const },
    },
    {
      name: "dismiss",
      description: "Remove a widget from the screen when it no longer matters.",
      inputSchema: { ...argsSchema(DismissArgs), type: "object" as const },
    },
  ];
}

const text = (t: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError: true } : {}),
});

function badArgs(error: z.ZodError): CallToolResult {
  return text(
    error.issues.map((i) => `Error at ${i.path.join(".") || "arguments"}: ${i.message}`).join("\n"),
    true,
  );
}

/** Run one tool call. `owner` names the token, `signal` ends a waiting ask. */
export async function callTool(
  hub: Hub,
  name: string,
  args: unknown,
  ctx: { owner: string; signal?: AbortSignal; log?: (line: string) => void },
): Promise<CallToolResult> {
  ctx.log?.(`mcp ${name} by ${ctx.owner}`);
  switch (name) {
    case "show": {
      const a = ShowArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      const r = hub.show(a.data.widget, { owner: ctx.owner });
      if (!r.ok) return text(`The widget was not shown.\n${r.error}`, true);
      return text(
        `Shown as "${r.id}". Pass this id to update or dismiss.${r.warnings ? `\n${r.warnings}` : ""}`,
      );
    }
    case "update": {
      const a = UpdateArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      if (a.data.widget === undefined && a.data.state === undefined)
        return text("Pass a new `widget`, new `state` values, or both.", true);
      const r = hub.update(a.data.id, { widget: a.data.widget, state: a.data.state });
      if (!r.ok) return text(`The widget was not changed.\n${r.error}`, true);
      return text(`Updated "${a.data.id}".${r.warnings ? `\n${r.warnings}` : ""}`);
    }
    case "ask": {
      const a = AskArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      const q = a.data;
      const children = ["question", "choice", ...(q.label ? ["name"] : []), "shrimp"];
      const spec = {
        schemaVersion: SCHEMA_VERSION,
        root: "widget",
        elements: {
          widget: { type: "Widget", props: { status: "needs-you" }, children },
          question: { type: "Value", props: { text: q.question } },
          choice: {
            type: "Choice",
            props: {
              options: q.options,
              ...(q.primary !== undefined ? { primary: q.primary } : {}),
            },
          },
          ...(q.label ? { name: { type: "Label", props: { text: q.label } } } : {}),
          shrimp: { type: "Shrimp", props: { state: "asks" } },
        },
      };
      const shown = hub.show(spec, { owner: ctx.owner });
      if (!shown.ok) return text(`The question was not shown.\n${shown.error}`, true);
      const seconds = q.timeout_seconds ?? ASK_DEFAULT_SECONDS;
      const outcome = await hub.waitForChoice(shown.id, seconds * 1000, ctx.signal);
      hub.dismiss(shown.id);
      switch (outcome.kind) {
        case "chosen":
          return {
            ...text(`The user chose "${outcome.label}" (value: ${outcome.value}).`),
            structuredContent: { answer: outcome.value },
          };
        case "timeout":
          return text(`No answer within ${seconds} s; the question was removed from the screen.`);
        case "dismissed":
          return text("The question was dismissed before anyone answered.");
        case "aborted":
          return text("The question was withdrawn.");
      }
      break;
    }
    case "dismiss": {
      const a = DismissArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      return hub.dismiss(a.data.id)
        ? text(`Dismissed "${a.data.id}".`)
        : text(`No widget "${a.data.id}" is on the screen (already dismissed?).`);
    }
  }
  return text(`Unknown tool "${name}". The tools are show, update, ask and dismiss.`, true);
}

/**
 * Answer one MCP request: streamable HTTP in its stateless form (every POST is one JSON-RPC
 * message or batch and gets one JSON answer; no sessions, no server-sent stream). A fresh SDK
 * server per request. The caller has authenticated the request already.
 */
export async function handleMcp(
  hub: Hub,
  request: Request,
  ctx: { owner: string; log?: (line: string) => void },
): Promise<Response> {
  if (request.method !== "POST")
    return Response.json(
      {
        jsonrpc: "2.0",
        error: { code: -32000, message: "method not allowed: this server is stateless, POST only" },
        id: null,
      },
      { status: 405, headers: { Allow: "POST" } },
    );
  const server = new Server(
    { name: MCP_SERVER_NAME, version: hub.version },
    { capabilities: { tools: { listChanged: false } }, instructions: MCP_INSTRUCTIONS },
  );
  const tools = toolList();
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, (req, extra) =>
    callTool(hub, req.params.name, req.params.arguments ?? {}, {
      ...ctx,
      signal: AbortSignal.any([extra.signal, request.signal]),
    }),
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    void server.close().catch(() => {});
  }
}
