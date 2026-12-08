import { HEADLINE_MAX, SCHEMA_VERSION, STATE_WORDS, type WidgetSpec } from "@openshrimp/schema";
import { z } from "zod";
import type { Actor, Clock, Hub, Log, Result } from "./hub.ts";
import type { DocStore } from "./store.ts";

/**
 * Agent status for harness integrations (the Claude Code plugin's hooks, others later). A hook
 * reports one session in a few fields; the hub builds the agent widget from it (catalog version
 * 2: the shrimp as the kind icon with the state's badge, the project as the byline's name, the
 * time since the state began, and a headline in plain words: what the session is doing), so every
 * integration gets the same look and stays a dumb shell script.
 *
 *   PUT    /api/agents/:id  { project, state: working | needs-you | done | failed, headline?,
 *                             detail?, question?, choices?, startedAt? }
 *   GET    /api/agents/:id  { widget, state, answer? }   (an ask's answer, once given)
 *   DELETE /api/agents/:id
 *
 * Lenient on purpose (hooks can't fix their input): too-long texts are shortened (the headline at
 * a word boundary), unknown fields are ignored. Idempotent: the same report twice changes nothing.
 * Leaving a field out means "nothing new": the headline stays until a report brings another (an
 * integration sends it once per turn), the detail and the question stay while the state does.
 *
 * Before #67 reports carried a `label` ("project · branch") and no headline. Such a report still
 * works for one version: the project is the label's first part and the detail stands in for the
 * headline, as it did then; the hub logs once per agent that its integration is old.
 *
 * A done or failed agent leaves by itself {@link DONE_AFTER_MS} after it finished (configurable,
 * 0 keeps it), unless the user is looking at it full screen then: it leaves when they move on. A
 * done agent that left (or that the user dismissed) does not come back for another "done"; it
 * does when it works or needs the user again.
 *
 * A session that dies without saying goodbye (a killed terminal, a crash: no SessionEnd) would
 * stay on the screen for ever, so an agent the hub has not heard from for {@link AGENT_TTL_MS}
 * is removed. Every report, even an unchanged one, counts as hearing from it.
 *
 * Agent widgets are owned by `agents` (see `Owner` in hub.ts), whichever token reported them:
 * the agents API changes only its own widgets, and an assistant (compose grant) may dismiss them.
 * The headline and the question are the user's words: they are shown, never logged.
 *
 * With a data dir the agents survive a hub restart (#84): each one is a document
 * `agents/agent-<id>.json` (what the hub knows, when it last heard from it, when a finished one
 * leaves), written when it changes. At start the hub puts them back as they were, with their
 * `since`, their ask and its answer, and applies the same rules as if it had never stopped: an
 * agent silent for {@link AGENT_TTL_MS} (counted from its last report, the downtime included) is
 * dropped, a finished one whose time is up has left, the others keep their remaining time.
 */

/** The owner of every agent widget. */
export const AGENTS_OWNER = "agents";
const AS_AGENTS: Actor = { owner: AGENTS_OWNER, compose: false };

/** Silence after which an agent is dropped: long enough for any real tool call or a night. */
export const AGENT_TTL_MS = 6 * 60 * 60 * 1000;
/** A done or failed agent leaves this long after it finished (the notice has gone quiet by then). */
export const DONE_AFTER_MS = 10 * 60 * 1000;
/** A report that changes nothing else rewrites the agent's document at most this often. */
const HEARD_SAVE_MS = 60 * 1000;
/** While the user looks at a finished agent full screen, check this often whether they moved on. */
const LOOKING_POLL_MS = 1000;

export const AGENT_STATES = ["working", "needs-you", "done", "failed"] as const;
export type AgentState = (typeof AGENT_STATES)[number];
const finished = (s: AgentState) => s === "done" || s === "failed";

/** The id in the path: a session id or any stable name. The widget id is `agent-<id>`. */
export const AgentId = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,57}$/, "an agent id is 1 to 57 letters, digits, dots, dashes or _");

