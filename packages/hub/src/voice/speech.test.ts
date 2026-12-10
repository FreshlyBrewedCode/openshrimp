import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManualClock, waitFor } from "../test-kit.ts";
import { MODEL_FILES, modelStatus, setupVoice, voiceModel, type ModelFile } from "./model.ts";
import { parseLanguage } from "./language.ts";
import { WorkerSpeech, workerEnv } from "./speech.ts";
import { PAD_AFTER_S, PAD_BEFORE_S, paddedSpan, SAMPLE_RATE } from "./worker.ts";
import { readWav, writeWav } from "./wav.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

const FAKE_WORKER = join(import.meta.dir, "fake-worker.ts");
const loud = Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? 5000 : -5000));

function worker(env: Record<string, string> = {}, idleMs = 60_000) {
  const clock = new ManualClock(Date.now());
  const lines: string[] = [];
  const speech = new WorkerSpeech({
    model: voiceModel("/nowhere"),
    clock,
    log: (l) => lines.push(l),
    idleMs,
    script: FAKE_WORKER,
    env: { ...process.env, ...env },
  });
  cleanups.push(() => speech.stop());
  return { speech, clock, lines };
}

describe("the speech worker's life cycle", () => {
  test("warm loads it; it transcribes; it stops after the idle time and loads again on the next use", async () => {
    const { speech, clock, lines } = worker({}, 10 * 60_000);
    expect(speech.state()).toBe("off");
    speech.warm();
    expect(speech.state()).toBe("loading");
    const t = await speech.transcribe(loud);
    expect(t).toMatchObject({ text: "1600 samples", speech: true });
    expect(speech.state()).toBe("ready");
    expect(speech.lastLoadMs).toBe(5);
    expect(lines.some((l) => l.includes("voice worker: fake worker: loaded"))).toBe(true);
    expect((await speech.transcribe(new Int16Array(1600))).speech).toBe(false);
    clock.advance(10 * 60_000 - 1);
    expect(speech.state()).toBe("ready");
    clock.advance(1);
    await waitFor(() => speech.state() === "off", "the worker to stop");
    expect(lines.some((l) => l.includes("unloaded after 10 idle minutes"))).toBe(true);
    expect((await speech.transcribe(loud)).text).toBe("1600 samples");
    expect(speech.state()).toBe("ready");
  });

  test("a worker that dies fails its transcription; the next use starts a new one", async () => {
    const { speech, lines } = worker({ FAKE_WORKER_CRASH: "1" });
    await expect(speech.transcribe(loud)).rejects.toThrow("exited");
    expect(speech.state()).toBe("failed");
    expect(lines.some((l) => l.includes("exited unexpectedly"))).toBe(true);
    speech.warm();
    expect(speech.state()).toBe("loading");
  });

  test("the library path reaches the worker only", () => {
    expect(
      workerEnv({ OPENSHRIMP_VOICE_LIBRARY_PATH: "/gcc/lib", LD_LIBRARY_PATH: "/x" })
        .LD_LIBRARY_PATH,
    ).toBe("/gcc/lib:/x");
    expect(workerEnv({ OPENSHRIMP_VOICE_LIBRARY_PATH: "/gcc/lib" }).LD_LIBRARY_PATH).toBe(
      "/gcc/lib",
    );
    expect(workerEnv({}).LD_LIBRARY_PATH).toBeUndefined();
  });
});

describe("voice setup: the model files, checksummed", () => {
  const body = (s: string) => new TextEncoder().encode(s);
  const file = (path: string, content: string): ModelFile & { content: string } => ({
    path,
    url: `https://example.test/${path}`,
    sha256: createHash("sha256").update(content).digest("hex"),
    bytes: body(content).length,
    content,
  });
  const files = [file("model/a.onnx", "aaaa"), file("vad.onnx", "vv")];
  const fakeFetch = (override: Record<string, string> = {}) => {
    const asked: string[] = [];
    const f = (async (url: string) => {
      asked.push(url);
      const hit = files.find((x) => x.url === url)!;
      return new Response(override[hit.path] ?? hit.content);
    }) as unknown as typeof fetch;
    return { f, asked };
  };

  test("fetches each file, checks it, and marks the setup done", async () => {
    const data = tmp("osh-voice-setup-");
    const { f, asked } = fakeFetch();
    await setupVoice(data, { files, fetch: f, reserveBytes: 0 });
    expect(asked).toHaveLength(2);
    expect(readFileSync(join(data, "voice/model/a.onnx"), "utf8")).toBe("aaaa");
    expect(readFileSync(join(data, "voice/NOTICE"), "utf8")).toContain("CC-BY-4.0");
    // Again: the files are checked, not fetched again.
    const again = fakeFetch();
    await setupVoice(data, { files, fetch: again.f, reserveBytes: 0 });
    expect(again.asked).toHaveLength(0);
  });

  test("a download that does not match its checksum is not kept, and voice stays not set up", async () => {
    const data = tmp("osh-voice-setup-");
    const { f } = fakeFetch({ "vad.onnx": "XX" });
    await expect(setupVoice(data, { files, fetch: f, reserveBytes: 0 })).rejects.toThrow(
      "does not match its checksum",
    );
    expect(existsSync(join(data, "voice/vad.onnx"))).toBe(false);
    expect(existsSync(join(data, "voice/vad.onnx.part"))).toBe(false);
    expect(modelStatus(data).ready).toBe(false);
  });

  test("not enough disk space: nothing is fetched", async () => {
    const data = tmp("osh-voice-setup-");
    const { f, asked } = fakeFetch();
    await expect(setupVoice(data, { files, fetch: f, reserveBytes: 1e18 })).rejects.toThrow(
      "not enough disk space",
    );
    expect(asked).toHaveLength(0);
  });

  test("the status: not set up, then set up, then damaged", () => {
    const data = tmp("osh-voice-status-");
    expect(modelStatus(data)).toMatchObject({
      ready: false,
      why: expect.stringContaining("voice setup"),
    });
    const dir = voiceModel(data).dir;
    for (const f of MODEL_FILES) {
      const p = join(dir, f.path);
      Bun.spawnSync(["mkdir", "-p", join(p, "..")]);
      Bun.spawnSync(["truncate", "-s", String(f.bytes), p]);
    }
    writeFileSync(join(dir, "ready.json"), JSON.stringify({ version: 1 }));
    expect(modelStatus(data).ready).toBe(true);
    Bun.spawnSync(["truncate", "-s", "10", join(dir, MODEL_FILES[0]!.path)]);
    expect(modelStatus(data)).toMatchObject({
      ready: false,
      why: expect.stringContaining("damaged"),
    });
  });
});

