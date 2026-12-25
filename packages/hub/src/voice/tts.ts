import { cpus } from "node:os";
import { join } from "node:path";

import { workerEnv } from "./speech.ts";
import { isPlaybackVoice, VOICE_FILES, voicePaths, voiceReady } from "./tts-model.ts";
import type { PlaybackVoice } from "./tts-model.ts";
import { findEspeak, phonemize, type Phonemes } from "./tts-phonemes.ts";

/**
 * Text to speech on this machine, for spoken replies: Piper voices through sherpa-onnx in a warm
 * worker process (tts-worker.ts), the phonemes from espeak-ng (tts-phonemes.ts).
 *
 * `warm()` loads a voice ahead of its first use; the worker stops after `idleMs` without use, and
 * the next use starts it again. Nothing here logs, and no error carries the text.
 */

/** The longest text one call takes (characters): about two and a half minutes of speech. */
export const TTS_TEXT_MAX = 2_000;
/** The longest audio one call gives (bytes: four minutes). */
export const TTS_AUDIO_MAX = 4 * 60 * 16_000 * 2;
/** Calls waiting or running at a time; one more is refused. */
export const TTS_QUEUE_MAX = 4;
/** Voices loaded at a time (a German and an English one); a third starts the worker anew. */
export const TTS_LOADED_MAX = 2;
export const TTS_IDLE_MS = 10 * 60_000;
export const TTS_WORKER_SCRIPT = join(import.meta.dir, "tts-worker.ts");
const LOAD_TIMEOUT_MS = 30_000;
const SPEAK_TIMEOUT_MS = 60_000;

export interface LocalTtsOptions {
  idleMs?: number;
  loadTimeoutMs?: number;
  speakTimeoutMs?: number;
  /** Tests: another worker, environment, and files check. */
  script?: string;
  env?: Record<string, string | undefined>;
  hasFiles?: (voice: PlaybackVoice) => boolean;
}

interface Call {
  id: number;
  pcm: Uint8Array[];
  bytes: number;
  resolve: (pcm: Uint8Array[]) => void;
  reject: (e: Error) => void;
}

interface Worker {
  child: Bun.Subprocess<"pipe", "pipe", "ignore">;
  loaded: Set<PlaybackVoice>;
  call: Call | null;
}

