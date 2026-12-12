import {
  Approvals,
  endedTurn,
  TurnStream,
  type Brain,
  type BrainEvent,
  type BrainState,
  type BrainStatus,
  type StopReason,
} from "./brain.ts";

/**
 * A scripted brain for tests, behind the same interface as the real ones: each `send` plays
 * the next turn of the script (or what a function returns for the sentence). No process, no
 * model, no login.
 *
 *   new FakeBrain([
 *     [{ tool: "reply", input: { text: "Hi!" } }],                // a reply
 *     [{ approval: "reminders_add", input: { text: "Dentist" } }], // asks; Yes runs it, No fails it
 *     [{ text: "one" }, { wait: 10_000 }, { text: "two" }],       // a slow turn to cancel
 *   ])
 */
export type FakeStep =
  /** Plain text from the model. */
  | { text: string }
  /** A tool call (the hub's tool name, plain): pending, then done (or `failed`). */
  | { tool: string; input?: unknown; fails?: boolean }
  /** A tool that needs approval: an `approval` event; Yes runs it (done), No or a timeout fails it. */
  | { approval: string; input?: unknown }
  /** Takes this long; a cancel ends the turn here with `cancelled`. */
  | { wait: number }
  | { usage: number }
  /** End the turn this way (default: `end_turn` after the last step). */
  | { end: StopReason; message?: string };
export type FakeTurn = FakeStep[];

export interface FakeBrainOptions {
  approvalTimeoutMs?: number;
  /** Every start fails with this (the status is `failed`). */
  failStart?: string;
  /**
   * Really call the hub's tool for each `tool` step (and each allowed `approval` step), the way
   * the real brain reaches the hub's MCP server; a result with `isError` fails the step. Without
   * it the tool calls are only events.
   */
  call?: (tool: string, input: unknown) => Promise<{ isError?: boolean }>;
  /** When the kept session was opened (default: now); `rotate()` opens the next one now. */
  sessionCreated?: number;
  /** The clock for `session()` (default `Date.now`). */
  now?: () => number;
}

type FakeTurnState = { stream: TurnStream; approvals: Approvals; cancelled: boolean };

export class FakeBrain implements Brain {
  readonly provider = "fake";
  /** Every sentence sent, in order. */
  readonly sent: string[] = [];
  /** Every approval answered (or refused), in order. */
  readonly approvals: { tool: string; input: unknown; allowed: boolean }[] = [];
  /** How often the session was rotated. */
  rotations = 0;
  private state: BrainState = "stopped";
  private detail: string | undefined;
  private turn: FakeTurnState | null = null;
  /** A turn the fake started by itself (`startUnprompted`). */
  private loose: FakeTurnState | null = null;
  private unpromptedHandler: ((turn: AsyncIterable<BrainEvent>) => void) | null = null;
  private wake: (() => void) | null = null;
  private turns = 0;
  private sessionNo = 1;
  /** When the kept session was opened; null: none yet (opened by the first `send`). */
  created: number | null;