const Text = (max: number) => z.string().trim().max(max);

export const AgentReport = z
  .object({
    /** The project (no branch): the byline's name. Shortened to 24 characters. */
    project: Text(200).min(1).optional(),
    /** Before #67: "project · branch". Read for one version when there is no `project`. */
    label: Text(200).min(1).optional(),
    state: z.enum(AGENT_STATES),
    /** What the session is doing, in plain words. Kept until a report brings another. */
    headline: Text(400).optional(),
    /** The last tool or what it waits for; shown at full screen only. */
    detail: Text(400).optional(),
    /** Needs you: the question, shown as the headline. */
    question: Text(400).optional(),
    /** Needs you with a question: two answers make it an ask (buttons on the device). */
    choices: z.tuple([Text(60).min(1), Text(60).min(1)]).optional(),
    /** When the current state began (ISO 8601 or epoch ms). Default: when the hub saw it change. */
    startedAt: z
      .union([z.iso.datetime({ offset: true }), z.number().int().nonnegative()])
      .optional(),
  })
  .refine((r) => r.project !== undefined || r.label !== undefined, {
    message: 'say which project ("project")',
    path: ["project"],
  });
export type AgentReport = z.infer<typeof AgentReport>;

/** Done is news (white, with a check); failed is news on black with a cross. */
const STATUS = {
  working: "working",
  "needs-you": "needs-you",
  done: "notice",
  failed: "notice",
} as const;
/**
 * The stand-in headline when nothing better is known. Never a bare state word (the catalog
 * refuses those: the surface and the badge say the state).
 */
export const FALLBACK_HEADLINE: Record<AgentState, string> = {
  working: "On it",
  "needs-you": "Waiting for your answer",
  done: "Turn complete",
  failed: "Stopped on an error",
};

const NAME_MAX = 24;
const DETAIL_MAX = 40;
const CHOICE_MAX = 10;

const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

/**
 * At most `max` characters, cut at a word boundary when one is near the end ("Fix the login
 * redirect on…"), else inside the word. Characters, not bytes.
 */
export function cutWords(text: string, max: number): string {
  const s = text.replace(/\s+/g, " ").trim();
  const chars = [...s];
  if (chars.length <= max) return s;
  const head = chars.slice(0, max - 1).join("");
  const space = head.lastIndexOf(" ");
  const kept = space >= max / 2 ? head.slice(0, space) : head;
  return `${kept.replace(/[\s,;:.–—-]+$/, "")}…`;
}

const isStateWord = (text: string) =>
  STATE_WORDS.includes(
    text
      .trim()
      .toLowerCase()
      .replace(/[.!…]+$/, ""),
  );

/** "project · branch" (the label before #67) → the project. */
const projectOf = (label: string) => label.split(" · ")[0]!.trim() || label;

const iso = (ms: number) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/** What the hub knows about an agent: its last report, filled in, and when its state began. */
export interface AgentView {
  state: AgentState;
  project: string;
  headline?: string;
  detail?: string;
  question?: string;
  choices?: [string, string];
  /** The start of the elapsed time (ms). */
  since: number;
}

/** The agent widget. */
export function agentWidget(a: AgentView): WidgetSpec {
  const ask = a.state === "needs-you" && a.question;
  let headline = cutWords((ask ? a.question : a.headline) || "", HEADLINE_MAX);
  if (!headline || isStateWord(headline)) headline = FALLBACK_HEADLINE[a.state];
  const choices = ask && a.choices ? a.choices : undefined;
  const detail = a.detail ? cut(a.detail, DETAIL_MAX) : undefined;
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: {
          status: STATUS[a.state],
          kind: "agent",
          ...(a.state === "failed" ? { surface: "black", mark: "cross" } : {}),
          ...(a.state === "done" ? { mark: "check" } : {}),
          since: { $elapsed: iso(a.since) },
        },
        children: [
          "headline",
          ...(choices ? ["choice"] : []),
          "name",
          ...(detail ? ["detail"] : []),
        ],
      },
      headline: { type: "Headline", props: { text: headline } },
      ...(choices
        ? {
            choice: {
              type: "Choice",
              props: {
                options: choices.map((c, i) => ({
                  label: cut(c, CHOICE_MAX),
                  value: String(i),
                })),
              },
            },
          }
        : {}),
      name: { type: "Label", props: { text: cut(a.project, NAME_MAX) } },
      ...(detail ? { detail: { type: "Detail", props: { text: detail } } } : {}),
    },
  } as WidgetSpec;
}

