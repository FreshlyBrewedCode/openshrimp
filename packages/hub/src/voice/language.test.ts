import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { voiceCommand } from "../cli-voice.ts";
import { serve, voiceModelFor } from "../server.ts";
import { TokenStore } from "../tokens.ts";
import { ManualClock } from "../test-kit.ts";
import {
  describeLanguage,
  formatLanguage,
  loadVoiceConfig,
  parseLanguage,
  pickRecognizer,
  recognizersFor,
  saveVoiceConfig,
  VOICE_FILE,
} from "./language.ts";
import {
  filesFor,
  missingFiles,
  modelStatus,
  PART_FILES,
  partsFor,
  partsOnDisk,
  setupVoice,
  totalBytes,
  voiceModel,
  type ModelFile,
  type Part,
} from "./model.ts";
import { WorkerSpeech } from "./speech.ts";
import { SAMPLE_RATE, SILENCE_AFTER_S, withSilenceAfter } from "./worker.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

/** Sparse files at each part's sizes, as a finished setup leaves them (no download). */
function fakeSetUp(data: string, parts: Part[] | null) {
  const dir = voiceModel(data).dir;
  for (const p of parts ?? (["vad", "parakeet"] as Part[]))
    for (const f of PART_FILES[p]) {
      mkdirSync(join(dir, f.path, ".."), { recursive: true });
      Bun.spawnSync(["truncate", "-s", String(f.bytes), join(dir, f.path)]);
    }
  // null: a marker from before the language setting (no parts in it).
  writeFileSync(
    join(dir, "ready.json"),
    JSON.stringify(parts ? { version: 1, parts } : { version: 1 }),
  );
}

describe("the language setting", () => {
  test("auto, one language or two; anything else is refused", () => {
    expect(parseLanguage("auto")).toBe("auto");
    expect(parseLanguage(" DE ")).toEqual(["de"]);
    expect(parseLanguage("en")).toEqual(["en"]);
    expect(parseLanguage("de,en")).toEqual(["de", "en"]);
    expect(parseLanguage("en de")).toEqual(["en", "de"]);
    expect(parseLanguage("de+en")).toEqual(["de", "en"]);
    for (const bad of ["", "fr", "de,de", "de,en,fr", "german"])
      expect(parseLanguage(bad)).toBeNull();
    expect(formatLanguage(["de", "en"])).toBe("de,en");
    expect(describeLanguage(["de"])).toBe("German only");
  });

  test("voice.json: none is auto; written 0600 and read back; a bad file is auto and says why", () => {
    const config = tmp("osh-voice-lang-");
    expect(loadVoiceConfig(config)).toMatchObject({ ok: true, exists: false, language: "auto" });
    saveVoiceConfig(config, ["de", "en"]);
    expect(statSync(join(config, VOICE_FILE)).mode & 0o777).toBe(0o600);
    expect(loadVoiceConfig(config)).toMatchObject({ ok: true, language: ["de", "en"] });
    writeFileSync(join(config, VOICE_FILE), "{not json");
    expect(loadVoiceConfig(config)).toMatchObject({ ok: false, language: "auto" });
    writeFileSync(join(config, VOICE_FILE), JSON.stringify({ language: ["fr"] }));
    expect(loadVoiceConfig(config)).toMatchObject({ ok: false, language: "auto" });
    writeFileSync(join(config, VOICE_FILE), JSON.stringify({ language: "de", extra: 1 }));
    expect(loadVoiceConfig(config).ok).toBe(false);
  });

  test("voice.json hot words: read, kept when the language changes, limited", () => {
    const config = tmp("osh-voice-hot-");
    writeFileSync(
      join(config, VOICE_FILE),
      JSON.stringify({ language: "auto", hotwords: ["Wasserzähler", " Mail count "] }),
    );
    expect(loadVoiceConfig(config)).toMatchObject({
      ok: true,
      hotwords: ["Wasserzähler", "Mail count"],
    });
    saveVoiceConfig(config, ["de"]);
    expect(loadVoiceConfig(config)).toMatchObject({
      ok: true,
      language: ["de"],
      hotwords: ["Wasserzähler", "Mail count"],
    });
    expect(loadVoiceConfig(tmp("osh-voice-none-")).hotwords).toEqual([]);
    writeFileSync(
      join(config, VOICE_FILE),
      JSON.stringify({ language: "auto", hotwords: Array.from({ length: 51 }, () => "Timer") }),
    );
    expect(loadVoiceConfig(config)).toMatchObject({ ok: false, hotwords: [] });
    writeFileSync(join(config, VOICE_FILE), JSON.stringify({ language: "auto", hotwords: [""] }));
    expect(loadVoiceConfig(config).ok).toBe(false);
  });

  test("which recognizer hears a sentence", () => {
    expect(pickRecognizer("auto", null)).toBe("parakeet");
    expect(pickRecognizer(["de"], null)).toBe("german");
    expect(pickRecognizer(["en"], null)).toBe("parakeet");
    expect(pickRecognizer(["de", "en"], "de")).toBe("german");
    expect(pickRecognizer(["de", "en"], "en")).toBe("parakeet");
    // The detector heard neither: Parakeet finds the language itself.
    expect(pickRecognizer(["de", "en"], "nl")).toBe("parakeet");
    expect(recognizersFor(["de"])).toEqual(["german"]);
    expect(recognizersFor(["de", "en"])).toEqual(["german", "parakeet"]);
  });
});

