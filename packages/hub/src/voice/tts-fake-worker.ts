/**
 * A stand-in for the playback worker in tests (no model, no native code): the same NDJSON as
 * `tts-worker.ts`. Each sentence gives its phoneme count as one sample. What it does wrong comes
 * from the environment: `FAKE_TTS=crash` exits at the first speak, `hang` never answers it,
 * `flood` answers with audio without end, `load-fail` cannot load. `FAKE_TTS_LOG=<file>` gets a
 * line per start and load.
 */
import { appendFileSync } from "node:fs";
import { TTS_AUDIO_MAX } from "./tts.ts";

const mode = process.env.FAKE_TTS;
const note = (line: string) => {
  if (process.env.FAKE_TTS_LOG) appendFileSync(process.env.FAKE_TTS_LOG, `${line}\n`);
};
const reply = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);
note("start");
for await (const line of console) {
  const r = JSON.parse(line) as { id: number; op: string; voice: string; phonemes?: number[][] };
  if (r.op === "load") {
    note(`load ${r.voice}`);
    reply(
      mode === "load-fail"
        ? { id: r.id, ok: false, error: "a broken model" }
        : { id: r.id, ok: true },
    );
    continue;
  }
  if (mode === "crash") process.exit(3);
  if (mode === "hang") continue;
  if (mode === "flood") {
    const pcm = Buffer.alloc(TTS_AUDIO_MAX / 4).toString("base64");
    for (let i = 0; i < 5; i++) reply({ id: r.id, pcm });
  }
  for (const s of r.phonemes ?? []) {
    const pcm = Buffer.alloc(2);
    pcm.writeInt16LE(s.length);
    reply({ id: r.id, pcm: pcm.toString("base64") });
  }
  reply({ id: r.id, ok: true });
}
