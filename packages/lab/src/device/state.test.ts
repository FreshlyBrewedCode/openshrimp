import { describe, expect, test } from "bun:test";
import type { HubMessage, Talk } from "@openshrimp/protocol";
import { agentDefine, askDefine, focusScene, toggleDefine } from "./fixtures.ts";
import {
  act,
  attempting,
  clockOf,
  closed,
  EMPTY_SCENE,
  expire,
  initial,
  receive,
  resendable,
  RESEND_WITHIN_MS,
  type DeviceState,
} from "./state.ts";

const welcome = (now = 1_000_000) => ({ t: "welcome" as const, v: 1, hub: "0.0.0", now });
const run = (s: DeviceState, ...ms: HubMessage[]) => ms.reduce((x, m) => receive(x, m, 5_000), s);
const connected = () => run(initial(100), welcome());

describe("receiving", () => {
  test("starts connecting with an empty black scene", () => {
    const s = initial(7);
    expect(s).toMatchObject({ link: "connecting", scene: EMPTY_SCENE, widgets: {}, next: 7 });
    expect(s.scene.panes).toEqual([]);
  });

  test("welcome connects, learns the hub's clock and drops what the device held", () => {
    let s = run(initial(0), welcome(), agentDefine("a"), {
      t: "scene",
      scene: focusScene("a"),
    });
    expect(Object.keys(s.widgets)).toEqual(["a"]);
    s = receive(s, welcome(2_000_000), 9_000);
    expect(s).toMatchObject({ link: "connected", hub: "0.0.0", widgets: {}, scene: EMPTY_SCENE });
    expect(clockOf(s, 9_000)).toBe(2_000_000);
    expect(clockOf(s, 9_500)).toBe(2_000_500);
    // The hub's shelf level (#251): absent from an older hub, so only a notice is sent away.
    expect(s.shelf).toBe(0);
    expect(receive(s, { ...welcome(), shelf: 1 }, 9_600).shelf).toBe(1);
  });

  test("define adds a widget; the same id and rev again is a no-op; a new rev replaces it", () => {
    let s = run(connected(), agentDefine("a", 0));
    const held = s.widgets.a!;
    expect(held.spec.elements.widget).toMatchObject({
      type: "Widget",
      children: ["state", "name", "detail"],
    });
    expect(run(s, agentDefine("a", 0))).toBe(s);
    s = run(s, agentDefine("a", 1, { status: "needs-you" }));
    expect(s.widgets.a).not.toBe(held);
    expect(s.widgets.a!.define.status).toBe("needs-you");
  });

  test("patch replaces whole prop values, for the current rev only", () => {
    let s = run(connected(), agentDefine("a", 3));
    const before = s.widgets.a!;
    s = run(s, { t: "patch", id: "a", rev: 3, set: { state: { text: "Testing" } } });
    expect(s.widgets.a!.define.elements[0]!.props).toEqual({ text: "Testing" });
    expect(s.widgets.a!.spec).not.toBe(before.spec);
    // Other rev or unknown widget: ignored, same state.
    expect(run(s, { t: "patch", id: "a", rev: 2, set: { state: { text: "x" } } })).toBe(s);
    expect(run(s, { t: "patch", id: "zz", rev: 0, set: { state: { text: "x" } } })).toBe(s);
  });

  test("scene is always the whole scene; forget frees the widget", () => {
    let s = run(connected(), agentDefine("a"), { t: "scene", scene: focusScene("a") });
    expect(s.scene.panes).toHaveLength(1);
    s = run(s, { t: "scene", scene: EMPTY_SCENE }, { t: "forget", id: "a" });
    expect(s.widgets).toEqual({});
    expect(s.scene.panes).toEqual([]);
    expect(run(s, { t: "forget", id: "a" })).toBe(s);
  });

  test("talk is kept as it comes; welcome carries it as it is now (#100), or clears it (an older hub)", () => {
    let s = run(connected(), { t: "talk", state: "reply", text: "For how long?", awaits: true });
    expect(s.talk).toEqual({ t: "talk", state: "reply", text: "For how long?", awaits: true });
    expect(s.talkVia).toBe("talk");
    s = receive(s, welcome(), 6_000);
    expect(s.talk).toEqual({ t: "talk", state: "idle" });
    expect(s.talkVia).toBe("welcome");
    expect(s.named).toBe(false);
    const now: Talk = { t: "talk", state: "thinking", mine: true, rev: 12 };
    s = receive(s, { ...welcome(), talk: now }, 7_000);
    expect(s.talk).toEqual(now);
    expect(s.named).toBe(true);
  });

  test("a stop is kept for the overlay (it ends its listen there); the talk state is the hub's", () => {
    const listening: HubMessage = { t: "talk", state: "listening" };
    const before = run(connected(), listening);
    const s = receive(before, { t: "stop", reason: "busy" }, 5_000);
    expect(s.talk).toEqual(listening);
    expect(s.stopped).toEqual({ reason: "busy", n: 1 });
    expect(receive(s, { t: "stop", reason: "cap" }, 5_100).stopped).toEqual({
      reason: "cap",
      n: 2,
    });
  });

  test("a choice names the widget's revision only to a hub that reads it (#100)", () => {
    const define = (rev: number): HubMessage => ({
      t: "define",
      id: "q",
      rev,
      status: "needs-you",
      elements: [
        {
          key: "c",
          type: "Choice",
          props: {
            options: [
              { label: "No", value: "no" },
              { label: "Yes", value: "yes" },
            ],
          },
        },
      ],
    });
    const choose = { kind: "choose", widget: "q", element: "c", value: "yes" } as const;
    // An older hub (no talk in welcome): its strict schema would refuse the field.
    let s = run(connected(), define(3));
    expect(act(s, choose, 0).event).not.toHaveProperty("rev");
    s = receive(s, { ...welcome(), talk: { t: "talk", state: "idle", rev: 1 } }, 0);
    s = run(s, define(4));
    expect(act(s, choose, 0).event).toMatchObject({ kind: "choose", rev: 4 });
  });

  test("a sentence and a talk answer go out as numbered events", () => {
    const said = act(connected(), { kind: "say", text: "hello" }, 5_000);
    expect(said.event).toEqual({ t: "event", n: 100, kind: "say", text: "hello" });
    const yes = act(said.state, { kind: "talk", answer: "yes", approval: "ap-1" }, 5_000);
    expect(yes.event).toEqual({
      t: "event",
      n: 101,
      kind: "talk",
      answer: "yes",
      approval: "ap-1",
    });
  });

  test("errors are kept; a fatal one refuses for good", () => {
    let s = run(connected(), { t: "error", code: "invalid", message: "nope" });
    expect(s).toMatchObject({ link: "connected", error: { code: "invalid", message: "nope" } });
    s = run(s, { t: "error", code: "version", message: "wrong", fatal: true });
    expect(s.link).toBe("refused");
    expect(closed(s).link).toBe("refused");
  });
});