describe("the models a setting needs", () => {
  test("auto and en: Parakeet; de: the German model; both: the two and the language detector", () => {
    expect(partsFor("auto")).toEqual(["vad", "parakeet"]);
    expect(partsFor(["en"])).toEqual(["vad", "parakeet"]);
    expect(partsFor(["de"])).toEqual(["vad", "german"]);
    expect(partsFor(["de", "en"])).toEqual(["vad", "german", "parakeet", "detector"]);
    // Sizes the CLI promises: auto ~670 MB, de ~137 MB, de,en ~910 MB.
    expect(Math.round(totalBytes(filesFor("auto")) / 1e6)).toBe(671);
    expect(Math.round(totalBytes(filesFor(["de"])) / 1e6)).toBe(137);
    expect(Math.round(totalBytes(filesFor(["de", "en"])) / 1e6)).toBe(911);
    // Every file is pinned: a fixed revision and a checksum.
    for (const f of filesFor(["de", "en"])) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.url).toMatch(/\/resolve\/[0-9a-f]{40}\/|\/releases\/download\//);
    }
  });

  test("a setup from before the language setting is Parakeet's; German then needs a setup", () => {
    const data = tmp("osh-voice-parts-");
    fakeSetUp(data, null);
    expect(modelStatus(data).ready).toBe(true);
    expect(modelStatus(data, ["en"]).ready).toBe(true);
    expect(modelStatus(data, ["de"])).toMatchObject({
      ready: false,
      why: expect.stringContaining("the German model"),
    });
    expect(partsOnDisk(data)).toEqual(["vad", "parakeet"]);
    expect(missingFiles(data, ["de", "en"]).map((f) => f.path)).toEqual(
      [...PART_FILES.german, ...PART_FILES.detector].map((f) => f.path),
    );
  });

  test("a setting whose models are not set up yet falls back to the default's, and says so", () => {
    const data = tmp("osh-voice-fallback-");
    const lines: string[] = [];
    // Nothing set up: not ready, whatever the setting.
    expect(voiceModelFor(data, ["de"], (l) => lines.push(l)).ready).toBe(false);
    expect(lines).toEqual([]);
    // Parakeet there, German asked for (voice language de, no voice setup yet): Parakeet hears.
    fakeSetUp(data, null);
    const m = voiceModelFor(data, ["de"], (l) => lines.push(l));
    expect(m).toMatchObject({ ready: true, model: { language: "auto" } });
    expect(lines.join("\n")).toContain("the German model");
    expect(lines.join("\n")).toContain("the default (auto, Parakeet)");
    // Once German is set up too, it is used.
    fakeSetUp(data, ["vad", "parakeet", "german"]);
    expect(voiceModelFor(data, ["de"], () => {})).toMatchObject({
      ready: true,
      model: { language: ["de"] },
    });
  });

  test("the model for both languages names every folder; for German only, no Parakeet", () => {
    const both = voiceModel("/d", ["de", "en"]);
    expect(both.parakeetDir).toContain("parakeet");
    expect(both.germanDir).toContain("fastconformer-de");
    expect(both.detectorDir).toContain("whisper-tiny");
    const de = voiceModel("/d", ["de"]);
    expect(de.parakeetDir).toBeUndefined();
    expect(de.detectorDir).toBeUndefined();
  });

  test("a setup for another language keeps the parts already there", async () => {
    const data = tmp("osh-voice-keep-");
    fakeSetUp(data, null);
    const body = new TextEncoder().encode("german weights");
    const files: ModelFile[] = [
      {
        path: "fastconformer-de-int8/x.onnx",
        url: "https://example.invalid/x",
        sha256: createHash("sha256").update(body).digest("hex"),
        bytes: body.length,
      },
    ];
    let fetched = 0;
    const fetch = (async () => {
      fetched++;
      return new Response(body);
    }) as unknown as typeof globalThis.fetch;
    await setupVoice(data, { language: ["de", "en"], files, fetch, reserveBytes: 0 });
    expect(fetched).toBe(1);
    const ready = JSON.parse(readFileSync(join(data, "voice", "ready.json"), "utf8")) as {
      parts: Part[];
    };
    expect(ready.parts.sort()).toEqual(["detector", "german", "parakeet", "vad"]);
    expect(readFileSync(join(data, "voice", "NOTICE"), "utf8")).toContain(
      "stt_de_fastconformer_hybrid_large_pc",
    );
    // The real German and detector files are not there (the stand-in above): not set up.
    expect(modelStatus(data, ["de"])).toMatchObject({ ready: false });
    fakeSetUp(data, ["vad", "parakeet", "german", "detector"]);
    expect(modelStatus(data, ["de", "en"]).ready).toBe(true);
    expect(modelStatus(data).ready).toBe(true);
  });
});

