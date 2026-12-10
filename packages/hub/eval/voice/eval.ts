/**
 * Compare speech-to-text set-ups on the test set from make-set.ts (see README.md).
 *
 *   OPENSHRIMP_VOICE_LIBRARY_PATH=… (the dev shell sets it) \
 *   bun packages/hub/eval/voice/eval.ts <setup> <models dir> <out.json> <set dir>…
 *
 * One set-up per process, so its memory (RSS) is its own. Each clip goes through the same
 * Silero VAD trim as the hub's worker (worker.ts), then the recognizer; the scores are per
 * language and per kind of clip (cv: Common Voice, read by people; tts: piper). The 3 s and 8 s
 * latency is measured on cuts of the longest German Common Voice clip, five times each, warm.
 *
 * Set-ups (`<models dir>` holds each model's folder, as fetched by hand from the sources in
 * README.md):
 *   parakeet                      Parakeet TDT 0.6B v3 int8, greedy (the hub's model today)
 *   parakeet-beam, de-fc-beam     the same with modified beam search (EVAL_BEAM paths, default 4)
 *   parakeet-hw, de-fc-hw         beam search biased to the hot words in EVAL_HOTWORDS
 *                                 (`/` between phrases; bonus EVAL_HW_SCORE per token, default
 *                                 1.5), tokenized like the hub does (src/voice/hotwords.ts).
 *                                 Each clip is also scored on EVAL_NAMES (default: the hot
 *                                 words): names said and heard, and names heard but not said
 *   whisper-<size>-<de|en|auto>   Whisper (sherpa-onnx export, int8), language fixed or found
 *   de-fc                         NeMo FastConformer hybrid large German, transducer, int8
 *   route-<lid>-<de model>        a {de, en} decision by Whisper <lid> (tiny, base, small), then
 *                                 <de model> for German and Parakeet for English
 */
import { createRequire } from "node:module";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeHotwords, parseTokens, type Tokenizer } from "../../src/voice/hotwords.ts";
import {
  findSpan,
  SAMPLE_RATE,
  VAD_SETTINGS,
  VAD_SHORT_SETTINGS,
  type VadSettings,
} from "../../src/voice/worker.ts";
import { readWav } from "../../src/voice/wav.ts";
import { editDistance, flipped, normalize } from "./score.ts";
import type { Clip } from "./make-set.ts";

type Lang = "de" | "en";
interface Recognizer {
  createStream(hotwords?: string): {
    acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void;
  };
  decode(s: object): void;
  getResult(s: object): { text: string; lang?: string };
}
interface Sherpa {
  OfflineRecognizer: new (c: object) => Recognizer;
  SpokenLanguageIdentification: new (c: object) => {
    createStream(): { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void };
    compute(s: object): string;
  };
  Vad: new (
    c: object,
    s: number,
  ) => {
    acceptWaveform(s: Float32Array): void;
    isEmpty(): boolean;
    front(e?: boolean): { start: number; samples: Float32Array };
    pop(): void;
    flush(): void;
    reset(): void;
  };
}

let loaded: Sherpa | null = null;
/** The native addon, loaded on first use (rescoring needs none). */
const sherpa = () => (loaded ??= createRequire(import.meta.url)("sherpa-onnx-node") as Sherpa);
const THREADS = 4;
const feat = { sampleRate: SAMPLE_RATE, featureDim: 80 };

/** Beam width for modified_beam_search (EVAL_BEAM, default 4) and the hot-word bonus per token. */
const BEAM = Number(process.env.EVAL_BEAM ?? 4);
const HW_SCORE = Number(process.env.EVAL_HW_SCORE ?? 1.5);

