/**
 * Spike #295: one pass against chunked speech to text on long sentences (make.ts builds the
 * clips). One method per process, so its peak memory is its own; clips shortest first, so the
 * peak after each clip is the peak up to that length.
 *
 *   bun packages/hub/eval/voice/long/bench.ts <method> <voice dir> <clips dir> <out.jsonl> [models dir]
 *
 * Methods (the language setting `de,en` as on the desk hub: Whisper tiny picks the language,
 * German → the German FastConformer with 2-path beam search, else Parakeet):
 *
 * - `one`: today's worker: the voice detector's span, one decode after the press.
 * - `vad`: a voice detector runs on the audio as it arrives; at the first pause (≥ 0.3 s)
 *   after `CHUNK_S` of speech the chunk so far is decoded while the person speaks on; the press
 *   decodes only what came after the last cut. The language is picked on the first chunk.
 * - `win`: fixed windows of `WIN_S` with `OVERLAP_S` overlap, each decoded as soon as it is
 *   complete; joined at the middle of each overlap by the words' timestamps.
 * - `kroko`: a streaming zipformer per language (Banafo Kroko, 70 MB each), fed as the audio
 *   arrives; the language from Whisper on the first `DETECT_S` of audio.
 * - `nemo`: NVIDIA's multilingual streaming Nemotron 3.5 ASR (0.6B, int8, 560 ms chunks), the
 *   language set per stream from the same detection.
 *
 * The time after the press: every piece of work becomes possible when its audio has arrived
 * (real time) and runs one after another on the worker (its measured wall time); the text is
 * there when the last piece ends. `afterMs` = that end minus the end of the clip.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { readWav } from "../../../src/voice/wav.ts";
import { pickRecognizer, type Recognizer } from "../../../src/voice/language.ts";
import {
  findSpan,
  HOTWORDS,
  PAD_AFTER_S,
  PAD_BEFORE_S,
  SAMPLE_RATE as RATE,
  VAD_SETTINGS,
  VAD_SHORT_SETTINGS,
  VAD_WINDOW,
  withSilenceAfter,
  type VadSettings,
} from "../../../src/voice/worker.ts";
import { editDistance, normalize } from "../score.ts";
import type { LongClip } from "./make.ts";

export const CHUNK_S = Number(process.env.CHUNK_S ?? 8);
const CHUNK_SILENCE_S = Number(process.env.CHUNK_SILENCE_S ?? 0.3);
const CHUNK_MAX_S = Number(process.env.CHUNK_MAX_S ?? 20);
export const WIN_S = Number(process.env.WIN_S ?? 20);
export const OVERLAP_S = Number(process.env.OVERLAP_S ?? 4);
const DETECT_S = 8;
const BLOCK_S = 0.32;
const THREADS = Number(process.env.THREADS ?? 3);

const [method, voiceDir, clipsDir, outFile, modelsDir] = process.argv.slice(2) as string[];
// biome-ignore lint: the addon has no types
const sherpa: any = createRequire(import.meta.url)("sherpa-onnx-node");

const mkVad = (s: VadSettings, maxSpeech = 30) =>
  new sherpa.Vad(
    {
      sileroVad: {
        model: `${voiceDir}/silero_vad.onnx`,
        ...s,
        maxSpeechDuration: maxSpeech,
        windowSize: VAD_WINDOW,
      },
      sampleRate: RATE,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    60,
  );

const offline = (which: Recognizer, dir: string) => {
  const hw = HOTWORDS[which];
  return new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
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
    decodingMethod: hw ? "modified_beam_search" : "greedy_search",
    ...(hw ? { maxActivePaths: hw.paths, hotwordsScore: hw.score } : {}),
  });
};

const online = (dir: string, sfx: string) =>
  new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: `${dir}/encoder${sfx}.onnx`,
        decoder: `${dir}/decoder${sfx}.onnx`,
        joiner: `${dir}/joiner${sfx}.onnx`,
      },
      tokens: `${dir}/tokens.txt`,
      numThreads: THREADS,
      provider: "cpu",
      debug: 0,
    },
    decodingMethod: "greedy_search",
  });

const t0 = performance.now();
const detector = new sherpa.SpokenLanguageIdentification({
  whisper: {
    encoder: `${voiceDir}/whisper-tiny-int8/tiny-encoder.int8.onnx`,
    decoder: `${voiceDir}/whisper-tiny-int8/tiny-decoder.int8.onnx`,
  },
  numThreads: THREADS,
  provider: "cpu",
  debug: 0,
});
const recs: Partial<Record<Recognizer, any>> = {};
const streams: Record<string, any> = {};
if (["one", "vad", "win"].includes(method!)) {
  recs.parakeet = offline("parakeet", `${voiceDir}/parakeet-tdt-0.6b-v3-int8`);
  recs.german = offline("german", `${voiceDir}/fastconformer-de-int8`);
} else if (method === "kroko") {
  streams.de = online(`${modelsDir}/sherpa-onnx-streaming-zipformer-de-kroko-2025-08-06`, "");
  streams.en = online(`${modelsDir}/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06`, "");
} else if (method === "nemo") {
  streams.any = online(
    `${modelsDir}/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11`,
    ".int8",
  );
} else throw new Error(`unknown method ${method}`);
const vad = mkVad(VAD_SETTINGS);
const vadShort = mkVad(VAD_SHORT_SETTINGS);
// One short decode each, as the worker does, so the first clip does not pay the first run.
{
  const warm = new Float32Array(RATE / 2);
  for (const r of Object.values(recs)) decode(r, warm);
  for (const r of Object.values(streams)) {
    const s = r.createStream();
    s.acceptWaveform({ samples: new Float32Array(RATE), sampleRate: RATE });
    s.inputFinished();
    while (r.isReady(s)) r.decode(s);
  }
  detect(warm);
}
const loadMs = performance.now() - t0;

type Words = { text: string; at: number }[];
function decode(rec: any, samples: Float32Array): { text: string; words: Words } {
  const s = rec.createStream();
  s.acceptWaveform({ samples, sampleRate: RATE });
  rec.decode(s);
  const r = rec.getResult(s);
  const words: Words = [];
  const toks: string[] = r.tokens ?? [];
  const ts: number[] = r.timestamps ?? [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (!words.length || /^[\s▁]/.test(t))
      words.push({ text: t.replace(/^[\s▁]+/, ""), at: ts[i] ?? 0 });
    else words[words.length - 1]!.text += t;
  }
  return { text: String(r.text).trim(), words: words.filter((w) => w.text) };
}
function detect(samples: Float32Array): string {
  const s = detector.createStream();
  s.acceptWaveform({ samples, sampleRate: RATE });
  return detector.compute(s);
}

/** Work on the worker, one piece after another, each no earlier than its audio. */
class Schedule {
  finish = 0;
  pieces = 0;
  run<T>(availableMs: number, fn: () => T): T {
    const start = Math.max(availableMs, this.finish);
    const t = performance.now();
    const r = fn();
    this.finish = start + (performance.now() - t);
    this.pieces++;
    return r;
  }
}

