import { errorMs, READ_MS, showMs } from "./bubble-time.ts";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SAY_MAX, TALK_TEXT_MAX, type Talk } from "@openshrimp/protocol";
import { APPROVAL_TIMEOUT_MS, type Brain, type BrainEvent } from "./brain/brain.ts";
import { toolName } from "./brain/claude-code.ts";
import { cut, LOG_CUT, writeHandover, type BrainLog } from "./brain/log.ts";
import { policyFor, TOOL_POLICY } from "./brain/policy.ts";
import {
  approvalQuestion,
  plainQuestion,
  SERVER_MAX,
  TOOL_MAX,
  type DetailLine,
  type Question,
} from "./question.ts";
import {
  mayApproveOutside,
  mayConfirmLoosening,
  SHRIMP_YES_ONLY,
  OUTSIDE_YES_ONLY,
  type AnswerSource,
  type OutsideAnswer,
  type OutsideAsk,
} from "./connections/approver.ts";
import {
  STALE_REFUSED,
  UNNAMED_YES_REFUSED,
  type Clock,
  type Hub,
  type Log,
  type TalkParty,
  revBefore,
} from "./hub.ts";
import type { Playback, SpokenReply } from "./voice/playback.ts";
import { localTimeZone, timeLine, wallTime } from "./wallclock.ts";

/**
 * The longest spoken sentence the talk flow takes (characters; #323): a bound of its own, apart
 * from a typed one's `SAY_MAX`. People speak 14–20 characters a second, the fastest ~25 (spike
 * #295), so a sentence within the recording limit never reaches it: 30 s now (~750 at most), and
 * room for 120 s later. Longer is refused and the device is told (`BUBBLES.tooLong`), never cut.
 */
export const SPOKEN_MAX = 3000;

/** The context line after a sentence, at most (characters). */
export const CONTEXT_MAX = 300;

/**
 * The line the brain gets after every sentence: how it came (spoken or typed), the user's local
 * time (`timeLine`: weekday, date, time, zone, offset) and, after a spoken one, the apps' names
 * voice adds (`(spoken; apps: Pomodoro, Reminders)`, hotwords.ts). The time came after the
 * spoken playtest: without it the brain asked to run `date` to set a timer.
 */
export function contextLine(time: string, spoken?: string): string {
  const base =
    spoken?.replace(/\s+/g, " ").trim() || (spoken === undefined ? "(typed)" : "(spoken)");
  const m = /^\((spoken|typed)(?=[;)])/.exec(base);
  const line = m ? `(${m[1]}; ${time}${base.slice(m[0].length)}` : `${base} (${time})`;
  return line.slice(0, CONTEXT_MAX);
}

/**
 * The talk flow (#108, #115, epic #100): a sentence in, a bubble out.
 *
 *   idle ─listen-start→ listening ─listen-end (a sentence)→ thinking; (nothing said)→ idle
 *   idle ─say→ thinking ─reply(done)→ reply ─a message's time after the turn→ idle
 *                 │     ─reply(awaits)→ reply (awaits) ─a message's time→ listening ─30 s→ idle
 *                 ├─ approval (No / Yes) ─answer or 120 s (No)→ thinking
 *                 └─ error (no brain, resting, failed) ─5 s→ idle
 *   dismiss: cancels the running turn, idle at once. After a reply that ends (done) it only
 *   closes the bubble: the brain works on unseen (it answered first, the work follows: a
 *   widget, a timer).
 *
 * **The next sentence after a reply** (the reply comes first, the work follows): once the brain
 * has replied in a turn that still runs (`reply` done or awaiting, the bubble on show or closed),
 * the person may speak again at once. A listen opens as usual; the sentence it brings, or a typed
 * one, **waits for the turn's end** (`Exchange.next`, at most one; the overlay shows thinking)
 * and then goes to the brain as the next turn. The running work is not cancelled by it; if it
 * runs on past `NEXT_WAIT_MS` it is, and the sentence goes. Meanwhile the old turn's bubbles are
 * not shown (the brain is told), and its approvals are asked only while the sentence waits (not
 * while the person is still speaking). A dismiss while a sentence waits cancels the old turn and
 * drops the sentence, logged; a dismiss during the listen closes it, and the old turn goes on or
 * is cancelled by the rule for its reply (done: on; awaits: cancelled). Before the first reply
 * (thinking) a new sentence or listen is still refused ("busy"): the person waits or dismisses.
 * A refused sentence from a device is never silent: that device gets a calm bubble.
 *
 * One exchange at a time, one talk state per hub. Each device gets its own view in the
 * protocol's `talk` message (`Hub.setTalk`). The bubble's text comes from the `reply` and `say`
 * tools the hub offers only to its own brain (mcp.ts); plain text the model writes without them
 * is a fallback, cut at the limit.
 *
 * **Turns the brain starts by itself** (#115: the harness's own scheduling or background work
 * brings it back after `reply(done)`): the same policy for its tool calls; the overlay opens
 * only when it speaks (`say`, or `reply`) or needs an approval. While the user is in an exchange
 * (anything on the overlay), its bubble waits its turn and shows once the overlay is idle; its
 * approvals are refused then. The user's next sentence takes over from it.
 *
 * **Approvals the hub asks itself** (#129, `askOutside`): a connection's tool set to ask, and
 * loosening such a setting. The same overlay and the same rules for when it may ask, but a Yes
 * counts only from a source that may approve an outside action (connections/approver.ts: this
 * machine's CLI key, later a shrimp on an encrypted, paired link); any other Yes is refused and
 * the question stays. Hub-internal approvals (apps, the harness's tools) keep #117's rule.
 *
 * **Who owns an exchange** (talk ownership, #100; protocol README, "Who owns the exchange"):
 * every `talk` a device gets says whether it is the owner (`mine`). The device whose listen,
 * sentence or answer opened the exchange owns it; only the owner's listen, audio, sentences and
 * answers count while it is on show. Another device gets `stop busy` and a calm bubble
 * if it tries to join. Only the device showing the conversation can dismiss it.
 * An exchange the brain opens by itself stays shared and belongs to the device that spoke last
 * within `OWNER_RECENT_MS` (if it is connected), else to the first trusted board, else to nobody
 * (shown everywhere; the first device to answer takes it; no microphone opens by itself). A
 * sentence from the hub's API or CLI opens one that nobody owns.
 *
 * **The daily rotation** (#115): the first sentence after the hub's local day changed (never
 * mid-exchange) first asks the old session for a short summary, then opens a new session and
 * hands the summary over with that sentence. A failed summary still rotates.
 */

/** The bubble's limit, in characters: `reply`'s and `say`'s descriptions say it, the tools enforce it. */
export const REPLY_LIMIT = TALK_TEXT_MAX;
/**
 * What the brain aims for, in characters: one bubble at the overlay's floor size, no paging
 * (#118: about 85 fit at 15). The tools' descriptions and the instructions say it; only
 * `REPLY_LIMIT` is enforced.
 */
export const REPLY_AIM = 80;
/**
 * A reply that awaits is one bubble (design round 8, W2): at most this many characters (four
 * lines of 15), so the question and the microphone at its bar's end are read at once.
 */
export const QUESTION_LIMIT = 85;
/** A reply with no text is a nod (design round 8, N1): the check, this long. */
export const NOD_MS = 1200;
/** Why a shrimp cannot show an approval (`talk` `unshown`'s `why`), in the hub's words. */
export const UNSHOWN_WHY = {
  safe: "it is in safe mode",
  update: "a firmware update is under way",
} as const;
/** A reply that ends stays this long after the turn ends, then the overlay closes. */
export const REPLY_ENDS_MS = 4000;
/**
 * A message's time on screen on firmware before design round 8 (no `paced`): this for the first
 * line …
 */
export const MESSAGE_MS = 4000;
/** … and this for every further line (the overlay's pacing, #101). */
export const MESSAGE_LINE_MS = 1500;
/** About this many characters fit one line of the bubble (an estimate for the timing only). */
export const CHARS_PER_LINE = 17;
/** After a reply that awaits, the shrimp listens this long for the next sentence, then closes. */
export const LISTEN_MS = 30_000;
/** @deprecated the listening time-out; use `LISTEN_MS`. */
export const AWAIT_MS = LISTEN_MS;
/** An error bubble stayed this long before design round 8 (firmware before it still closes then). */
export const ERROR_MS = 5000;

/**
 * How long the hub keeps an error up: the device's own time for its words (`errorMs`, the
 * round-8 rule), and never less than older firmware's `ERROR_MS`.
 */
export function errorTime(text: string): number {
  return Math.max(ERROR_MS, errorMs(text));
}
/** Bubbles the brain says by itself while the user is in an exchange wait; at most this many. */
export const SAY_QUEUE_MAX = 3;
/**
 * Turns the brain starts by itself (and `say` bubbles with no turn open) count against this cap
 * per hour (ADR 0012: a brain that wakes itself can loop, and on a subscription every turn spends
 * the plan the user's own sessions share). Past it, a turn it starts is cancelled at once and its
 * `say` is refused, with one calm line in the log, until the hour has room again.
 */
export const SELF_STARTS_PER_HOUR = 12;
const HOUR_MS = 3_600_000;
/**
 * An exchange the brain opens by itself goes to the device that spoke last, if it did within
 * this long (talk ownership, #100); else to the first trusted board.
 */
export const OWNER_RECENT_MS = 15 * 60_000;
/**
 * A sentence that waits for the turn before it (it replied and works on) waits at most this long;
 * then that turn is cancelled and the sentence goes.
 */
export const NEXT_WAIT_MS = 120_000;
/** The daily rotation's summary must come within this long; else the session rotates without. */
export const SUMMARY_TIMEOUT_MS = 60_000;
/** The handed-over summary is cut to this many characters. */
export const SUMMARY_MAX = 1000;

/**
 * How long a message stays on screen on firmware before design round 8: 4 s, plus 1.5 s for
 * each line after the first.
 */
export function messageMs(text: string): number {
  const lines = Math.max(1, Math.ceil(text.length / CHARS_PER_LINE));
  return MESSAGE_MS + MESSAGE_LINE_MS * (lines - 1);
}

