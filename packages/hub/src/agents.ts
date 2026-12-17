import { createHash } from "node:crypto";
import { newerFormat, newerWords } from "./format.ts";
import {
  ENTITY_ID,
  HEADLINE_MAX,
  SCHEMA_VERSION,
  STATE_WORDS,
  validateWidget,
  type EntityItem,
  type Status,
  type WidgetSpec,
} from "@openshrimp/schema";
import { ANSWERED_MS } from "@openshrimp/os";
import { z } from "zod";
import type { Headlines, Job, JobFrom } from "./headlines.ts";
import type { Actor, Clock, Hub, Log, Result } from "./hub.ts";
import { attentionTier, type WidgetOrder } from "./order.ts";
import { TooLargeError, type DocStore } from "./store.ts";

/**
 * Agent status for harness integrations (the Claude Code plugin's hooks, others later). A hook
 * reports one session in a few fields; the hub builds the agent widget from it (catalog version
 * 2: the shrimp as the kind icon with the state's badge, the project as the byline's name, the
 * time since the state began, and a headline in plain words: what the session is doing), so every
 * integration gets the same look and stays a dumb shell script.
 *
 *   PUT    /api/agents/:id  { project, state: working | needs-you | done | failed, headline?,
 *                             headlineFrom?, prompt?, detail?, question?, choices?, startedAt?,
 *                             source?, parent? }
 *   GET    /api/agents/:id  { widget, state, answer? }   (an ask's answer, once given)
 *   DELETE /api/agents/:id
 *   GET    /api/agents      { headline: { source, promptMax } }   (what to send: headlines.ts)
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
 * does when it works or needs the user again. An answered ask settles a second after the answer
 * (`agentWidget`, #94) and is treated like a finished agent from then on: it leaves by itself and
 * stays away for the same ask again.
 *
 * A session that dies without saying goodbye (a killed terminal, a crash: no SessionEnd) would
 * stay on the screen for ever, so an agent the hub has not heard from for {@link AGENT_TTL_MS}
 * is removed. Every report, even an unchanged one, counts as hearing from it.
 *
 * **What an agent is** (epic #305, #306): an entity with fixed metadata, its `id`, `source` (the
 * integration: `claude-code`), `project` and `parent` (the agent that started it), and live
 * fields (state, headline, detail, question, since). The metadata is kept as the first report
 * with it said (a report that leaves it out keeps it). A report from before #306 has no `source`
 * or `parent`: a top-level agent, as before.
 *
 * **Subagents** (an agent with a `parent`; for now Claude Code's own, from its Agent tool) belong
 * to their parent: they never have a widget or an item of their own (unless a view names their
 * parent, #307), never wake the screen and never ask: a subagent's `needs-you` is kept as
 * `working` without its question (the harness asks through the parent's session). The parent's
 * byline says how many of them work (`workingCount`: "openshrimp +2"); a change of that
 * count redraws the parent without news. They go with their parent (its removal, its silence),
 * and a subagent silent for {@link CHILD_TTL_MS} is dropped on its own (a missed stop). A report
 * with a `parent` may leave out the project (the parent's is taken); a hub before #306 refuses
 * such a report for want of a project, so an integration's subagents never show there as agents
 * of their own. A subagent whose parent the hub does not know (and with no project) is refused.
 * Its document is format 2 (`STORED_FORMAT_CHILD`): the release before skips it (and says so)
 * rather than show it as an agent.
 *
 * Agent widgets are owned by `agents` (see `Owner` in hub.ts), whichever token reported them:
 * the agents API changes only its own widgets, and an assistant (compose grant) may dismiss them.
 * The headline and the question are the user's words: they are shown, never logged.
 *
 * A headline longer than a pane shows whole gets a short one from the cheap model when one is
 * configured (`headlines.ts`, #185): the report's own text shows at once, the short one replaces
 * it when it arrives, only while the agent still shows the text it was made for (`Known.short`,
 * kept in the agent's document). **Never a question:** what the user answers keeps its own words
 * (#188's review: a rewrite above Yes/No turned "Should I NOT push…?" into "Push to main now?").
 *
 * **The prompt** (#209): a report may bring the user's whole prompt (`prompt`, once per turn),
 * which the cheap model writes the headline from. It is used for that job only: never kept in
 * `Known`, the agent's document or any log; a prompt the hub did not ask for
 * (`Headlines.wanted`) is dropped at once. The agent keeps only its turn's job key (`Known.turn`,
 * a digest, in memory), so the short headline belongs to the turn it was made for.
 *
 * With a data dir the agents survive a hub restart (#84): each one is a document
 * `agents/agent-<id>.json` (what the hub knows, when it last heard from it, when a finished one
 * leaves), written when it changes. At start the hub puts them back as they were, with their
 * `since`, their ask and its answer, and applies the same rules as if it had never stopped: an
 * agent silent for {@link AGENT_TTL_MS} (counted from its last report, the downtime included) is
 * dropped, a finished one whose time is up has left, the others keep their remaining time. They
 * come back in their stack places (`Known.place`), an answered ask without its buttons, and a
 * finished one's news with its age. One bad document is set aside or skipped, never stops the
 * hub (`load`); the API checks a report before anything is written (#85's review).
 *
 * **One grid per project** (`serve --agents-view grid`, #215, #307; the default is `each`, one
 * widget per agent as above): every top-level agent that would have a widget is an item of its
 * project's `Entities` widget ({@link projectGridId}), and an agent that needs the user also gets
 * its own ask widget, `agent-<id>`, the same widget as in `each` (its question, its buttons, its
 * answer). The agents themselves do not change: the same reports, documents, timers and rules;
 * only what goes on the screen does (`render`). A grid is a filter, not a list (epic #305): a
 * project's grid is the view `{ kind: "agent", where: { project } }`, and an assistant can ask
 * for any other (`showView`). Each grid is an ordinary widget that ranks by its status. The rules
 * (docs/agents/hub.md, "The agents grid"), each per grid:
 * - **The items:** the agent widget folded to its fields (`gridItem`): its project (with its
 *   subagents' count), its headline (the short one when there is one), status, mark and since, so
 *   the device opens an item full screen as the agent's own widget. An answered ask is a done item
 *   (the choice with the check) that ranks with the quiet ones, as its widget does.
 * - **The order** (`gridOrder`): asks, failed, done, at work, quiet (`attentionTier`), the older
 *   first among equals (round 5, G2); `--agents-order fixed` keeps them by arrival. All grids
 *   together show at most {@link GRID_SHOWN_MAX} agents, because of the device's memory
 *   (`allot`: each grid its most urgent one first, the rest by attention); the rest wait, still
 *   kept and timed, and move in as places free up. Their asks still show. "On the screen"
 *   (`status`'s `shown`) means in a grid's items (or an ask widget); dismissing a grid puts away
 *   only the agents it showed.
 * - **A grid's status:** `notice` while it holds a finished agent (done or failed, not an
 *   answered ask), else `working` while one works or asks, else `calm`. Never `needs-you`: the
 *   asks are their own widgets.
 * - **Waking:** a change to a grid is news (the OS restarts its notice, a quiet one wakes;
 *   the device wakes on a rising status) only when an agent in it newly finished. A new headline,
 *   an agent arriving at work, leaving or moving is not.
 * - **One agent** is a grid of one item; a project's grid comes with its first agent and goes
 *   with its last. A finished agent leaves on time even while its grid is full screen (only the
 *   item goes), unless it is its project's last one: that waits until the user moves on. Dismissing
 *   a grid takes its agents off the screen until they report again (the finished ones stay away
 *   for another done); an agent with an open ask keeps it and its item.
 * - **Put away** (ADR 0017): a project's grid is alive while an agent in it is not finished, so
 *   putting it away hides it: its finished agents leave for good (`gridHidden`) and the rest go
 *   to the shelf with it. It comes back by itself when one finishes, fails or asks; an agent
 *   starting a turn keeps it on the shelf. A grid of only finished agents is dismissed
 *   (`gridGone`). An asked view goes to the shelf and stays there until brought back.
 */

/**
 * How the agents are shown (`serve --agents-view`, env `OPENSHRIMP_AGENTS_VIEW`; #215, #307):
 * `each`, one widget per agent (the default), or `grid`, one grid per project plus an ask widget
 * per open question.
 */
export const AGENTS_VIEWS = ["each", "grid"] as const;
export type AgentsView = (typeof AGENTS_VIEWS)[number];
/**
 * The single grid's widget id before #307 (one grid for all). Never shown now; one still on the
 * screen is taken away (`render`).
 */
export const GRID_ID = "agents";
/**
 * The most agents **all grids together** show (#307; one grid's before): **12 for now, because
 * of the device's memory** (#215, #219, #285). The hub sends every live widget to the device, on
 * the shelf and waiting for room too, and a grid's patch re-sends all its items; one grid of 12
 * left the ESP32-C6 118 to 127 KB free at rest and about 72 KB at the low point of a burst of
 * updates (#285). Four grids of 12 each would keep three times as much more and put up to four
 * frames in flight at once: an estimate (docs/agents/hub.md, "Memory: several grids") put that
 * burst low at 35 to 60 KB. Shared by all grids, the device holds what one grid held. Raise it
 * (to the element's 32, `ENTITIES_MAX`) once the firmware patches in place (#285). The agents
 * past it wait (kept, timed, saved; their asks show) and move in as places free up.
 */
export const GRID_SHOWN_MAX = 12;

/** The owner of every agent widget. */
export const AGENTS_OWNER = "agents";
const AS_AGENTS: Actor = { owner: AGENTS_OWNER, compose: false };

/** Silence after which an agent is dropped: long enough for any real tool call or a night. */
export const AGENT_TTL_MS = 6 * 60 * 60 * 1000;
/**
 * Silence after which a subagent is dropped (a stop that never came): Claude Code's plugin
 * reports each of a subagent's tool calls, and no tool call runs this long (Bash stops at ten
 * minutes).
 */
