import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUDIO_RATE, encodeAudioFrame, pcm16Bytes, type HubMessage } from "@openshrimp/protocol";
import { FakeBrain, type FakeTurn } from "./brain/fake.ts";
import { DeviceStore } from "./devices.ts";
import { loadLinkKey } from "./link-key.ts";
import { serve, type ServeOptions, type Serving } from "./server.ts";
import { replyAwaitsMs } from "./talk.ts";
import { agentSpec, cpuSpec, deviceKey, ManualClock, SecureDevice } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";
import { FakeSpeech } from "./voice/fake.ts";
import { MAX_UTTERANCE_MS } from "./voice/intake.ts";

// The encrypted link under a listen (the first spoken playtest, bug 1: the board dropped the
// link three times in ten minutes while it streamed audio). A paired version 3 device on the LAN
// listener streams sealed audio at the board's rate (one 20 ms frame every 20 ms) while the hub
// sends everything it sends during a conversation: talk states, acks, widget defines, patches
// and scenes, `stop` at the cap, a dismiss, a cancelled turn, a reconnect. Every frame must open
// in order on both ends (Noise's nonces: one frame out of order or missing closes the link), and
// every listen after any of them must work.
//
// Real WebSockets and the WebAssembly link on both ends; the LAN listener binds 127.0.0.1.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const desk = deviceKey();
const DEBUG = { lines: [] as string[] };

/** 20 ms of a 300 Hz tone (speech, to the fake speech to text). */
const BLOCK = pcm16Bytes(
  Int16Array.from({ length: 320 }, (_, i) =>
    Math.round(8000 * Math.sin((2 * Math.PI * 300 * i) / AUDIO_RATE)),
  ),
);

interface Env {
  serving: Serving;
  lines: string[];
  hubKey: Uint8Array;
  lanUrl: string;
  brain: () => FakeBrain | null;
  /** What the fake speech to text hears next. */
  hear: { text: string };
}

function start(opts: Partial<ServeOptions> = {}): Env {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-stress-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "brain.json"),
    JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
  );
  const devices = new DeviceStore(dir);
  devices.add("desk", desk.key);
  const lines: string[] = [];
  DEBUG.lines = lines;
  const hear = { text: "hello" };
  let brain: FakeBrain | null = null;
  // The brain's turns by what was said: `ask …` replies and awaits the answer; `slow …`
  // replies at once, shows a widget, and works on (a turn to dismiss); anything else replies.
  const script = (text: string): FakeTurn => {
    if (text.startsWith("ask"))
      return [{ tool: "reply", input: { text: "Which one?", done: false } }];
    if (text.startsWith("slow"))
      return [
        { tool: "reply", input: { text: "On it.", done: true } },
        { tool: "show" },
        { wait: 1_500 },
        { tool: "show" },
      ];
    return [{ tool: "reply", input: { text: `Heard ${text.length}.`, done: true } }];
  };
  const serving: Serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(dir),
    devices,
    linkKey: loadLinkKey(dir),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: dir,
    lan: { hostname: "127.0.0.1", port: 0 },
    speech: new FakeSpeech({ text: () => hear.text }),
    makeBrain: () => {
      brain = new FakeBrain((text) => script(text), {
        call: async (tool, input) => {
          if (tool === "reply") {
            const i = input as { text: string; done: boolean };
            return serving.talk.reply(i.text, i.done);
          }
          const r = serving.hub.show(agentSpec());
          return r.ok ? {} : { isError: true };
        },
      });
      return brain;
    },
    ...opts,
  });
  cleanups.push(() => serving.stop());
  return {
    serving,
    lines,
    hubKey: serving.linkKey.public,
    lanUrl: serving.lanUrl!,
    brain: () => brain,
    hear,
  };
}

/** The sentences the brain got, without the context line after a spoken one. */
const said = (env: Env) => (env.brain()?.sent ?? []).map((s) => s.split("\n")[0]!);

async function connect(env: Env): Promise<SecureDevice> {
  const { device, verdict } = await SecureDevice.connect(env.lanUrl, env.hubKey, desk, {
    extra: { device: "desk", audio: true },
  });
  cleanups.push(() => device.close());
  expect(verdict).toMatchObject({ t: "welcome", v: 3 });
  return device;
}

