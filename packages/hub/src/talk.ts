import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SAY_MAX, TALK_TEXT_MAX, type Talk } from "@openshrimp/protocol";
import { APPROVAL_TIMEOUT_MS, type Brain, type BrainEvent } from "./brain/brain.ts";
import { toolName } from "./brain/claude-code.ts";
import { cut, LOG_CUT, type BrainLog } from "./brain/log.ts";
import { approvalQuestion, policyFor } from "./brain/policy.ts";
import type { Clock, Hub, Log } from "./hub.ts";

/**
 * The talk flow (#108, epic #100): a sentence in, a bubble out.
 *
 *   idle ─say→ thinking ─reply(done)→ reply ─4 s→ idle
 *                 │     ─reply(awaits)→ reply (awaits) ─30 s→ idle, or the next sentence
 *                 ├─ approval (No / Yes) ─answer or 120 s (No)→ thinking
 *                 └─ error (no brain, resting, failed) ─5 s→ idle
 *   dismiss: cancels the running turn, idle at once.
 *
 * One exchange at a time, one talk state per hub: a sentence while a turn runs is refused
 * ("busy"); there is no queue. The state reaches every device as the protocol's `talk` message
 * (`Hub.setTalk`). The bubble's text comes from the `reply` tool the hub offers only to its own
 * brain (mcp.ts); plain text the model writes without it is a fallback, cut at the limit.
 */

/** The bubble's limit, in characters: the `reply` tool's description says it, the tool enforces it. */
export const REPLY_LIMIT = TALK_TEXT_MAX;
/** A reply that ends stays this long after the turn ends, then the overlay closes. */
export const REPLY_ENDS_MS = 4000;
/** A reply that awaits keeps the exchange open this long for the user's next sentence. */
export const AWAIT_MS = 30_000;
/** An error bubble stays this long. */
export const ERROR_MS = 5000;

/** The short bubbles the hub writes itself (the brain writes every other one). */
export const BUBBLES = {
  noBrain: "I have no brain set up yet.",
  resting: "I'm resting for now. Try me again later.",
  refusal: "I can't help with that one.",
  failed: "Sorry, that didn't work. Try again?",
} as const;

export type TalkResult = { ok: true; talk: Talk } | { ok: false; status: number; error: string };

export interface TalkFlowOptions {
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
  approvalTimeoutMs?: number;
}

interface Exchange {
  brain: Brain;
  /** The last reply the brain gave in this turn. */
  reply: { text: string; done: boolean } | null;
  /** Plain model text, the fallback. */
  text: string;
  approval: { id: string; tool: string; cancelTimer: () => void } | null;
  dismissed: boolean;
  /** Resolves when the brain's turn has ended. */
  ended: Promise<void>;
}

const HUB_PREFIX = toolName("");

export class TalkFlow {
  private turn: Exchange | null = null;
  private cancelTimer: (() => void) | null = null;
  private readonly log: Log;
  private closed = false;

  constructor(private readonly opts: TalkFlowOptions) {
    this.log = opts.log ?? (() => {});
  }

  /** What the devices show now. */
  view(): Talk {
    return this.opts.hub.talkState();
  }

  /** A turn is running (a sentence is with the brain, or still finishing after a reply). */
  get busy(): boolean {
    return this.turn !== null && !this.turn.dismissed;
  }