export const CHILD_TTL_MS = 30 * 60 * 1000;
/**
 * A subagent the integration stopped (its `DELETE`) is remembered this long, and reports for it
 * are refused (#307's review): the plugin sends in the background, so a stop can overtake the
 * subagent's last tool-call report, which would otherwise bring it back as a ghost in its
 * parent's count until its silence ran out.
 */
export const STOPPED_MS = 60 * 1000;
/** At most this many stopped subagents are remembered (the oldest go first). */
export const STOPPED_MAX = 256;
/** An asked view's age is looked at least this often (a timer never longer: the clock may step). */
const VIEW_CHECK_MS = 60 * 60 * 1000;
/** At most this many views an assistant asked for (`showView`); a new one replaces the oldest. */
export const VIEWS_MAX = 3;
/** An asked view ends this long after it was asked for (asked again: from then), restart or not. */
export const VIEW_TTL_MS = 24 * 60 * 60 * 1000;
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

/**
 * Code points the hub never shows. Control characters (and the Unicode line and paragraph
 * separators) become a space; invisible and direction characters are removed: they draw nothing
 * on the device, and a direction override or a tag can make a text read differently from what it
 * holds (#188's review). Shared by the reports' text and the cheap model's answers (headlines.ts).
 */
const CONTROL_RANGES: [number, number][] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x2028, 0x2029],
];
const INVISIBLE_RANGES: [number, number][] = [
  [0xad, 0xad], // soft hyphen
  [0x61c, 0x61c], // Arabic letter mark
  [0x115f, 0x115f], // Hangul choseong filler
  [0x180e, 0x180e], // Mongolian vowel separator
  [0x200b, 0x200f], // zero width space, joiners, left-to-right and right-to-left marks
  [0x202a, 0x202e], // direction embeddings and overrides
  [0x2060, 0x206f], // word joiner, invisible operators, direction isolates
  [0x3164, 0x3164], // Hangul filler
  [0xfe00, 0xfe0f], // variation selectors
  [0xfeff, 0xfeff], // zero width no-break space (byte order mark)
  [0xfff9, 0xfffb], // interlinear annotation marks
  [0xe0000, 0xe007f], // tag characters
];
const codePoint = (n: number) => `\\u{${n.toString(16)}}`;
const charClass = (ranges: [number, number][]) =>
  new RegExp(`[${ranges.map(([a, b]) => `${codePoint(a)}-${codePoint(b)}`).join("")}]`, "gu");
export const CONTROL = charClass(CONTROL_RANGES);
export const INVISIBLE = charClass(INVISIBLE_RANGES);

/**
 * Lone surrogates become U+FFFD, invisible and direction characters go, control characters become
 * spaces: the device draws none of them, and so every UTF-16 unit costs at most 3 bytes in a
 * document (the 8 KiB cap holds for any report).
 */
export const cleanText = (s: string) =>
  s.toWellFormed().replace(INVISIBLE, "").replace(CONTROL, " ");
const Text = (max: number) => z.string().overwrite(cleanText).trim().max(max);

/** The most UTF-16 units of a report's prompt looked at (the job takes `PROMPT_MAX` characters). */
const PROMPT_TAKE = 32_000;

/** Bounds of any time the hub keeps (ms): the latest a Date can show. */
const MAX_MS = 8.64e15;
/** A start time or a document's time may be this far ahead of the hub's clock (clock skew). */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

/** The integration an agent comes from (`claude-code`): cleaned and cut, never refused. */
const SOURCE_MAX = 40;
const Source = z
  .string()
  .overwrite((s) => cleanText(s).trim().slice(0, SOURCE_MAX))
  .transform((s) => s || undefined);

