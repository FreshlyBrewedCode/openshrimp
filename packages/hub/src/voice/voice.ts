import type { AudioFormat, StopMessage } from "@openshrimp/protocol";
import type { Clock, Log } from "../hub.ts";
import type { TalkFlow } from "../talk.ts";
import { Assembly, MAX_UTTERANCE_MS } from "./intake.ts";
import type { SpeechToText } from "./speech.ts";

/**
 * Voice on the hub (epic #102): a device's audio in, a sentence for the talk flow out.
 *
 *   listen-start {format}  the overlay listens: the talk state is `listening`, speech to text
 *                          warms (it loads while the person speaks). Taken at once (the hub's
 *                          `ack` follows this synchronously): the device streams only after
 *                          the ack, so nothing here may wait for the model. A load that fails
 *                          is said at `listen-end` (`voiceFailed`), not here.
 *   audio frames           into the intake (intake.ts), in order, nothing cut
 *   listen-end             `thinking`; the audio goes through the voice detector and the
 *                          recognizer the language setting picks (language.ts);
 *                          the text is a sentence like a typed one (`source: voice`); no speech
 *                          (silence, noise, an empty transcript) closes the overlay quietly
 *                          (no words after the press: "I didn't catch that."); its bound is
 *                          `SPOKEN_MAX` (talk.ts), not a typed one's
 *   lost after the press   never the dots on and on (#323): too long, speech to text failed,
 *                          busy, another device's exchange or no brain each end in an error
 *                          bubble (`tellRefused`, `voiceFailed`): the overlay's when it waits on
 *                          this sentence, else a note to the device that heard it
 *   talk dismiss           the audio is thrown away (and a transcription under way is ignored)
 *   the cap (30 s)         `stop` `cap` to the device, and the audio so far is heard at once, as
 *                          if the person had pressed (`thinking`): the device's microphone is
 *                          closed, so waiting for the press only let the person talk on into
 *                          nothing (the first spoken playtest). The device's `listen-end` that
 *                          follows, and frames still in flight, count for nothing.
 *
 * A sentence is sent on the person's press (`listen-end`) or at the cap: no end-of-speech
 * detection, no auto-send after a pause (the user's decision). Audio lives in memory, per device connection,
 * and is gone after the transcription: never written to disk, never logged (the hub log has
 * sizes and counts, the brain log the transcript like a typed sentence).
 */

/** An utterance with no `listen-end` this long after `listen-start` is thrown away. */
export const UTTERANCE_TIMEOUT_MS = MAX_UTTERANCE_MS + 30_000;
/** Less audio than this is no sentence (a slip of the finger): ms. */
export const MIN_UTTERANCE_MS = 300;

/** What the hub hands to voice (hub.ts `onVoiceInput`), per device connection. */
export type VoiceInput =
  | { kind: "start"; connection: number; device: string; who?: string; format?: AudioFormat }
  | { kind: "chunk"; connection: number; device: string; seq: number; audio: Uint8Array }
  | { kind: "end"; connection: number; device: string; who?: string }
  | { kind: "dismiss"; connection: number; device: string }
  | { kind: "gone"; connection: number; device: string };

export interface VoiceOptions {
  talk: TalkFlow;
  /** Speech to text; null when it is not set up (`notSetUp` says why). */
  speech: SpeechToText | null;
  notSetUp?: string;
  /** Tell one device connection to stop streaming. */
  stopAudio: (connection: number, reason: StopMessage["reason"]) => void;
  /** The names the hub knows, for the recognizer (hotwords.ts), taken at each sentence. */
  hotwords?: () => readonly string[];
  /**
   * The line the brain gets after a spoken sentence (`(spoken; apps: Pomodoro, Reminders)`),
   * taken at each sentence; typed sentences never get it.
   */
  context?: () => string;
  clock: Clock;
  log?: Log;
}

interface Open {
  device: string;
  /** Who the device is to the talk flow (`TalkParty.who`), for the sentence it becomes. */
  who?: string;
  assembly: Assembly;
  cancelTimeout: () => void;
  /** When the listen started and when its last chunk came (the hub's clock, ms); chunks seen. */
  since: number;
  last: number | null;
  chunks: number;
}

export class Voice {
  private readonly open = new Map<number, Open>();
  /** Transcriptions under way, per connection: a dismiss makes them count for nothing. */
  private readonly hearing = new Map<number, number>();
  private nextHearing = 1;
  /** Connections whose stray chunks (no utterance open) were already logged. */
  private readonly strayNoted = new Set<number>();
  /**
   * Connections whose utterance the hub ended at the cap: their frames still in flight and the
   * device's own `listen-end` are expected, and dropped quietly (until the next listen).
   */
  private readonly capped = new Set<number>();
  private readonly log: Log;
  private closed = false;

