import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { catalog, jsonSchemas, SCHEMA_VERSION } from "@openshrimp/schema";
import { z } from "zod";
import { compile } from "./compile.ts";
import type { Actor, Hub, Snapshot } from "./hub.ts";
import { APPS_INSTRUCTIONS, type AppTools } from "./mcp-apps.ts";

/** Claude Code shows the tools as `mcp__openshrimp__<tool>`. */
export const MCP_SERVER_NAME = "openshrimp";

/**
 * Sent as the MCP `instructions` to a token with the compose grant: they make any MCP client the
 * shrimp assistant (ADR 0006). The design rules ride on the `show` tool's description, the app
 * format on `app_guide`'s answer.
 */
export const MCP_INSTRUCTIONS = `You are the shrimp assistant: OpenShrimp is a small square screen on the user's desk, read from arm's length, and you look after it. Compose it sparingly: show a widget only for something worth a glance (a timer, a result, progress), one widget per thing, few words; update it as it changes, ask for a quick two-way decision, dismiss it when it no longer matters. Anything long belongs in your answer. Before you change or dismiss a widget you did not show, read the screen with list.`;

/** The instructions for a compose token: with the apps part when the hub runs apps. */
export function instructions(apps: boolean): string {
  return apps ? `${MCP_INSTRUCTIONS} ${APPS_INSTRUCTIONS}` : MCP_INSTRUCTIONS;
}

/** The instructions for a token without the compose grant (a watched agent). */
export const WATCHED_INSTRUCTIONS = `OpenShrimp is a small square screen on the user's desk. This connection is a watched agent: its status reaches the screen through the OpenShrimp hooks, and it has no tools here. Composing the screen needs a token with the compose grant (openshrimp token create --role assistant, or openshrimp connect claude-code --role assistant).`;

/** The screen tools. Every tool needs the compose grant (these and the app tools, mcp-apps.ts). */
export const COMPOSE_TOOLS = ["show", "update", "ask", "dismiss", "list"] as const;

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
const ListArgs = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe("A widget's id: returns that widget's whole spec and state instead (to update it)."),
});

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

/** The tools as `tools/list` returns them for a caller with or without the compose grant. */
export function toolList(compose = true, apps?: AppTools | null) {
  if (!compose) return [];
  return [...composeTools(), ...(apps?.tools(COMPOSE_TOOLS) ?? [])];
}

/** The compose tools. Few, with tight descriptions. */
function composeTools() {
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
          // Not the widget schema again: it is `show`'s (thousands of tokens in every session),
          // and the hub checks the spec all the same.
          widget: {
            type: "object",
            description:
              "A whole new widget spec, as for show (list with the id returns the current one).",
          },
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
    {
      name: "list",
      description:
        "Read the screen: every live widget (id, owner, status, its elements as shown) and the scene (layout, panes with size class and surface; `waiting`: live widgets not on screen now). Owners: token:<name> (an MCP client; yours is your own), agents (agent status), app:<id>, hub. Pass an id for one widget's whole spec and state.",
      inputSchema: { ...argsSchema(ListArgs), type: "object" as const },
    },
  ];
}

/** An element as the `list` tool shows it: its key, type and resolved props. */
type ListedElement = { key: string; type: string } & Record<string, unknown>;

/**
 * The `list` answer: small, for a model's context. Elements are compiled for a device that has
 * every element (state bindings resolved, keep-order); time values stay directives.
 */