export const AgentReport = z
  .object({
    /**
     * The project (no branch): the byline's name. Shortened to 24 characters. May be left out
     * with a `parent`: the parent's.
     */
    project: Text(200).min(1).optional(),
    /** The integration (`claude-code`, #306): kept, said by `GET /api/agents/:id`. */
    source: Source.optional(),
    /** The agent that started this one (#306): a subagent, shown as its parent's count. */
    parent: AgentId.optional(),
    /** Before #67: "project · branch". Read for one version when there is no `project`. */
    label: Text(200).min(1).optional(),
    state: z.enum(AGENT_STATES),
    /** What the session is doing, in plain words. Kept until a report brings another. */
    headline: Text(400).optional(),
    /**
     * Where the headline came from: `"prompt"` (its first line), `"title"`, `"command"`. With
     * `"agentHeadlineSource": "off"` a headline from the prompt is not taken (#209).
     */
    headlineFrom: z.string().max(20).optional(),
    /**
     * The user's whole prompt, once per turn, when the hub asked for it (`GET /api/agents`):
     * only for the headline job, never kept (#209). Cut by the hub at `PROMPT_MAX` characters;
     * a longer string is cut before it is even cleaned.
     */
    prompt: z
      .string()
      .transform((p) => p.slice(0, PROMPT_TAKE))
      .optional(),
    /** The last tool or what it waits for; shown at full screen only. */
    detail: Text(400).optional(),
    /** Needs you: the question, shown as the headline. */
    question: Text(400).optional(),
    /** Needs you with a question: two answers make it an ask (buttons on the device). */
    choices: z.tuple([Text(60).min(1), Text(60).min(1)]).optional(),
    /**
     * When the current state began (ISO 8601 or epoch ms, from 1970 to a day after the hub's
     * clock: checked in `report`). Default: when the hub saw it change.
     */
    startedAt: z
      .union([z.iso.datetime({ offset: true }), z.number().int().nonnegative()])
      .optional(),
  })
  .refine((r) => r.project !== undefined || r.label !== undefined || r.parent !== undefined, {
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

/**
 * The project's characters kept beside a subagents' count: "openshrimp +2" fits the byline of a
 * half pane (the OS cuts the name by its width; "openshrimp · 2 agents" lost its count there in
 * the lab's render, #306).
 */
const COUNTED_NAME_MAX = 12;

/**
 * The byline's name: the project, and how many of its subagents work (#306) after it,
 * "openshrimp +2". The project is cut first, so the count always shows whole.
 */
export function nameOf(project: string, working = 0): string {
  if (working <= 0) return cut(project, NAME_MAX);
  return `${cut(project, COUNTED_NAME_MAX)} +${working}`;
}

/** "project · branch" (the label before #67) → the project. */
const projectOf = (label: string) => label.split(" · ")[0]!.trim() || label;

const iso = (ms: number) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/** What the hub knows about an agent: its last report, filled in, and when its state began. */
export interface AgentView {
  state: AgentState;
  project: string;
  /** The integration it comes from (`claude-code`); absent from reports before #306. */
  source?: string;
  /** The agent that started it: a subagent (#306). */
  parent?: string;
  headline?: string;
  detail?: string;
  question?: string;
  choices?: [string, string];
  /** The start of the elapsed time (ms). */
  since: number;
  /** The ask's answer, once given on a device. */
  answer?: { label: string };
  /**
   * A short headline from the cheap model for the turn's headline: shown in its place, never
   * while a question is shown (`agentWidget`).
   */
  short?: string;
}

/**
 * The headline the cheap model may shorten: the agent's headline, unless the widget shows a
 * question (it needs you with one, with or without buttons): what the user answers keeps its own
 * words, cut as any headline is.
 */
export function sourceOf(a: AgentView): string | null {
  if (a.state === "needs-you" && a.question) return null;
  return a.headline || null;
}

/** An ask the user answered: it is settled (calm, dismissible) until the agent reports again. */
export const isAnswered = (a: AgentView): boolean =>
  a.state === "needs-you" && !!a.question && !!a.choices && !!a.answer;

/** Finished, or an answered ask: it leaves by itself and stays away once it left. */
const settled = (a: AgentView) => finished(a.state) || isAnswered(a);

/**
 * The agent widget. An answered ask is settled at once (#94): a notice with the check, shown
 * quiet (calm, never news; `Agents` shows it with `quiet`), the chosen option as its headline
 * and the question as its detail, no buttons; so it reads "done: Push" at a glance, a long left
 * marks it seen like any finished agent, and it looks the same on every device and after a
 * restart. The device's own "got it" look shows for the second before (`ANSWERED_MS`).
 */
export function agentWidget(a: AgentView, working = 0): WidgetSpec {
  const ask = a.state === "needs-you" && a.question;
  const answered = isAnswered(a) ? a.answer!.label : undefined;
  const chosen = answered ? cutWords(answered, HEADLINE_MAX) : "";
  let headline =
    answered && chosen && !isStateWord(chosen)
      ? chosen
      : cutWords(
          (ask ? a.question : a.short && !isStateWord(a.short) ? a.short : a.headline) || "",
          HEADLINE_MAX,
        );
  if (!headline || isStateWord(headline)) headline = FALLBACK_HEADLINE[a.state];
  const choices = ask && a.choices && !answered ? a.choices : undefined;
  // Answered: the question under the choice (unless the choice stands in for it).
  const question = answered && headline === chosen ? a.question : undefined;
  const detail = question
    ? cutWords(question, DETAIL_MAX)
    : !answered && a.detail
      ? cut(a.detail, DETAIL_MAX)
      : undefined;
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: {
          status: answered ? "notice" : STATUS[a.state],
          kind: "agent",
          ...(a.state === "failed" ? { surface: "black", mark: "cross" } : {}),
          ...(a.state === "done" || answered ? { mark: "check" } : {}),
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
      name: { type: "Label", props: { text: nameOf(a.project, working) } },
      ...(detail ? { detail: { type: "Detail", props: { text: detail } } } : {}),
    },
  } as WidgetSpec;
}

/**
 * An agent's id as an item's id: itself when it fits the element's ids (a session's UUID does),
 * else a digest of it (`x-` and 34 hex digits): stable for the agent's life, never its text.
 */
export function entityId(id: string): string {
  return ENTITY_ID.test(id)
    ? id
    : `x-${createHash("sha256").update(id).digest("hex").slice(0, 34)}`;
}

/** The agent as an item of the grid: its widget (`agentWidget`) folded to the item's fields. */
export function gridItem(id: string, a: AgentView, working = 0): EntityItem {
  const el = agentWidget(a, working).elements as Record<string, { props: Record<string, unknown> }>;
  const root = el.widget!.props as Pick<EntityItem, "status" | "mark" | "since">;
  return {
    id: entityId(id),
    name: el.name!.props.text as string,
    headline: el.headline!.props.text as string,
    status: root.status,
    ...(root.mark ? { mark: root.mark } : {}),
    ...(root.since !== undefined ? { since: root.since } : {}),
  };
}

/**
 * The grid's order: asks, failed, done, at work, quiet (`attentionTier`; an answered ask ranks
 * with the quiet ones), the older first among equals (by when its state began, then by arrival);
 * `fixed`: by arrival. Returns the entries in that order.
 */
export function gridOrder<T extends { a: AgentView & { place: number }; item: EntityItem }>(
  entries: readonly T[],
  order: WidgetOrder = "attention",
): T[] {
  const tier = (e: T) =>
    order === "fixed"
      ? 0
      : attentionTier({
          id: e.item.id,
          status: e.item.status,
          ...(e.item.mark ? { mark: e.item.mark } : {}),
          settled: isAnswered(e.a),
        });
  return [...entries].sort(
    (x, y) =>
      tier(x) - tier(y) ||
      (order === "fixed" ? 0 : x.a.since - y.a.since) ||
      x.a.place - y.a.place ||
      (x.item.id < y.item.id ? -1 : x.item.id > y.item.id ? 1 : 0),
  );
}

/**
 * A live view's filter (#307, epic #305): which agents a grid shows. The view is
 * `{ kind: "agent", where }`; only `agent` is built. Without `parent` it holds top-level agents
 * only; with one, that agent's subagents.
 */
export interface AgentWhere {
  project?: string;
  parent?: string;
  source?: string;
}

/** Whether an agent on the screen (not put away) is one a filter names. */
export function matches(a: AgentView & { hidden?: boolean }, where: AgentWhere): boolean {
  if (a.hidden) return false;
  if (where.parent !== undefined ? a.parent !== where.parent : a.parent !== undefined) return false;
  if (where.project !== undefined && a.project !== where.project) return false;
  if (where.source !== undefined && a.source !== where.source) return false;
  return true;
}

/** The filter's canonical text: its keys in one order, unset ones left out. */
const whereKey = (where: AgentWhere) =>
  JSON.stringify({
    kind: "agent",
    where: {
      ...(where.project !== undefined ? { project: where.project } : {}),
      ...(where.parent !== undefined ? { parent: where.parent } : {}),
      ...(where.source !== undefined ? { source: where.source } : {}),
    },
  });
const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * A project's grid's widget id (the view `grid`, #307): `agents-p-` and 16 hex digits of a
 * digest of the project's name, so any name (odd characters, long, two that share a start) has
 * its own, stable id that never holds the name itself. No agent's widget can have it (theirs
 * are `agent-<id>`).
 */
export const projectGridId = (project: string) => `agents-p-${digest(project)}`;
/** An asked view's widget id: `agents-v-` and a digest of its filter (the same filter, one id). */
export const viewId = (where: AgentWhere) => `agents-v-${digest(whereKey(where))}`;
/** A filter in words, for an answer: `project "openshrimp", source "claude-code"`. */
export const describe = (where: AgentWhere) =>
  Object.entries(where)
    .map(([k, v]) => `${k} "${v}"`)
    .join(", ") || "all agents";
/** A grid of the agents: a project's, an asked view, or the single grid from before #307. */
export const isGridId = (id: string) => id === GRID_ID || id.startsWith("agents-");

/** An agent as an item of a grid. */
interface Entry {
  id: string;
  a: AgentView & { place: number };
  item: EntityItem;
}

/** A grid of agents on the screen (#307): a filter the hub keeps current. */
interface Grid {
  /** Its widget id. */
  id: string;
  where: AgentWhere;
  /** `project`: one of the view `grid`'s own; `asked`: an assistant asked for it (`showView`). */
  by: "project" | "asked";
  /** The finished items it showed (`id@since`): a finish not among them is news. */
  newsShown: Set<string>;
  /** The agents it shows now (`allot`): what "on the screen" means. */
  shows: Set<string>;
  /** An asked view put away: it stays on the shelf until brought back (`onShelf`). */
  shelved?: boolean;
  /** When it was asked for. */
  at: number;
}

const newGrid = (id: string, where: AgentWhere, by: Grid["by"], at: number): Grid => ({
  id,
  where,
  by,
  newsShown: new Set(),
  shows: new Set(),
  at,
});

/**
 * Which agents each grid shows: **at most {@link GRID_SHOWN_MAX} items over all grids
 * together** (the device's memory: every grid's content is on the device, on the shelf and
 * waiting too; docs/agents/hub.md, "Memory"). In this order: each asked view on the screen its
 * most urgent agent (at most {@link VIEWS_MAX} of them), then each project's grid its most urgent
 * one (by their most urgent), then the places left by attention over all of them (`gridOrder`).
 * So every project's grid has its first item before an asked view gets a second. An asked view
 * on the shelf takes none of the places: it keeps its most urgent agent, so it stays on the shelf
 * to be brought back (at most {@link VIEWS_MAX} items more). A grid past the places (more than 12
 * grids) waits. Returns each grid's agents in its order.
 */
export function allot(
  wanted: readonly { g: { id: string; by: string }; all: Entry[]; shelved?: boolean }[],
  order: WidgetOrder = "attention",
): Map<string, Entry[]> {
  const out = new Map<string, Entry[]>();
  let left = GRID_SHOWN_MAX;
  const live = wanted.filter((w) => w.all.length);
  for (const w of live) if (w.shelved) out.set(w.g.id, [w.all[0]!]);
  const firsts = (by: string) =>
    gridOrder(
      live.filter((w) => w.g.by === by && !w.shelved).map((w) => ({ ...w.all[0]!, w })),
      order,
    );
  const rest: (Entry & { gid: string })[] = [];
  for (const f of [...firsts("asked"), ...firsts("project")]) {
    if (left <= 0) break;
    left--;
    out.set(f.w.g.id, [f.w.all[0]!]);
    for (const e of f.w.all.slice(1)) rest.push({ ...e, gid: f.w.g.id });
  }
  for (const e of gridOrder(rest, order)) {
    if (left <= 0) break;
    left--;
    out.get(e.gid)!.push(e);
  }
  for (const [id, list] of out) out.set(id, gridOrder(list, order));
  return out;
}

/** A finished item that is news: done or failed, not an answered ask (that one is settled). */
const isNewsItem = (a: AgentView) => finished(a.state);

/**
 * The grid's own status: `notice` while it holds news, else `working` while an agent works or
 * asks (its ask is a widget of its own), else `calm`. Never `needs-you` (the catalog's rule).
 */
function gridStatus(agents: readonly AgentView[]): Status {
  if (agents.some(isNewsItem)) return "notice";
  if (agents.some((a) => a.state === "working" || (a.state === "needs-you" && !isAnswered(a))))
    return "working";
  return "calm";
}

/** The longest grid name (`Entities.name`, the catalog's 24). */
export const GRID_NAME_MAX = 24;

/** What a grid stands for (`Entities.count`, #316's review): all its agents, not those it sends. */
export interface GridCount {
  n: number;
  question?: number;
  cross?: number;
  check?: number;
}

/** The count of a grid's agents (its items' badges: an ask's question, a mark). */
export function gridCount(items: readonly EntityItem[]): GridCount {
  const c: GridCount = { n: items.length };
  for (const i of items) {
    const b = i.mark ?? (i.status === "needs-you" ? "question" : undefined);
    if (b === "question" || b === "cross" || b === "check") c[b] = (c[b] ?? 0) + 1;
  }
  return c;
}

/**
 * The grid widget: one Entities element with the items in the order given. `name` (#316): which
 * grid it is, for the one-line form below a half ("openshrimp 2"), cut to the catalog's 24;
 * `count`: what it stands for there (the shared cap may send fewer items). Both are new props a
 * device from before #316 ignores, so it draws the grid as it did.
 */
export function gridWidget(
  items: EntityItem[],
  status: Status,
  name?: string,
  count?: GridCount,
): WidgetSpec {
  const t = name?.trim();
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: { type: "Widget", props: { status, kind: "agent" }, children: ["agents"] },
      agents: {
        type: "Entities",
        props: {
          items,
          ...(t ? { name: cut(t, GRID_NAME_MAX) } : {}),
          ...(count ? { count } : {}),
        },
      },
    },
  } as WidgetSpec;
}

interface Known extends AgentView {
  /** It left the screen while finished (by itself or dismissed): another "done" keeps it away. */
  left: boolean;
  /** The ask's answer, once the user gave it on a device. The first answer stays. */
  answer?: { value: string; label: string; choice: 0 | 1 };
  /**
   * Its place in the stack: a counter taken each time its widget is added to the screen (first
   * shown, or shown again after it left), so a restart puts the widgets back in the same order.
   */
  place: number;
  /** Its widget is off the screen (left, or dismissed) until a report shows it again. */
  hidden: boolean;
  /** When the hub last heard from it (ms): the silence timer counts from here. */
  heard: number;
  /** A finished agent leaves at this time (ms); unset while none is due. */
  leaveAt?: number;
  /**
   * The key of the headline job its turn waits for or got (`Headlines.job`: a digest of the job,
   * never its text), in memory only; the short headline is the one made for it. Unset: no job
   * (the headline fits, or none was made).
   */
  turn?: string;
  /** The short headline was made from the prompt (kept in the document, see `load`). */
  shortFrom?: JobFrom;
}

const Ms = z.number().int().nonnegative().max(MAX_MS);
const Str = z.string().max(400);
/**
 * An agent's document in the data dir. Version 1; `place` came with #85's review (a document
 * without one is put back by `heard`, before the others).
 */
