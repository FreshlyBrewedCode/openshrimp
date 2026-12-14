import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/os";
import type { Talk } from "@openshrimp/protocol";
import traces from "../../../schema/touch-gestures.json" with { type: "json" };
import { estimateMeasure as M } from "../render/measure.ts";
import { frameOf } from "./frame.ts";
import {
  begin,
  createOverlay,
  fromHub,
  isOpen,
  listeningBubble,
  touch,
  type OverlayState,
} from "./overlay.ts";
import { agentWidget } from "./sandbox.ts";
import {
  describe as show,
  EDGE_BAND,
  SHELF_BAND,
  FLICK_MS,
  FLICK_TRAVEL,
  LIVE_MS,
  optionAreas,
  PALM_QUIET_MS,
  Recogniser,
  sceneAction,
  TAP_MS,
  TAP_TRAVEL,
  TARGET,
  targetAt,
  type Gesture,
  type Sample,
  type Touch,
} from "./touch.ts";

// The same cases and numbers as the core's `crates/shrimp-core/src/touch/tests.rs`.

describe("the recogniser", () => {
  test("plays every shared trace as the core does", () => {
    expect(traces.cases.length).toBeGreaterThanOrEqual(15);
    for (const c of traces.cases) {
      const events: [number, Sample | null][] = [
        ...c.samples.map(
          ([t, contacts, x, y]) => [t!, { contacts: contacts!, x: x!, y: y! }] as [number, Sample],
        ),
        ...((c as { poll?: number[] }).poll ?? []).map((t) => [t, null] as [number, null]),
      ];
      events.sort((a, b) => a[0] - b[0]);
      const r = new Recogniser();
      const out: string[] = [];
      for (const [t, s] of events) {
        const got: Touch | null = s ? r.feed(s, t) : r.poll(t);
        if (got) out.push(show(got));
      }
      expect({ name: c.name, out }).toEqual({ name: c.name, out: c.expect });
    }
  });

  test("the numbers are the round's", () => {
    expect([TARGET, TAP_TRAVEL, FLICK_TRAVEL, EDGE_BAND]).toEqual([44, 12, 24, 24]);
    expect([TAP_MS, FLICK_MS, PALM_QUIET_MS, LIVE_MS]).toEqual([500, 400, 500, 400]);
  });

  test("a resting finger asks for the clock", () => {
    const r = new Recogniser();
    expect(r.nextAt()).toBeNull();
    r.feed({ contacts: 1, x: 10, y: 10 }, 100);
    expect(r.nextAt()).toBe(100 + TAP_MS);
    expect(r.poll(100 + TAP_MS)).toEqual({ kind: "cancel" });
  });
});

const rect = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe("hit areas", () => {
  test("buttons of 46 are their own; lower ones grow into the padding and meet in the middle", () => {
    const b46: [ReturnType<typeof rect>, ReturnType<typeof rect>] = [
      rect(30, 170, 85, 46),
      rect(125, 170, 85, 46),
    ];
    expect(optionAreas(b46, rect(0, 0, 240, 240))).toEqual(b46);
    expect(
      optionAreas([rect(30, 184, 86, 40), rect(124, 184, 86, 40)], rect(0, 120, 240, 120)),
    ).toEqual([rect(0, 184, 120, 56), rect(120, 184, 120, 56)]);
    const [a, b] = optionAreas(
      [rect(30, 120, 86, 34), rect(124, 120, 86, 34)],
      rect(0, 80, 240, 80),
    );
    expect([a.y, a.h, a.x + a.w, b.x]).toEqual([116, 44, 120, 120]);
  });
});

const W = {
  api: agentWidget("api", "working", 0),
  ask: agentWidget("ask", "needs-you", 0),
  done: agentWidget("done", "notice", 0),
  idle: agentWidget("idle", "calm", 0),
};
const focus = (widget: string, surface: string): Scene =>
  ({
    profile: "square-240",
    layout: "focus",
    panes: [{ widget, size: "full", length: 240, surface }],
  }) as Scene;
