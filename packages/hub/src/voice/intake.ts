import { AUDIO_RATE, chunkError, decodeChunk, type AudioFormat } from "@openshrimp/protocol";

/**
 * The audio intake (epic #102): per device connection, the audio chunks between `listen-start`
 * and `listen-end`, put back in order. Memory only: audio is never written anywhere.
 *
 * - **In order:** a chunk that comes early waits (up to `REORDER_WINDOW` chunks) for the ones
 *   before it; past that, the missing ones are counted as a gap and skipped. A chunk older than
 *   what was already taken (a repeat) is dropped. Gaps are counted and logged, never fatal: the
 *   rest of the sentence still counts. (Over TCP nothing comes out of order; a GATT link later
 *   might.)
 * - **The start-up click:** the first `DROP_START_MS` of every utterance are dropped (the codec
 *   clicks when the capture starts: spike #88 saw −6 dBFS in the first 100 ms). The user is
 *   still finishing the double press then.
 * - **The cap:** at most `MAX_UTTERANCE_MS` of audio are kept; past it the chunks are dropped
 *   and the caller tells the device to stop (`stop` `cap`). The audio so far still goes out on
 *   `listen-end`: a sentence is sent only when the person presses (the user's decision).
 */

/** Audio kept per utterance at most (30 s: a spoken request, not a dictation). */
export const MAX_UTTERANCE_MS = 30_000;
/** Dropped from the start of every utterance: the codec's start-up click. */
export const DROP_START_MS = 100;
/** Chunks that may arrive ahead of a missing one before it is given up as a gap. */
export const REORDER_WINDOW = 8;

const MAX_SAMPLES = (MAX_UTTERANCE_MS / 1000) * AUDIO_RATE;
const DROP_SAMPLES = (DROP_START_MS / 1000) * AUDIO_RATE;

export interface Utterance {
  format: AudioFormat;
  /** 16-bit mono samples at `AUDIO_RATE`, the start-up click dropped. */
  samples: Int16Array;
  /** Chunks taken in, in order. */
  chunks: number;
  /** Chunks that never came (sequence numbers skipped). */
  missing: number;
  /** Chunks that came twice or too late. */
  late: number;
  /** Chunks past the cap. */
  overCap: number;
  /** Chunks that were not well-formed audio of the format (dropped). */
  bad: number;
}

/** What `push` did with a chunk; `capped` comes once, with the first chunk past the cap. */
export type PushResult = "taken" | "capped" | "dropped";

export class Assembly {
  private next = 0;
  private readonly early = new Map<number, Uint8Array>();
  private readonly parts: Int16Array[] = [];
  private kept = 0;
  private toDrop = DROP_SAMPLES;
  private readonly stats = { chunks: 0, missing: 0, late: 0, overCap: 0, bad: 0 };

  constructor(readonly format: AudioFormat) {}

  /** Audio kept so far, in ms. */
  get ms(): number {
    return Math.round((this.kept / AUDIO_RATE) * 1000);
  }

  get capped(): boolean {
    return this.kept >= MAX_SAMPLES;
  }

  push(seq: number, audio: Uint8Array): PushResult {
    if (chunkError(this.format, audio)) {
      this.stats.bad++;
      return "dropped";
    }
    if (seq < this.next || this.early.has(seq)) {
      this.stats.late++;
      return "dropped";
    }
    const wasCapped = this.capped;
    // The audio is a view into the transport's buffer: keep a copy until its turn.
    this.early.set(seq, audio.slice());
    this.drain(false);
    if (this.early.size > REORDER_WINDOW) this.drain(true);
    if (!wasCapped && this.capped) return "capped";
    return wasCapped ? "dropped" : "taken";
  }

  /** Everything, in order (the rest of what waited is taken, the holes counted). */
  finish(): Utterance {
    while (this.early.size) this.drain(true);
    const samples = new Int16Array(this.kept);
    let at = 0;
    for (const p of this.parts) {
      samples.set(p, at);
      at += p.length;
    }
    this.parts.length = 0;
    return { format: this.format, samples, ...this.stats };
  }

  /** Take the chunks that are next in line; with `skip`, jump over a hole to the oldest waiting. */
  private drain(skip: boolean) {
    if (skip && !this.early.has(this.next)) {
      const oldest = Math.min(...this.early.keys());
      this.stats.missing += oldest - this.next;
      this.next = oldest;
    }
    for (let audio = this.early.get(this.next); audio; audio = this.early.get(this.next)) {
      this.early.delete(this.next);
      this.next++;
      this.take(audio);
    }
  }

  private take(audio: Uint8Array) {
    this.stats.chunks++;
    let s = decodeChunk(this.format, audio);
    if (this.toDrop > 0) {
      const n = Math.min(this.toDrop, s.length);
      this.toDrop -= n;
      s = s.subarray(n);
    }
    const room = MAX_SAMPLES - this.kept;
    if (room <= 0) {
      this.stats.overCap++;
      return;
    }
    if (s.length > room) s = s.subarray(0, room);
    if (s.length) {
      this.parts.push(s);
      this.kept += s.length;
    }
  }
}
