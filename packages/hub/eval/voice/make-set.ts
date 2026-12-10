/**
 * Build the German/English test set for speech to text (see README.md): never into the repo.
 *
 *   bun packages/hub/eval/voice/make-set.ts cv <lang> <count> <out dir>
 *       short Common Voice 17.0 clips (CC0), one per speaker, through the datasets-server
 *       rows API (no full download); writes <lang>.mp3 files and cv-<lang>.json
 *   bun packages/hub/eval/voice/make-set.ts piper <voices dir> <out dir> [<list>.json]
 *       sentences.json (or another list next to it: apps.json, words.json) through every piper
 *       voice in <voices dir> (`piper` and `ffmpeg` on the PATH: nix shell nixpkgs#piper-tts
 *       nixpkgs#ffmpeg), at a board-like level with room noise
 *   bun packages/hub/eval/voice/make-set.ts wav <dir>
 *       every .mp3 and .ogg in <dir> to 16 kHz mono 16-bit WAV (ffmpeg), the source removed
 *   bun packages/hub/eval/voice/make-set.ts noise <sources dir> <out dir>
 *       the "no speech" set for the voice detector: generated clicks, taps, bursts and typing,
 *       plus 3 s cuts of every .wav in <sources dir> (public-domain keyboard and cough
 *       recordings: README.md), at two levels with the room noise; writes noise.json
 *
 * The manifest of each part (`*.json`: id, lang, text, source) sits next to the clips;
 * `eval.ts` reads them all.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readWav, writeWav } from "../../src/voice/wav.ts";

export interface Clip {
  id: string;
  lang: "de" | "en";
  text: string;
  source: string;
  /**
   * cv: Common Voice; tts: sentences.json; apps: apps.json (names the hub knows); words:
   * words.json (one word); noise: no speech at all (`text` is empty).
   */
  kind: "cv" | "tts" | "apps" | "words" | "noise";
}

const RATE = 16_000;

async function run(cmd: string[], stdin?: string) {
  const p = Bun.spawn(cmd, {
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "ignore",
    stderr: "pipe",
  });
  const code = await p.exited;
  if (code !== 0) throw new Error(`${cmd[0]} failed: ${await new Response(p.stderr).text()}`);
}

async function cv(lang: "de" | "en", count: number, out: string) {
  const seen = new Set<string>();
  const clips: Clip[] = [];
  for (let offset = 0; clips.length < count && offset < 6000; offset += 100) {
    const q = new URLSearchParams({
      dataset: "fixie-ai/common_voice_17_0",
      config: lang,
      split: "test",
      offset: String(offset),
      length: "100",
    });
    const res = await fetch(`https://datasets-server.huggingface.co/rows?${q}`);
    if (!res.ok) throw new Error(`rows API answered ${res.status}`);
    const j = (await res.json()) as {
      rows: { row: Record<string, unknown> & { audio: { src: string }[] } }[];
    };
    for (const { row } of j.rows) {
      const text = String(row.sentence);
      const words = text.split(/\s+/).length;
      // Short, validated, one clip per speaker.
      if (words < 3 || words > 9 || Number(row.down_votes) > 0 || Number(row.up_votes) < 2)
        continue;
      if (seen.has(String(row.client_id))) continue;
      seen.add(String(row.client_id));
      const id = `cv_${lang}_${String(clips.length).padStart(3, "0")}`;
      const audio = await fetch(row.audio[0]!.src);
      writeFileSync(join(out, `${id}.mp3`), new Uint8Array(await audio.arrayBuffer()));
      clips.push({
        id,
        lang,
        text,
        kind: "cv",
        source: `Common Voice 17.0 ${lang} test (CC0-1.0): ${basename(String(row.path))}`,
      });
      if (clips.length >= count) break;
    }
  }
  writeFileSync(join(out, `cv-${lang}.json`), JSON.stringify(clips, null, 1));
  console.log(`${clips.length} ${lang} clips`);
}