/** Design round 8: a bubble's time on the device (`showMs`, `errorMs`): `bubble-time.ts`. */
export { CHAR_MS, errorMs, MIN_MS, READ_MS, showMs } from "./bubble-time.ts";
/** A reply in more parts than one bubble has at most this many (each its own time). */
export const PARTS = 3;
/** A held bubble (a finger on the glass, the middle button) runs on by itself after this. */
export const HOLD_MS = 30_000;
/** About this many characters fit one bubble at the floor (four lines of 15, round 5). */
export const FLOOR_CHARS = 85;
/** About this many characters fill one part of a reply in parts (three lines of 17). */
export const PART_CHARS = 50;

/**
 * How long a device on its own clock needs for `text`, every part once: `showMs` of all of it,
 * and a second more for each part after the first (each part's own `READ_MS`). The parts are
 * estimated from the length; the hub's timer is only the backstop for a lost `shown`.
 */
export function pacedMs(text: string): number {
  const n = [...text].length;
  const parts = n <= FLOOR_CHARS ? 1 : Math.min(PARTS, Math.ceil(n / PART_CHARS));
  return showMs(text) + READ_MS * (parts - 1);
}

/** About this many characters fill one bubble (three lines of 17, the round-5 boards). */
export const BUBBLE_CHARS = 60;

/**
 * Lines on one page of a long reply (the overlay's last `lines` in `tokens.json`): past them the
 * device pages, each page staying a message's time of its own lines (`shrimp_core::overlay`).
 */
export const PAGE_LINES = 4;

/**
 * How long the device needs to show `text` once, page by page: the sum of each page's message
 * time, as `shrimp_core::overlay::Fit::page_at` turns them. The lines are estimated at
 * `CHARS_PER_LINE` (17), more than the device's real ~21 at its floor size, so the estimate errs
 * long: the device then shows its first page again for a moment, never closes mid-page. One
 * page (up to `PAGE_LINES` lines) is `messageMs`.
 */
export function pagesMs(text: string): number {
  const lines = Math.max(1, Math.ceil(text.length / CHARS_PER_LINE));
  const full = Math.floor((lines - 1) / PAGE_LINES);
  const last = lines - full * PAGE_LINES;
  const page = (n: number) => MESSAGE_MS + MESSAGE_LINE_MS * (n - 1);
  return full * page(PAGE_LINES) + page(last);
}

/**
 * How long a reply that ends stays after the turn ends: `REPLY_ENDS_MS` when it fits one bubble;
 * a longer one, which the device shows smaller or in pages (`shrimp_core::overlay::fit`), stays
 * as long as all its pages take (`pagesMs`; #118). A two-page reply closed after its first page
 * on the board before this (the device turns a page of four lines after 8.5 s).
 */
export function replyEndsMs(text: string): number {
  if (!text) return NOD_MS;
  const old = text.length <= BUBBLE_CHARS ? REPLY_ENDS_MS : Math.max(REPLY_ENDS_MS, pagesMs(text));
  // Firmware on its own clock says `shown` sooner; the timer is its backstop and the old rule.
  return Math.max(old, pacedMs(text));
}

/**
 * How long a reply that awaits shows before the shrimp listens: all its pages, once (and at
 * least its time on the device's own clock).
 */
export function replyAwaitsMs(text: string): number {
  return Math.max(pagesMs(text), pacedMs(text));
}

/** What the old session is asked at the daily rotation. */
export const SUMMARY_PROMPT =
  '[hub] A new day has begun: this conversation ends now and a fresh one starts. Write what you will want to know in it: open promises, the user\'s preferences, things still running or scheduled. At most 600 characters, plain text. Omit sent page contents and links. Do not call reply, say or any other tool. If there is nothing, write "nothing".';

/** The first sentence of a new session, with the summary handed over. */
export function handoverPrompt(summary: string, sentence: string): string {
  return `[hub] Carried over from your previous session (the day before):\n${summary}\n\n[the user]\n${sentence}`;
}

/** The short bubbles the hub writes itself (the brain writes every other one). */
export const BUBBLES = {
  noBrain: "I have no brain set up yet.",
  resting: "I'm resting for now. Try me again later.",
  refusal: "I can't help with that one.",
  /** The brain failed, timed out or was never there (design round 8, R8Errors). */
  failed: "My brain didn't answer. Try again?",
  voiceOff: "Voice isn't set up yet.",
  /** Under `voiceOff`: where to set it up (the error's dim line, `talk.note`). */
  voiceSetup: "openshrimp voice setup",
  voiceFailed: "I couldn't hear you just now. Try again?",
  /** Another device's listen or answer while this exchange is on show (talk ownership, #100). */
  elsewhere: "I'm talking on your other shrimp.",
  /** A sentence that could not be taken (before the first reply, or one waits already). */
  notNow: "I'm still on the last one. Say it again in a moment.",
  /** The person pressed send and no words were found: it listens once more (design round 8). */
  missed: "I didn't catch that.",
  /** A spoken sentence past `SPOKEN_MAX` (#323): refused, and said, never cut. */
  tooLong: "That was too long for me. Try it shorter?",
} as const;

/** The talk state of a reply: no text is a nod (design round 8, N1). */
export function replyTalk(text: string, done: boolean): Talk {
  return {
    t: "talk",
    state: "reply",
    ...(text ? { text } : {}),
    ...(done ? {} : { awaits: true }),
  };
}

/** The approval on show (`TalkFlow.openApproval`). */
export interface OpenApproval {
  id: string;
  tool: string;
  /** The bubble's text (`talk.text`). */
  question: string;
  /** The composed question (question.ts): the headline alone, and the labelled lines. */
  headline: string;
  detail: DetailLine[];
  at: number;
  /** About an outside action (a connection's tool, loosening it): asked by the hub. */
  outside: boolean;
  loosen?: { connection: string; tool: string };
  /** Shrimps that said they cannot show it now (`TalkFlow.unshown`): not on them. */
  unshownOn?: string[];
}

/** An approval that settled: Yes or No, and who (or `time-out`, `dismissed`). */
export interface SettledApproval {
  id: string;
  yes: boolean;
  by: string;
}

/**
 * Why a device's listen, sentence or answer was refused, for what that device is told
 * (`TalkFlow.tellRefused`): `elsewhere` another device owns the exchange; `busy` the shrimp is on
 * the last sentence or a question waits; `stale` it answered something that changed; `unnamed`
 * a Yes without the ask's id and revision to an outside action; `long` a sentence past its
 * bound (`SAY_MAX` typed, `SPOKEN_MAX` spoken); `off` there is no brain (its error shows already).
 */
export type RefusalCode = "elsewhere" | "busy" | "stale" | "unnamed" | "long" | "off";

export type TalkResult =
  /** `queued`: the sentence waits for the turn before it to end (it replied and works on). */
  | { ok: true; talk: Talk; queued?: true }
  | { ok: false; status: number; error: string; code?: RefusalCode };

/** A device's part in the talk flow (`TalkParty`), or none: the hub's API, the CLI. */
export type Party = TalkParty | undefined;

export interface TalkFlowOptions {
  playback?: Playback;
  hub: Hub;
  /** The assistant's brain, or null when none is configured. */
  brain: () => Brain | null;
  /** Why there is no brain (for the log and the API's answer). */
  offReason?: () => string | undefined;
  clock: Clock;
  log?: Log;
  /** The log of what was sent to the brain; null without a data dir. */
  brainLog?: BrainLog | null;
  /** Whether a tool name is a running app's action right now (those run without asking). */
  isAppAction?: (tool: string) => boolean;
  /** The brain's own folder: the harness's file writes inside it run without asking. */
  brainFolder?: string;
  /** The hub's data, config and state dirs: the harness's tools never reach them (policy.ts). */
  hubDirs?: readonly string[];
  approvalTimeoutMs?: number;
  /** Turns the brain may start by itself in an hour (default `SELF_STARTS_PER_HOUR`). */
  selfStartsPerHour?: number;
  /** The zone the daily rotation counts days in (default: the hub's, `TZ`). */
  timeZone?: string;
  /** Who may approve an outside action (default `mayApproveOutside`; tests stub the link). */
  mayApproveOutside?: (source: AnswerSource | undefined) => boolean;
  /**
   * Content from a connection can reach the brain other than through `connection_call`: an app
   * the user approved to call a connection's tool shows its results on the screen (`list`), in
   * `app_call`, `app_test` and `app_list`. While this says so, every session counts as having
   * read untrusted content (the harness's web fetch asks).
   */
  connectionContent?: () => boolean;
}

interface Bubble {
  text: string;
  done: boolean;
}

/** A sentence that waits for the turn before it to end. */
interface Waiting {
  text: string;
  from: string;
  source?: "voice";
  party?: Party;
  /** The apps' line voice added (the time is added when it goes). */
  context?: string;
}

interface Exchange {
  speech?: SpokenReply | undefined;
  brain: Brain;
  /**
   * The device that owns it (`TalkParty.who`), null: nobody (a sentence from the API or the CLI,
   * or the brain by itself with no device to give it to); undefined: not decided yet (a turn the
   * brain started by itself decides when it first shows).
   */
  owner: string | null | undefined;
  /** `owner` was picked by the hub (`pickOwner`), not given by a device that acted in it. */
  ownerPicked?: boolean;
  /** The brain started this turn by itself. */
  unprompted: boolean;
  /** An unprompted turn that has the overlay (it spoke, or asked). */
  shown: boolean;
  /** `summary`: the daily rotation asks the old session for its summary first. */
  phase: "summary" | "turn";
  /** The last reply the brain gave in this turn. */
  reply: Bubble | null;
  /** Plain model text, the fallback. */
  text: string;
  approval: {
    id: string;
    tool: string;
    cancelTimer: () => void;
    /** Asked by the hub itself (`askOutside`): settles here, not with the brain. */
    settle?: (yes: boolean, by: string, why?: "no" | "time-out" | "dismissed") => void;
    /** Loosening a setting: only a Yes on a shrimp counts (`mayConfirmLoosening`). */
    loosening?: boolean;
    /** The question as shown, and when (the phone's ask, owner/asks.ts). */
    question?: string;
    /** The same question composed (question.ts): the headline and the labelled lines. */
    headline?: string;
    detail?: DetailLine[];
    at?: number;
    /** Asked by the hub itself (an outside action), not the brain. */
    outside?: boolean;
    loosen?: { connection: string; tool: string };
    /**
     * Shrimps that cannot show it now (`unshown`: safe mode's card or an update under way stands
     * above approvals): their names, and why, in the words a time-out gives.
     */
    unshown?: { names: string[]; why: string };
  } | null;
  /** Closed by the user (or taken over by the user's sentence): its events are ignored. */
  dismissed: boolean;
  /**
   * The user closed its bubble after a reply that ends (done): the turn works on unseen, like
   * one the brain started by itself, until it speaks again or the user's next sentence comes.
   */
  closed: boolean;
  /**
   * The person's next sentence after this turn replied, while it still runs: `sentence` waits
   * for the turn's end; without one the person is still speaking (a listen, or its words being
   * turned into text).
   */
  next: { sentence?: Waiting; cancelWait?: () => void } | null;
  /** The harness's own tool calls seen, for the log (their input comes with the first event). */
  harness: Map<string, { name: string; input: unknown }>;
  /** Resolves when the brain's turn has ended. */
  ended: Promise<void>;
}

