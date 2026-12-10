import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUDIO_RATE,
  encodeAudioFrame,
  encodeImaAdpcm,
  pcm16Bytes,
  type AudioFormat,
  type Talk,
} from "@openshrimp/protocol";
import { FakeBrain } from "../brain/fake.ts";
import { readBrainLog } from "../brain/log.ts";
import { voiceCommand } from "../cli-voice.ts";
import { serve, type ServeOptions } from "../server.ts";
import { TALK_REFUSED } from "../hub.ts";
import { BUBBLES } from "../talk.ts";
import { FakeDevice, hello, ManualClock } from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import { FakeSpeech } from "./fake.ts";
import { DROP_START_MS, MAX_UTTERANCE_MS } from "./intake.ts";
import { UTTERANCE_TIMEOUT_MS } from "./voice.ts";
import { writeWav } from "./wav.ts";

// Voice end to end against the fake speech to text and the fake brain: a device's listen-start,
// its binary audio frames and listen-end through the hub (in memory, and over a real WebSocket
// with `openshrimp voice say`), into the talk flow.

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

/** `ms` of a 300 Hz tone (speech, to the fake) or of silence. */
const tone = (ms: number, amp = 8000) =>
  Int16Array.from({ length: (ms / 1000) * AUDIO_RATE }, (_, i) =>
    Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / AUDIO_RATE)),
  );
const silence = (ms: number) => new Int16Array((ms / 1000) * AUDIO_RATE);

/** The samples as 20 ms frames in `format`, sequence numbers from 0. */
function frames(samples: Int16Array, format: AudioFormat = "pcm16"): Uint8Array[] {
  const out: Uint8Array[] = [];
  const state = { predictor: 0, index: 0 };
  for (let seq = 0, i = 0; i < samples.length; seq++, i += 320) {
    const block = samples.subarray(i, i + 320);
    out.push(
      encodeAudioFrame(seq, format === "pcm16" ? pcm16Bytes(block) : encodeImaAdpcm(block, state)),
    );
  }
  return out;
}

async function start(opts: Partial<ServeOptions> & { speech?: FakeSpeech | null } = {}) {
  const config = mkdtempSync(join(tmpdir(), "osh-voice-config-"));
  const data = mkdtempSync(join(tmpdir(), "osh-voice-data-"));
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  writeFileSync(
    join(config, "brain.json"),
    JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
  );
  const clock = new ManualClock(Date.now());
  const lines: string[] = [];
  let brain: FakeBrain | null = null;
  const speech = opts.speech === undefined ? new FakeSpeech() : opts.speech;
  const serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(config),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: data,
    clock,
    builtins: false,
    makeBrain: () => {
      // Plain text: the talk flow shows it as the bubble (no MCP client needed here).
      brain = new FakeBrain((text) => [{ text: `You said: ${text}`.slice(0, 140) }], {
        now: clock.now,
      });
      return brain;
    },
    ...opts,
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
    speech: speech!,
    device,
    brain: () => brain,
    talk: (): Talk => serving.hub.talkState(),
    /** Listen, stream, send: as a board does after a double press. */
    speak(samples: Int16Array, format: AudioFormat = "pcm16", d: FakeDevice = device) {
      d.send({ t: "event", kind: "listen-start", format, rate: 16000 });
      for (const f of frames(samples, format)) d.sendBinary(f);
      d.send({ t: "event", kind: "listen-end" });
    },
  };
}

