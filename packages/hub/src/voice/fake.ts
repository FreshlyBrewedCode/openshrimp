import type { SpeechState, SpeechToText, TranscribeOptions, Transcript } from "./speech.ts";

/**
 * A speech to text for tests and CI (no model, no native code): "speech" is any audio louder
 * than `threshold` (peak), and its text comes from `text` (a fixed sentence, or a function of
 * the samples). Silence gives no speech and an empty text, like the real detector.
 */
export class FakeSpeech implements SpeechToText {
  private status: SpeechState = "off";
  /** Every transcription asked for, with the samples it got. */
  readonly calls: Int16Array[] = [];
  /** The hot words each transcription got. */
  readonly hotwords: (readonly string[] | undefined)[] = [];
  warms = 0;
  loads = 0;
  stops = 0;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly opts: {
      text?: string | ((samples: Int16Array) => string);
      threshold?: number;
      /** A load that waits on this (tests hold it to see the loading state). */
      load?: () => Promise<void>;
      /** Make the next transcriptions fail. */
      fail?: () => boolean;
      setUp?: boolean;
    } = {},
  ) {
    if (opts.setUp === false) this.status = "not-set-up";
  }

  state(): SpeechState {
    return this.status;
  }

  warm() {
    this.warms++;
    this.ensure().catch(() => {});
  }

  async transcribe(samples: Int16Array, opts: TranscribeOptions = {}): Promise<Transcript> {
    this.calls.push(samples);
    this.hotwords.push(opts.hotwords);
    await this.ensure();
    if (this.opts.fail?.()) throw new Error("the fake failed");
    let peak = 0;
    for (const s of samples) peak = Math.max(peak, Math.abs(s));
    const speech = peak > (this.opts.threshold ?? 1000);
    const t = this.opts.text ?? "remind me to call the dentist at three";
    return {
      text: speech ? (typeof t === "function" ? t(samples) : t) : "",
      speech,
      speechMs: speech ? Math.round((samples.length / 16000) * 1000) : 0,
      decodeMs: 1,
    };
  }

  async stop() {
    this.stops++;
    if (this.status !== "not-set-up") this.status = "off";
    this.loading = null;
  }

  private ensure(): Promise<void> {
    if (this.status === "not-set-up") return Promise.reject(new Error("voice is not set up"));
    if (!this.loading) {
      this.loads++;
      this.status = "loading";
      this.loading = (this.opts.load?.() ?? Promise.resolve()).then(() => {
        this.status = "ready";
      });
    }
    return this.loading;
  }
}