const split = (a: string, sa: string, b: string, sb: string): Scene =>
  ({
    profile: "square-240",
    layout: "stack",
    direction: "vertical",
    panes: [
      { widget: a, size: "half", length: 119, surface: sa },
      { widget: b, size: "half", length: 119, surface: sb },
    ],
  }) as Scene;

const tap = (x: number, y: number): Gesture => ({ kind: "tap", x, y });
const flick = (dir: "up" | "down" | "left" | "right", x: number, y: number): Gesture => ({
  kind: "flick",
  dir,
  x,
  y,
  edge: y < EDGE_BAND,
});

describe("the rule set on the scene", () => {
  test("every option on screen has a hit area of 44 and answers at once when live", () => {
    for (const s of [focus("ask", "orange"), split("api", "grey", "ask", "orange")]) {
      const f = frameOf(s);
      const pane = f.panes.find((p) => p.widget === "ask")!;
      const hits: number[] = [];
      for (let y = pane.rect.y; y < pane.rect.y + pane.rect.h; y += 2)
        for (let x = 0; x < 240; x += 2) {
          const t = targetAt(f, W, 0, M, x, y);
          if (t.kind === "option") hits.push(t.index);
        }
      expect(new Set(hits)).toEqual(new Set([0, 1]));
      // Find a point on each option and act on it.
      for (const index of [0, 1]) {
        let p: [number, number] | null = null;
        for (let y = pane.rect.y; y < pane.rect.y + pane.rect.h && !p; y += 2)
          for (let x = 0; x < 240 && !p; x += 2) {
            const t = targetAt(f, W, 0, M, x, y);
            if (t.kind === "option" && t.index === index) p = [x, y];
          }
        const a = sceneAction(tap(p![0], p![1]), f, W, true, 0, M);
        expect(a).toEqual({
          kind: "answer",
          widget: "ask",
          element: "choice",
          value: index ? "yes" : "no",
        });
        expect(sceneAction(tap(p![0], p![1]), f, W, false, 0, M)).toEqual({ kind: "none" });
      }
    }
  });

  test("a tap on a pane goes to the OS; flicks step; the top edge opens the tiles", () => {
    const f = frameOf(split("api", "grey", "ask", "orange"));
    expect(sceneAction(tap(120, 50), f, W, true, 0, M)).toEqual({ kind: "tap", widget: "api" });
    expect(sceneAction(flick("up", 120, 200), f, W, true, 0, M)).toEqual({
      kind: "step",
      button: "bottom",
    });
    expect(sceneAction(flick("down", 120, 100), f, W, true, 0, M)).toEqual({
      kind: "step",
      button: "top",
    });
    expect(sceneAction(flick("down", 120, 10), f, W, true, 0, M)).toEqual({ kind: "tiles" });
    const empty = frameOf({ profile: "square-240", layout: "focus", panes: [] } as Scene);
    expect(sceneAction(tap(120, 120), empty, W, true, 0, M)).toEqual({ kind: "none" });
  });

  test("a sideways flick puts away what is not a question (round 9, #251)", () => {
    const f = frameOf(split("api", "grey", "done", "white"));
    for (const d of ["left", "right"] as const) {
      expect(sceneAction(flick(d, 120, 180), f, W, true, 0, M)).toEqual({
        kind: "dismiss",
        widget: "done",
      });
      // What is alive goes too: the hub hides it.
      expect(sceneAction(flick(d, 120, 60), f, W, true, 0, M)).toEqual({
        kind: "dismiss",
        widget: "api",
      });
    }
    expect(
      sceneAction(flick("right", 120, 120), frameOf(focus("ask", "orange")), W, true, 0, M),
    ).toEqual({ kind: "none" });
    expect(
      sceneAction(flick("right", 120, 120), frameOf(focus("idle", "black")), W, true, 0, M),
    ).toEqual({ kind: "dismiss", widget: "idle" });
    // A hub older than the shelf (no `shelf` in its welcome): only a notice, as before.
    const older = (g: Gesture, fr = f) => sceneAction(g, fr, W, true, 0, M, undefined, null, 0);
    expect(older(flick("left", 120, 180))).toEqual({ kind: "dismiss", widget: "done" });
    expect(older(flick("left", 120, 60))).toEqual({ kind: "none" });
    expect(older(flick("right", 120, 120), frameOf(focus("idle", "black")))).toEqual({
      kind: "none",
    });
  });
  test("a rightward flick from the left edge opens the shelf where it opens (#252)", () => {
    const f = frameOf({ ...focus("api", "grey"), shelf: 1 });
    const at = (g: Gesture, level = 2, fr = f) =>
      sceneAction(g, fr, W, true, 0, M, undefined, null, level);
    expect(at(flick("right", 10, 120))).toEqual({ kind: "shelf" });
    expect(at(flick("right", SHELF_BAND, 120))).toEqual({ kind: "dismiss", widget: "api" });
    expect(at(flick("left", 10, 120))).toEqual({ kind: "dismiss", widget: "api" });
    // A hub that does not open it, or nothing on it: the flick to the side.
    expect(at(flick("right", 10, 120), 1)).toEqual({ kind: "dismiss", widget: "api" });
    expect(at(flick("right", 10, 120), 2, frameOf(focus("api", "grey")))).toEqual({
      kind: "dismiss",
      widget: "api",
    });
  });

  test("an agent opened from the grid is not put away: back to the grid first (#244)", () => {
    const fr = frameOf(focus("idle", "black"));
    const grid = (open: boolean) => ({ id: "idle", open, pointer: 0 });
    const act = (open: boolean) =>
      sceneAction(flick("right", 120, 120), fr, W, true, 0, M, undefined, grid(open));
    expect(act(true)).toEqual({ kind: "none" });
    expect(act(false)).toEqual({ kind: "dismiss", widget: "idle" });
  });
});