describe("voice: a sentence from a device's audio", () => {
  test("listen-start listens and warms speech to text; listen-end turns the audio into a sentence (source voice)", async () => {
    const env = await start();
    env.device.send({ t: "event", n: 1, kind: "listen-start", format: "pcm16", rate: 16000 });
    expect(env.talk().state).toBe("listening");
    expect(env.speech.warms).toBe(1);
    for (const f of frames(tone(2000))) env.device.sendBinary(f);
    env.device.send({ t: "event", n: 2, kind: "listen-end" });
    expect(env.talk().state).toBe("thinking");
    await until(() => env.talk().state === "reply");
    expect(env.brain()!.sent).toEqual(["remind me to call the dentist at three"]);
    expect(env.talk().text).toBe("You said: remind me to call the dentist at three");
    // The start-up click is dropped: 2 s in, 1.9 s heard.
    expect(env.speech.calls[0]!.length).toBe(((2000 - DROP_START_MS) / 1000) * AUDIO_RATE);
    // The brain log has the transcript like a typed sentence, marked as voice; never the audio.
    const said = readBrainLog(join(env.data, "brain")).find((e) => e.kind === "say");
    expect(said).toMatchObject({ kind: "say", from: "device desk (unsigned)", source: "voice" });
    expect(env.lines.some((l) => l.includes("sent 1.9 s of audio (100 chunks, pcm16)"))).toBe(true);
    expect(env.device.of("ack").map((a) => a.n)).toEqual([1, 2]);
  });

  test("IMA ADPCM frames are heard the same way", async () => {
    const env = await start();
    env.speak(tone(1500), "ima-adpcm");
    await until(() => env.talk().state === "reply");
    expect(env.brain()!.sent).toHaveLength(1);
    expect(env.speech.calls[0]!.length).toBe(((1500 - DROP_START_MS) / 1000) * AUDIO_RATE);
  });

  test("silence or noise sends no sentence: the overlay closes quietly", async () => {
    const env = await start();
    env.speak(silence(2000));
    await until(() => env.talk().state === "idle");
    expect(env.speech.calls).toHaveLength(1);
    expect(env.brain()?.sent ?? []).toEqual([]);
    expect(
      env.lines.some((l) => l.includes("nothing to send from device desk (unsigned) (no speech)")),
    ).toBe(true);
  });

  test("a press without audio (under 0.3 s) is no sentence, and speech to text is not asked", async () => {
    const env = await start();
    env.speak(tone(200));
    await until(() => env.talk().state === "idle");
    expect(env.speech.calls).toHaveLength(0);
  });

  test("a device without a microphone (listen-start without a format) is left to the typed sentence", async () => {
    const env = await start();
    env.device.send({ t: "event", kind: "listen-start" });
    // The overlay's typed stand-in (#118): the talk state listens, no model is warmed.
    expect(env.talk().state).toBe("listening");
    expect(env.speech.warms).toBe(0);
    env.device.send({ t: "event", kind: "listen-end" });
    expect(env.speech.calls).toHaveLength(0);
    expect(env.device.of("error")).toEqual([]);
    expect(env.device.of("stop")).toEqual([]);
    // Nothing typed: the overlay closes.
    expect(env.talk().state).toBe("idle");
    // With typed text, that text is the sentence.
    env.device.send({ t: "event", kind: "listen-start" });
    env.device.send({ t: "event", kind: "listen-end", text: "set a pasta timer" });
    await until(() => env.talk().state === "reply");
    expect(env.brain()!.sent).toEqual(["set a pasta timer"]);
    expect(env.speech.warms).toBe(0);
  });

  test("typed text on a listen-end after audio is the sentence; the audio counts for nothing", async () => {
    const env = await start();
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16", rate: 16000 });
    for (const f of frames(tone(1000))) env.device.sendBinary(f);
    env.device.send({ t: "event", kind: "listen-end", text: "what time is it" });
    await until(() => env.talk().state === "reply");
    expect(env.brain()!.sent).toEqual(["what time is it"]);
    expect(env.speech.calls).toHaveLength(0);
    expect(env.lines.some((l) => l.includes("audio thrown away (dismissed)"))).toBe(true);
  });

  test("frames are put back in order; a gap is counted, not fatal; a repeat is dropped", async () => {
    const env = await start({ speech: new FakeSpeech({ text: (s) => `${s.length}` }) });
    const f = frames(tone(1000));
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16" });
    const order = [0, 2, 1, 3, 3, 5, ...Array.from({ length: 44 }, (_, i) => i + 6)];
    for (const i of order) env.device.sendBinary(f[i]!);
    env.device.send({ t: "event", kind: "listen-end" });
    await until(() => env.talk().state === "reply");
    // 49 of 50 chunks (frame 4 lost), minus the 100 ms click.
    expect(env.brain()!.sent).toEqual([`${(49 * 320 - 1600).toString()}`]);
    expect(env.lines.some((l) => l.includes("1 missing, 1 repeated or late"))).toBe(true);
  });

  test("the left button (dismiss) throws the audio away, also while it is being heard", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const env = await start({ speech: new FakeSpeech({ load: () => held }) });
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16" });
    for (const f of frames(tone(500))) env.device.sendBinary(f);
    env.device.send({ t: "event", kind: "talk", answer: "dismiss" });
    expect(env.talk().state).toBe("idle");
    env.device.send({ t: "event", kind: "listen-end" });
    expect(env.speech.calls).toHaveLength(0);

    // Dismissed while the model still loads: the transcript that comes later counts for nothing.
    env.speak(tone(1000));
    expect(env.talk().state).toBe("thinking");
    env.device.send({ t: "event", kind: "talk", answer: "dismiss" });
    release();
    await Bun.sleep(20);
    expect(env.brain()?.sent ?? []).toEqual([]);
    expect(env.talk().state).toBe("idle");
  });

  test("the cap: past 30 s the device is told to stop; the press still sends the first 30 s", async () => {
    const env = await start({ speech: new FakeSpeech({ text: (s) => `${s.length}` }) });
    env.speak(tone(MAX_UTTERANCE_MS + 2000));
    expect(env.device.of("stop")).toEqual([{ t: "stop", reason: "cap" }]);
    await until(() => env.talk().state === "reply");
    expect(env.brain()!.sent).toEqual([`${(MAX_UTTERANCE_MS / 1000) * AUDIO_RATE}`]);
  });

  test("no listen-end in time: the audio is thrown away and the overlay closes", async () => {
    const env = await start();
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16" });
    for (const f of frames(tone(500))) env.device.sendBinary(f);
    env.clock.advance(UTTERANCE_TIMEOUT_MS);
    expect(env.talk().state).toBe("idle");
    env.device.send({ t: "event", kind: "listen-end" });
    expect(env.speech.calls).toHaveLength(0);
  });

  test("the device goes away while listening: the audio is lost, the overlay closes", async () => {
    const env = await start();
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16" });
    env.device.handle.closed();
    expect(env.talk().state).toBe("idle");
  });

  test("while the shrimp is still on the last sentence, listening is refused (stop busy)", async () => {
    const env = await start();
    env.serving.talk.say("a slow one", "the CLI");
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16" });
    expect(env.device.of("stop")).toEqual([{ t: "stop", reason: "busy" }]);
  });

  test("audio without a listen-start is dropped (logged once)", async () => {
    const env = await start();
    for (const f of frames(tone(200))) env.device.sendBinary(f);
    expect(env.lines.filter((l) => l.includes("audio with no listen-start"))).toHaveLength(1);
    expect(env.speech.calls).toHaveLength(0);
  });

  test("a malformed binary frame is an error; one before hello closes the connection", async () => {
    const env = await start();
    env.device.sendBinary(new Uint8Array([0x07, 0, 0, 0, 0, 1, 2]));
    expect(env.device.of("error").at(-1)).toMatchObject({ code: "invalid" });
    const early = new FakeDevice(env.serving.hub);
    early.sendBinary(encodeAudioFrame(0, new Uint8Array(4)));
    expect(early.closed).not.toBeNull();
  });
});

