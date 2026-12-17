import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUDIO_RATE, encodeAudioFrame, pcm16Bytes, SAY_MAX, type Talk } from "@openshrimp/protocol";
import { FakeBrain, type FakeTurn } from "../brain/fake.ts";
import { readBrainLog } from "../brain/log.ts";
import { serve } from "../server.ts";
import { BUBBLES, SPOKEN_MAX } from "../talk.ts";
import { FakeDevice, hello, ManualClock } from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import { FakeSpeech } from "./fake.ts";
import { MAX_UTTERANCE_MS } from "./intake.ts";

// #323: a spoken sentence is never refused for its length within the recording limit, and
// whenever one is refused or lost after the recording, the device that heard it is told and
// leaves the thinking dots. The device is one of today's firmware: a plain hello, nothing new
// announced; what it is told is the `talk` it already draws (an error bubble, or the truth).

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function until(what: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

/** `ms` of a tone: speech, to the fake recogniser. */
const tone = (ms: number) =>
  Int16Array.from({ length: (ms / 1000) * AUDIO_RATE }, (_, i) =>
    Math.round(8000 * Math.sin((2 * Math.PI * 300 * i) / AUDIO_RATE)),
  );

/** A sentence of `n` characters, words of five letters. */
const words = (n: number) => "word ".repeat(Math.ceil(n / 5)).slice(0, n - 1) + "x";

async function start(
  opts: {
    speech?: FakeSpeech;
    brain?: FakeTurn[] | ((text: string, n: number) => FakeTurn) | null;
  } = {},
) {
  const config = mkdtempSync(join(tmpdir(), "osh-lost-config-"));
  const data = mkdtempSync(join(tmpdir(), "osh-lost-data-"));
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  if (opts.brain !== null)
    writeFileSync(
      join(config, "brain.json"),
      JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
    );
  const clock = new ManualClock(Date.now());
  const lines: string[] = [];
  const got: { brain: FakeBrain | null } = { brain: null };
  const script = opts.brain ?? (() => [{ text: "ok" }]);
  const speech = opts.speech ?? new FakeSpeech();
  const serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(config),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: data,
    clock,
    builtins: false,
    makeBrain: () => (got.brain = new FakeBrain(script, { now: clock.now })),
    speech,
  });
  cleanups.push(() => serving.stop());
  await serving.ready;
  const device = new FakeDevice(serving.hub);
  device.send(hello({ device: "desk", audio: true }));
  return {
    serving,
    data,
    clock,
    lines,
    device,
    speech,
    sent: () => got.brain?.sent ?? [],
    talk: (): Talk => serving.hub.talkState(),
    /** What the device was told since the press. */
    told: () => device.of("talk"),
    /** Listen, stream `ms` of speech, press send: as a board does. */
    speak(ms = 2000) {
      device.send({ t: "event", kind: "listen-start", format: "pcm16", rate: 16000 });
      const s = tone(ms);
      for (let seq = 0, i = 0; i < s.length; seq++, i += 320)
        device.sendBinary(encodeAudioFrame(seq, pcm16Bytes(s.subarray(i, i + 320))));
      device.send({ t: "event", kind: "listen-end" });
      device.take();
    },
  };
}

describe("voice #323: a long spoken sentence is taken whole", () => {
  test("a spoken sentence longer than a typed one may be reaches the brain whole, and the log keeps it whole", async () => {
    // 30 s of the fastest speech (25 characters a second): past SAY_MAX, within SPOKEN_MAX.
    const long = words(750);
    expect(long.length).toBeGreaterThan(SAY_MAX);
    const env = await start({ speech: new FakeSpeech({ text: long }) });
    env.speak();
    await until(() => env.sent().length === 1);
    expect(env.sent()[0]!.split("\n")[0]).toBe(long);
    expect(env.lines.some((l) => l.includes("was refused"))).toBe(false);
    const said = readBrainLog(join(env.data, "brain")).find((e) => e.kind === "say");
    expect(said).toMatchObject({ kind: "say", text: long, source: "voice" });
  });

  test("the spoken bound has room for the recording limit, and for 120 s later", () => {
    // 25 characters a second is the fastest the spike measured (readers: 14–20).
    expect((MAX_UTTERANCE_MS / 1000) * 25).toBeLessThanOrEqual(SPOKEN_MAX);
    expect(120 * 25).toBeLessThanOrEqual(SPOKEN_MAX);
    expect(SPOKEN_MAX).toBeGreaterThan(SAY_MAX);
  });

  test("a typed sentence keeps the typed limit (refused as too long, the shrimp not touched)", async () => {
    const env = await start();
    const r = await env.serving.talk.say("a".repeat(SAY_MAX + 1), "the CLI");
    expect(r).toMatchObject({ ok: false, status: 400, code: "long" });
    expect(env.talk().state).toBe("idle");
    const ok = await env.serving.talk.say(words(SAY_MAX), "the CLI");
    expect(ok.ok).toBe(true);
  });
});

