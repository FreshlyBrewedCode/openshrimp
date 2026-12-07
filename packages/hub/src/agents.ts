import { SCHEMA_VERSION, type WidgetSpec } from "@openshrimp/schema";
import { z } from "zod";
import type { Actor, Clock, Hub, Result } from "./hub.ts";

/**
 * Agent status for harness integrations (the Claude Code plugin's hooks, others later). A hook
 * reports one session's state in a few fields; the hub builds the agent widget from it (the
 * "Agent" column of R3Ladder: Value, Label, Shrimp, Detail with `$elapsed`), so every
 * integration gets the same look and stays a dumb shell script.
 *
 *   PUT    /api/agents/:id  { label, state: working | needs-you | done, detail?, startedAt? }
 *   DELETE /api/agents/:id
 *
 * Lenient on purpose (hooks can't fix their input): a too-long label or detail is shortened,
 * unknown fields are ignored. Idempotent: the same report twice changes nothing. A report that
 * leaves out the detail while the state stays the same keeps the detail it has ("nothing new
 * about the detail", e.g. Claude Code's "needs your permission" notification arriving after the
 * hook that already said which tool).
 *
 * A session that dies without saying goodbye (a killed terminal, a crash: no SessionEnd) would
 * stay on the screen for ever, so an agent the hub has not heard from for {@link AGENT_TTL_MS}
 * is removed. Every report, even an unchanged one, counts as hearing from it.
 *
 * Agent widgets are owned by `agents` (see `Owner` in hub.ts), whichever token reported them:
 * the agents API changes only its own widgets, and an assistant (compose grant) may dismiss them.
 */

/** The owner of every agent widget. */
export const AGENTS_OWNER = "agents";
const AS_AGENTS: Actor = { owner: AGENTS_OWNER, compose: false };

/** Silence after which an agent is dropped: long enough for any real tool call or a night. */
export const AGENT_TTL_MS = 6 * 60 * 60 * 1000;

export const AGENT_STATES = ["working", "needs-you", "done"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

/** The id in the path: a session id or any stable name. The widget id is `agent-<id>`. */
export const AgentId = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,57}$/, "an agent id is 1 to 57 letters, digits, dots, dashes or _");

export const AgentReport = z.object({
  /** Who is working: project (and branch). Shortened to 24 characters. */
  label: z.string().trim().min(1).max(200),
  state: z.enum(AGENT_STATES),
  /** The last tool or what it waits for. Shortened to 32 characters. */
  detail: z.string().trim().max(200).optional(),
  /**
   * When the current step began (ISO 8601 or epoch ms), for the elapsed time. Default: when the
   * state or the detail last changed, as the hub saw it.
   */
  startedAt: z.union([z.iso.datetime({ offset: true }), z.number().int().nonnegative()]).optional(),
});
export type AgentReport = z.infer<typeof AgentReport>;

const VALUE: Record<AgentState, string> = {
  working: "Working",
  "needs-you": "Needs you",
  done: "Done",
};
/** One word for the smallest panes, as R3Stack's strips say it ("docs · asks"). */
const SHORT: Record<AgentState, { short?: string }> = {
  working: {},
  "needs-you": { short: "asks" },
  done: {},
};
const SHRIMP: Record<AgentState, "working" | "asks" | "idle"> = {
  working: "working",
  "needs-you": "asks",
  done: "idle",
};
/** Done is news (white); the OS lets a notice go quiet (calm) after five minutes. */
const STATUS = { working: "working", "needs-you": "needs-you", done: "notice" } as const;

const shorten = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
const SEP = " · ";
const LABEL_MAX = 24;
/**
 * "project · branch" within 24 characters: the project name stays whole, the branch gives way
 * first (what tells agents apart is the project); a project too long itself is cut.
 */
