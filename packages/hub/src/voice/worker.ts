/**
 * The speech worker (epic #102): a Bun process of its own that holds the recognizers the
 * language setting needs (Parakeet TDT 0.6B v3, the German FastConformer, the Whisper tiny
 * language detector: model.ts) and Silero VAD through sherpa-onnx's Node addon, so the memory
 * goes away when it stops and the native code cannot take the hub down. Started by
 * `WorkerSpeech` (speech.ts), never by hand.
 *
 * NDJSON on stdin and stdout, one request at a time:
 *
 *   → {"id":1,"op":"load","language":["de","en"],"vad":"<file>","parakeet":"<dir>",
 *      "german":"<dir>","detector":"<dir>","threads":4}
 *   ← {"id":1,"ok":true,"loadMs":2071,"rss":1100}
 *   → {"id":2,"op":"transcribe","pcm":"<base64 of 16-bit little-endian samples at 16 kHz>",
 *      "hotwords":["Pomodoro","Mail count"]}
 *   ← {"id":2,"ok":true,"text":"…","speech":true,"speechMs":2400,"decodeMs":250,"rss":1100,
 *      "recognizer":"german","detected":"de"}
 *   ← {"id":n,"ok":false,"error":"…"}
 *
 * The voice detector goes first: no speech (silence, room noise, a tap) is an empty text without
 * running a recognizer (Parakeet makes words up on noise: spike #88). It hears twice only when
 * the first pass finds nothing: a second, more sensitive pass for a single short word ("Ja"). With speech, the span
 * from the first speech to the last (with a little margin) is recognized in one piece, so a pause
 * mid-sentence stays inside it, with a second of silence after it (`SILENCE_AFTER_S`). With two
 * languages, the language detector hears the span first and picks the recognizer
 * (`pickRecognizer`). The audio lives in this process's memory only.
 *
 * Closing stdin ends the process.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { encodeHotwords, parseTokens, type Tokenizer } from "./hotwords.ts";
import { pickRecognizer, type Recognizer, type VoiceLanguage } from "./language.ts";

export const SAMPLE_RATE = 16_000;
/**
 * Margin kept before the first speech and after the last (s): soft starts and endings. The
 * detector marks speech late (it needs a few 32 ms windows to be sure, and a soft "wh" or "t" is
 * below its threshold), so the margin before is the wider one.
 */
export const PAD_BEFORE_S = 0.5;
export const PAD_AFTER_S = 0.35;

/**
 * Digital silence after the span (s). The transducers need it: without it a short sentence
 * that ends near the trim came out empty or lost its last word (11 of 345 test clips with
 * Parakeet; English Common Voice 18 % → 10 % word errors: packages/hub/eval/voice/README.md).
 */
export const SILENCE_AFTER_S = 1;

/** The voice detector's settings (Silero VAD, as sherpa-onnx exposes them; seconds). */
export interface VadSettings {
  /** Speech probability above which a 32 ms window counts as speech. */
  threshold: number;
  /** Silence that ends a segment. */
  minSilenceDuration: number;
  /** Speech windows in a row before a segment starts. */
  minSpeechDuration: number;
}

/** The voice detector's settings: the first pass (threshold 0.5, 0.25 s of speech in a row). */
export const VAD_SETTINGS: VadSettings = {
  threshold: 0.5,
  minSilenceDuration: 0.5,
  minSpeechDuration: 0.25,
};

/**
 * The second pass, only when the first found no speech: one-word answers ("Ja", "Stopp",
 * "Berlin") are shorter than the first pass's 0.25 s (it dropped 11 of 40 German piper words).
 * 0.15 s above 0.4 lets 38 of 40 through, while typing, clicks, taps and noise bursts still give
 * no speech. A sentence the first pass found keeps exactly its span: Parakeet's text changes
 * with a span a few ms longer, for better and worse (eval/voice/README.md, `vad.ts`).
 */
export const VAD_SHORT_SETTINGS: VadSettings = {
  threshold: 0.4,
  minSilenceDuration: 0.5,
  minSpeechDuration: 0.15,
};

/** The window the detector takes (samples). */
export const VAD_WINDOW = 512;

/** What `findSpan` needs of sherpa-onnx's voice detector. */
export interface SpanDetector {
  acceptWaveform(s: Float32Array): void;
  isEmpty(): boolean;
  front(external?: boolean): { start: number; samples: Float32Array };
  pop(): void;
  flush(): void;
  reset(): void;
}

