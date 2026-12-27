import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import {
  catalog,
  jsonSchemas,
  KINDS,
  SCHEMA_VERSION,
  widgetBrief,
  widgetGuide,
} from "@openshrimp/schema";
import { z } from "zod";
import { LIVE_PAGE_GUIDE, LIVE_PAGE_TOOL } from "./mcp-live-page.ts";
import { InboxError, type PageInbox } from "./pages.ts";
import { compile } from "./compile.ts";
import type { Actor, Hub, PutAwayResult, Snapshot } from "./hub.ts";
import { APP_GUIDE } from "./apps/guide.ts";
import { HOME_APP_REFUSED } from "./apps/runtime.ts";
import { APPS_INSTRUCTIONS, type AppTools } from "./mcp-apps.ts";
import { CONNECTION_TOOLS } from "./connections/proxy.ts";
import { QUESTION_LIMIT, REPLY_AIM, REPLY_LIMIT } from "./talk.ts";

/** Claude Code shows the tools as `mcp__openshrimp__<tool>`. */
export const MCP_SERVER_NAME = "openshrimp";

/**
 * Sent as the MCP `instructions` to a token with the compose grant: they make any MCP client the
 * shrimp assistant (ADR 0006). The widget format rides on `show`'s description in brief and on
 * `guide`'s answer in full, the app format on `guide`'s answer.
 */
export const MCP_INSTRUCTIONS = `You are the shrimp assistant: OpenShrimp is a small square screen on the user's desk, read from arm's length, and you look after it. Compose it sparingly: show a widget only for something worth a glance (a timer, a result, progress), one widget per thing, few words; update it as it changes, ask for a quick two-way decision, put it away when it no longer matters. Anything long belongs in your answer. Before you change or put away a widget you did not show, read the screen with list; put away only what you showed, unless the user asks.`;

/** The instructions for a compose token: with the apps part when the hub runs apps. */
export function instructions(apps: boolean): string {
  return apps ? `${MCP_INSTRUCTIONS} ${APPS_INSTRUCTIONS}` : MCP_INSTRUCTIONS;
}

/**
 * The MCP instructions for the hub's own brain: only the apps part. Its persona and how to
 * answer are its session's own instructions (brain/instructions.md); every token counts.
 */
export function brainInstructions(apps: boolean): string {
  return apps ? APPS_INSTRUCTIONS : "";
}

/** The instructions for a token without the compose grant (a watched agent). */
export const WATCHED_INSTRUCTIONS = `OpenShrimp is a small square screen on the user's desk. This connection is a watched agent: its status reaches the screen through the OpenShrimp hooks, and it has no tools here. Composing the screen needs a token with the compose grant (openshrimp token create --role assistant, or openshrimp connect claude-code --role assistant).`;

/** The screen tools. Every tool needs the compose grant (these and the app tools, mcp-apps.ts). */
export const COMPOSE_TOOLS = [
  "show",
  "update",
  "ask",
  "put_away",
  "bring_back",
  "show_agents",
  "list",
  "guide",
] as const;
/**
 * Names no app action may take: the screen tools, `dismiss` (the old name of `put_away`, still
 * answered for clients holding an older tool list) and the connections' (connections/proxy.ts).
 */
const RESERVED = [...COMPOSE_TOOLS, "dismiss", ...CONNECTION_TOOLS] as const;

/**
 * The manuals `guide` returns, by topic. They cost nothing until a model asks; the tool list
 * carries only `show`'s brief (ADR 0006: the playtest found `show` heavy in every session).
 */
export const GUIDE_TOPICS = {
  widget: widgetGuide,
  app: () => APP_GUIDE,
  page: () => {
    const guide = readFileSync(new URL("../../schema/pages.md", import.meta.url), "utf8");
    return `Use send_page only when the user asks for a phone page. Pass {requestId, page, series?}. The examples below show the page field alone.
Give each delivery a fresh requestId (e.g. a UUID). Omit series unless replacing your preceding unkept edition. Both keys take 1–64 ASCII letters, digits, dots, underscores or dashes, starting with a letter or digit.
Retry only the same delivery with the same requestId, page and series. Never replay a stale call automatically. Seven days after removal its ID is forgotten and a replay can replace a newer edition.
Confirm delivery only on success. A duplicate means it was already sent. Keep report contents and links out of your reply.

${guide.split("## Checking a page")[0]!.trim()}`;
  },
} as const;

