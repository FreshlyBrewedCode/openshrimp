import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { readWav } from "../../../src/voice/wav.ts";
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");
const [dir, wav, lang, int8] = process.argv.slice(2);
const sfx = int8 === "1" ? ".int8" : "";
const rec = new sherpa.OnlineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    transducer: {
      encoder: `${dir}/encoder${sfx}.onnx`,
      decoder: `${dir}/decoder${sfx}.onnx`,
      joiner: `${dir}/joiner${sfx}.onnx`,
    },
    tokens: `${dir}/tokens.txt`,
    numThreads: 3,
    provider: "cpu",
    debug: 0,
  },
  decodingMethod: "greedy_search",
});
const pcm = readWav(readFileSync(wav!));
const x = new Float32Array(pcm.length);
for (let i = 0; i < pcm.length; i++) x[i] = pcm[i]! / 32768;
const s = rec.createStream();
if (lang) s.setOption("language", lang);
const t0 = performance.now();
s.acceptWaveform({ samples: x, sampleRate: 16000 });
s.acceptWaveform({ samples: new Float32Array(16000), sampleRate: 16000 });
s.inputFinished();
while (rec.isReady(s)) rec.decode(s);
console.log(
  JSON.stringify(rec.getResult(s)).slice(0, 400),
  (performance.now() - t0).toFixed(0),
  "ms",
  (x.length / 16000).toFixed(1),
  "s",
);