describe("the link", () => {
  test("never connected: unreachable; was connected: reconnecting", () => {
    let s = attempting(initial(0));
    expect(s.link).toBe("connecting");
    s = closed(s);
    expect(s.link).toBe("unreachable");
    expect(closed(attempting(s)).link).toBe("unreachable");
    expect(closed(connected()).link).toBe("reconnecting");
  });

  test("a reconnect keeps drawing the old screen until the hub's full state replaces it", () => {
    let s = run(connected(), agentDefine("a"), { t: "scene", scene: focusScene("a") });
    s = closed(s);
    expect(s.scene.panes).toHaveLength(1);
    s = receive(attempting(s), welcome(), 6_000);
    expect(s).toMatchObject({ link: "connected", attempts: 0, widgets: {} });
  });
});

describe("events", () => {
  test("are numbered from a start, wrapping at 2^32, and kept until acknowledged", () => {
    let s = initial(2 ** 32 - 1);
    const a = act(s, { kind: "button", button: "top", press: "short" }, 10);
    expect(a.event).toEqual({
      t: "event",
      n: 2 ** 32 - 1,
      kind: "button",
      button: "top",
      press: "short",
    });
    const b = act(a.state, { kind: "choose", widget: "ask1", element: "choice", value: "yes" }, 20);
    expect(b.event).toMatchObject({ n: 0, kind: "choose", value: "yes" });
    expect(b.state.pending.map((p) => p.event.n)).toEqual([2 ** 32 - 1, 0]);
    s = receive(b.state, { t: "ack", n: 2 ** 32 - 1 }, 30);
    expect(s.pending.map((p) => p.event.n)).toEqual([0]);
    s = receive(s, { t: "ack", n: 0 }, 30);
    expect(s.pending).toEqual([]);
  });

  test("unacknowledged fresh events are re-sent after a reconnect, stale ones are not", () => {
    let s = connected();
    s = act(s, { kind: "button", button: "middle", press: "long" }, 1_000).state;
    s = act(s, { kind: "dismiss", widget: "n1" }, 1_000 + RESEND_WITHIN_MS).state;
    expect(resendable(s, 1_000 + RESEND_WITHIN_MS + 1).map((e) => e.n)).toEqual([s.next - 1]);
    expect(expire(s, 1_000 + RESEND_WITHIN_MS + 1).pending).toHaveLength(1);
    expect(expire(s, 5_000)).toBe(s);
  });

  test("a toggle shows its new state at once; the hub's patch confirms it", () => {
    let s = run(connected(), toggleDefine("t1"));
    s = act(s, { kind: "toggle", widget: "t1", element: "switch", value: true }, 1).state;
    expect(s.widgets.t1!.define.elements[1]!.props).toEqual({ on: true });
    s = run(s, { t: "patch", id: "t1", rev: 0, set: { switch: { on: true } } });
    expect(s.widgets.t1!.define.elements[1]!.props.on).toBe(true);
  });

  test("choose shows the answer, keeps the widget (the hub decides what follows)", () => {
    const s = run(connected(), askDefine());
    const r = act(s, { kind: "choose", widget: "ask1", element: "choice", value: "yes" }, 1);
    expect(r.state.widgets.ask1!.define).toBe(s.widgets.ask1!.define);
    expect(r.state.widgets.ask1!.answered).toEqual({ element: "choice", value: "yes" });
    // A patch keeps the answer; a new rev (a new question) drops it.
    const patched = run(r.state, { t: "patch", id: "ask1", rev: 0, set: {} });
    expect(patched.widgets.ask1!.answered).toEqual({ element: "choice", value: "yes" });
    const asked = run(r.state, {
      t: "patch",
      id: "ask1",
      rev: 0,
      set: { choice: { options: [{ label: "Later", value: "later" }] } },
    });
    expect(asked.widgets.ask1!.answered).toBeUndefined();
    const next = run(r.state, { ...askDefine(), rev: 1 });
    expect(next.widgets.ask1!.answered).toBeUndefined();
  });
});
