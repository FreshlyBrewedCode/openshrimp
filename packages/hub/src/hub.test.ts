import { describe, expect, test } from "bun:test";
import { Hub, localUtcOffset, PATCH_INTERVAL_MS } from "./hub.ts";
import { PLAIN_PROTOCOL_VERSION, SHELF_LEVEL, SHELF_WIDGET } from "@openshrimp/protocol";
import { ANSWERED_MS } from "@openshrimp/os";
import { agentSpec, cpuSpec, FakeDevice, hello, ManualClock } from "./test-kit.ts";
import type { AppManifest } from "@openshrimp/schema";
import { askSpec, askWidgetId } from "./apps/mcp.ts";
import { mailCountApp } from "./apps/test-apps.ts";

function setup() {
  const clock = new ManualClock();
  const lines: string[] = [];
  const hub = new Hub({ dev: true, clock, log: (l) => lines.push(l) });
  return { clock, hub, lines };
}

function ready(hub: Hub, extra = {}) {
  const d = new FakeDevice(hub);
  d.send(hello(extra));
  return d;
}

const ok = <T>(r: ({ ok: true } & T) | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe("welcome", () => {
  test("it carries the hub's clock and its time zone, for the device's clock (#94)", () => {
    const clock = new ManualClock();
    const hub = new Hub({ dev: true, clock, utcOffset: (ms) => (ms === clock.now() ? 60 : 0) });
    const d = ready(hub);
    expect(d.take()[0]).toEqual({
      t: "welcome",
      v: PLAIN_PROTOCOL_VERSION,
      hub: hub.version,
      now: clock.now(),
      utcOffset: 60,
      // The talk state as it is now, idle too (#100).
      talk: { t: "talk", state: "idle", mine: false, rev: hub.talkRev().now },
      // The device's `dismiss` hides what is alive (ADR 0017, #251).
      shelf: SHELF_LEVEL,
    });
    // By default the process's zone (TZ), at the time asked, in the range of real zones.
    for (const ms of [0, Date.UTC(2026, 0, 15), Date.UTC(2026, 6, 15)]) {
      const m = localUtcOffset(ms);
      expect(m).toBe(-new Date(ms).getTimezoneOffset());
      expect(m >= -720 && m <= 840).toBe(true);
    }
  });
});

describe("show", () => {
  test("a device gets define, then the scene with the widget full screen", () => {
    const { hub } = setup();
    const d = ready(hub);
    expect(d.take().map((m) => m.t)).toEqual(["welcome", "scene"]);
    const { id } = ok(hub.show(agentSpec()));
    const [define, scene] = d.take();
    expect(define).toMatchObject({ t: "define", id, rev: 0, status: "working" });
    expect(scene).toMatchObject({
      t: "scene",
      scene: { layout: "focus", panes: [{ widget: id, size: "full", surface: "grey" }] },
    });
  });

  test("errors are the readable validation text", () => {
    const { hub } = setup();
    const r = hub.show({ ...agentSpec(), root: "nope" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("Error at /root");
  });

  test("a $state binding the state lacks is refused", () => {
    const { hub } = setup();
    const r = hub.show({ ...cpuSpec(), state: {} });
    expect(!r.ok && r.error).toContain("binds /cpu");
  });
});

describe("patches", () => {
  test("state changes become patches, at most two a second, last value wins", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(cpuSpec(10)));
    d.take();
    // Right after the define: the first change waits for the interval.
    for (let cpu = 11; cpu <= 20; cpu++) {
      ok(hub.update(id, { state: { cpu } }));
      clock.advance(20);
    }
    expect(d.take()).toEqual([]);
    clock.advance(PATCH_INTERVAL_MS);
    expect(d.take()).toEqual([{ t: "patch", id, rev: 0, set: { value: { text: 20 } } }]);
    // Quiet for a while: the next change goes out at once.
    clock.advance(2000);
    ok(hub.update(id, { state: { cpu: 21 } }));
    expect(d.of("patch")).toHaveLength(1);
    d.take();
    // Over 3 s of changes every 50 ms: about 2 patches a second.
    for (let i = 0; i < 60; i++) {
      ok(hub.update(id, { state: { cpu: 30 + i } }));
      clock.advance(50);
    }
    clock.advance(PATCH_INTERVAL_MS);
    const patches = d.of("patch");
    expect(patches.length).toBeGreaterThanOrEqual(6);
    expect(patches.length).toBeLessThanOrEqual(7);
    expect(patches.at(-1)!.set).toEqual({ value: { text: 89 } });
  });

  test("an unchanged value sends nothing; a new spec of the same shape is a patch", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(agentSpec()));
    d.take();
    clock.advance(1000);
    ok(hub.update(id, { widget: agentSpec() }));
    expect(d.take()).toEqual([]);
    const next = agentSpec();
    next.elements.detail.props.text = ["Edit auth.ts", { $elapsed: "2026-12-04T09:01:00Z" }];
    ok(hub.update(id, { widget: next }));
    expect(d.take()).toEqual([
      { t: "patch", id, rev: 0, set: { detail: { text: next.elements.detail.props.text } } },
    ]);
  });

  test("a status change is a new rev: define and scene at once", () => {
    const { hub } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(agentSpec()));
    d.take();
    const next = agentSpec();
    next.elements.widget.props.status = "needs-you";
    ok(hub.update(id, { widget: next }));
    const msgs = d.take();
    expect(msgs[0]).toMatchObject({ t: "define", id, rev: 1, status: "needs-you" });
    expect(msgs[1]).toMatchObject({ t: "scene", scene: { panes: [{ surface: "orange" }] } });
  });
});