const HUB_PREFIX = toolName("");

export class TalkFlow {
  private turn: Exchange | null = null;
  private cancelTimer: (() => void) | null = null;
  /** What the timer does when it runs, and after how long it was set (`shown`, `hold`). */
  private due: (() => void) | null = null;
  private dueAt: number | null = null;
  /** The reply on show (its words and whether it awaits; "" for none), for its own clock. */
  private replyWords = "";
  /** The talk revision its words first came with: a `shown` from before is an earlier bubble's. */
  private replyFrom: number | null = null;
  /** Held on the device until then (`hold`): the timer waits as long. */
  private heldUntil = 0;
  /**
   * The reply's timer as the first `hold` moved it: one extension of `HOLD_MS` from where it
   * was due, never more (the review of round 8: holds did not stack up).
   */
  private holdCap: number | null = null;
  /** A reply that awaits was read before its turn ended: it listens as soon as it does. */
  private shownEarly = false;
  /** "I didn't catch that." was said in this exchange: a second miss closes quietly. */
  private missedOnce = false;
  /** Bubbles the brain said by itself while the overlay was taken, in order. */
  private readonly waiting: Bubble[] = [];
  private readonly log: Log;
  private closed = false;
  /** When the brain started a turn by itself (or said something with no turn), the last hour. */
  private selfStarts: number[] = [];
  /** The cap's calm line was logged for this stretch at the cap. */
  private capNoted = false;
  /**
   * The brain sessions that have read content from a connection (`markUntrusted`), kept in
   * `<data dir>/brain/untrusted.json` so a restart (the session is resumed) or the daily
   * rotation (its handover carries what the old session read) does not forget it.
   */
  private readonly untrustedSessions: string[];
  /** A rotation handed an untrusted session's summary over: the next session (from this id on) is too. */
  private carryUntrusted: string | null = null;
  private outsideIds = 0;
  private readonly outsideRun = Math.random().toString(36).slice(2, 8);
  private readonly settledListeners = new Set<(s: SettledApproval) => void>();
  /** Who owns what shows on the overlay now (`Hub.setTalk`'s owner). */
  private viewOwner: string | null = null;
  /**
   * The hub picked `viewOwner` for what the brain says by itself (`pickOwner`): no device acted
   * in it yet. Its listening follow-up then belongs to nobody, so no microphone opens by itself.
   */
  private viewPicked = false;
  /** The device that spoke last (a listen, a sentence, an answer), and when. */
  private lastSpoke: { who: string; at: number } | null = null;

  constructor(private readonly opts: TalkFlowOptions) {
    this.log = opts.log ?? (() => {});
    this.untrustedSessions = opts.brainLog ? readUntrusted(opts.brainLog.dir) : [];
  }

  /**
   * The approval on show, for the phone (ADR 0014: an ask it may answer): its id, the question,
   * when it came, and whether it is about an outside action or a loosening. Null when none.
   */
  openApproval(): OpenApproval | null {
    const x = this.turn;
    const a = x && !x.dismissed ? x.approval : null;
    if (!a) return null;
    return {
      id: a.id,
      tool: a.tool,
      question: a.question ?? a.tool,
      headline: a.headline ?? a.question ?? a.tool,
      detail: a.detail ?? [],
      at: a.at ?? 0,
      outside: a.outside === true,
      ...(a.loosen ? { loosen: a.loosen } : {}),
      ...(a.unshown ? { unshownOn: [...a.unshown.names] } : {}),
    };
  }

  /** Hear every approval settle (answered, timed out, dismissed). Returns the unsubscribe. */
  onApprovalSettled(fn: (s: SettledApproval) => void): () => void {
    this.settledListeners.add(fn);
    return () => this.settledListeners.delete(fn);
  }

  /** What the devices show now. */
  view(): Talk {
    return this.opts.hub.talkState();
  }

  /**
   * The user's turn is running (a sentence is with the brain, or finishing after a reply), and
   * its bubble is not closed.
   */
  get busy(): boolean {
    return this.turn !== null && !this.turn.dismissed && !this.turn.unprompted && !this.turn.closed;
  }

  /**
   * The user's turn that has replied and works on: the person's next sentence may follow it
   * (it waits for the turn's end). Null when there is none, before its first reply, while it
   * asks a question, or when a sentence waits already (one at a time).
   */
  private followable(): Exchange | null {
    const x = this.turn;
    if (!x || x.dismissed || x.unprompted || x.phase === "summary" || x.approval) return null;
    if (!x.reply || x.next?.sentence) return null;
    return x;
  }

  /** The person is saying their next sentence (a listen, or its words becoming text) after a reply. */
  private get following(): boolean {
    const x = this.turn;
    return x !== null && !x.dismissed && x.next !== null && !x.next.sentence;
  }

  /** Why a sentence or a listen can't be taken now (the user's turn runs). */
  private busyResult(): TalkResult {
    const waits = this.turn?.next?.sentence !== undefined;
    return {
      ok: false,
      code: "busy",
      status: 409,
      error: waits
        ? "busy: a sentence already waits for the shrimp to finish the last one; dismiss to stop it (openshrimp say --dismiss)"
        : "busy: the shrimp is still on the last sentence; wait for its answer or dismiss it (openshrimp say --dismiss)",
    };
  }

  /**
   * Whether this device may act on what shows (a listen, a sentence, an answer): nothing shows,
   * nobody owns it, or it is the owner. The API and the CLI (no party) always may.
   */
  private mayAct(p: Party): boolean {
    return (
      !p || this.view().state === "idle" || this.viewOwner === null || this.viewOwner === p.who
    );
  }

  private elsewhere(p: Party): TalkResult {
    this.log(`talk: device ${p?.device} is not the owner of the exchange on show: refused`);
    return {
      ok: false,
      status: 409,
      error: "another device holds this exchange",
      code: "elsewhere",
    };
  }

  /** A device acted (and was let): it spoke last, and it owns what it opened or answered. */
  private spoke(p: Party, x?: Exchange | null) {
    if (!p) return;
    this.lastSpoke = { who: p.who, at: this.opts.clock.now() };
    this.viewOwner = p.who;
    this.viewPicked = false;
    if (x) {
      x.owner = p.who;
      x.ownerPicked = false;
    }
  }

  /**
   * Who gets an exchange the brain opens by itself: the device that spoke last within
   * `OWNER_RECENT_MS` while it is connected, else the first trusted board, else nobody.
   */
  private pickOwner(): string | null {
    const l = this.lastSpoke;
    if (
      l &&
      this.opts.clock.now() - l.at < OWNER_RECENT_MS &&
      this.opts.hub.talkPartyConnected(l.who)
    )
      return l.who;
    return this.opts.hub.firstTrustedBoard();
  }

  /** The owner of a turn's exchange, decided when it first shows. */
  private ownerOf(x: Exchange): string | null {
    if (x.owner === undefined) {
      x.owner = this.pickOwner();
      x.ownerPicked = true;
    }
    return x.owner;
  }

  /** What shows belongs to the owner of `x` (picked by the hub, or the device that acted). */
  private viewOf(x: Exchange) {
    this.viewOwner = this.ownerOf(x);
    this.viewPicked = x.ownerPicked === true;
  }

  /** What the brain says by itself with no exchange: the owner the hub picks (`pickOwner`). */
  private viewPick() {
    this.viewOwner = this.pickOwner();
    this.viewPicked = true;
  }

  /**
   * Tell a device why what it did was refused, after any `stop` (voice): another device's
   * exchange or a stale answer gets a calm bubble and then the truth again; a busy one sees the
   * exchange as it is (the dots of the running turn, or the question), never its own listening.
   */
  tellRefused(p: Party, r: TalkResult, what: "listen" | "answer" | "say") {
    if (r.ok) return;
    // A sentence too long for its bound: the overlay waiting on it says so (#323), with or
    // without a device (`voice say` has none), so nothing stays on the dots.
    if (what === "say" && r.code === "long") return this.voiceFailed(p, BUBBLES.tooLong);
    if (!p) return;
    if (what === "listen") this.opts.hub.listenRefused(p.connection);
    if (r.code === "elsewhere") this.opts.hub.talkNoteTo(p.connection, BUBBLES.elsewhere);
    else if (r.code === "stale") this.opts.hub.talkNoteTo(p.connection, STALE_REFUSED);
    else if (r.code === "unnamed") this.opts.hub.talkNoteTo(p.connection, UNNAMED_YES_REFUSED);
    // A sentence the hub could not take is never lost silently: that device is told.
    else if (what === "say" && r.code === "busy")
      this.opts.hub.talkNoteTo(p.connection, BUBBLES.notNow);
    else if (what !== "say") this.opts.hub.talkTruthTo(p.connection);
  }

  /** A turn that may not take the overlay now: unseen (by itself, or closed) while it is taken. */
  private unseen(x: Exchange): boolean {
    return ((x.unprompted && !x.shown) || x.closed) && this.view().state !== "idle";
  }

  /** Turns the brain started by itself in the last hour, and the cap. */
  get selfStarted(): { lastHour: number; max: number } {
    return { lastHour: this.recentSelfStarts().length, max: this.selfStartCap };
  }

  private get selfStartCap(): number {
    return this.opts.selfStartsPerHour ?? SELF_STARTS_PER_HOUR;
  }

