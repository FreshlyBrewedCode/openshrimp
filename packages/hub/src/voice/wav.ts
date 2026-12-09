import { AUDIO_RATE } from "@openshrimp/protocol";

/**
 * WAV files for `openshrimp voice transcribe` and `voice say`: PCM 16-bit (or 8, 24, 32-bit,
 * or 32-bit float), any channel count and rate, read into 16 kHz mono 16-bit samples (channels
 * averaged, the rate changed by linear interpolation: enough for speech). Anything else: convert
 * it first, e.g. `ffmpeg -i in.m4a -ar 16000 -ac 1 out.wav`.
 */
export function readWav(bytes: Uint8Array): Int16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE")
    throw new Error("not a WAV file (RIFF/WAVE)");
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let data: Uint8Array | null = null;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") {
      let format = view.getUint16(body, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the sub-format GUID's first two bytes.
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
      fmt = {
        format,
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === "data") {
      data = bytes.subarray(body, Math.min(bytes.length, body + size));
    }
    at = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error("a WAV file without a fmt or data chunk");
  const { format, channels, rate, bits } = fmt;
  const pcm = format === 1 && [8, 16, 24, 32].includes(bits);
  const float = format === 3 && bits === 32;
  if ((!pcm && !float) || channels < 1 || rate < 1000)
    throw new Error(
      `this WAV is format ${format}, ${bits}-bit: use PCM (convert: ffmpeg -i in.wav -ar 16000 -ac 1 out.wav)`,
    );
  const width = bits / 8;
  const frames = Math.floor(data.length / (width * channels));
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const sample = (i: number): number => {
    const at = i * width;
    if (float) return d.getFloat32(at, true);
    if (bits === 8) return (d.getUint8(at) - 128) / 128;
    if (bits === 16) return d.getInt16(at, true) / 32768;
    if (bits === 24) return ((d.getUint8(at + 2) << 24) | (d.getUint16(at, true) << 8)) / 2 ** 31;
    return d.getInt32(at, true) / 2 ** 31;
  };
  const mono = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += sample(f * channels + c);
    mono[f] = sum / channels;
  }
  const n = Math.floor((frames * AUDIO_RATE) / rate);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * rate) / AUDIO_RATE;
    const j = Math.floor(x);
    const a = mono[j] ?? 0;
    const b = mono[j + 1] ?? a;
    const v = a + (b - a) * (x - j);
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32768)));
  }
  return out;
}

/** 16 kHz mono 16-bit samples as a WAV file (tests make their clips with it). */
export function writeWav(samples: Int16Array, rate = AUDIO_RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, samples[i]!, true);
  return out;
}