describe("devices", () => {
  test("a device without Steps gets a Bar instead", () => {
    const { hub } = setup();
    const d = ready(hub, { elements: ["Label", "Value", "Bar"] });
    ok(
      hub.show({
        schemaVersion: 2,
        root: "w",
        elements: {
          w: { type: "Widget", props: { status: "calm" }, children: ["v", "s"] },
          v: { type: "Value", props: { text: "Build" } },
          s: { type: "Steps", props: { count: 4, done: 2 } },
        },
      }),
    );
    expect(d.of("define")[0]!.elements[1]).toEqual({
      key: "s",
      type: "Bar",
      props: { value: 0.5 },
    });
  });

  test("hello again (a reconnect) gets the full state again", () => {
    const { hub } = setup();
    const d = ready(hub);
    const a = ok(hub.show(agentSpec())).id;
    const b = ok(hub.show(cpuSpec())).id;
    d.take();
    d.send(hello());
    const msgs = d.take();
    expect(msgs.map((m) => m.t)).toEqual(["welcome", "define", "define", "scene"]);
    expect(msgs.filter((m) => m.t === "define").map((m) => m.id)).toEqual([a, b]);
  });

  test("several devices see the same scene", () => {
    const { hub } = setup();
    const d1 = ready(hub);
    const d2 = ready(hub);
    ok(hub.show(agentSpec()));
    expect(d1.of("scene").at(-1)).toEqual(d2.of("scene").at(-1)!);
  });

  test("wrong version, unknown profile, no hello: refused with a reason", () => {
    const { hub, clock, lines } = setup();
    const v = new FakeDevice(hub);
    v.send(hello({ v: 99 }));
    expect(v.received).toEqual([
      expect.objectContaining({ t: "error", code: "version", fatal: true }),
    ]);
    expect(v.closed?.code).toBe(4000);
    const p = new FakeDevice(hub);
    p.send(hello({ profile: "round-466" }));
    expect(p.received[0]).toMatchObject({ code: "profile" });
    // A device on a catalog this hub does not know would draw its widgets wrongly (version 1
    // has a compatibility path: catalog1.test.ts).
    const newer = new FakeDevice(hub);
    newer.send(hello({ catalog: 3 }));
    expect(newer.received[0]).toMatchObject({
      code: "catalog",
      fatal: true,
      message: "this hub speaks catalog version 2, not 3",
    });
    const e = new FakeDevice(hub);
    e.send({ t: "event", kind: "button", button: "top", press: "short" });
    expect(e.received[0]).toMatchObject({ code: "hello-first" });
    const silent = new FakeDevice(hub);
    clock.advance(6000);
    expect(silent.received[0]).toMatchObject({ code: "hello-first" });
    expect(lines.filter((l) => l.includes("refused"))).toHaveLength(5);
  });

  test("events are acknowledged, and a re-sent event is not applied twice", () => {
    const { hub } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec()));
    ok(hub.show(cpuSpec()));
    d.take();
    d.send({ t: "event", n: 1, kind: "button", button: "bottom", press: "short" });
    const first = d.take();
    expect(first.at(-1)).toEqual({ t: "ack", n: 1 });
    expect(first.some((m) => m.t === "scene")).toBe(true);
    d.send({ t: "event", n: 1, kind: "button", button: "bottom", press: "short" });
    expect(d.take()).toEqual([{ t: "ack", n: 1 }]);
  });
});