const ms = (samples: number) => (samples / RATE) * 1000;

function one(x: Float32Array, sched: Schedule) {
  return sched.run(ms(x.length), () => {
    const span = findSpan(vad, x) ?? findSpan(vadShort, x);
    if (!span) return { text: "", which: "-" };
    const speech = withSilenceAfter(x.subarray(span[0], span[1]));
    const which = pickRecognizer(["de", "en"], detect(speech));
    return { text: decode(recs[which], speech).text, which };
  });
}

/** The middle of the quietest 100 ms between `from` and `to` (10 ms steps). */
function quietest(x: Float32Array, from: number, to: number): number {
  const w = RATE / 10;
  const hop = RATE / 100;
  let best = from + w / 2;
  let bestE = Infinity;
  for (let a = from; a + w <= to; a += hop) {
    let e = 0;
    for (let k = a; k < a + w; k++) e += x[k]! * x[k]!;
    if (e < bestE) {
      bestE = e;
      best = a + w / 2;
    }
  }
  return Math.round(best);
}

function vadChunks(x: Float32Array, sched: Schedule) {
  const v = mkVad({ ...VAD_SETTINGS, minSilenceDuration: CHUNK_SILENCE_S }, CHUNK_MAX_S);
  v.reset();
  const texts: string[] = [];
  let which: Recognizer | null = null;
  let chunkStart = 0;
  let firstSpeech = -1;
  let lastEnd = -1;
  const emit = (from: number, to: number, availableMs: number) => {
    const piece = x.subarray(from, to);
    sched.run(availableMs, () => {
      which ??= pickRecognizer(["de", "en"], detect(piece));
      const t = decode(recs[which], withSilenceAfter(piece)).text;
      if (t) texts.push(t);
    });
  };
  const take = (availableMs: number) => {
    while (!v.isEmpty()) {
      const seg = v.front(false);
      v.pop();
      if (firstSpeech < 0) firstSpeech = Math.max(seg.start, chunkStart);
      lastEnd = seg.start + seg.samples.length;
      if (lastEnd <= chunkStart) continue;
      if (lastEnd - firstSpeech >= CHUNK_S * RATE) {
        const from = Math.max(chunkStart, firstSpeech - Math.round(PAD_BEFORE_S * RATE));
        const to = Math.min(x.length, lastEnd + Math.round(PAD_AFTER_S * RATE));
        emit(from, to, availableMs);
        chunkStart = to;
        firstSpeech = -1;
      }
    }
  };
  let i = 0;
  for (; i + VAD_WINDOW <= x.length; i += VAD_WINDOW) {
    v.acceptWaveform(x.subarray(i, i + VAD_WINDOW));
    take(ms(i + VAD_WINDOW));
    // No pause for CHUNK_MAX_S (read straight through): Silero's own maximum does not split in
    // this sherpa-onnx, so cut at the quietest 100 ms of the last 4 s.
    const now = i + VAD_WINDOW;
    if (now - chunkStart >= CHUNK_MAX_S * RATE) {
      const cut = quietest(x, now - 4 * RATE, now);
      emit(chunkStart, cut, ms(now));
      chunkStart = cut;
      firstSpeech = cut;
    }
  }
  v.flush();
  // The press: what is left (from the last cut) is heard now.
  while (!v.isEmpty()) {
    const seg = v.front(false);
    v.pop();
    if (firstSpeech < 0) firstSpeech = Math.max(seg.start, chunkStart);
    lastEnd = Math.max(lastEnd, seg.start + seg.samples.length);
  }
  if (lastEnd <= chunkStart) firstSpeech = -1;
  if (firstSpeech >= 0)
    emit(
      Math.max(chunkStart, firstSpeech - Math.round(PAD_BEFORE_S * RATE)),
      Math.min(x.length, lastEnd + Math.round(PAD_AFTER_S * RATE)),
      ms(x.length),
    );
  return { text: texts.join(" "), which: which ?? "-" };
}

