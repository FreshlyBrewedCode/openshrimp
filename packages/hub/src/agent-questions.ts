import { z } from "zod";
import type { Clock } from "./hub.ts";

const LATER_MS = 30 * 60 * 1000;

// Keep the whole invocation or decline it. Positions identify questions and options within
// this immutable batch. No truncation, rewriting, arbitrary tool arguments or validation logs.
const words = (max: number) => z.string().max(max).regex(/\S/);
const Option = z
  .strictObject({ label: words(200), description: z.string().max(1000).optional() })
  .readonly();
const Question = z
  .strictObject({
    text: words(4000),
    options: z.array(Option).max(4).readonly(),
    multiple: z.boolean(),
    freeText: z.boolean(),
  })
  .readonly();
const Batch = z.array(Question).min(1).max(4).readonly();

type Scope = Readonly<{ authority: string; session: string; agent: string }>;

/**
 * Internal events from the trusted integration adapter. It establishes an actual wait in the
 * harness's question tool. A permission prompt, needs-you status or question mark cannot do so.
 * Number transitions at the source, before dispatch. The opening sequence number IS the
 * invocation id, including on retries and resolution. Progress closes everything through seq.
 */
export type QuestionEvent =
  | { kind: "waiting-question"; seq: number; questions: unknown; route: boolean }
  | { kind: "progress"; seq: number }
  | { kind: "resolved"; invocation: number }
  | { kind: "ended" };

/** A snapshot doubles as a one-use handle for Later and asynchronous liveness checks. */
export type WaitingAsk = Readonly<{
  invocation: number;
  since: number;
  liveness: "waiting" | "unknown";
  laterUntil?: number;
}>;

/**
 * One top-level agent in one authenticated session generation (ADR 0002, amendment 6).
 * Bind reports to the returned scope by reference at registration. Never reconstruct that
 * binding from a report's fields. A restart needs a fresh registration and live snapshot.
 * Only forDisplay exposes private words, never the object's enumerable state or a timer.
 */
export function agentQuestions(
  owner: Scope,
  clock: Clock,
  options: { fullQuestions?: boolean; recheck: (ask: WaitingAsk) => void },
) {
  const { authority, session, agent } = owner;
  const scope = Object.freeze({ authority, session, agent });
  let through = 0;
  // A disconnect can arrive before the opening report. It proves a newer invocation
  // exists but must still let its own question arrive for read-only display.
  let lostThrough = 0;
  let current: WaitingAsk | undefined;
  let batch: z.infer<typeof Batch> | undefined;
  let route = false;
  let timer: { cancel: () => void } | undefined;

  function clear() {
    timer?.cancel();
    timer = undefined;
    current = undefined;
    batch = undefined;
    route = false;
  }

  function report(from: Scope, event: QuestionEvent) {
    if (from !== scope) return;
    if (event.kind === "ended") {
      clear();
      through = Infinity;
      return;
    }
    if (event.kind !== "waiting-question" && event.kind !== "progress" && event.kind !== "resolved")
      return;
    const seq = event.kind === "resolved" ? event.invocation : event.seq;
    if (!Number.isSafeInteger(seq) || seq <= 0 || seq < through || seq < lostThrough) return;
    if (event.kind === "waiting-question" && seq === through) return;

    // Retain the high-water mark even after close or a superseding ask we cannot display.
    through = seq;
    clear();
    if (event.kind !== "waiting-question" || options.fullQuestions !== true) return;
    const parsed = Batch.safeParse(event.questions);
    if (!parsed.success) return;
    batch = parsed.data;
    route = event.route === true && seq > lostThrough;
    current = Object.freeze({
      invocation: seq,
      since: clock.now(),
      liveness: "waiting",
    });
  }

  function later(ask: WaitingAsk) {
    if (ask !== current || ask.liveness !== "waiting" || ask.laterUntil !== undefined) return;
    current = Object.freeze({ ...ask, laterUntil: clock.now() + LATER_MS });
    const next = {
      cancel: clock.later(LATER_MS, () => {
        // Cancellation may race a queued callback, even on a second Later for the same ask.
        if (timer !== next || !current) return;
        timer = undefined;
        const { laterUntil: _, ...rest } = current;
        current = Object.freeze({ ...rest, liveness: "unknown" });
        options.recheck(current);
      }),
    };
    timer = next;
  }

  return {
    scope,
    report,
    later,
    status: () => current,
    wantsAttention: () => current?.liveness === "waiting" && current.laterUntil === undefined,
    forDisplay: (ask: WaitingAsk) => (ask === current ? batch : undefined),
    hasRoute: (ask: WaitingAsk) => ask === current && route,
    routeLost(from: Scope, invocation: number) {
      if (
        from !== scope ||
        !Number.isSafeInteger(invocation) ||
        invocation <= lostThrough ||
        invocation < through
      )
        return;
      lostThrough = invocation;
      if (invocation > through) clear();
      else route = false;
    },
    uncertain(ask: WaitingAsk) {
      if (current === ask) current = Object.freeze({ ...ask, liveness: "unknown" });
    },
    reconfirm(ask: WaitingAsk) {
      if (current === ask && ask.liveness === "unknown")
        current = Object.freeze({ ...ask, liveness: "waiting" });
    },
  };
}