describe("WAV files", () => {
  test("16 kHz mono 16-bit round trips", () => {
    const s = Int16Array.of(0, 1, -1, 32767, -32768, 1234);
    expect([...readWav(writeWav(s))]).toEqual([...s]);
  });

  test("another rate and stereo become 16 kHz mono", () => {
    // 48 kHz stereo, 0.1 s: left 1000, right 3000 → 2000, 1600 samples.
    const frames = 4800;
    const bytes = new Uint8Array(44 + frames * 4);
    const v = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode("RIFF"), 0);
    v.setUint32(4, 36 + frames * 4, true);
    bytes.set(new TextEncoder().encode("WAVEfmt "), 8);
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 2, true);
    v.setUint32(24, 48000, true);
    v.setUint32(28, 48000 * 4, true);
    v.setUint16(32, 4, true);
    v.setUint16(34, 16, true);
    bytes.set(new TextEncoder().encode("data"), 36);
    v.setUint32(40, frames * 4, true);
    for (let i = 0; i < frames; i++) {
      v.setInt16(44 + i * 4, 1000, true);
      v.setInt16(46 + i * 4, 3000, true);
    }
    const out = readWav(bytes);
    expect(out.length).toBe(1600);
    expect(out.every((x) => x === 2000)).toBe(true);
  });

  test("not a WAV", () => {
    expect(() => readWav(new Uint8Array(20))).toThrow("not a WAV");
  });
});

// The real model, opt in: OPENSHRIMP_VOICE_TEST_DATA=<a data dir after `voice setup`> (CI never
// downloads it). With OPENSHRIMP_VOICE_TEST_WAV and _TEXT it also checks a spoken clip;
// OPENSHRIMP_VOICE_TEST_LANGUAGE (auto, de, en, de,en; default auto) picks the language setting.
const realData = process.env.OPENSHRIMP_VOICE_TEST_DATA;
const realLanguage = parseLanguage(process.env.OPENSHRIMP_VOICE_TEST_LANGUAGE ?? "auto") ?? "auto";
describe.skipIf(!realData)("the real model (opt in)", () => {
  test("loads; silence and noise are no speech; a clip comes out as its words", async () => {
    const s = modelStatus(realData!, realLanguage);
    expect(s.ready).toBe(true);
    if (!s.ready) return;
    const clock = new ManualClock(Date.now());
    const speech = new WorkerSpeech({ model: s.model, clock });
    cleanups.push(() => speech.stop());
    const quiet = await speech.transcribe(new Int16Array(5 * 16000));
    expect(quiet).toMatchObject({ text: "", speech: false });
    let seed = 1;
    const noise = Int16Array.from({ length: 5 * 16000 }, () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return Math.round((seed / 0x7fffffff - 0.5) * 400);
    });
    expect((await speech.transcribe(noise)).text).toBe("");
    const wav = process.env.OPENSHRIMP_VOICE_TEST_WAV;
    if (wav) {
      const t = await speech.transcribe(readWav(new Uint8Array(readFileSync(wav))));
      const words = (x: string) =>
        x
          .toLowerCase()
          .replace(/[^\p{L}\p{N} ]/gu, "")
          .trim();
      expect(words(t.text)).toBe(words(process.env.OPENSHRIMP_VOICE_TEST_TEXT ?? t.text));
    }
  }, 120_000);
});

describe("the detector's trim", () => {
  const S = SAMPLE_RATE;
  test("keeps a margin before the first speech and after the last", () => {
    expect(PAD_BEFORE_S).toBeGreaterThanOrEqual(0.3);
    expect(PAD_AFTER_S).toBeGreaterThanOrEqual(0.2);
    // Speech from 2 s to 3 s of 5 s: 0.5 s before, 0.35 s after.
    expect(paddedSpan(2 * S, 3 * S, 5 * S)).toEqual([1.5 * S, 3.35 * S]);
  });

  test("speech at the very first sample keeps the very first sample; at the end, the end", () => {
    // A clip whose speech starts at sample 0: the detector marks it a little late (a few
    // windows), the margin reaches back to the start, never before it.
    expect(paddedSpan(0, S, 2 * S)).toEqual([0, 1.35 * S]);
    expect(paddedSpan(3 * 512, S, 2 * S)![0]).toBe(0);
    expect(paddedSpan(S, 2 * S - 10, 2 * S)).toEqual([0.5 * S, 2 * S]);
  });

  test("no speech is no span", () => {
    expect(paddedSpan(-1, -1, S)).toBeNull();
  });
});