  constructor(private readonly opts: VoiceOptions) {
    this.log = opts.log ?? (() => {});
  }

  /** `not-set-up`, `off`, `loading`, `ready` or `failed`. */
  state(): string {
    return this.opts.speech?.state() ?? "not-set-up";
  }

  input(i: VoiceInput) {
    if (this.closed) return;
    if (i.kind === "start") return this.start(i);
    if (i.kind === "chunk") return this.chunk(i);
    if (i.kind === "end") {
      // The press after the hub ended the listen at the cap: already heard.
      if (this.capped.delete(i.connection)) return;
      return void this.end(i);
    }
    if (i.kind === "dismiss") {
      this.capped.delete(i.connection);
      // The person closed the overlay: the audio, and a sentence still being heard, count for
      // nothing (the talk flow closes the overlay itself).
      this.hearing.delete(i.connection);
      this.drop(i.connection, "dismissed");
      return;
    }
    // The device went away: what it sent before is still heard; an open utterance is lost.
    this.strayNoted.delete(i.connection);
    this.capped.delete(i.connection);
    if (this.drop(i.connection, "the device went away"))
      this.opts.talk.quiet(`device ${i.device}`, "the device went away");
  }

  /** Throw every open utterance and transcription away when the exchange closes. */
  dropAll(why: string) {
    this.hearing.clear();
    for (const c of [...this.open.keys()]) this.drop(c, why);
  }

  async close() {
    this.closed = true;
    for (const c of [...this.open.keys()]) this.drop(c, "the hub stops");
    this.hearing.clear();
    await this.opts.speech?.stop();
  }

  private start(i: Extract<VoiceInput, { kind: "start" }>) {
    // Without a format the device has no microphone (the person types): nothing to hear.
    if (!i.format) return;
    const by = `device ${i.device}`;
    const speech = this.opts.speech;
    const party = i.who ? { device: i.device, who: i.who, connection: i.connection } : undefined;
    if (!speech || speech.state() === "not-set-up") {
      this.log(`voice: ${by} wants to talk, but ${this.opts.notSetUp ?? "voice is not set up"}`);
      this.opts.stopAudio(i.connection, "unavailable");
      this.opts.talk.voiceUnavailable(party);
      return;
    }
    const r = this.opts.talk.listenFor(by, UTTERANCE_TIMEOUT_MS + 1000, party);
    if (!r.ok) {
      this.log(`voice: ${by} wants to talk, refused: ${r.error}`);
      // The device ends its listen at once on `stop`, then sees what is on show (#100).
      this.opts.stopAudio(i.connection, "busy");
      this.opts.talk.tellRefused(party, r, "listen");
      return;
    }
    if (this.open.has(i.connection)) this.drop(i.connection, "a new listen-start");
    const cancelTimeout = this.opts.clock.later(UTTERANCE_TIMEOUT_MS, () => {
      if (!this.open.has(i.connection)) return;
      this.drop(i.connection, `no listen-end within ${UTTERANCE_TIMEOUT_MS / 1000} s`);
      this.opts.talk.quiet(by, "timed out");
    });
    this.open.set(i.connection, {
      device: i.device,
      ...(i.who ? { who: i.who } : {}),
      assembly: new Assembly(i.format),
      cancelTimeout,
      since: this.opts.clock.now(),
      last: null,
      chunks: 0,
    });
    this.strayNoted.delete(i.connection);
    this.capped.delete(i.connection);
    speech.warm();
    this.log(`voice: ${by} listens (${i.format})`);
  }

  private chunk(i: Extract<VoiceInput, { kind: "chunk" }>) {
    const u = this.open.get(i.connection);
    if (!u) {
      if (this.capped.has(i.connection)) return; // in flight when the cap ended the listen
      if (!this.strayNoted.has(i.connection)) {
        this.strayNoted.add(i.connection);
        this.log(`voice: device ${i.device} sends audio with no listen-start: dropped`);
      }
      return;
    }
    u.chunks++;
    u.last = this.opts.clock.now();
    if (u.assembly.push(i.seq, i.audio) === "capped") {
      this.log(
        `voice: device ${i.device} reached the ${MAX_UTTERANCE_MS / 1000} s cap: told to stop; what it heard so far becomes text now`,
      );
      this.opts.stopAudio(i.connection, "cap");
      this.capped.add(i.connection);
      void this.end({ kind: "end", connection: i.connection, device: i.device }, true);
    }
  }