export class LocalTts {
  private worker: Worker | null = null;
  /** The end of the queue: one load or synthesis at a time. */
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private jobs = 0;
  /** `stop()` moves it on: what was queued before then is refused. */
  private era = 0;
  private nextId = 1;
  private readonly warming = new Set<PlaybackVoice>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly opts: LocalTtsOptions = {},
  ) {}

  /** The voice can speak: its files are there, and so is espeak-ng. */
  ready(voice: string): boolean {
    return isPlaybackVoice(voice) && this.hasFiles(voice) && this.espeak() !== null;
  }

  /** Load the voice ahead of use; returns at once, and a failure shows at the next synthesis. */
  warm(voice: string): void {
    if (!isPlaybackVoice(voice) || this.warming.has(voice) || !this.ready(voice)) return;
    this.warming.add(voice);
    void this.enqueue(() => this.load(voice))
      .catch(() => {})
      .finally(() => this.warming.delete(voice));
  }

  /** The text as raw 16-bit little-endian mono PCM at 16 kHz. */
  async synthesize(voice: string, text: string): Promise<Uint8Array> {
    if (!isPlaybackVoice(voice)) throw new Error("no such playback voice");
    if (!this.hasFiles(voice))
      throw new Error("the playback voice is not set up (openshrimp voice playback-setup)");
    const espeak = this.espeak();
    if (!espeak) throw new Error("spoken replies need the program espeak-ng");
    if (text.length > TTS_TEXT_MAX)
      throw new Error(`the text to speak is longer than ${TTS_TEXT_MAX} characters`);
    if (this.waiting >= TTS_QUEUE_MAX) throw new Error("too many replies are waiting to be spoken");
    this.waiting++;
    try {
      return await this.enqueue(async (current) => {
        // Both at once, but the load is always waited for: the worker takes one request at a time.
        const phonemes = phonemize(espeak, VOICE_FILES[voice].language, text);
        phonemes.catch(() => {});
        await this.load(voice);
        const sentences = await phonemes;
        if (!current()) throw stopped();
        return this.speak(voice, sentences);
      });
    } finally {
      this.waiting--;
    }
  }

  /** Stop the worker and drop what is queued. A later call starts it again. */
  stop(): void {
    this.era++;
    this.clearIdle();
    this.endWorker(stopped());
  }

  private hasFiles(voice: PlaybackVoice): boolean {
    return this.opts.hasFiles?.(voice) ?? voiceReady(this.dataDir, voice);
  }

  private espeak(): string | null {
    return findEspeak(this.opts.env);
  }

  private enqueue<T>(job: (current: () => boolean) => Promise<T>): Promise<T> {
    const era = this.era;
    const current = () => era === this.era;
    this.jobs++;
    this.clearIdle();
    const run = this.tail
      .then(() => {
        if (!current()) throw stopped();
        return job(current);
      })
      .finally(() => {
        if (--this.jobs === 0) this.startIdle();
      });
    this.tail = run.catch(() => {});
    return run;
  }

  private async load(voice: PlaybackVoice): Promise<void> {
    if (this.worker?.loaded.has(voice)) return;
    // The addon frees a voice only with its process.
    if (this.worker && this.worker.loaded.size >= TTS_LOADED_MAX) this.endWorker(stopped());
    const w = this.worker ?? this.start();
    const { model, tokens } = voicePaths(this.dataDir, voice);
    const threads = Math.max(1, Math.min(4, cpus().length - 1));
    await this.request(
      w,
      { op: "load", voice, model, tokens, threads },
      this.opts.loadTimeoutMs ?? LOAD_TIMEOUT_MS,
    );
    w.loaded.add(voice);
  }

  private async speak(voice: PlaybackVoice, phonemes: Phonemes): Promise<Uint8Array> {
    const w = this.worker;
    if (!w) throw new Error("the playback worker is gone");
    const pcm = phonemes.length
      ? await this.request(
          w,
          { op: "speak", voice, phonemes },
          this.opts.speakTimeoutMs ?? SPEAK_TIMEOUT_MS,
        )
      : [];
    if (!pcm.length) throw new Error("nothing in the text can be spoken");
    return new Uint8Array(Buffer.concat(pcm));
  }

  private start(): Worker {
    const child = Bun.spawn([process.execPath, this.opts.script ?? TTS_WORKER_SCRIPT], {
      stdin: "pipe",
      stdout: "pipe",
      // Never read: the native code may print what it was given.
      stderr: "ignore",
      env: workerEnv(this.opts.env),
    });
    const w: Worker = { child, loaded: new Set(), call: null };
    this.worker = w;
    void this.read(w);
    void child.exited.then(() => {
      if (this.worker === w) this.endWorker(new Error("the playback worker exited"));
    });
    return w;
  }

  private endWorker(why: Error) {
    const w = this.worker;
    if (!w) return;
    this.worker = null;
    w.child.kill("SIGKILL");
    w.call?.reject(why);
    w.call = null;
  }

  /** One request; the queue sees to it that there is never a second. */
  private async request(w: Worker, body: object, timeoutMs: number): Promise<Uint8Array[]> {
    const id = this.nextId++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Uint8Array[]>((resolve, reject) => {
        w.call = { id, pcm: [], bytes: 0, resolve, reject };
        timer = setTimeout(
          () => this.endWorker(new Error("the playback worker took too long")),
          timeoutMs,
        );
        void w.child.stdin.write(`${JSON.stringify({ id, ...body })}\n`);
        void w.child.stdin.flush();
      });
    } finally {
      clearTimeout(timer);
      w.call = null;
    }
  }

  private async read(w: Worker) {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of w.child.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
          this.onLine(w, buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
        // One sentence in base64 is far smaller than the longest audio.
        if (buffer.length > TTS_AUDIO_MAX) throw new Error("too much");
      }
    } catch {
      if (this.worker === w) this.endWorker(new Error("the playback worker failed"));
    }
  }

  private onLine(w: Worker, line: string) {
    let m: { id?: number; ok?: boolean; pcm?: string; error?: string };
    try {
      m = JSON.parse(line) as typeof m;
    } catch {
      return;
    }
    const call = w.call;
    if (!call || m.id !== call.id) return;
    if (typeof m.pcm === "string") {
      const pcm = Buffer.from(m.pcm, "base64");
      call.bytes += pcm.length;
      if (call.bytes > TTS_AUDIO_MAX)
        return this.endWorker(new Error("the spoken reply is too long"));
      call.pcm.push(pcm);
    } else if (m.ok === true) call.resolve(call.pcm);
    else call.reject(new Error(m.error ?? "the playback worker failed"));
  }

  private startIdle() {
    if (!this.worker) return;
    this.clearIdle();
    this.idleTimer = setTimeout(() => this.stop(), this.opts.idleMs ?? TTS_IDLE_MS);
    this.idleTimer.unref();
  }

  private clearIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

const stopped = () => new Error("spoken replies were stopped");