describe("voice #323: a sentence refused or lost after the recording is said on the device", () => {
  test("too long even for speech: the error bubble, not the dots; nothing goes to the brain", async () => {
    const env = await start({ speech: new FakeSpeech({ text: words(SPOKEN_MAX + 1) }) });
    env.speak();
    await until(() => env.talk().state === "error");
    expect(env.talk()).toMatchObject({ state: "error", text: BUBBLES.tooLong });
    expect(env.told().at(-1)).toMatchObject({ state: "error", text: BUBBLES.tooLong });
    expect(env.sent()).toHaveLength(0);
    expect(env.lines.find((l) => l.includes("was refused"))).toContain(
      `a spoken sentence is at most ${SPOKEN_MAX} characters (this one has ${SPOKEN_MAX + 1})`,
    );
    // The error goes by itself: the overlay closes.
    env.clock.advance(60_000);
    expect(env.talk().state).toBe("idle");
  });

  test("speech to text failed: the error bubble on the device", async () => {
    const env = await start({ speech: new FakeSpeech({ fail: () => true }) });
    env.speak();
    await until(() => env.talk().state === "error");
    expect(env.told().at(-1)).toMatchObject({ state: "error", text: BUBBLES.voiceFailed });
    expect(env.sent()).toHaveLength(0);
  });

  test('no words in it: "I didn\'t catch that." and it listens once more; a second miss closes', async () => {
    const env = await start({ speech: new FakeSpeech({ text: "" }) });
    env.speak();
    await until(() => env.talk().state === "reply");
    expect(env.told().at(-1)).toMatchObject({ state: "reply", text: BUBBLES.missed, awaits: true });
    env.speak();
    await until(() => env.talk().state === "idle");
    expect(env.told().at(-1)).toMatchObject({ state: "idle" });
  });

  test("the assistant is off: its error bubble on the device", async () => {
    const env = await start({ brain: null });
    env.speak();
    await until(() => env.talk().state === "error");
    expect(env.told().at(-1)).toMatchObject({ state: "error", text: BUBBLES.noBrain });
  });

  test("busy: a sentence from the API took the shrimp while the voice was heard; the device is told, then sees that turn", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const env = await start({
      speech: new FakeSpeech({ load: () => held }),
      brain: (text) =>
        text.startsWith("typed") ? [{ wait: 60_000 }, { text: "done" }] : [{ text: "ok" }],
    });
    env.speak();
    expect(env.talk().state).toBe("thinking");
    const r = await env.serving.talk.say("typed meanwhile", "the CLI");
    expect(r.ok).toBe(true);
    env.device.take();
    release();
    await until(() => env.told().some((t) => t.state === "error"));
    expect(env.told().find((t) => t.state === "error")).toMatchObject({
      state: "error",
      text: BUBBLES.notNow,
      mine: false,
    });
    expect(env.sent().map((s) => s.split("\n")[0])).toEqual(["typed meanwhile"]);
    // After the note, the device sees the truth again: the shrimp thinks on the typed sentence.
    env.device.take();
    env.clock.advance(10_000);
    expect(env.told().at(-1)).toMatchObject({ state: "thinking" });
  });

  test("busy, and speech to text failed: the device is told alone, the other turn's dots stay", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const env = await start({
      speech: new FakeSpeech({ load: () => held, fail: () => true }),
      brain: () => [{ wait: 60_000 }, { text: "done" }],
    });
    env.speak();
    await env.serving.talk.say("typed meanwhile", "the CLI");
    env.device.take();
    release();
    await until(() => env.told().some((t) => t.state === "error"));
    expect(env.told().find((t) => t.state === "error")).toMatchObject({
      text: BUBBLES.voiceFailed,
      mine: false,
    });
    expect(env.talk().state).toBe("thinking");
  });

  test("cut at the cap and too long: still said, never the dots on and on", async () => {
    const env = await start({ speech: new FakeSpeech({ text: words(SPOKEN_MAX + 1) }) });
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16", rate: 16000 });
    const s = tone(MAX_UTTERANCE_MS + 1000);
    for (let seq = 0, i = 0; i < s.length; seq++, i += 320)
      env.device.sendBinary(encodeAudioFrame(seq, pcm16Bytes(s.subarray(i, i + 320))));
    expect(env.device.of("stop")).toEqual([{ t: "stop", reason: "cap" }]);
    await until(() => env.talk().state === "error");
    expect(env.told().at(-1)).toMatchObject({ state: "error", text: BUBBLES.tooLong });
  });
});

