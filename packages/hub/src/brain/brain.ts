/**
 * The brain behind the shrimp assistant (ADR 0012): one interface for every provider, two roles.
 *
 * - **assistant:** the persistent session the user talks to (Claude Code over ACP first).
 * - **cheap:** one-off text jobs (compress, rephrase, headlines): `cheap.ts`.
 *
 * A provider is an ACP agent (`acp.ts`) or a model through an OpenAI-compatible API (`api.ts`, a
 * stub for now). Tests use the scripted `FakeBrain` (`fake.ts`). The hub's talk flow (#108)
 * sends a sentence with `send` and reads the turn's events; tools and approvals always belong to
 * the hub: the brain reaches the hub's tools through its MCP server, and every approval the brain
 * asks for comes out of the turn as an `approval` event that the hub answers with
 * `answerApproval` (Yes / No on the device).
 */

/** The owner of the widgets the brain makes over MCP (not `token:<name>`: no user token can take it). */
export const BRAIN_OWNER = "brain";

export const BRAIN_ROLES = ["assistant", "cheap"] as const;
export type BrainRole = (typeof BRAIN_ROLES)[number];

/** Why a turn ended. `limit`: a usage or token limit; `error`: anything that broke the turn. */
export type StopReason = "end_turn" | "cancelled" | "refusal" | "limit" | "error";

export type ToolStatus = "pending" | "running" | "done" | "failed";

/** What one turn shows, in order. The last event of every turn is `end`. */
export type BrainEvent =
  /** Plain text the model wrote. A fallback only: the bubble comes from the hub's `reply` tool. */
  | { type: "text"; text: string }
  /** A tool call seen (its name as the harness reports it, e.g. `mcp__openshrimp__show`). */
  | { type: "tool"; id: string; name: string; status: ToolStatus; input?: unknown }
  /** The brain asks to run a tool: answer with `answerApproval(id, yes)`, or it is refused. */
  | { type: "approval"; id: string; tool: string; title: string; input: unknown }
  /** How full the session's context is. */
  | { type: "usage"; contextTokens: number; windowTokens?: number }
  | { type: "end"; reason: StopReason; message?: string };

/**
 * - `off`: no provider configured for the role (the hub runs as before).
 * - `stopped`: configured, not started yet (it starts on first use) or stopped.
 * - `starting`: the process starts, the session is opened or resumed and checked.
 * - `ready` / `busy`: a session is open; `busy` while a turn runs.
 * - `failed`: the last start or the fence check failed; `detail` says why. The next `send` tries again.
 */
export type BrainState = "off" | "stopped" | "starting" | "ready" | "busy" | "failed";

export interface BrainStatus {
  state: BrainState;
  /** `claude-code` (ACP), `api`, `fake`. */
  provider: string;
  /** The open session, once there is one. */
  sessionId?: string;
  /** Why it is off or failed, in one line for the log and the status. */
  detail?: string;
}

export interface Brain {
  readonly provider: string;
  status(): BrainStatus;
  /**
   * One turn: send the user's sentence and stream what happens until the turn ends. Starts the
   * provider (and opens or resumes the session) on first use. A second `send` while a turn runs
   * ends at once with `{type: "end", reason: "error", message: "busy: …"}`; the caller queues.
   * Never throws: a failure is the turn's `end` event.
   */
  send(text: string): AsyncIterable<BrainEvent>;
  /** Cancel the running turn (its stream ends with `cancelled`); open approvals are refused. */
  cancel(): Promise<void>;
  /** Answer an `approval` event: true allows this one call (never "always"). False if unknown. */
  answerApproval(id: string, allow: boolean): boolean;
  /** Stop the provider (the process and its children). A later `send` starts it again. */
  stop(): Promise<void>;
  /** The kept session: its id and when it was opened (ms since the epoch); null when none. */
  session(): { id: string; created: number } | null;
  /**
   * End the session and forget it: the next `send` opens a new one (the daily rotation, #115).
   * Not while a turn runs (the talk flow rotates only between exchanges).
   */
  rotate(): Promise<void>;
  /**
   * Turns the brain starts by itself (the harness's own background work or scheduling): each
   * one arrives as a stream of the same events as `send`'s, ending with `end`; its approvals
   * are answered with `answerApproval` like any other. Without a handler they are refused.
   */
  onUnprompted(handler: (turn: AsyncIterable<BrainEvent>) => void): void;
}

/** An approval nobody answers is refused after this long (as an MCP `ask`'s default). */
export const APPROVAL_TIMEOUT_MS = 120_000;

/**
 * The events of one turn as an async iterable: the provider pushes, the caller reads. Ends after
 * the first `end` event; later pushes are dropped. Iterating a second time is not supported.
 */
export class TurnStream implements AsyncIterable<BrainEvent> {
  private readonly queue: BrainEvent[] = [];
  private waiting: ((r: IteratorResult<BrainEvent>) => void) | null = null;
  private ended = false;
  private drained = false;

  get done(): boolean {
    return this.ended;
  }

  push(e: BrainEvent) {
    if (this.ended) return;
    if (e.type === "end") this.ended = true;
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w({ value: e, done: false });
    } else this.queue.push(e);
  }

  end(reason: StopReason, message?: string) {
    this.push(message === undefined ? { type: "end", reason } : { type: "end", reason, message });
  }

  [Symbol.asyncIterator](): AsyncIterator<BrainEvent> {
    return {
      next: () => {
        const e = this.queue.shift();
        if (e) return Promise.resolve({ value: e, done: false });
        if (this.ended || this.drained) {
          this.drained = true;
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => (this.waiting = resolve));
      },
      return: () => {
        this.drained = true;
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

/** A turn that is over before it began (busy, not configured, a failed start). */
export function endedTurn(reason: StopReason, message?: string): TurnStream {
  const t = new TurnStream();
  t.end(reason, message);
  return t;
}

/**
 * Open approval requests: each waits for `answer`, and is refused when nobody answers within
 * the timeout, when the turn is cancelled or ends, or when the brain stops.
 */
let nextApproval = 1;
const RUN_TAG = Math.floor(Math.random() * 0x1000000)
  .toString(16)
  .padStart(6, "0");

export class Approvals {
  private readonly open = new Map<
    string,
    { resolve: (allow: boolean) => void; cancel: () => void }
  >();
  constructor(
    private readonly timeoutMs = APPROVAL_TIMEOUT_MS,
    private readonly later: (ms: number, fn: () => void) => () => void = (ms, fn) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
  ) {}

  /**
   * A new request: its id and the answer (false on timeout or refusal). Ids are unique for the
   * hub's run, across turns and brains (and tagged per run): a late "yes" to an earlier
   * question never matches a newer one.
   */
  ask(): { id: string; answer: Promise<boolean> } {
    const id = `ap-${RUN_TAG}-${nextApproval++}`;
    const answer = new Promise<boolean>((resolve) => {
      const cancel = this.later(this.timeoutMs, () => this.answer(id, false));
      this.open.set(id, { resolve, cancel });
    });
    return { id, answer };
  }

  answer(id: string, allow: boolean): boolean {
    const a = this.open.get(id);
    if (!a) return false;
    this.open.delete(id);
    a.cancel();
    a.resolve(allow);
    return true;
  }

  /** Refuse every open request. */
  refuseAll() {
    for (const id of [...this.open.keys()]) this.answer(id, false);
  }

  get size(): number {
    return this.open.size;
  }
}