/** Appended to a widget's errors until the caller has read the widget guide (for an hour). */
export const GUIDE_POINTER =
  'The whole catalog with every limit and examples: guide {"topic": "widget"}.';
const GUIDE_READ_MS = 3600_000;
/** When each token last read the widget guide, per hub (a stateless server has no sessions). */
const guideReads = new WeakMap<Hub, Map<string, number>>();

function readGuideRecently(hub: Hub, owner: string): boolean {
  const at = guideReads.get(hub)?.get(owner);
  return at !== undefined && Date.now() - at < GUIDE_READ_MS;
}

function noteGuideRead(hub: Hub, owner: string) {
  let reads = guideReads.get(hub);
  if (!reads) guideReads.set(hub, (reads = new Map()));
  reads.set(owner, Date.now());
  if (reads.size > 100) reads.delete(reads.keys().next().value!);
}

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
  label: z.string().min(1).max(10).describe("Button text."),
  value: z.string().min(1).max(32).describe("Returned when chosen."),
});
const AskArgs = z.strictObject({
  question: z.string().min(1).max(40).describe('E.g. "Push to main?".'),
  // An array of two rather than a tuple: a tuple spells the option out twice in JSON Schema.
  options: z.array(AskOption).length(2).describe("Two options, e.g. No / Yes."),
  primary: z
    .union([z.literal(0), z.literal(1)], {
      error:
        "primary is 0 or 1: the index of the option to emphasise (the filled one), not its label or value. Default 1.",
    })
    .optional()
    .describe("0 or 1: the index of the option to emphasise (the filled one). Default 1."),
  label: z.string().min(1).max(24).optional().describe("Who asks, e.g. the project."),
  timeout_seconds: z
    .number()
    .int()
    .min(1)
    .max(ASK_MAX_SECONDS)
    .optional()
    .describe(`Default ${ASK_DEFAULT_SECONDS}.`),
});
const DismissArgs = z.object({ id: WidgetIdArg });
const PutAwayArgs = z
  .strictObject({
    ids: z.array(z.string()).min(1).max(32).optional(),
    all: z.literal(true).optional(),
    only: z.enum(["finished", "alive"]).optional(),
    kind: z.enum(KINDS).optional(),
  })
  .refine((a) => (a.ids !== undefined) !== (a.all === true), "give ids, or all: true")
  .refine(
    (a) => a.all === true || (a.only === undefined && a.kind === undefined),
    "only and kind narrow all: true",
  );