/** The board's audio task: one sealed frame every `everyMs`, numbered from 0. */
function stream(d: SecureDevice, everyMs = 20) {
  let seq = 0;
  const t = setInterval(() => {
    if (!d.closed) d.sendFrame(d.link!.sealBinary(encodeAudioFrame(seq++, BLOCK)));
  }, everyMs);
  return {
    get sent() {
      return seq;
    },
    stop: () => {
      clearInterval(t);
      return seq;
    },
  };
}

/** `n` frames as fast as the socket takes them (the cap without waiting 30 s). */
async function burst(d: SecureDevice, from: number, n: number) {
  for (let i = 0; i < n; i++) {
    d.sendFrame(d.link!.sealBinary(encodeAudioFrame(from + i, BLOCK)));
    if (i % 25 === 0) await Bun.sleep(0);
  }
}

/** The hub busy on the screen meanwhile: widgets shown, changed and dismissed. */
function churn(env: Env, everyMs = 7) {
  let n = 0;
  const ids: string[] = [];
  const t = setInterval(() => {
    n++;
    if (n % 5 === 0 && ids.length) env.serving.hub.dismiss(ids.shift()!);
    else if (n % 2 === 0 && ids.length) env.serving.hub.show(cpuSpec(n), { id: ids.at(-1)! });
    else {
      const r = env.serving.hub.show(n % 3 ? cpuSpec(n) : agentSpec());
      if (r.ok) ids.push(r.id);
    }
  }, everyMs);
  return () => clearInterval(t);
}

let n = 100;
const event = (d: SecureDevice, e: Record<string, unknown>) =>
  d.send({ t: "event", n: n++, ...e } as never);

/** Nothing went wrong on the link: every frame opened, nobody closed, the hub logged no failure. */
function sound(env: Env, ...ds: SecureDevice[]) {
  for (const d of ds) expect(d.oddities).toEqual([]);
  expect(env.lines.filter((l) => /link closed|link refused|did not verify/.test(l))).toEqual([]);
}

const talks = (d: SecureDevice) =>
  d.messages.filter((m): m is Extract<HubMessage, { t: "talk" }> => m.t === "talk");

