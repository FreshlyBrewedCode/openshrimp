// Spike: an offline (one-shot) sherpa-onnx recognizer in Bun, no Python.
// usage: bun bench_sherpa.ts <model dir> <threads> <wav>...
// The model dir holds encoder/decoder/joiner(.int8).onnx and tokens.txt (a NeMo transducer such
// as Parakeet TDT 0.6B v3). Prints one line per clip and run: clip, wall ms, text.
import sherpa from "sherpa-onnx-node";

const [dir, threads, ...clips] = process.argv.slice(2);
const t0 = performance.now();
const rec = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    transducer: {
      encoder: `${dir}/encoder.int8.onnx`,
      decoder: `${dir}/decoder.int8.onnx`,
      joiner: `${dir}/joiner.int8.onnx`,
    },
    tokens: `${dir}/tokens.txt`,
    numThreads: Number(threads),
    provider: "cpu",
    modelType: "nemo_transducer",
  },
});
console.log(`LOAD|${Math.round(performance.now() - t0)} ms|rss ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
for (const clip of clips) {
  const wave = sherpa.readWave(clip);
  for (let run = 0; run < 3; run++) {
    const t = performance.now();
    const stream = rec.createStream();
    stream.acceptWaveform({ samples: wave.samples, sampleRate: wave.sampleRate });
    rec.decode(stream);
    const text = rec.getResult(stream).text;
    console.log(`RUN|${clip.split("/").pop()}|${run}|${Math.round(performance.now() - t)} ms|${text}`);
  }
}
console.log(`RSS|${Math.round(process.memoryUsage().rss / 1e6)} MB`);
