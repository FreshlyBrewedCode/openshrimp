import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUBBLES,
  FakeBrain,
  FakeSpeech,
  MAX_UTTERANCE_MS,
  noteMs,
  replyAwaitsMs,
  serve,
  TokenStore,
  type Clock,
  type FakeTurn,
} from "@openshrimp/hub";
import { AUDIO_RATE, encodeAudioFrame, pcm16Bytes, type Talk } from "@openshrimp/protocol";
import { estimateMeasure as M } from "../render/measure.ts";
import {
  begin,
  createOverlay,
  hubTalk,
  poll,
  press,
  SECOND_PRESS_MS,
  SILENCE_MS,
  stop,
  welcome,
  type OverlayEvent,
  type OverlayState,
} from "../sim/overlay.ts";
import { DeviceClient, type Socket } from "./client.ts";

/**
 * Both halves of the first spoken playtest's fixes together: the real hub (its talk flow and
 * voice intake) and the device's side as the simulator runs it (`DeviceClient` for the link,
 * `sim/overlay.ts`, which mirrors `shrimp_core::overlay`, for what the device does with the
 * hub's talk state), glued as `HubSimulator.tsx` glues them. The protocol README's "Listening
 * the hub opens" and "The cap" are the contract.
 */

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** A clock the test moves (the reply's time before the hub listens by itself). */
class TestClock implements Clock {
  private timers: { at: number; fn: () => void }[] = [];
  constructor(public t = Date.now()) {}
  now = () => this.t;
  later = (ms: number, fn: () => void) => {
    const timer = { at: this.t + ms, fn };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((x) => x !== timer);
    };
  };
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const next = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
}

/** 20 ms of a 300 Hz tone: speech to the fake speech to text. */
const BLOCK = pcm16Bytes(
  Int16Array.from({ length: 320 }, (_, i) =>
    Math.round(8000 * Math.sin((2 * Math.PI * 300 * i) / AUDIO_RATE)),
  ),
);

async function until(what: string, pred: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

function start() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-lab-talk-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "brain.json"),
    JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
  );
  const clock = new TestClock();
  const hear = { text: "" };
  let brain: FakeBrain | null = null;
  // `ask …` replies and awaits the answer; `work …` replies first (done), works on and then
  // asks; anything else replies and ends.
  const script = (text: string): FakeTurn =>
    text.startsWith("ask")
      ? [{ tool: "reply", input: { text: "Which one?", done: false } }]
      : text.startsWith("work")
        ? [
            { tool: "reply", input: { text: "On it.", done: true } },
            { wait: 150 },
            { tool: "reply", input: { text: "Which list?", done: false } },
          ]
        : [{ tool: "reply", input: { text: `Heard: ${text.split("\n")[0]}.`, done: true } }];
  const serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(dir),
    log: () => {},
    version: "test",
    clock,
    dataDir: join(dir, "data"),
    builtins: false,
    speech: new FakeSpeech({ text: () => hear.text }),
    makeBrain: () => {
      brain = new FakeBrain((text) => script(text), {
        call: async (tool, input) => {
          if (tool !== "reply") return {};
          const i = input as { text: string; done: boolean };
          return serving.talk.reply(i.text, i.done);
        },
      });
      return brain;
    },
  });
  cleanups.push(() => serving.stop());

  /** A device: the simulator's client and overlay, glued as `HubSimulator.tsx` glues them. */
  const makeDevice = () => {
    const sockets: WebSocket[] = [];
    const client = new DeviceClient({
      url: `ws://127.0.0.1:${serving.port}/device`,
      open: (url) => {
        const s = new WebSocket(url);
        sockets.push(s);
        return s as unknown as Socket;
      },
      backoff: [20],
    });
    client.start();
    cleanups.push(() => client.stop());

    // The device: the overlay follows the hub's talk state as the simulator's page does, and
    // what it says goes to the hub. A `listen-start` it makes by itself streams like the board.
    const device = {
      o: createOverlay() as OverlayState,
      /** Every event the overlay made, in order. */
      said: [] as OverlayEvent[],
      /** Talk states the hub sent, in order. */
      seen: [] as Talk["state"][],
      stream: false,
    };
    let n = 9000;
    const raw = (e: Record<string, unknown>) =>
      sockets.at(-1)!.send(JSON.stringify({ t: "event", n: n++, ...e }));
    const listenStart = () => raw({ kind: "listen-start", format: "pcm16", rate: AUDIO_RATE });
    const toHub = (e: OverlayEvent | null) => {
      if (!e) return;
      device.said.push(e);
      if (e.kind === "listen-start") return listenStart();
      if (e.kind === "listen-end") return raw({ kind: "listen-end" });
      client.answerTalk(e.answer, e.approval, e.rev, "why" in e ? e.why : undefined);
    };
    let last = JSON.stringify(client.getState().talk);
    let stopped = client.getState().stopped;
    client.subscribe(() => {
      const s = client.getState();
      // The hub's `stop`: a listen ends at once (`HubSimulator.tsx` glues the same).
      if (s.stopped !== stopped) {
        stopped = s.stopped;
        if (stopped) device.o = stop(device.o, stopped.reason, clock.now(), M);
      }
      const t = s.talk;
      if (JSON.stringify(t) === last) return;
      last = JSON.stringify(t);
      // `welcome` carries the talk state as it is (#100): the truth, never a listen.
      if (s.talkVia === "welcome") {
        device.o = welcome(device.o, s.named ? t : null, clock.now(), M);
        return;
      }
      device.seen.push(t.state);
      const [o, e] = hubTalk(device.o, t, clock.now(), M);
      device.o = o;
      toHub(e);
    });
    const act = (f: (o: OverlayState) => [OverlayState, OverlayEvent | null]) => {
      const [o, e] = f(device.o);
      device.o = o;
      toHub(e);
    };
    /** `count` frames of speech, as fast as the socket takes them. */
    const frames = async (from: number, count: number) => {
      for (let i = 0; i < count; i++) {
        sockets.at(-1)!.send(encodeAudioFrame(from + i, BLOCK) as Uint8Array<ArrayBuffer>);
        if (i % 25 === 0) await Bun.sleep(0);
      }
    };
    return { client, device, act, frames };
  };
  const first = makeDevice();
  return {
    serving,
    clock,
    hear,
    brain: () => brain!,
    ...first,
    /** A second device on the same hub. */
    another: makeDevice,
  };
}

