import { expect, test } from "bun:test";
import { agentQuestions, type WaitingAsk } from "../../../hub/src/agent-questions.ts";
import { ManualClock } from "../../../hub/src/manual-clock.ts";
import { questionReader, type ReaderButton } from "./question-reader.ts";

const later = { x: 60, y: 20 };
const halfHour = 30 * 60_000;

function setup() {
  const clock = new ManualClock(0);
  function agent(task: string) {
    const checks: WaitingAsk[] = [];
    const questions = agentQuestions(
      { authority: "example", session: "demo", agent: task },
      clock,
      { fullQuestions: true, recheck: (ask) => checks.push(ask) },
    );
    const ask = (seq: number) =>
      questions.report(questions.scope, {
        kind: "waiting-question",
        seq,
        route: false,
        questions: ["First?", "Second?", "Third?", "Fourth?"].map((text) => ({
          text,
          multiple: false,
          freeText: false,
          options: [{ label: "One", description: "Hidden" }, { label: "Two" }],
        })),
      });
    const progress = (seq: number) => questions.report(questions.scope, { kind: "progress", seq });
    return { task, headline: task + "?", questions, ask, progress, checks };
  }
  const a = agent("A"),
    b = agent("B"),
    c = agent("C");
  a.ask(1);
  clock.advance(10);
  b.ask(1);
  const r = questionReader("Project", [c, b, a], clock.now);
  function press(key: ReaderButton) {
    r.down(key, key);
    r.up(key);
  }
  function tap(p: typeof later) {
    r.down("finger", p);
    r.up("finger", p);
  }
  return { clock, a, b, c, r, press, tap };
}

test("oldest first, stable pointer and batch while others start or move on, then settle after idle", () => {
  const { clock, a, b, c, r, press } = setup();
  expect(r.view()).toMatchObject({
    kind: "grid",
    pointer: 0,
    agents: [{ headline: "A?" }, { headline: "B?" }, { headline: "C" }],
  });
  press("right");
  press("middle");
  press("right");
  a.progress(2);
  clock.advance(1000);
  c.ask(1);
  expect(r.view()).toMatchObject({
    kind: "reading",
    task: "B",
    position: "2 of 4",
    text: "Second?",
    options: ["One", "Two"],
  });
  press("middle");
  expect(r.view()).toMatchObject({
    kind: "grid",
    pointer: 1,
    agents: [{ state: "working" }, { state: "asking" }, { state: "asking" }],
  });
  press("right");
  press("middle");
  clock.advance(59_999);
  expect(r.view()).toMatchObject({ kind: "reading", task: "C" });
  clock.advance(1);
  expect(r.view()).toMatchObject({
    kind: "grid",
    pointer: 0,
    agents: [{ headline: "B?" }, { headline: "C?" }, { headline: "A" }],
  });
  expect(b.questions.wantsAttention()).toBe(true);
  expect(c.questions.wantsAttention()).toBe(true);
});

test("buttons, vertical flicks and Back navigate without picking an option", () => {
  const { r, press, tap, a, clock } = setup();
  press("middle");
  press("middle");
  expect(r.view().kind).toBe("grid");
  press("middle");
  clock.advance(400);
  tap({ x: 70, y: 175 });
  r.down("finger", later);
  r.up("finger", { x: 60, y: 120 });
  expect(r.view().kind).toBe("grid");
  press("middle");
  r.down("finger", { x: 80, y: 170 });
  r.move("finger", { x: 80, y: 120 });
  r.up("finger", later);
  expect(r.view()).toMatchObject({ position: "2 of 4" });
  press("left");
  expect(r.view()).toMatchObject({ position: "1 of 4" });
  for (let i = 0; i < 4; i++) press("right");
  expect(r.view().kind).toBe("grid");
  press("middle");
  tap({ x: 120, y: 20 });
  expect(r.view().kind).toBe("grid");
  expect(a.questions.wantsAttention()).toBe(true);
});

test("guard at down on every page, then hold fires once at 800 ms for the whole invocation", () => {
  const { r, press, a, b, clock } = setup();
  press("middle");
  clock.advance(399);
  r.down("finger", later);
  clock.advance(1);
  r.up("finger", later);
  press("right");
  clock.advance(399);
  r.down("left", "left");
  clock.advance(800);
  r.up("left");
  expect(r.view()).toMatchObject({ position: "2 of 4" });
  r.down("left", "left");
  clock.advance(799);
  expect(r.view()).toMatchObject({ kind: "reading", hold: 0.998 });
  clock.advance(1);
  expect(r.view().kind).toBe("grid");
  const until = clock.now() + halfHour;
  expect(a.questions.status()?.laterUntil).toBe(until);
  expect(b.questions.wantsAttention()).toBe(true);
  clock.advance(10);
  r.up("left");
  press("middle");
  expect(r.view().kind).toBe("grid");
  expect(a.questions.status()?.laterUntil).toBe(until);
});