describe("events", () => {
  const ask = {
    schemaVersion: 2,
    root: "w",
    elements: {
      w: { type: "Widget", props: { status: "needs-you" }, children: ["q", "c"] },
      q: { type: "Headline", props: { text: "Push?" } },
      c: {
        type: "Choice",
        props: {
          options: [
            { label: "No", value: "no" },
            { label: "Yes", value: "yes" },
          ],
        },
      },
    },
  };

  test("choose resolves a wait; unknown options are refused", async () => {
    const { hub } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(ask));
    const answer = hub.waitForChoice(id, 60_000);
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "maybe" });
    expect(d.of("error").at(-1)).toMatchObject({ code: "invalid" });
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "yes" });
    expect(await answer).toMatchObject({
      kind: "chosen",
      value: "yes",
      label: "Yes",
      by: { device: "test-device", name: null, via: "loopback" },
    });
  });

  test("an answered ask that is dismissed stays a moment (the got-it), then the hub forgets it", async () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(ask));
    const answer = hub.waitForChoice(id, 60_000);
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "yes" });
    expect(await answer).toMatchObject({ kind: "chosen" });
    hub.dismiss(id);
    const panes = () =>
      d
        .of("scene")
        .at(-1)!
        .scene.panes.map((p) => p.widget);
    expect(panes()).toContain(id);
    expect(hub.has(id)).toBe(true);
    // Nothing else happens: the hub's own tick takes it away.
    clock.advance(ANSWERED_MS);
    expect(panes()).not.toContain(id);
    expect(hub.has(id)).toBe(false);
    expect(d.of("forget").map((m) => m.id)).toContain(id);
  });

  test("a held ask shown again with its id stays after the got-it beat", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(hub.show(ask, { id: "q" }));
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "yes" });
    hub.dismiss(id);
    ok(hub.show(ask, { id: "q" }));
    clock.advance(ANSWERED_MS);
    expect(hub.has(id)).toBe(true);
    expect(
      d
        .of("scene")
        .at(-1)!
        .scene.panes.map((p) => p.widget),
    ).toContain(id);
  });

  test("an ask shown again under the same id after the old one left goes on from its rev: an answer to the old card never counts on the new one", async () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const phone = { name: "pocket", fingerprint: "ab12" };
    // An app's connection-call card reuses its id for every call of the same tool.
    ok(hub.show(ask, { id: "q" }));
    const old = d.of("define").at(-1)!.rev;
    hub.dismiss("q");
    clock.advance(ANSWERED_MS);
    expect(hub.has("q")).toBe(false);
    const other = structuredClone(ask);
    other.elements.q.props.text = "Send it to everyone?";
    ok(hub.show(other, { id: "q" }));
    const now = d.of("define").at(-1)!.rev;
    expect(now).toBeGreaterThan(old);
    const answer = hub.waitForChoice("q", 60_000);
    // The Yes a device (or the phone) gave to the old card arrives late: refused, the ask stays.
    d.send({ t: "event", kind: "choose", widget: "q", element: "c", value: "yes", rev: old });
    expect(hub.chooseAsOwner("q", "yes", phone, old)).toEqual({ ok: false, error: "stale" });
    expect(hub.has("q")).toBe(true);
    d.send({ t: "event", kind: "choose", widget: "q", element: "c", value: "no", rev: now });
    expect(await answer).toMatchObject({ kind: "chosen", value: "no", rev: now });
    // A widget that asks nothing starts at 0, as before.
    ok(hub.show(agentSpec(), { id: "plain" }));
    expect(d.of("define").at(-1)).toMatchObject({ id: "plain", rev: 0 });
  });

  test("composed questions (#171) and revisions (#163, #172): a changed detail is a new revision; a card shown again goes on from the old one's", async () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const phone = { name: "pocket", fingerprint: "ab12" };
    const m = mailCountApp() as unknown as AppManifest;
    const id = askWidgetId("mail-count", "mail", "send_mail");
    const card = (subject: string) =>
      askSpec(m, "mail", "send_mail", undefined, { to: "robin@example.com", subject });
    // The same headline, another detail: the question changed, so its revision does.
    ok(hub.show(card("Running late"), { id, owner: "app:mail-count" }));
    const first = d.of("define").at(-1)!.rev;
    const before = structuredClone(hub.get(id)!.spec.elements);
    ok(hub.show(card("Everyone: we are moving"), { id, owner: "app:mail-count" }));
    const second = d.of("define").at(-1)!.rev;
    expect(hub.get(id)!.spec.elements.question).toEqual(before.question);
    expect(hub.get(id)!.spec.elements.detail).not.toEqual(before.detail);
    expect(second).toBeGreaterThan(first);
    expect(hub.chooseAsOwner(id, "yes", phone, first)).toEqual({ ok: false, error: "stale" });
    // The card leaves and the app asks again for the next call: the composed card goes on from
    // the last revision, so a late Yes to the one before never counts on it (#172).
    hub.dismiss(id);
    clock.advance(ANSWERED_MS);
    expect(hub.has(id)).toBe(false);
    ok(hub.show(card("Running late"), { id, owner: "app:mail-count" }));
    const third = d.of("define").at(-1)!.rev;
    expect(third).toBeGreaterThan(second);
    for (const old of [first, second])
      expect(hub.chooseAsOwner(id, "yes", phone, old)).toEqual({ ok: false, error: "stale" });
    const answer = hub.waitForChoice(id, 60_000);
    d.send({ t: "event", kind: "choose", widget: id, element: "choice", value: "no", rev: second });
    expect(hub.has(id)).toBe(true);
    expect(hub.chooseAsOwner(id, "yes", phone, third)).toMatchObject({ ok: true });
    expect(await answer).toMatchObject({ kind: "chosen", value: "yes", rev: third, phone: true });
  });

  test("a talk approval whose detail changes is a new talk revision (#171 × #163)", () => {
    const { hub } = setup();
    const approval = (subject: string) => ({
      t: "talk" as const,
      state: "approval" as const,
      text: "Send mail to robin@example.com?",
      approval: "a1",
      headline: "Send mail to robin@example.com?",
      detail: [{ label: "Subject", value: subject }],
      no: "No",
      yes: "Yes",
    });
    hub.setTalk(approval("Running late"));
    const one = hub.talkRev().now;
    hub.setTalk(approval("Running late"));
    expect(hub.talkRev().now).toBe(one);
    hub.setTalk(approval("Everyone: we are moving"));
    expect(hub.talkRev().now).not.toBe(one);
  });

  test("a wait times out, or ends when the widget is dismissed", async () => {
    const { hub, clock } = setup();
    const { id } = ok(hub.show(ask));
    const timeout = hub.waitForChoice(id, 1000);
    clock.advance(1000);
    expect(await timeout).toEqual({ kind: "timeout" });
    const gone = hub.waitForChoice(id, 60_000);
    hub.dismiss(id);
    expect(await gone).toEqual({ kind: "dismissed" });
  });

  test("toggle takes the device's value into the bound state", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const { id } = ok(
      hub.show({
        schemaVersion: 2,
        root: "w",
        elements: {
          w: { type: "Widget", props: { status: "calm" }, children: ["l", "t"] },
          l: { type: "Label", props: { text: "Lamp" } },
          t: { type: "Toggle", props: { on: { $state: "/lamp" } } },
        },
        state: { lamp: false },
      }),
    );
    d.send({ t: "event", kind: "toggle", widget: id, element: "t", value: true });
    expect(hub.get(id)!.state).toEqual({ lamp: true });
    clock.advance(PATCH_INTERVAL_MS);
    expect(d.of("patch").at(-1)).toMatchObject({ set: { t: { on: true } } });
  });

  test("a notice dismissed on the device is gone; an ask is not dismissable there", () => {
    const { hub } = setup();
    const d = ready(hub);
    const notice = agentSpec();
    notice.elements.widget.props.status = "notice";
    const n = ok(hub.show(notice)).id;
    const a = ok(hub.show(ask)).id;
    d.take();
    d.send({ t: "event", kind: "dismiss", widget: a });
    expect(d.take()).toEqual([expect.objectContaining({ t: "error", code: "invalid" })]);
    d.send({ t: "event", kind: "dismiss", widget: n });
    const msgs = d.take();
    expect(msgs.map((m) => m.t)).toEqual(["scene", "forget"]);
    expect(hub.has(n)).toBe(false);
  });

  test("a tap on a pane opens it, then focuses it; a tap on an unknown widget is an error", () => {
    const { hub } = setup();
    const d = ready(hub);
    const ids = [0, 1, 2].map(() => ok(hub.show(agentSpec())).id);
    d.take();
    d.send({ t: "event", kind: "tap", widget: ids[1]! });
    const open = d
      .of("scene")
      .at(-1)!
      .scene.panes.find((p) => p.open);
    expect(open?.widget).toBe(ids[1]);
    d.send({ t: "event", kind: "tap", widget: ids[1]! });
    expect(d.of("scene").at(-1)!.scene).toMatchObject({
      layout: "focus",
      panes: [{ widget: ids[1], size: "full" }],
    });
    d.take();
    d.send({ t: "event", kind: "tap", widget: "nobody" });
    expect(d.take()).toEqual([expect.objectContaining({ t: "error", code: "unknown-widget" })]);
  });
});

