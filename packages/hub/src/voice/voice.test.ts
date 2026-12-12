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
import { tokens } from "@openshrimp/schema";
import { FakeBrain } from "../brain/fake.ts";
import { readBrainLog } from "../brain/log.ts";
import { voiceCommand } from "../cli-voice.ts";
import { serve, type ServeOptions } from "../server.ts";
import { TALK_REFUSED } from "../hub.ts";
import { BUBBLES } from "../talk.ts";
import { FakeDevice, hello, ManualClock, sentences } from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import { FakeSpeech } from "./fake.ts";
import { MAX_UTTERANCE_MS } from "./intake.ts";
import { WorkerSpeech, type SpeechToText } from "./speech.ts";
import { voiceModel } from "./model.ts";
import { CUT_AT_CAP, cutAtCap, UTTERANCE_TIMEOUT_MS } from "./voice.ts";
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

/** What the brain got, without the context line after a spoken sentence. */
const spoken = (sent: string[]) => sent.map((s) => s.split("\n")[0]);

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

async function start<S extends SpeechToText = FakeSpeech>(
  opts: Partial<ServeOptions> & { speech?: S | null; voiceJson?: object } = {},
) {
  const config = mkdtempSync(join(tmpdir(), "osh-voice-config-"));
  if (opts.voiceJson) writeFileSync(join(config, "voice.json"), JSON.stringify(opts.voiceJson));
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
  const speech = (opts.speech === undefined ? new FakeSpeech() : opts.speech) as S | null;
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
    config,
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

/** The local time in the line after a sentence (talk.ts `contextLine`, wallclock.ts `timeLine`). */
const TIME = /\w+day \d{4}-\d{2}-\d{2} \d{2}:\d{2}, [^,;]+, UTC[+-]\d{2}:\d{2}/;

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
    // A spoken sentence carries one line of context: spoken, the local time, and the apps the
    // hub runs (#102).
    expect(env.brain()!.sent).toHaveLength(1);
    expect(env.brain()!.sent[0]).toMatch(
      new RegExp(`^remind me to call the dentist at three\\n\\(spoken; ${TIME.source}\\)$`),
    );
    // (The fake brain says back what it got.)
    expect(env.talk().text).toStartWith(
      "You said: remind me to call the dentist at three (spoken; ",
    );
    // Nothing is cut from the start (the board drops its codec's settling itself): 2 s in, 2 s heard.
    expect(env.speech.calls[0]!.length).toBe(2 * AUDIO_RATE);
    // The brain log has the transcript like a typed sentence, marked as voice; never the audio.
    const said = readBrainLog(join(env.data, "brain")).find((e) => e.kind === "say");
    expect(said).toMatchObject({
      kind: "say",
      from: "device desk (unsigned)",
      source: "voice",
      text: "remind me to call the dentist at three",
      context: expect.stringMatching(new RegExp(`^\\(spoken; ${TIME.source}\\)$`)),
    });
    expect(env.lines.some((l) => l.includes("sent 2.0 s of audio (100 chunks, pcm16)"))).toBe(true);
    expect(env.device.of("ack").map((a) => a.n)).toEqual([1, 2]);
  });

  test("hot words and the context line: the names the hub knows go to the recognizer; the brain hears the apps next to a spoken sentence, never next to a typed one", async () => {
    const env = await start({
      builtins: true,
      voiceJson: { language: "auto", hotwords: ["Wasserzähler"] },
    });
    env.speak(tone(1500));
    await until(() => env.talk().state === "reply");
    // The person's own words first, then the apps (title, "<title> App"), the desk words.
    expect(env.speech.hotwords[0]!.slice(0, 4)).toEqual([
      "Wasserzähler",
      "Reminders",
      "Reminders App",
      "Pomodoro",
    ]);
    expect(env.speech.hotwords[0]).toContain("Erinnerung");
    expect(env.brain()!.sent[0]).toMatch(
      new RegExp(
        `^remind me to call the dentist at three\\n\\(spoken; ${TIME.source}; apps: Reminders\\)$`,
      ),
    );
    // A typed sentence (the overlay's stand-in, the API) gets the time, never the apps.
    await env.serving.talk.say("what time is it", "test");
    await until(() => env.brain()!.sent.length === 2);
    expect(env.brain()!.sent[1]).toMatch(
      new RegExp(`^what time is it\\n\\(typed; ${TIME.source}\\)$`),
    );
    const typed = readBrainLog(join(env.data, "brain")).filter((e) => e.kind === "say")[1];
    expect(typed?.context).toStartWith("(typed; ");
  });

  test("IMA ADPCM frames are heard the same way", async () => {
    const env = await start();
    env.speak(tone(1500), "ima-adpcm");
    await until(() => env.talk().state === "reply");
    expect(sentences(env.brain())).toHaveLength(1);
    expect(env.speech.calls[0]!.length).toBe(1.5 * AUDIO_RATE);
  });

  test('a send with no words: "I didn\'t catch that.", it listens once more; a second miss closes quietly', async () => {
    const env = await start();
    env.speak(silence(2000));
    await until(() => env.talk().state === "reply");
    expect(env.talk()).toMatchObject({ text: BUBBLES.missed, awaits: true, paced: true });
    expect(env.speech.calls).toHaveLength(1);
    expect(sentences(env.brain())).toEqual([]);
    expect(
      env.lines.some((l) => l.includes("nothing to send from device desk (unsigned) (no speech)")),
    ).toBe(true);
    // The device read it: the shrimp listens again (the owner's microphone opens by itself).
    env.device.send({ t: "event", kind: "talk", answer: "shown" });
    expect(env.talk().state).toBe("listening");
    env.speak(silence(2000));
    await until(() => env.talk().state === "idle");
    expect(env.speech.calls).toHaveLength(2);
    expect(sentences(env.brain())).toEqual([]);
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
    expect(sentences(env.brain())).toEqual(["set a pasta timer"]);
    expect(env.speech.warms).toBe(0);
  });

  test("typed text on a listen-end after audio is the sentence; the audio counts for nothing", async () => {
    const env = await start();
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16", rate: 16000 });
    for (const f of frames(tone(1000))) env.device.sendBinary(f);
    env.device.send({ t: "event", kind: "listen-end", text: "what time is it" });
    await until(() => env.talk().state === "reply");
    expect(sentences(env.brain())).toEqual(["what time is it"]);
    expect(env.speech.calls).toHaveLength(0);
    expect(env.lines.some((l) => l.includes("audio thrown away (dismissed;"))).toBe(true);
  });

  test("frames are put back in order; a gap is counted, not fatal; a repeat is dropped", async () => {
    const env = await start({ speech: new FakeSpeech({ text: (s) => `${s.length}` }) });
    const f = frames(tone(1000));
    env.device.send({ t: "event", kind: "listen-start", format: "pcm16" });
    const order = [0, 2, 1, 3, 3, 5, ...Array.from({ length: 44 }, (_, i) => i + 6)];
    for (const i of order) env.device.sendBinary(f[i]!);
    env.device.send({ t: "event", kind: "listen-end" });
    await until(() => env.talk().state === "reply");
    // 49 of 50 chunks (frame 4 lost).
    expect(spoken(env.brain()!.sent)).toEqual([`${(49 * 320).toString()}`]);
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
    expect(sentences(env.brain())).toEqual([]);
    expect(env.talk().state).toBe("idle");
  });

  test("the cap: past 30 s the device is told to stop; the press still sends the first 30 s", async () => {
    const env = await start({ speech: new FakeSpeech({ text: (s) => `${s.length}` }) });
    env.speak(tone(MAX_UTTERANCE_MS + 2000));
    expect(env.device.of("stop")).toEqual([{ t: "stop", reason: "cap" }]);
    await until(() => env.talk().state === "reply");
    expect(spoken(env.brain()!.sent)).toEqual([`${(MAX_UTTERANCE_MS / 1000) * AUDIO_RATE}`]);
    // The brain is told the sentence was cut (in the spoken playtest it had to guess).
    expect(env.brain()!.sent[0]).toMatch(
      new RegExp(`\\n\\(spoken; ${TIME.source}; cut off at the 30 s limit\\)$`),
    );
    // A sentence the person sent themselves says nothing of the kind.
    await until(() => !env.serving.talk.busy);
    env.speak(tone(2000));
    await until(() => env.brain()!.sent.length === 2);
    expect(env.brain()!.sent[1]).not.toContain(CUT_AT_CAP);
  });

  test("the device's cap (its cue counts down to it) is the hub's cap, on every profile", () => {
    // Two numbers, one cap: the token drives the bars going pale on the device, MAX_UTTERANCE_MS
    // the hub's cut. Changing one without the other would cue a cut that comes at another time.
    for (const [id, profile] of Object.entries(tokens.profiles)) {
      const O = profile.metrics.Overlay as Record<string, unknown> | undefined;
      if (!O) continue; // no overlay: the profile cannot talk
      expect({ id, capMs: O.capMs }).toEqual({ id, capMs: MAX_UTTERANCE_MS });
      expect(O.capCueMs).toBeLessThan(MAX_UTTERANCE_MS);
    }
  });

  test("cutAtCap: the cut goes into the spoken line, before the apps", () => {
    expect(cutAtCap("")).toBe("(spoken; cut off at the 30 s limit)");
    expect(cutAtCap("(spoken)")).toBe("(spoken; cut off at the 30 s limit)");
    expect(cutAtCap("(spoken; apps: Reminders)")).toBe(
      "(spoken; cut off at the 30 s limit; apps: Reminders)",
    );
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
    expect(env.talk()).toMatchObject({
      state: "error",
      text: BUBBLES.voiceOff,
      note: BUBBLES.voiceSetup,
    });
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
    expect(sentences(env.brain())).toHaveLength(1);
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
      configDir: env.config,
      port: env.serving.port,
      format: "ima-adpcm",
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
    });
    expect(out.join("\n")).toContain("> You said: remind me to call the dentist at three");
    expect(code).toBe(0);
    expect(env.lines.some((l) => l.includes("sent 0.6 s of audio (30 chunks, ima-adpcm)"))).toBe(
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
      configDir: env.config,
      port: env.serving.port,
      out: (l) => out.push(l),
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("nothing heard");
  });
});

