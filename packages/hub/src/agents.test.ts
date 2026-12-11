import { describe, expect, test } from "bun:test";
import {
  AGENT_TTL_MS,
  Agents,
  agentWidget,
  cutWords,
  DONE_AFTER_MS,
  FALLBACK_HEADLINE,
  type AgentState,
} from "./agents.ts";
import { Hub } from "./hub.ts";
import { cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";

// The agents API: what a harness reports, what the screen shows.

function setup(opts: { doneAfterMs?: number } = {}) {
  const clock = new ManualClock();
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const hub = new Hub({ dev: true, clock, log });
  const agents = new Agents(hub, clock, { ...opts, log });
  const d = new FakeDevice(hub);
  d.send(hello());
  d.take();
  return { clock, hub, agents, lines, d };
}
const ok = <T>(r: ({ ok: true } & T) | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r;
};
type El = { type: string; props: Record<string, unknown> };
const view = (hub: Hub, id: string) => {
  const w = hub.get(`agent-${id}`);
  if (!w) return null;
  const el = w.spec.elements as Record<string, El>;
  const root = el.widget! as El & { children: string[] };
  return {
    root: root.props,
    children: root.children,
    headline: el.headline!.props.text as string,
    name: el.name!.props.text as string,
    detail: el.detail?.props.text as string | undefined,
    choice: el.choice?.props.options as { label: string; value: string }[] | undefined,
  };
};

describe("the report (version 2: project, headline)", () => {
  test("working → needs you → done: the headline in plain words, the project, since the state began", () => {
    const { hub, agents, clock, d } = setup();
    const t0 = clock.now();
    ok(
      agents.report("s1", {
        project: "openshrimp",
        state: "working",
        headline: "Fix the login redirect",
        detail: "Bash · bun test",
      }),
    );
    expect(d.of("define").at(-1)).toMatchObject({
      id: "agent-s1",
      status: "working",
      kind: "agent",
      since: { $elapsed: new Date(t0).toISOString().replace(".000Z", "Z") },
    });
    expect(view(hub, "s1")).toMatchObject({
      headline: "Fix the login redirect",
      name: "openshrimp",
      detail: "Bash · bun test",
      children: ["headline", "name", "detail"],
    });
    d.take();
    // The same report again changes nothing; a new tool (detail) keeps the time.
    clock.advance(5000);
    ok(agents.report("s1", { project: "openshrimp", state: "working", detail: "Bash · bun test" }));
    expect(d.take()).toEqual([]);
    ok(agents.report("s1", { project: "openshrimp", state: "working", detail: "Edit · hub.ts" }));
    expect(view(hub, "s1")!.root.since).toEqual({
      $elapsed: new Date(t0).toISOString().replace(".000Z", "Z"),
    });
    // The headline stays until a report brings another (once per turn).
    expect(view(hub, "s1")!.headline).toBe("Fix the login redirect");
    clock.advance(5000);
    ok(agents.report("s1", { project: "openshrimp", state: "done" }));
    expect(view(hub, "s1")).toMatchObject({
      root: { status: "notice", kind: "agent", mark: "check" },
      headline: "Fix the login redirect",
      detail: undefined,
    });
    expect(view(hub, "s1")!.root.since).toEqual({
      $elapsed: new Date(clock.now()).toISOString().replace(".000Z", "Z"),
    });
  });

  test("failed: on black with the cross", () => {
    const { hub, agents } = setup();
    ok(agents.report("f", { project: "shop", state: "failed", headline: "Deploy the shop" }));
    expect(view(hub, "f")).toMatchObject({
      root: { status: "notice", surface: "black", mark: "cross", kind: "agent" },
      headline: "Deploy the shop",
    });
  });

  test("needs you: the question is the headline; with two choices it is an ask, its answer readable", () => {
    const { hub, agents, d } = setup();
    ok(
      agents.report("q", {
        project: "openshrimp",
        state: "needs-you",
        headline: "Fix the login redirect",
        question: "Push the fix to main?",
        choices: ["Not now", "Push"],
      }),
    );
    expect(view(hub, "q")).toMatchObject({
      headline: "Push the fix to main?",
      children: ["headline", "choice", "name"],
      choice: [
        { label: "Not now", value: "0" },
        { label: "Push", value: "1" },
      ],
    });
    expect(agents.status("q")).toEqual({ widget: "agent-q", state: "needs-you", shown: true });
    d.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value: "1" });
    expect(agents.status("q")!.answer).toEqual({ value: "Push", label: "Push", choice: 1 });
    // Back to work: the question goes, the turn's headline is back.
    ok(agents.report("q", { project: "openshrimp", state: "working" }));
    expect(view(hub, "q")).toMatchObject({ headline: "Fix the login redirect", choice: undefined });
    expect(agents.status("q")!.answer).toBeUndefined();
    // A question without choices: the headline only (the answer is given in the session).
    ok(agents.report("q", { project: "openshrimp", state: "needs-you", question: "Which DB?" }));
    expect(view(hub, "q")).toMatchObject({ headline: "Which DB?", choice: undefined });
  });

  test("an answered ask settles a second after the answer: calm, the choice with the check, dismissible (#94)", () => {
    const { hub, agents, clock, d } = setup();
    ok(agents.report("w", { project: "api", state: "working", headline: "Fix the login" }));
    const ask = {
      project: "openshrimp",
      state: "needs-you",
      question: "Push the release branch now?",
      choices: ["Wait", "Push"],
    } as const;
    ok(agents.report("q", ask));
    clock.advance(2000); // the peek settles into a split
    const pane = () => hub.snapshot().scene.panes.find((p) => p.widget === "agent-q")!;
    expect(pane().surface).toBe("orange");
    d.take();
    d.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value: "1" });
    // The got-it beat: the device draws its own answer, the hub sends nothing new for a second.
    clock.advance(999);
    expect(d.of("define")).toEqual([]);
    expect(view(hub, "q")!.root.status).toBe("needs-you");
    clock.advance(1);
    expect(view(hub, "q")).toMatchObject({
      root: { status: "notice", mark: "check", kind: "agent" },
      headline: "Push",
      detail: "Push the release branch now?",
      choice: undefined,
      children: ["headline", "name", "detail"],
    });
    expect(d.of("define").at(-1)).toMatchObject({ id: "agent-q", status: "notice" });
    // Calm at once: no orange, no white, ranked calm (no peek, nothing opens for it).
    const w = hub.snapshot().widgets.find((x) => x.id === "agent-q")!;
    expect(w.quiet).toBe(true);
    expect(["black", "calm2"]).toContain(pane().surface);
    // The agent repeating its ask changes nothing; the answer stays.
    d.take();
    ok(agents.report("q", ask));
    expect(d.take()).toEqual([]);
    // A long left on it marks it seen, like a finished agent (left opens it first: the last pane).
    d.send({ t: "event", kind: "button", button: "top", press: "short" });
    d.send({ t: "event", kind: "button", button: "top", press: "long" });
    expect(hub.has("agent-q")).toBe(false);
    // Gone while the agent only repeats itself (no choices: the same ask repeated).
    ok(agents.report("q", { project: "openshrimp", state: "needs-you" }));
    expect(hub.has("agent-q")).toBe(false);
    expect(agents.status("q")!.answer).toEqual({ value: "Push", label: "Push", choice: 1 });
    // The same question with its choices after it left is asked again: shown, no answer yet.
    ok(agents.report("q", ask));
    expect(view(hub, "q")).toMatchObject({ root: { status: "needs-you" }, headline: ask.question });
    expect(view(hub, "q")!.choice).toBeDefined();
    expect(agents.status("q")!.answer).toBeUndefined();
    // Answered again, it settles with the new answer.
    d.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value: "0" });
    clock.advance(1000);
    expect(view(hub, "q")!.headline).toBe("Wait");
    expect(agents.status("q")!.answer).toEqual({ value: "Wait", label: "Wait", choice: 0 });
    ok(agents.report("q", { ...ask, question: "Tag it?", choices: ["Tag", "Skip"] }));
    expect(view(hub, "q")).toMatchObject({ root: { status: "needs-you" }, headline: "Tag it?" });
  });

  test("the agent repeating its ask inside the got-it second does not cut it short (#94 review)", () => {
    const { hub, agents, clock, d } = setup();
    ok(agents.report("w", { project: "api", state: "working" }));
    const ask = {
      project: "openshrimp",
      state: "needs-you",
      question: "Push it?",
      choices: ["Wait", "Push"],
    } as const;
    ok(agents.report("q", ask));
    clock.advance(2000);
    d.take();
    d.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value: "1" });
    clock.advance(300);
    ok(agents.report("q", ask));
    expect(d.of("define")).toEqual([]);
    expect(view(hub, "q")!.root.status).toBe("needs-you");
    clock.advance(699);
    expect(d.of("define")).toEqual([]);
    clock.advance(1);
    expect(d.of("define").at(-1)).toMatchObject({ id: "agent-q", status: "notice" });
    expect(agents.status("q")!.answer).toEqual({ value: "Push", label: "Push", choice: 1 });
  });

  test("an answered ask leaves by itself like a finished agent", () => {
    const { hub, agents, clock, d } = setup({ doneAfterMs: 60_000 });
    ok(agents.report("w", { project: "api", state: "working" }));
    ok(
      agents.report("q", {
        project: "p",
        state: "needs-you",
        question: "Ship it?",
        choices: ["Ship", "Wait"],
      }),
    );
    d.send({ t: "event", kind: "choose", widget: "agent-q", element: "choice", value: "0" });
    clock.advance(1000);
    expect(view(hub, "q")!.headline).toBe("Ship");
    clock.advance(60_000);
    expect(hub.has("agent-q")).toBe(false);
    // Left by itself, the same question with its choices is asked again (#94 review).
    ok(
      agents.report("q", {
        project: "p",
        state: "needs-you",
        question: "Ship it?",
        choices: ["Ship", "Wait"],
      }),
    );
    expect(view(hub, "q")!.root.status).toBe("needs-you");
    expect(agents.status("q")!.answer).toBeUndefined();
  });

  test("an answered ask whose choice is a state word keeps the question as its headline", () => {
    const spec = agentWidget({
      state: "needs-you",
      project: "p",
      question: "Take the trash out?",
      choices: ["Later", "Done"],
      since: 0,
      answer: { label: "Done" },
    });
    const el = spec.elements as Record<string, El>;
    expect(el.headline!.props.text).toBe("Take the trash out?");
    expect(el.detail).toBeUndefined();
    expect(el.widget!.props).toMatchObject({ status: "notice", mark: "check" });
  });

  test("never a bare state word, never empty: the stand-ins", () => {
    const { hub, agents } = setup();
    for (const state of ["working", "needs-you", "done", "failed"] as AgentState[]) {
      ok(agents.report(`a-${state}`, { project: "p", state }));
      expect(view(hub, `a-${state}`)!.headline).toBe(FALLBACK_HEADLINE[state]);
    }
    ok(agents.report("w", { project: "p", state: "working", headline: "Done." }));
    expect(view(hub, "w")!.headline).toBe(FALLBACK_HEADLINE.working);
  });

  test("lenient: long texts are shortened (the headline at a word boundary), bad input refused", () => {
    const { hub, agents } = setup();
    ok(
      agents.report("l", {
        project: "a-very-long-project-name-indeed",
        state: "working",
        headline: "Refactor the authentication middleware so sessions survive a restart",
        detail: "x".repeat(300),
        extra: 1,
      }),
    );
    const v = view(hub, "l")!;
    expect(v.name).toBe("a-very-long-project-nam…");
    expect(v.headline).toBe("Refactor the authentication middleware…");
    expect(v.detail).toHaveLength(40);
    const bad = agents.report("l", { project: "x", state: "sleeping" });
    expect(!bad.ok && bad.error).toContain("state");
    const none = agents.report("l", { state: "working" });
    expect(!none.ok && none.error).toContain("project");
    expect(agents.report("bad id!", { project: "x", state: "done" }).ok).toBe(false);
  });

  test("cutWords: characters, a word boundary near the end, else inside the word", () => {
    expect(cutWords("short", 40)).toBe("short");
    expect(cutWords("Größenänderung der Überschrift für schmale Spalten", 40)).toBe(
      "Größenänderung der Überschrift für…",
    );
    expect(cutWords("a".repeat(50), 10)).toBe("aaaaaaaaa…");
    expect(cutWords("one  two\tthree", 40)).toBe("one two three");
  });

  test("every agent widget validates", () => {
    const { hub } = setup();
    for (const state of ["working", "needs-you", "done", "failed"] as AgentState[])
      for (const extra of [
        {},
        { headline: "y".repeat(40), detail: "z".repeat(40) },
        { question: "Ship it?", choices: ["No", "A long choice label"] as [string, string] },
      ])
        ok(hub.show(agentWidget({ project: "x".repeat(24), state, since: 0, ...extra })));
  });
});

