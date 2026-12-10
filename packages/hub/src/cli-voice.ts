import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AUDIO_FORMATS,
  AUDIO_RATE,
  encode,
  encodeAudioFrame,
  encodeImaAdpcm,
  decodeImaAdpcm,
  parseHubMessage,
  pcm16Bytes,
  PLAIN_PROTOCOL_VERSION,
  type AudioFormat,
  type HubMessage,
} from "@openshrimp/protocol";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { systemClock } from "./hub.ts";
import { SAY_KEY_FILE } from "./server.ts";
import { MODEL_FILES, modelStatus, setupVoice, totalBytes, voiceDir } from "./voice/model.ts";
import { WorkerSpeech } from "./voice/speech.ts";
import { readWav } from "./voice/wav.ts";

/**
 * `openshrimp voice` (epic #102): set up speech to text and try it without a board.
 *
 *   voice setup                 fetch the model into <data dir>/voice/ (~670 MB, checksummed)
 *   voice status                is it set up; the running hub's speech state
 *   voice transcribe <a.wav>    the file through the detector and Parakeet, here (no hub)
 *   voice say <a.wav>           the file as a device would send it: listen-start, audio frames
 *                               at the speed of speech, listen-end, into the running hub's talk
 *                               flow; prints what the shrimp answers
 */

export const VOICE_HELP = `  voice setup                    Fetch speech to text (~670 MB, checksummed) into the data dir
  voice status                   Whether voice is set up, and the running hub's speech state
  voice transcribe <file.wav> [--format ima-adpcm]
                                 Speech to text on a file, here (no hub): the text and the times
  voice say <file.wav> [--format ima-adpcm]
                                 Send a file to the running hub as a device's voice (frames at the
                                 speed of speech) and print what the shrimp answers
`;

type Out = (line: string) => void;

export interface VoiceCommandOptions {
  dataDir: string;
  port: number;
  format?: string;
  out?: Out;
  err?: Out;
}

const FRAME_MS = 20;
const FRAME_SAMPLES = (AUDIO_RATE * FRAME_MS) / 1000;

function parseFormat(raw: string | undefined, err: Out): AudioFormat | null {
  const f = raw ?? "pcm16";
  if ((AUDIO_FORMATS as readonly string[]).includes(f)) return f as AudioFormat;
  err(`--format is ${AUDIO_FORMATS.join(" or ")}, not "${f}"`);
  return null;
}

/** The samples as a device would send them in `format`, decoded again (what the hub hears). */
function roundTrip(samples: Int16Array, format: AudioFormat): Int16Array {
  if (format === "pcm16") return samples;
  const state = { predictor: 0, index: 0 };
  const parts: Int16Array[] = [];
  for (let i = 0; i < samples.length; i += FRAME_SAMPLES)
    parts.push(decodeImaAdpcm(encodeImaAdpcm(samples.subarray(i, i + FRAME_SAMPLES), state)));
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export async function voiceCommand(
  action: string | undefined,
  file: string | undefined,
  o: VoiceCommandOptions,
): Promise<number | null> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  if (action === "setup" && !file) {
    out(
      `Speech to text: Parakeet TDT 0.6B v3 (NVIDIA, CC-BY-4.0) and Silero VAD (MIT), ${Math.round(totalBytes() / 1e6)} MB, into ${voiceDir(o.dataDir)}. About 1 GB of memory while loaded; it loads when a device listens and stops when unused.`,
    );
    try {
      await setupVoice(o.dataDir, {
        say: out,
        progress: (path, done, total) =>
          out(
            `    ${path}: ${Math.round((done / total) * 100)} % of ${Math.round(total / 1e6)} MB`,
          ),
      });
    } catch (e) {
      err(`voice setup failed: ${(e as Error).message}`);
      return 1;
    }
    out("Voice is set up. A running hub picks it up at its next start.");
    return 0;
  }
  if (action === "status" && !file) {
    const s = modelStatus(o.dataDir);
    out(s.ready ? `set up in ${s.model.dir}` : `not set up: ${s.why}`);
    if (s.ready) for (const f of MODEL_FILES) out(`  ${f.path}  ${Math.round(f.bytes / 1e6)} MB`);
    try {
      const res = await fetch(`http://127.0.0.1:${o.port}/health`);
      const h = (await res.json()) as { voice?: string };
      out(`the hub on port ${o.port}: voice ${h.voice ?? "unknown (an older hub)"}`);
    } catch {
      out(`no hub on port ${o.port}`);
    }
    return 0;
  }
  if ((action === "transcribe" || action === "say") && file) {
    const format = parseFormat(o.format, err);
    if (!format) return 1;
    let samples: Int16Array;
    try {
      samples = readWav(new Uint8Array(readFileSync(file)));
    } catch (e) {
      err(`${file}: ${(e as Error).message}`);
      return 1;
    }
    if (action === "say") return sayFile(samples, format, o.port, o.dataDir, out, err);
    const s = modelStatus(o.dataDir);
    if (!s.ready) {
      err(`${s.why} (data dir ${o.dataDir})`);
      return 1;
    }
    const speech = new WorkerSpeech({ model: s.model, clock: systemClock, log: () => {} });
    try {
      const t0 = performance.now();
      speech.warm();
      const first = await speech.transcribe(roundTrip(samples, format));
      const total = Math.round(performance.now() - t0);
      out(first.text || "(no speech)");
      out(
        `  ${(samples.length / AUDIO_RATE).toFixed(1)} s of audio (${format}); speech ${(first.speechMs / 1000).toFixed(1)} s; load ${speech.lastLoadMs} ms; to text ${first.decodeMs} ms; ${total} ms in all; worker ${speech.lastRssMb} MB`,
      );
      return 0;
    } catch (e) {
      err(`speech to text failed: ${(e as Error).message}`);
      return 1;
    } finally {
      await speech.stop();
    }
  }
  return null;
}