  /** The listen ended: what was heard becomes the sentence (`capped`: the hub cut it at the cap). */
  private async end(i: Extract<VoiceInput, { kind: "end" }>, capped = false) {
    const u = this.open.get(i.connection);
    if (!u) return; // a device without audio (the typed stand-in): nothing to hear
    this.open.delete(i.connection);
    u.cancelTimeout();
    const by = `device ${i.device}`;
    const utt = u.assembly.finish();
    const ms = Math.round((utt.samples.length / 16000) * 1000);
    const odd = [
      utt.missing ? `${utt.missing} missing` : "",
      utt.late ? `${utt.late} repeated or late` : "",
      utt.overCap ? `${utt.overCap} past the cap` : "",
      utt.bad ? `${utt.bad} malformed` : "",
    ].filter(Boolean);
    this.log(
      `voice: ${by} sent ${(ms / 1000).toFixed(1)} s of audio (${utt.chunks} chunks, ${utt.format}${odd.length ? `; ${odd.join(", ")}` : ""})`,
    );
    if (ms < MIN_UTTERANCE_MS) return this.opts.talk.quiet(by, "too short");
    const ticket = this.nextHearing++;
    this.hearing.set(i.connection, ticket);
    this.opts.talk.hearing(by);
    const speech = this.opts.speech!;
    const t0 = this.opts.clock.now();
    const who = i.who ?? u.who;
    const party = who ? { device: i.device, who, connection: i.connection } : undefined;
    let text: string;
    try {
      const hotwords = this.hotwords();
      const t = await speech.transcribe(utt.samples, hotwords.length ? { hotwords } : {});
      text = t.text.replace(/\s+/g, " ").trim();
      this.log(
        `voice: ${t.speech ? `speech ${(t.speechMs / 1000).toFixed(1)} s` : "no speech"}, ${t.decodeMs} ms to text, ${this.opts.clock.now() - t0} ms after the press; ${text.length} characters${t.recognizer ? ` (${t.recognizer}${t.detected ? `, heard ${t.detected}` : ""})` : ""}`,
      );
    } catch (e) {
      if (this.hearing.get(i.connection) !== ticket || this.closed) return;
      this.hearing.delete(i.connection);
      this.log(`voice: speech to text failed: ${(e as Error).message}`);
      return this.opts.talk.voiceFailed(party);
    }
    if (this.hearing.get(i.connection) !== ticket || this.closed) return; // dismissed meanwhile
    this.hearing.delete(i.connection);
    // The person pressed send and no words were found: the shrimp asks once more (H2).
    if (!text) return this.opts.talk.quiet(by, "no speech", true);
    const apps = this.safe(() => this.opts.context?.() ?? "", "the context line", "");
    // The brain is told the sentence was cut at the cap (it guessed so in the spoken playtest).
    const context = capped ? cutAtCap(apps) : apps;
    const r = await this.opts.talk.say(text, by, {
      source: "voice",
      party,
      ...(context ? { context } : {}),
    });
    if (!r.ok) {
      this.log(`voice: the sentence from ${by} was refused: ${r.error}`);
      // Never lost silently: the device that heard it is told (`tellRefused`: a calm bubble for
      // another device's exchange or a busy shrimp, the error "too long", or the brain's absence
      // the talk flow showed already), and leaves the dots. A refusal with no words of its own
      // is said as voice's failure.
      if (r.code) this.opts.talk.tellRefused(party, r, "say");
      else this.opts.talk.voiceFailed(party);
    }
  }

  /** The hot words now (none when collecting them fails: a sentence never fails for them). */
  private hotwords(): readonly string[] {
    return this.safe(() => this.opts.hotwords?.() ?? [], "the hot words", []);
  }

  private safe<T>(fn: () => T, what: string, fallback: T): T {
    try {
      return fn();
    } catch (e) {
      this.log(`voice: ${what} failed: ${(e as Error).message}`);
      return fallback;
    }
  }

  /** Throw an open utterance away; whether there was one. */
  private drop(connection: number, why: string): boolean {
    const u = this.open.get(connection);
    if (!u) return false;
    this.open.delete(connection);
    u.cancelTimeout();
    // How far the listen got, and how long since its last frame: a device that goes away
    // mid-stream with frames up to the end closed by itself; a long silence before means its
    // frames stopped coming first (a stalled link).
    const now = this.opts.clock.now();
    const into = `${((now - u.since) / 1000).toFixed(1)} s in, ${u.chunks} chunks${u.last !== null ? `, the last ${now - u.last} ms before` : ""}`;
    this.log(`voice: device ${u.device}'s audio thrown away (${why}; ${into})`);
    return true;
  }
}

/** What the brain is told after a sentence the cap cut, inside the spoken line. */
export const CUT_AT_CAP = `cut off at the ${MAX_UTTERANCE_MS / 1000} s limit`;

/** The spoken line with the cap's cut in it: `(spoken; cut off at the 30 s limit; apps: …)`. */
export function cutAtCap(spoken: string): string {
  const s = spoken.trim() || "(spoken)";
  return /^\(spoken(?=[;)])/.test(s)
    ? s.replace(/^\(spoken/, `(spoken; ${CUT_AT_CAP}`)
    : `${s} (${CUT_AT_CAP})`;
}
