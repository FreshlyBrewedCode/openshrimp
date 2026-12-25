/**
 * Audio on the device link (epic #102): capture and playback frames.
 *
 * JSON stays for everything else, control included: the device opens an utterance with the
 * `listen-start` event (`format`, `rate`), streams audio frames while the user speaks, and closes
 * it with `listen-end` (send) or `talk` `dismiss` (throw away). The hub may answer `stop` (stop
 * streaming). A text frame is always JSON; a binary capture frame is:
 *
 *   offset  bytes  content
 *   0       1      the frame kind: 0x01 = an audio chunk (device to hub)
 *   1       4      the chunk's sequence number, unsigned little-endian: 0 for the first chunk
 *                  after `listen-start`, then +1 per chunk
 *   5       n      the audio, in the `format` the `listen-start` named:
 *                  - `pcm16`: signed 16-bit little-endian samples, mono (n even)
 *                  - `ima-adpcm`: one self-contained IMA ADPCM block (below)
 *
 * The rate is 16 kHz (the only one so far); a chunk is any length up to `MAX_AUDIO_FRAME` bytes
 * in all (20 ms is 640 bytes of PCM or 164 of ADPCM; batching 40 ms halves the packet rate).
 *
 * **IMA ADPCM block** (4:1, ~1 % CPU on the C6, measured in spike #88): a 4-byte header with the
 * encoder's state *before* the block's first sample (predictor: signed 16-bit little-endian;
 * step index 0–88: one byte; one byte 0), then the samples as 4-bit codes, two to a byte, the
 * earlier sample in the low nibble. `2 × (n − 4)` samples. The step and index tables are the
 * standard IMA ones (`STEPS`, `INDEX_ADJUST`). Every block carries its own state, so a lost
 * chunk costs only its own 20 ms, never the rest of the utterance.
 */

/** The frame kind of an audio chunk (byte 0 of a binary frame). */
export const AUDIO_FRAME = 0x01;
/** The other direction, encrypted links only. Sequence zero starts a new utterance.
 * A header alone drains the queue at the next sequence or discards it at PLAYBACK_STOP. */
export const PLAYBACK_STOP = 0xffff_ffff;
export const PLAYBACK_BYTES = 640; // 20 ms, 16 kHz, mono signed 16-bit little-endian

export function playbackFrame(seq: number, pcm?: Uint8Array): Uint8Array {
  if (
    !Number.isInteger(seq) ||
    seq < 0 ||
    seq > PLAYBACK_STOP ||
    (pcm ? pcm.length !== PLAYBACK_BYTES || seq === PLAYBACK_STOP : seq === 0)
  )
    throw new RangeError("invalid playback frame");
  const frame = new Uint8Array(AUDIO_HEADER_BYTES + (pcm?.length ?? 0));
  frame[0] = 0x03;
  new DataView(frame.buffer).setUint32(1, seq, true);
  if (pcm) frame.set(pcm, AUDIO_HEADER_BYTES);
  return frame;
}

/** Bytes before the audio: the kind and the sequence number. */
export const AUDIO_HEADER_BYTES = 5;
/** The largest binary frame a device sends (header included); the hub drops bigger ones. */
export const MAX_AUDIO_FRAME = 4096;
/** The audio formats a device may name in `listen-start`. */
export const AUDIO_FORMATS = ["pcm16", "ima-adpcm"] as const;
export type AudioFormat = (typeof AUDIO_FORMATS)[number];
/** The one sample rate so far (Hz). */
export const AUDIO_RATE = 16_000;
/** Bytes of an IMA ADPCM block's header. */
export const ADPCM_HEADER_BYTES = 4;

export type AudioChunk = { seq: number; audio: Uint8Array };
export type ParsedFrame = { ok: true; chunk: AudioChunk } | { ok: false; error: string };

/** One audio chunk as it goes on the wire. */
export function encodeAudioFrame(seq: number, audio: Uint8Array): Uint8Array {
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xffff_ffff)
    throw new RangeError(`a sequence number is 0 to 2^32 − 1, not ${seq}`);
  if (AUDIO_HEADER_BYTES + audio.length > MAX_AUDIO_FRAME)
    throw new RangeError(`an audio frame is at most ${MAX_AUDIO_FRAME} bytes`);
  const out = new Uint8Array(AUDIO_HEADER_BYTES + audio.length);
  out[0] = AUDIO_FRAME;
  new DataView(out.buffer).setUint32(1, seq, true);
  out.set(audio, AUDIO_HEADER_BYTES);
  return out;
}