describe("the report from before catalog version 2 (label, no headline)", () => {
  test("still works: the project is the label's first part, the detail stands in; logged once", () => {
    const { hub, agents, lines } = setup();
    ok(agents.report("o", { label: "openshrimp · main", state: "working", detail: "Bash" }));
    expect(view(hub, "o")).toMatchObject({
      name: "openshrimp",
      headline: "Bash",
      detail: undefined,
    });
    ok(
      agents.report("o", { label: "openshrimp · main", state: "needs-you", detail: "Allow Bash" }),
    );
    ok(agents.report("o", { label: "openshrimp · main", state: "needs-you" }));
    expect(view(hub, "o")!.headline).toBe("Allow Bash");
    ok(agents.report("o", { label: "openshrimp · main", state: "done" }));
    expect(view(hub, "o")).toMatchObject({
      root: { mark: "check" },
      headline: FALLBACK_HEADLINE.done,
    });
    const old = lines.filter((l) => l.includes("before catalog version 2"));
    expect(old).toEqual([
      'agents: o reports the shape from before catalog version 2 ("label", no "headline"); it works in this version only: update its integration (openshrimp connect claude-code)',
    ]);
  });
});

describe("finished agents leave by themselves", () => {
  test("ten minutes after done or failed; a new turn cancels it; 0 keeps them", () => {
    const { hub, agents, clock } = setup();
    hub.show(cpuSpec(), { id: "cpu" }); // not alone: never full screen
    ok(agents.report("a", { project: "p", state: "done", headline: "Fix it" }));
    clock.advance(DONE_AFTER_MS - 1000);
    ok(agents.report("a", { project: "p", state: "done" })); // a repeat does not restart it
    clock.advance(1000);
    expect(hub.has("agent-a")).toBe(false);
    // Another "done" (Claude Code's idle notification) keeps it away…
    ok(agents.report("a", { project: "p", state: "done" }));
    expect(hub.has("agent-a")).toBe(false);
    // …a new turn brings it back, with its headline.
    ok(agents.report("a", { project: "p", state: "working" }));
    expect(view(hub, "a")!.headline).toBe("Fix it");
    ok(agents.report("a", { project: "p", state: "failed" }));
    clock.advance(DONE_AFTER_MS / 2);
    ok(agents.report("a", { project: "p", state: "working" }));
    clock.advance(DONE_AFTER_MS);
    expect(hub.has("agent-a")).toBe(true);

    const keep = setup({ doneAfterMs: 0 });
    ok(keep.agents.report("k", { project: "p", state: "done" }));
    keep.clock.advance(AGENT_TTL_MS - 1000);
    expect(keep.hub.has("agent-k")).toBe(true);
  });

  test("not while the user looks at it full screen: it leaves when they move on", () => {
    const { hub, agents, clock } = setup();
    ok(agents.report("a", { project: "p", state: "done" }));
    expect(hub.fullScreen()).toBe("agent-a");
    clock.advance(DONE_AFTER_MS + 60_000);
    expect(hub.has("agent-a")).toBe(true);
    hub.show(cpuSpec(), { id: "cpu" }); // the screen splits: they moved on
    clock.advance(1000);
    expect(hub.has("agent-a")).toBe(false);
  });

  test("dismissed on the device while done: it stays away until the next turn", () => {
    const { hub, agents, d, clock } = setup();
    ok(agents.report("a", { project: "p", state: "done" }));
    d.send({ t: "event", kind: "dismiss", widget: "agent-a" });
    clock.advance(5000);
    expect(hub.has("agent-a")).toBe(false);
    ok(agents.report("a", { project: "p", state: "done" }));
    expect(agents.status("a")).toMatchObject({ state: "done", shown: false });
    ok(agents.report("a", { project: "p", state: "working" }));
    expect(hub.has("agent-a")).toBe(true);
  });
});

describe("silence", () => {
  test("an agent the hub stops hearing from is dropped; any report keeps it alive", () => {
    const { hub, clock, agents } = setup({ doneAfterMs: 0 });
    const report = (state: "working" | "done" = "working") =>
      ok(agents.report("s3", { project: "openshrimp", state }));
    report();
    clock.advance(AGENT_TTL_MS - 1000);
    report(); // unchanged, but it was heard from
    clock.advance(AGENT_TTL_MS - 1000);
    expect(hub.has("agent-s3")).toBe(true);
    clock.advance(2000);
    expect(hub.has("agent-s3")).toBe(false);
    // Removing it by hand leaves no timer that could remove a later agent of the same id.
    report();
    expect(agents.remove("s3")).toBe(true);
    expect(agents.remove("s3")).toBe(false);
    report("done");
    clock.advance(AGENT_TTL_MS - 1000);
    expect(hub.has("agent-s3")).toBe(true);
  });
});