/** The format of a (top-level) agent's document this hub writes. */
const STORED_FORMAT = 1;
/**
 * A subagent's document (#306): format 2, so the release before (which reads 1) skips it
 * instead of showing a subagent as an agent of its own. This hub reads both.
 */
const STORED_FORMAT_CHILD = 2;
const Stored = z.object({
  v: z.union([z.literal(STORED_FORMAT), z.literal(STORED_FORMAT_CHILD)]),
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
  place: z.number().int().nonnegative().optional(),
  /** The cheap model's headline for the shown text (#185); older hubs drop it. */
  short: z.string().max(HEADLINE_MAX).optional(),
  /** `"prompt"`: `short` was made from the turn's prompt (#209), which is not kept. */
  shortFrom: z.enum(["prompt", "headline"]).optional(),
  /** The integration (#306); the release before drops it. */
  source: z.string().max(SOURCE_MAX).optional(),
  /** The parent of a subagent (#306): only in format 2. */
  parent: AgentId.optional(),
});

const docName = (id: string) => `agent-${id}`;

/** An asked view's document (#307): its filter, `agents-v-<digest>.json` beside the agents. */
const StoredView = z.object({
  v: z.literal(1),
  kind: z.literal("agent"),
  where: z.strictObject({
    project: z.string().min(1).max(200).optional(),
    parent: AgentId.optional(),
    source: z.string().min(1).max(SOURCE_MAX).optional(),
  }),
  at: Ms,
});

/** The agent's widget, or why the screen can't show it. */
function showable(a: AgentView): WidgetSpec | string {
  try {
    const spec = agentWidget(a);
    const valid = validateWidget(spec);
    if (valid.ok) return spec;
    const issue = valid.issues.find((i) => i.severity === "error");
    return `not a widget the screen can show: ${issue?.message ?? "invalid"}`;
  } catch (e) {
    return `not a widget the screen can show: ${(e as Error).message}`;
  }
}

/** The document of an agent, its keys always in this order (so equal agents give equal text). */
function docOf(a: Known): z.input<typeof Stored> {
  return {
    v: a.parent !== undefined ? STORED_FORMAT_CHILD : STORED_FORMAT,
    state: a.state,
    project: a.project,
    ...(a.source !== undefined ? { source: a.source } : {}),
    ...(a.parent !== undefined ? { parent: a.parent } : {}),
    ...(a.headline !== undefined ? { headline: a.headline } : {}),
    ...(a.detail !== undefined ? { detail: a.detail } : {}),
    ...(a.question !== undefined ? { question: a.question } : {}),
    ...(a.choices !== undefined ? { choices: a.choices } : {}),
    since: a.since,
    left: a.left,
    ...(a.answer !== undefined ? { answer: a.answer } : {}),
    hidden: a.hidden,
    heard: a.heard,
    ...(a.leaveAt !== undefined ? { leaveAt: a.leaveAt } : {}),
    place: a.place,
    ...(a.short !== undefined ? { short: a.short } : {}),
    ...(a.short !== undefined && a.shortFrom === "prompt" ? { shortFrom: a.shortFrom } : {}),
  };
}

/** A document's text without `heard`: what decides whether it must be written again. */
const bodyOf = (a: Known) => JSON.stringify({ ...docOf(a), heard: 0 });

/** Agent reports → widgets in the hub. */
export class Agents {
  private readonly known = new Map<string, Known>();
  private readonly expiry = new Map<string, () => void>();
  private readonly leaving = new Map<string, () => void>();
  /** An ask just answered: its settled widget comes after the device's "got it". */
  private readonly answering = new Map<string, () => void>();
  private readonly warnedOld = new Set<string>();
  private readonly doneAfterMs: number;
  private readonly log: Log;
  private readonly store: DocStore | undefined;
  private readonly headlines: Headlines | undefined;
  /** Per agent what its document holds (without `heard`) and the `heard` written with it. */
  private readonly saved = new Map<string, { body: string; heard: number }>();
  /** The next stack place (see `Known.place`). */
  private nextPlace = 0;
  private readonly off: () => void;
  private closed = false;
  /** One widget per agent, or one grid per project (`AgentsView`). */
  readonly view: AgentsView;
  /** The grid's order (`gridOrder`); the stack's is the hub's (order.ts). */
  private readonly order: WidgetOrder;
  /** Widgets this class dismissed whose `gone` has not come yet: not the user's dismissal. */
  private readonly dropping = new Set<string>();
  /** The view `grid`: one grid per project with agents on the screen, by widget id (#307). */
  private readonly grids = new Map<string, Grid>();
  /** The views an assistant asked for (`showView`, #307), by widget id, in the order asked. */
  private readonly asked = new Map<string, Grid>();
  /** The asked view being put away right now (`gridHidden`). */
  private hiding: string | null = null;
  /** Each asked view's end, {@link VIEW_TTL_MS} after it was asked for. */
  private readonly viewEnds = new Map<string, () => void>();
  /** Subagents stopped just now ({@link STOPPED_MS}): until when their reports are refused. */
  private readonly stopped = new Map<string, number>();

  constructor(
    private readonly hub: Hub,
    private readonly clock: Clock,
    opts: {
      doneAfterMs?: number;
      log?: Log;
      store?: DocStore;
      headlines?: Headlines;
      view?: AgentsView;
      order?: WidgetOrder;
    } = {},
  ) {
    this.doneAfterMs = opts.doneAfterMs ?? DONE_AFTER_MS;
    this.log = opts.log ?? (() => {});
    this.store = opts.store;
    this.headlines = opts.headlines;
    this.view = opts.view ?? "each";
    this.order = opts.order ?? "attention";
    this.headlines?.use({
      wanted: (id, key) => {
        const a = this.known.get(id);
        return !!a && !a.hidden && a.turn === key;
      },
      apply: (id, key, headline, from) => this.applyShort(id, key, headline, from),
    });
    this.off = hub.onWidgetEvent((e) => {
      if (e.owner !== AGENTS_OWNER) return;
      // Its own dismissals (an ask that closed, the grid's last agent left) change nothing.
      if (e.kind === "gone" && this.dropping.delete(e.id)) return;
      const g = this.grids.get(e.id) ?? this.asked.get(e.id);
      if (g && e.kind === "gone") return this.gridGone(g);
      if (g && e.kind === "hidden") return this.gridHidden(g);
      if (isGridId(e.id)) return;
      // An agent's own widget on the shelf (ADR 0017): it stays live, nothing changes here.
      if (e.kind === "hidden") return;
      if (!e.id.startsWith("agent-")) return;
      const id = e.id.slice("agent-".length);
      const a = this.known.get(id);
      if (!a) return;
      if (e.kind === "gone") {
        a.hidden = true;
        if (settled(a)) a.left = true;
        // Grid: dismissed from outside (an assistant): the agent leaves the grid too.
        if (this.view === "grid" || this.asked.size) this.render();
      }
      if (e.kind === "choose" && a.choices) {
        // The first answer counts: a poller that read it must never see another one.
        if (a.answer) {
          this.log(`agents: ${id} was answered already; a second answer is ignored`);
          return;
        }
        const choice = e.value === "1" ? 1 : 0;
        a.answer = { value: a.choices[choice], label: e.label, choice };
        // Its leave time starts with the answer and is saved with it: a restart inside the
        // got-it second still brings it back with a time to leave.
        this.leaveLater(id);
        this.settleLater(id);
      }
      this.save(id);
    });
    this.restore();
  }

  static widgetId(id: string): string {
    return `agent-${id}`;
  }

  /**
   * Whether the agent is to be on the screen: its widget is, or (grid) it is not put away (it
   * may still wait past the grid's places: see `shownNow`). Its place and the leave rules go
   * by this.
   */
  private onScreen(id: string): boolean {
    if (this.view === "each") return this.hub.has(Agents.widgetId(id));
    const a = this.known.get(id);
    return !!a && !a.hidden && this.hub.has(projectGridId(a.project));
  }

  /** Whether the screen shows the agent now: its widget, or (grid) an item of the grid or its ask. */
  private shownNow(id: string): boolean {
    if (this.hub.has(Agents.widgetId(id))) return true;
    for (const g of [...this.grids.values(), ...this.asked.values()])
      if (g.shows.has(id) && this.hub.has(g.id)) return true;
    return false;
  }

  /** The widget that shows the agent: its own, or (grid) its ask's while it asks, else the grid. */
  private widgetOf(id: string): string {
    const own = Agents.widgetId(id);
    if (this.view === "each" || this.hub.has(own)) return own;
    return projectGridId(this.known.get(id)?.project ?? "");
  }