interface Known extends AgentView {
  /** It left the screen while finished (by itself or dismissed): another "done" keeps it away. */
  left: boolean;
  /** The ask's answer, once the user gave it on a device. */
  answer?: { value: string; label: string; choice: 0 | 1 };
  /** Its widget is off the screen (left, or dismissed) until a report shows it again. */
  hidden: boolean;
  /** When the hub last heard from it (ms): the silence timer counts from here. */
  heard: number;
  /** A finished agent leaves at this time (ms); unset while none is due. */
  leaveAt?: number;
}

const Ms = z.number().int().nonnegative();
const Str = z.string().max(400);
/** An agent's document in the data dir. Version 1. */
const Stored = z.object({
  v: z.literal(1),
  state: z.enum(AGENT_STATES),
  project: z.string().min(1).max(200),
  headline: Str.optional(),
  detail: Str.optional(),
  question: Str.optional(),
  choices: z.tuple([z.string().max(60), z.string().max(60)]).optional(),
  since: Ms,
  left: z.boolean(),
  answer: z
    .object({ value: z.string(), label: z.string(), choice: z.union([z.literal(0), z.literal(1)]) })
    .optional(),
  hidden: z.boolean(),
  heard: Ms,
  leaveAt: Ms.optional(),
});

const docName = (id: string) => `agent-${id}`;

/** Agent reports → widgets in the hub. */
export class Agents {
  private readonly known = new Map<string, Known>();
  private readonly expiry = new Map<string, () => void>();
  private readonly leaving = new Map<string, () => void>();
  private readonly warnedOld = new Set<string>();
  private readonly doneAfterMs: number;
  private readonly log: Log;
  private readonly store: DocStore | undefined;
  /** Per agent what its document holds (without `heard`) and the `heard` written with it. */
  private readonly saved = new Map<string, { body: string; heard: number }>();
  private readonly off: () => void;
  private closed = false;

  constructor(
    private readonly hub: Hub,
    private readonly clock: Clock,
    opts: { doneAfterMs?: number; log?: Log; store?: DocStore } = {},
  ) {
    this.doneAfterMs = opts.doneAfterMs ?? DONE_AFTER_MS;
    this.log = opts.log ?? (() => {});
    this.store = opts.store;
    this.off = hub.onWidgetEvent((e) => {
      if (e.owner !== AGENTS_OWNER || !e.id.startsWith("agent-")) return;
      const id = e.id.slice("agent-".length);
      const a = this.known.get(id);
      if (!a) return;
      if (e.kind === "gone") {
        a.hidden = true;
        if (finished(a.state)) a.left = true;
      }
      if (e.kind === "choose" && a.choices) {
        const choice = e.value === "1" ? 1 : 0;
        a.answer = { value: a.choices[choice], label: e.label, choice };
      }
      this.save(id);
    });
    this.restore();
  }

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
    const r = parsed.data;
    const widget = Agents.widgetId(id);
    const old = r.project === undefined;
    if (old && !this.warnedOld.has(id)) {
      this.warnedOld.add(id);
      this.log(
        `agents: ${id} reports the shape from before catalog version 2 ("label", no "headline"); it works in this version only: update its integration (openshrimp connect claude-code)`,
      );
    }
    const prev = this.known.get(id);
    const sameState = prev?.state === r.state;
    const keep = <K extends "detail" | "question" | "choices">(k: K) =>
      r[k] === undefined && sameState ? prev[k] : r[k] || undefined;
    const next: Known = {
      state: r.state,
      project: old ? projectOf(r.label!) : r.project!,
      // Before #67 the detail stood in for the headline; it still does for such a report.
      headline: old
        ? r.detail || (sameState ? prev.headline : undefined)
        : r.headline || prev?.headline,
      detail: old ? undefined : keep("detail"),
      question: r.state === "needs-you" ? keep("question") : undefined,
      choices: r.state === "needs-you" ? keep("choices") : undefined,
      since:
        r.startedAt !== undefined
          ? typeof r.startedAt === "number"
            ? r.startedAt
            : Date.parse(r.startedAt)
          : prev && sameState
            ? prev.since
            : this.clock.now(),
      left: sameState ? (prev?.left ?? false) : false,
      hidden: false,
      heard: this.clock.now(),
      leaveAt: sameState ? prev?.leaveAt : undefined,
    };
    if (prev?.answer && sameState && prev.question === next.question) next.answer = prev.answer;
    this.known.set(id, next);
    this.expireLater(id);