export function listing(snap: Snapshot) {
  const { scene } = snap;
  const shown = new Set([...scene.panes.map((p) => p.widget), scene.peek?.widget]);
  return {
    scene: {
      layout: scene.layout,
      ...(scene.direction ? { direction: scene.direction } : {}),
      panes: scene.panes.map((p) => ({
        widget: p.widget,
        size: p.size,
        surface: p.surface,
        ...(p.open ? { open: true } : {}),
      })),
      ...(scene.peek
        ? {
            peek: {
              widget: scene.peek.widget,
              size: scene.peek.size,
              surface: scene.peek.surface,
            },
          }
        : {}),
      waiting: snap.widgets.filter((w) => !shown.has(w.id)).map((w) => w.id),
    },
    widgets: snap.widgets.map((w) => {
      const c = compile(w.spec, w.state);
      return {
        id: w.id,
        owner: w.owner,
        status: c.status,
        ...(w.quiet ? { quiet: true } : {}),
        ...(c.surface ? { surface: c.surface } : {}),
        elements: c.elements.map((e): ListedElement => ({
          key: e.key,
          type: e.type,
          ...(e.props as object),
        })),
      };
    }),
  };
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

/** Who calls: the token's owner string (`token:<name>`) and its grants. */
export interface McpContext extends Actor {
  signal?: AbortSignal;
  log?: (line: string) => void;
  /** The app tools, when the hub runs apps (a data dir). */
  apps?: AppTools | null;
}

/** Run one tool call. `signal` ends a waiting ask. */
export async function callTool(
  hub: Hub,
  name: string,
  args: unknown,
  ctx: McpContext,
): Promise<CallToolResult> {
  const by: Actor = { owner: ctx.owner, compose: ctx.compose };
  if (!ctx.compose) {
    ctx.log?.(`refused mcp ${name} by ${ctx.owner}: no compose grant`);
    return text(
      `"${name}" needs the compose grant, and this token is watched (it reports status only). A token with the grant: openshrimp token create --role assistant (or openshrimp connect claude-code --role assistant).`,
      true,
    );
  }
  ctx.log?.(`mcp ${name} by ${ctx.owner}`);
  switch (name) {
    case "show": {
      const a = ShowArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      const r = hub.show(a.data.widget, by);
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
      const r = hub.update(a.data.id, { widget: a.data.widget, state: a.data.state }, by);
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
      const shown = hub.show(spec, by);
      if (!shown.ok) return text(`The question was not shown.\n${shown.error}`, true);
      const seconds = q.timeout_seconds ?? ASK_DEFAULT_SECONDS;
      const outcome = await hub.waitForChoice(shown.id, seconds * 1000, ctx.signal);
      hub.dismiss(shown.id, by);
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
      const r = hub.dismiss(a.data.id, by);
      if (r.ok) return text(`Dismissed "${a.data.id}".`);
      // Already gone is not an error for the caller: the screen is as it wanted.
      return hub.has(a.data.id) ? text(r.error, true) : text(r.error);
    }
    case "list": {
      const a = ListArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      if (a.data.id !== undefined) {
        const w = hub.get(a.data.id);
        if (!w) return text(`No widget "${a.data.id}" is live.`, true);
        const one = {
          id: a.data.id,
          owner: w.owner,
          widget: { ...w.spec, ...(Object.keys(w.state).length ? { state: w.state } : {}) },
        };
        return text(JSON.stringify(one));
      }
      return text(JSON.stringify(listing(hub.snapshot())));
    }
  }
  if (ctx.apps) {
    const r = await ctx.apps.call(name, args, { owner: ctx.owner, reserved: COMPOSE_TOOLS });
    if (r) return r;
  }
  return text(
    `Unknown tool "${name}". The tools are ${toolList(true, ctx.apps)
      .map((t) => t.name)
      .join(", ")}.`,
    true,
  );
}

/**
 * Answer one MCP request: streamable HTTP in its stateless form (every POST is one JSON-RPC
 * message or batch and gets one JSON answer; no sessions, no server-sent stream). A fresh SDK
 * server per request. The caller has authenticated the request already.
 */
export async function handleMcp(
  hub: Hub,
  request: Request,
  ctx: Omit<McpContext, "signal">,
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
    {
      capabilities: { tools: { listChanged: false } },
      instructions: ctx.compose ? instructions(Boolean(ctx.apps)) : WATCHED_INSTRUCTIONS,
    },
  );
  const tools = toolList(ctx.compose, ctx.apps);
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