/** Parse one binary frame from a device. The audio is a view into `bytes` (no copy). */
export function parseBinaryFrame(bytes: Uint8Array): ParsedFrame {
  if (bytes.length > MAX_AUDIO_FRAME)
    return { ok: false, error: `a binary frame is at most ${MAX_AUDIO_FRAME} bytes` };
  if (bytes.length < AUDIO_HEADER_BYTES) return { ok: false, error: "a binary frame too short" };
  if (bytes[0] !== AUDIO_FRAME)
    return { ok: false, error: `unknown binary frame kind 0x${bytes[0]!.toString(16)}` };
  const seq = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, true);
  return { ok: true, chunk: { seq, audio: bytes.subarray(AUDIO_HEADER_BYTES) } };
}

/** Whether `audio` is a well-formed chunk of `format` (PCM: an even length; ADPCM: a header). */
export function chunkError(format: AudioFormat, audio: Uint8Array): string | null {
  if (format === "pcm16") return audio.length % 2 === 0 ? null : "pcm16 audio has an odd length";
  if (audio.length < ADPCM_HEADER_BYTES) return "an ima-adpcm block has no header";
  if (audio[2]! > 88) return "an ima-adpcm block's step index is above 88";
  return null;
}

/** Decode one chunk to 16-bit samples (copies; the input may be reused). */
export function decodeChunk(format: AudioFormat, audio: Uint8Array): Int16Array {
  if (format === "ima-adpcm") return decodeImaAdpcm(audio);
  const out = new Int16Array(audio.length >> 1);
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

/** 16-bit samples as `pcm16` bytes (little-endian). */
export function pcm16Bytes(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i]!, true);
  return out;
}

// ---------- IMA ADPCM ----------

/** The IMA ADPCM step sizes. */
export const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73,
  80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494,
  544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499,
  2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
  12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
] as const;
/** How a 4-bit code moves the step index. */
export const INDEX_ADJUST = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8] as const;

/** The encoder's (and decoder's) state between samples. */
export interface AdpcmState {
  predictor: number;
  index: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function step(state: AdpcmState, code: number): number {
  const s = STEPS[state.index]!;
  let diff = s >> 3;
  if (code & 4) diff += s;
  if (code & 2) diff += s >> 1;
  if (code & 1) diff += s >> 2;
  state.predictor = clamp(state.predictor + (code & 8 ? -diff : diff), -32768, 32767);
  state.index = clamp(state.index + INDEX_ADJUST[code]!, 0, 88);
  return state.predictor;
}

/** Decode one IMA ADPCM block (header + codes) to `2 × (n − 4)` samples. */
export function decodeImaAdpcm(block: Uint8Array): Int16Array {
  if (block.length < ADPCM_HEADER_BYTES) return new Int16Array(0);
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const state = { predictor: view.getInt16(0, true), index: clamp(block[2]!, 0, 88) };
  const out = new Int16Array((block.length - ADPCM_HEADER_BYTES) * 2);
  for (let i = ADPCM_HEADER_BYTES, o = 0; i < block.length; i++) {
    out[o++] = step(state, block[i]! & 0x0f);
    out[o++] = step(state, block[i]! >> 4);
  }
  return out;
}

/**
 * Encode samples as one IMA ADPCM block, carrying `state` on (a device keeps one state for the
 * whole utterance; each block's header says where it stands). An odd last sample is dropped.
 */
export function encodeImaAdpcm(
  samples: Int16Array,
  state: AdpcmState = { predictor: 0, index: 0 },
): Uint8Array {
  const pairs = samples.length >> 1;
  const out = new Uint8Array(ADPCM_HEADER_BYTES + pairs);
  const view = new DataView(out.buffer);
  view.setInt16(0, state.predictor, true);
  out[2] = state.index;
  out[3] = 0;
  const code = (sample: number) => {
    const s = STEPS[state.index]!;
    let diff = sample - state.predictor;
    let c = 0;
    if (diff < 0) {
      c = 8;
      diff = -diff;
    }
    if (diff >= s) {
      c |= 4;
      diff -= s;
    }
    if (diff >= s >> 1) {
      c |= 2;
      diff -= s >> 1;
    }
    if (diff >= s >> 2) c |= 1;
    step(state, c);
    return c;
  };
  for (let p = 0; p < pairs; p++) {
    const lo = code(samples[2 * p]!);
    const hi = code(samples[2 * p + 1]!);
    out[ADPCM_HEADER_BYTES + p] = lo | (hi << 4);
  }
  return out;
}