function transducer(dir: string, decodingMethod = "greedy_search"): Recognizer {
  return new (sherpa().OfflineRecognizer)({
    maxActivePaths: BEAM,
    hotwordsScore: HW_SCORE,
    featConfig: feat,
    modelConfig: {
      transducer: {
        encoder: `${dir}/encoder.int8.onnx`,
        decoder: `${dir}/decoder.int8.onnx`,
        joiner: `${dir}/joiner.int8.onnx`,
      },
      tokens: `${dir}/tokens.txt`,
      numThreads: THREADS,
      provider: "cpu",
      modelType: "nemo_transducer",
      debug: 0,
    },
    decodingMethod,
  });
}

function whisper(dir: string, size: string, language: string): Recognizer {
  return new (sherpa().OfflineRecognizer)({
    featConfig: feat,
    modelConfig: {
      whisper: {
        encoder: `${dir}/${size}-encoder.int8.onnx`,
        decoder: `${dir}/${size}-decoder.int8.onnx`,
        language,
        task: "transcribe",
      },
      tokens: `${dir}/${size}-tokens.txt`,
      numThreads: THREADS,
      provider: "cpu",
      debug: 0,
    },
  });
}

function recognize(r: Recognizer, samples: Float32Array, hotwords?: string): string {
  const s = hotwords ? r.createStream(hotwords) : r.createStream();
  s.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
  r.decode(s);
  return r.getResult(s).text.trim();
}

type Setup = (samples: Float32Array) => { text: string; lang?: string };

/** The phrases to bias (EVAL_HOTWORDS, `/` between them), for the `-hw` set-ups. */
const PHRASES = (process.env.EVAL_HOTWORDS ?? "")
  .split("/")
  .map((p) => p.trim())
  .filter(Boolean);

function build(name: string, models: string): Setup {
  // parakeet, de-fc: greedy; -beam: modified beam search; -hw: beam search with the hot words.
  const t = /^(parakeet|de-fc)(-beam|-hw)?$/.exec(name);
  if (t) {
    const dir = join(models, t[1]!);
    const r = transducer(dir, t[2] ? "modified_beam_search" : "greedy_search");
    const tokenizer: Tokenizer = t[1] === "parakeet" ? "bpe" : "unigram";
    const hw =
      t[2] === "-hw"
        ? encodeHotwords(PHRASES, parseTokens(readFileSync(`${dir}/tokens.txt`, "utf8")), tokenizer)
        : undefined;
    if (hw) console.error(`hot words (${t[1]}): ${hw}`);
    return (s) => ({ text: recognize(r, s, hw) });
  }
  const w = /^whisper-(\w+)-(de|en|auto)$/.exec(name);
  if (w) {
    const r = whisper(join(models, `w-${w[1]}`), w[1]!, w[2] === "auto" ? "" : w[2]!);
    return (s) => ({ text: recognize(r, s) });
  }
  const route = /^route-(\w+)-([\w-]+)$/.exec(name);
  if (route) {
    const size = route[1]!;
    const lid = new (sherpa().SpokenLanguageIdentification)({
      whisper: {
        encoder: join(models, `w-${size}`, `${size}-encoder.int8.onnx`),
        decoder: join(models, `w-${size}`, `${size}-decoder.int8.onnx`),
      },
      numThreads: THREADS,
      provider: "cpu",
      debug: 0,
    });
    const enSetup = /-hw$/.test(route[2]!) ? build("parakeet-hw", models) : null;
    const en = enSetup ? null : transducer(join(models, "parakeet"));
    const deSetup = route[2] === "parakeet" ? null : build(route[2]!, models);
    return (s) => {
      const st = lid.createStream();
      st.acceptWaveform({ samples: s, sampleRate: SAMPLE_RATE });
      const found = lid.compute(st);
      // Only German and English are expected: anything else counts as English (Parakeet
      // finds the language itself, so a third language still has a chance).
      if (found === "de" && deSetup) return { ...deSetup(s), lang: "de" };
      return { ...(enSetup ? enSetup(s) : { text: recognize(en!, s) }), lang: found };
    };
  }
  throw new Error(`unknown set-up ${name}`);
}