  /** A sentence from the user (`POST /api/say`, `openshrimp say`, a device's `say` event). */
  async say(raw: string, from: string): Promise<TalkResult> {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text) return { ok: false, status: 400, error: "say something: the text is empty" };
    if (text.length > SAY_MAX)
      return { ok: false, status: 400, error: `a sentence is at most ${SAY_MAX} characters` };
    if (this.busy)
      return {
        ok: false,
        status: 409,
        error:
          "busy: the shrimp is still on the last sentence; wait for its answer or dismiss it (openshrimp say --dismiss)",
      };
    const brain = this.opts.brain();
    if (!brain) {
      const why = this.opts.offReason?.() ?? "not configured";
      this.log(`talk: a sentence from ${from}, but there is no brain (${why})`);
      this.show({ t: "talk", state: "error", text: BUBBLES.noBrain }, ERROR_MS);
      return {
        ok: false,
        status: 503,
        error: `no brain: ${why} (see docs/agents/hub.md, the brain)`,
      };
    }
    // A dismissed turn may still be finishing its cancel: let it end first (briefly).
    const previous = this.turn;
    if (previous)
      await Promise.race([
        previous.ended,
        new Promise((r) => this.opts.clock.later(5000, () => r(null))),
      ]);
    if (this.busy || this.closed)
      return { ok: false, status: 409, error: "busy: another sentence came first" };
    let ended!: () => void;
    const x: Exchange = {
      brain,
      reply: null,
      text: "",
      approval: null,
      dismissed: false,
      ended: new Promise<void>((r) => (ended = r)),
    };
    this.turn = x;
    this.opts.brainLog?.append({ kind: "say", text, from });
    this.log(`talk: a sentence from ${from} (${text.length} characters) goes to the brain`);
    this.show({ t: "talk", state: "thinking" });
    void this.run(x, brain.send(text)).finally(ended);
    return { ok: true, talk: this.view() };
  }

  /** Yes or No to the approval on show (`approval`: the id the device saw, if it says). */
  answer(yes: boolean, by: string, approval?: string): TalkResult {
    const x = this.turn;
    const a = x && !x.dismissed ? x.approval : null;
    if (!x || !a) return { ok: false, status: 409, error: "there is no question to answer" };
    if (approval !== undefined && approval !== a.id)
      return { ok: false, status: 409, error: "that question is gone" };
    this.settleApproval(x, yes, by);
    return { ok: true, talk: this.view() };
  }

  /** Close the overlay; a running turn is cancelled. */
  dismiss(by: string): TalkResult {
    this.clearTimer();
    const x = this.turn;
    if (x && !x.dismissed) {
      x.dismissed = true;
      x.approval?.cancelTimer();
      x.approval = null;
      void x.brain.cancel();
      this.opts.brainLog?.append({ kind: "dismiss", by });
      this.log(`talk: dismissed by ${by}; the turn is cancelled`);
    }
    this.show({ t: "talk", state: "idle" });
    return { ok: true, talk: this.view() };
  }

  /** The `reply` tool, called by the hub's own brain over MCP. */
  reply(rawText: unknown, done: unknown): CallToolResult {
    if (typeof rawText !== "string" || typeof done !== "boolean")
      return result("reply needs text (a string) and done (true or false).", true);
    const text = rawText.trim();
    if (!text) return result("The text is empty: say something.", true);
    if (text.length > REPLY_LIMIT)
      return result(
        `Too long: ${text.length} characters. The bubble holds ${REPLY_LIMIT}; say it shorter and call reply again.`,
        true,
      );
    const x = this.turn;
    if (!x || x.dismissed)
      return result("Nobody is listening: the user closed the conversation.", true);
    x.reply = { text, done };
    this.opts.brainLog?.append({ kind: "reply", text, done });
    if (!x.approval)
      this.show({ t: "talk", state: "reply", text, ...(done ? {} : { awaits: true }) });
    return result(
      done
        ? "Shown. The bubble closes by itself; end your turn."
        : "Shown. The user's answer comes as the next message; end your turn.",
    );
  }

  /** A tool call the brain made over MCP, with its result: into the brain log. */
  observe(tool: string, args: unknown, r: CallToolResult) {
    if (tool === "reply") return;
    const out = r.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
    this.opts.brainLog?.append({
      kind: "tool",
      tool,
      args: cut(JSON.stringify(args ?? {}), LOG_CUT),
      result: cut(out, LOG_CUT),
      ...(r.isError ? { error: true as const } : {}),
    });
  }

  /** Stop the timers (the hub's shutdown); a running turn ends with the brain. */
  close() {
    this.closed = true;
    this.clearTimer();
    this.turn?.approval?.cancelTimer();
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
        if (x.dismissed) continue;
        if (e.type === "text") x.text += e.text;
        else if (e.type === "approval") this.onApproval(x, e);
      }
    } catch (e) {
      end = { type: "end", reason: "error", message: (e as Error).message };
    }
    x.approval?.cancelTimer();
    x.approval = null;
    if (this.turn === x) this.turn = null;
    this.opts.brainLog?.append({
      kind: "end",
      reason: end.reason,
      ...(end.message ? { message: cut(end.message, 300) } : {}),
    });
    if (end.message) this.log(`talk: the turn ended (${end.reason}): ${end.message}`);
    if (x.dismissed || this.closed) return;
    if (x.reply) {
      const { text, done } = x.reply;
      this.show(
        { t: "talk", state: "reply", text, ...(done ? {} : { awaits: true }) },
        done ? REPLY_ENDS_MS : AWAIT_MS,
      );
      return;
    }
    if (end.reason === "limit")
      return this.show({ t: "talk", state: "error", text: BUBBLES.resting }, ERROR_MS);
    if (end.reason === "cancelled") return this.show({ t: "talk", state: "idle" });
    const fallback = x.text.replace(/\s+/g, " ").trim();
    if (fallback) {
      const text = cut(fallback, REPLY_LIMIT);
      this.opts.brainLog?.append({ kind: "fallback", text });
      return this.show({ t: "talk", state: "reply", text }, REPLY_ENDS_MS);
    }
    this.show(
      {
        t: "talk",
        state: "error",
        text: end.reason === "refusal" ? BUBBLES.refusal : BUBBLES.failed,
      },
      ERROR_MS,
    );
  }

  private onApproval(x: Exchange, e: Extract<BrainEvent, { type: "approval" }>) {
    const tool = e.tool.startsWith(HUB_PREFIX) ? e.tool.slice(HUB_PREFIX.length) : e.tool;
    if (policyFor(tool, this.opts.isAppAction ?? (() => false)) === "runs") {
      x.brain.answerApproval(e.id, true);
      return;
    }
    // One question at a time: a second while one is open is refused (the brain hears No).
    if (x.approval) {
      x.brain.answerApproval(e.id, false);
      return;
    }
    const question = cut(approvalQuestion(tool, e.input), REPLY_LIMIT);
    const cancelTimer = this.opts.clock.later(
      this.opts.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS,
      () => {
        if (this.turn === x && x.approval?.id === e.id) this.settleApproval(x, false, "time-out");
      },
    );
    x.approval = { id: e.id, tool, cancelTimer };
    this.opts.brainLog?.append({ kind: "approval", tool, question });
    this.log(`talk: the brain asks to run ${tool}`);
    this.show({
      t: "talk",
      state: "approval",
      text: question,
      approval: e.id,
      no: "No",
      yes: "Yes",
    });
  }

  private settleApproval(x: Exchange, yes: boolean, by: string) {
    const a = x.approval;
    if (!a) return;
    a.cancelTimer();
    x.approval = null;
    x.brain.answerApproval(a.id, yes);
    this.opts.brainLog?.append({ kind: "answer", tool: a.tool, answer: yes ? "yes" : "no", by });
    this.log(`talk: ${a.tool} ${yes ? "allowed" : "refused"} (${by})`);
    this.show(
      x.reply
        ? {
            t: "talk",
            state: "reply",
            text: x.reply.text,
            ...(x.reply.done ? {} : { awaits: true }),
          }
        : { t: "talk", state: "thinking" },
    );
  }

  // ---------- the state ----------

  /** Show a state; with `closeAfter`, back to idle after that long (unless something else came). */
  private show(talk: Talk, closeAfter?: number) {
    this.clearTimer();
    this.opts.hub.setTalk(talk);
    if (closeAfter !== undefined && !this.closed)
      this.cancelTimer = this.opts.clock.later(closeAfter, () => {
        this.cancelTimer = null;
        if (!this.busy) this.opts.hub.setTalk({ t: "talk", state: "idle" });
      });
  }

  private clearTimer() {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }
}

const result = (text: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
});