describe("voice: set up or not, and who may send audio", () => {
  test("without the model the device is told to stop and the shrimp says voice is not set up", async () => {
    const env = await start({ speech: null });
    env.speak(tone(1000));
    expect(env.device.of("stop")).toEqual([{ t: "stop", reason: "unavailable" }]);
    expect(env.talk()).toMatchObject({ state: "error", text: BUBBLES.voiceOff });
    expect(env.serving.voice.state()).toBe("not-set-up");
    // Everything else works: a typed sentence still reaches the brain.
    env.clock.advance(10_000);
    const r = await env.serving.talk.say("hello", "the CLI");
    expect(r.ok).toBe(true);
    const health = (await (await fetch(`${env.serving.url}/health`)).json()) as { voice: string };
    expect(health.voice).toBe("not-set-up");
  });

  test("speech to text failing shows a short error bubble", async () => {
    const env = await start({ speech: new FakeSpeech({ fail: () => true }) });
    env.speak(tone(1000));
    await until(() => env.talk().state === "error");
    expect(env.talk().text).toBe(BUBBLES.voiceFailed);
  });

  test("a device on the LAN or behind --allow-host may not send audio until the link is encrypted, unless --remote-talk", async () => {
    const env = await start({ lanAllowUnsigned: true });
    for (const link of [{ lan: true }, { proxied: true }]) {
      const d = new FakeDevice(env.serving.hub, link);
      d.send(hello({ device: "far", audio: true }));
      env.speak(tone(1000), "pcm16", d);
      expect(d.of("stop")).toEqual([{ t: "stop", reason: "refused" }]);
      expect(d.of("error").at(-1)!.message).toContain("--remote-talk");
      // The overlay on that device gets its calm bubble, as for a typed sentence.
      expect(d.of("talk").at(-1)).toEqual({ t: "talk", state: "error", text: TALK_REFUSED });
    }
    expect(env.speech.warms).toBe(0);
    expect(env.speech.calls).toHaveLength(0);
    expect(env.talk().state).toBe("idle");
    expect(env.lines.some((l) => l.includes("talk: refused a listen-start from device far"))).toBe(
      true,
    );
  });

  test("a refused board pressing again and again logs once per kind, not per press or frame", async () => {
    const env = await start({ lanAllowUnsigned: true });
    const d = new FakeDevice(env.serving.hub, { lan: true });
    d.send(hello({ device: "board", audio: true }));
    for (let i = 0; i < 5; i++) env.speak(tone(1000), "pcm16", d);
    expect(d.of("stop")).toHaveLength(5);
    expect(env.lines.filter((l) => l.includes("dropped audio from device board"))).toHaveLength(1);
    expect(
      env.lines.filter((l) => l.includes("talk: refused a listen-start from device board")),
    ).toHaveLength(1);
    expect(
      env.lines.filter((l) => l.includes("talk: refused a listen-end from device board")),
    ).toHaveLength(1);
    // The shared refusal log keeps room for a real refusal (it summarises past 20 a minute).
    expect(env.lines.some((l) => l.includes("more than 20 in a minute"))).toBe(false);
    expect(d.closed).toBeNull();
  });

  test("--remote-talk lets a LAN device send audio", async () => {
    const env = await start({ remoteTalk: true, lanAllowUnsigned: true });
    const d = new FakeDevice(env.serving.hub, { lan: true });
    d.send(hello({ device: "board", audio: true }));
    env.speak(tone(1000), "ima-adpcm", d);
    await until(() => env.talk().state === "reply");
    expect(env.brain()!.sent).toHaveLength(1);
  });
});