  report(id: string, body: unknown): Result<{ widget: string }> {
    const idOk = AgentId.safeParse(id);
    if (!idOk.success) return { ok: false, error: idOk.error.issues[0]!.message };
    const parsed = AgentReport.safeParse(body);
    if (!parsed.success) {
      const i = parsed.error.issues[0]!;
      return { ok: false, error: `${i.path.join(".") || "body"}: ${i.message}` };
    }
    const prev = this.known.get(id);
    // A subagent stopped just now: a report it sent before its stop, overtaken (no log: a beat).
    // Only a subagent's report (a stop can come before its first one: the id was unknown then).
    const stoppedUntil = this.stopped.get(id);
    if (stoppedUntil !== undefined) {
      if (stoppedUntil <= this.clock.now()) this.stopped.delete(id);
      else if ((parsed.data.parent ?? prev?.parent) !== undefined)
        return { ok: false, error: `subagent "${id}" stopped; reports sent before are ignored` };
    }
    // A subagent (#306): its parent is fixed by its first report (a known agent never gains one
    // or changes it: its widget, its count and its removal hang on it) and is a top-level agent
    // (removal goes one level deep). It never asks on its own (the harness asks through its
    // parent's session): its needs-you is kept as working, without a question.
    if (prev && parsed.data.parent !== undefined && parsed.data.parent !== prev.parent)
      return {
        ok: false,
        error:
          prev.parent === undefined
            ? `parent: "${id}" is a top-level agent; a parent is said in an agent's first report`
            : `parent: "${id}"'s parent is "${prev.parent}"; it does not change`,
      };
    const parent = parsed.data.parent ?? prev?.parent;
    if (parent === id) return { ok: false, error: "parent: an agent is not its own parent" };
    const parentKnown = parent !== undefined ? this.known.get(parent) : undefined;
    if (!prev && parentKnown?.parent !== undefined)
      return {
        ok: false,
        error: `parent: "${parent}" is a subagent; name the top-level agent ("${parentKnown.parent}")`,
      };
    if (parent !== undefined && !parentKnown && parsed.data.project === undefined)
      return {
        ok: false,
        error: `parent: no agent "${parent}" is known; report it first, or say the project`,
      };
    const r =
      parent === undefined
        ? parsed.data
        : {
            ...parsed.data,
            state: parsed.data.state === "needs-you" ? ("working" as const) : parsed.data.state,
            question: undefined,
            choices: undefined,
          };
    const now = this.clock.now();
    const startedAt =
      r.startedAt === undefined
        ? undefined
        : typeof r.startedAt === "number"
          ? r.startedAt
          : Date.parse(r.startedAt);
    if (startedAt !== undefined && !(startedAt >= 0 && startedAt <= now + FUTURE_SLACK_MS))
      return { ok: false, error: "startedAt: from 1970 to a day from now" };
    const widget = Agents.widgetId(id);
    const old = r.project === undefined && r.label !== undefined;
    if (old && !this.warnedOld.has(id)) {
      this.warnedOld.add(id);
      this.log(
        `agents: ${id} reports the shape from before catalog version 2 ("label", no "headline"); it works in this version only: update its integration (openshrimp connect claude-code)`,
      );
    }
    const sameState = prev?.state === r.state;
    const wasShown = this.onScreen(id);
    // What of the prompt this hub takes (#209): a prompt it did not ask for is dropped here, and
    // with "off" a headline that is the prompt's first line is not taken either.
    const wanted = this.headlines?.wanted().source ?? "first-line";
    const prompt = wanted === "prompt" ? r.prompt : undefined;
    const fromPrompt = r.headline !== undefined && r.headlineFrom === "prompt";
    const headlineIn = wanted === "off" && fromPrompt ? "" : r.headline;
    const keep = <K extends "detail" | "question" | "choices">(k: K) =>
      r[k] === undefined && sameState ? prev[k] : r[k] || undefined;
    const next: Known = {
      state: r.state,
      project: old
        ? projectOf(r.label!)
        : (r.project ?? parentKnown?.project ?? prev?.project ?? parent!),
      ...((r.source ?? prev?.source) !== undefined ? { source: r.source ?? prev?.source } : {}),
      ...(parent !== undefined ? { parent } : {}),
      // Before #67 the detail stood in for the headline; it still does for such a report.
      headline: old
        ? r.detail || (sameState ? prev.headline : undefined)
        : headlineIn === ""
          ? undefined
          : headlineIn || prev?.headline,
      detail: old ? undefined : keep("detail"),
      question: r.state === "needs-you" ? keep("question") : undefined,
      choices: r.state === "needs-you" ? keep("choices") : undefined,
      since: startedAt ?? (prev && sameState ? prev.since : now),
      left: false,
      hidden: false,
      heard: now,
      leaveAt: sameState ? prev?.leaveAt : undefined,
      // A subagent is never shown on its own: it keeps its place (and its document stays put).
      place: prev && (wasShown || parent !== undefined) ? prev.place : this.nextPlace,
    };
    // The same ask repeated keeps its answer: any report while the answered ask is on the screen,
    // and one that does not carry the choices again after it left. A report that carries them
    // after it left (timed out or dismissed) asks again: a new ask, shown, waiting for an answer.
    const askedAgain = !!prev?.left && r.choices !== undefined;
    if (prev?.answer && sameState && prev.question === next.question && !askedAgain)
      next.answer = prev.answer;
    // It stays away after it left while it says the same: finished, or the same answered ask.
    if (prev && sameState && (finished(next.state) || next.answer)) next.left = prev.left;
    // The turn's headline job (#209): from the prompt when it brings one worth it, else from the
    // headline when a new one came (or the text changed); otherwise the turn goes on. The short
    // headline goes with its job: kept while the turn stays, else from the cache.
    const source = sourceOf(next);
    let job: Job | null = null;
    // A subagent's headline is its type or a short description: no job for the cheap model.
    if (!old && this.headlines && parent === undefined) {
      const fromHere =
        prompt !== undefined ? this.headlines.job("prompt", prompt, next.project) : null;
      const newTurn =
        prev?.turn === undefined ||
        r.headline !== undefined ||
        r.prompt !== undefined ||
        prev.headline !== next.headline ||
        prev.project !== next.project;
      if (fromHere) job = fromHere;
      else if (newTurn && next.headline)
        job = this.headlines.job("headline", next.headline, next.project);
      next.turn = job ? job.key : newTurn ? undefined : prev.turn;
    }
    if (next.turn !== undefined && next.turn === prev?.turn) {
      next.short = prev.short;
      next.shortFrom = prev.shortFrom;
    } else if (next.turn !== undefined) {
      next.short = this.headlines?.known(next.turn);
      if (next.short !== undefined && job) next.shortFrom = job.from;
    }
    if (next.short === undefined) delete next.short;
    if (next.short === undefined || next.turn === undefined) {
      delete next.shortFrom;
      if (next.turn === undefined) delete next.turn;
    }
    // Check the widget before keeping anything: a report the screen can't show is refused, never
    // written to the data dir.
    const spec = showable(next);
    if (typeof spec === "string") return { ok: false, error: spec };
    if (next.place === this.nextPlace) this.nextPlace++;
    this.known.set(id, next);
    this.expireLater(id);

    // A subagent: kept and timed, never shown on its own; its parent's count may change.
    if (parent !== undefined) {
      if (settled(next)) {
        if (!sameState || !this.leaving.has(id)) this.leaveLater(id);
      } else this.stayOn(id);
      this.save(id);
      this.refreshParent(parent);
      return { ok: true, widget: this.widgetOf(parent) };
    }

    // A finished agent that left stays away for another "done" (Claude Code's idle notification
    // after a Stop, a repeated hook).
    if (next.left && !wasShown) {
      next.hidden = true;
      this.save(id);
      return { ok: true, widget: this.widgetOf(id) };
    }
    if (settled(next)) {
      if (!sameState || !this.leaving.has(id)) this.leaveLater(id);
    } else this.stayOn(id);
    // The same answered ask inside the got-it second: the beat runs to its end, the settled
    // look comes with it (`settleLater`), not with this report.
    const inBeat = this.answering.has(id) && isAnswered(next);
    if (!inBeat) this.cancelSettle(id);
    this.save(id);
    if (inBeat) return { ok: true, widget };

    const shown =
      this.view === "grid" ? this.render() : this.showNow(id, next, this.widgetFor(id, next));
    this.views();
    // A text too long for the pane: ask for a short headline (never waited for; see headlines.ts).
    // Not while a question shows; a turn whose prompt job was not made (a cap, no device) keeps
    // the report's own text, since the prompt is gone. A headline job is asked for again.
    if (shown.ok && source && !old && next.short === undefined && next.turn !== undefined) {
      const again =
        job ??
        (prev?.turn === next.turn && next.headline
          ? this.headlines?.job("headline", next.headline, next.project)
          : null);
      if (again && again.key === next.turn) this.headlines?.request(id, again);
    }
    return shown.ok ? { ok: true, widget: this.widgetOf(id) } : shown;
  }

  /**
   * Show an agent's widget unless the screen has exactly this one already. `news: false`: only
   * its subagents' count changed, which wakes nothing.
   */
  private showNow(id: string, a: Known, spec: WidgetSpec, news?: false): Result<object> {
    const widget = Agents.widgetId(id);
    const current = this.hub.get(widget);
    if (current && JSON.stringify(current.spec) === JSON.stringify(spec)) return { ok: true };
    return this.hub.show(spec, {
      id: widget,
      owner: AGENTS_OWNER,
      ...(isAnswered(a) ? { quiet: true } : {}),
      ...(news === false ? { news } : {}),
    });
  }

  /** How many subagents of an agent work (not finished): the count in its byline (#306). */
  private workingCount(id: string): number {
    let n = 0;
    for (const a of this.known.values()) if (a.parent === id && !finished(a.state)) n++;
    return n;
  }

  /** The agent's widget with its subagents' count. */
  private widgetFor(id: string, a: AgentView): WidgetSpec {
    return agentWidget(a, this.workingCount(id));
  }

  /**
   * A subagent changed (came, finished, left): its parent's widget or item is drawn again when
   * its count changed, as no news (a subagent never wakes the screen).
   */
  private refreshParent(parent: string) {
    this.views();
    const p = this.known.get(parent);
    if (!p || p.hidden || this.answering.has(parent) || !this.onScreen(parent)) return;
    const shown =
      this.view === "grid"
        ? this.render()
        : this.showNow(parent, p, this.widgetFor(parent, p), false);
    if (!shown.ok) this.log(`agents: ${parent}'s count not shown: ${shown.error}`);
  }

