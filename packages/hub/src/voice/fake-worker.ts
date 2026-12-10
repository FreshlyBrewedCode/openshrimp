/**
 * A stand-in for the speech worker in tests (no model, no native code): the same NDJSON on
 * stdin and stdout as `worker.ts`. "Speech" is any sample above 1000; the text says how many
 * samples came. `FAKE_WORKER_CRASH=1`: it exits at the first transcription.
 * `FAKE_WORKER_LOAD_MS=<ms>`: the load takes that long (a cold model). `FAKE_WORKER_LOAD_FAIL=1`:
 * the load fails (a broken model).
 */
let buffer = "";
const decoder = new TextDecoder();
const reply = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
    const r = JSON.parse(buffer.slice(0, nl)) as { id: number; op: string; pcm?: string };
    buffer = buffer.slice(nl + 1);
    if (r.op === "load") {
      await Bun.sleep(Number(process.env.FAKE_WORKER_LOAD_MS ?? 0));
      if (process.env.FAKE_WORKER_LOAD_FAIL === "1") {
        reply({ id: r.id, ok: false, error: "the fake model is broken" });
        continue;
      }
      process.stderr.write("fake worker: loaded\n");
      reply({ id: r.id, ok: true, loadMs: 5, rss: 42 });
      continue;
    }
    if (process.env.FAKE_WORKER_CRASH === "1") process.exit(3);
    const bytes = Buffer.from(r.pcm ?? "", "base64");
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
    const speech = pcm.some((s) => Math.abs(s) > 1000);
    reply({
      id: r.id,
      ok: true,
      text: speech ? `${pcm.length} samples` : "",
      speech,
      speechMs: 0,
      decodeMs: 1,
      rss: 43,
    });
  }
}

export {};