// The first listen after a hub start (or after the worker's idle stop) loads the model, which
// takes seconds. The board streams only once the hub has taken the listen (its `ack`) and keeps
// just 100 ms before that, so the answer must never wait on the model: the audio waits in memory
// until `listen-end`, and a model that fails to load is said then, not by holding the start.
describe("voice: the first listen does not wait for the model", () => {
  const FAKE_WORKER = join(import.meta.dir, "fake-worker.ts");
  const slowWorker = (env: Record<string, string>) =>
    new WorkerSpeech({
      model: voiceModel("/nowhere"),
      clock: new ManualClock(Date.now()),
      script: FAKE_WORKER,
      env: { ...process.env, FAKE_WORKER_LOAD_MS: "800", ...env },
    });

  test("the ack comes before the (slow) worker is ready; the audio sent meanwhile is heard in full, from its first sample", async () => {
    const speech = slowWorker({});
    const env = await start({ speech });
    cleanups.push(() => speech.stop());
    env.device.send({ t: "event", n: 1, kind: "listen-start", format: "pcm16", rate: 16000 });
    // Answered at once: the ack and `listening`, no stop, while the model still loads.
    expect(env.device.of("ack").map((a) => a.n)).toEqual([1]);
    expect(env.device.of("stop")).toEqual([]);
    expect(env.talk().state).toBe("listening");
    expect(speech.state()).toBe("loading");
    // A sentence spoken at once: "speech" from the very first sample, 1 s, sent while it loads.
    const clip = tone(1000);
    for (const f of frames(clip)) env.device.sendBinary(f);
    await Bun.sleep(100);
    expect(speech.state()).toBe("loading");
    env.device.send({ t: "event", n: 2, kind: "listen-end" });
    await until(() => env.talk().state === "reply", 5000);
    // The fake worker says how many samples it got: every one, nothing cut from the start.
    // The hub's hot words (the desk words here) reach the worker with the audio.
    expect(spoken(env.brain()!.sent)).toEqual([`${clip.length} samples, 5 hot words`]);
    expect(speech.state()).toBe("ready");
  });

  test("a model that fails to load is said at listen-end (the calm bubble), never by holding the start", async () => {
    const speech = slowWorker({ FAKE_WORKER_LOAD_FAIL: "1" });
    const env = await start({ speech });
    cleanups.push(() => speech.stop());
    env.device.send({ t: "event", n: 1, kind: "listen-start", format: "pcm16", rate: 16000 });
    expect(env.device.of("ack").map((a) => a.n)).toEqual([1]);
    expect(env.talk().state).toBe("listening");
    for (const f of frames(tone(1000))) env.device.sendBinary(f);
    // The failed warm-up is not news to the device: it keeps listening, nothing is stopped.
    await until(() => speech.state() === "failed", 5000);
    expect(env.device.of("stop")).toEqual([]);
    expect(env.talk().state).toBe("listening");
    env.device.send({ t: "event", n: 2, kind: "listen-end" });
    await until(() => env.talk().state === "error", 5000);
    expect(env.talk().text).toBe(BUBBLES.voiceFailed);
    expect(sentences(env.brain())).toEqual([]);
  });
});