  private recentSelfStarts(): number[] {
    const now = this.opts.clock.now();
    this.selfStarts = this.selfStarts.filter((t) => now - t < HOUR_MS);
    return this.selfStarts;
  }

  /** Count one start by the brain itself; false past the cap (logged once per stretch). */
  private selfStart(what: string): boolean {
    const recent = this.recentSelfStarts();
    if (recent.length >= this.selfStartCap) {
      if (!this.capNoted) {
        this.capNoted = true;
        const room = new Date(recent[0]! + HOUR_MS);
        this.log(
          `talk: the brain started ${recent.length} turns by itself in the last hour (the cap); further ones are refused until ${room.toISOString().slice(11, 16)} UTC`,
        );
      }
      this.opts.brainLog?.append({ kind: "unprompted", capped: true, what });
      return false;
    }
    this.capNoted = false;
    recent.push(this.opts.clock.now());
    return true;
  }

  /** Bubbles that wait for the overlay (said by the brain while the user was in an exchange). */
  get queued(): number {
    return this.waiting.length;
  }

  /**
   * A sentence from the user (`POST /api/say`, `openshrimp say`, a device's `say` event, or a
   * device's voice: `source: "voice"`, the transcript of what it heard). The brain gets it with
   * one short line after it (`contextLine`): spoken or typed, the user's local time, and after a
   * spoken one the apps' names voice gives as `context` (`(spoken; apps: Pomodoro, Reminders)`),
   * so it can read through a misheard name ("Pomodoro ab").
   */
  async say(
    raw: string,
    from: string,
    opts: { source?: "voice"; party?: Party; context?: string } = {},
  ): Promise<TalkResult> {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text) return { ok: false, status: 400, error: "say something: the text is empty" };
    // A spoken sentence has a bound of its own (#323): what fits the recording limit is never
    // refused for its length; a typed one keeps the protocol's.
    const spoken = opts.source === "voice";
    const max = spoken ? SPOKEN_MAX : SAY_MAX;
    if (text.length > max)
      return {
        ok: false,
        status: 400,
        code: "long",
        error: `a ${spoken ? "spoken " : ""}sentence is at most ${max} characters (this one has ${text.length})`,
      };
    if (!this.mayAct(opts.party)) return this.elsewhere(opts.party);
    // After a reply, while its turn works on: the sentence waits for that turn's end.
    const follow = this.followable();
    if (this.busy && !follow) return this.busyResult();
    const brain = this.opts.brain();
    if (!brain) {
      const why = this.opts.offReason?.() ?? "not configured";
      this.log(`talk: a sentence from ${from}, but there is no brain (${why})`);
      this.spoke(opts.party);
      if (!opts.party) {
        this.viewOwner = null;
        this.viewPicked = false;
      }
      this.show({ t: "talk", state: "error", text: BUBBLES.noBrain }, errorTime(BUBBLES.noBrain));
      return {
        ok: false,
        status: 503,
        code: "off",
        error: `no brain: ${why} (see docs/agents/hub.md, the brain)`,
      };
    }
    // The user's sentence takes over from a turn the brain started by itself (the brain ends
    // it on send); its open question is refused.
    if (this.turn?.unprompted && !this.turn.dismissed) this.supersede(this.turn);
    if (follow) return this.wait(follow, { text, from, ...opts });
    // A dismissed turn may still be finishing its cancel: let it end first (briefly).
    const previous = this.turn;
    if (previous?.dismissed && !previous.unprompted)
      await Promise.race([
        previous.ended,
        new Promise((r) => this.opts.clock.later(5000, () => r(null))),
      ]);
    if (this.busy || this.closed)
      return { ok: false, status: 409, error: "busy: another sentence came first", code: "busy" };
    if (!this.mayAct(opts.party)) return this.elsewhere(opts.party);
    // The daily rotation: never in the middle of an exchange (the shrimp waits for an answer).
    const now = this.view();
    const midExchange = now.state === "listening" || (now.state === "reply" && now.awaits);
    const rotate = !midExchange && this.dayChanged(brain);
    const x = this.exchange(brain, false);
    this.turn = x;
    // The device that said it owns the exchange; a sentence from the API or the CLI, nobody.
    x.owner = opts.party?.who ?? null;
    if (spoken && opts.party) x.speech = this.opts.playback?.begin(opts.party.connection);
    else this.opts.playback?.cancel();
    this.spoke(opts.party);
    this.viewOwner = x.owner;
    this.viewPicked = false;
    const context = contextLine(
      timeLine(this.opts.clock.now(), this.opts.timeZone ?? localTimeZone()),
      opts.source === "voice" ? (opts.context ?? "") : undefined,
    );
    this.opts.brainLog?.append({
      kind: "say",
      text,
      from,
      ...(opts.source ? { source: opts.source } : {}),
      ...(context ? { context } : {}),
    });
    this.log(
      `talk: a sentence from ${from} (${opts.source ? `${opts.source}, ` : ""}${text.length} characters) goes to the brain`,
    );
    this.show({ t: "talk", state: "thinking" });
    void (async () => {
      const language = x.speech ? `\n[hub] Use ${x.speech.language} for the spoken reply.` : "";
      const sentence = `${text}\n${context}${language}`;
      const prompt = rotate ? await this.rotate(x, sentence) : sentence;
      if (x.dismissed || this.closed) return this.endExchange(x);
      await this.run(x, brain.send(prompt));
    })().finally(() => x.resolveEnded());
    return { ok: true, talk: this.view() };
  }

  /**
   * The sentence waits for the turn before it (it replied and works on): the overlay shows
   * thinking; the sentence goes to the brain when that turn ends, or after `NEXT_WAIT_MS` (the
   * turn is cancelled then).
   */
  private wait(x: Exchange, w: Waiting): TalkResult {
    x.next?.cancelWait?.();
    x.closed = false;
    const cancelWait = this.opts.clock.later(NEXT_WAIT_MS, () => {
      if (this.turn !== x || x.dismissed || !x.next?.sentence) return;
      this.log(
        `talk: the turn before the waiting sentence worked on for ${NEXT_WAIT_MS / 1000} s more: it is cancelled, the sentence goes`,
      );
      void x.brain.cancel();
    });
    x.next = { sentence: w, cancelWait };
    this.spoke(w.party);
    if (!w.party) this.viewOwner = null;
    this.log(
      `talk: a sentence from ${w.from} (${w.source ? `${w.source}, ` : ""}${w.text.length} characters) waits for the turn before it to end`,
    );
    this.show({ t: "talk", state: "thinking" });
    return { ok: true, talk: this.view(), queued: true };
  }

  /** The turn before it ended: the waiting sentence goes to the brain now. */
  private deliver(w: Waiting) {
    this.log(`talk: the turn before it ended; the sentence from ${w.from} goes now`);
    void this.say(w.text, w.from, {
      ...(w.source ? { source: w.source } : {}),
      ...(w.context ? { context: w.context } : {}),
      party: w.party,
    }).then((r) => {
      if (r.ok) return;
      this.log(`talk: the sentence that waited was refused: ${r.error}`);
      this.tellRefused(w.party, r, "say");
    });
  }

  /** The person starts their next sentence (a listen) while the turn before it works on. */
  private follow(x: Exchange | null) {
    if (!x) return;
    x.next?.cancelWait?.();
    x.next = {};
    x.closed = false;
    this.log("talk: the next sentence begins while the turn before it works on");
  }

  // ---------- voice (voice/voice.ts) ----------

  /**
   * A device listens to the person (`listen-start` with audio): the overlay shows `listening`
   * for at most `ms`. Refused while the user's turn runs or a question waits for its answer.
   */
  listenFor(from: string, ms: number, party?: Party): TalkResult {
    if (this.closed) return { ok: false, status: 409, error: "the hub stops" };
    if (!this.mayAct(party)) return this.elsewhere(party);
    const follow = this.followable();
    if (this.busy && !follow && !this.following) return this.busyResult();
    if (this.view().state === "approval")
      return { ok: false, status: 409, error: "a question waits for its answer", code: "busy" };
    if (!this.following) this.follow(follow);
    // A turn the brain started by itself gives way, as to a typed sentence.
    if (this.turn?.unprompted && !this.turn.dismissed) this.supersede(this.turn);
    this.spoke(party);
    this.show({ t: "talk", state: "listening" }, ms);
    if (party) this.opts.playback?.warm(party.connection);
    this.log(`talk: ${from} listens`);
    return { ok: true, talk: this.view() };
  }

  /** The person pressed send: the audio becomes text now (`thinking`, until `say` or `quiet`). */
  hearing(from: string) {
    if ((this.busy && !this.following) || this.closed) return;
    this.show({ t: "talk", state: "thinking" });
    this.log(`talk: ${from}'s voice becomes text`);
  }

  /**
   * Nothing was said (silence, noise, an empty transcript): the overlay closes quietly. With
   * `missed` (the person pressed send and no words were found, design round 8's H2) the shrimp
   * says "I didn't catch that." and listens once more, once: a second miss closes quietly.
   */
  quiet(from: string, why: string, missed = false) {
    this.log(`talk: nothing to send from ${from} (${why})`);
    if ((this.busy && !this.following) || this.closed) return;
    const s = this.view().state;
    if (s !== "listening" && s !== "thinking") return;
    if (missed && !this.missedOnce && !this.following) {
      this.missedOnce = true;
      this.log(`talk: ${from}: "${BUBBLES.missed}", it listens once more`);
      return this.showSettled({ text: BUBBLES.missed, done: false });
    }
    this.toIdle();
  }

  /** A device wanted to talk, but voice is not set up on this hub: a short error bubble. */
  voiceUnavailable(party?: Party) {
    if (!this.mayAct(party)) return this.tellRefused(party, this.elsewhere(party), "listen");
    if ((this.busy && !this.following) || this.closed) return;
    this.spoke(party);
    this.show(
      { t: "talk", state: "error", text: BUBBLES.voiceOff, note: BUBBLES.voiceSetup },
      errorTime(BUBBLES.voiceOff),
    );
  }

  /**
   * A spoken sentence is lost after the recording (speech to text failed, or it is too long:
   * `text`): a short error bubble on the overlay that waits on it, never the dots on and on
   * (#323). Only while the screen still shows that sentence's thinking and this device may act
   * on it; when something else shows by now (a sentence from the API took the shrimp, another
   * device listens), the device that heard it is told alone (`talkNoteTo`) and then sees that
   * again; on an idle screen nothing (the overlay closed already).
   */
  voiceFailed(p?: Party, text: string = BUBBLES.voiceFailed) {
    if (this.closed) return;
    const state = this.view().state;
    const waits = state === "thinking" && (!this.busy || this.following) && this.mayAct(p);
    if (waits) return this.show({ t: "talk", state: "error", text }, errorTime(text));
    if (p && state !== "idle") this.opts.hub.talkNoteTo(p.connection, text);
  }

  /**
   * A turn the brain started by itself (the harness's own scheduling or background work): its
   * tool calls run under the same policy; it reaches the user through `say`, `reply`, an
   * approval or a widget.
   */
  unprompted(events: AsyncIterable<BrainEvent>) {
    const brain = this.opts.brain();
    // An earlier turn of its own still finishing here is over: the brain started the next.
    if (this.turn?.unprompted && !this.turn.dismissed) this.endExchange(this.turn);
    if (!brain || this.closed || (this.turn && !this.turn.dismissed)) {
      // Nothing to take it (no brain, or the user's turn runs): its approvals are refused.
      void (async () => {
        for await (const e of events) if (e.type === "approval") brain?.answerApproval(e.id, false);
      })();
      return;
    }
    if (!this.selfStart("a turn")) {
      // Past the cap: the turn is cancelled at once, its approvals refused.
      void brain.cancel();
      void (async () => {
        for await (const e of events) if (e.type === "approval") brain.answerApproval(e.id, false);
      })();
      return;
    }
    const x = this.exchange(brain, true);
    this.turn = x;
    this.opts.brainLog?.append({ kind: "unprompted" });
    this.log("talk: the brain started a turn by itself");
    void this.run(x, events).finally(() => x.resolveEnded());
  }

  private exchange(brain: Brain, unprompted: boolean): Exchange & { resolveEnded: () => void } {
    let resolveEnded!: () => void;
    return {
      brain,
      owner: unprompted ? undefined : null,
      unprompted,
      shown: false,
      phase: "turn",
      reply: null,
      text: "",
      approval: null,
      dismissed: false,
      closed: false,
      next: null,
      harness: new Map(),
      ended: new Promise<void>((r) => (resolveEnded = r)),
      resolveEnded: () => resolveEnded(),
    };
  }

  /** The user's sentence takes over: the brain's own turn is left to end, unseen. */
  private supersede(x: Exchange) {
    x.dismissed = true;
    const a = x.approval;
    if (a) {
      a.cancelTimer();
      x.approval = null;
      if (a.settle) a.settle(false, "the user's sentence", "dismissed");
      else x.brain.answerApproval(a.id, false);
      this.opts.brainLog?.append({
        kind: "answer",
        tool: a.tool,
        answer: "no",
        by: "the user's sentence",
      });
    }
  }

  // ---------- the daily rotation ----------

  /** The kept session was opened on another local day than today. */
  private dayChanged(brain: Brain): boolean {
    const s = brain.session();
    if (!s) return false;
    return this.day(s.created) !== this.day(this.opts.clock.now());
  }

  private day(ms: number): string {
    const w = wallTime(ms, this.opts.timeZone ?? localTimeZone());
    return `${w.year}-${w.month}-${w.day}`;
  }

  /**
   * Ask the old session for its summary, rotate, and return the sentence with the summary handed
   * over (or alone, when there is none). A failed summary still rotates.
   */
  private async rotate(x: Exchange, sentence: string): Promise<string> {
    const old = x.brain.session();
    x.phase = "summary";
    this.log(`talk: a new day: session ${old?.id ?? "?"} hands over and rotates`);
    let text = "";
    let error: string | undefined;
    let timedOut = false;
    const cancel = this.opts.clock.later(SUMMARY_TIMEOUT_MS, () => {
      timedOut = true;
      void x.brain.cancel();
    });
    try {
      for await (const e of x.brain.send(SUMMARY_PROMPT)) {
        if (e.type === "text") text += e.text;
        else if (e.type === "approval") x.brain.answerApproval(e.id, false);
        else if (e.type === "end" && e.reason !== "end_turn")
          error = timedOut
            ? `no summary within ${SUMMARY_TIMEOUT_MS / 1000} s`
            : `${e.reason}${e.message ? `: ${e.message}` : ""}`;
      }
    } catch (e) {
      error = (e as Error).message;
    } finally {
      cancel();
    }
    const clean = text.replace(/\s+/g, " ").trim();
    const summary =
      error || !clean || /^nothing[.!]?$/i.test(clean) ? null : cut(clean, SUMMARY_MAX);
    if (!error && !clean) error = "no summary came back";
    const wasUntrusted = this.untrusted;
    try {
      await x.brain.rotate();
    } catch (e) {
      this.log(`talk: the rotation failed: ${(e as Error).message}`);
      error ??= `rotation: ${(e as Error).message}`;
    }
    x.phase = "turn";
    // The handover carries what the old session read: the next session starts where it left
    // off (it opens with the next turn).
    if (wasUntrusted && summary) {
      this.carryUntrusted = old?.id ?? "no-session";
      // Said now, not when the new session is first checked (its first outbound tool, or its
      // own first connection result): the mark holds from the handover on.
      this.log(
        "talk: the handover comes from a session that read content from a connection; web fetching asks in the next session too",
      );
    }
    this.opts.brainLog?.append({
      kind: "rotate",
      ...(old ? { from: old.id } : {}),
      ...(summary ? { summary } : {}),
      ...(error ? { error: cut(error, 300) } : {}),
    });
    if (this.opts.brainLog)
      writeHandover(this.opts.brainLog.dir, {
        at: new Date(this.opts.clock.now()).toISOString(),
        ...(old ? { from: old.id } : {}),
        summary,
        ...(error ? { error } : {}),
      });
    this.log(
      `talk: rotated${summary ? ` with a summary (${summary.length} characters)` : ` without a summary${error ? ` (${error})` : ""}`}`,
    );
    return summary ? handoverPrompt(summary, sentence) : sentence;
  }

  /**
   * The overlay opened listening on a device (#118: the double press, or the middle button on
   * a reply that awaits). The device shows `listening`; the hub closes it after `LISTEN_MS`
   * without a sentence (the device that opened it closes sooner, after its ~8 s without
   * speech, and says `dismiss`). Refused while the user's turn runs or an approval waits.
   */
  listenStart(by: string, party?: Party): TalkResult {
    if (this.closed) return { ok: false, status: 409, error: "the hub stops" };
    if (!this.mayAct(party)) return this.elsewhere(party);
    // After a reply the person may speak again at once, while its turn works on.
    const follow = this.followable();
    if (this.busy && !follow && !this.following) return this.busyResult();
    // As for voice (`listenFor`): a question on show keeps the overlay (another device's
    // double press must not hide it while it waits for its answer).
    if (this.view().state === "approval")
      return { ok: false, status: 409, error: "a question waits for its answer", code: "busy" };
    if (!this.following) this.follow(follow);
    // A turn the brain started by itself gives way, as to a typed sentence.
    if (this.turn?.unprompted && !this.turn.dismissed) this.supersede(this.turn);
    this.spoke(party);
    this.log(`talk: ${by} listens`);
    this.show({ t: "talk", state: "listening" }, LISTEN_MS);
    return { ok: true, talk: this.view() };
  }

  /**
   * The device sent what was said (#118, the middle button while listening): `text` is the
   * typed stand-in for speech (voice, #119, brings audio instead). Without it nothing was said:
   * the overlay closes.
   */
  async listenEnd(text: string | undefined, by: string, party?: Party): Promise<TalkResult> {
    // Another device's press must not close the owner's exchange ("nothing heard").
    if (!this.mayAct(party)) return this.elsewhere(party);
    if (text?.trim()) return this.say(text, by, { party });
    if (this.busy && !this.following)
      return { ok: false, status: 409, error: "busy", code: "busy" };
    this.log(`talk: nothing heard from ${by}; the overlay closes`);
    this.toIdle();
    return { ok: true, talk: this.view() };
  }

  /**
   * Yes or No to the approval on show. `approval` is the id the answerer saw: a Yes must name it
   * (a late or blind Yes must never answer a newer question); a No may leave it out.
   */
  answer(
    yes: boolean,
    by: string,
    approval?: string,
    source?: AnswerSource,
    from: { party?: Party; rev?: number } = {},
  ): TalkResult {
    const x = this.turn;
    const a = x && !x.dismissed ? x.approval : null;
    if (!x || !a) return { ok: false, status: 409, error: "there is no question to answer" };
    // Only the exchange's owner answers it.
    if (!this.mayAct(from.party)) return this.elsewhere(from.party);
    // An answer to what the device showed: a revision that is not the one on show answered
    // something that changed meanwhile. The question stays open (#100).
    if (from.rev !== undefined && from.rev !== this.opts.hub.talkRev().now) {
      this.log(`talk: an answer from ${by} names a talk state that changed meanwhile: refused`);
      return { ok: false, status: 409, error: "that changed: look again", code: "stale" };
    }
    // A question about an outside action: a Yes counts only from this machine's CLI key or a
    // paired shrimp on an encrypted link (`mayApproveOutside`). The question stays open.
    if (yes && a.settle && !(this.opts.mayApproveOutside ?? mayApproveOutside)(source)) {
      this.log(`talk: a yes from ${by} to ${a.tool} does not count (an outside action)`);
      return { ok: false, status: 403, error: OUTSIDE_YES_ONLY };
    }
    // Loosening a setting: a Yes on a shrimp, i.e. a paired device its record trusts (every one
    // unless `device trust <name> off`), or this machine's CLI key.
    if (yes && a.settle && a.loosening && !mayConfirmLoosening(source)) {
      this.log(`talk: a yes from ${by} to ${a.tool} does not count (needs a yes on a shrimp)`);
      return { ok: false, status: 403, error: SHRIMP_YES_ONLY };
    }
    // A Yes to an outside action from a device or the phone must name the question and what it
    // showed: firmware (or an app) before talk ownership sends no revision, and its Yes never
    // counts there.
    if (
      yes &&
      a.settle &&
      (source?.kind === "device" || source?.kind === "phone") &&
      (approval === undefined || from.rev === undefined)
    ) {
      this.log(
        `talk: a yes from ${by} to ${a.tool} names no revision: it does not count (an outside action)`,
      );
      return {
        ok: false,
        status: 403,
        error: "a yes to an outside action names the question and its revision (rev)",
        code: "unnamed",
      };
    }
    if (yes && approval === undefined)
      return {
        ok: false,
        status: 400,
        error: "a yes names the question it answers (approval: the id the talk state shows)",
      };
    if (approval !== undefined && approval !== a.id)
      return { ok: false, status: 409, error: "that question is gone", code: "stale" };
    this.spoke(from.party, x);
    this.settleApproval(x, yes, by);
    return { ok: true, talk: this.view() };
  }

  /**
   * Close the overlay; the user's running turn is cancelled, and so is a turn the brain started
   * by itself once it is on the overlay (one that works unseen goes on).
   */
  dismiss(by: string, party?: Party): TalkResult {
    this.opts.playback?.cancel();
    // The hub filters out a dismiss from a device outside the conversation.
    // A shared announcement can still be closed on another screen.
    if (party && this.viewOwner !== null && this.viewOwner !== party.who)
      this.log(`talk: ${by} closes an exchange another device holds`);
    this.clearTimer();
    const x = this.turn;
    if (x && !x.dismissed && x.next) {
      const n = x.next;
      x.next = null;
      n.cancelWait?.();
      // A sentence waited for the turn before it: the person stops waiting. That turn is
      // cancelled and the sentence dropped (said here, not lost silently).
      if (n.sentence) {
        this.log(
          `talk: dismissed by ${by} while a sentence waited: the turn before it is cancelled, the sentence (${n.sentence.text.length} characters) is dropped`,
        );
        this.cancelTurn(x, by);
        this.toIdle();
        return { ok: true, talk: this.view() };
      }
      // The listen for the next sentence closes; the turn before it by its reply's rule.
      this.log(`talk: the next sentence's listen closed by ${by}`);
    }
    // The brain answered (done) and works on: closing the bubble does not stop the work.
    if (x && !x.dismissed && !x.unprompted && !x.approval && x.reply?.done) {
      if (!x.closed) this.log(`talk: the bubble closed by ${by}; the brain works on`);
      x.closed = true;
      this.toIdle();
      return { ok: true, talk: this.view() };
    }
    if (x && !x.dismissed && (!x.unprompted || x.shown)) {
      this.cancelTurn(x, by);
      this.log(`talk: dismissed by ${by}; the turn is cancelled`);
    }
    this.toIdle();
    return { ok: true, talk: this.view() };
  }

  private cancelTurn(x: Exchange, by: string) {
    x.dismissed = true;
    x.approval?.cancelTimer();
    x.approval?.settle?.(false, by, "dismissed");
    x.approval = null;
    void x.brain.cancel();
    this.opts.brainLog?.append({ kind: "dismiss", by });
  }

  /**
   * The device's own clock (design round 8): the reply on show has been read there, every part
   * once (`talk` `shown`). Only the owner's view counts (anyone's when nobody owns it), and only
   * for the reply on show now (a `rev` from before its words came is an earlier bubble's). What
   * the timer would do happens now: a reply that ends closes (the brain works on), one that
   * awaits listens. While its turn still runs, one that ends closes and the brain works on; one
   * that awaits listens as soon as the turn ends.
   */
  shown(by: string, party?: Party, rev?: number): void {
    const t = this.opts.hub.talkState();
    if (t.state !== "reply") return;
    if (party && this.viewOwner !== null && this.viewOwner !== party.who) return;
    if (rev !== undefined && this.replyFrom !== null && revBefore(rev, this.replyFrom)) return;
    // "shown" can arrive before the last spoken word. The normal timer will
    // finish the bubble after the speaker drains. Dismiss still stops it at once.
    if (this.opts.playback?.playing) return;
    if (this.due) {
      const due = this.due;
      this.clearTimer();
      due();
      return;
    }
    if (t.awaits) {
      this.shownEarly = true;
      return;
    }
    const x = this.turn;
    if (x && !x.dismissed && !x.closed && !x.approval && x.reply?.done) {
      x.closed = true;
      this.log(`talk: the bubble was read on ${by}; the brain works on`);
      this.toIdle();
    }
  }

  /**
   * The person holds the reply on show (`talk` `hold`: a finger on the glass, the middle
   * button): the hub waits `HOLD_MS` longer than it would (the device runs on by itself after
   * that long and then says `shown`). Once per reply: the timer moves to `HOLD_MS` after
   * where it was due, and later holds keep it there. Like `shown`, only the device that shows
   * the reply as its own counts (anyone's when nobody owns it), and only for the words on show.
   */
  hold(by: string, party?: Party, rev?: number): void {
    if (this.opts.hub.talkState().state !== "reply") return;
    if (party && this.viewOwner !== null && this.viewOwner !== party.who) return;
    if (rev !== undefined && this.replyFrom !== null && revBefore(rev, this.replyFrom)) return;
    const now = this.opts.clock.now();
    if (!this.due || this.dueAt === null) {
      if (this.heldUntil === 0) this.heldUntil = now + HOLD_MS;
      return;
    }
    this.holdCap ??= this.dueAt + HOLD_MS;
    this.heldUntil = this.holdCap;
    if (this.dueAt >= this.holdCap) return;
    const due = this.due;
    this.clearTimer();
    this.log(`talk: the bubble is held on ${by}`);
    this.arm(this.holdCap - now, due);
  }

  /**
   * A shrimp cannot show the approval on show (`talk` `unshown`, ADR 0015 with design round 8:
   * safe mode's card or an update under way stands above approvals on the device): the hub
   * hears it at once instead of waiting out the question's time. The question stays open for
   * the phone and the CLI (which can answer it now), leaves that shrimp's place in the phone's
   * list, and a time-out names why (the log, the brain's log, the phone's "who answered").
   * Only for the approval on show (an older id is ignored), and only once per shrimp.
   */
  unshown(
    by: string,
    approval: string | undefined,
    why: "safe" | "update" | null,
    name: string | null,
  ): void {
    const x = this.turn;
    const a = x && !x.dismissed ? x.approval : null;
    if (!a || (approval !== undefined && approval !== a.id)) return;
    const words = UNSHOWN_WHY[why ?? "update"];
    const who = name ?? by;
    if (a.unshown?.names.includes(who)) return;
    a.unshown = {
      names: [...(a.unshown?.names ?? []), who],
      why: `${by} could not show it: ${words}`,
    };
    this.log(
      `talk: ${by} cannot show the question about ${a.tool} now (${words}): answer it on the phone or with \`openshrimp say --yes\` / \`--no\` before its time runs out`,
    );
  }

  /**
   * A shrimp that said `unshown` shows the approval now (`talk` `shown` naming it: the update
   * failed or ended without a restart, safe mode is over): it is on that shrimp again, in the
   * phone's list and for a time-out's words. Only for the approval on show.
   */
  shownAgain(by: string, approval: string, name: string | null): void {
    const x = this.turn;
    const a = x && !x.dismissed ? x.approval : null;
    if (!a || approval !== a.id || !a.unshown) return;
    const who = name ?? by;
    if (!a.unshown.names.includes(who)) return;
    const names = a.unshown.names.filter((n) => n !== who);
    a.unshown = names.length > 0 ? { ...a.unshown, names } : undefined;
    this.log(`talk: ${by} shows the question about ${a.tool} again`);
  }

  /** The `reply` tool, called by the hub's own brain over MCP. */
  reply(rawText: unknown, done: unknown): CallToolResult {
    return this.speak(rawText, done, "reply");
  }

  /**
   * The `say` tool: the brain speaks up by itself. Inside the user's turn it is `reply`; from
   * idle it opens the overlay; while the user is in an exchange it waits its turn.
   */
  speakUp(rawText: unknown, done: unknown): CallToolResult {
    return this.speak(rawText, done, "say");
  }

  private speak(rawText: unknown, done: unknown, via: "reply" | "say"): CallToolResult {
    if (typeof rawText !== "string" || typeof done !== "boolean")
      return result(`${via} needs text (a string) and done (true or false).`, true);
    const text = rawText.trim();
    // An empty reply that ends is a nod (design round 8, N1): the result shows on screen.
    if (!text && (via === "say" || !done))
      return result(
        via === "say"
          ? "The text is empty: say something."
          : "A question needs words: an empty reply is only for done true (a nod).",
        true,
      );
    if (!done && text.length > QUESTION_LIMIT)
      return result(
        `Too long for a question: ${text.length} characters. A reply that waits for the user's answer is one bubble, at most ${QUESTION_LIMIT}; ask it shorter and call ${via} again.`,
        true,
      );
    if (text.length > REPLY_LIMIT)
      return result(
        `Too long: ${text.length} characters. The bubble holds ${REPLY_LIMIT}; say it shorter and call ${via} again.`,
        true,
      );
    const bubble: Bubble = { text, done };
    const x = this.turn && !this.turn.dismissed ? this.turn : null;
    if (x?.phase === "summary")
      return result("Not now: write the summary as plain text, with no tools.", true);
    if (!x) {
      // The user closed this conversation while the brain was still on it: not reopened.
      if (this.turn?.dismissed && !this.turn.unprompted)
        return result(
          "The user closed this conversation: do not reopen it now. End your turn.",
          true,
        );
      if (via === "reply")
        return result(
          "Nobody is listening: the user closed the conversation. To speak up by yourself, use say.",
          true,
        );
      return this.sayByItself(bubble);
    }
    // The person has started their next sentence after this turn's reply: not shown over it.
    if (x.next && !x.unprompted) {
      x.reply = bubble;
      this.opts.brainLog?.append({ kind: "reply", text, done, ...(via === "say" ? { via } : {}) });
      this.log(
        "talk: the brain's later bubble is not shown: the user has moved on to the next sentence",
      );
      return result(
        "Not shown: the user has already started their next sentence; it comes to you as the next message once this turn ends. End your turn.",
      );
    }
    if (this.unseen(x)) return this.enqueue(bubble, via);
    x.shown = true;
    x.closed = false;
    x.reply = bubble;
    this.viewOf(x);
    this.opts.brainLog?.append({ kind: "reply", text, done, ...(via === "say" ? { via } : {}) });
    if (!x.approval) {
      this.show(replyTalk(text, done));
      x.speech?.play(text);
    }
    return result(
      done
        ? "Shown. The bubble closes by itself; end your turn (or keep working and come back later)."
        : "Shown. The user's answer comes as the next message; end your turn.",
    );
  }

  /** `say` with no turn running at all: open the overlay now, or wait for it. */
  private sayByItself(b: Bubble): CallToolResult {
    if (!this.selfStart("say"))
      return result(
        `You have spoken up by yourself ${this.selfStartCap} times in the last hour, the most allowed. Show a widget instead, or wait for the user.`,
        true,
      );
    if (this.view().state !== "idle") return this.enqueue(b, "say");
    this.opts.brainLog?.append({ kind: "reply", text: b.text, done: b.done, via: "say" });
    this.viewPick();
    this.log(
      `talk: the brain speaks up by itself${this.viewOwner ? "" : " (nobody owns it: no device spoke lately, no trusted board)"}`,
    );
    this.showSettled(b);
    return result(
      b.done
        ? "Shown. The bubble closes by itself."
        : "Shown. The user's answer comes as the next message.",
    );
  }

  private enqueue(b: Bubble, via: "reply" | "say"): CallToolResult {
    if (this.waiting.length >= SAY_QUEUE_MAX)
      return result(
        `The user is in a conversation and ${this.waiting.length} of your messages already wait. Try later, or show a widget.`,
        true,
      );
    this.waiting.push(b);
    this.opts.brainLog?.append({ kind: "reply", text: b.text, done: b.done, via, queued: true });
    this.log(`talk: the brain's bubble waits for the overlay (${this.waiting.length} waiting)`);
    return result(
      "The user is in another conversation: your message waits its turn and shows when it ends. End your turn.",
    );
  }

  /** A tool call the brain made over MCP, with its result: into the brain log. */
  observe(tool: string, args: unknown, r: CallToolResult) {
    if (tool === "reply" || tool === "say") return;
    // A failed call can carry a whole draft. A successful lookup can return private rows.
    if (tool === "send_page" || tool === "live_page" || (tool === "guide" && r.isError)) {
      const success = tool === "send_page" ? "delivered" : "ok";
      this.opts.brainLog?.append({
        kind: "tool",
        tool,
        args: "[private]",
        result: r.isError ? "failed" : r.structuredContent?.duplicate ? "duplicate" : success,
        ...(r.isError ? { error: true as const } : {}),
      });
      return;
    }
    const out = r.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
    this.opts.brainLog?.append({
      kind: "tool",
      tool,
      // The legacy alias ignores all arguments, including any draft sent by mistake.
      args: tool === "app_guide" ? "{}" : cut(JSON.stringify(args ?? {}), LOG_CUT),
      result: cut(out, LOG_CUT),
      ...(r.isError ? { error: true as const } : {}),
    });
  }

  /** Stop the timers (the hub's shutdown); a running turn ends with the brain. */
  close() {
    this.opts.playback?.close();
    this.closed = true;
    this.clearTimer();
    this.turn?.approval?.cancelTimer();
    this.turn?.approval?.settle?.(false, "the hub stops", "dismissed");
  }

  // ---------- the turn ----------

  private async run(x: Exchange, events: AsyncIterable<BrainEvent>) {
    let end: Extract<BrainEvent, { type: "end" }> = { type: "end", reason: "error" };
    try {
      for await (const e of events) {
        if (e.type === "end") {
          end = e;
          break;
        }
        if (e.type === "tool") this.onTool(x, e);
        if (x.dismissed) {
          if (e.type === "approval") x.brain.answerApproval(e.id, false);
          continue;
        }
        if (e.type === "text") {
          x.text += e.text;
          if (!x.reply && !x.approval && !x.next && x.speech)
            x.speech.prepare(x.text.slice(0, REPLY_LIMIT).replace(/\s+/g, " "));
        } else if (e.type === "approval") this.onApproval(x, e);
      }
    } catch (e) {
      end = { type: "end", reason: "error", message: (e as Error).message };
    }
    x.approval?.cancelTimer();
    x.approval?.settle?.(false, "the turn's end", "dismissed");
    x.approval = null;
    this.opts.brainLog?.append({
      kind: "end",
      reason: end.reason,
      ...(end.message ? { message: cut(end.message, 300) } : {}),
    });
    if (end.message) this.log(`talk: the turn ended (${end.reason}): ${end.message}`);
    this.endExchange(x);
    x.next?.cancelWait?.();
    if (x.dismissed || this.closed) return;
    // The person's next sentence came after the reply: it goes now (or, still being said, it
    // comes as a sentence of its own); nothing of this turn shows over it.
    if (x.next) {
      const w = x.next.sentence;
      x.next = null;
      if (w) this.deliver(w);
      return;
    }
    // Its bubble was closed and it said nothing since: nothing to show again.
    if (x.closed) return;
    if (x.reply || !x.unprompted) this.viewOf(x);
    if (x.unprompted) {
      // Its plain text is not for the user (it speaks with say or reply); only what it showed.
      if (x.reply) this.showSettled(x.reply);
      else if (x.shown) this.toIdle();
      return;
    }
    if (x.reply) return this.showSettled(x.reply);
    if (end.reason === "limit")
      return this.show(
        { t: "talk", state: "error", text: BUBBLES.resting },
        errorTime(BUBBLES.resting),
      );
    if (end.reason === "cancelled") return this.toIdle();
    const fallback = x.text.replace(/\s+/g, " ").trim();
    if (fallback) {
      const text = cut(fallback, REPLY_LIMIT);
      this.opts.brainLog?.append({ kind: "fallback", text });
      this.show({ t: "talk", state: "reply", text }, replyEndsMs(text));
      if (end.reason === "end_turn") x.speech?.play(text);
      return;
    }
    this.show(
      {
        t: "talk",
        state: "error",
        text: end.reason === "refusal" ? BUBBLES.refusal : BUBBLES.failed,
      },
      errorTime(end.reason === "refusal" ? BUBBLES.refusal : BUBBLES.failed),
    );
  }

  private endExchange(x: Exchange) {
    if (this.turn === x) this.turn = null;
  }

  /** The harness's own tool calls (web search, a command) go into the brain log as they end. */
  private onTool(x: Exchange, e: Extract<BrainEvent, { type: "tool" }>) {
    if (
      x.speech &&
      !x.dismissed &&
      !x.next &&
      !x.approval &&
      (e.status === "running" || e.status === "pending") &&
      (e.name === toolName("reply") || e.name === "reply") &&
      e.input &&
      typeof e.input === "object" &&
      "text" in e.input &&
      typeof e.input.text === "string"
    )
      x.speech.prepare(e.input.text.slice(0, REPLY_LIMIT));
    if (e.name.startsWith(HUB_PREFIX) || e.name in TOOL_POLICY || this.opts.isAppAction?.(e.name))
      return; // the hub's own: logged with its result by observe()
    const seen = x.harness.get(e.id) ?? { name: e.name, input: undefined };
    if (e.input !== undefined) seen.input = e.input;
    x.harness.set(e.id, seen);
    if (e.status !== "done" && e.status !== "failed") return;
    x.harness.delete(e.id);
    this.opts.brainLog?.append({
      kind: "tool",
      tool: seen.name,
      args: cut(JSON.stringify(seen.input ?? {}), LOG_CUT),
      result: e.status,
      ...(e.status === "failed" ? { error: true as const } : {}),
    });
  }

  private onApproval(x: Exchange, e: Extract<BrainEvent, { type: "approval" }>) {
    const tool = e.tool.startsWith(HUB_PREFIX) ? e.tool.slice(HUB_PREFIX.length) : e.tool;
    const policy = policyFor(tool, e.input, {
      isAppAction: this.opts.isAppAction,
      folder: this.opts.brainFolder,
      untrusted: this.untrusted,
      ...(this.opts.hubDirs ? { hubDirs: this.opts.hubDirs } : {}),
    });
    if (policy === "runs") {
      x.brain.answerApproval(e.id, true);
      return;
    }
    // The hub's own files (approval requests, the local key, secrets): refused, never asked.
    if (policy === "never") {
      this.log(`talk: ${tool} refused without asking: it reaches the hub's own files`);
      this.opts.brainLog?.append({
        kind: "tool",
        tool,
        args: cut(JSON.stringify(e.input ?? {}), LOG_CUT),
        result: "refused: the hub's own files",
        error: true,
      });
      x.brain.answerApproval(e.id, false);
      return;
    }
    // One question at a time: a second while one is open is refused (the brain hears No).
    // A turn the brain started by itself does not interrupt the user's exchange to ask.
    if (
      x.approval ||
      x.phase === "summary" ||
      this.unseen(x) ||
      (this.turn === x && this.following)
    ) {
      if ((x.unprompted || x.closed) && !x.approval)
        this.log(`talk: ${tool} refused: the user is in an exchange`);
      else if (x.next) this.log(`talk: ${tool} refused: the user is saying their next sentence`);
      x.brain.answerApproval(e.id, false);
      return;
    }
    x.shown = true;
    x.closed = false;
    this.viewOf(x);
    const q = approvalQuestion(tool, e.input, {
      own: e.tool.startsWith(HUB_PREFIX) || !!this.opts.isAppAction?.(tool),
      now: this.opts.clock.now(),
      ...(this.opts.timeZone ? { timeZone: this.opts.timeZone } : {}),
    });
    const question = q.text;
    const cancelTimer = this.opts.clock.later(
      this.opts.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS,
      () => {
        if (this.turn === x && x.approval?.id === e.id) this.settleApproval(x, false, "time-out");
      },
    );
    x.approval = {
      id: e.id,
      tool,
      cancelTimer,
      question,
      headline: q.headline,
      detail: q.detail,
      at: this.opts.clock.now(),
    };
    this.opts.brainLog?.append({ kind: "approval", tool, question });
    this.log(`talk: the brain asks to run ${tool}`);
    this.show(approvalTalk(q, e.id));
  }

  private settleApproval(x: Exchange, yes: boolean, by: string) {
    const a = x.approval;
    if (!a) return;
    // A question no shrimp could show times out with why (`unshown`), not silently.
    if (by === "time-out" && a.unshown) by = `time-out (${a.unshown.why})`;
    a.cancelTimer();
    x.approval = null;
    for (const fn of [...this.settledListeners])
      try {
        fn({ id: a.id, yes, by });
      } catch (e) {
        this.log(`talk: a listener failed: ${(e as Error).message}`);
      }
    if (a.settle) a.settle(yes, by, by.startsWith("time-out") ? "time-out" : "no");
    else x.brain.answerApproval(a.id, yes);
    this.opts.brainLog?.append({ kind: "answer", tool: a.tool, answer: yes ? "yes" : "no", by });
    this.log(`talk: ${a.tool} ${yes ? "allowed" : "refused"} (${by})`);
    this.show(
      x.reply && !x.next ? replyTalk(x.reply.text, x.reply.done) : { t: "talk", state: "thinking" },
    );
  }

  // ---------- approvals the hub asks itself (#129) ----------

  /**
   * Ask the person on the overlay, for the hub itself (a connection's tool set to ask, loosening
   * a setting): Yes / No, as an approval of the brain's; no answer is a No. Only inside an open
   * exchange, and by the same rules as the brain's approvals (one question at a time; a turn the
   * brain started by itself does not interrupt the user's exchange).
   */
  askOutside(ask: OutsideAsk): Promise<OutsideAnswer> {
    const x = this.turn && !this.turn.dismissed ? this.turn : null;
    if (!x || this.closed) return Promise.resolve({ yes: false, why: "nobody" });
    if (x.approval || x.phase === "summary" || this.unseen(x) || this.following) {
      this.log(`talk: ${ask.tool} could not ask: another question is open or the user is busy`);
      return Promise.resolve({ yes: false, why: "busy" });
    }
    return new Promise((resolve) => {
      const id = `hub-${this.outsideRun}-${++this.outsideIds}`;
      x.shown = true;
      x.closed = false;
      this.viewOf(x);
      const q = typeof ask.question === "string" ? plainQuestion(ask.question) : ask.question;
      const question = q.text;
      const cancelTimer = this.opts.clock.later(
        this.opts.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS,
        () => {
          if (this.turn === x && x.approval?.id === id) this.settleApproval(x, false, "time-out");
        },
      );
      x.approval = {
        id,
        tool: ask.tool,
        ...(ask.loosening ? { loosening: true } : {}),
        ...(ask.loosen ? { loosen: ask.loosen } : {}),
        question,
        headline: q.headline,
        detail: q.detail,
        at: this.opts.clock.now(),
        outside: true,
        cancelTimer,
        settle: (yes, by, why = "no") => resolve(yes ? { yes: true, by } : { yes: false, why, by }),
      };
      this.opts.brainLog?.append({ kind: "approval", tool: ask.tool, question });
      this.log(`talk: the hub asks before ${ask.tool}`);
      this.show(approvalTalk(q, id));
    });
  }

  /**
   * A server's question during a call, in its whole text, into the brain log only (the bubble
   * shows a short piece of it, or nothing when the Yes to the hub's own question answered it).
   */
  noteServerAsks(tool: string, text: string, answeredBy: string | null) {
    const log = this.opts.brainLog;
    if (!log) return;
    log.append({ kind: "approval", tool: `${tool}, its words`, question: cut(text, LOG_CUT) });
    if (answeredBy)
      log.append({
        kind: "answer",
        tool,
        answer: "yes",
        by: `the yes to the hub's question for this call (${answeredBy})`,
      });
  }

  /**
   * A connection result or stored list reached the brain: its session holds content from outside (a mail
   * can say anything). Until the session rotates, the harness's outbound tools ask (policy.ts).
   */
  markUntrusted(source: "a connection" | "a saved list" = "a connection") {
    this.markSession(this.opts.brain()?.session()?.id ?? "no-session", source);
  }

  private markSession(id: string, source = "a connection") {
    if (this.untrustedSessions.includes(id)) return;
    this.untrustedSessions.push(id);
    this.untrustedSessions.splice(0, Math.max(0, this.untrustedSessions.length - UNTRUSTED_KEPT));
    if (this.opts.brainLog)
      writeUntrusted(this.opts.brainLog.dir, this.untrustedSessions, this.log);
    this.log(
      `talk: the brain's session has read content from ${source}; web fetching asks from now on in it`,
    );
  }

  /**
   * The brain's current session may hold content from a connection: it read a result
   * (`markUntrusted`), or an app the user approved to call a connection's tool can show it one.
   */
  get untrusted(): boolean {
    if (this.opts.connectionContent?.()) return true;
    const id = this.opts.brain()?.session()?.id ?? "no-session";
    if (this.carryUntrusted !== null) {
      // Until the next session has an id, the handover counts as untrusted already.
      if (id === this.carryUntrusted || id === "no-session") return true;
      this.carryUntrusted = null;
      this.markSession(id);
    }
    return this.untrustedSessions.includes(id);
  }

  // ---------- the state ----------

  /**
   * A bubble whose turn is over: one that ends closes 4 s later; one that awaits shows for a
   * message's time, then the shrimp listens (30 s) for the next sentence.
   */
  private showSettled(b: Bubble) {
    if (b.done) {
      this.show(replyTalk(b.text, true), replyEndsMs(b.text));
      return;
    }
    this.show(replyTalk(b.text, false), replyAwaitsMs(b.text), () => {
      // What the brain said by itself, with no device acting on it since: its listening is
      // nobody's, so no microphone opens by itself; the first device to press takes it.
      if (this.viewPicked && this.viewOwner !== null) {
        this.log("talk: the brain asked by itself: nobody's microphone opens for the answer");
        this.viewOwner = null;
      }
      this.viewPicked = false;
      this.show({ t: "talk", state: "listening" }, LISTEN_MS);
    });
  }

  /**
   * Show a state; with `closeAfter`, `next` after that long (default: idle), unless the user's
   * turn runs by then.
   */
  private show(talk: Talk, closeAfter?: number, next?: () => void) {
    this.clearTimer();
    if (talk.state === "listening" || talk.state === "error" || talk.state === "approval")
      this.opts.playback?.cancel();
    // A reply runs on the device's clock (design round 8): it says `shown` and `hold`. The same
    // words again keep that clock (and the hold and an early `shown`); new words start afresh.
    const words = talk.state === "reply" ? `${talk.awaits ? "?" : "."}${talk.text ?? ""}` : "";
    const fresh = words !== this.replyWords;
    if (fresh) {
      this.heldUntil = 0;
      this.holdCap = null;
      this.shownEarly = false;
    }
    this.opts.hub.setTalk(
      talk.state === "reply" ? { ...talk, paced: true } : talk,
      this.viewOwner,
      this.viewPicked,
    );
    this.replyWords = words;
    if (fresh) this.replyFrom = words ? this.opts.hub.talkRev().now : null;
    if (closeAfter !== undefined && !this.closed) {
      let ms = closeAfter;
      if (words && this.shownEarly) ms = 0;
      else if (words) ms += Math.max(0, this.heldUntil - this.opts.clock.now());
      const due = () => {
        if (this.busy && !this.following) return;
        if (words && this.opts.playback?.playing) return this.arm(100, due);
        if (next) next();
        else this.toIdle();
      };
      this.arm(ms, due);
    }
  }

  /** The timer: `due` after `ms` (`shown` runs it at once, `hold` puts it off). */
  private arm(ms: number, due: () => void) {
    this.due = due;
    this.dueAt = this.opts.clock.now() + ms;
    this.cancelTimer = this.opts.clock.later(ms, () => {
      this.cancelTimer = null;
      this.due = null;
      this.dueAt = null;
      due();
    });
  }

  /** The overlay closes; a bubble the brain said meanwhile shows now. */
  private toIdle() {
    this.opts.playback?.cancel();
    this.clearTimer();
    // The next sentence did not come (the listen heard nothing, or closed): the turn before it
    // works on unseen, as after a closed bubble.
    const x = this.turn;
    if (x && this.following) {
      x.next = null;
      x.closed = true;
      this.log("talk: no next sentence came; the turn before it works on unseen");
    }
    this.viewOwner = null;
    this.viewPicked = false;
    this.missedOnce = false;
    this.opts.hub.setTalk({ t: "talk", state: "idle" });
    const next = this.closed || this.busy ? undefined : this.waiting.shift();
    if (next) {
      this.log("talk: a bubble that waited shows now");
      this.viewPick();
      this.showSettled(next);
    }
  }

  private clearTimer() {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.due = null;
    this.dueAt = null;
  }
}

