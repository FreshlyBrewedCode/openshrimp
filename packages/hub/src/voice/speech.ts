import { cpus } from "node:os";
import { join } from "node:path";
import type { Clock, Log } from "../hub.ts";
import { describeLanguage } from "./language.ts";
import type { VoiceModel } from "./model.ts";

/**
 * Speech to text behind one small interface (epic #102): the real one is a warm worker process
 * (sherpa-onnx with the recognizers the language setting needs, `worker.ts`), the fake
 * (`fake.ts`) stands in for tests and CI.
 *
 * **The life cycle** (the user's: "load on the first double press, unload after idle minutes"):
 * `warm()` starts the worker when the overlay opens listening (`listen-start`), so the model
 * loads while the person speaks; it stays loaded while used and stops `idleMs` after the last
 * use (default 10 minutes; `serve --voice-idle`). The first sentence after an idle stop pays the
 * load if it is shorter than the load (measured in the PR).
 */

export interface Transcript {
  /** What was said; empty when nothing was (no speech, or nothing recognized). */
  text: string;
  /** The voice detector heard speech. */
  speech: boolean;
  /** The span of speech that was recognized (ms). */
  speechMs: number;
  /** The detector and the recognizer, without waiting for a load (ms). */
  decodeMs: number;
  /** Which recognizer heard it (`parakeet`, `german`) and what the language detector heard. */
  recognizer?: string;
  detected?: string;
}

export interface TranscribeOptions {
  hotwords?: readonly string[];
}

/** `not-set-up`: no model in the data dir. `off`: set up, not loaded. */
export type SpeechState = "not-set-up" | "off" | "loading" | "ready" | "failed";

export interface SpeechToText {
  state(): SpeechState;
  /** Start loading (when off); returns at once. */
  warm(): void;
  /**
   * 16-bit mono samples at 16 kHz to text. Loads first when needed. `hotwords`: names the hub
   * knows, made likelier (hotwords.ts).
   */
  transcribe(samples: Int16Array, opts?: TranscribeOptions): Promise<Transcript>;
  /** Stop the worker (the hub's shutdown, or idle). */
  stop(): Promise<void>;
}

/** The default idle time before the worker stops. */
export const VOICE_IDLE_MS = 10 * 60_000;
/** The worker's own script. */
export const WORKER_SCRIPT = join(import.meta.dir, "worker.ts");
/** A load or a transcription that takes longer than this has failed (a wedged worker). */
const LOAD_TIMEOUT_MS = 120_000;
const TRANSCRIBE_TIMEOUT_MS = 60_000;

/**
 * Where the worker finds `libstdc++` (sherpa-onnx's prebuilt addon links it; NixOS has none on
 * the default path). The flake's dev shell sets `OPENSHRIMP_VOICE_LIBRARY_PATH`; it reaches the
 * worker's `LD_LIBRARY_PATH` only, never the hub's own (a stray one breaks other nix tools).
 */