describe("the scene policy runs in the hub", () => {
  test("a peek settles into a split on its own (tick from nextDeadline)", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec()));
    const notice = agentSpec();
    notice.elements.widget.props.status = "needs-you";
    ok(hub.show(notice));
    expect(d.of("scene").at(-1)!.scene.peek).toBeDefined();
    d.take();
    clock.advance(2000);
    const [scene] = d.take();
    expect(scene).toMatchObject({ t: "scene", scene: { layout: "stack" } });
  });

  test("a notice replaced with a new one is news again; new values are not", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    const surface = () => d.of("scene").at(-1)!.scene.panes[0]!.surface;
    const notice = (text: string) => {
      const spec = agentSpec();
      spec.elements.widget.props.status = "notice";
      spec.elements.state.props.text = text;
      return spec;
    };
    const { id } = ok(hub.show(notice("Remind")));
    const cpu = ok(hub.show(cpuSpec(10)));
    clock.advance(4 * 60_000);
    ok(hub.update(cpu.id, { state: { cpu: 11 } }));
    ok(hub.update(id, { widget: notice("Remind") })); // the same widget: not news
    clock.advance(60_000);
    expect(surface()).not.toBe("white"); // quiet after five minutes
    ok(hub.update(id, { widget: notice("Tests pass") }));
    expect(surface()).toBe("white");
    clock.advance(4 * 60_000);
    expect(surface()).toBe("white");
    clock.advance(60_000);
    expect(surface()).not.toBe("white");
  });
});

