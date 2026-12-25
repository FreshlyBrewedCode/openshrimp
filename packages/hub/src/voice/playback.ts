import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  playbackFrame,
  PLAYBACK_BYTES,
  PLAYBACK_STOP,
  PLAYBACK_VOICES,
  type PlaybackState,
} from "@openshrimp/protocol";
import type { Hub, Log } from "../hub.ts";
import { writeAtomic } from "../secrets/document.ts";
import type { LocalTts } from "./tts.ts";

type Settings = Omit<PlaybackState, "ready">;
type Engine = Pick<LocalTts, "warm" | "ready" | "synthesize" | "stop">;
const defaults: Settings = { enabled: false, language: "de", voice: "thorsten" };

function settings(value: Settings): Settings {
  const { enabled, language, voice } = value;
  if (
    typeof enabled !== "boolean" ||
    (language !== "de" && language !== "en") ||
    !(PLAYBACK_VOICES[language] as readonly string[]).includes(voice)
  )
    throw new Error("Choose a voice for this language.");
  return { enabled, language, voice };
}

// Split once. Keep decimal points and short abbreviations with the words that follow.
// A complete first clause can be synthesized while the agent is writing the rest.
function firstPhrase(text: string): string | undefined {
  for (const match of text.matchAll(/[!?.,;:](?=\s|$)/gu)) {
    const phrase = text.slice(0, match.index + 1);
    if (/[!?]/.test(match[0])) return phrase;
    if (phrase.length < 8) continue;
    if (
      match[0] === "." &&
      /(?:^|\s)(?:\d{1,2}|\p{L}|Dr|Prof|Nr|bzw|ca|Mr|Mrs|Ms)\.$/iu.test(phrase)
    )
      continue;
    return phrase;
  }
  return undefined;
}

export class Playback {
  private readonly file: string;
  private choice = defaults;
  private current: SpokenReply | undefined;

  constructor(
    configDir: string,
    private engine: Engine,
    private hub: Pick<Hub, "speaker">,
    private log: Log,
  ) {
    this.file = join(configDir, "playback.json");
    if (existsSync(this.file)) {
      try {
        this.choice = settings(JSON.parse(readFileSync(this.file, "utf8")));
      } catch {
        log("playback: invalid playback.json, spoken replies off");
      }
    }
  }

  state(): PlaybackState {
    return { ...this.choice, ready: this.engine.ready(this.choice.voice) };
  }

  set(value: Settings): PlaybackState {
    const next = settings(value);
    if (next.enabled && !this.engine.ready(next.voice))
      throw new Error("Run openshrimp voice playback-setup on the hub first.");
    writeAtomic(this.file, JSON.stringify(next) + "\n");
    this.cancel();
    this.engine.stop();
    this.choice = next;
    return this.state();
  }

  warm(connection: number) {
    if (this.choice.enabled && this.hub.speaker(connection) && this.engine.ready(this.choice.voice))
      this.engine.warm(this.choice.voice);
  }

  begin(connection: number): SpokenReply | undefined {
    this.cancel();
    if (
      !this.choice.enabled ||
      !this.hub.speaker(connection) ||
      !this.engine.ready(this.choice.voice)
    )
      return;
    this.current = new SpokenReply(connection, this.choice, this.engine, this.hub, this.log);
    return this.current;
  }

  get playing() {
    return !!this.current?.playing;
  }

  cancel(connection?: number) {
    if (connection !== undefined && this.current?.connection !== connection) return;
    this.current?.stop();
    this.current = undefined;
  }

  close() {
    this.cancel();
    this.engine.stop();
  }
}

/** A turn is tied to the exact connection and settings that opened it. A late synthesis
 * completion after a new listen, disconnect or opt-out cannot write a frame. */
export class SpokenReply {
  private preview: { phrase: string; audio: Promise<Uint8Array | null> } | undefined;
  private generation = 0;
  private cancelled = false;
  private started = false;
  playing = false;

  constructor(
    readonly connection: number,
    private choice: Settings,
    private engine: Engine,
    private hub: Pick<Hub, "speaker">,
    private log: Log,
  ) {}

  get language() {
    return this.choice.language === "de" ? "German" : "English";
  }

  private async render(text: string) {
    // A native worker has a longer watchdog of its own. A late reply would keep
    // the overlay open and delay follow-up listening, so give up sooner here.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.engine.synthesize(this.choice.voice, text),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 5000);
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** ACP tool input is speculative. Only play an exact match to the accepted bubble. */
  prepare(text: string) {
    if (this.cancelled || this.preview || this.playing) return;
    const phrase = firstPhrase(text.trimStart());
    if (phrase) this.preview = { phrase, audio: this.render(phrase) };
  }

  private interrupt() {
    this.generation++;
    this.playing = false;
    if (this.started) {
      this.started = false;
      try {
        this.hub.speaker(this.connection, playbackFrame(PLAYBACK_STOP));
      } catch {
        /* the socket closed */
      }
    }
  }

  stop() {
    this.cancelled = true;
    this.preview = undefined;
    this.interrupt();
  }

  play(text: string) {
    if (this.cancelled) return;
    this.interrupt();
    const prepared = this.preview;
    this.preview = undefined;
    if (!text) return;
    this.playing = true;
    const generation = this.generation;
    const phrase = firstPhrase(text) ?? text;
    const audio = prepared?.phrase === phrase ? prepared.audio : this.render(phrase);
    void this.stream(generation, audio, text.slice(phrase.length).trim()).catch(() => {
      if (generation !== this.generation) return;
      this.interrupt();
      this.log("playback: speech unavailable, keeping the bubble");
    });
  }

  private async stream(generation: number, first: Promise<Uint8Array | null>, rest: string) {
    const start = performance.now();
    let pending: Promise<Uint8Array | null> | undefined = first;
    let seq = 0;
    let due = 0;
    while (pending) {
      const pcm: Uint8Array | null = await pending;
      if (generation !== this.generation) return;
      if (!pcm?.length || pcm.length % 2 || pcm.length > 32_000 * 30) throw Error();
      // One phrase ahead at most, generated while the first plays.
      pending = rest ? this.render(rest) : undefined;
      rest = "";
      for (let pos = 0; pos < pcm.length; pos += PLAYBACK_BYTES) {
        const wait = due - performance.now();
        if (wait > 0) await Bun.sleep(wait);
        if (generation !== this.generation) return;
        const chunk = pcm.subarray(pos, pos + PLAYBACK_BYTES);
        const block = chunk.length === PLAYBACK_BYTES ? chunk : new Uint8Array(PLAYBACK_BYTES);
        if (block !== chunk) block.set(chunk);
        if (!this.hub.speaker(this.connection, playbackFrame(seq, block))) throw Error();
        this.started = true;
        const now = performance.now();
        if (seq === 0) {
          this.log(`playback: first audio sent ${Math.round(now - start)} ms after reply`);
          due = now - 60;
        }
        // Three blocks of headroom. Never burst a backlog after a stall.
        due = Math.max(due, now - 60) + 20;
        seq++;
      }
    }
    if (!this.hub.speaker(this.connection, playbackFrame(seq))) throw Error();
    this.log(`playback: sent ${seq} frames`);
    // Let the speaker drain before a follow-up can reopen the microphone.
    await Bun.sleep(500);
    if (generation === this.generation) {
      this.started = false;
      this.playing = false;
    }
  }
}
