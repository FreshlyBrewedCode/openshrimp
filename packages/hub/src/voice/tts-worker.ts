/**
 * The playback worker: a Bun process of its own that holds the loaded Piper voices through
 * sherpa-onnx's Node addon, so the memory goes away when it stops and the native code cannot take
 * the hub down. Started by `LocalTts` (tts.ts), never by hand.
 *
 * NDJSON on stdin and stdout, one request at a time. It gets phonemes, never the text:
 *
 *   → {"id":1,"op":"load","voice":"thorsten","model":"<file>","tokens":"<file>","threads":4}
 *   ← {"id":1,"ok":true}
 *   → {"id":2,"op":"speak","voice":"thorsten","phonemes":[[103,117,…],…]}
 *   ← {"id":2,"pcm":"<base64 of 16-bit little-endian mono samples at 16 kHz>"}   (per sentence)
 *   ← {"id":2,"ok":true}
 *   ← {"id":n,"ok":false,"error":"…"}
 *
 * Closing stdin ends the process.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

export const PLAYBACK_RATE = 16_000;

interface Audio {
  samples: Float32Array;
  sampleRate: number;
}
interface Sherpa {
  OfflineTts: new (config: object) => { generate(request: object): Audio };
  LinearResampler: new (from: number, to: number) => { flush(s: Float32Array): Float32Array };
}
type Request =
  | { id: number; op: "load"; voice: string; model: string; tokens: string; threads: number }
  | { id: number; op: "speak"; voice: string; phonemes: number[][] };

/** Samples (-1 to 1) as 16-bit little-endian PCM, clipped. */
export function toPcm16(samples: Float32Array): Buffer {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++)
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), i * 2);
  return out;
}

/** The codepoints a voice knows (its tokens.txt: a character, a space, its number). */
export function knownCodepoints(tokens: string): Set<number> {
  const known = new Set<number>();
  for (const line of tokens.split("\n")) {
    const token = /^(.+) \d+$/u.exec(line)?.[1];
    if (token && [...token].length === 1) known.add(token.codePointAt(0)!);
  }
  return known;
}

let sherpa: Sherpa | null = null;
const voices = new Map<string, { tts: InstanceType<Sherpa["OfflineTts"]>; known: Set<number> }>();
const reply = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);

function generate(tts: InstanceType<Sherpa["OfflineTts"]>, sentence: number[]): Float32Array {
  const audio = tts.generate({
    text: "",
    sid: 0,
    speed: 1,
    enableExternalBuffer: false,
    generationConfig: { sid: 0, speed: 1, phonemeCodepoints: [sentence] },
  });
  return audio.sampleRate === PLAYBACK_RATE
    ? audio.samples
    : new sherpa!.LinearResampler(audio.sampleRate, PLAYBACK_RATE).flush(audio.samples);
}

function load(r: Extract<Request, { op: "load" }>) {
  sherpa ??= createRequire(import.meta.url)("sherpa-onnx-node") as Sherpa;
  const tts = new sherpa.OfflineTts({
    // debug would print what is spoken.
    model: {
      vits: { model: r.model, tokens: r.tokens },
      numThreads: r.threads,
      provider: "cpu",
      debug: 0,
    },
    maxNumSentences: 1,
  });
  // One short sound, so the first reply does not pay onnxruntime's first-run setup.
  generate(
    tts,
    [..."a."].map((c) => c.codePointAt(0)!),
  );
  voices.set(r.voice, { tts, known: knownCodepoints(readFileSync(r.tokens, "utf8")) });
}

function speak(r: Extract<Request, { op: "speak" }>) {
  const voice = voices.get(r.voice);
  if (!voice) throw new Error("the voice is not loaded");
  for (const sentence of r.phonemes) {
    // The native code crashes on a sentence with nothing it knows.
    const known = sentence.filter((c) => voice.known.has(c));
    if (!known.some((c) => /\p{L}/u.test(String.fromCodePoint(c)))) continue;
    reply({ id: r.id, pcm: toPcm16(generate(voice.tts, known)).toString("base64") });
  }
}

function handle(line: string) {
  let r: Request;
  try {
    r = JSON.parse(line) as Request;
  } catch {
    return reply({ id: -1, ok: false, error: "not JSON" });
  }
  try {
    if (r.op === "load") load(r);
    else speak(r);
    reply({ id: r.id, ok: true });
  } catch (e) {
    reply({ id: r.id, ok: false, error: (e as Error).message.slice(0, 300) });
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