/** Stream the samples into the running hub as a device would; print what the shrimp answers. */
async function sayFile(
  samples: Int16Array,
  format: AudioFormat,
  port: number,
  dataDir: string,
  out: Out,
  err: Out,
): Promise<number> {
  // An unsigned device gets in only with the hub's local key (the one `openshrimp say` uses),
  // or under serve --dev: this is a tool on the hub's machine, not a shrimp.
  const keyFile = join(dataDir, "brain", SAY_KEY_FILE);
  const key = existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : null;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/device`, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
  } as never);
  ws.binaryType = "arraybuffer";
  const inbox: HubMessage[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  ws.onmessage = (e) => {
    if (typeof e.data !== "string") return;
    const r = parseHubMessage(e.data);
    if (r.ok) inbox.push(r.message);
    wake?.();
  };
  ws.onclose = () => {
    closed = true;
    wake?.();
  };
  const opened = await new Promise<boolean>((resolve) => {
    ws.onopen = () => resolve(true);
    ws.onerror = () => resolve(false);
  });
  if (!opened) {
    err(`no hub on port ${port} (start one with openshrimp serve)`);
    return 1;
  }
  const next = async (ms: number): Promise<HubMessage | null> => {
    const deadline = Date.now() + ms;
    while (!inbox.length && !closed && Date.now() < deadline)
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, Math.max(1, deadline - Date.now()));
      });
    return inbox.shift() ?? null;
  };
  const send = (m: Parameters<typeof encode>[0]) => ws.send(encode(m));
  try {
    send({
      t: "hello",
      v: PLAIN_PROTOCOL_VERSION,
      device: "voice-cli",
      profile: "square-240",
      catalog: SCHEMA_VERSION,
      touch: false,
      audio: true,
      buttons: 0,
      firmware: "openshrimp-cli",
    });
    for (let m = await next(5000); ; m = await next(5000)) {
      if (!m) {
        err("the hub did not welcome this device");
        return 1;
      }
      if (m.t === "error") {
        err(`the hub refused: ${m.message}`);
        return 1;
      }
      if (m.t === "welcome") break;
    }
    send({ t: "event", kind: "listen-start", format, rate: AUDIO_RATE });
    const state = { predictor: 0, index: 0 };
    const started = Date.now();
    for (let seq = 0, i = 0; i < samples.length; seq++, i += FRAME_SAMPLES) {
      const block = samples.subarray(i, i + FRAME_SAMPLES);
      const frame = encodeAudioFrame(
        seq,
        format === "pcm16" ? pcm16Bytes(block) : encodeImaAdpcm(block, state),
      );
      ws.send(frame as Uint8Array<ArrayBuffer>);
      // At the speed of speech, as a device sends it.
      const due = started + (seq + 1) * FRAME_MS;
      while (inbox.length) {
        const m = inbox.shift()!;
        if (m.t === "stop") {
          out(`the hub said stop (${m.reason})`);
          if (m.reason !== "cap") return 1;
        } else if (m.t === "talk" && m.state === "error") {
          out(`! ${m.text}`);
          return 1;
        }
      }
      if (due > Date.now()) await Bun.sleep(due - Date.now());
    }
    const pressed = Date.now();
    send({ t: "event", kind: "listen-end" });
    out(`sent ${(samples.length / AUDIO_RATE).toFixed(1)} s of audio (${format})`);
    let thinking = false;
    for (let m = await next(180_000); m; m = await next(180_000)) {
      const secs = `${((Date.now() - pressed) / 1000).toFixed(1)} s after the press`;
      if (m.t !== "talk") continue;
      if (m.state === "thinking" && !thinking) {
        thinking = true;
        out("thinking…");
      } else if (m.state === "reply") {
        out(`> ${m.text}  (${secs})`);
        if (!m.awaits) return 0;
      } else if (m.state === "approval") {
        out(`? ${m.text}  (${secs})\n  answer: openshrimp say --yes | --no`);
        return 0;
      } else if (m.state === "error") {
        out(`! ${m.text}  (${secs})`);
        return 1;
      } else if (m.state === "idle" && thinking) {
        out(`(nothing heard: no sentence was sent; ${secs})`);
        return 0;
      } else if (m.state === "listening" && thinking) return 0;
    }
    err("no answer from the hub");
    return 1;
  } finally {
    ws.close();
  }
}