function makeVad(models: string, settings: VadSettings) {
  return new (sherpa().Vad)(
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
  );
}

type Vad = ReturnType<typeof makeVad>;

/**
 * The hub's trim: the first pass, then the second for none (EVAL_VAD=old: the first only, as
 * before the one-word fix).
 */
function trim(vads: Vad[], samples: Float32Array): Float32Array | null {
  let span: [number, number] | null = null;
  for (const v of vads) if (!span) span = findSpan(v, samples);
  if (!span) return null;
  // EVAL_TAIL_S: silence appended after the span (the trim can end too close to the last word).
  const tail = Math.round(Number(process.env.EVAL_TAIL_S ?? 0) * SAMPLE_RATE);
  const out = new Float32Array(span[1] - span[0] + tail);
  out.set(samples.subarray(span[0], span[1]));
  return out;
}

const toFloat = (pcm: Int16Array) => Float32Array.from(pcm, (v) => v / 32768);
const rssMb = () => Math.round(process.memoryUsage().rss / 1e6);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

interface Row {
  id: string;
  lang: Lang;
  kind: Clip["kind"];
  ref: string;
  hyp: string;
  lid?: string;
  words: number;
  errors: number;
  flip: boolean;
  /** Hot-word names in the reference, those of them heard, and names heard that were not said. */
  names: number;
  hits: number;
  inserted: number;
  speechS: number;
  ms: number;
}

/** The names a clip is scored on (EVAL_NAMES, `/` between them; default: the hot words). */
const NAMES = (process.env.EVAL_NAMES ?? process.env.EVAL_HOTWORDS ?? "")
  .split("/")
  .map((p) => p.trim())
  .filter(Boolean);

/** How often a name (as normalized words) occurs in the words. */
function occurrences(words: string[], name: string[]): number {
  let n = 0;
  for (let i = 0; i + name.length <= words.length; i++)
    if (name.every((w, k) => words[i + k] === w)) n++;
  return n;
}

function score(row: Omit<Row, "words" | "errors" | "flip" | "names" | "hits" | "inserted">): Row {
  const ref = normalize(row.ref, row.lang);
  const hyp = normalize(row.hyp, row.lang);
  let names = 0;
  let hits = 0;
  let inserted = 0;
  for (const n of NAMES) {
    const w = normalize(n, row.lang);
    const inRef = occurrences(ref, w);
    const inHyp = occurrences(hyp, w);
    names += inRef;
    hits += Math.min(inRef, inHyp);
    inserted += Math.max(0, inHyp - inRef);
  }
  return {
    ...row,
    words: ref.length,
    errors: editDistance(ref, hyp),
    flip: flipped(row.lang, hyp),
    names,
    hits,
    inserted,
  };
}

function summarize(rows: Row[]) {
  const summary: Record<string, unknown> = {};
  for (const lang of ["de", "en"] as Lang[])
    for (const kind of ["cv", "tts", "apps", "words", "all"]) {
      const sel = rows.filter((r) => r.lang === lang && (kind === "all" || r.kind === kind));
      if (sel.length === 0) continue;
      const words = sel.reduce((n, r) => n + r.words, 0);
      const errors = sel.reduce((n, r) => n + r.errors, 0);
      const short = sel.filter((r) => r.words <= 5);
      summary[`${lang}.${kind}`] = {
        clips: sel.length,
        wer: Number(((errors / words) * 100).toFixed(1)),
        exact: sel.filter((r) => r.errors === 0).length,
        empty: sel.filter((r) => r.hyp === "").length,
        flips: sel.filter((r) => r.flip).length,
        shortClips: short.length,
        shortFlips: short.filter((r) => r.flip).length,
        names: sel.reduce((n, r) => n + r.names, 0),
        nameHits: sel.reduce((n, r) => n + r.hits, 0),
        nameInsertions: sel.reduce((n, r) => n + r.inserted, 0),
        msMedian: median(sel.map((r) => r.ms)),
      };
    }
  return summary;
}