function windows(x: Float32Array, sched: Schedule) {
  const W = WIN_S * RATE;
  const step = (WIN_S - OVERLAP_S) * RATE;
  if (x.length <= W + step / 2) return one(x, sched);
  const starts: number[] = [];
  for (let s = 0; s + W < x.length; s += step) starts.push(s);
  let which: Recognizer | null = null;
  const out: string[] = [];
  starts.forEach((s, k) => {
    const end = k === starts.length - 1 ? x.length : s + W;
    const lo = k === 0 ? -Infinity : (s + (starts[k - 1]! + W)) / 2;
    const hi = k === starts.length - 1 ? Infinity : (starts[k + 1]! + end) / 2;
    sched.run(ms(end), () => {
      const piece = x.subarray(s, end);
      which ??= pickRecognizer(["de", "en"], detect(piece));
      for (const w of decode(recs[which], withSilenceAfter(piece)).words) {
        const at = s + w.at * RATE;
        if (at >= lo && at < hi) out.push(w.text);
      }
    });
  });
  return { text: out.join(" "), which: which ?? "-" };
}

function streaming(x: Float32Array, sched: Schedule) {
  const B = Math.round(BLOCK_S * RATE);
  let rec: any = null;
  let s: any = null;
  let lang = "-";
  let fed = 0;
  const feedTo = (to: number) => {
    if (to > fed) s.acceptWaveform({ samples: x.subarray(fed, to), sampleRate: RATE });
    fed = to;
    while (rec.isReady(s)) rec.decode(s);
  };
  const start = (upTo: number) => {
    lang = detect(x.subarray(0, upTo)) === "de" ? "de" : "en";
    if (method === "kroko") rec = streams[lang];
    else rec = streams.any;
    s = rec.createStream();
    if (method === "nemo") s.setOption("language", lang);
  };
  for (let end = B; end < x.length; end += B) {
    sched.run(ms(end), () => {
      if (!s && end >= DETECT_S * RATE) start(end);
      if (s) feedTo(end);
    });
  }
  return sched.run(ms(x.length), () => {
    if (!s) start(x.length);
    feedTo(x.length);
    s.acceptWaveform({ samples: new Float32Array(Math.round(0.8 * RATE)), sampleRate: RATE });
    s.inputFinished();
    while (rec.isReady(s)) rec.decode(s);
    return { text: String(rec.getResult(s).text).trim(), which: lang };
  });
}