const BringBackArgs = z.strictObject({ id: z.string() });
/** `show_agents` (#307): a live view of the agents by filter, kept current by the hub. */
const ShowAgentsArgs = z.strictObject({
  project: z.string().max(200).optional(),
  parent: z.string().max(57).optional(),
  source: z.string().max(40).optional(),
});
const GuideArgs = z.strictObject({ topic: z.enum(["widget", "app", "page"]) });
const ListArgs = z.strictObject({
  id: z.string().min(1).max(64).optional().describe("One widget's whole spec and state instead."),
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

export interface ToolListOptions {
  /**
   * `show` with the whole widget JSON Schema and design prompt up front (about 7,400 tokens),
   * for clients that want it; off by default (`serve --mcp-full-schema`).
   */
  fullSchema?: boolean;
  /** The caller is the hub's own brain: `reply` and `say` (the speech bubble) come first. */
  talk?: boolean;
  /** A verified sender and an inbox are available. */
  pages?: boolean;
  /** Only when the server supplied the built-in assistant's live page capability. */
  livePage?: boolean;
  /** The brain's tools for the connections (connections/proxy.ts), after the hub's. */
  connections?: BrainConnections | null;
}

/** The connections' tools for the hub's own brain (connections/proxy.ts `Connections`). */
export interface BrainConnections {
  brainTools(): { name: string; description: string; inputSchema: Record<string, unknown> }[];
  handle(name: string, args: unknown, signal?: AbortSignal): Promise<CallToolResult | null>;
}

const BUBBLE_SCHEMA = {
  type: "object" as const,
  properties: {
    text: { type: "string", maxLength: REPLY_LIMIT },
    done: { type: "boolean" },
  },
  required: ["text", "done"],
};

/** `reply`: the hub's own brain answers in the speech bubble (talk.ts). Only its token sees it. */
export const REPLY_TOOL = {
  name: "reply",
  description: `Answer the user in the speech bubble on their desk screen: a few words, aim for ${REPLY_AIM} characters or fewer (one bubble); at most ${REPLY_LIMIT} (longer is refused). No pleasantries or offers, and never repeat what the user asked. When the result goes on the screen or the work takes a moment, reply first (done true) and do the work after; never repeat what a widget shows. Before the work "On it." is enough; "Done." only after the tools succeeded. If the work then fails, tell the user with say. done true ends the conversation (the bubble closes by itself, or the user closes it; you keep working); false waits for the user's next sentence: only when you need their answer, and then at most ${QUESTION_LIMIT} characters. When a widget you showed is the whole answer, reply with empty text and done true: the shrimp nods.`,
  inputSchema: BUBBLE_SCHEMA,
};

/**
 * `say`: the hub's own brain speaks up by itself, later (talk.ts): it opens the bubble from
 * idle. Only its token sees it.
 */
export const SAY_TOOL = {
  name: "say",
  description: `Open the speech bubble by yourself, when no conversation is open (e.g. to report back on something you promised): a few words, aim for ${REPLY_AIM} characters or fewer, at most ${REPLY_LIMIT}. Use it only when the user needs a direct word from you; otherwise a widget may suffice. done as for reply. In a conversation it is the same as reply; while the user talks with you about something else, it waits its turn.`,
  inputSchema: BUBBLE_SCHEMA,
};

/** As with show, keep the full format in guide until someone asks for a page. */
const SEND_PAGE_TOOL = {
  name: "send_page",
  description:
    'Send a report to the user’s phone inbox only on request. Read guide {"topic":"page"} first. Fresh requestId per delivery, reuse only for an identical retry. Optional series replaces its last edition unless kept. Confirm only on success.',
  inputSchema: {
    type: "object" as const,
    properties: {
      requestId: { type: "string" },
      series: { type: "string" },
      page: { type: "object" },
    },
    required: ["requestId", "page"],
    additionalProperties: false,
  },
};

/** The tools as `tools/list` returns them for a caller with or without the compose grant. */
export function toolList(compose = true, apps?: AppTools | null, opts: ToolListOptions = {}) {
  if (!compose) return [];
  return [
    ...(opts.talk ? [REPLY_TOOL, SAY_TOOL] : []),
    ...composeTools(Boolean(apps), opts),
    ...(opts.pages ? [SEND_PAGE_TOOL] : []),
    ...(opts.livePage ? [LIVE_PAGE_TOOL] : []),
    ...(apps?.tools(RESERVED, opts.talk) ?? []),
    ...(opts.talk ? (opts.connections?.brainTools() ?? []) : []),
  ];
}

const SHOW_INTRO =
  "Show a widget on the user's desk screen; returns its id. Errors say what to change: fix and show again. Hidden (see list)? Use bring_back, not show.";

/**
 * `show`: by default a loosely typed `widget` and a brief generated from the catalog (the format
 * by example, the main rules, every element's props); `guide` has the rest. The hub validates
 * the widget either way, and its errors say what to change.
 */
function showTool(opts: ToolListOptions) {
  if (opts.fullSchema)
    return {
      name: "show",
      description: `${SHOW_INTRO}\n\n${catalog.prompt()}`,
      inputSchema: {
        type: "object" as const,
        properties: {
          widget: { ...widgetSchema(), description: "The widget spec (see the rules above)." },
        },
        required: ["widget"],
      },
    };
  return {
    name: "show",
    description: `${SHOW_INTRO} Before your first widget, read guide {"topic": "widget"}: all limits, time values, examples.\n\n${widgetBrief()}`,
    inputSchema: {
      type: "object" as const,
      properties: { widget: { type: "object", description: "The widget, as above." } },
      required: ["widget"],
    },
  };
}

/** The compose tools. Few, with tight descriptions. */
function composeTools(apps: boolean, opts: ToolListOptions) {
  const topics = apps ? ["widget", "app"] : ["widget"];
  if (opts.pages) topics.push("page");
  return [
    showTool(opts),
    {
      name: "update",
      description:
        "Change a widget shown earlier: a whole new `widget`, or only `state` values (top-level keys replace those in its state; every `$state` binding reading them updates). The screen takes changes at most twice a second.",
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
      name: "put_away",
      description:
        "Clear widgets off the screen (clear, hide, get rid of). Finished (notice): dismissed. Alive: hidden on the shelf, runs on, back when it wants the user. Questions stay unless you name your own. Never stops a job. ids, or all: true narrowed by only and kind.",
      inputSchema: { ...argsSchema(PutAwayArgs), type: "object" as const },
    },
    {
      name: "bring_back",
      description: "Bring a widget back from the shelf, full screen.",
      inputSchema: { ...argsSchema(BringBackArgs), type: "object" as const },
    },
    {
      name: "show_agents",
      description:
        "A live grid of agents (coding sessions) the hub keeps current: a project's, a session's subagents (parent: its id) or a source's. Put away like any widget.",
      // Plain strings: the hub checks them (ShowAgentsArgs); every byte is in every session.
      inputSchema: {
        type: "object" as const,
        properties: {
          project: { type: "string" },
          parent: { type: "string" },
          source: { type: "string" },
        },
      },
    },
    {
      name: "list",
      description:
        "Read the screen: every live widget (id, owner, status, where: screen, shelf or waiting (no room), its elements as shown) and the scene (layout, panes with size and surface). Owners: token:<name> (an MCP client; yours is your own), agents, app:<id>, hub.",
      inputSchema: { ...argsSchema(ListArgs), type: "object" as const },
    },
    {
      name: "guide",
      description: `A manual: widget (the format, every element with its limits, time values, examples)${apps ? " or app (how to build an app; before app_define)" : ""}${opts.pages ? " or page (send_page)" : ""}.`,
      inputSchema: {
        type: "object" as const,
        properties: { topic: { type: "string", enum: topics } },
        required: ["topic"],
      },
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
      waiting: snap.widgets.filter((w) => w.where === "waiting").map((w) => w.id),
      shelf: snap.widgets.filter((w) => w.where === "shelf").map((w) => w.id),
    },
    widgets: snap.widgets.map((w) => {
      const c = compile(w.spec, w.state);
      return {
        id: w.id,
        owner: w.owner,
        where: w.where,
        status: c.status,
        ...(w.quiet ? { quiet: true } : {}),
        ...(c.surface ? { surface: c.surface } : {}),
        ...(c.kind ? { kind: c.kind } : {}),
        ...(c.mark ? { mark: c.mark } : {}),
        elements: c.elements.map((e): ListedElement => ({
          key: e.key,
          type: e.type,
          ...(e.props as object),
        })),
      };
    }),
  };
}

/** `put_away`'s answer: what happened to each widget, in a line per group. */
function putAwayAnswer(r: PutAwayResult): CallToolResult {
  const q = (ids: string[]) => ids.map((id) => `"${id}"`).join(", ");
  const lines = [
    r.dismissed.length ? `Dismissed (finished, gone): ${q(r.dismissed)}.` : "",
    r.withdrawn.length ? `Withdrawn (your open questions, unanswered): ${q(r.withdrawn)}.` : "",
    r.hidden.length ? `Hidden (alive, on the shelf; they run on): ${q(r.hidden)}.` : "",
    r.spared.length ? `Spared (open questions wait for an answer): ${q(r.spared)}.` : "",
    // Already gone is not an error for the caller: the screen is as it wanted.
    r.missing.length ? `Not live (already gone?): ${q(r.missing)}.` : "",
    ...r.refused.map((x) => x.error),
  ].filter(Boolean);
  const done =
    r.dismissed.length + r.withdrawn.length + r.hidden.length + r.spared.length + r.missing.length;
  return text(
    lines.length ? lines.join("\n") : "Nothing to put away.",
    !done && r.refused.length > 0,
  );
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
  /** Write only. The server binds the verified identity before dispatch. */
  sendPage?: (args: unknown) => ReturnType<PageInbox["deliver"]>;
  /** Bound only by the server after checking the brain's bearer token. */
  livePage?: (args: unknown) => CallToolResult;
  /** `show` with the whole widget schema up front (ToolListOptions). */
  fullSchema?: boolean;
  /**
   * The caller is the hub's own brain: it gets `reply`, and every call it makes is shown to the
   * talk flow with its result (the brain log).
   */
  talk?: {
    reply(text: unknown, done: unknown): CallToolResult;
    say(text: unknown, done: unknown): CallToolResult;
    observe(tool: string, args: unknown, result: CallToolResult): void;
  } | null;
  /** The connections' tools: the hub's own brain only (with `talk`). */
  connections?: BrainConnections | null;
  /** The reported agents, for `show_agents` (agents.ts `showView`, #307). */
  agents?: {
    showView(where: {
      project?: string;
      parent?: string;
      source?: string;
    }): { ok: true; id: string; agents: number; replaced?: string } | { ok: false; error: string };
  } | null;
}

/** A widget's errors, with the pointer to the guide for a caller that has not read it. */
function widgetErrors(hub: Hub, owner: string, head: string, error: string): CallToolResult {
  const pointer = readGuideRecently(hub, owner) ? "" : `\n${GUIDE_POINTER}`;
  return text(`${head}\n${error}${pointer}`, true);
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
  if ((name === "reply" || name === "say") && ctx.talk) {
    const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    return name === "reply" ? ctx.talk.reply(a.text, a.done) : ctx.talk.say(a.text, a.done);
  }
  switch (name) {
    case "live_page":
      return ctx.livePage ? ctx.livePage(args) : text("Tool unavailable.", true);
    case "send_page": {
      if (!ctx.sendPage) return text("This hub has no page inbox.", true);
      try {
        const receipt = ctx.sendPage(args);
        return {
          ...text(
            receipt.duplicate
              ? "Already delivered. No new page sent."
              : "Delivered to Sent to you.",
          ),
          structuredContent: receipt,
        };
      } catch (e) {
        return text(
          e instanceof InboxError ? e.message : "Could not confirm delivery. Check the hub.",
          true,
        );
      }
    }
    case "show": {
      const a = ShowArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      const r = hub.show(a.data.widget, by);
      if (!r.ok) return widgetErrors(hub, ctx.owner, "The widget was not shown.", r.error);
      return text(
        `Shown as "${r.id}". Pass this id to update, put_away or bring_back.${r.warnings ? `\n${r.warnings}` : ""}`,
      );
    }
    case "update": {
      const a = UpdateArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      if (a.data.widget === undefined && a.data.state === undefined)
        return text("Pass a new `widget`, new `state` values, or both.", true);
      // Rewriting such an app's card would choose what the person's press does to a light.
      const app = /^app:(.+)$/.exec(hub.get(a.data.id)?.owner ?? "")?.[1];
      if (app && !ctx.talk && ctx.apps?.apps.usesHome(app)) return text(HOME_APP_REFUSED, true);
      const r = hub.update(a.data.id, { widget: a.data.widget, state: a.data.state }, by);
      if (!r.ok) return widgetErrors(hub, ctx.owner, "The widget was not changed.", r.error);
      return text(`Updated "${a.data.id}".${r.warnings ? `\n${r.warnings}` : ""}`);
    }
    case "ask": {
      const a = AskArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      const q = a.data;
      const children = ["question", "choice", ...(q.label ? ["name"] : [])];
      const spec = {
        schemaVersion: SCHEMA_VERSION,
        root: "widget",
        elements: {
          widget: {
            type: "Widget",
            props: { status: "needs-you", kind: "agent", since: "now" },
            children,
          },
          question: { type: "Headline", props: { text: q.question } },
          choice: {
            type: "Choice",
            props: {
              options: q.options,
              ...(q.primary !== undefined ? { primary: q.primary } : {}),
            },
          },
          ...(q.label ? { name: { type: "Label", props: { text: q.label } } } : {}),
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
      // The old name of put_away (a client holding an older tool list): one widget, put away.
      const a = DismissArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      return putAwayAnswer(hub.putAway([a.data.id], by, { named: true }));
    }
    case "put_away": {
      const a = PutAwayArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      const { ids, only, kind } = a.data;
      // A sweep (all) goes by the hub's own rules (`sweep`), the same as the tile "Clear".
      const chosen = ids ?? hub.sweep({ only, kind }, by);
      return putAwayAnswer(hub.putAway(chosen, by, { named: ids !== undefined }));
    }
    case "show_agents": {
      const a = ShowAgentsArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      if (!ctx.agents) return text("This hub reports no agents.", true);
      const r = ctx.agents.showView(a.data);
      if (!r.ok) return text(r.error, true);
      const replaced = r.replaced ? ` It replaced the oldest view (${r.replaced}).` : "";
      // A session's subagents while none works: the view shows the session until one starts.
      const what = r.agents
        ? `${r.agents} ${r.agents === 1 ? "agent" : "agents"}`
        : "the session (no subagent at work now)";
      return text(`Showing ${what} as "${r.id}"; the hub keeps it current.${replaced}`);
    }
    case "bring_back": {
      const a = BringBackArgs.safeParse(args);
      if (!a.success) return badArgs(a.error);
      const r = hub.bringBack(a.data.id, by);
      if (!r.ok) return text(r.error, true);
      if (r.now === "waiting")
        return text(
          `"${a.data.id}" waits for room: the screen holds only questions and news, which keep their place.`,
        );
      return text(
        r.was === "screen"
          ? `"${a.data.id}" was on screen; it is full screen now.`
          : `Brought "${a.data.id}" back, full screen.`,
      );
    }
    case "guide":
    case "app_guide": {
      // app_guide: the old name of the app topic, for clients holding an older tool list.
      const a = GuideArgs.safeParse(name === "app_guide" ? { topic: "app" } : args);
      if (!a.success) return text("Pass only topic, one of the choices listed for guide.", true);
      if (a.data.topic === "app" && !ctx.apps)
        return text("This hub runs no apps (it has no data dir), so there is no app guide.", true);
      if (a.data.topic === "page" && !ctx.sendPage)
        return text("This hub has no page inbox.", true);
      if (a.data.topic === "page" && ctx.livePage)
        return text(GUIDE_TOPICS.page() + "\n\n" + LIVE_PAGE_GUIDE);
      if (a.data.topic === "widget") noteGuideRead(hub, ctx.owner);
      return text(GUIDE_TOPICS[a.data.topic]());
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
  if (ctx.talk && ctx.connections) {
    const r = await ctx.connections.handle(name, args, ctx.signal);
    if (r) return r;
  }
  if (ctx.apps) {
    const r = await ctx.apps.call(name, args, {
      owner: ctx.owner,
      reserved: RESERVED,
      brain: Boolean(ctx.talk),
    });
    if (r) return r;
  }
  return text(
    `Unknown tool "${name}". The tools are ${toolList(true, ctx.apps, {
      pages: Boolean(ctx.sendPage),
    })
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
      instructions: ctx.talk
        ? brainInstructions(Boolean(ctx.apps))
        : ctx.compose
          ? instructions(Boolean(ctx.apps))
          : WATCHED_INSTRUCTIONS,
    },
  );
  const tools = toolList(ctx.compose, ctx.apps, {
    fullSchema: ctx.fullSchema,
    talk: Boolean(ctx.talk),
    pages: Boolean(ctx.sendPage),
    livePage: Boolean(ctx.livePage),
    connections: ctx.connections,
  });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const args = req.params.arguments ?? {};
    const r = await callTool(hub, req.params.name, args, {
      ...ctx,
      signal: AbortSignal.any([extra.signal, request.signal]),
    });
    ctx.talk?.observe(req.params.name, args, r);
    return r;
  });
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