  constructor(
    private readonly script: FakeTurn[] | ((text: string, n: number) => FakeTurn),
    private readonly opts: FakeBrainOptions = {},
  ) {
    this.created = opts.sessionCreated ?? null;
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  session(): { id: string; created: number } | null {
    return this.created === null
      ? null
      : { id: `fake-session-${this.sessionNo}`, created: this.created };
  }

  async rotate(): Promise<void> {
    if (this.turn) throw new Error("a turn is running");
    this.rotations++;
    this.sessionNo++;
    this.created = null;
  }

  onUnprompted(handler: (turn: AsyncIterable<BrainEvent>) => void): void {
    this.unpromptedHandler = handler;
  }

  /**
   * Play a turn the fake starts by itself (as Claude Code does after a background task or its
   * own scheduling): handed to `onUnprompted`; resolves when it has ended.
   */
  async startUnprompted(steps: FakeTurn): Promise<void> {
    if (this.turn || this.loose) throw new Error("a turn is running");
    const turn: FakeTurnState = {
      stream: new TurnStream(),
      approvals: new Approvals(this.opts.approvalTimeoutMs),
      cancelled: false,
    };
    this.loose = turn;
    this.unpromptedHandler?.(turn.stream);
    await this.play(turn, steps);
  }

  status(): BrainStatus {
    return {
      state: this.state,
      provider: this.provider,
      ...(this.state === "ready" || this.state === "busy" ? { sessionId: "fake-session" } : {}),
      ...(this.detail ? { detail: this.detail } : {}),
    };
  }

  send(text: string): AsyncIterable<BrainEvent> {
    if (this.turn) return endedTurn("error", "busy: a turn is running; cancel it or wait");
    if (this.loose) {
      // The user's sentence takes over from the fake's own turn.
      const loose = this.loose;
      this.loose = null;
      loose.cancelled = true;
      loose.approvals.refuseAll();
      loose.stream.end("end_turn");
      this.wake?.();
    }
    if (this.opts.failStart) {
      this.state = "failed";
      this.detail = this.opts.failStart;
      return endedTurn("error", this.opts.failStart);
    }
    this.sent.push(text);
    this.created ??= this.now();
    const n = this.turns++;
    const steps = typeof this.script === "function" ? this.script(text, n) : (this.script[n] ?? []);
    const turn = {
      stream: new TurnStream(),
      approvals: new Approvals(this.opts.approvalTimeoutMs),
      cancelled: false,
    };
    this.turn = turn;
    this.state = "busy";
    void this.play(turn, steps);
    return turn.stream;
  }

  private async play(turn: FakeTurnState, steps: FakeTurn) {
    let ids = 0;
    const end = (reason: StopReason, message?: string) => {
      turn.approvals.refuseAll();
      turn.stream.end(reason, message);
      if (this.loose === turn) this.loose = null;
      if (this.turn === turn) {
        this.turn = null;
        if (this.state === "busy") this.state = "ready";
      }
    };
    for (const step of steps) {
      if (turn.cancelled) return end("cancelled");
      if ("text" in step) turn.stream.push({ type: "text", text: step.text });
      else if ("usage" in step) turn.stream.push({ type: "usage", contextTokens: step.usage });
      else if ("end" in step) return end(step.end, step.message);
      else if ("wait" in step) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, step.wait);
          this.wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
        this.wake = null;
      } else if ("tool" in step) {
        const id = `fake-${++ids}`;
        turn.stream.push({
          type: "tool",
          id,
          name: step.tool,
          status: "pending",
          input: step.input,
        });
        const failed = this.opts.call ? await this.calls(step.tool, step.input) : step.fails;
        turn.stream.push({
          type: "tool",
          id,
          name: step.tool,
          status: failed ? "failed" : "done",
        });
      } else {
        const id = `fake-${++ids}`;
        turn.stream.push({
          type: "tool",
          id,
          name: step.approval,
          status: "pending",
          input: step.input,
        });
        const ask = turn.approvals.ask();
        turn.stream.push({
          type: "approval",
          id: ask.id,
          tool: step.approval,
          title: step.approval,
          input: step.input,
        });
        const allowed = await ask.answer;
        this.approvals.push({ tool: step.approval, input: step.input, allowed });
        if (turn.cancelled) return end("cancelled");
        const failed =
          !allowed || (this.opts.call ? await this.calls(step.approval, step.input) : false);
        turn.stream.push({
          type: "tool",
          id,
          name: step.approval,
          status: failed ? "failed" : "done",
        });
      }
    }
    end(turn.cancelled ? "cancelled" : "end_turn");
  }

  /** Call the hub's tool; true when it failed (an error result, or the hub is gone). */
  private async calls(tool: string, input: unknown): Promise<boolean> {
    try {
      return Boolean((await this.opts.call!(tool, input ?? {})).isError);
    } catch {
      return true;
    }
  }

  async cancel(): Promise<void> {
    const turn = this.turn ?? this.loose;
    if (!turn) return;
    turn.cancelled = true;
    turn.approvals.refuseAll();
    this.wake?.();
  }

  answerApproval(id: string, allow: boolean): boolean {
    return (
      (this.turn?.approvals.answer(id, allow) ?? false) ||
      (this.loose?.approvals.answer(id, allow) ?? false)
    );
  }

  async stop(): Promise<void> {
    await this.cancel();
    this.state = "stopped";
  }
}
