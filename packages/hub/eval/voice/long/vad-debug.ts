import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { readWav } from "../../../src/voice/wav.ts";
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");
const [model, wav, minSil, maxSp, thr] = process.argv.slice(2);
const v = new sherpa.Vad(
  {
    sileroVad: {
      model,
      threshold: Number(thr ?? 0.5),
      minSilenceDuration: Number(minSil),
      minSpeechDuration: 0.25,
      maxSpeechDuration: Number(maxSp),
      windowSize: 512,
    },
    sampleRate: 16000,
    numThreads: 1,
    provider: "cpu",
    debug: 0,
  },
  60,
);
const pcm = readWav(readFileSync(wav!));
const x = new Float32Array(pcm.length);
for (let i = 0; i < pcm.length; i++) x[i] = pcm[i]! / 32768;
const segs: string[] = [];
for (let i = 0; i + 512 <= x.length; i += 512) {
  v.acceptWaveform(x.subarray(i, i + 512));
  while (!v.isEmpty()) {
    const s = v.front(false);
    v.pop();
    segs.push(
      `${(s.start / 16000).toFixed(2)}-${((s.start + s.samples.length) / 16000).toFixed(2)}@${((i + 512) / 16000).toFixed(1)}`,
    );
  }
}
v.flush();
while (!v.isEmpty()) {
  const s = v.front(false);
  v.pop();
  segs.push(
    `${(s.start / 16000).toFixed(2)}-${((s.start + s.samples.length) / 16000).toFixed(2)}@end`,
  );
}
console.log(segs.join(" "));
