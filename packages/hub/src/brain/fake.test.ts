import { describe, expect, test } from "bun:test";
import { Approvals, TurnStream, type BrainEvent } from "./brain.ts";
import { FakeBrain } from "./fake.ts";

async function collect(it: AsyncIterable<BrainEvent>, on?: (e: BrainEvent) => void) {
  const out: BrainEvent[] = [];
  for await (const e of it) {
    out.push(e);
    on?.(e);
  }
  return out;
}

describe("TurnStream", () => {
  test("events in order, then nothing after the end", async () => {
    const t = new TurnStream();
    t.push({ type: "text", text: "a" });
    const reading = collect(t);
    t.push({ type: "text", text: "b" });
    t.end("end_turn");
    t.push({ type: "text", text: "late" });
    expect(await reading).toEqual([
      { type: "text", text: "a" },
      { type: "text", text: "b" },
      { type: "end", reason: "end_turn" },
    ]);
    expect(t.done).toBe(true);
  });
});

describe("Approvals", () => {
  test("answered, timed out, refused all; an unknown id is false", async () => {
    const a = new Approvals(20);
    const one = a.ask();
    const two = a.ask();
    const three = a.ask();
    expect(a.answer(one.id, true)).toBe(true);
    expect(a.answer(one.id, false)).toBe(false);
    expect(await one.answer).toBe(true);
    expect(await two.answer).toBe(false); // the timeout
    a.refuseAll();
    expect(await three.answer).toBe(false);
    expect(a.size).toBe(0);
    expect(a.answer("nope", true)).toBe(false);
  });
});

describe("FakeBrain", () => {
  test("scripted turns: a reply, a tool call, the sentences kept", async () => {
    const brain = new FakeBrain([
      [{ tool: "reply", input: { text: "Hi!" } }],
      [{ text: "thinking" }, { usage: 2100 }, { tool: "show", fails: true }],
    ]);
    expect(brain.status().state).toBe("stopped");
    expect(await collect(brain.send("hello"))).toEqual([
      { type: "tool", id: "fake-1", name: "reply", status: "pending", input: { text: "Hi!" } },
      { type: "tool", id: "fake-1", name: "reply", status: "done" },
      { type: "end", reason: "end_turn" },
    ]);
    expect(brain.status()).toEqual({ state: "ready", provider: "fake", sessionId: "fake-session" });
    const second = await collect(brain.send("show it"));
    expect(second.map((e) => e.type)).toEqual(["text", "usage", "tool", "tool", "end"]);
    expect(second[3]).toMatchObject({ status: "failed" });
    expect(brain.sent).toEqual(["hello", "show it"]);
    // Past the script: an empty turn.
    expect(await collect(brain.send("more"))).toEqual([{ type: "end", reason: "end_turn" }]);
  });

  test("an approval: Yes runs the tool, No fails it, nobody refuses it after the timeout", async () => {
    const brain = new FakeBrain(() => [{ approval: "reminders_add", input: { text: "Dentist" } }], {
      approvalTimeoutMs: 20,
    });
    const yes = await collect(brain.send("remind me"), (e) => {
      if (e.type === "approval") brain.answerApproval(e.id, true);
    });
    expect(yes).toContainEqual({
      type: "tool",
      id: "fake-1",
      name: "reminders_add",
      status: "done",
    });
    const no = await collect(brain.send("remind me"), (e) => {
      if (e.type === "approval") brain.answerApproval(e.id, false);
    });
    expect(no).toContainEqual({
      type: "tool",
      id: "fake-1",
      name: "reminders_add",
      status: "failed",
    });
    await collect(brain.send("remind me"));
    expect(brain.approvals.map((a) => a.allowed)).toEqual([true, false, false]);
  });

  test("a slow turn is cancelled; a send while busy is refused", async () => {
    const brain = new FakeBrain([[{ text: "one" }, { wait: 10_000 }, { text: "two" }], []]);
    let busy: BrainEvent[] = [];
    const events = await collect(brain.send("slow"), (e) => {
      if (e.type === "text") {
        void collect(brain.send("again")).then((b) => (busy = b));
        void brain.cancel();
      }
    });
    expect(events).toEqual([
      { type: "text", text: "one" },
      { type: "end", reason: "cancelled" },
    ]);
    expect(busy[0]).toMatchObject({ type: "end", reason: "error" });
    expect(brain.status().state).toBe("ready");
  });

  test("a failed start, and an end reason from the script", async () => {
    expect(
      await collect(new FakeBrain([], { failStart: "sign in to Claude Code" }).send("x")),
    ).toEqual([{ type: "end", reason: "error", message: "sign in to Claude Code" }]);
    const limited = new FakeBrain([[{ end: "limit", message: "resting until 15:00" }]]);
    expect(await collect(limited.send("x"))).toEqual([
      { type: "end", reason: "limit", message: "resting until 15:00" },
    ]);
  });
});