test("tap at 400 ms quiets until an explicit, current recheck succeeds", () => {
  const { clock, r, press, tap, a } = setup();
  press("middle");
  clock.advance(400);
  tap(later);
  expect(a.questions.wantsAttention()).toBe(false);
  clock.advance(halfHour - 1);
  expect(a.checks).toHaveLength(0);
  clock.advance(1);
  expect(a.checks).toHaveLength(1);
  expect(r.view()).toMatchObject({
    agents: [
      { headline: "B?" },
      { headline: "C" },
      { headline: "Checking wait…", state: "deferred" },
    ],
  });
  a.questions.reconfirm(a.checks[0]!);
  expect(r.view()).toMatchObject({
    agents: [{ headline: "A?", state: "asking" }, { headline: "B?" }, { headline: "C" }],
  });
  press("middle");
  clock.advance(400);
  tap(later);
  clock.advance(halfHour);
  a.progress(2);
  a.questions.reconfirm(a.checks[1]!);
  expect(a.questions.status()).toBeUndefined();
  expect(JSON.stringify(r.view())).not.toContain("First?");
});

test("a replacement with identical words during a held press never inherits Later", () => {
  const { clock, r, press, a } = setup();
  press("middle");
  clock.advance(400);
  r.down("left", "left");
  clock.advance(799);
  a.ask(2);
  clock.advance(1);
  expect(r.view().kind).toBe("gone");
  clock.advance(2000);
  r.up("left");
  expect(r.view().kind).toBe("grid");
  expect(a.questions.wantsAttention()).toBe(true);
  press("middle");
  clock.advance(400);
  r.down("finger", later);
  a.progress(3);
  r.up("finger", later);
  expect(r.view()).toEqual({ kind: "gone", project: "Project" });
  clock.advance(1999);
  expect(r.view().kind).toBe("gone");
  clock.advance(1);
  expect(r.view().kind).toBe("grid");
  expect(a.questions.status()).toBeUndefined();
});

test("overlap, interruption, cancellation, a grip and a sideways flick spend the input", () => {
  const { clock, r, press, a } = setup();
  press("middle");
  clock.advance(400);
  r.down("left", "left");
  r.down("finger", later);
  r.up("finger", later);
  clock.advance(800);
  r.up("left");
  r.down("left", "left");
  r.interrupt();
  clock.advance(800);
  r.up("left");
  r.down("left", "left");
  r.cancel("left");
  clock.advance(800);
  r.up("left");
  r.down("finger", later);
  clock.advance(500);
  r.up("finger", later);
  r.down("finger", later);
  r.up("finger", { x: 120, y: 20 });
  expect(r.view()).toMatchObject({ kind: "reading", position: "1 of 4" });
  expect(a.questions.wantsAttention()).toBe(true);
});

test("an early release or lost wait cannot defer, and progress cancels a pending timer", () => {
  const { clock, r, press, a, tap } = setup();
  press("middle");
  clock.advance(400);
  r.down("left", "left");
  clock.advance(799);
  r.up("left");
  expect(r.view().kind).toBe("reading");
  r.down("left", "left");
  const q = a.questions;
  q.uncertain(q.status()!);
  clock.advance(800);
  r.up("left");
  expect(r.view().kind).toBe("grid");
  expect(q.status()?.laterUntil).toBeUndefined();
  q.reconfirm(q.status()!);
  press("middle");
  clock.advance(400);
  tap(later);
  expect(q.status()?.laterUntil).toBe(clock.now() + halfHour);
  a.progress(2);
  clock.advance(halfHour);
  expect(a.checks).toHaveLength(0);
  expect(q.status()).toBeUndefined();
});

test("a press during the idle reset cannot open the new pointer's question", () => {
  const { r, clock, press } = setup();
  press("right");
  expect(r.view()).toMatchObject({ kind: "grid", pointer: 1 });
  clock.advance(60000);
  press("middle");
  expect(r.view()).toMatchObject({ kind: "grid", pointer: 0 });
  press("middle");
  expect(r.view()).toMatchObject({ kind: "reading", task: "A" });
});

test("leaving the Later pill and returning before lift cannot defer", () => {
  const { r, clock, press, a } = setup();
  press("middle");
  clock.advance(400);
  const edge = { x: 27, y: 20 };
  r.down("finger", edge);
  r.move("finger", { x: 24, y: 20 });
  r.up("finger", edge);
  expect(a.questions.wantsAttention()).toBe(true);
  expect(r.view().kind).toBe("reading");
});

test("dragging off a button does not let a second contact take over", () => {
  const { r, clock, press, a, tap } = setup();
  press("middle");
  clock.advance(400);
  r.down("button", "left");
  r.leaveButton("button");
  tap(later);
  clock.advance(800);
  r.up("button");
  expect(a.questions.wantsAttention()).toBe(true);
  expect(r.view().kind).toBe("reading");
  tap(later);
  expect(a.questions.wantsAttention()).toBe(false);
});

test("the orange header opens only its displayed ask and never presses Later underneath", () => {
  const { r, clock, press, a } = setup();
  const header = { x: 0, y: 0, w: 240, h: 158 };
  const top = { ...later, header };
  r.down("tap", top);
  r.up("tap", top);
  expect(r.view()).toMatchObject({ kind: "reading", task: "A" });
  expect(a.questions.wantsAttention()).toBe(true);
  press("middle");
  const edge = { x: 120, y: 157, header };
  r.down("tap", edge);
  r.move("tap", { x: 120, y: 158 });
  r.up("tap", edge);
  expect(r.view().kind).toBe("grid");
  r.down("tap", edge);
  a.ask(2);
  clock.advance(10);
  r.up("tap", edge);
  expect(r.view().kind).toBe("grid");
  r.down("tap", edge);
  r.up("tap", edge);
  expect(r.view()).toMatchObject({ kind: "reading", task: "A" });
});