/** The span of speech one detector finds (with the margins); null for none. */
export function findSpan(vad: SpanDetector, samples: Float32Array): [number, number] | null {
  vad.reset();
  let first = -1;
  let last = -1;
  const take = () => {
    while (!vad.isEmpty()) {
      const seg = vad.front(false);
      if (first < 0) first = seg.start;
      last = seg.start + seg.samples.length;
      vad.pop();
    }
  };
  for (let i = 0; i + VAD_WINDOW <= samples.length; i += VAD_WINDOW) {
    vad.acceptWaveform(samples.subarray(i, i + VAD_WINDOW));
    take();
  }
  vad.flush();
  take();
  return paddedSpan(first, last, samples.length);
}

/** The span of samples with `SILENCE_AFTER_S` of zeros after it. */
export function withSilenceAfter(span: Float32Array): Float32Array {
  const out = new Float32Array(span.length + Math.round(SILENCE_AFTER_S * SAMPLE_RATE));
  out.set(span);
  return out;
}

/**
 * The span to recognize: from the detector's first speech to its last, with the margins, inside
 * the audio (speech at the very first sample keeps the very first sample); null for none.
 */
export function paddedSpan(first: number, last: number, length: number): [number, number] | null {
  if (first < 0 || last <= first) return null;
  return [
    Math.max(0, first - Math.round(PAD_BEFORE_S * SAMPLE_RATE)),
    Math.min(length, last + Math.round(PAD_AFTER_S * SAMPLE_RATE)),
  ];
}

interface Segment {
  start: number;
  samples: Float32Array;
}
/**
 * Hot words (hotwords.ts), per recognizer: beam search with `paths` paths and a bonus of `score`
 * per token of a hot word. Measured on the test set (eval/voice/README.md):
 *
 * - **German model:** beam search with 2 paths, bonus 3. The names heard go from 43 to 67 of
 *   142 and its word errors go down (Common Voice 5.7 → 5.5 %, the commands 19.0 → 17.3 %); no
 *   name was heard in an ordinary German sentence. It costs time: 3 s of speech in ~0.14 s
 *   instead of ~0.06 s, 8 s in ~0.4 s instead of ~0.14 s (6 vCPUs, other work running). 4 paths
 *   hear more names (77) but cost more again.
 * - **Parakeet** keeps greedy search and gets no hot words: beam search alone drops words from
 *   ordinary English sentences (Common Voice 10.0 → 12.2 %).
 */
export const HOTWORDS: Partial<Record<Recognizer, { paths: number; score: number }>> = {
  german: { paths: 2, score: 3 },
};

/** How each recognizer's tokenizer splits words. */
const TOKENIZER: Record<Recognizer, Tokenizer> = { parakeet: "bpe", german: "unigram" };

interface Stream {
  acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void;
}
interface Sherpa {
  OfflineRecognizer: new (config: object) => {
    createStream(hotwords?: string): Stream;
    decode(stream: object): void;
    getResult(stream: object): { text: string; lang?: string };
  };
  SpokenLanguageIdentification: new (config: object) => {
    createStream(): Stream;
    compute(stream: object): string;
  };
  Vad: new (
    config: object,
    bufferSeconds: number,
  ) => {
    acceptWaveform(s: Float32Array): void;
    isEmpty(): boolean;
    front(external?: boolean): Segment;
    pop(): void;
    flush(): void;
    reset(): void;
  };
}

type Request =
  | {
      id: number;
      op: "load";
      language: VoiceLanguage;
      vad: string;
      parakeet?: string;
      german?: string;
      detector?: string;
      threads: number;
      /** Hot words where `HOTWORDS` has them (default true); false: greedy everywhere. */
      hotwords?: boolean;
    }
  | { id: number; op: "transcribe"; pcm: string; hotwords?: string[] };

type OfflineRecognizer = InstanceType<Sherpa["OfflineRecognizer"]>;
let sherpa: Sherpa | null = null;
let language: VoiceLanguage = "auto";
const recognizers: Partial<Record<Recognizer, OfflineRecognizer>> = {};
/** Each recognizer's pieces (its tokens.txt), when hot words are on. */
const vocabularies: Partial<Record<Recognizer, Map<string, number>>> = {};
let detector: InstanceType<Sherpa["SpokenLanguageIdentification"]> | null = null;
let vad: InstanceType<Sherpa["Vad"]> | null = null;
let vadShort: InstanceType<Sherpa["Vad"]> | null = null;

const rssMb = () => Math.round(process.memoryUsage().rss / 1e6);
const reply = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);

