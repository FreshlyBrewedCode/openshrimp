// Spike #295 (never merged): what a spoken sentence longer than SAY_MAX (500 characters) does
// today. A fluent 30 s sentence is 430–600 characters (eval/voice/long), so the cap and this
// limit meet. The test pins today's behaviour: the sentence is refused and the overlay stays on
// the thinking dots (nothing tells the device), the brain gets nothing.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUDIO_RATE, encodeAudioFrame, pcm16Bytes, SAY_MAX } from "@openshrimp/protocol";
import { FakeBrain } from "../brain/fake.ts";
import { serve } from "../server.ts";
import { FakeDevice, hello, ManualClock } from "../test-kit.ts";
import { TokenStore } from "../tokens.ts";
import { FakeSpeech } from "./fake.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

test("a spoken sentence over SAY_MAX is refused and the overlay stays on thinking", async () => {
  const config = mkdtempSync(join(tmpdir(), "osh-295-config-"));
  const data = mkdtempSync(join(tmpdir(), "osh-295-data-"));
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  writeFileSync(
    join(config, "brain.json"),
    JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
  );
  const lines: string[] = [];
  const got: { brain: FakeBrain | null } = { brain: null };
  const clock = new ManualClock(Date.now());
  const long = "word ".repeat(120).trim(); // 599 characters
  const serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(config),
    log: (l) => lines.push(l),
    version: "test",
    dataDir: data,
    clock,
    builtins: false,
    makeBrain: () => (got.brain = new FakeBrain(() => [{ text: "ok" }], { now: clock.now })),
    speech: new FakeSpeech({ text: long }),
  });
  cleanups.push(() => serving.stop());
  await serving.ready;
  const d = new FakeDevice(serving.hub);
  d.send(hello({ device: "desk", audio: true }));
  d.send({ t: "event", kind: "listen-start", format: "pcm16", rate: 16000 });
  const tone = Int16Array.from({ length: 2 * AUDIO_RATE }, (_, i) =>
    Math.round(8000 * Math.sin(i / 8)),
  );
  for (let seq = 0, i = 0; i < tone.length; seq++, i += 320)
    d.sendBinary(encodeAudioFrame(seq, pcm16Bytes(tone.subarray(i, i + 320))));
  d.send({ t: "event", kind: "listen-end" });
  const end = Date.now() + 3000;
  while (!lines.some((l) => l.includes("was refused")) && Date.now() < end) await Bun.sleep(5);
  expect(long.length).toBeGreaterThan(SAY_MAX);
  expect(lines.find((l) => l.includes("was refused"))).toContain(`at most ${SAY_MAX} characters`);
  await Bun.sleep(50);
  clock.advance(120_000);
  await Bun.sleep(50);
  expect(serving.hub.talkState().state).toBe("thinking");
  expect(got.brain?.sent ?? []).toHaveLength(0);
});