    // A finished agent that left stays away for another "done" (Claude Code's idle notification
    // after a Stop, a repeated hook).
    if (next.left && !this.hub.has(widget)) {
      next.hidden = true;
      this.save(id);
      return { ok: true, widget };
    }
    if (finished(next.state)) {
      if (!sameState || !this.leaving.has(id)) this.leaveLater(id);
    } else this.stayOn(id);
    this.save(id);

    const spec = agentWidget(next);
    const current = this.hub.get(widget);
    if (current && JSON.stringify(current.spec) === JSON.stringify(spec))
      return { ok: true, widget };
    const shown = this.hub.show(spec, { id: widget, owner: AGENTS_OWNER });
    return shown.ok ? { ok: true, widget } : shown;
  }

  /** What `GET /api/agents/:id` answers: null for an agent the hub does not know. */
  status(
    id: string,
  ): { widget: string; state: AgentState; shown: boolean; answer?: Known["answer"] } | null {
    const a = this.known.get(id);
    if (!a) return null;
    const widget = Agents.widgetId(id);
    return {
      widget,
      state: a.state,
      shown: this.hub.has(widget),
      ...(a.answer ? { answer: a.answer } : {}),
    };
  }

  remove(id: string): boolean {
    this.known.delete(id);
    this.forget(id);
    this.warnedOld.delete(id);
    this.expiry.get(id)?.();
    this.expiry.delete(id);
    this.stayOn(id);
    return this.hub.dismiss(Agents.widgetId(id), AS_AGENTS).ok;
  }

  /** Stop the timers (the hub is closing). */
  close() {
    this.closed = true;
    this.off();
    for (const cancel of [...this.expiry.values(), ...this.leaving.values()]) cancel();
    this.expiry.clear();
    this.leaving.clear();
  }

  /** (Re)start the silence timer of an agent: {@link AGENT_TTL_MS} after it was last heard. */
  private expireLater(id: string) {
    this.expiry.get(id)?.();
    const heard = this.known.get(id)?.heard ?? this.clock.now();
    this.expiry.set(
      id,
      this.clock.later(Math.max(0, heard + AGENT_TTL_MS - this.clock.now()), () => this.remove(id)),
    );
  }

  /**
   * A finished agent leaves after a while; 0 keeps it. `at` (restoring) keeps the time already
   * set; otherwise it is {@link DONE_AFTER_MS} from now.
   */
  private leaveLater(id: string, at?: number) {
    this.stayOn(id);
    const a = this.known.get(id);
    if (this.doneAfterMs <= 0 || !a) return;
    a.leaveAt = at ?? this.clock.now() + this.doneAfterMs;
    const go = () => {
      const widget = Agents.widgetId(id);
      if (this.hub.fullScreen() === widget) {
        // The user is reading it: it leaves when they move on.
        this.leaving.set(id, this.clock.later(LOOKING_POLL_MS, go));
        return;
      }
      this.leaving.delete(id);
      const a = this.known.get(id);
      if (a) {
        a.left = true;
        a.leaveAt = undefined;
      }
      this.hub.dismiss(widget, AS_AGENTS);
      this.save(id);
    };
    this.leaving.set(id, this.clock.later(Math.max(0, a.leaveAt - this.clock.now()), go));
  }

  private stayOn(id: string) {
    this.leaving.get(id)?.();
    this.leaving.delete(id);
    const a = this.known.get(id);
    if (a) a.leaveAt = undefined;
  }

  /**
   * Write an agent's document when it changed. A report that only says "still here" moves
   * `heard`, which is written at most every {@link HEARD_SAVE_MS} (the silence timer is hours).
   * A failed write is logged and the hub carries on: the agent lives in memory as before.
   */
  private save(id: string) {
    const a = this.known.get(id);
    if (!this.store || this.closed || !a) return;
    const { heard, ...rest } = a;
    const body = JSON.stringify({ v: 1, ...rest });
    const last = this.saved.get(id);
    if (last && last.body === body && heard - last.heard < HEARD_SAVE_MS) return;
    try {
      this.store.set(docName(id), { v: 1, ...rest, heard });
      this.saved.set(id, { body, heard });
    } catch (e) {
      this.log(`agents: ${id} not saved: ${(e as Error).message}`);
    }
  }

  private forget(id: string) {
    this.saved.delete(id);
    if (!this.store || this.closed) return;
    try {
      this.store.delete(docName(id));
    } catch (e) {
      this.log(`agents: ${id} not removed from the data dir: ${(e as Error).message}`);
    }
  }

  /**
   * Put the saved agents back (at start), oldest heard first so the stack order is as before.
   * The rules run as if the hub had never stopped: silent too long → dropped; finished and its
   * time is up → left; otherwise its widget is shown again and its timers run on.
   */
  private restore() {
    if (!this.store) return;
    const now = this.clock.now();
    const loaded: [string, Known][] = [];
    for (const name of this.store.names()) {
      if (!name.startsWith("agent-")) continue;
      const id = name.slice("agent-".length);
      const doc = this.store.get(name);
      if (doc === undefined) continue;
      const parsed = Stored.safeParse(doc);
      if (!AgentId.safeParse(id).success || !parsed.success) {
        this.store.setAside(name, "not an agent the hub saved");
        continue;
      }
      const { v: _, ...a } = parsed.data;
      loaded.push([id, a]);
    }
    loaded.sort((x, y) => x[1].heard - y[1].heard);
    let back = 0;
    let dropped = 0;
    for (const [id, a] of loaded) {
      if (now - a.heard >= AGENT_TTL_MS) {
        dropped++;
        this.forget(id);
        continue;
      }
      this.known.set(id, a);
      this.saved.set(id, { body: "", heard: a.heard });
      this.expireLater(id);
      if (finished(a.state) && !a.left && a.leaveAt !== undefined) {
        if (a.leaveAt <= now) {
          a.left = true;
          a.hidden = true;
          a.leaveAt = undefined;
        } else this.leaveLater(id, a.leaveAt);
      }
      if (!a.hidden) {
        const shown = this.hub.show(agentWidget(a), {
          id: Agents.widgetId(id),
          owner: AGENTS_OWNER,
        });
        if (!shown.ok) {
          this.log(`agents: ${id} not shown again: ${shown.error}`);
          a.hidden = true;
        } else back++;
      }
      this.save(id);
    }
    if (loaded.length)
      this.log(
        `agents: ${back} back on the screen, ${loaded.length - back - dropped} kept off it, ${dropped} silent for too long and dropped`,
      );
  }
}
