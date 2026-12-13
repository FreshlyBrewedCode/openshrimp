import {
  HEADLINE_MAX,
  SCHEMA_VERSION,
  STATE_WORDS,
  validateWidget,
  type WidgetSpec,
} from "@openshrimp/schema";
import { ANSWERED_MS } from "@openshrimp/os";
import { z } from "zod";
import type { Headlines, Job, JobFrom } from "./headlines.ts";
import type { Actor, Clock, Hub, Log, Result } from "./hub.ts";
import { TooLargeError, type DocStore } from "./store.ts";

/**
 * Agent status for harness integrations (the Claude Code plugin's hooks, others later). A hook
 * reports one session in a few fields; the hub builds the agent widget from it (catalog version
 * 2: the shrimp as the kind icon with the state's badge, the project as the byline's name, the
 * time since the state began, and a headline in plain words: what the session is doing), so every
 * integration gets the same look and stays a dumb shell script.
 *
 *   PUT    /api/agents/:id  { project, state: working | needs-you | done | failed, headline?,
 *                             headlineFrom?, prompt?, detail?, question?, choices?, startedAt? }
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

export const AgentReport = z
  .object({
    /** The project (no branch): the byline's name. Shortened to 24 characters. */
    project: Text(200).min(1).optional(),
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
export function agentWidget(a: AgentView): WidgetSpec {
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
      name: { type: "Label", props: { text: cut(a.project, NAME_MAX) } },
      ...(detail ? { detail: { type: "Detail", props: { text: detail } } } : {}),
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
  place: z.number().int().nonnegative().optional(),
  /** The cheap model's headline for the shown text (#185); older hubs drop it. */
  short: z.string().max(HEADLINE_MAX).optional(),
  /** `"prompt"`: `short` was made from the turn's prompt (#209), which is not kept. */
  shortFrom: z.enum(["prompt", "headline"]).optional(),
});

const docName = (id: string) => `agent-${id}`;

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
    v: 1,
    state: a.state,
    project: a.project,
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

  constructor(
    private readonly hub: Hub,
    private readonly clock: Clock,
    opts: { doneAfterMs?: number; log?: Log; store?: DocStore; headlines?: Headlines } = {},
  ) {
    this.doneAfterMs = opts.doneAfterMs ?? DONE_AFTER_MS;
    this.log = opts.log ?? (() => {});
    this.store = opts.store;
    this.headlines = opts.headlines;
    this.headlines?.use({
      wanted: (id, key) => {
        const a = this.known.get(id);
        return !!a && !a.hidden && a.turn === key;
      },
      apply: (id, key, headline, from) => this.applyShort(id, key, headline, from),
    });
    this.off = hub.onWidgetEvent((e) => {
      if (e.owner !== AGENTS_OWNER || !e.id.startsWith("agent-")) return;
      const id = e.id.slice("agent-".length);
      const a = this.known.get(id);
      if (!a) return;
      if (e.kind === "gone") {
        a.hidden = true;
        if (settled(a)) a.left = true;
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

  report(id: string, body: unknown): Result<{ widget: string }> {
    const idOk = AgentId.safeParse(id);
    if (!idOk.success) return { ok: false, error: idOk.error.issues[0]!.message };
    const parsed = AgentReport.safeParse(body);
    if (!parsed.success) {
      const i = parsed.error.issues[0]!;
      return { ok: false, error: `${i.path.join(".") || "body"}: ${i.message}` };
    }
    const r = parsed.data;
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
    const old = r.project === undefined;
    if (old && !this.warnedOld.has(id)) {
      this.warnedOld.add(id);
      this.log(
        `agents: ${id} reports the shape from before catalog version 2 ("label", no "headline"); it works in this version only: update its integration (openshrimp connect claude-code)`,
      );
    }
    const prev = this.known.get(id);
    const sameState = prev?.state === r.state;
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
      project: old ? projectOf(r.label!) : r.project!,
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
      place: this.hub.has(widget) && prev ? prev.place : this.nextPlace,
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
    if (!old && this.headlines) {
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

    // A finished agent that left stays away for another "done" (Claude Code's idle notification
    // after a Stop, a repeated hook).
    if (next.left && !this.hub.has(widget)) {
      next.hidden = true;
      this.save(id);
      return { ok: true, widget };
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

    const shown = this.showNow(id, next, spec);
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
    return shown.ok ? { ok: true, widget } : shown;
  }

  /** Show an agent's widget unless the screen has exactly this one already. */
  private showNow(id: string, a: Known, spec: WidgetSpec): Result<object> {
    const widget = Agents.widgetId(id);
    const current = this.hub.get(widget);
    if (current && JSON.stringify(current.spec) === JSON.stringify(spec)) return { ok: true };
    return this.hub.show(spec, {
      id: widget,
      owner: AGENTS_OWNER,
      ...(isAnswered(a) ? { quiet: true } : {}),
    });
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
    if (a.hidden || !this.hub.has(Agents.widgetId(id)) || this.answering.has(id)) return;
    const shown = this.showNow(id, a, spec);
    if (!shown.ok) this.log(`agents: ${id}'s short headline not shown: ${shown.error}`);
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
    this.headlines?.forget(id);
    this.forget(id);
    this.warnedOld.delete(id);
    this.expiry.get(id)?.();
    this.expiry.delete(id);
    this.stayOn(id);
    this.cancelSettle(id);
    return this.hub.dismiss(Agents.widgetId(id), AS_AGENTS).ok;
  }

  /** Stop the timers (the hub is closing). */
  close() {
    this.closed = true;
    this.off();
    for (const cancel of [
      ...this.expiry.values(),
      ...this.leaving.values(),
      ...this.answering.values(),
    ])
      cancel();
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
        const shown = this.hub.show(agentWidget(a), {
          id: widget,
          owner: AGENTS_OWNER,
          quiet: true,
        });
        if (!shown.ok) this.log(`agents: ${id} not settled: ${shown.error}`);
        if (!this.leaving.has(id)) this.leaveLater(id);
        this.save(id);
      }),
    );
  }

  private cancelSettle(id: string) {
    this.answering.get(id)?.();
    this.answering.delete(id);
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
    for (const name of names) {
      if (!name.startsWith("agent-")) continue;
      const a = this.load(name, now);
      if (a) loaded.push([name.slice("agent-".length), a]);
    }
    loaded.sort((x, y) => x[1].place - y[1].place || x[1].heard - y[1].heard);
    let back = 0;
    let dropped = 0;
    for (const [id, a] of loaded) {
      if (now - a.heard >= AGENT_TTL_MS) {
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
      if (!a.hidden) {
        const shown = this.hub.show(agentWidget(a), {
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
    if (loaded.length)
      this.log(
        `agents: ${back} back on the screen, ${loaded.length - back - dropped} kept off it, ${dropped} silent for too long and dropped`,
      );
  }
}
