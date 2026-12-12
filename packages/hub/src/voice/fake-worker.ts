/**
 * A stand-in for the speech worker in tests (no model, no native code): the same NDJSON on
 * stdin and stdout as `worker.ts`. "Speech" is any sample above 1000; the text says how many
 * samples came (and how many hot words, when it got some). `FAKE_WORKER_CRASH=1`: it exits at the first transcription.
 * `FAKE_WORKER_LOAD_MS=<ms>`: the load takes that long (a cold model). `FAKE_WORKER_LOAD_FAIL=1`:
 * the load fails (a broken model). The load request it got is answered in `loaded` (tests check
 * which models the language setting loads); the recognizer is the one `pickRecognizer` picks,
 * with "de" as what a detector heard.
 */
import { pickRecognizer, type VoiceLanguage } from "./language.ts";

let buffer = "";
let language: VoiceLanguage = "auto";
let detector = false;
const decoder = new TextDecoder();
const reply = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
    const r = JSON.parse(buffer.slice(0, nl)) as {
      id: number;
      op: string;
      pcm?: string;
      language?: VoiceLanguage;
      detector?: string;
      hotwords?: string[];
    };
    buffer = buffer.slice(nl + 1);
    if (r.op === "load") {
      await Bun.sleep(Number(process.env.FAKE_WORKER_LOAD_MS ?? 0));
      if (process.env.FAKE_WORKER_LOAD_FAIL === "1") {
        reply({ id: r.id, ok: false, error: "the fake model is broken" });
        continue;
      }
      language = r.language ?? "auto";
      detector = Boolean(r.detector);
      process.stderr.write("fake worker: loaded\n");
      const { id: _id, op: _op, ...loaded } = r;
      reply({ id: r.id, ok: true, loadMs: 5, rss: 42, loaded });
      continue;
    }
    if (process.env.FAKE_WORKER_CRASH === "1") process.exit(3);
    const bytes = Buffer.from(r.pcm ?? "", "base64");
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
    const speech = pcm.some((s) => Math.abs(s) > 1000);
    reply({
      id: r.id,
      ok: true,
      text: speech
        ? `${pcm.length} samples${r.hotwords ? `, ${r.hotwords.length} hot words` : ""}`
        : "",
      speech,
      speechMs: 0,
      decodeMs: 1,
      rss: 43,
      ...(speech ? { recognizer: pickRecognizer(language, detector ? "de" : null) } : {}),
      ...(speech && detector ? { detected: "de" } : {}),
    });
  }
}

export {};