describe("the overlay takes every touch", () => {
  const open = (t: Talk): OverlayState => fromHub(createOverlay(), t, 0, M);
  test("pills, the bubble, a flick down, a tap on a reply or an error", () => {
    const approval = open({
      t: "talk",
      state: "approval",
      text: "Send it to the list?",
      approval: "q1",
      no: "No",
      yes: "Yes",
    });
    expect(touch(approval, tap(10, 40), 1100)[1]).toEqual({
      kind: "talk",
      answer: "no",
      approval: "q1",
    });
    expect(touch(approval, tap(230, 5), 1100)[1]).toEqual({
      kind: "talk",
      answer: "yes",
      approval: "q1",
    });
    expect(touch(approval, flick("down", 120, 100), 900)[1]).toBeNull();
    // This device's own listen: a tap on the bubble sends; one it only shows listens here.
    const listening = begin(createOverlay(), 0)[0];
    const b = listeningBubble();
    expect(touch(listening, tap(b.x + 4, b.y + 4), 900)[1]).toEqual({ kind: "listen-end" });
    expect(touch(open({ t: "talk", state: "listening" }), tap(b.x + 4, b.y + 4), 900)[1]).toEqual({
      kind: "listen-start",
    });
    expect(touch(listening, tap(120, 20), 900)[1]).toBeNull();
    expect(touch(listening, flick("down", 120, 60), 900)[1]).toEqual({
      kind: "talk",
      answer: "dismiss",
    });
    const ends = open({ t: "talk", state: "reply", text: "Ten legs." });
    expect(touch(ends, tap(30, 30), 900)[1]).toEqual({ kind: "talk", answer: "dismiss" });
    const awaits = open({ t: "talk", state: "reply", text: "Which one?", awaits: true });
    expect(touch(awaits, tap(120, 150), 900)[1]).toBeNull();
    const error = open({ t: "talk", state: "error", text: "No brain." });
    const [after, e] = touch(error, tap(30, 200), 900);
    expect(e).toBeNull();
    expect(isOpen(after)).toBe(false);
  });
});