function shortenLabel(label: string): string {
  if (label.length <= LABEL_MAX) return label;
  const at = label.indexOf(SEP);
  if (at < 0) return shorten(label, LABEL_MAX);
  const project = label.slice(0, at);
  const room = LABEL_MAX - project.length - SEP.length;
  if (room >= 4) return `${project}${SEP}${shorten(label.slice(at + SEP.length), room)}`;
  return shorten(label, LABEL_MAX);
}
/** The project alone, the Label's short form for panes where "project · branch" is cut. */
function labelShort(label: string): string | undefined {
  const at = label.indexOf(SEP);
  const project = (at < 0 ? "" : label.slice(0, at)).trim();
  // The catalog allows 12 characters; a project name cut to fit would only be a worse stub.
  return project && project.length <= 12 ? project : undefined;
}
const iso = (ms: number) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/** The agent widget for a report; `since` is the start of the elapsed time (ms). */
export function agentWidget(r: AgentReport, since: number): WidgetSpec {
  const detail = r.detail ? shorten(r.detail, 32) : undefined;
  const parts: unknown[] = [];
  if (detail) parts.push(detail);
  if (r.state !== "done") parts.push({ $elapsed: iso(since) });
  // Keep-order (the widget's call, principle 2): state, name, then for an agent that needs you
  // what it waits for before the shrimp (a half keeps three elements: "Allow Bash" beats the
  // mascot), else the shrimp before the detail (R3Ladder's agent).
  const detailFirst = r.state === "needs-you";
  const children = [
    "state",
    "name",
    ...(parts.length && detailFirst ? ["detail"] : []),
    "shrimp",
    ...(parts.length && !detailFirst ? ["detail"] : []),
  ];
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: { type: "Widget", props: { status: STATUS[r.state] }, children },
      state: { type: "Value", props: { text: VALUE[r.state], ...SHORT[r.state] } },
      name: {
        type: "Label",
        props: {
          text: shortenLabel(r.label),
          ...(labelShort(r.label) ? { short: labelShort(r.label) } : {}),
        },
      },
      shrimp: { type: "Shrimp", props: { state: SHRIMP[r.state] } },
      ...(parts.length ? { detail: { type: "Detail", props: { text: parts } } } : {}),
    },
  } as WidgetSpec;
}

/** Agent reports → widgets in the hub. Remembers the last report per agent for `since`. */
export class Agents {
  private readonly last = new Map<string, { state: AgentState; detail?: string; since: number }>();
  private readonly expiry = new Map<string, () => void>();

  constructor(
    private readonly hub: Hub,
    private readonly clock: Clock,
  ) {}

  static widgetId(id: string): string {
    return `agent-${id}`;
  }

  report(id: string, body: unknown): Result<{ widget: string }> {
    const idOk = AgentId.safeParse(id);
    if (!idOk.success) return { ok: false, error: idOk.error.issues[0]!.message };
    const parsed = AgentReport.safeParse(body);
    if (!parsed.success) {
      const i = parsed.error.issues[0]!;
      return { ok: false, error: `${i.path.join(".") || "body"}: ${i.message}` };
    }
    const widget = Agents.widgetId(id);
    const prev = this.hub.has(widget) ? this.last.get(id) : undefined;
    const r =
      parsed.data.detail === undefined && prev?.state === parsed.data.state && prev.detail
        ? { ...parsed.data, detail: prev.detail }
        : parsed.data;
    const since =
      r.startedAt !== undefined
        ? typeof r.startedAt === "number"
          ? r.startedAt
          : Date.parse(r.startedAt)
        : prev && prev.state === r.state && prev.detail === r.detail
          ? prev.since
          : this.clock.now();
    this.last.set(id, { state: r.state, detail: r.detail, since });
    const spec = agentWidget(r, since);
    const current = this.hub.get(widget);
    if (current && JSON.stringify(current.spec) === JSON.stringify(spec)) {
      this.expireLater(id);
      return { ok: true, widget };
    }
    const shown = this.hub.show(spec, { id: widget, owner: AGENTS_OWNER });
    if (shown.ok) this.expireLater(id);
    return shown.ok ? { ok: true, widget } : shown;
  }

  remove(id: string): boolean {
    this.last.delete(id);
    this.expiry.get(id)?.();
    this.expiry.delete(id);
    return this.hub.dismiss(Agents.widgetId(id), AS_AGENTS).ok;
  }

  /** Stop the silence timers (the hub is closing). */
  close() {
    for (const cancel of this.expiry.values()) cancel();
    this.expiry.clear();
  }

  /** (Re)start the silence timer of an agent. */
  private expireLater(id: string) {
    this.expiry.get(id)?.();
    this.expiry.set(
      id,
      this.clock.later(AGENT_TTL_MS, () => this.remove(id)),
    );
  }
}
