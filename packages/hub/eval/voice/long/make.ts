/**
 * Spike #295: long spoken sentences (never into the repo: the clips go to a temp dir).
 *
 *   bun packages/hub/eval/voice/long/make.ts tts <voices dir> <out dir>
 *       texts.json through every piper voice in <voices dir> (`piper` and `ffmpeg` on the PATH),
 *       sentence by sentence, then clips of about 10, 25, 45, 90 and 180 s: with pauses between
 *       sentences (0.9–2.2 s, a person thinking) or without (0.12 s, read straight through),
 *       at the board's level with room noise (`roomMix`), and once more with background noise
 *       12 dB under the speech. Writes long.json (id, lang, text, seconds, pauses, noise).
 *   bun packages/hub/eval/voice/long/make.ts human <rows.json> <out dir>
 *       consecutive segments of one reading (Multilingual LibriSpeech / LibriSpeech rows already
 *       fetched as WAV next to rows.json) joined into clips the same way, without added pauses.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readWav, writeWav } from "../../../src/voice/wav.ts";
import { roomMix } from "../make-set.ts";

const RATE = 16_000;
export const LENGTHS = [10, 25, 45, 90, 180];

export interface LongClip {
  id: string;
  lang: "de" | "en";
  text: string;
  seconds: number;
  target: number;
  pauses: boolean;
  noise: boolean;
  source: string;
}

async function run(cmd: string[], stdin?: string) {
  const p = Bun.spawn(cmd, {
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "ignore",
    stderr: "pipe",
  });
  if ((await p.exited) !== 0) throw new Error(`${cmd[0]}: ${await new Response(p.stderr).text()}`);
}

/** Seeded pink noise (as in make-set.ts), RMS 1. */
function pink(n: number, seed: number): Float32Array {
  let s = seed >>> 0;
  const out = new Float32Array(n);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const w = s / 2 ** 31 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    out[i] = b0 + b1 + b2 + w * 0.1848;
    sum += out[i]! * out[i]!;
  }
  const r = Math.sqrt(sum / n);
  for (let i = 0; i < n; i++) out[i]! /= r;
  return out;
}

/**
 * Background noise `below` dB under the speech's RMS (the RMS of the samples above −50 dBFS,
 * i.e. while someone speaks): pink noise plus a 50 Hz hum with its harmonics at a tenth.
 */
export function addNoise(x: Int16Array, seed: number, below = 12): Int16Array {
  let sum = 0;
  let n = 0;
  const floor = 32768 * 10 ** (-50 / 20);
  for (const v of x)
    if (Math.abs(v) > floor) {
      sum += v * v;
      n++;
    }
  const speechRms = Math.sqrt(sum / Math.max(1, n));
  const g = speechRms * 10 ** (-below / 20);
  const p = pink(x.length, seed);
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    const hum = 0.3 * Math.sin(2 * Math.PI * 50 * t) + 0.15 * Math.sin(2 * Math.PI * 150 * t);
    out[i] = Math.max(-32768, Math.min(32767, Math.round(x[i]! + g * (p[i]! + hum))));
  }
  return out;
}

/** Gaps between sentences (s): a person who stops to think, or one who reads straight on. */
const PAUSES = [1.2, 0.9, 2.2, 1.0, 1.6];
const NO_PAUSE = 0.12;

/** Join sentences (samples, text) until `target` s; repeats from the start if it runs out. */
export function build(
  parts: { pcm: Int16Array; text: string }[],
  target: number,
  pauses: boolean,
  offset = 0,
) {
  const chunks: Int16Array[] = [];
  const words: string[] = [];
  let len = 0;
  for (let i = 0; len / RATE < target * 0.92 && i < 400; i++) {
    const p = parts[(offset + i) % parts.length]!;
    if (i > 0) {
      const gap = Math.round((pauses ? PAUSES[i % PAUSES.length]! : NO_PAUSE) * RATE);
      chunks.push(new Int16Array(gap));
      len += gap;
    }
    chunks.push(p.pcm);
    words.push(p.text);
    len += p.pcm.length;
  }
  const pcm = new Int16Array(len);
  let at = 0;
  for (const c of chunks) {
    pcm.set(c, at);
    at += c.length;
  }
  return { pcm, text: words.join(" ") };
}