describe("voice #323: a lost sentence never takes over what another device shows", () => {
  /**
   * The review's scene: A presses send and its words are still being heard; a sentence from the
   * API gets the "no brain" error (nobody's); B starts to listen; then A's words come.
   */
  async function scene(speech: FakeSpeech, held: { release: () => void }) {
    const env = await start({ speech, brain: null });
    env.speak();
    expect(env.talk().state).toBe("thinking");
    const r = await env.serving.talk.say("typed meanwhile", "the CLI");
    expect(r).toMatchObject({ ok: false, code: "off" });
    expect(env.talk().state).toBe("error");
    const b = new FakeDevice(env.serving.hub);
    b.send(hello({ device: "side", audio: true }));
    b.send({ t: "event", kind: "listen-start", format: "pcm16", rate: 16000 });
    expect(env.talk().state).toBe("listening");
    b.take();
    env.device.take();
    held.release();
    return { env, b };
  }

  for (const [what, speech, text] of [
    [
      "too long",
      (load: () => Promise<void>) => new FakeSpeech({ load, text: words(SPOKEN_MAX + 1) }),
      BUBBLES.tooLong,
    ],
    [
      "speech to text failed",
      (load: () => Promise<void>) => new FakeSpeech({ load, fail: () => true }),
      BUBBLES.voiceFailed,
    ],
  ] as const)
    test(`${what}: B keeps listening; A alone is told`, async () => {
      const held = { release: () => {} };
      const gate = new Promise<void>((r) => (held.release = r));
      const { env, b } = await scene(
        speech(() => gate),
        held,
      );
      await until(() => env.told().some((t) => t.state === "error"));
      expect(env.told().find((t) => t.state === "error")).toMatchObject({ text, mine: false });
      expect(env.talk().state).toBe("listening");
      expect(b.of("talk").filter((t) => t.state !== "listening")).toEqual([]);
    });

  test("on an idle screen a lost sentence shows nothing", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const env = await start({ speech: new FakeSpeech({ load: () => gate, fail: () => true }) });
    env.speak();
    env.serving.talk.quiet("a test", "closed by hand");
    expect(env.talk().state).toBe("idle");
    env.device.take();
    release();
    await until(() => env.lines.some((l) => l.includes("speech to text failed")));
    await Bun.sleep(20);
    expect(env.told()).toEqual([]);
    expect(env.talk().state).toBe("idle");
  });

  test("a dismiss by the API (openshrimp say --dismiss) drops the words still being heard: no error, no turn after it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const env = await start({ speech: new FakeSpeech({ load: () => gate }) });
    env.speak();
    expect(env.talk().state).toBe("thinking");
    const key = readFileSync(join(env.data, "brain", "say.key"), "utf8").trim();
    const res = await fetch(`${env.serving.url}/api/say/dismiss`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
    });
    expect(res.status).toBe(200);
    expect(env.talk().state).toBe("idle");
    env.device.take();
    release();
    await until(() => env.lines.some((l) => l.includes("ms to text")));
    await Bun.sleep(20);
    expect(env.sent()).toEqual([]);
    expect(env.told()).toEqual([]);
    expect(env.talk().state).toBe("idle");
  });
});