async function until(what: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting\n${DEBUG.lines.join("\n")}`);
    await Bun.sleep(5);
  }
}

describe("the encrypted link while the device streams audio (bug 1 of the first spoken playtest)", () => {
  test("every frame opens in order both ways while the hub sends scenes, defines and talk states", async () => {
    const env = start();
    const d = await connect(env);
    for (let round = 0; round < 3; round++) {
      env.hear.text = `round ${round}`;
      const before = d.messages.length;
      event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
      const s = stream(d);
      const stopChurn = churn(env);
      await Bun.sleep(600);
      stopChurn();
      const sent = s.stop();
      event(d, { kind: "listen-end" });
      await until(() =>
        d.messages
          .slice(before)
          .some((m) => m.t === "talk" && m.state === "reply" && m.text?.startsWith("Heard")),
      );
      // Every frame the device sealed reached the intake, in order, nothing missing.
      const heard = env.lines.filter((l) => l.includes("sent") && l.includes("chunks")).at(-1)!;
      expect(heard).toContain(`(${sent} chunks, pcm16)`);
      expect(heard).not.toContain("missing");
      // The next round's listen once the turn is over (a listen while it runs is refused).
      await until(() => !env.serving.talk.busy);
    }
    // The hub sent a great deal meanwhile, all of it opened.
    expect(d.messages.filter((m) => m.t === "define" || m.t === "patch").length).toBeGreaterThan(
      50,
    );
    expect(d.messages.filter((m) => m.t === "scene").length).toBeGreaterThan(20);
    sound(env, d);
    expect(d.closed).toBe(false);
    expect(env.serving.hub.connectedDevices()).toHaveLength(1);
  }, 15_000);

  test("the cap: stop, then the audio so far becomes text at once (no press); frames in flight and the late press are quiet", async () => {
    const env = start();
    const d = await connect(env);
    env.hear.text = "a long story";
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    const stopChurn = churn(env);
    const cap = MAX_UTTERANCE_MS / 20;
    await burst(d, 0, cap + 40);
    await until(() => d.messages.some((m) => m.t === "stop"));
    expect(d.messages.filter((m) => m.t === "stop")).toEqual([{ t: "stop", reason: "cap" }]);
    // Thinking, then the reply, with no listen-end.
    await until(() => talks(d).some((m) => m.state === "reply"));
    stopChurn();
    expect(talks(d).map((m) => m.state)).toEqual(["listening", "thinking", "reply"]);
    expect(said(env)).toEqual(["a long story"]);
    // The board's frames still in flight and the person's press come after: nothing happens.
    await burst(d, cap + 40, 10);
    event(d, { kind: "listen-end" });
    await Bun.sleep(100);
    expect(env.serving.hub.talkState().state).toBe("reply");
    expect(env.lines.some((l) => l.includes("no listen-start: dropped"))).toBe(false);
    expect(env.lines.some((l) => l.includes("nothing heard"))).toBe(false);
    expect(env.lines.some((l) => l.includes("cap: told to stop; what it heard so far"))).toBe(true);
    // The next listen works (once the turn is over: a listen while it runs is refused).
    await until(() => !env.serving.talk.busy);
    env.hear.text = "and then";
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    await burst(d, 0, 50);
    event(d, { kind: "listen-end" });
    await until(() => said(env).length === 2);
    expect(said(env)[1]).toBe("and then");
    sound(env, d);
    expect(d.closed).toBe(false);
  }, 15_000);

  test("a dismiss mid-stream, then at once the next listen; a dismissed turn, then at once the next listen", async () => {
    const env = start();
    const d = await connect(env);
    // 1. Dismissed while streaming (the top press): the frames still coming are dropped.
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    let s = stream(d);
    await Bun.sleep(200);
    event(d, { kind: "talk", answer: "dismiss" });
    await Bun.sleep(60);
    s.stop();
    // 2. At once a new listen: a turn that replies and works on (`slow`).
    env.hear.text = "slow clear the screen";
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    s = stream(d);
    const stopChurn = churn(env);
    await Bun.sleep(600);
    s.stop();
    event(d, { kind: "listen-end" });
    await until(() => talks(d).some((m) => m.state === "reply" && m.text === "On it."));
    // 3. The bubble closed while the brain's tools still run (10:23:27): it works on unseen.
    event(d, { kind: "talk", answer: "dismiss" });
    // 4. 140 ms later the next listen (10:23:34): it streams and is heard.
    env.hear.text = "what next";
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    s = stream(d);
    await Bun.sleep(600);
    stopChurn();
    s.stop();
    event(d, { kind: "listen-end" });
    await until(() => said(env).includes("what next"), 6000);
    expect(env.lines.some((l) => l.includes("the bubble closed by"))).toBe(true);
    // The sentence waited for the work before it (reply first, then the work), then went.
    expect(env.lines.some((l) => l.includes("waits for the turn before it to end"))).toBe(true);
    sound(env, d);
    expect(d.closed).toBe(false);
  }, 15_000);

  test("the device goes away mid-listen: the talk state goes idle, the hub logs how far it got; after the reconnect the next listen works", async () => {
    const env = start();
    const d = await connect(env);
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    const s = stream(d);
    await Bun.sleep(300);
    s.stop();
    await d.close();
    await until(() => env.serving.hub.connectedDevices().length === 0);
    expect(env.serving.hub.talkState().state).toBe("idle");
    const gone = env.lines.find((l) => l.includes("audio thrown away (the device went away"))!;
    expect(gone).toMatch(/\d+\.\d s in, \d+ chunks, the last \d+ ms before\)/);
    expect(env.lines.some((l) => /disconnected \(connection #\d+, close code \d+/.test(l))).toBe(
      true,
    );
    // Back: the next listen is heard.
    const d2 = await connect(env);
    env.hear.text = "again";
    event(d2, { kind: "listen-start", format: "pcm16", rate: 16000 });
    const s2 = stream(d2);
    await Bun.sleep(600);
    s2.stop();
    event(d2, { kind: "listen-end" });
    await until(() => said(env).includes("again"));
    sound(env, d2);
  }, 15_000);

  test("random interleavings: talk, screen, cap, dismiss and reconnects, the link holds", async () => {
    const env = start();
    let d = await connect(env);
    // A small seeded generator: the same schedule every run.
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 1;
    const stopChurn = churn(env, 5);
    const devices = [d];
    for (let i = 0; i < 14; i++) {
      const r = rand();
      env.hear.text = r < 0.3 ? `slow ${i}` : `sentence ${i}`;
      event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
      const s = stream(d, 20);
      await Bun.sleep(40 + Math.floor(rand() * 160));
      if (r < 0.15) {
        // Gone mid-listen, then back.
        s.stop();
        await d.close();
        d = await connect(env);
        devices.push(d);
        continue;
      }
      if (r < 0.3) {
        s.stop();
        event(d, { kind: "talk", answer: "dismiss" });
        continue;
      }
      s.stop();
      event(d, { kind: "listen-end" });
      // Sometimes dismiss the turn at once, sometimes let it answer.
      if (rand() < 0.4) {
        await Bun.sleep(Math.floor(rand() * 30));
        event(d, { kind: "talk", answer: "dismiss" });
      } else {
        await until(() => env.serving.hub.talkState().state !== "thinking", 3000).catch(() => {});
        if (env.serving.hub.talkState().state !== "idle")
          event(d, { kind: "talk", answer: "dismiss" });
      }
      await Bun.sleep(20);
    }
    stopChurn();
    sound(env, ...devices);
    expect(d.closed).toBe(false);
    // The last device is still the one connected; the closes were the test's own.
    expect(env.serving.hub.connectedDevices()).toHaveLength(1);
  }, 30_000);
});

describe("listening the hub opens after a reply that awaits (bug 2 of the first spoken playtest)", () => {
  test("the device that asked starts capture on the hub's `listening`: listen-start, audio, the press; the answer reaches the brain", async () => {
    const clock = new ManualClock(Date.now());
    const env = start({ clock });
    const d = await connect(env);
    env.hear.text = "ask me something";
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    await burst(d, 0, 50);
    event(d, { kind: "listen-end" });
    await until(() => talks(d).some((m) => m.state === "reply" && m.awaits === true));
    // The reply's timer starts when the hub has seen the brain's turn end (the fake brain is
    // ready a little earlier: the hub's turn loop takes the end event afterwards).
    await until(() => !env.serving.talk.busy);
    // The reply's time passes: the hub opens listening by itself.
    clock.advance(replyAwaitsMs("Which one?"));
    await until(() => talks(d).at(-1)?.state === "listening");
    const listening = talks(d).length;
    // The contract (protocol README, "Listening the hub opens"): the device that asked sends
    // listen-start with its format and streams; the press sends listen-end.
    env.hear.text = "the blue one";
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    await burst(d, 0, 50);
    await Bun.sleep(20);
    // The hub does not send `listening` again (the state is that already).
    expect(talks(d).length).toBe(listening);
    event(d, { kind: "listen-end" });
    await until(() => said(env).length === 2);
    expect(said(env)).toEqual(["ask me something", "the blue one"]);
    // The hub said `thinking` before it handed the sentence on; the device gets it over the
    // socket, which can be later than the in-process brain.
    await until(() =>
      talks(d)
        .slice(listening)
        .some((m) => m.state === "thinking"),
    );
    sound(env, d);
  }, 10_000);

  test("firmware that only shows the hub's `listening` sends listen-end alone: nothing heard, and the hub says no audio was recorded", async () => {
    const clock = new ManualClock(Date.now());
    const env = start({ clock });
    const d = await connect(env);
    env.hear.text = "ask me something";
    event(d, { kind: "listen-start", format: "pcm16", rate: 16000 });
    await burst(d, 0, 50);
    event(d, { kind: "listen-end" });
    await until(() => talks(d).some((m) => m.state === "reply" && m.awaits === true));
    // The reply's timer starts when the hub has seen the brain's turn end (the fake brain is
    // ready a little earlier: the hub's turn loop takes the end event afterwards).
    await until(() => !env.serving.talk.busy);
    clock.advance(replyAwaitsMs("Which one?"));
    await until(() => talks(d).at(-1)?.state === "listening");
    event(d, { kind: "listen-end" });
    await until(() => talks(d).at(-1)?.state === "idle");
    expect(
      env.lines.some((l) =>
        l.includes("sent listen-end without a listen-start: no audio was recorded"),
      ),
    ).toBe(true);
    expect(said(env)).toEqual(["ask me something"]);
  }, 10_000);
});