describe("Clear, the control centre's tile (#255)", () => {
  const ask = {
    schemaVersion: 2,
    root: "w",
    elements: {
      w: { type: "Widget", props: { status: "needs-you" }, children: ["q", "c"] },
      q: { type: "Headline", props: { text: "Delete the dist folder?" } },
      c: {
        type: "Choice",
        props: {
          options: [
            { label: "Keep", value: "keep" },
            { label: "Delete", value: "delete" },
          ],
        },
      },
    },
  };
  const notice = () => {
    const spec = agentSpec();
    spec.elements.widget.props.status = "notice";
    return spec;
  };

  test("the scene counts what it takes; the device's clear puts away every owner's widgets", () => {
    const { hub, lines } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec(), { id: "api", owner: "agents" }));
    ok(hub.show(notice(), { id: "done", owner: "token:other" }));
    ok(hub.show(ask, { id: "ask", owner: "token:other" }));
    ok(hub.show(cpuSpec(10), { id: "cpu", owner: "app:monitor" }));
    expect(d.of("scene").at(-1)).toMatchObject({ scene: { clearable: 3 } });
    d.take();
    const heard: string[] = [];
    hub.onWidgetEvent((e) => heard.push(`${e.owner} ${e.id} ${e.kind}`));
    d.send({ t: "event", n: 4, kind: "clear" });
    // One change of the screen: the panes leave together, in one scene.
    expect(d.of("scene")).toHaveLength(1);
    // The person on the device dismissed the finished one: its owner hears it as a device's
    // own dismissal (then gone); the living ones are hidden; the question hears nothing.
    expect(heard.sort()).toEqual([
      "agents api hidden",
      "app:monitor cpu hidden",
      "token:other done dismiss",
      "token:other done gone",
    ]);
    // Finished: gone; alive: on the shelf (it runs on); the open question: spared.
    expect(hub.where("done")).toBeNull();
    expect(hub.where("api")).toBe("shelf");
    expect(hub.where("cpu")).toBe("shelf");
    expect(hub.where("ask")).toBe("screen");
    const scene = d.of("scene").at(-1)!;
    expect(scene).toMatchObject({ scene: { panes: [{ widget: "ask" }], shelf: 2 } });
    expect((scene as { scene: { clearable?: number } }).scene.clearable).toBeUndefined();
    expect(d.of("ack")).toEqual([{ t: "ack", n: 4 }]);
    expect(
      lines.some(
        (l) => l.includes("clear on device") && l.includes("1 dismissed, 2 hidden, 1 spared"),
      ),
    ).toBe(true);
    // Nothing left to clear: a second press changes nothing.
    d.take();
    d.send({ t: "event", kind: "clear" });
    expect(d.of("scene")).toEqual([]);
  });

  test("voice's put_away with all is one scene too; its owners hear no dismiss", () => {
    const { hub } = setup();
    const d = ready(hub);
    for (const id of ["a", "b", "c", "d", "e"]) ok(hub.show(agentSpec(), { id }));
    ok(hub.show(notice(), { id: "done" }));
    d.take();
    const heard: string[] = [];
    hub.onWidgetEvent((e) => heard.push(`${e.id} ${e.kind}`));
    const r = hub.putAway(hub.sweep());
    expect(r.hidden).toHaveLength(5);
    expect(r.dismissed).toEqual(["done"]);
    const scenes = d.of("scene");
    expect(scenes).toHaveLength(1);
    expect(scenes[0]).toMatchObject({ scene: { panes: [], shelf: 5 } });
    expect(heard).toContain("done gone");
    expect(heard).not.toContain("done dismiss");
  });

  test("voice and tile are one sweep: put_away with all takes what the tile takes", () => {
    const { hub } = setup();
    ok(hub.show(agentSpec(), { id: "api" }));
    ok(hub.show(notice(), { id: "done" }));
    ok(hub.show(ask, { id: "ask" }));
    expect(hub.sweep().sort()).toEqual(["api", "ask", "done"]);
    expect(hub.sweep({ only: "finished" })).toEqual(["done"]);
    expect(hub.sweep({ only: "alive" })).toEqual(["api"]);
  });
});