/** The talk state of an approval: the bubble's text, and the headline and detail (additive). */
function approvalTalk(q: Question, id: string): Talk {
  return {
    t: "talk",
    state: "approval",
    text: cut(q.text, REPLY_LIMIT),
    approval: id,
    headline: q.headline,
    ...(q.detail.length ? { detail: q.detail } : {}),
    // Who asks (design round 8, S2): the device's header. Never a third answer: an approval is
    // Yes or No for this call only (no "always allow" offer, round 8's I3 not built).
    ...(q.server ? { server: q.server.slice(0, SERVER_MAX) } : {}),
    ...(q.tool ? { tool: q.tool.slice(0, TOOL_MAX) } : {}),
    no: "No",
    yes: "Yes",
  };
}

const result = (text: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
});

/** The untrusted sessions kept (the current one, a few before it). */
const UNTRUSTED_KEPT = 8;
export const UNTRUSTED_FILE = "untrusted.json";

function readUntrusted(dir: string): string[] {
  try {
    const v = JSON.parse(readFileSync(join(dir, UNTRUSTED_FILE), "utf8")) as { sessions?: unknown };
    return Array.isArray(v.sessions)
      ? v.sessions.filter((x): x is string => typeof x === "string").slice(-UNTRUSTED_KEPT)
      : [];
  } catch {
    return [];
  }
}

function writeUntrusted(dir: string, sessions: string[], log: Log) {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `${UNTRUSTED_FILE}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify({ sessions }) + "\n", { mode: 0o600 });
    renameSync(tmp, join(dir, UNTRUSTED_FILE));
  } catch (e) {
    log(`talk: could not keep the untrusted session: ${(e as Error).message}`);
  }
}
