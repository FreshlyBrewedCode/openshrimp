import { afterEach, describe, expect, test } from "bun:test";
import { validateWidget } from "@openshrimp/schema";
import { Scene } from "@openshrimp/protocol";
import { pairingAddress, parsePairingAddress } from "../qr/address.ts";
import { FIRST_CODE, FIXTURES, NEXT_CODE } from "./fixtures.ts";
import { MockHubClient, SETTLE_MS } from "./mock.ts";
import { HubError } from "./types.ts";

const mocks: MockHubClient[] = [];
const mock = (o: ConstructorParameters<typeof MockHubClient>[0] = {}) => {
  const m = new MockHubClient({ latencyMs: 0, signInMs: 0, ...o });
  mocks.push(m);
  return m;
};
afterEach(() => mocks.splice(0).forEach((m) => m.dispose()));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("the mock hub", () => {
  test("every fixture's screens are scenes and widgets the device would take", () => {
    for (const fixture of FIXTURES) {
      const m = mock({ fixture });
      for (const s of m.shrimps.get()) {
        const screen = m.screen(s.id).get()!;
        expect(Scene.safeParse(screen.scene).success).toBe(true);
        for (const [id, w] of Object.entries(screen.widgets)) {
          const r = validateWidget(w);
          expect({ id, ok: r.ok, issues: r.ok ? [] : r.issues }).toEqual({
            id,
            ok: true,
            issues: [],
          });
        }
      }
    }
  });

  test("the fixtures: one and two shrimps, an ask, none on the first run", () => {
    expect(
      mock({ fixture: "one" })
        .shrimps.get()
        .map((s) => s.name),
    ).toEqual(["Desk"]);
    expect(
      mock({ fixture: "two" })
        .shrimps.get()
        .map((s) => s.name),
    ).toEqual(["Desk", "Simulator"]);
    expect(mock({ fixture: "first-run" }).shrimps.get()).toEqual([]);
    const ask = mock({ fixture: "ask" });
    expect(ask.asks.get().map((a) => a.question)).toEqual(["Send mail to Robin?"]);
    expect(ask.shrimps.get()[0]).toMatchObject({ asks: true, brief: "Asks you" });
    expect(ask.screen("desk").get()!.scene.panes[0]!.surface).toBe("orange");
  });

  test("the link connects after the latency", async () => {
    const m = mock({ latencyMs: 5 });
    expect(m.hub.get().link.kind).toBe("connecting");
    await tick(20);
    expect(m.hub.get().link.kind).toBe("connected");
  });

  test("an arriving ask goes on top, on the shrimp's screen, and is announced", () => {
    const m = mock({ fixture: "two-ask" });
    const heard: string[] = [];
    m.on((e) => heard.push(e.kind));
    m.arriveAsk("send");
    expect(m.asks.get().map((a) => a.id)).toEqual(["ask-send", "ask-trash"]);
    expect(m.screen("desk").get()!.scene.panes[0]!.widget).toBe("ask-send");
    expect(heard).toEqual(["ask-arrived"]);
  });

  test("the first answer counts: the phone's", async () => {
    const m = mock({ fixture: "ask" });
    expect(await m.answer("ask-send", "yes")).toEqual({ counted: true });
    expect(m.asks.get()[0]!.answered).toEqual({ value: "yes", by: "phone" });
    // A second answer finds it settled.
    expect(await m.answer("ask-send", "no")).toMatchObject({ counted: false, value: "yes" });
    await tick(SETTLE_MS + 20);
    expect(m.asks.get()).toEqual([]);
    expect(m.shrimps.get()[0]!.asks).toBe(false);
  });

  test("the first answer counts: the shrimp's, while the phone's is on its way", async () => {
    const m = mock({ fixture: "ask", latencyMs: 10 });
    const answering = m.answer("ask-send", "no");
    m.shrimpAnswers("ask-send");
    expect(await answering).toEqual({ counted: false, by: "Desk", value: "yes", label: "Yes" });
  });

  test("an answer to an ask that has gone says so in words", async () => {
    const m = mock();
    const e = await m.answer("nope", "yes").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HubError);
    expect((e as HubError).fix).toContain("gone");
  });

  test("pairing by code: a wrong code, then the new code pairs", async () => {
    const m = mock({ fixture: "first-run" });
    const session = await m.pair();
    expect(await session.submit({ kind: "code", code: "111111" })).toEqual({
      ok: false,
      reason: "wrong-code",
      triesLeft: 2,
    });
    // The old code is no good any more: the shrimp shows a new one.
    expect(await session.submit({ kind: "code", code: FIRST_CODE })).toMatchObject({
      reason: "wrong-code",
      triesLeft: 1,
    });
    expect(await session.submit({ kind: "code", code: FIRST_CODE })).toEqual({
      ok: false,
      reason: "paused",
    });
    const again = await m.pair();
    expect(await again.submit({ kind: "code", code: "999999" })).toMatchObject({ triesLeft: 2 });
    const ok = await again.submit({ kind: "code", code: NEXT_CODE });
    expect(ok).toMatchObject({ ok: true, shrimp: { name: "Shrimp" } });
    expect(m.shrimps.get()).toHaveLength(1);
    await m.handOver(m.shrimps.get()[0]!.id);
  });

  test("pairing by QR code: any shrimp's address", async () => {
    const m = mock();
    const session = await m.pair();
    const address = parsePairingAddress(pairingAddress(new Uint8Array(32), new Uint8Array(16)))!;
    expect(await session.submit({ kind: "qr", address })).toMatchObject({ ok: true });
    expect(m.shrimps.get().map((s) => s.name)).toEqual(["Desk", "Shrimp 2"]);
  });

  test("signing in adds a connection with the safe defaults; a sign-in runs out and is redone", async () => {
    const m = mock();
    const start = await m.signIn("mail");
    expect(start.site).toBe("mail.example.com");
    expect(await start.finished).toEqual({ ok: true });
    const mail = m.connections.get().find((c) => c.id === "mail")!;
    expect(mail.state).toBe("connected");
    expect(mail.tools.filter((t) => t.mode === "asks").map((t) => t.title)).toEqual([
      "Send mail",
      "Archive or move",
      "Delete mail",
    ]);
    await m.setApproval("mail", "archive", "runs");
    m.signOut("mail");
    expect(m.connections.get().find((c) => c.id === "mail")!.state).toBe("signed-out");
    await (
      await m.signIn("mail")
    ).finished;
    const back = m.connections.get().find((c) => c.id === "mail")!;
    expect(back.state).toBe("connected");
    expect(back.tools.find((t) => t.id === "archive")!.mode).toBe("runs");
  });

  test("the agent's loosening is an ask; a Yes lets the tool run, a No leaves it asking", async () => {
    const m = mock({ fixture: "busy" });
    const archive = () => m.connections.get()[0]!.tools.find((t) => t.id === "archive")!;
    expect(archive()).toMatchObject({ mode: "asks", request: "ask-archive" });
    await m.answer("ask-archive", "no");
    expect(archive()).toMatchObject({ mode: "asks", request: undefined });
    const m2 = mock({ fixture: "busy" });
    await m2.answer("ask-archive", "yes");
    expect(m2.connections.get()[0]!.tools.find((t) => t.id === "archive")!.mode).toBe("runs");
  });

  test("loosening on the phone applies at once and answers the agent's same request", async () => {
    const m = mock({ fixture: "busy" });
    await m.setApproval("mail", "archive", "runs");
    expect(m.connections.get()[0]!.tools.find((t) => t.id === "archive")!.mode).toBe("runs");
    expect(m.asks.get().find((a) => a.id === "ask-archive")!.answered).toMatchObject({
      by: "phone",
    });
    // The undo is the same call with the mode before.
    await m.setApproval("mail", "archive", "asks");
    expect(m.connections.get()[0]!.tools.find((t) => t.id === "archive")!.mode).toBe("asks");
  });

  test("apps, roles and forgetting a shrimp", async () => {
    const m = mock({ fixture: "two" });
    await m.setAppOn("pomodoro", true);
    expect(m.apps.get().find((a) => a.id === "pomodoro")!.on).toBe(true);
    await m.setRole("assistant", "Claude Code", "Opus");
    expect(m.settings.get().roles[0]!.model).toBe("Opus");
    await expect(m.setRole("assistant", "Claude Code", "GPT")).rejects.toBeInstanceOf(HubError);
    await m.forgetShrimp("sim");
    expect(m.shrimps.get().map((s) => s.id)).toEqual(["desk"]);
  });
});