async function toWav(dir: string) {
  for (const f of readdirSync(dir).filter((f) => /\.(mp3|ogg)$/.test(f))) {
    const wav = join(dir, f.replace(/\.(mp3|ogg)$/, ".wav"));
    await run(
      ["ffmpeg", "-loglevel", "error", "-y", "-i", join(dir, f), "-ac", "1"].concat([
        "-ar",
        String(RATE),
        "-c:a",
        "pcm_s16le",
        wav,
      ]),
    );
    rmSync(join(dir, f));
  }
}

/** Deterministic pink-ish noise (Paul Kellet's filter on a seeded white source). */
function pinkNoise(n: number, seed: number): Float32Array {
  let s = seed >>> 0;
  const white = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
  const out = new Float32Array(n);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = white();
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    out[i] = b0 + b1 + b2 + w * 0.1848;
  }
  return out;
}

const db = (x: number) => 10 ** (x / 20);

/**
 * The board's level (spike #88 at 37.5 dB gain: speech peaks about −28 dBFS, the room −62):
 * speech peak at −26 dBFS, pink room noise at −60 dBFS RMS, 0.4 s of room before and after.
 */
export function roomMix(speech: Int16Array, seed: number, peakDb = -26): Int16Array {
  const pad = Math.round(0.4 * RATE);
  let peak = 1;
  for (const v of speech) peak = Math.max(peak, Math.abs(v));
  const gain = (db(peakDb) * 32768) / peak;
  const noise = pinkNoise(speech.length + 2 * pad, seed);
  let rms = 0;
  for (const v of noise) rms += v * v;
  rms = Math.sqrt(rms / noise.length);
  const ng = (db(-60) * 32768) / rms;
  const out = new Int16Array(noise.length);
  for (let i = 0; i < out.length; i++) {
    const s = i >= pad && i < pad + speech.length ? speech[i - pad]! * gain : 0;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(s + noise[i]! * ng)));
  }
  return out;
}

async function piper(voices: string, out: string, list = "sentences.json") {
  const sentences = JSON.parse(readFileSync(join(import.meta.dir, list), "utf8")) as Record<
    "de" | "en",
    string[]
  >;
  const set = list.replace(/\.json$/, "");
  const clips: Clip[] = [];
  let seed = 1;
  for (const v of readdirSync(voices).filter((f) => f.endsWith(".onnx"))) {
    const lang = v.slice(0, 2) as "de" | "en";
    const voice = v.replace(/\.onnx$/, "");
    for (const [i, text] of sentences[lang].entries()) {
      const id = `${set === "sentences" ? "tts" : set}_${voice}_${String(i).padStart(2, "0")}`;
      const raw = join(out, `${id}.raw.wav`);
      const resampled = join(out, `${id}.16k.wav`);
      await run(["piper", "-m", join(voices, v), "-f", raw], text);
      await run(
        ["ffmpeg", "-loglevel", "error", "-y", "-i", raw, "-ac", "1"].concat([
          "-ar",
          String(RATE),
          "-c:a",
          "pcm_s16le",
          resampled,
        ]),
      );
      const mixed = roomMix(readWav(readFileSync(resampled)), seed++);
      writeFileSync(join(out, `${id}.wav`), writeWav(mixed));
      rmSync(raw);
      rmSync(resampled);
      const kind = (set === "sentences" ? "tts" : set) as Clip["kind"];
      clips.push({ id, lang, text, kind, source: `piper ${voice}` });
    }
    console.log(`${voice}: ${sentences[lang].length} clips`);
  }
  writeFileSync(
    join(out, `${set === "sentences" ? "tts" : set}.json`),
    JSON.stringify(clips, null, 1),
  );
}