/** What the brain got, without the hub's context line after a spoken sentence. */
const spoken = (sent: string[]) => sent.map((s) => s.split("\n")[0]);

describe("the device and the hub together: the first spoken playtest's listens", () => {
  test("after a reply that awaits, the device that asked listens by itself and the answer reaches the brain", async () => {
    const { serving, client, clock, hear, brain, device, act, frames } = start();
    await until("connected", () => client.getState().link === "connected");
    // The double press, speech, the middle press.
    hear.text = "ask me something";
    act((o) => begin(o, clock.now()));
    await frames(0, 50);
    act((o) => press(o, "middle", clock.now() + SECOND_PRESS_MS));
    await until("the reply that awaits", () => device.o.talk.state === "reply");
    expect(device.o.talk.awaits).toBe(true);
    // The hub arms the reply's timer once it has seen the turn end (after the fake brain is ready).
    await until("the brain's turn ended", () => !serving.talk.busy);
    // The reply's time passes: the hub turns to listening, and the device starts the listen.
    clock.advance(replyAwaitsMs("Which one?"));
    await until("listening", () => device.o.talk.state === "listening");
    expect(device.said.map((e) => e.kind)).toEqual(["listen-start", "listen-end", "listen-start"]);
    // The hub took it without saying listening again.
    await Bun.sleep(30);
    expect(device.seen.filter((s) => s === "listening")).toHaveLength(2);
    hear.text = "the blue one";
    await frames(0, 50);
    act((o) => press(o, "middle", clock.now() + SECOND_PRESS_MS));
    await until("the second sentence", () => brain().sent.length === 2);
    expect(spoken(brain().sent)).toEqual(["ask me something", "the blue one"]);
    await until("the last reply", () => device.o.talk.text === "Heard: the blue one.");
  }, 10_000);

  test("a reply first, its bubble closed, then a question from the same turn: the device that asked listens", async () => {
    const { serving, client, clock, hear, brain, device, act, frames } = start();
    await until("connected", () => client.getState().link === "connected");
    hear.text = "work on the list";
    act((o) => begin(o, clock.now()));
    await frames(0, 50);
    act((o) => press(o, "middle", clock.now() + SECOND_PRESS_MS));
    await until("the first reply", () => device.o.talk.text === "On it.");
    // Left closes the bubble (the device says dismiss); the hub lets the turn work on.
    act((o) => press(o, "top", clock.now()));
    await until("the question", () => device.o.talk.text === "Which list?");
    expect(device.said.map((e) => e.kind)).toEqual(["listen-start", "listen-end", "talk"]);
    // The hub arms the reply's timer once it has seen the turn end (after the fake brain is ready).
    await until("the brain's turn ended", () => !serving.talk.busy);
    clock.advance(replyAwaitsMs("Which list?"));
    await until("listening", () => device.o.talk.state === "listening");
    expect(device.said.at(-1)).toEqual({ kind: "listen-start" });
    hear.text = "the shopping list";
    await frames(0, 50);
    act((o) => press(o, "middle", clock.now() + SECOND_PRESS_MS));
    await until("the answer", () => brain().sent.length === 2);
    expect(spoken(brain().sent)).toEqual(["work on the list", "the shopping list"]);
  }, 10_000);

  test("the cap: the device shows the dots at once, sends nothing, runs no silence timer; the hub hears the 30 s", async () => {
    const { serving, client, clock, hear, brain, device, act, frames } = start();
    await until("connected", () => client.getState().link === "connected");
    hear.text = "a long story";
    act((o) => begin(o, clock.now()));
    await frames(0, MAX_UTTERANCE_MS / 20 + 40);
    await until("the reply", () => device.o.talk.state === "reply", 5000);
    // The `stop` turned the overlay to thinking before the hub's own thinking came.
    expect(device.seen).toEqual(["listening", "thinking", "reply"]);
    expect(client.getState().talk.state).toBe("reply");
    // Nothing but the listen's start went out: no listen-end, no dismiss.
    expect(device.said.map((e) => e.kind)).toEqual(["listen-start"]);
    expect(spoken(brain().sent)).toEqual(["a long story"]);
    // No silence timer runs after it (the reply's own clock only says it was shown).
    const late = poll(device.o, clock.now() + SILENCE_MS * 2)[1];
    expect(late === null || (late.kind === "talk" && late.answer === "shown")).toBe(true);
    // The next listen works, once the turn is over (a listen while it runs is refused as busy).
    await until("the brain's turn ended", () => !serving.talk.busy);
    hear.text = "and then";
    act((o) => begin(o, clock.now()));
    await frames(0, 50);
    act((o) => press(o, "middle", clock.now() + SECOND_PRESS_MS));
    await until("the second sentence", () => brain().sent.length === 2);
    expect(spoken(brain().sent)[1]).toBe("and then");
  }, 15_000);
});