function load(r: Extract<Request, { op: "load" }>) {
  const t0 = performance.now();
  sherpa ??= createRequire(import.meta.url)("sherpa-onnx-node") as Sherpa;
  const voiceDetector = (settings: VadSettings) =>
    new sherpa!.Vad(
      {
        sileroVad: {
          model: r.vad,
          ...settings,
          maxSpeechDuration: 30,
          windowSize: VAD_WINDOW,
        },
        sampleRate: SAMPLE_RATE,
        numThreads: 1,
        provider: "cpu",
        debug: 0,
      },
      60,
    );
  vad = voiceDetector(VAD_SETTINGS);
  vadShort = voiceDetector(VAD_SHORT_SETTINGS);
  language = r.language;
  const transducer = (which: Recognizer, dir: string) => {
    const hw = r.hotwords !== false ? HOTWORDS[which] : undefined;
    return new sherpa!.OfflineRecognizer({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: `${dir}/encoder.int8.onnx`,
          decoder: `${dir}/decoder.int8.onnx`,
          joiner: `${dir}/joiner.int8.onnx`,
        },
        tokens: `${dir}/tokens.txt`,
        numThreads: r.threads,
        provider: "cpu",
        modelType: "nemo_transducer",
        debug: 0,
      },
      decodingMethod: hw ? "modified_beam_search" : "greedy_search",
      ...(hw ? { maxActivePaths: hw.paths, hotwordsScore: hw.score } : {}),
    });
  };
  for (const [which, dir] of [
    ["parakeet", r.parakeet],
    ["german", r.german],
  ] as const) {
    if (!dir) continue;
    recognizers[which] = transducer(which, dir);
    if (r.hotwords !== false && HOTWORDS[which])
      vocabularies[which] = parseTokens(readFileSync(`${dir}/tokens.txt`, "utf8"));
  }
  if (r.detector)
    detector = new sherpa.SpokenLanguageIdentification({
      whisper: {
        encoder: `${r.detector}/tiny-encoder.int8.onnx`,
        decoder: `${r.detector}/tiny-decoder.int8.onnx`,
      },
      numThreads: r.threads,
      provider: "cpu",
      debug: 0,
    });
  // One short decode each, so the first sentence does not pay onnxruntime's first-run setup.
  const warmup = new Float32Array(SAMPLE_RATE / 2);
  for (const rec of Object.values(recognizers)) recognize(rec, warmup);
  if (detector) detect(warmup);
  return { loadMs: Math.round(performance.now() - t0), rss: rssMb() };
}

function recognize(rec: OfflineRecognizer, samples: Float32Array, hotwords = ""): string {
  const stream = hotwords ? rec.createStream(hotwords) : rec.createStream();
  stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
  rec.decode(stream);
  return rec.getResult(stream).text.trim();
}

/** The language the detector hears (a Whisper code: `de`, `en`, …). */
function detect(samples: Float32Array): string {
  const stream = detector!.createStream();
  stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
  return detector!.compute(stream);
}

/** The span of speech: the first pass, then (for none) the second, for a single short word. */
const speechSpan = (samples: Float32Array) =>
  findSpan(vad!, samples) ?? findSpan(vadShort!, samples);

function transcribe(r: Extract<Request, { op: "transcribe" }>) {
  const bytes = Buffer.from(r.pcm, "base64");
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const samples = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i]! / 32768;
  const t0 = performance.now();
  const span = speechSpan(samples);
  if (!span) return { text: "", speech: false, speechMs: 0, decodeMs: 0, rss: rssMb() };
  const speech = withSilenceAfter(samples.subarray(span[0], span[1]));
  const detected = detector ? detect(speech) : null;
  const which = pickRecognizer(language, detected);
  const rec = recognizers[which];
  if (!rec) throw new Error(`the ${which} recognizer is not loaded`);
  const vocabulary = vocabularies[which];
  const hotwords =
    vocabulary && r.hotwords?.length
      ? encodeHotwords(r.hotwords, vocabulary, TOKENIZER[which])
      : "";
  const text = recognize(rec, speech, hotwords);
  return {
    text,
    recognizer: which,
    ...(detected ? { detected } : {}),
    speech: true,
    speechMs: Math.round(((span[1] - span[0]) / SAMPLE_RATE) * 1000),
    decodeMs: Math.round(performance.now() - t0),
    rss: rssMb(),
  };
}

function handle(line: string) {
  let r: Request;
  try {
    r = JSON.parse(line) as Request;
  } catch {
    return reply({ id: -1, ok: false, error: "not JSON" });
  }
  try {
    if (r.op === "load") return reply({ id: r.id, ok: true, ...load(r) });
    if (!vad) return reply({ id: r.id, ok: false, error: "not loaded" });
    return reply({ id: r.id, ok: true, ...transcribe(r) });
  } catch (e) {
    return reply({ id: r.id, ok: false, error: (e as Error).message.slice(0, 300) });
  }
}

if (import.meta.main) {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.trim()) handle(line);
    }
  }
  process.exit(0);
}