/** A seeded random source in [-1, 1). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

/** Generated sounds that are not speech (as samples in [-1, 1], before the level is set). */
function generated(): Record<string, Float32Array> {
  const r = rng(7);
  const at = (secs: number) => new Float32Array(Math.round(secs * RATE));
  const transient = (out: Float32Array, start: number, ms: number, decay: number) => {
    const n = Math.round((ms / 1000) * RATE);
    let lp = 0;
    for (let i = 0; i < n && start + i < out.length; i++) {
      lp = 0.6 * lp + 0.4 * r(); // a little low-passed: a key, not a pure impulse
      out[start + i]! += lp * Math.exp(-i / (decay * RATE));
    }
  };
  const click = at(1.5);
  transient(click, RATE / 2, 4, 0.001);
  const twoClicks = at(1.5);
  transient(twoClicks, RATE / 2, 4, 0.001);
  transient(twoClicks, RATE / 2 + 2400, 4, 0.001);
  const tap = at(1.5); // a knock on the desk: a decaying 110 Hz thump
  for (let i = 0; i < 0.08 * RATE; i++)
    tap[RATE / 2 + i] = Math.sin((2 * Math.PI * 110 * i) / RATE) * Math.exp(-i / (0.015 * RATE));
  const burst = (ms: number) => {
    const b = at(1.5);
    const n = Math.round((ms / 1000) * RATE);
    for (let i = 0; i < n; i++) b[RATE / 2 + i] = r() * Math.sin((Math.PI * i) / n);
    return b;
  };
  const typing = (keys: number, seed: number) => {
    const t = at(3);
    const k = rng(seed);
    let pos = Math.round(0.3 * RATE);
    for (let i = 0; i < keys && pos < t.length - RATE / 10; i++) {
      transient(t, pos, 6, 0.002);
      transient(t, pos + Math.round((0.06 + 0.03 * k()) * RATE), 4, 0.0015); // the key's release
      pos += Math.round((0.12 + 0.08 * (k() + 1)) * RATE);
    }
    return t;
  };
  // A breath or a sigh: low-passed noise with a slow swell.
  const breath = at(2);
  let lp = 0;
  for (let i = 0; i < 0.8 * RATE; i++) {
    lp = 0.97 * lp + 0.03 * r();
    breath[RATE / 2 + i] = lp * Math.sin((Math.PI * i) / (0.8 * RATE));
  }
  return {
    room: at(3),
    click,
    "two-clicks": twoClicks,
    tap,
    "burst-100ms": burst(100),
    "burst-300ms": burst(300),
    "typing-slow": typing(8, 3),
    "typing-fast": typing(16, 5),
    breath,
  };
}

/** The "no speech" set: generated sounds and cuts of real recordings, at two levels. */
function noise(sources: string, out: string) {
  const clips: Clip[] = [];
  const sounds: [string, Int16Array, string][] = [];
  for (const [name, s] of Object.entries(generated()))
    sounds.push([name, Int16Array.from(s, (v) => Math.round(v * 16000)), "generated"]);
  for (const f of readdirSync(sources).filter((f) => f.endsWith(".wav"))) {
    const all = readWav(readFileSync(join(sources, f)));
    const cut = 3 * RATE;
    for (let i = 0, k = 0; i + RATE <= all.length && k < 4; i += cut, k++)
      sounds.push([
        `${f.replace(/\.wav$/, "")}-${k}`,
        all.slice(i, Math.min(all.length, i + cut)),
        `Wikimedia Commons ${f.replace(/\.wav$/, ".ogg")}`,
      ]);
  }
  let seed = 1000;
  for (const [name, s, source] of sounds)
    // The board's speech level, and 10 dB louder (a key or a cough right next to it). The
    // silent room clip has no level to set.
    for (const level of name === "room" ? [-26] : [-26, -16]) {
      const id = `noise_${name}_${-level}`;
      writeFileSync(join(out, `${id}.wav`), writeWav(roomMix(s, seed++, level)));
      clips.push({ id, lang: "de", text: "", kind: "noise", source: `${source} at ${level} dBFS` });
    }
  writeFileSync(join(out, "noise.json"), JSON.stringify(clips, null, 1));
  console.log(`${clips.length} noise clips`);
}

if (import.meta.main) {
  const [what, a, b, c] = process.argv.slice(2);
  if (what === "cv" && (a === "de" || a === "en") && b && c) await cv(a, Number(b), c);
  else if (what === "piper" && a && b) await piper(a, b, c);
  else if (what === "wav" && a) await toWav(a);
  else if (what === "noise" && a && b) noise(a, b);
  else {
    console.error(
      "usage: make-set.ts cv <de|en> <count> <out> | piper <voices> <out> [list] | wav <dir> | noise <sources> <out>",
    );
    process.exit(2);
  }
}
