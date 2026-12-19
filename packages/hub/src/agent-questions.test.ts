import { describe, expect, test } from "bun:test";
import { agentQuestions, type QuestionEvent, type WaitingAsk } from "./agent-questions.ts";
import { ManualClock } from "./test-kit.ts";

const owner = { authority: "reporter", session: "session", agent: "agent" };
const halfHour = 30 * 60 * 1000;
const day = 48 * halfHour;
const question = {
  text: "Which fruit?",
  options: [{ label: "Pear", description: "Ripe" }, { label: "Plum" }],
  multiple: true,
  freeText: false,
};
const batch = [question, { text: "Any notes?", options: [], multiple: false, freeText: true }];
const waiting = (seq: number, questions: unknown = batch): QuestionEvent => ({
  kind: "waiting-question",
  seq,
  questions,
  route: true,
});

function setup(clock = new ManualClock()) {
  const checks: WaitingAsk[] = [];
  const asks = agentQuestions(owner, clock, {
    fullQuestions: true,
    recheck: (ask) => checks.push(ask),
  });
  const report = (event: QuestionEvent) => asks.report(asks.scope, event);
  return { asks, clock, report, checks };
}

describe("one waiting question tool invocation per reporting session and agent", () => {
  test("requires opt-in and an explicit wait, never prose, a permission or a finished turn", () => {
    const off = agentQuestions(owner, new ManualClock(), { recheck: () => {} });
    off.report(off.scope, waiting(1));
    expect(off.status()).toBeUndefined();

    const { asks, report } = setup();
    for (const kind of ["needs-you", "permission", "done"]) {
      // Even if passed through by a mistaken adapter with question-shaped data.
      report({ ...waiting(1), kind } as QuestionEvent);
      expect(asks.status()).toBeUndefined();
    }
    report(waiting(1));
    expect(asks.wantsAttention()).toBe(true);
  });

  test("only the current private display can read the original, ordered batch", () => {
    const { asks, report } = setup();
    const input = structuredClone(batch);
    report(waiting(1, input));
    const ask = asks.status()!;
    input.reverse();
    input[1]!.options.reverse();
    expect(asks.forDisplay(ask)).toEqual(batch);
    expect(Object.isFrozen(asks.forDisplay(ask)![0]!.options[0])).toBe(true);
    expect(asks.forDisplay({ ...ask })).toBeUndefined();
    expect(JSON.stringify([asks, ask])).not.toMatch(/fruit|Pear|Ripe|Plum|notes/);
    report({ kind: "resolved", invocation: 1 });
    expect(asks.forDisplay(ask)).toBeUndefined();
    expect(asks.status()).toBeUndefined();
  });

  test("rejects a bad batch whole, including when it supersedes a valid one", () => {
    for (const invalid of [
      [],
      Array(5).fill(question),
      [question, { ...question, text: " " }],
      [{ ...question, text: "x".repeat(4001) }],
      [{ ...question, options: Array(5).fill({ label: "x" }) }],
      [{ ...question, options: [{ label: "x".repeat(201) }] }],
      [{ ...question, options: [{ label: "x", description: "x".repeat(1001) }] }],
      [{ ...question, permission: true }],
    ]) {
      const { asks, report } = setup();
      report(waiting(1));
      const first = asks.status()!;
      report(waiting(2, invalid));
      report(waiting(1));
      report(waiting(2));
      expect(asks.status()).toBeUndefined();
      expect(asks.forDisplay(first)).toBeUndefined();
    }
  });

  test("a lost route and a day's silence leave the question readable", () => {
    const { asks, report, clock } = setup();
    report(waiting(1));
    const ask = asks.status()!;
    expect(asks.hasRoute(ask)).toBe(true);
    asks.routeLost(asks.scope, 1);
    clock.advance(day);
    report(waiting(1));
    expect(asks.hasRoute(ask)).toBe(false);
    expect(asks.wantsAttention()).toBe(true);
    expect(asks.forDisplay(ask)).toEqual(batch);

    asks.uncertain(ask);
    const unknown = asks.status()!;
    clock.advance(day);
    report(waiting(1));
    expect(asks.status()?.liveness).toBe("unknown");
    expect(asks.wantsAttention()).toBe(false);
    expect(asks.forDisplay(unknown)).toEqual(batch);
    asks.reconfirm(unknown);
    expect(asks.wantsAttention()).toBe(true);
    expect(asks.hasRoute(asks.status()!)).toBe(false);
    expect(asks.status()?.since).toBe(ask.since);
  });

  test("Later needs a fresh check at 30 minutes every time, even with no return path", () => {
    const { asks, report, clock, checks } = setup();
    report(waiting(1));
    const since = clock.now();
    for (let i = 0; i < 2; i++) {
      const open = asks.status()!;
      asks.later(open);
      expect(asks.status()?.laterUntil).toBe(clock.now() + halfHour);
      clock.advance(halfHour - 1);
      asks.later(open);
      asks.later(asks.status()!);
      report(waiting(1));
      expect(asks.wantsAttention()).toBe(false);
      expect(checks).toHaveLength(i);
      clock.advance(1);
      expect(checks).toHaveLength(i + 1);
      expect(asks.status()?.liveness).toBe("unknown");
      asks.routeLost(asks.scope, 1);
      if (i) asks.reconfirm(checks[0]!);
      clock.advance(day);
      expect(asks.wantsAttention()).toBe(false);
      asks.reconfirm(checks[i]!);
      expect(asks.wantsAttention()).toBe(true);
      expect(asks.status()?.since).toBe(since);
    }
  });

  test("confirming early cannot undo Later, and progress during Later cancels the check", () => {
    const { asks, report, clock, checks } = setup();
    report(waiting(1));
    asks.later(asks.status()!);
    asks.uncertain(asks.status()!);
    asks.reconfirm(asks.status()!);
    expect(asks.wantsAttention()).toBe(false);
    report({ kind: "progress", seq: 2 });
    expect(clock.nextTimer()).toBeUndefined();
    clock.advance(day);
    expect(checks).toHaveLength(0);
    expect(asks.status()).toBeUndefined();
  });

  test("progress or resolution can overtake the open or a recheck, and always wins", () => {
    for (const close of [
      { kind: "progress", seq: 2 },
      { kind: "resolved", invocation: 1 },
    ] as const) {
      const { asks, report, clock, checks } = setup();
      report(close);
      report(waiting(1));
      expect(asks.status()).toBeUndefined();
      report(waiting(3));
      asks.later(asks.status()!);
      clock.advance(halfHour);
      report(
        close.kind === "progress"
          ? { kind: "progress", seq: 4 }
          : { kind: "resolved", invocation: 3 },
      );
      asks.reconfirm(checks[0]!);
      report(waiting(3));
      expect(asks.status()).toBeUndefined();
    }
  });

  test("a queued timer, a stale close and an old press cannot affect a replacement", () => {
    const clock = new ManualClock();
    // Simulate cancellation too late to stop the callback.
    const schedule = clock.later;
    clock.later = (ms, fn) => {
      schedule(ms, fn);
      return () => {};
    };
    const { asks, report, checks } = setup(clock);
    report(waiting(1));
    const first = asks.status()!;
    asks.later(first);
    clock.advance(1);
    report(waiting(3)); // identical words, different invocation
    const next = asks.status()!;
    report(waiting(1));
    report({ kind: "progress", seq: 2 });
    report({ kind: "resolved", invocation: 1 });
    asks.later(first);
    asks.routeLost(asks.scope, 1);
    expect(asks.status()).toBe(next);
    expect(asks.hasRoute(next)).toBe(true);
    expect(asks.wantsAttention()).toBe(true);
    asks.later(next);
    clock.advance(halfHour - 1);
    expect(checks).toHaveLength(0);
    clock.advance(1);
    expect(checks).toHaveLength(1);
    report(waiting(4));
    asks.reconfirm(checks[0]!);
    expect(asks.status()?.invocation).toBe(4);
  });

  test("session end is final, even for an unseen open, and cancels Later", () => {
    const { asks, report, clock, checks } = setup();
    report(waiting(1));
    asks.later(asks.status()!);
    report({ kind: "ended" });
    report(waiting(2));
    clock.advance(day);
    expect(asks.status()).toBeUndefined();
    expect(clock.nextTimer()).toBeUndefined();
    expect(checks).toHaveLength(0);
  });

  test("only the bound generation can report, including after a hub restart", () => {
    const { asks, clock, report } = setup();
    report(waiting(1));
    const old = asks.status()!;
    for (const change of [{ authority: "other" }, { session: "other" }, { agent: "other" }, {}]) {
      const fresh = agentQuestions({ ...owner, ...change }, clock, {
        fullQuestions: true,
        recheck: () => {},
      });
      fresh.report(asks.scope, waiting(1));
      fresh.reconfirm(old);
      expect(fresh.status()).toBeUndefined();
      fresh.report(fresh.scope, waiting(1));
      fresh.report(asks.scope, { kind: "ended" });
      fresh.routeLost(asks.scope, 1);
      fresh.later(old);
      expect(fresh.hasRoute(fresh.status()!)).toBe(true);
      expect(fresh.wantsAttention()).toBe(true);
      expect(fresh.forDisplay(old)).toBeUndefined();
    }
  });
});

test("route loss can overtake an open without losing the batch or reviving an older ask", () => {
  const { asks, report, clock } = setup();
  report(waiting(1));
  asks.later(asks.status()!);
  asks.routeLost({ ...asks.scope }, 4);
  asks.routeLost(asks.scope, Infinity);
  expect(asks.status()?.invocation).toBe(1);
  asks.routeLost(asks.scope, 3);
  report(waiting(2));
  expect(asks.status()).toBeUndefined();
  expect(clock.nextTimer()).toBeUndefined();
  report(waiting(3));
  const readOnly = asks.status()!;
  expect(asks.hasRoute(readOnly)).toBe(false);
  expect(asks.forDisplay(readOnly)).toEqual(batch);
  expect(asks.wantsAttention()).toBe(true);
  report({ kind: "resolved", invocation: 3 });
  asks.routeLost(asks.scope, 3);
  report(waiting(3));
  expect(asks.status()).toBeUndefined();
  report(waiting(4));
  expect(asks.hasRoute(asks.status()!)).toBe(true);
});