describe("two devices on one hub: whose exchange it is (#100)", () => {
  test("the other device's double press over an awaiting reply shows the dots, then the calm bubble, never a dismiss; only the owner listens again", async () => {
    const { client, clock, hear, brain, device, act, frames, another } = start();
    const other = another();
    await until(
      "connected",
      () => client.getState().link === "connected" && other.client.getState().link === "connected",
    );
    hear.text = "ask me something";
    act((o) => begin(o, clock.now()));
    await frames(0, 50);
    act((o) => press(o, "middle", clock.now() + SECOND_PRESS_MS));
    await until(
      "the reply that awaits, on both",
      () => device.o.talk.state === "reply" && other.device.o.talk.state === "reply",
    );
    expect(device.o.mine).toBe(true);
    expect(other.device.o.mine).toBe(false);
    // The other device double-presses meanwhile: refused (stop busy, then the calm bubble).
    other.act((o) => begin(o, clock.now()));
    await until("the calm bubble", () => other.device.o.talk.text === BUBBLES.elsewhere);
    expect(other.client.getState().stopped?.reason).toBe("busy");
    clock.advance(noteMs(BUBBLES.elsewhere));
    await until("the reply again", () => other.device.o.talk.state === "reply");
    // The reply's time: the hub listens; only the owner's microphone opens.
    clock.advance(replyAwaitsMs("Which one?"));
    await until(
      "listening on both",
      () => device.o.talk.state === "listening" && other.device.o.talk.state === "listening",
    );
    expect(device.said.at(-1)).toEqual({ kind: "listen-start" });
    expect(other.device.said).toEqual([{ kind: "listen-start" }]);
    expect(poll(other.device.o, clock.now() + 2 * SILENCE_MS)[1]).toBeNull();
    hear.text = "the blue one";
    await frames(0, 50);
    act((o) => press(o, "middle", clock.now() + SECOND_PRESS_MS));
    await until("the answer", () => brain().sent.length === 2);
    expect(spoken(brain().sent)).toEqual(["ask me something", "the blue one"]);
  }, 15_000);
});