async function main(argv: string[]) {
  if (argv[0] === "rescore") {
    // Score saved results again (after a change to score.ts), without the models.
    for (const file of argv.slice(1)) {
      const saved = JSON.parse(readFileSync(file, "utf8")) as {
        summary: Record<string, unknown>;
        rows: Row[];
      };
      const rows = saved.rows.map(score);
      const { setup, tailS, loadMs, rssMb, latencyMs } = saved.summary;
      const summary = { setup, tailS, loadMs, rssMb, latencyMs, ...summarize(rows) };
      writeFileSync(file, JSON.stringify({ summary, rows }, null, 1));
      console.log(JSON.stringify(summary));
    }
    return;
  }
  const [name, models, out, ...sets] = argv;
  if (!name || !models || !out || sets.length === 0) {
    console.error(
      "usage: eval.ts <setup> <models dir> <out.json> <set dir>… | rescore <out.json>…",
    );
    process.exit(2);
  }
  const rss0 = rssMb();
  const t0 = performance.now();
  const setup = build(name, models);
  const vads = [
    makeVad(models, VAD_SETTINGS),
    ...(process.env.EVAL_VAD === "old" ? [] : [makeVad(models, VAD_SHORT_SETTINGS)]),
  ];
  setup(new Float32Array(SAMPLE_RATE / 2));
  const loadMs = Math.round(performance.now() - t0);
  const rssLoaded = rssMb();

  let clips: (Clip & { dir: string })[] = [];
  for (const dir of sets)
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".json")))
      for (const c of JSON.parse(readFileSync(join(dir, f), "utf8")) as Clip[])
        clips.push({ ...c, dir });
  // EVAL_EVERY=n: every n-th clip only (slow set-ups).
  const every = Number(process.env.EVAL_EVERY ?? 1);
  clips = clips.filter((_, i) => i % every === 0);

  const rows: Row[] = [];
  for (const c of clips) {
    const samples = toFloat(readWav(readFileSync(join(c.dir, `${c.id}.wav`))));
    const t = performance.now();
    const speech = trim(vads, samples);
    const r = speech ? setup(speech) : { text: "" };
    const ms = performance.now() - t;
    rows.push(
      score({
        id: c.id,
        lang: c.lang,
        kind: c.kind,
        ref: c.text,
        hyp: r.text,
        lid: r.lang,
        speechS: speech ? speech.length / SAMPLE_RATE : 0,
        ms: Math.round(ms),
      }),
    );
  }

  // Latency on 3 s and 8 s of German speech (the longest German Common Voice clip, cut).
  const longest = clips
    .filter((c) => c.kind === "cv" && c.lang === "de")
    .map((c) => ({ c, s: toFloat(readWav(readFileSync(join(c.dir, `${c.id}.wav`)))) }))
    .sort((a, b) => b.s.length - a.s.length)[0]!;
  const latencyMs: Record<string, number> = {};
  for (const sec of [3, 8]) {
    const cut = longest.s.subarray(0, Math.min(longest.s.length, sec * SAMPLE_RATE));
    const times = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      setup(cut);
      times.push(performance.now() - t);
    }
    latencyMs[`${sec}s`] = Math.round(median(times));
  }

  const summary = {
    setup: name,
    tailS: Number(process.env.EVAL_TAIL_S ?? 0),
    ...(/-(beam|hw)/.test(name) ? { beam: BEAM } : {}),
    ...(/-hw/.test(name) ? { hotwordsScore: HW_SCORE, hotwords: PHRASES.length } : {}),
    loadMs,
    rssMb: { before: rss0, loaded: rssLoaded, end: rssMb() },
    latencyMs,
    ...summarize(rows),
  };
  writeFileSync(out, JSON.stringify({ summary, rows }, null, 1));
  console.log(JSON.stringify(summary));
}

if (import.meta.main) {
  await main(process.argv.slice(2));
  process.exit(0);
}