  /**
   * Bring the screen up to date with the agents. Grid: each top-level agent on the screen that
   * asks has its own ask widget (`agentWidget`, as in `each`; one in its got-it beat is left
   * alone, it settles with `settleLater`), no other agent has one, and each project's grid holds
   * its agents in their order; a project without any has no grid. Any view (#307): an asked
   * view holds the agents its filter names. All grids together hold at most
   * {@link GRID_SHOWN_MAX} items (`allot`). `restoring`: the widgets come back with their age.
   * The first failure is returned; the rest still goes on.
   */
  private render(opts: { restoring?: boolean } = {}): Result<object> {
    const now = this.clock.now();
    let result: Result<object> = { ok: true };
    const fail = (r: Result<object>) => {
      if (!r.ok && result.ok) result = r;
    };
    const entries: Entry[] = [];
    const asks = new Set<string>();
    const ids = new Set<string>();
    const byPlace = [...this.known].sort((x, y) => x[1].place - y[1].place);
    for (const [id, a] of byPlace) {
      if (a.hidden) continue;
      const top = a.parent === undefined;
      const ask = Agents.widgetId(id);
      const beat = this.answering.has(id);
      if (this.view === "grid" && top && a.state === "needs-you" && (!isAnswered(a) || beat)) {
        asks.add(ask);
        const current = this.hub.get(ask);
        const spec = this.widgetFor(id, a);
        // Shown unless the screen has exactly this one, and also then while it is held for its
        // dismissal (answered, then the agent worked, then asked the same again inside the
        // got-it second): shown again, it stays and is asked anew (`Hub.show`), else it would go.
        const same = !!current && JSON.stringify(current.spec) === JSON.stringify(spec);
        if (!beat && (!same || this.dropping.has(ask))) {
          this.dropping.delete(ask);
          fail(
            this.hub.show(spec, {
              id: ask,
              owner: AGENTS_OWNER,
              ...(opts.restoring ? { since: Math.min(a.since, now) } : {}),
            }),
          );
        }
      }
      const item = gridItem(id, a, this.workingCount(id));
      // Two agent ids with one item id (a long id's digest, or an id that looks like one).
      if (ids.has(item.id)) {
        this.log(`agents: ${id} has the grid id of another agent; it is left out of the grid`);
        continue;
      }
      ids.add(item.id);
      entries.push({ id, a, item });
    }
    if (this.view === "grid")
      for (const id of this.hub.ids())
        if (id.startsWith("agent-") && !asks.has(id) && this.hub.get(id)?.owner === AGENTS_OWNER)
          this.drop(id);

    // The grids: one per project (the view `grid`), then the asked views.
    const wanted: { g: Grid; all: Entry[]; shelved?: boolean }[] = [];
    if (this.view === "grid") {
      const byProject = new Map<string, Entry[]>();
      for (const e of entries)
        if (e.a.parent === undefined) {
          const list = byProject.get(e.a.project) ?? [];
          list.push(e);
          byProject.set(e.a.project, list);
        }
      for (const [project, list] of byProject) {
        const id = projectGridId(project);
        let g = this.grids.get(id);
        if (!g) this.grids.set(id, (g = newGrid(id, { project }, "project", now)));
        wanted.push({ g, all: gridOrder(list, this.order) });
      }
    }
    for (const g of [...this.asked.values()]) this.viewOver(g);
    for (const g of this.asked.values()) {
      let all = gridOrder(
        entries.filter((e) => matches(e.a, g.where)),
        this.order,
      );
      // A session's subagents between two of them: the session itself, while it lives.
      if (!all.length && g.where.parent !== undefined) {
        const p = entries.find((e) => e.id === g.where.parent);
        if (p) all = [p];
      }
      wanted.push({ g, all, shelved: g.by === "asked" && this.onShelf(g) });
    }
    const allotted = allot(wanted, this.order);
    for (const { g, all } of wanted) fail(this.renderGrid(g, allotted.get(g.id) ?? [], now, all));
    // A project's grid without agents leaves; so does any grid of the agents' this hub does not
    // keep (the single grid before #307, after a change of the view).
    for (const [id, g] of this.grids)
      if (!wanted.some((w) => w.g === g)) {
        this.drop(id);
        this.grids.delete(id);
      }
    for (const id of this.hub.ids())
      if (
        isGridId(id) &&
        !this.grids.has(id) &&
        !this.asked.has(id) &&
        this.hub.get(id)?.owner === AGENTS_OWNER
      )
        this.drop(id);
    return result;
  }

  /**
   * One grid with the agents given (in its order): shown, changed or (without any) taken away.
   * Waking: a change is news only when an agent newly finished. An asked view put away stays on
   * the shelf (#307): while there it is never news and never a notice, which would bring it back.
   */
  private renderGrid(g: Grid, ordered: Entry[], now: number, all: Entry[]): Result<object> {
    g.shows = new Set(ordered.map((e) => e.id));
    if (!ordered.length) {
      this.drop(g.id);
      g.newsShown = new Set();
      // An asked view whose agents are all gone leaves like any widget: it is over. One of a
      // session's subagents lives as long as the session (it may be put away for now).
      const parent = g.where.parent;
      if (g.by === "asked" && !all.length && (parent === undefined || !this.known.has(parent)))
        this.endView(g);
      return { ok: true };
    }
    const shelved = g.by === "asked" && this.onShelf(g);
    const finishes = ordered.filter((e) => isNewsItem(e.a));
    const newsKeys = finishes.map((e) => `${e.item.id}@${e.a.since}`);
    let status = gridStatus(ordered.map((e) => e.a));
    if (shelved && status === "notice")
      status = ordered.some((e) => !settled(e.a)) ? "working" : "calm";
    const spec = gridWidget(
      ordered.map((e) => e.item),
      status,
      this.gridName(g),
      gridCount(all.map((e) => e.item)),
    );
    const current = this.hub.get(g.id);
    if (current && JSON.stringify(current.spec) === JSON.stringify(spec)) {
      g.newsShown = new Set(newsKeys);
      return { ok: true };
    }
    // News only when an agent newly finished: the rest (a headline, a move) wakes nothing.
    const news = !shelved && newsKeys.some((k) => !g.newsShown.has(k));
    // A new grid with news is as old as its latest finish (after a restart: the notice keeps it).
    const latest = Math.max(...finishes.map((e) => e.a.since));
    this.dropping.delete(g.id);
    const shown = this.hub.show(spec, {
      id: g.id,
      owner: AGENTS_OWNER,
      news,
      // Alive while an agent in it is not finished: put away, it is hidden, never dismissed
      // (ADR 0017); a grid of only finished agents is dismissed as any finished widget. An asked
      // view is alive while it lives: put away, it goes to the shelf.
      alive: g.by === "asked" || ordered.some((e) => !settled(e.a)),
      ...(!current && finishes.length ? { since: Math.min(latest, now) } : {}),
    });
    if (shown.ok) g.newsShown = new Set(newsKeys);
    return shown;
  }

  /**
   * A grid's name (#316, `Entities.name`): its project; an asked view's project, else its session's project
   * (a session's subagents), else its source. A view of every agent has none ("3 agents").
   */
  private gridName(g: Grid): string | undefined {
    const w = g.where;
    const parent = w.parent !== undefined ? this.known.get(w.parent) : undefined;
    return w.project ?? parent?.project ?? w.source;
  }

  /** An asked view is on the shelf: put away (being put away now), not brought back since. */
  private onShelf(g: Grid): boolean {
    if (!g.shelved) return false;
    if (this.hiding === g.id || this.hub.where(g.id) === "shelf") return true;
    // Brought back (by the user or `bring_back`): from now on it is a view on the screen.
    g.shelved = false;
    return false;
  }

  /** An asked view is over (its widget gone, or nothing left to show): forgotten, with its document. */
  private endView(g: Grid) {
    if (!this.asked.delete(g.id)) return;
    this.viewEnds.get(g.id)?.();
    this.viewEnds.delete(g.id);
    this.drop(g.id);
    if (!this.store || this.closed) return;
    try {
      this.store.delete(g.id);
    } catch (e) {
      this.log(`agents: the view ${g.id} not removed from the data dir: ${(e as Error).message}`);
    }
  }

  /**
   * The known projects with agents on the screen now (top-level), for an honest answer to a
   * filter that names nothing.
   */
  projects(): string[] {
    const out = new Set<string>();
    for (const a of this.known.values())
      if (a.parent === undefined && !a.hidden) out.add(a.project);
    return [...out].sort((x, y) => x.localeCompare(y));
  }

  /**
   * Show a live view of the agents a filter names (#307: the assistant's `show_agents`): a grid
   * the hub keeps current, without a model call. The same filter again gives the same widget
   * (brought back if it was put away). With the view `grid`, a filter of a project alone is
   * that project's own grid. It leaves like any widget (dismissed, or when no agent is left in
   * it), and once put away it stays on the shelf until brought back. A filter that names no
   * agent on the screen is refused with the known projects; a project is matched without regard
   * to case when no name matches exactly.
   */
  showView(input: AgentWhere): Result<{ id: string; agents: number; replaced?: string }> {
    const where: AgentWhere = {};
    for (const k of ["project", "parent", "source"] as const) {
      if (input[k] === undefined) continue;
      const v = input[k].trim();
      if (!v) return { ok: false, error: `${k}: only blanks; name one or leave it out` };
      where[k] = v;
    }
    if (!Object.keys(where).length && this.view === "grid")
      return {
        ok: false,
        error:
          "The project grids already show every agent. Name a project, a session (parent, for its subagents) or a source.",
      };
    const projects = this.projects();
    if (where.project !== undefined && !projects.includes(where.project)) {
      const same = projects.find((p) => p.toLowerCase() === where.project!.toLowerCase());
      if (same) where.project = same;
    }
    const n = [...this.known.values()].filter((a) => matches(a, where)).length;
    // A session's subagents: a view while the session is on the screen, also between two.
    const session = where.parent !== undefined ? this.known.get(where.parent) : undefined;
    const sessionOn = !!session && !session.hidden && session.parent === undefined;
    if (!n && !sessionOn) {
      const named = Object.keys(where).length ? describe(where) : "";
      const known = projects.length
        ? `Projects with agents on the screen: ${projects.join(", ")}.`
        : "No agent is on the screen now.";
      return { ok: false, error: `No agent matches ${named || "an empty filter"}. ${known}` };
    }
    // The view `grid` shows a project's agents already: that grid, not a second one.
    const own =
      this.view === "grid" && where.project !== undefined && !where.parent && !where.source
        ? projectGridId(where.project)
        : null;
    if (own && this.hub.has(own)) {
      if (this.hub.where(own) !== "screen") this.hub.bringBack(own);
      return { ok: true, id: own, agents: n };
    }
    const id = viewId(where);
    const now = this.clock.now();
    let g = this.asked.get(id);
    let replaced: string | undefined;
    if (!g) {
      // At most VIEWS_MAX: a new one takes the place of the oldest on the shelf, else of the
      // oldest not on the screen; never of one the user sees.
      if (this.asked.size >= VIEWS_MAX) {
        const byAge = [...this.asked.values()].sort((x, y) => x.at - y.at);
        const at = (g: Grid) => this.hub.where(g.id);
        const old = byAge.find((g) => at(g) === "shelf") ?? byAge.find((g) => at(g) !== "screen");
        if (!old)
          return {
            ok: false,
            error: `${VIEWS_MAX} views are on the screen (${byAge.map((g) => describe(g.where)).join("; ")}); put one away first.`,
          };
        replaced = describe(old.where);
        this.endView(old);
      }
      this.asked.set(id, (g = newGrid(id, where, "asked", now)));
    }
    // Asked for (again): its day starts now.
    g.at = now;
    this.saveView(g);
    this.endViewLater(g);
    g.shelved = false;
    const shown = this.render();
    if (!this.hub.has(id)) return shown.ok ? { ok: false, error: "the view is empty" } : shown;
    if (this.hub.where(id) !== "screen") this.hub.bringBack(id);
    return { ok: true, id, agents: n, ...(replaced !== undefined ? { replaced } : {}) };
  }