const run = { one, vad: vadChunks, win: windows, kroko: streaming, nemo: streaming }[method!]!;
const clips = (["long.json", "human.json"] as const)
  .flatMap((f) => JSON.parse(readFileSync(join(clipsDir!, f), "utf8")) as LongClip[])
  .filter((c) => !process.env.ONLY || new RegExp(process.env.ONLY).test(c.id))
  .sort((a, b) => a.seconds - b.seconds);
const rssMb = () => Math.round(process.resourceUsage().maxRSS / 1024);
appendFileSync(
  outFile!,
  `${JSON.stringify({ method, load: true, loadMs: Math.round(loadMs), peakMb: rssMb() })}\n`,
);
for (const c of clips) {
  const pcm = readWav(readFileSync(join(clipsDir!, `${c.id}.wav`)));
  const x = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) x[i] = pcm[i]! / 32768;
  const cpu0 = process.cpuUsage();
  const sched = new Schedule();
  const wall = performance.now();
  const r = run(x, sched);
  const wallMs = performance.now() - wall;
  const cpu = process.cpuUsage(cpu0);
  const ref = normalize(c.text, c.lang);
  const hyp = normalize(r.text, c.lang);
  appendFileSync(
    outFile!,
    `${JSON.stringify({
      method,
      id: c.id,
      lang: c.lang,
      target: c.target,
      seconds: Math.round(c.seconds * 10) / 10,
      pauses: c.pauses,
      noise: c.noise,
      human: c.source.startsWith("human"),
      refWords: ref.length,
      errors: editDistance(ref, hyp),
      afterMs: Math.round(sched.finish - ms(x.length)),
      workMs: Math.round(wallMs),
      cpuMs: Math.round((cpu.user + cpu.system) / 1000),
      pieces: sched.pieces,
      peakMb: rssMb(),
      which: r.which,
      text: r.text,
    })}\n`,
  );
  console.log(
    method,
    c.id,
    `${((editDistance(ref, hyp) / ref.length) * 100).toFixed(1)}%`,
    `${Math.round(sched.finish - ms(x.length))} ms`,
  );
}