/** Piper's sentence: its leading and trailing silence trimmed to 50 ms. */
function trim(x: Int16Array): Int16Array {
  const t = 200;
  let a = 0;
  let b = x.length;
  while (a < b && Math.abs(x[a]!) < t) a++;
  while (b > a && Math.abs(x[b - 1]!) < t) b--;
  const m = Math.round(0.05 * RATE);
  return x.subarray(Math.max(0, a - m), Math.min(x.length, b + m));
}

async function tts(voices: string, out: string) {
  mkdirSync(out, { recursive: true });
  const texts = JSON.parse(readFileSync(join(import.meta.dir, "texts.json"), "utf8")) as Record<
    "de" | "en",
    string[]
  >;
  const clips: LongClip[] = [];
  let seed = 100;
  for (const v of readdirSync(voices).filter((f) => f.endsWith(".onnx"))) {
    const lang = v.slice(0, 2) as "de" | "en";
    const voice = v.replace(/\.onnx$/, "");
    const parts: { pcm: Int16Array; text: string }[] = [];
    for (const [i, text] of texts[lang].entries()) {
      const raw = join(out, `s_${voice}_${i}.raw.wav`);
      const res = join(out, `s_${voice}_${i}.wav`);
      await run(["piper", "-m", join(voices, v), "-f", raw], text);
      await run([
        "ffmpeg",
        "-loglevel",
        "error",
        "-y",
        "-i",
        raw,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        res,
      ]);
      parts.push({ pcm: trim(readWav(readFileSync(res))), text });
      rmSync(raw);
      rmSync(res);
    }
    const total = parts.reduce((s, p) => s + p.pcm.length, 0) / RATE;
    console.log(`${voice}: ${parts.length} sentences, ${total.toFixed(0)} s`);
    for (const target of LENGTHS)
      for (const pauses of [true, false]) {
        const { pcm, text } = build(parts, target, pauses);
        const room = roomMix(pcm, seed++);
        for (const noise of [false, true]) {
          const x = noise ? addNoise(room, seed++) : room;
          const id = `${voice}_${target}_${pauses ? "p" : "c"}_${noise ? "n" : "q"}`;
          writeFileSync(join(out, `${id}.wav`), writeWav(x));
          clips.push({
            id,
            lang,
            text,
            seconds: x.length / RATE,
            target,
            pauses,
            noise,
            source: `piper ${voice}`,
          });
        }
      }
  }
  writeFileSync(join(out, "long.json"), JSON.stringify(clips, null, 1));
}

/** rows.json: [{file, text, lang, reader}] in reading order. */
function human(rows: string, out: string) {
  const list = JSON.parse(readFileSync(rows, "utf8")) as {
    file: string;
    text: string;
    lang: "de" | "en";
    reader: string;
  }[];
  const dir = rows.replace(/[^/]+$/, "");
  const clips: LongClip[] = [];
  let seed = 900;
  for (const reader of [...new Set(list.map((r) => r.reader))]) {
    const mine = list.filter((r) => r.reader === reader);
    const parts = mine.map((r) => ({
      pcm: trim(readWav(readFileSync(join(dir, r.file)))),
      text: r.text,
    }));
    const lang = mine[0]!.lang;
    const total = parts.reduce((s, p) => s + p.pcm.length, 0) / RATE;
    for (const target of LENGTHS.filter((t) => t <= total * 1.05)) {
      const { pcm, text } = build(parts, target, false);
      // Natural gaps between the segments: 0.35 s (the segments are cut from one reading).
      const id = `human_${reader}_${target}`;
      const x = roomMix(pcm, seed++);
      writeFileSync(join(out, `${id}.wav`), writeWav(x));
      clips.push({
        id,
        lang,
        text,
        seconds: x.length / RATE,
        target,
        pauses: false,
        noise: false,
        source: `human ${reader}`,
      });
    }
  }
  writeFileSync(join(out, "human.json"), JSON.stringify(clips, null, 1));
}

if (import.meta.main) {
  const [what, a, b] = process.argv.slice(2);
  if (what === "tts" && a && b) await tts(a, b);
  else if (what === "human" && a && b) human(a, b);
  else console.error("usage: make.ts tts <voices> <out> | human <rows.json> <out>");
}