  /**
   * The asked view ends {@link VIEW_TTL_MS} after it was asked for, by the wall clock: looked at
   * on every render and at least hourly (a timer is never longer, so a clock stepped either way
   * is noticed within the hour). A start in the future (a clock stepped back) counts from now.
   */
  private endViewLater(g: Grid) {
    this.viewEnds.get(g.id)?.();
    if (this.viewOver(g)) return;
    const left = g.at + VIEW_TTL_MS - this.clock.now();
    this.viewEnds.set(
      g.id,
      this.clock.later(Math.min(Math.max(0, left), VIEW_CHECK_MS), () => {
        this.viewEnds.delete(g.id);
        if (this.asked.get(g.id) === g && !this.viewOver(g)) this.endViewLater(g);
      }),
    );
  }

  /** Whether an asked view's day is over (then it is ended); a start in the future is now. */
  private viewOver(g: Grid): boolean {
    const now = this.clock.now();
    if (g.at > now) {
      g.at = now;
      this.saveView(g);
    }
    if (now - g.at < VIEW_TTL_MS) return false;
    if (this.asked.get(g.id) === g) this.endView(g);
    return true;
  }

  private saveView(g: Grid) {
    if (!this.store || this.closed) return;
    try {
      this.store.set(g.id, { v: 1, kind: "agent", where: g.where, at: g.at });
    } catch (e) {
      this.log(`agents: the view ${g.id} not saved: ${(e as Error).message}`);
    }
  }