export function workerEnv(env: Record<string, string | undefined> = process.env) {
  const extra = env.OPENSHRIMP_VOICE_LIBRARY_PATH;
  if (!extra) return { ...env };
  return {
    ...env,
    LD_LIBRARY_PATH: [extra, env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
  };
}

export interface WorkerSpeechOptions {
  model: VoiceModel;
  clock: Clock;
  log?: Log;
  idleMs?: number;
  /** Recognizer threads (default: 4, or fewer on a smaller machine). */
  threads?: number;
  /** Tests: another script and env. */
  script?: string;
  env?: Record<string, string | undefined>;
}

type Pending = {
  resolve: (r: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  cancel: () => void;
};

interface Proc {
  child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  pending: Map<number, Pending>;
  loaded: Promise<void>;
  gone: boolean;
}

export class WorkerSpeech implements SpeechToText {
  private proc: Proc | null = null;
  private status: SpeechState = "off";
  private nextId = 1;
  private idleTimer: (() => void) | null = null;
  private busy = 0;
  private readonly log: Log;
  /** The last load, for the log and `voice status`. */
  lastLoadMs: number | null = null;
  lastRssMb: number | null = null;

  constructor(private readonly opts: WorkerSpeechOptions) {
    this.log = opts.log ?? (() => {});
  }

  state(): SpeechState {
    return this.status;
  }

  warm() {
    if (!this.proc) this.start();
    this.touch();
  }

  async transcribe(samples: Int16Array, opts: TranscribeOptions = {}): Promise<Transcript> {
    this.busy++;
    this.clearIdle();
    try {
      if (!this.proc) this.start();
      const p = this.proc!;
      await p.loaded;
      const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
      const r = await this.request(
        p,
        {
          op: "transcribe",
          pcm: bytes.toString("base64"),
          ...(opts.hotwords?.length ? { hotwords: opts.hotwords } : {}),
        },
        TRANSCRIBE_TIMEOUT_MS,
      );
      if (typeof r.rss === "number") this.lastRssMb = r.rss;
      return {
        text: String(r.text ?? ""),
        speech: r.speech === true,
        speechMs: Number(r.speechMs ?? 0),
        decodeMs: Number(r.decodeMs ?? 0),
        ...(typeof r.recognizer === "string" ? { recognizer: r.recognizer } : {}),
        ...(typeof r.detected === "string" ? { detected: r.detected } : {}),
      };
    } finally {
      this.busy--;
      this.touch();
    }
  }

  async stop() {
    this.clearIdle();
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    if (this.status !== "failed") this.status = "off";
    p.gone = true;
    for (const w of p.pending.values()) {
      w.cancel();
      w.reject(new Error("the speech worker stopped"));
    }
    p.pending.clear();
    try {
      void p.child.stdin.end();
    } catch {
      // already closed
    }
    const killed = this.opts.clock.later(2000, () => p.child.kill());
    await p.child.exited;
    killed();
  }

  private start() {
    const threads = this.opts.threads ?? Math.max(1, Math.min(4, cpus().length - 1));
    const child = Bun.spawn([process.execPath, this.opts.script ?? WORKER_SCRIPT], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: workerEnv(this.opts.env),
    });
    const p: Proc = { child, pending: new Map(), loaded: Promise.resolve(), gone: false };
    this.proc = p;
    this.status = "loading";
    const m = this.opts.model;
    this.log(`voice: loading speech to text (${describeLanguage(m.language)}; ${threads} threads)`);
    void this.readLines(p, child.stdout, (line) => this.onLine(p, line));
    void this.readLines(p, child.stderr, (line) => {
      if (line.trim()) this.log(`voice worker: ${line.slice(0, 300)}`);
    });
    void child.exited.then((code) => {
      if (p.gone) return;
      p.gone = true;
      for (const w of p.pending.values()) {
        w.cancel();
        w.reject(new Error(`the speech worker exited (${code})`));
      }
      p.pending.clear();
      if (this.proc === p) {
        this.proc = null;
        this.status = "failed";
        this.clearIdle();
      }
      this.log(`voice: the speech worker exited unexpectedly (code ${code})`);
    });
    const t0 = this.opts.clock.now();
    p.loaded = this.request(
      p,
      {
        op: "load",
        language: m.language,
        vad: m.vadFile,
        ...(m.parakeetDir ? { parakeet: m.parakeetDir } : {}),
        ...(m.germanDir ? { german: m.germanDir } : {}),
        ...(m.detectorDir ? { detector: m.detectorDir } : {}),
        threads,
      },
      LOAD_TIMEOUT_MS,
    ).then(
      (r) => {
        this.lastLoadMs = Number(r.loadMs ?? this.opts.clock.now() - t0);
        if (typeof r.rss === "number") this.lastRssMb = r.rss;
        if (this.proc === p) this.status = "ready";
        this.log(
          `voice: speech to text loaded in ${(this.lastLoadMs / 1000).toFixed(1)} s (${this.lastRssMb ?? "?"} MB)`,
        );
      },
      (e: Error) => {
        if (this.proc === p) {
          this.status = "failed";
          void this.stop();
        }
        this.log(`voice: speech to text failed to load: ${e.message}`);
        throw e;
      },
    );
    // A load nobody waits for (warm) must not be an unhandled rejection.
    p.loaded.catch(() => {});
  }

  private request(
    p: Proc,
    body: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    if (p.gone) return Promise.reject(new Error("the speech worker is gone"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const cancel = this.opts.clock.later(timeoutMs, () => {
        p.pending.delete(id);
        reject(new Error(`the speech worker did not answer within ${timeoutMs / 1000} s`));
        if (this.proc === p) {
          this.status = "failed";
          void this.stop();
        }
      });
      p.pending.set(id, { resolve, reject, cancel });
      void p.child.stdin.write(`${JSON.stringify({ id, ...body })}\n`);
      void p.child.stdin.flush();
    });
  }

  private onLine(p: Proc, line: string) {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return this.log(`voice worker: ${line.slice(0, 300)}`);
    }
    const w = p.pending.get(Number(m.id));
    if (!w) return;
    p.pending.delete(Number(m.id));
    w.cancel();
    if (m.ok === true) w.resolve(m);
    else w.reject(new Error(String(m.error ?? "the speech worker failed")));
  }

  private async readLines(p: Proc, stream: ReadableStream<Uint8Array>, fn: (l: string) => void) {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of stream) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
          fn(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      }
    } catch {
      // the worker went away
    }
    if (buffer && !p.gone) fn(buffer);
  }

  /** Used now: the idle clock starts again. */
  private touch() {
    this.clearIdle();
    if (!this.proc || this.busy > 0) return;
    const idleMs = this.opts.idleMs ?? VOICE_IDLE_MS;
    this.idleTimer = this.opts.clock.later(idleMs, () => {
      this.idleTimer = null;
      if (this.busy > 0 || !this.proc) return;
      const idle =
        idleMs >= 60_000
          ? `${Math.round(idleMs / 60_000)} idle minutes`
          : `${Math.round(idleMs / 1000)} idle seconds`;
      this.log(`voice: speech to text unloaded after ${idle}`);
      void this.stop();
    });
  }

  private clearIdle() {
    this.idleTimer?.();
    this.idleTimer = null;
  }
}