describe("openshrimp voice say: a WAV file over a real WebSocket, as a device sends it", () => {
  test("the frames reach the talk flow and the answer is printed", async () => {
    const env = await start({ clock: undefined });
    const dir = mkdtempSync(join(tmpdir(), "osh-voice-wav-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const wav = join(dir, "tone.wav");
    writeFileSync(wav, writeWav(tone(600)));
    const out: string[] = [];
    const code = await voiceCommand("say", wav, {
      dataDir: env.data,
      port: env.serving.port,
      format: "ima-adpcm",
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
    });
    expect(out.join("\n")).toContain("> You said: remind me to call the dentist at three");
    expect(code).toBe(0);
    expect(env.lines.some((l) => l.includes("sent 0.5 s of audio (30 chunks, ima-adpcm)"))).toBe(
      true,
    );
    expect(readFileSync(wav).length).toBeGreaterThan(0);
  });

  test("silence: nothing heard", async () => {
    const env = await start({ clock: undefined });
    const dir = mkdtempSync(join(tmpdir(), "osh-voice-wav-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const wav = join(dir, "quiet.wav");
    writeFileSync(wav, writeWav(silence(500)));
    const out: string[] = [];
    const code = await voiceCommand("say", wav, {
      dataDir: env.data,
      port: env.serving.port,
      out: (l) => out.push(l),
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("nothing heard");
  });
});