describe("the shelf screen (#252)", () => {
  test("the device's shelf opens it: os:shelf defined before the scene, forgotten after", () => {
    const { hub, lines } = setup();
    const d = ready(hub);
    const a = ok(hub.show(agentSpec(), { id: "api" }));
    ok(hub.show(agentSpec(), { id: "web" }));
    d.take();
    // Nothing hidden: not opened.
    d.send({ t: "event", kind: "shelf" });
    expect(d.take()).toEqual([]);
    expect(lines.at(-1)).toContain("shelf: empty");
    d.send({ t: "event", kind: "dismiss", widget: a.id });
    d.take();
    d.send({ t: "event", kind: "shelf" });
    const [define, scene] = d.take();
    expect(define).toMatchObject({ t: "define", id: SHELF_WIDGET, status: "calm" });
    const grid = (define as { elements: { props: Record<string, unknown> }[] }).elements[0]!;
    expect(grid.props).toMatchObject({ roster: true, title: "Shelf" });
    const items = grid.props.items as { id: string; name: string; status: string }[];
    expect(items.map((i) => i.status)).toEqual(["working"]);
    expect(scene).toMatchObject({
      t: "scene",
      scene: { layout: "focus", panes: [{ widget: SHELF_WIDGET, size: "full" }] },
    });
    // Left past the bar's first item: closed, back where the user was, the shelf forgotten.
    d.send({ t: "event", kind: "button", button: "top", press: "short" });
    const msgs = d.take();
    expect(msgs.map((m) => m.t)).toEqual(["scene", "forget"]);
    expect(msgs[1]).toMatchObject({ id: SHELF_WIDGET });
  });

  test("choose on the shelf brings the widget back full screen; a stale item is refused", () => {
    const { hub } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec(), { id: "api" }));
    ok(hub.show(agentSpec(), { id: "web" }));
    d.send({ t: "event", kind: "dismiss", widget: "api" });
    d.send({ t: "event", kind: "shelf" });
    const define = d.of("define").find((m) => m.id === SHELF_WIDGET)!;
    const item = (define as unknown as { elements: { props: { items: { id: string }[] } }[] })
      .elements[0]!.props.items[0]!.id;
    d.take();
    d.send({ t: "event", kind: "choose", widget: SHELF_WIDGET, element: "items", value: "w99" });
    expect(d.take()).toMatchObject([{ t: "error", code: "invalid" }]);
    d.send({ t: "event", kind: "choose", widget: SHELF_WIDGET, element: "items", value: item });
    const msgs = d.take();
    expect(msgs[0]).toMatchObject({
      t: "scene",
      scene: { layout: "focus", panes: [{ widget: "api", size: "full" }] },
    });
    expect(msgs[1]).toMatchObject({ t: "forget", id: SHELF_WIDGET });
    expect(hub.where("api")).toBe("screen");
  });

  test("a device that connects while it is open gets the shelf before the scene", () => {
    const { hub } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec(), { id: "api" }));
    d.send({ t: "event", kind: "dismiss", widget: "api" });
    d.send({ t: "event", kind: "shelf" });
    const e = ready(hub);
    const ts = e.take().map((m) => (m.t === "define" ? `define ${m.id}` : m.t));
    expect(ts).toEqual(["welcome", "define api", `define ${SHELF_WIDGET}`, "scene"]);
  });

  test("an open question peeks over the shelf, whether it came before or after (round 9)", () => {
    const ask = {
      schemaVersion: 2,
      root: "w",
      elements: {
        w: { type: "Widget", props: { status: "needs-you" }, children: ["q", "c"] },
        q: { type: "Headline", props: { text: "Push?" } },
        c: {
          type: "Choice",
          props: {
            options: [
              { label: "No", value: "no" },
              { label: "Yes", value: "yes" },
            ],
          },
        },
      },
    };
    const { hub } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec(), { id: "api" }));
    ok(hub.show(agentSpec(), { id: "web" }));
    const q = ok(hub.show(ask, { id: "ask" }));
    d.send({ t: "event", kind: "dismiss", widget: "api" });
    d.take();
    d.send({ t: "event", kind: "shelf" });
    const scene = d.of("scene").at(-1)!;
    expect(scene).toMatchObject({
      scene: { panes: [{ widget: SHELF_WIDGET }], peek: { widget: q.id, surface: "orange" } },
    });
    // A tap on it: the shelf closes and the question shows full screen.
    d.take();
    d.send({ t: "event", kind: "tap", widget: q.id });
    expect(d.of("scene").at(-1)).toMatchObject({ scene: { panes: [{ widget: q.id }] } });

    // After: a question that arrives while the shelf is open peeks over it.
    const { hub: h2 } = setup();
    const e = ready(h2);
    ok(h2.show(agentSpec(), { id: "api" }));
    ok(h2.show(agentSpec(), { id: "web" }));
    e.send({ t: "event", kind: "dismiss", widget: "api" });
    e.send({ t: "event", kind: "shelf" });
    e.take();
    const late = ok(h2.show(ask, { id: "ask" }));
    expect(e.of("scene").at(-1)).toMatchObject({
      scene: { panes: [{ widget: SHELF_WIDGET }], peek: { widget: late.id } },
    });
  });

  test("a hidden widget that changes while it is open: a patch only when its item changed", () => {
    const { hub, clock } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec(), { id: "api" }));
    ok(hub.show(cpuSpec(10), { id: "cpu" }));
    ok(hub.show(agentSpec(), { id: "web" }));
    d.send({ t: "event", kind: "dismiss", widget: "api" });
    d.send({ t: "event", kind: "dismiss", widget: "cpu" });
    d.send({ t: "event", kind: "shelf" });
    const define = d.of("define").find((m) => m.id === SHELF_WIDGET)!;
    const ids = (m: unknown) =>
      (m as { elements: { props: { items: { id: string }[] } }[] }).elements[0]!.props.items.map(
        (i) => i.id,
      );
    const before = ids(define);
    d.take();
    clock.advance(5000);
    // The value the cpu's item shows changes: one patch of the shelf, the same items by id.
    ok(hub.update("cpu", { state: { cpu: 21 } }));
    const shelf = d.take().filter((m) => "id" in m && m.id === SHELF_WIDGET);
    expect(shelf).toHaveLength(1);
    expect(shelf[0]).toMatchObject({ t: "patch" });
    const items = (
      shelf[0] as unknown as { set: { items: { items: { id: string; headline: string }[] } } }
    ).set.items.items;
    expect(items.map((i) => i.id).sort()).toEqual([...before].sort());
    expect(items.find((i) => i.headline === "21")).toBeDefined();
    // Nothing in it changed: nothing sent for the shelf.
    clock.advance(5000);
    ok(hub.update("cpu", { state: { cpu: 21 } }));
    ok(hub.update("api", { widget: agentSpec() }));
    expect(d.take().filter((m) => "id" in m && m.id === SHELF_WIDGET)).toEqual([]);
  });

  test("in use, the shelf stays past 60 s from opening; covered by the tiles it closes", () => {
    const { hub, clock, lines } = setup();
    const d = ready(hub);
    ok(hub.show(agentSpec(), { id: "api" }));
    ok(hub.show(agentSpec(), { id: "web" }));
    d.send({ t: "event", kind: "dismiss", widget: "api" });
    d.send({ t: "event", kind: "shelf" });
    clock.advance(50_000);
    d.send({ t: "event", kind: "shelf" }); // stepped on the device
    expect(lines.at(-1)).toContain("shelf: in use");
    d.take();
    clock.advance(20_000); // 70 s after opening, 20 s after the last step
    expect(hub.where("api")).toBe("shelf");
    expect(d.of("forget")).toEqual([]);
    d.send({ t: "event", kind: "shelf", open: false });
    expect(lines.at(-1)).toContain("shelf: closed");
    const msgs = d.take();
    expect(msgs.map((m) => m.t)).toEqual(["scene", "forget"]);
    expect(msgs[0]).toMatchObject({ scene: { panes: [{ widget: "web" }] } });
  });

  test("os: ids are the hub's own", () => {
    const { hub } = setup();
    const r = hub.show(agentSpec(), { id: SHELF_WIDGET });
    expect(!r.ok && r.error).toContain("the hub's own");
  });
});