  /** The asked views kept in the data dir (`view-…` is no agent: older hubs pass them by). */
  private restoreViews() {
    let names: string[] = [];
    try {
      names = this.store!.names();
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.startsWith("agents-v-")) continue;
      let doc: unknown;
      try {
        doc = this.store!.get(name);
      } catch (e) {
        this.log(`agents: ${name} not read (${(e as Error).message}); skipped`);
        continue;
      }
      const parsed = StoredView.safeParse(doc);
      if (!parsed.success || viewId(parsed.data.where) !== name) {
        this.log(`agents: ${name} is not a view the hub saved; skipped`);
        continue;
      }
      const g = newGrid(name, parsed.data.where, "asked", parsed.data.at);
      this.asked.set(name, g);
      // Its day over while the hub was down: it ends (and its document goes) as it would have.
      this.viewOver(g);
    }
    // Never more than VIEWS_MAX (documents from elsewhere): the newest stay.
    const newest = [...this.asked.values()].sort((x, y) => y.at - x.at);
    for (const g of newest.slice(VIEWS_MAX)) this.endView(g);
    for (const g of newest.slice(0, VIEWS_MAX)) this.endViewLater(g);
  }

  /** Take one of its widgets off the screen; its `gone` is then not taken for the user's. */
  private drop(widget: string) {
    if (!this.hub.has(widget) || this.dropping.has(widget)) return;
    this.dropping.add(widget);
    if (!this.hub.dismiss(widget, AS_AGENTS).ok) this.dropping.delete(widget);
  }

  /**
   * A project's grid was dismissed (on the device, or by an assistant): the agents it showed
   * leave the screen until they report again, the finished ones (and answered asks) for good, as
   * dismissing each one's widget did. An agent with an open ask keeps it and its item: the grid
   * comes back with them, and with those that waited past its places (never seen, so not
   * dismissed). An asked view dismissed is over; its agents are not touched.
   */
  private gridGone(g: Grid) {
    g.newsShown = new Set();
    if (g.by === "asked") {
      this.endView(g);
      return;
    }
    for (const id of g.shows) {
      const a = this.known.get(id);
      if (!a || a.hidden || (a.state === "needs-you" && !isAnswered(a))) continue;
      a.hidden = true;
      if (settled(a)) a.left = true;
      this.save(id);
    }
    const shown = this.render();
    if (!shown.ok) this.log(`agents: the grid not shown again: ${shown.error}`);
  }

  /**
   * A grid goes to the shelf (ADR 0017: put away while alive; told before it goes). A project's
   * grid: its finished agents (and answered asks) leave for good, as dismissing the grid lets them
   * go, and the grid is drawn again without them, so the shelf holds only agents at work or
   * quiet; it comes back by itself when one of them finishes, fails or asks. An asked view: drawn
   * so it stays there (`renderGrid`) until it is brought back on purpose.
   */
  private gridHidden(g: Grid) {
    if (g.by === "asked") {
      g.shelved = true;
      this.hiding = g.id;
      try {
        const shown = this.render();
        if (!shown.ok) this.log(`agents: the view not drawn again: ${shown.error}`);
      } finally {
        this.hiding = null;
      }
      return;
    }
    for (const id of g.shows) {
      const a = this.known.get(id);
      if (!a || a.hidden || !settled(a)) continue;
      a.hidden = true;
      a.left = true;
      this.save(id);
    }
    const shown = this.render();
    if (!shown.ok) this.log(`agents: the grid not drawn again: ${shown.error}`);
  }
  /**
   * The cheap model's headline arrived (`headlines.ts`): it replaces the shown text only while
   * the agent still shows the text it was made for, and is kept with it in the agent's document.
   */
  private applyShort(id: string, key: string, headline: string, from: JobFrom) {
    const a = this.known.get(id);
    if (!a || a.turn !== key || a.short === headline) return;
    const next: Known = { ...a, short: headline, shortFrom: from };
    const spec = showable(next);
    if (typeof spec === "string") return;
    a.short = headline;
    a.shortFrom = from;
    this.save(id);
    // Hidden, or the answered ask's got-it beat (its settled look comes with `settleLater`).
    if (a.hidden || !this.onScreen(id) || this.answering.has(id)) return;
    const shown = this.view === "grid" ? this.render() : this.showNow(id, a, this.widgetFor(id, a));
    this.views();
    if (!shown.ok) this.log(`agents: ${id}'s short headline not shown: ${shown.error}`);
  }

  /** What `GET /api/agents/:id` answers: null for an agent the hub does not know. */
  status(id: string): {
    widget: string;
    state: AgentState;
    shown: boolean;
    answer?: Known["answer"];
    source?: string;
    parent?: string;
  } | null {
    const a = this.known.get(id);
    if (!a) return null;
    // A subagent shows as its parent's count: its parent's widget, shown as its parent is.
    const on = a.parent ?? id;
    return {
      widget: this.widgetOf(on),
      state: a.state,
      shown: this.known.has(on) && this.shownNow(on),
      ...(a.answer ? { answer: a.answer } : {}),
      ...(a.source !== undefined ? { source: a.source } : {}),
      ...(a.parent !== undefined ? { parent: a.parent } : {}),
    };
  }

  /**
   * Remove an agent (its integration said goodbye, or it was silent too long), and with it its
   * subagents (#306: they go with their parent). A subagent's parent is drawn again with its new
   * count. Returns whether the screen showed it.
   */
  remove(id: string): boolean {
    const a = this.known.get(id);
    // A subagent stopped, or an id not known yet (a stop that came before the first report): its
    // late reports are refused for a while (only those with a parent, see `report`).
    if (a?.parent !== undefined || !a) {
      const now = this.clock.now();
      for (const [k, until] of this.stopped) if (until <= now) this.stopped.delete(k);
      this.stopped.delete(id);
      this.stopped.set(id, now + STOPPED_MS);
      for (const k of this.stopped.keys()) {
        if (this.stopped.size <= STOPPED_MAX) break;
        this.stopped.delete(k);
      }
    }
    for (const [k, c] of [...this.known]) if (c.parent === id) this.removeOne(k);
    const shown = this.removeOne(id);
    if (a?.parent !== undefined) this.refreshParent(a.parent);
    return shown;
  }

  private removeOne(id: string): boolean {
    const child = this.known.get(id)?.parent !== undefined;
    const wasShown = !child && this.shownNow(id);
    this.known.delete(id);
    this.headlines?.forget(id);
    this.forget(id);
    this.warnedOld.delete(id);
    this.expiry.get(id)?.();
    this.expiry.delete(id);
    this.stayOn(id);
    this.cancelSettle(id);
    if (child) return false;
    if (this.view === "grid") {
      this.render();
      return wasShown;
    }
    const gone = this.hub.dismiss(Agents.widgetId(id), AS_AGENTS).ok;
    this.views();
    return gone;
  }

  /**
   * One widget per agent: the asked views (#307) follow every change (with the view `grid`,
   * `render` draws them with the rest).
   */
  private views() {
    if (this.view !== "each" || !this.asked.size) return;
    const shown = this.render();
    if (!shown.ok) this.log(`agents: a view not drawn: ${shown.error}`);
  }

  /** Stop the timers (the hub is closing). */
  close() {
    this.closed = true;
    this.off();
    for (const cancel of [
      ...this.expiry.values(),
      ...this.leaving.values(),
      ...this.answering.values(),
      ...this.viewEnds.values(),
    ])
      cancel();
    this.viewEnds.clear();
    this.expiry.clear();
    this.leaving.clear();
    this.answering.clear();
  }

  /**
   * An ask was just answered on a device: after the device's "got it" (`ANSWERED_MS`) its
   * widget settles (`agentWidget`: calm, the choice with the check, dismissible), without
   * waiting for the agent's next report, and it leaves by itself like a finished agent.
   */
  private settleLater(id: string) {
    this.cancelSettle(id);
    this.answering.set(
      id,
      this.clock.later(ANSWERED_MS, () => {
        this.answering.delete(id);
        const a = this.known.get(id);
        const widget = Agents.widgetId(id);
        if (!a || !isAnswered(a) || !this.hub.has(widget)) return;
        if (this.view === "grid") {
          // The ask closes; the answer stays as the agent's item (done, with the choice).
          const shown = this.render();
          if (!shown.ok) this.log(`agents: ${id} not settled: ${shown.error}`);
          if (!this.leaving.has(id)) this.leaveLater(id);
          this.save(id);
          return;
        }
        const shown = this.hub.show(this.widgetFor(id, a), {
          id: widget,
          owner: AGENTS_OWNER,
          quiet: true,
        });
        if (!shown.ok) this.log(`agents: ${id} not settled: ${shown.error}`);
        if (!this.leaving.has(id)) this.leaveLater(id);
        this.save(id);
        this.views();
      }),
    );
  }

  private cancelSettle(id: string) {
    this.answering.get(id)?.();
    this.answering.delete(id);
  }

  /**
   * (Re)start the silence timer of an agent: {@link AGENT_TTL_MS} after it was last heard
   * ({@link CHILD_TTL_MS} for a subagent).
   */
  private expireLater(id: string) {
    this.expiry.get(id)?.();
    const a = this.known.get(id);
    const heard = a?.heard ?? this.clock.now();
    const ttl = a?.parent !== undefined ? CHILD_TTL_MS : AGENT_TTL_MS;
    this.expiry.set(
      id,
      this.clock.later(Math.max(0, heard + ttl - this.clock.now()), () => this.remove(id)),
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
      // A finished subagent: nothing of it shows; it is forgotten.
      if (this.known.get(id)?.parent !== undefined) {
        this.leaving.delete(id);
        this.remove(id);
        return;
      }
      const project = this.known.get(id)?.project ?? "";
      const widget = this.view === "grid" ? projectGridId(project) : Agents.widgetId(id);
      // Grid: only its project's last agent waits (its leaving takes the grid away); the others
      // leave the grid under the user's eyes, as items come and go anyway.
      const last =
        this.view === "each" ||
        ![...this.known].some(
          ([k, o]) => k !== id && !o.hidden && o.parent === undefined && o.project === project,
        );
      if (last && this.hub.fullScreen() === widget) {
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
      if (this.view === "grid") {
        if (a) a.hidden = true;
        this.render();
      } else {
        this.hub.dismiss(widget, AS_AGENTS);
        this.views();
      }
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
   * A failed write is logged and the hub carries on: the agent lives in memory as before. Its old
   * document is removed then (when it can be), so a restart forgets the agent rather than bring
   * back an older state of it. (Over the cap cannot happen for a report the API took: texts are
   * capped and cleaned, see `clean`; it is handled the same way all the same.)
   */
  private save(id: string) {
    const a = this.known.get(id);
    if (!this.store || this.closed || !a) return;
    const body = bodyOf(a);
    const last = this.saved.get(id);
    if (last && last.body === body && a.heard - last.heard < HEARD_SAVE_MS) return;
    try {
      this.store.set(docName(id), docOf(a));
      this.saved.set(id, { body, heard: a.heard });
    } catch (e) {
      const why = e instanceof TooLargeError ? "too large" : (e as Error).message;
      this.log(`agents: ${id} not saved (${why}); its old document is removed`);
      this.forget(id);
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
   * Read one saved agent: the agent, or why it can't come back. A document that is readable but
   * wrong (not the schema, dated in the future, a widget the screen can't show) is set aside as
   * `<name>.json.corrupt-<time>`; one that can't be read at all (permissions, an I/O error) is
   * left where it is for a human, and logged. Never throws: one bad document must not stop the
   * hub.
   */
  private load(name: string, now: number): Known | null {
    const id = name.slice("agent-".length);
    const aside = (why: string) => {
      try {
        this.store!.setAside(name, why);
      } catch (e) {
        this.log(`agents: ${name} ${why}, and not set aside: ${(e as Error).message}`);
      }
      return null;
    };
    let doc: unknown;
    try {
      doc = this.store!.get(name);
    } catch (e) {
      this.log(`agents: ${name} not read (${(e as Error).message}); left as it is, skipped`);
      return null;
    }
    if (doc === undefined) return null;
    // A newer hub's document (this one went back to the release before): never set aside.
    const newer = newerFormat(doc, STORED_FORMAT_CHILD);
    if (newer !== null) {
      this.log(`agents: ${newerWords(name, doc, newer, STORED_FORMAT_CHILD)}, skipped`);
      return null;
    }
    const parsed = Stored.safeParse(doc);
    if (!AgentId.safeParse(id).success || !parsed.success)
      return aside("is not an agent the hub saved");
    const { v: _, place, short, shortFrom, ...rest } = parsed.data;
    const a: Known = { ...rest, place: place ?? -1 };
    // A short headline comes back with its turn. One made from the headline: its job's key, and
    // the cache learns it. One made from the prompt (which is not kept): a key of its own, so
    // the rest of the turn keeps it and the next turn starts afresh.
    const kept = short ? cleanText(short).trim() : "";
    if (kept && a.headline) {
      a.short = kept;
      if (shortFrom === "prompt") {
        a.turn = `restored:${id}`;
        a.shortFrom = "prompt";
      } else {
        const job = this.headlines?.job("headline", a.headline, a.project);
        if (job) {
          a.turn = job.key;
          this.headlines?.remember(job.key, kept);
        } else a.turn = `restored:${id}`;
      }
    }
    if (a.since > now + FUTURE_SLACK_MS || a.heard > now + FUTURE_SLACK_MS)
      return aside("is dated in the future");
    if (typeof showable(a) === "string") return aside("is not a widget the screen can show");
    return a;
  }

  /**
   * Put the saved agents back (at start), in their stack places (`Known.place`), so the screen
   * shows them in the order it did. The rules run as if the hub had never stopped: silent too
   * long → dropped; finished and its time is up → left; otherwise its widget is shown again and
   * its timers run on. A finished agent's news keeps its age (its quiet time is not restarted).
   * A document is written again only when restoring changed it.
   */
  private restore() {
    if (!this.store) return;
    const now = this.clock.now();
    const loaded: [string, Known][] = [];
    let names: string[] = [];
    try {
      names = this.store.names();
    } catch (e) {
      this.log(`agents: the saved agents were not read: ${(e as Error).message}`);
    }
    this.restoreViews();
    for (const name of names) {
      if (!name.startsWith("agent-")) continue;
      const a = this.load(name, now);
      if (a) loaded.push([name.slice("agent-".length), a]);
    }
    loaded.sort((x, y) => x[1].place - y[1].place || x[1].heard - y[1].heard);
    // Silent too long, or a subagent whose parent did not come back (#306: it goes with it).
    const ttl = (a: Known) => (a.parent !== undefined ? CHILD_TTL_MS : AGENT_TTL_MS);
    const kept = new Set(loaded.filter(([, a]) => now - a.heard < ttl(a)).map(([id]) => id));
    for (let more = true; more;) {
      more = false;
      for (const [id, a] of loaded)
        if (kept.has(id) && a.parent !== undefined && !kept.has(a.parent)) {
          kept.delete(id);
          more = true;
        }
    }
    // All of them known before any is shown: a parent's widget counts its subagents (#306).
    for (const [id, a] of loaded) if (kept.has(id)) this.known.set(id, a);
    let back = 0;
    let dropped = 0;
    let children = 0;
    for (const [id, a] of loaded) {
      if (!kept.has(id)) {
        dropped++;
        this.forget(id);
        continue;
      }
      // Documents from before places were saved go first, in the order they were heard.
      if (a.place < 0) a.place = this.nextPlace;
      this.nextPlace = Math.max(this.nextPlace, a.place) + 1;
      const body = bodyOf(a);
      this.known.set(id, a);
      this.saved.set(id, { body, heard: a.heard });
      this.expireLater(id);
      // An answered ask saved without a leave time (answered under an older hub) gets one now.
      if (isAnswered(a) && !a.left && a.leaveAt === undefined) this.leaveLater(id);
      else if (settled(a) && !a.left && a.leaveAt !== undefined) {
        if (a.leaveAt <= now) {
          a.left = true;
          a.hidden = true;
          a.leaveAt = undefined;
        } else this.leaveLater(id, Math.min(a.leaveAt, now + Math.max(this.doneAfterMs, 0)));
      }
      if (a.parent !== undefined) {
        // A subagent: its parent shows its count (and it is not counted in the log's numbers).
        children++;
      } else if (!a.hidden && this.view === "grid") back++;
      else if (!a.hidden) {
        const shown = this.hub.show(this.widgetFor(id, a), {
          id: Agents.widgetId(id),
          owner: AGENTS_OWNER,
          since: Math.min(a.since, now),
          ...(isAnswered(a) ? { quiet: true } : {}),
        });
        if (!shown.ok) {
          this.log(`agents: ${id} not shown again: ${shown.error}`);
          a.hidden = true;
        } else back++;
      }
      if (bodyOf(a) !== body) this.save(id);
    }
    if ((this.view === "grid" && back) || this.asked.size) {
      const shown = this.render({ restoring: true });
      if (!shown.ok) this.log(`agents: the grid not shown again: ${shown.error}`);
    }
    if (loaded.length)
      this.log(
        `agents: ${back} back on the screen, ${loaded.length - back - dropped - children} kept off it, ${dropped} silent for too long and dropped`,
      );
  }
}
