/**
 * The voice detector's settings for one-word answers (#102): does a single word ("Ja", "Stopp",
 * "Berlin") get through, while a click, a tap, a cough or typing still gives "no speech"?
 *
 *   OPENSHRIMP_VOICE_LIBRARY_PATH=… (the dev shell sets it) \
 *   bun packages/hub/eval/voice/vad.ts <models dir> <out.json> <recognizer> <set dir>…
 *
 * Every clip goes through the hub's own pipeline (`speechSpan` and the silence after, from
 * worker.ts) under each of the detector settings in `SETTINGS`, then `<recognizer>` (`parakeet`
 * or `de-fc`, greedy). A clip with words (`words`, `tts`: one word or a sentence) is a **hit**
 * when the text is not empty, and **right** when it is the word; a `noise` clip is a **false
 * accept** when the text is not empty (the hub would send it to the brain). The detector alone
 * is counted too (`vad`: it found a span).
 */
import { createRequire } from "node:module";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readWav } from "../../src/voice/wav.ts";
import {
  findSpan,
  SAMPLE_RATE,
  VAD_SETTINGS,
  VAD_SHORT_SETTINGS,
  withSilenceAfter,
  type SpanDetector,
  type VadSettings,
} from "../../src/voice/worker.ts";
import { editDistance, normalize } from "./score.ts";
import type { Clip } from "./make-set.ts";

/**
 * The settings compared: the hub's before this change, candidates, and the hub's now (two
 * passes: the second only when the first finds nothing).
 */
const SETTINGS: Record<string, VadSettings | VadSettings[]> = {
  before: { threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25 },
  "min 0.1": { threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.1 },
  "min 0.15": { threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.15 },
  "min 0.1, th 0.4": { threshold: 0.4, minSilenceDuration: 0.5, minSpeechDuration: 0.1 },
  "min 0.15, th 0.4": { threshold: 0.4, minSilenceDuration: 0.5, minSpeechDuration: 0.15 },
  "min 0.1, th 0.6": { threshold: 0.6, minSilenceDuration: 0.5, minSpeechDuration: 0.1 },
  "min 0.05, th 0.5": { threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.05 },
  "now (two passes)": [VAD_SETTINGS, VAD_SHORT_SETTINGS],
};

interface Recognizer {
  createStream(): { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void };
  decode(s: object): void;
  getResult(s: object): { text: string };
}
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node") as {
  Vad: new (c: object, s: number) => SpanDetector;
  OfflineRecognizer: new (c: object) => Recognizer;
};

async function main(argv: string[]) {
  const [models, out, which, ...sets] = argv;
  if (!models || !out || !which || sets.length === 0) {
    console.error("usage: vad.ts <models dir> <out.json> <parakeet|de-fc> <set dir>…");
    process.exit(2);
  }
  const dir = join(models, which);
  const rec = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: `${dir}/encoder.int8.onnx`,
        decoder: `${dir}/decoder.int8.onnx`,
        joiner: `${dir}/joiner.int8.onnx`,
      },
      tokens: `${dir}/tokens.txt`,
      numThreads: 4,
      provider: "cpu",
      modelType: "nemo_transducer",
      debug: 0,
    },
    decodingMethod: "greedy_search",
  });
  const clips: (Clip & { dir: string })[] = [];
  for (const d of sets)
    for (const f of readdirSync(d).filter((f) => f.endsWith(".json")))
      for (const c of JSON.parse(readFileSync(join(d, f), "utf8")) as Clip[])
        if (c.kind === "words" || c.kind === "noise" || c.kind === "tts")
          clips.push({ ...c, dir: d });
  const audio = new Map(
    clips.map((c) => [
      c.id,
      Float32Array.from(readWav(readFileSync(join(c.dir, `${c.id}.wav`))), (v) => v / 32768),
    ]),
  );
  const results: Record<string, unknown> = {};
  const rows: Record<string, unknown>[] = [];
  for (const [name, s] of Object.entries(SETTINGS)) {
    const passes = (Array.isArray(s) ? s : [s]).map(
      (settings) =>
        new sherpa.Vad(
          {
            sileroVad: {
              model: join(models, "silero_vad.onnx"),
              ...settings,
              maxSpeechDuration: 30,
              windowSize: 512,
            },
            sampleRate: SAMPLE_RATE,
            numThreads: 1,
            provider: "cpu",
            debug: 0,
          },
          60,
        ),
    );
    const tally: Record<string, { clips: number; vad: number; text: number; right: number }> = {};
    for (const c of clips) {
      const samples = audio.get(c.id)!;
      let sp: [number, number] | null = null;
      for (const v of passes) sp ??= findSpan(v, samples);
      let text = "";
      if (sp) {
        const st = rec.createStream();
        st.acceptWaveform({
          samples: withSilenceAfter(samples.subarray(sp[0], sp[1])),
          sampleRate: SAMPLE_RATE,
        });
        rec.decode(st);
        text = rec.getResult(st).text.trim();
      }
      const ref = normalize(c.text, c.lang);
      const right = c.kind !== "noise" && editDistance(ref, normalize(text, c.lang)) === 0;
      const key = `${c.kind}${c.kind === "noise" ? "" : `.${c.lang}`}`;
      const t = (tally[key] ??= { clips: 0, vad: 0, text: 0, right: 0 });
      t.clips++;
      if (sp) t.vad++;
      if (text) t.text++;
      if (right) t.right++;
      rows.push({ setting: name, id: c.id, kind: c.kind, ref: c.text, hyp: text, vad: !!sp });
    }
    results[name] = { settings: s, ...tally };
    console.log(name, JSON.stringify(tally));
  }
  writeFileSync(out, JSON.stringify({ results, rows }, null, 1));
}

if (import.meta.main) {
  await main(process.argv.slice(2));
  process.exit(0);
}
