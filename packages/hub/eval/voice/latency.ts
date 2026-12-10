/**
 * What beam search and hot words cost (#102): greedy, beam search, and beam search with the hub's
 * hot words on the same cuts of speech, **taken in turns** so a busy machine slows all three
 * alike (eval.ts measures one set-up per process, minutes apart).
 *
 *   OPENSHRIMP_VOICE_LIBRARY_PATH=… bun packages/hub/eval/voice/latency.ts \
 *     <model dir> <bpe|unigram> <clip.wav> [rounds]
 *
 * Prints the median ms per set-up for the first 3 s and 8 s of the clip (warm).
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import {
  collectHotwords,
  encodeHotwords,
  parseTokens,
  type Tokenizer,
} from "../../src/voice/hotwords.ts";
import { readWav } from "../../src/voice/wav.ts";
import { SAMPLE_RATE } from "../../src/voice/worker.ts";

/** Beam paths and the hot-word score: LAT_BEAM, LAT_SCORE (the German model's in the hub: 2, 3). */
const BEAM_PATHS = Number(process.env.LAT_BEAM ?? 2);
const HOTWORDS_SCORE = Number(process.env.LAT_SCORE ?? 3);

interface Recognizer {
  createStream(h?: string): {
    acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void;
  };
  decode(s: object): void;
  getResult(s: object): { text: string };
}
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node") as {
  OfflineRecognizer: new (c: object) => Recognizer;
};

const [dir, tokenizer, clip, rounds = "15"] = process.argv.slice(2);
if (!dir || (tokenizer !== "bpe" && tokenizer !== "unigram") || !clip) {
  console.error("usage: latency.ts <model dir> <bpe|unigram> <clip.wav> [rounds]");
  process.exit(2);
}
const make = (beam: boolean) =>
  new sherpa.OfflineRecognizer({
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
    decodingMethod: beam ? "modified_beam_search" : "greedy_search",
    ...(beam ? { maxActivePaths: BEAM_PATHS, hotwordsScore: HOTWORDS_SCORE } : {}),
  });
const greedy = make(false);
const beam = make(true);
// A realistic list: the built-in Reminders, two more apps, a connection, a device.
const hotwords = encodeHotwords(
  collectHotwords({
    apps: [
      { id: "reminders", title: "Reminders", actions: ["add", "done"] },
      { id: "pomodoro", title: "Pomodoro", actions: ["start", "pause"] },
      { id: "mail-count", title: "Mail count" },
    ],
    connections: ["spotify"],
    devices: ["desk"],
  }),
  parseTokens(readFileSync(`${dir}/tokens.txt`, "utf8")),
  tokenizer as Tokenizer,
);
const all = Float32Array.from(readWav(readFileSync(clip)), (v) => v / 32768);
const run = (r: Recognizer, s: Float32Array, h?: string) => {
  const st = h ? r.createStream(h) : r.createStream();
  st.acceptWaveform({ samples: s, sampleRate: SAMPLE_RATE });
  const t = performance.now();
  r.decode(st);
  r.getResult(st);
  return performance.now() - t;
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
for (const secs of [3, 8]) {
  const cut = all.subarray(0, Math.min(all.length, secs * SAMPLE_RATE));
  const times = { greedy: [] as number[], beam: [] as number[], hotwords: [] as number[] };
  // Two warm-up rounds.
  for (let i = 0; i < 2; i++) {
    run(greedy, cut);
    run(beam, cut);
    run(beam, cut, hotwords);
  }
  for (let i = 0; i < Number(rounds); i++) {
    times.greedy.push(run(greedy, cut));
    times.beam.push(run(beam, cut));
    times.hotwords.push(run(beam, cut, hotwords));
  }
  console.log(
    `${(cut.length / SAMPLE_RATE).toFixed(1)} s: greedy ${median(times.greedy).toFixed(0)} ms, beam ${median(times.beam).toFixed(0)} ms, beam + hot words ${median(times.hotwords).toFixed(0)} ms`,
  );
}
process.exit(0);