describe("the worker's padding", () => {
  test("a second of silence after the span", () => {
    const span = Float32Array.of(0.5, -0.5, 0.25);
    const out = withSilenceAfter(span);
    expect(out.length).toBe(3 + SILENCE_AFTER_S * SAMPLE_RATE);
    expect([...out.subarray(0, 3)]).toEqual([0.5, -0.5, 0.25]);
    expect(out.subarray(3).every((x) => x === 0)).toBe(true);
  });
});

describe("the speech worker loads what the setting needs", () => {
  const FAKE_WORKER = join(import.meta.dir, "fake-worker.ts");
  const loud = Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? 5000 : -5000));
  function worker(language: Parameters<typeof voiceModel>[1]) {
    const lines: string[] = [];
    const speech = new WorkerSpeech({
      model: voiceModel("/models", language),
      clock: new ManualClock(Date.now()),
      log: (l) => lines.push(l),
      script: FAKE_WORKER,
    });
    cleanups.push(() => speech.stop());
    return { speech, lines };
  }

  test("German and English: both recognizers and the detector; German goes to the German model", async () => {
    const { speech, lines } = worker(["de", "en"]);
    const t = await speech.transcribe(loud);
    expect(t).toMatchObject({ text: "1600 samples", recognizer: "german", detected: "de" });
    expect(lines.some((l) => l.includes("German and English (a detector chooses"))).toBe(true);
  });

  test("German only: the German model, no detector", async () => {
    const { speech } = worker(["de"]);
    const t = await speech.transcribe(loud);
    expect(t.recognizer).toBe("german");
    expect(t.detected).toBeUndefined();
  });

  test("auto: Parakeet, as before", async () => {
    const { speech } = worker("auto");
    expect((await speech.transcribe(loud)).recognizer).toBe("parakeet");
  });
});

describe("openshrimp voice language", () => {
  test("shows the setting, sets it, says what setup still fetches; refuses nonsense", async () => {
    const config = tmp("osh-voice-cli-config-");
    const data = tmp("osh-voice-cli-data-");
    fakeSetUp(data, null);
    const run = async (action: string, arg?: string) => {
      const out: string[] = [];
      const code = await voiceCommand(action, arg, {
        configDir: config,
        dataDir: data,
        port: 1,
        out: (l) => out.push(l),
        err: (l) => out.push(`ERR ${l}`),
      });
      return { code, text: out.join("\n") };
    };
    expect(await run("language")).toMatchObject({ code: 0, text: expect.stringContaining("auto") });
    const set = await run("language", "de,en");
    expect(set.code).toBe(0);
    expect(set.text).toContain("German and English");
    expect(set.text).toContain("openshrimp voice setup (fetches 240 MB)");
    expect(loadVoiceConfig(config).language).toEqual(["de", "en"]);
    const en = await run("language", "en");
    expect(en.text).toContain("set up already: restart the hub");
    expect(await run("language", "fr")).toMatchObject({ code: 1 });
    expect(loadVoiceConfig(config).language).toEqual(["en"]);
    const status = await run("status");
    expect(status.text).toContain("language: en, English only");
    expect(status.text).toContain("set up in");
    expect(status.text).toContain("no hub on port 1");
  });
});

describe("the hub reads the setting at start", () => {
  async function health(voiceJson: string | null) {
    const config = tmp("osh-voice-hub-config-");
    const data = tmp("osh-voice-hub-data-");
    if (voiceJson !== null) writeFileSync(join(config, VOICE_FILE), voiceJson);
    const lines: string[] = [];
    const serving = serve({
      dev: true,
      port: 0,
      tokens: new TokenStore(config),
      log: (l) => lines.push(l),
      version: "test",
      dataDir: data,
      builtins: false,
    });
    cleanups.push(() => serving.stop());
    await serving.ready;
    const h = (await (await fetch(`http://127.0.0.1:${serving.port}/health`)).json()) as {
      voice: string;
      voiceLanguage: string;
    };
    return { h, lines };
  }

  test("health names the language; the models it needs decide 'set up'", async () => {
    const { h } = await health(JSON.stringify({ language: ["de", "en"] }));
    expect(h).toMatchObject({ voice: "not-set-up", voiceLanguage: "de,en" });
  });

  test("a bad voice.json: auto, and the log says why", async () => {
    const { h, lines } = await health('{"language":"klingon"}');
    expect(h.voiceLanguage).toBe("auto");
    expect(lines.some((l) => l.startsWith("voice: voice.json:") && l.includes('"auto"'))).toBe(
      true,
    );
  });
});
